import { roomName, workspacePath } from "./lib/workspaces";
/**
 * 通知: Web Push（Kumo を閉じていても届く）と、開いている画面への知らせ（WorkspaceHub の notice）。
 * 有料の配信サービスは使わない。プッシュはブラウザの会社の無料の配信元に Worker から直接送る（lib/webpush.ts）。
 *
 * 送るのは、メンション・DM・自分のスレッド（参加している・お気に入り）への返信と、「すべてのメッセージ」にしたチャンネルの新しいメッセージ。
 *   - 通知をオフにした会話はメンションだけ
 *   - その会話を開いている人にはプッシュを送らない（画面のほうが知らせる）
 *   - 送る前に、その人が今もログインできて、その会話を見られるかを確かめる（外された人・外部ゲストのチャンネル外には送らない）
 *   - 端末の登録はログインに結びつける。ログアウトした・ログインが切れた端末には送らない（共用のパソコンに、前の人の通知を出さない）
 *   - 通知しない時間帯（その人のタイムゾーン）には送らない。内容を出さない設定なら「新しいメッセージがあります」だけ
 */
import { Hono } from "hono";
import { getServerByName } from "partyserver";
import { z } from "zod";
import type { AppEnv, Env } from "./env";
import { getPageAccess } from "./access";
import { devLoginEnabled, resolveAllowedRole, sessionRole, toUser, type UserRow } from "./auth";
import { notifyUsers } from "./hub";
import { translator, userLocale } from "./i18n";
import { getSetting } from "./lib/settings";
import { userTimeZone } from "./lib/time";
import { now } from "./lib/util";
import { generateVapidKeys, sendPush, type VapidKeys } from "./lib/webpush";

/** 1 人あたりの端末の登録の上限（古いものから消す） */
const MAX_SUBSCRIPTIONS = 10;
/**
 * 1 通のメッセージで送るプッシュの上限。Workers Free では、1 回の処理で外へ出せるリクエストが 50 まで。
 * メンション・DM を先に送り、上限を超えた分は開いている画面への知らせだけにする
 */
const MAX_PUSHES_PER_MESSAGE = 40;

export interface NotifySettings {
  /** 通知に内容（だれが・何を）を出す */
  preview: boolean;
  /** 通知しない時間帯（その人のタイムゾーンの 0〜23 時。両方 null なら無し） */
  quietStart: number | null;
  quietEnd: number | null;
}

export interface Notice {
  title: string;
  body: string;
  /** 開く場所（/chat/...） */
  url: string;
  /** 同じ会話の通知は置き換える */
  tag: string;
}

// ---------- VAPID の鍵（最初に要るときに作って D1 に保存。シークレットの設定は要らない） ----------
type StoredVapid = VapidKeys & { subject: string };

export async function vapidKeys(env: Env, origin?: string): Promise<StoredVapid> {
  const have = await getSetting<StoredVapid | null>(env, "push_vapid", null);
  if (have?.publicKey) return have;
  const keys = await generateVapidKeys();
  // sub は連絡先（この Kumo の URL）。同時に作られても、先に保存されたほうを使う
  const subject = env.APP_URL?.replace(/\/$/, "") || origin || "mailto:admin@kumo.invalid";
  await env.DB.prepare("INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES ('push_vapid', ?, NULL, ?) ON CONFLICT(key) DO NOTHING")
    .bind(JSON.stringify({ ...keys, subject }), now())
    .run();
  return (await getSetting<StoredVapid | null>(env, "push_vapid", null))!;
}

/** プッシュの配信元として受け付ける URL（ほかの URL には送らない。開発用ログインのときだけ localhost も） */
export function allowedEndpoint(endpoint: string, dev: boolean): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (dev && u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return true;
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname;
  return (
    h === "fcm.googleapis.com" ||
    h.endsWith(".push.services.mozilla.com") ||
    h === "web.push.apple.com" ||
    h.endsWith(".push.apple.com") ||
    h.endsWith(".notify.windows.com")
  );
}

// ---------- 設定 ----------
const DEFAULT_SETTINGS: NotifySettings = { preview: true, quietStart: null, quietEnd: null };

async function settingsOf(env: Env, userIds: string[]): Promise<Map<string, NotifySettings>> {
  if (!userIds.length) return new Map();
  const { results } = await env.DB.prepare("SELECT * FROM notify_settings WHERE user_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(userIds))
    .all<{ user_id: string; preview: number; quiet_start: number | null; quiet_end: number | null }>();
  return new Map(results.map((r) => [r.user_id, { preview: !!r.preview, quietStart: r.quiet_start, quietEnd: r.quiet_end }]));
}

/** 通知しない時間帯か（start〜end の時。日をまたいでもよい） */
export function inQuietHours(s: NotifySettings, timeZone: string, at = Date.now()): boolean {
  if (s.quietStart === null || s.quietEnd === null || s.quietStart === s.quietEnd) return false;
  let hour: number;
  try {
    hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone }).format(at));
  } catch {
    hour = new Date(at).getUTCHours();
  }
  return s.quietStart < s.quietEnd ? hour >= s.quietStart && hour < s.quietEnd : hour >= s.quietStart || hour < s.quietEnd;
}

// ---------- 送る ----------
export type NoticeReason = "mention" | "dm" | "reply" | "all";

/**
 * チャットの通知を送る（ChatRoom から）。reasons: 受け取る人と理由。
 * 内容は人ごとに作る（言語・内容を出すかの設定）。
 */
export async function deliverChatNotices(
  env: Env,
  n: { pageId: string; channelName: string; dm: boolean; senderName: string; text: string; url: string; reasons: Map<string, NoticeReason> },
): Promise<void> {
  const ids = [...n.reasons.keys()];
  if (!ids.length) return;
  const db = env.DB;
  const list = JSON.stringify(ids);
  const [{ results: users }, { results: muted }, { results: subs }, settings, viewing] = await Promise.all([
    db.prepare("SELECT * FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?))").bind(list).all<UserRow & { timezone: string | null; locale: string | null }>(),
    db.prepare("SELECT user_id FROM chat_members WHERE page_id = ? AND muted = 1 AND user_id IN (SELECT value FROM json_each(?))").bind(n.pageId, list).all<{ user_id: string }>(),
    db.prepare("SELECT * FROM push_subscriptions WHERE user_id IN (SELECT value FROM json_each(?))").bind(list).all<Subscription>(),
    settingsOf(env, ids),
    viewingUsers(env, n.pageId, ids),
  ]);
  const mutedSet = new Set(muted.map((m) => m.user_id));
  // 上限があるので、メンション・DM → 自分のスレッドへの返信 → 「すべてのメッセージ」の順に送る
  const rank = (id: string) => ({ mention: 0, dm: 0, reply: 1, all: 2 })[n.reasons.get(id)!];
  users.sort((a, b) => rank(a.id) - rank(b.id));
  let vapid: StoredVapid | null = null;
  let budget = MAX_PUSHES_PER_MESSAGE;
  for (const u of users) {
    const reason = n.reasons.get(u.id)!;
    if (mutedSet.has(u.id) && reason !== "mention") continue;
    // 今もログインできて、この会話を見られる人だけ
    const role = await resolveAllowedRole(env, u.email);
    if (!role) continue;
    const { access } = await getPageAccess(env, { ...toUser(u), role }, n.pageId);
    if (access === "none") continue;
    const s = settings.get(u.id) ?? DEFAULT_SETTINGS;
    if (inQuietHours(s, userTimeZone(env, u.timezone))) continue;
    const notice = noticeFor(env, u, s, n, reason);
    // 開いている画面へ（画面が、裏にあれば端末の通知、ほかの画面ならトーストで知らせる）
    await notifyUsers(env, [u.id], { type: "notice", ...notice });
    // その会話を開いている人には、プッシュは送らない
    if (viewing.has(u.id)) continue;
    for (const sub of subs.filter((x) => x.user_id === u.id)) {
      if (budget <= 0) break;
      if (!(await stillLoggedIn(env, sub))) continue;
      budget--;
      vapid ??= await vapidKeys(env);
      await pushTo(env, sub, notice, vapid);
    }
  }
}

function noticeFor(env: Env, u: UserRow & { locale: string | null }, s: NotifySettings, n: { channelName: string; dm: boolean; senderName: string; text: string; url: string; pageId: string }, reason: NoticeReason): Notice {
  const t = translator(userLocale(env, u.locale));
  const tag = `chat:${env.workspaceId ? `${env.workspaceId}:` : ""}${n.pageId}`;
  const url = workspacePath(env, n.url);
  if (!s.preview) return { title: "Kumo", body: t("新しいメッセージがあります"), url, tag };
  const text = [...n.text].length > 180 ? [...n.text].slice(0, 179).join("") + "…" : n.text;
  if (n.dm) return { title: n.senderName, body: text, url, tag };
  const title = reason === "reply" ? t("#{0} のスレッド", n.channelName) : `#${n.channelName}`;
  return { title, body: `${n.senderName}: ${text}`, url, tag };
}

interface Subscription {
  endpoint: string;
  user_id: string;
  session_id: string | null;
  p256dh: string;
  auth: string;
  failures: number;
}

/** 登録した端末のログインが今も有効か（切れていれば、その登録を消す） */
async function stillLoggedIn(env: Env, sub: Subscription): Promise<boolean> {
  if (sub.session_id && (await sessionRole(env, sub.session_id))) return true;
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
  return false;
}

async function pushTo(env: Env, sub: Subscription, notice: Notice, vapid: StoredVapid) {
  try {
    const res = await sendPush(sub, notice, vapid, vapid.subject);
    if (res.status === 404 || res.status === 410) {
      // 端末の登録がもう無い（ブラウザで通知を切った・アンインストールした）
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
    } else if (res.ok) {
      await env.DB.prepare("UPDATE push_subscriptions SET last_ok_at = ?, failures = 0 WHERE endpoint = ?").bind(now(), sub.endpoint).run();
    } else {
      console.warn("push failed", res.status, await res.text().catch(() => ""));
      await failed(env, sub);
    }
  } catch (e) {
    console.warn("push error", e);
    await failed(env, sub);
  }
}

/** 何度も届かない登録は消す */
async function failed(env: Env, sub: { endpoint: string; failures: number }) {
  if (sub.failures >= 9) await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
  else await env.DB.prepare("UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?").bind(sub.endpoint).run();
}

/** この会話を今開いている人（WorkspaceHub の在席。DM も含む。ほかの人には配らない情報） */
async function viewingUsers(env: Env, pageId: string, userIds: string[]): Promise<Set<string>> {
  try {
    const stub = await getServerByName(env.WorkspaceHub, roomName(env, "main"));
    const res = await stub.fetch("https://hub/viewing", { method: "POST", body: JSON.stringify({ pageId, userIds }) });
    return new Set(((await res.json()) as { userIds: string[] }).userIds);
  } catch {
    return new Set();
  }
}

// ---------- API（/api/notify） ----------
export const notifyRoutes = new Hono<AppEnv>();

notifyRoutes.get("/", async (c) => {
  const user = c.get("user");
  const origin = new URL(c.env.APP_URL || c.req.url).origin;
  const [vapid, settings, count] = await Promise.all([
    vapidKeys(c.env, origin),
    settingsOf(c.env, [user.id]),
    // ログインが切れた端末は数えない（次に送るときに消える）
    c.env.DB.prepare("SELECT count(*) AS n FROM push_subscriptions p JOIN sessions s ON s.id = p.session_id WHERE p.user_id = ? AND s.expires_at > ?").bind(user.id, now()).first<number>("n"),
  ]);
  return c.json({ vapidPublicKey: vapid.publicKey, settings: settings.get(user.id) ?? DEFAULT_SETTINGS, devices: count ?? 0 });
});

const hour = z.number().int().min(0).max(23).nullable();
notifyRoutes.put("/settings", async (c) => {
  const parsed = z.object({ preview: z.boolean(), quietStart: hour, quietEnd: hour }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const s = parsed.data;
  // 片方だけの時間帯は無し
  const both = s.quietStart !== null && s.quietEnd !== null;
  await c.env.DB.prepare(
    `INSERT INTO notify_settings (user_id, preview, quiet_start, quiet_end, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET preview = excluded.preview, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, updated_at = excluded.updated_at`,
  )
    .bind(c.get("user").id, s.preview ? 1 : 0, both ? s.quietStart : null, both ? s.quietEnd : null, now())
    .run();
  return c.json({ ok: true });
});

const subscriptionBody = z.object({
  endpoint: z.string().max(2000),
  keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/) }),
});

notifyRoutes.post("/subscriptions", async (c) => {
  const user = c.get("user");
  const parsed = subscriptionBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const { endpoint, keys } = parsed.data;
  const sessionId = c.get("session")?.sessionId;
  if (!sessionId) return c.json({ error: "unauthorized" }, 401);
  const t = c.get("t");
  if (!allowedEndpoint(endpoint, devLoginEnabled(c.env, new URL(c.req.url)))) return c.json({ error: t("この通知の送り先は使えません") }, 400);
  const db = c.env.DB;
  await db
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, session_id, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth,
         user_agent = excluded.user_agent, failures = 0`,
    )
    .bind(endpoint, user.id, sessionId, keys.p256dh, keys.auth, (c.req.header("user-agent") ?? "").slice(0, 300), now())
    .run();
  // 多すぎる登録は古いものから消す
  await db
    .prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT ${MAX_SUBSCRIPTIONS})`)
    .bind(user.id, user.id)
    .run();
  return c.json({ ok: true }, 201);
});

notifyRoutes.delete("/subscriptions", async (c) => {
  const parsed = z.object({ endpoint: z.string().max(2000) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(parsed.data.endpoint, c.get("user").id).run();
  return c.json({ ok: true });
});

/** テストの通知を自分に送る（開いている画面と、登録した端末のすべてへ） */
notifyRoutes.post("/test", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const notice: Notice = { title: "Kumo", body: t("テストの通知です。届いていれば設定は完了です。"), url: workspacePath(c.env, "/chat"), tag: `kumo:test${c.env.workspaceId ? `:${c.env.workspaceId}` : ""}` };
  await notifyUsers(c.env, [user.id], { type: "notice", ...notice });
  const { results } = await c.env.DB.prepare("SELECT * FROM push_subscriptions WHERE user_id = ?").bind(user.id).all<Subscription>();
  let devices = 0;
  for (const sub of results) {
    if (!(await stillLoggedIn(c.env, sub))) continue;
    await pushTo(c.env, sub, notice, await vapidKeys(c.env));
    devices++;
  }
  return c.json({ ok: true, devices });
});
