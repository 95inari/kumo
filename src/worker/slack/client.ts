/**
 * Slack とのやりとりの下回り: リクエストの署名の確認・Web API の呼び出し・ユーザーの対応づけ・本文の変換。
 *
 * Kumo の Slack アプリは、Kumo ごとに自分のワークスペースで作る「社内アプリ」（管理画面のリンクから作る）。
 * 組織外に配るアプリではないので、Slack の配布アプリ向けの制限（履歴の読み取り回数など）は受けない。
 */
import type { User } from "../../shared/types";
import { resolveAllowedRole, toUser, type UserRow } from "../auth";
import type { Env } from "../env";

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const slackConfigured = (env: Env) => !!env.SLACK_BOT_TOKEN && !!env.SLACK_SIGNING_SECRET;

/** Slack からのリクエストか（署名と、5 分以内の時刻）を確かめる */
export async function verifySlack(env: Env, req: Request, body: string): Promise<boolean> {
  const secret = env.SLACK_SIGNING_SECRET;
  const ts = req.headers.get("x-slack-request-timestamp");
  const sig = req.headers.get("x-slack-signature");
  if (!secret || !ts || !sig || !/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = enc.encode("v0=" + hex(await crypto.subtle.sign("HMAC", key, enc.encode(`v0:${ts}:${body}`))));
  const given = enc.encode(sig);
  return expected.byteLength === given.byteLength && crypto.subtle.timingSafeEqual(expected, given);
}

/** Slack の Web API（フォーム形式で送る。view などのオブジェクトは JSON 文字列にする） */
export async function slackApi<T = Record<string, unknown>>(env: Env, method: string, params: Record<string, unknown>): Promise<T & { ok: boolean; error?: string }> {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.set(k, typeof v === "string" ? v : JSON.stringify(v));
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, "content-type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const json = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as T & { ok: boolean; error?: string };
  if (!json.ok) console.warn("slack api", method, json.error);
  return json;
}

/** response_url（ショートカットなどで渡される返信先）に、本人だけに見えるメッセージを送る */
export async function respond(responseUrl: string | null | undefined, text: string) {
  if (!responseUrl || !responseUrl.startsWith("https://hooks.slack.com/")) return;
  await fetch(responseUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }) }).catch(
    (e) => console.warn("slack respond failed", e),
  );
}

interface SlackUserRow {
  slack_user_id: string;
  user_id: string | null;
  name: string;
  checked_at: number;
}

/**
 * Slack のユーザー → Kumo のユーザー（Slack のメールアドレスと同じ Kumo のアカウント）。
 * 見つからなければ null。結果は覚えておき、見つかったものは 1 日、見つからなかったものは 1 時間で確かめ直す。
 */
export async function kumoUserFor(env: Env, teamId: string, slackUserId: string): Promise<{ user: User | null; email: string | null; name: string }> {
  const cached = await env.DB.prepare("SELECT slack_user_id, user_id, name, checked_at FROM slack_users WHERE slack_user_id = ?").bind(slackUserId).first<SlackUserRow>();
  const fresh = cached && Date.now() - cached.checked_at < (cached.user_id ? 86400e3 : 3600e3);
  let userId = cached?.user_id ?? null;
  let email: string | null = null;
  let name = cached?.name ?? "";
  if (!fresh) {
    const info = await slackApi<{ user?: { real_name?: string; name?: string; profile?: { email?: string; display_name?: string; real_name?: string } } }>(env, "users.info", { user: slackUserId });
    email = info.user?.profile?.email?.toLowerCase() ?? null;
    name = info.user?.profile?.display_name || info.user?.profile?.real_name || info.user?.real_name || info.user?.name || slackUserId;
    userId = null;
    if (email && (await resolveAllowedRole(env, email))) {
      userId = (await env.DB.prepare("SELECT id FROM users WHERE email = ? AND disabled = 0").bind(email).first<string>("id")) ?? null;
    }
    await env.DB.prepare(
      `INSERT INTO slack_users (slack_user_id, team_id, user_id, email, name, checked_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(slack_user_id) DO UPDATE SET team_id = excluded.team_id, user_id = excluded.user_id, email = excluded.email, name = excluded.name, checked_at = excluded.checked_at`,
    )
      .bind(slackUserId, teamId, userId, email, name, Date.now())
      .run();
  }
  if (!userId) return { user: null, email, name };
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(userId).first<UserRow>();
  const role = row && (await resolveAllowedRole(env, row.email));
  return { user: row && role ? toUser({ ...row, role }) : null, email: row?.email ?? email, name };
}

/** Slack の表示名（メンションの置き換え用。覚えておいた名前を優先） */
async function slackName(env: Env, teamId: string, slackUserId: string): Promise<string> {
  const cached = await env.DB.prepare("SELECT name FROM slack_users WHERE slack_user_id = ?").bind(slackUserId).first<string>("name");
  if (cached) return cached;
  return (await kumoUserFor(env, teamId, slackUserId)).name;
}

/** Slack の mrkdwn（<@U123>、<https://…|ラベル> など）を読みやすい文字にする */
export async function slackToPlain(env: Env, teamId: string, text: string): Promise<string> {
  const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))].slice(0, 10);
  const names = new Map<string, string>();
  for (const id of ids) names.set(id, await slackName(env, teamId, id));
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]*)>/g, "$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/<mailto:([^|>]+)\|[^>]*>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** メッセージ 1 件を読む（スレッドの返信も） */
export async function fetchMessage(env: Env, channel: string, ts: string): Promise<{ text: string; user?: string; thread_ts?: string } | null> {
  type Msg = { ts: string; text: string; user?: string; thread_ts?: string };
  const hist = await slackApi<{ messages?: Msg[] }>(env, "conversations.history", { channel, latest: ts, oldest: ts, inclusive: "true", limit: "1" });
  const found = hist.messages?.find((m) => m.ts === ts);
  if (found) return found;
  const replies = await slackApi<{ messages?: Msg[] }>(env, "conversations.replies", { channel, ts, latest: ts, oldest: ts, inclusive: "true", limit: "1" });
  return replies.messages?.find((m) => m.ts === ts) ?? null;
}
