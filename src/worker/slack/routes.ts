/**
 * Slack 連携の入り口（Slack から呼ばれる）。
 *   POST /slack/interactions  メッセージのショートカット「Kumo に入れる」・モーダルの操作・送信
 *   POST /slack/options       モーダルの選択肢（保存先・行）の検索
 *   POST /slack/events        Events API（📝 などのリアクションで、決めた保存先に入れる）
 * 管理画面用: /api/admin/slack（設定とアプリを作るためのマニフェスト）
 */
import { Hono, type Context } from "hono";
import { BODY, TITLE, titleFrom, type CaptureDatabase, type CapturePreset } from "../../shared/capture";
import type { User } from "../../shared/types";
import type { AppEnv, Env } from "../env";
import { resolveAllowedRole, toUser, type UserRow } from "../auth";
import { isDemo } from "../lib/demo-flags";
import { translator, userLocale, defaultLocale, type Translate } from "../i18n";
import { CaptureError, performCapture } from "../lib/capture";
import { getSetting, setSetting } from "../lib/settings";
import { listCaptureDatabases, listCapturePresets, listCaptureRows } from "../routes/captures";
import { fetchMessage, kumoUserFor, respond, slackApi, slackConfigured, slackToPlain, verifySlack } from "./client";
import { CALLBACK_MODAL, CALLBACK_SHORTCUT, captureView, escapeMrkdwn, option, type ModalMeta } from "./modal";

export const slackRoutes = new Hono<AppEnv>();
// デモでは使わない（自分の環境に立てたときだけ）
slackRoutes.use("*", async (c, next) => (isDemo(c.env) ? c.text("not found", 404) : next()));

const originOf = (env: Env, req: Request) => new URL(env.APP_URL || req.url).origin;
const tFor = (env: Env, user: User | null): Translate => translator(user ? userLocale(env, user.locale) : defaultLocale(env));

/** 署名を確かめてから本文を返す（確かめられなければ null） */
async function verified(c: Context<AppEnv>): Promise<string | null> {
  if (!slackConfigured(c.env)) return null;
  const body = await c.req.text();
  return (await verifySlack(c.env, c.req.raw, body)) ? body : null;
}

const notLinked = (t: Translate, email: string | null) =>
  email ? t("Slack のメールアドレス（{0}）の Kumo アカウントが見つかりません。Kumo の管理者に招待を頼んでください。", email) : t("Slack のメールアドレスを読めませんでした。");

interface SlackPayload {
  type: string;
  callback_id?: string;
  trigger_id?: string;
  response_url?: string;
  team: { id: string; domain?: string };
  user: { id: string };
  channel?: { id: string; name?: string };
  message?: { ts: string; text?: string; user?: string; thread_ts?: string };
  actions?: { action_id: string; selected_option?: { value: string; text: { text: string } } }[];
  view?: {
    id: string;
    hash: string;
    callback_id: string;
    private_metadata: string;
    state: { values: Record<string, Record<string, { value?: string | null; selected_option?: { value: string; text: { text: string } } | null; selected_options?: { value: string }[] }>> };
  };
  action_id?: string;
  value?: string;
}

/** 保存先の選択（preset:<ID> / db:<ID>）→ そのデータベースとプリセット */
async function resolveDest(env: Env, user: User, value: string | undefined): Promise<{ db: CaptureDatabase | null; preset: CapturePreset | null }> {
  if (!value) return { db: null, preset: null };
  if (value.startsWith("preset:")) {
    const preset = (await listCapturePresets(env, user)).find((p) => p.id === value.slice(7)) ?? null;
    const db = preset ? ((await listCaptureDatabases(env, user, "", [preset.databaseId])).find((d) => d.id === preset.databaseId) ?? null) : null;
    return { db, preset };
  }
  if (value.startsWith("db:")) {
    const id = value.slice(3);
    return { db: (await listCaptureDatabases(env, user, "", [id])).find((d) => d.id === id) ?? null, preset: null };
  }
  return { db: null, preset: null };
}

slackRoutes.post("/interactions", async (c) => {
  const body = await verified(c);
  if (body === null) return c.text("invalid signature", 401);
  const payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "{}") as SlackPayload;
  const env = c.env;

  // メッセージの「…」→「Kumo に入れる」
  if (payload.type === "message_action" && payload.callback_id === CALLBACK_SHORTCUT && payload.message && payload.channel) {
    const { user, email } = await kumoUserFor(env, payload.team.id, payload.user.id);
    const t = tFor(env, user);
    if (!user) {
      c.executionCtx.waitUntil(respond(payload.response_url, notLinked(t, email)));
      return c.body(null, 200);
    }
    const text = await slackToPlain(env, payload.team.id, payload.message.text ?? "");
    const author = payload.message.user ? (await kumoUserFor(env, payload.team.id, payload.message.user)).name : "";
    const meta: ModalMeta = {
      team: payload.team.id,
      channel: payload.channel.id,
      ts: payload.message.ts,
      u: user.id,
      label: [payload.channel.name ? `#${payload.channel.name}` : "Slack", author].filter(Boolean).join(" · "),
      link: payload.team.domain ? `https://${payload.team.domain}.slack.com/archives/${payload.channel.id}/p${payload.message.ts.replace(".", "")}` : null,
      r: payload.response_url ?? null,
    };
    // よく使う保存先があれば、最初のものを選んでおく
    const preset = (await listCapturePresets(env, user))[0] ?? null;
    const { db } = preset ? await resolveDest(env, user, `preset:${preset.id}`) : { db: null };
    const view = captureView(t, meta, { text, dest: preset && db ? { value: `preset:${preset.id}`, label: `★ ${preset.name}` } : null, db, preset: db ? preset : null });
    const opened = await slackApi(env, "views.open", { trigger_id: payload.trigger_id, view });
    if (!opened.ok) c.executionCtx.waitUntil(respond(payload.response_url, t("Kumo の入力画面を開けませんでした（{0}）", opened.error ?? "")));
    return c.body(null, 200);
  }

  // 保存先を選んだら、項目・行の入力を出す
  if (payload.type === "block_actions" && payload.view?.callback_id === CALLBACK_MODAL && payload.actions?.some((a) => a.action_id === "dest")) {
    const meta = JSON.parse(payload.view.private_metadata) as ModalMeta;
    const user = await userById(env, meta.u);
    if (!user) return c.body(null, 200);
    const t = tFor(env, user);
    const chosen = payload.actions.find((a) => a.action_id === "dest")?.selected_option;
    const { db, preset } = await resolveDest(env, user, chosen?.value);
    const text = payload.view.state.values.text?.text?.value ?? "";
    const view = captureView(t, meta, { text, dest: chosen ? { value: chosen.value, label: chosen.text.text } : null, db, preset });
    await slackApi(env, "views.update", { view_id: payload.view.id, hash: payload.view.hash, view });
    return c.body(null, 200);
  }

  // 「入れる」
  if (payload.type === "view_submission" && payload.view?.callback_id === CALLBACK_MODAL) {
    const view = payload.view;
    const meta = JSON.parse(view.private_metadata) as ModalMeta;
    const user = await userById(env, meta.u);
    const t = tFor(env, user);
    if (!user) return c.json({ response_action: "errors", errors: { text: t("Kumo のアカウントが見つかりません") } });
    const v = view.state.values;
    const destValue = v.dest?.dest?.selected_option?.value;
    const { db, preset } = await resolveDest(env, user, destValue);
    if (!db) return c.json({ response_action: "errors", errors: { dest: t("保存先を選んでください") } });
    const propertyId = v.prop?.prop?.selected_option?.value ?? preset?.propertyId ?? TITLE;
    const rowId = v.row?.row?.selected_option?.value ?? null;
    const append = !!v.mode?.mode?.selected_options?.some((o) => o.value === "append");
    const text = v.text?.text?.value ?? "";
    try {
      const result = await performCapture(
        env,
        user,
        {
          requestId: `slack:${view.id}`,
          text,
          source: { kind: "slack", ref: `slack:${meta.team}:${meta.channel}:${meta.ts}`, url: meta.link, label: meta.label },
          target: { databaseId: db.id, rowId, propertyId, mode: append ? "append" : "set" },
          values: preset?.defaults ?? null,
        },
        t,
      );
      const url = `${originOf(env, c.req.raw)}/p/${encodeURIComponent(result.rowId)}`;
      const where = result.createdRow ? t("「{0}」に行を追加しました", db.title || t("無題")) : t("「{0}」に入れました", result.title || t("無題"));
      c.executionCtx.waitUntil(respond(meta.r, `✅ ${escapeMrkdwn(where)} <${url}|${escapeMrkdwn(t("Kumo で開く"))}>`));
      return c.json({ response_action: "clear" });
    } catch (e) {
      const message = e instanceof CaptureError ? e.message : t("入れられませんでした");
      if (!(e instanceof CaptureError)) console.error("slack capture failed", e);
      // 項目の変換の失敗は文章の欄に、それ以外は保存先の欄に出す
      const field = propertyId === BODY || propertyId === TITLE || !(e instanceof CaptureError) || e.status !== 400 ? "dest" : "text";
      return c.json({ response_action: "errors", errors: { [field]: message } });
    }
  }
  return c.body(null, 200);
});

/** モーダルの選択肢（保存先・行）。入力した文字で絞る */
slackRoutes.post("/options", async (c) => {
  const body = await verified(c);
  if (body === null) return c.text("invalid signature", 401);
  const payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "{}") as SlackPayload;
  if (payload.type !== "block_suggestion" || !payload.view) return c.json({ options: [] });
  const meta = JSON.parse(payload.view.private_metadata) as ModalMeta;
  const user = await userById(c.env, meta.u);
  if (!user) return c.json({ options: [] });
  const t = tFor(c.env, user);
  const q = (payload.value ?? "").trim();
  if (payload.action_id === "dest") {
    const presets = (await listCapturePresets(c.env, user)).filter((p) => !q || p.name.includes(q) || p.databaseTitle.includes(q)).slice(0, 20);
    const dbs = await listCaptureDatabases(c.env, user, q);
    const groups = [];
    if (presets.length) groups.push({ label: { type: "plain_text", text: t("よく使う保存先") }, options: presets.map((p) => option(`★ ${p.name}`, `preset:${p.id}`)) });
    if (dbs.length) groups.push({ label: { type: "plain_text", text: t("データベース") }, options: dbs.slice(0, 50).map((d) => option(`${d.icon ?? "🗂️"} ${d.title || t("無題")}${d.parentTitle ? ` · ${d.parentTitle}` : ""}`, `db:${d.id}`)) });
    return c.json({ option_groups: groups });
  }
  if (payload.action_id === "row") {
    const { db } = await resolveDest(c.env, user, payload.view.state.values.dest?.dest?.selected_option?.value);
    if (!db) return c.json({ options: [] });
    const rows = (await listCaptureRows(c.env, user, db.id, q)) ?? [];
    return c.json({ options: rows.map((r) => option(`${r.icon ?? "📄"} ${r.title || t("無題")}`, r.id)) });
  }
  return c.json({ options: [] });
});

interface SlackEvent {
  type: string;
  challenge?: string;
  team_id?: string;
  event_id?: string;
  event?: { type: string; user: string; reaction: string; item: { type: string; channel: string; ts: string } };
}

slackRoutes.post("/events", async (c) => {
  const body = await verified(c);
  if (body === null) return c.text("invalid signature", 401);
  const ev = JSON.parse(body) as SlackEvent;
  if (ev.type === "url_verification") return c.json({ challenge: ev.challenge });
  if (ev.type === "event_callback" && ev.event?.type === "reaction_added" && ev.event.item.type === "message" && ev.team_id) {
    // Slack は 3 秒以内に返事がないと送り直すので、先に返事をしてから入れる
    c.executionCtx.waitUntil(captureByReaction(c.env, originOf(c.env, c.req.raw), ev.team_id, ev.event).catch((e) => console.error("slack reaction capture failed", e)));
  }
  return c.body(null, 200);
});

/** 決めたリアクション（既定は 📝 :memo:）が付いたメッセージを、決めた保存先に入れる */
async function captureByReaction(env: Env, origin: string, teamId: string, event: NonNullable<SlackEvent["event"]>) {
  const settings = await slackSettings(env);
  if (event.reaction !== settings.reaction || !settings.reactionPresetId) return;
  const { user, email } = await kumoUserFor(env, teamId, event.user);
  const t = tFor(env, user);
  const tell = (text: string) => slackApi(env, "chat.postEphemeral", { channel: event.item.channel, user: event.user, text });
  if (!user) return void (await tell(notLinked(t, email)));
  const { db, preset } = await resolveDest(env, user, `preset:${settings.reactionPresetId}`);
  if (!db || !preset) return void (await tell(t("📝 の保存先に入れる権限がないか、保存先が見つかりません。")));
  const msg = await fetchMessage(env, event.item.channel, event.item.ts);
  if (!msg) return void (await tell(t("メッセージを読めませんでした。Kumo のアプリをこのチャンネルに追加してください。")));
  const [text, link, info, author] = await Promise.all([
    slackToPlain(env, teamId, msg.text),
    slackApi<{ permalink?: string }>(env, "chat.getPermalink", { channel: event.item.channel, message_ts: event.item.ts }),
    slackApi<{ channel?: { name?: string } }>(env, "conversations.info", { channel: event.item.channel }),
    msg.user ? kumoUserFor(env, teamId, msg.user).then((u) => u.name) : Promise.resolve(""),
  ]);
  try {
    const result = await performCapture(
      env,
      user,
      {
        requestId: `slack-reaction:${event.item.channel}:${event.item.ts}`,
        text,
        title: titleFrom(text),
        source: { kind: "slack", ref: `slack:${teamId}:${event.item.channel}:${event.item.ts}`, url: link.permalink ?? null, label: [info.channel?.name ? `#${info.channel.name}` : "Slack", author].filter(Boolean).join(" · ") },
        target: { databaseId: db.id, rowId: preset.rowId, propertyId: preset.propertyId, mode: preset.mode },
        values: preset.defaults,
      },
      t,
    );
    await tell(`✅ ${escapeMrkdwn(t("「{0}」に入れました", result.createdRow ? db.title || t("無題") : result.title))} <${origin}/p/${encodeURIComponent(result.rowId)}|${escapeMrkdwn(t("Kumo で開く"))}>`);
  } catch (e) {
    await tell(`⚠️ ${escapeMrkdwn(e instanceof CaptureError ? e.message : t("入れられませんでした"))}`);
    if (!(e instanceof CaptureError)) throw e;
  }
}

/** モーダルに覚えておいた Kumo のユーザー（無効にされていたら null） */
async function userById(env: Env, id: string): Promise<User | null> {
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(id).first<UserRow>();
  const role = row && (await resolveAllowedRole(env, row.email));
  return row && role ? toUser({ ...row, role }) : null;
}

// ---------- 管理画面 ----------
export interface SlackSettings {
  /** このリアクションで入れる（絵文字の名前。既定は memo = 📝） */
  reaction: string;
  /** リアクションで入れる先（全員で使うプリセット） */
  reactionPresetId: string | null;
}
export const slackSettings = (env: Env) => getSetting<SlackSettings>(env, "slack", { reaction: "memo", reactionPresetId: null });

/** Kumo 用の Slack アプリのマニフェスト（このリンクから作れば、URL と権限は設定済み） */
export function slackManifest(origin: string, t: Translate) {
  return {
    display_information: { name: "Kumo", description: t("Slack のメッセージを Kumo のデータベースに入れます"), background_color: "#2563eb" },
    features: {
      bot_user: { display_name: "Kumo", always_online: false },
      shortcuts: [{ name: t("Kumo に入れる").slice(0, 24), type: "message", callback_id: CALLBACK_SHORTCUT, description: t("このメッセージを Kumo のデータベースに入れます") }],
    },
    oauth_config: { scopes: { bot: ["commands", "chat:write", "users:read", "users:read.email", "reactions:read", "channels:history", "groups:history", "channels:read", "groups:read"] } },
    settings: {
      event_subscriptions: { request_url: `${origin}/slack/events`, bot_events: ["reaction_added"] },
      interactivity: { is_enabled: true, request_url: `${origin}/slack/interactions`, message_menu_options_url: `${origin}/slack/options` },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

export const slackAdminRoutes = new Hono<AppEnv>();
slackAdminRoutes.get("/", async (c) => {
  const origin = originOf(c.env, c.req.raw);
  const manifest = slackManifest(origin, c.get("t"));
  const { results } = await c.env.DB.prepare(
    `SELECT cp.id, cp.name, d.title AS db_title FROM capture_presets cp JOIN pages d ON d.id = cp.database_id AND d.archived_at IS NULL WHERE cp.owner_id IS NULL ORDER BY cp.created_at`,
  ).all<{ id: string; name: string; db_title: string }>();
  const linked = await c.env.DB.prepare("SELECT count(*) AS n FROM slack_users WHERE user_id IS NOT NULL").first<number>("n");
  return c.json({
    configured: slackConfigured(c.env),
    manifestUrl: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`,
    urls: { events: `${origin}/slack/events`, interactions: `${origin}/slack/interactions`, options: `${origin}/slack/options` },
    settings: await slackSettings(c.env),
    presets: results.map((p) => ({ id: p.id, name: p.name, databaseTitle: p.db_title })),
    linkedUsers: linked ?? 0,
  });
});
slackAdminRoutes.put("/", async (c) => {
  const t = c.get("t");
  const body = await c.req.json<Partial<SlackSettings>>().catch(() => null);
  if (!body) return c.json({ error: "invalid_request" }, 400);
  const reaction = String(body.reaction ?? "memo").replace(/:/g, "").trim().slice(0, 60) || "memo";
  if (!/^[a-z0-9_+'-]+$/i.test(reaction)) return c.json({ error: t("絵文字の名前は :memo: のように英数字で入れてください") }, 400);
  const presetId = body.reactionPresetId || null;
  if (presetId) {
    const ok = await c.env.DB.prepare("SELECT 1 FROM capture_presets WHERE id = ? AND owner_id IS NULL").bind(presetId).first();
    if (!ok) return c.json({ error: t("全員で使う保存先を選んでください") }, 400);
  }
  await setSetting(c.env, "slack", { reaction, reactionPresetId: presetId } satisfies SlackSettings, c.get("user").id);
  return c.json({ ok: true });
});
