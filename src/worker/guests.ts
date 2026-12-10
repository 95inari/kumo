/**
 * 外部ゲスト: ワークスペースの外の人を、決めた非公開チャンネルだけに招く。
 *
 * 守りは重ねてある（どれか 1 つが抜けても漏れないように）。
 *   1. API: ゲストは GUEST_ROUTES に書いた API だけ。それ以外はすべて 403（guestGuard）。API を足してもゲストには閉じたまま
 *   2. 権限: getPageAccess / getAccessMap はゲストを最初に判定し、参加しているチャンネルだけ「編集」（access.ts）。フルにはしない
 *   3. 招待: トークンはハッシュだけを保存。1 回限り・期限つき・招待したメールアドレス（Google が確認済み）でしか受け取れない
 *   4. 役割: 有効な参加がなくなればゲストではなくなり、次のリクエストでログアウト扱い（auth.ts）。外したときは接続もすぐ切る
 *   5. 配信: WorkspaceHub はゲストにワークスペース全体の知らせを送らない。チャットの添付は、そのチャンネルを見られる人にだけ
 */
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { getServerByName } from "partyserver";
import type { GuestSettings } from "../shared/chat";
import type { User } from "../shared/types";
import { getAccessMap } from "./access";
import type { AppEnv, Env } from "./env";
import { memberRole, upsertUser, type UserRow } from "./auth";
import { isDemo } from "./lib/demo-flags";
import { disconnectUsers, notifyUsers } from "./hub";
import { getSetting } from "./lib/settings";
import { normEmail, now, sha256 } from "./lib/util";
import { roomName } from "./lib/workspaces";
import { clientInfo, logAccess, notifyAdmins } from "./security";
import { setSetting } from "./lib/settings";
import type { Translate } from "./i18n";

/** ゲストは 7 日でログインし直す（延長しない） */
export const GUEST_SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
/** 招待リンクの期限 */
export const INVITE_TTL = 7 * 24 * 60 * 60 * 1000;
/** 招待リンクを開いてからログインを終えるまで覚えておくクッキー（/auth の下だけで送る） */
export const INVITE_COOKIE = "kumo_invite";

export const DEFAULT_GUEST_SETTINGS: GuestSettings = { enabled: false, inviters: "owners", maxGuests: 100, allowDomains: [], denyDomains: [] };

export async function guestSettings(env: Env): Promise<GuestSettings> {
  return { ...DEFAULT_GUEST_SETTINGS, ...(await getSetting<Partial<GuestSettings>>(env, "guests", {})) };
}

/** 外部ゲストが使えるか（デモでは使わない） */
export async function guestsEnabled(env: Env): Promise<boolean> {
  return !isDemo(env) && (await guestSettings(env)).enabled;
}

// ---------- 1. API の許可リスト ----------

/** ゲストが呼べる API（メソッドとパス）。ここにないものはすべて 403 */
const GUEST_ROUTES: [string, RegExp][] = [
  ["GET", /^\/api\/me$/],
  ["PATCH", /^\/api\/me$/],
  ["GET", /^\/api\/users$/],
  ["GET", /^\/api\/notifications$/],
  ["POST", /^\/api\/notifications\/read$/],
  ["GET", /^\/api\/chat\/overview$/],
  ["GET", /^\/api\/chat\/channels\/[\w-]+$/],
  ["GET", /^\/api\/chat\/channels\/[\w-]+\/members$/],
  ["GET", /^\/api\/chat\/channels\/[\w-]+\/bookmarks$/],
  ["PATCH", /^\/api\/chat\/channels\/[\w-]+\/me$/],
  ["PUT", /^\/api\/chat\/order$/],
  ["GET", /^\/api\/chat\/threads$/],
  ["POST", /^\/api\/chat\/threads\/star$/],
  ["GET", /^\/api\/chat\/activity$/],
  ["POST", /^\/api\/chat\/activity\/[\w-]+\/read$/],
  ["GET", /^\/api\/chat\/saved$/],
  ["POST", /^\/api\/chat\/saved$/],
  ["DELETE", /^\/api\/chat\/saved\/[\w-]+\/\d+$/],
  ["POST", /^\/api\/files$/],
  ["GET", /^\/api\/notify$/],
  ["PUT", /^\/api\/notify\/settings$/],
  ["POST", /^\/api\/notify\/subscriptions$/],
  ["DELETE", /^\/api\/notify\/subscriptions$/],
  ["POST", /^\/api\/notify\/test$/],
];

export function guestMayCall(method: string, path: string): boolean {
  // 変わった書き方のパス（%・..・// など）は通さない
  if (!/^\/api(\/[\w-]+)+$/.test(path)) return false;
  const m = method === "HEAD" ? "GET" : method;
  return GUEST_ROUTES.some(([rm, re]) => rm === m && re.test(path));
}

/** requireAuth のあとに置く。ゲストは許可リストの API だけ */
export const guestGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user")?.role === "guest" && !guestMayCall(c.req.method, c.req.path)) return c.json({ error: "forbidden" }, 403);
  await next();
};

// ---------- 2. ゲストが参加しているチャンネル ----------

/** 有効な参加（期限内・非公開でゲスト可のチャンネル・ゴミ箱にない）だけを選ぶ条件 */
const ACTIVE = `JOIN pages p ON p.id = g.page_id AND p.type = 'chat' AND p.dm = 0 AND p.restricted = 1 AND p.archived_at IS NULL
  JOIN chat_members m ON m.page_id = g.page_id AND m.user_id = g.user_id
  JOIN chat_heads h ON h.page_id = g.page_id AND h.guests_allowed = 1`;

export async function guestChannelIds(env: Env, userId: string): Promise<string[]> {
  if (!(await guestsEnabled(env))) return [];
  const { results } = await env.DB.prepare(`SELECT g.page_id FROM guest_channels g ${ACTIVE} WHERE g.user_id = ? AND (g.expires_at IS NULL OR g.expires_at > ?)`)
    .bind(userId, now())
    .all<{ page_id: string }>();
  return results.map((r) => r.page_id);
}

/** このメールアドレスの人に有効な参加があるか（auth.ts の役割の判定から呼ぶ） */
export async function hasGuestAccess(env: Env, email: string): Promise<boolean> {
  if (!(await guestsEnabled(env))) return false;
  const row = await env.DB.prepare(
    `SELECT 1 FROM users u JOIN guest_channels g ON g.user_id = u.id ${ACTIVE} WHERE u.email = ? AND u.disabled = 0 AND (g.expires_at IS NULL OR g.expires_at > ?) LIMIT 1`,
  )
    .bind(email, now())
    .first();
  return !!row;
}

/** ゲストの、このページへの権限（参加しているチャンネルだけ編集。ほかは「無い」ことにする） */
export async function guestPageAccess(env: Env, user: User, pageId: string) {
  const ids = await guestChannelIds(env, user.id);
  return ids.includes(pageId) ? { access: "edit" as const, exists: true, archived: false } : { access: "none" as const, exists: false, archived: false };
}

/** ゲストと同じチャンネルにいる人（ゲスト本人を含む） */
export async function guestPeers(env: Env, userId: string): Promise<string[]> {
  const ids = await guestChannelIds(env, userId);
  if (!ids.length) return [userId];
  const { results } = await env.DB.prepare("SELECT DISTINCT user_id FROM chat_members WHERE page_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(ids))
    .all<{ user_id: string }>();
  return [...new Set([userId, ...results.map((r) => r.user_id)])];
}

// ---------- 3. 招待 ----------

export interface InviteRow {
  id: string;
  token_hash: string;
  email: string;
  page_id: string;
  invited_by: string;
  access_days: number | null;
  created_at: number;
  expires_at: number;
  accepted_at: number | null;
  accepted_by: string | null;
  revoked_at: number | null;
  revoked_by: string | null;
}

/** 招待リンクのトークンの形（randomToken(32) = base64url 43 文字） */
export const isInviteToken = (s: string | undefined | null): s is string => !!s && /^[A-Za-z0-9_-]{43}$/.test(s);

/** まだ使える招待 */
export async function openInvite(env: Env, token: string): Promise<InviteRow | null> {
  if (!isInviteToken(token)) return null;
  const row = await env.DB.prepare("SELECT * FROM guest_invites WHERE token_hash = ?").bind(await sha256(token)).first<InviteRow>();
  if (!row || row.accepted_at || row.revoked_at || row.expires_at < now()) return null;
  return row;
}

/** 招待できるチャンネルか（非公開・ゲスト可・ゴミ箱にない） */
export async function guestChannel(env: Env, pageId: string) {
  return env.DB.prepare(
    `SELECT p.id, p.title, p.created_by FROM pages p JOIN chat_heads h ON h.page_id = p.id AND h.guests_allowed = 1
     WHERE p.id = ? AND p.type = 'chat' AND p.dm = 0 AND p.restricted = 1 AND p.archived_at IS NULL`,
  )
    .bind(pageId)
    .first<{ id: string; title: string; created_by: string | null }>();
}

/** この人がこのチャンネルに外部ゲストを招待できるか（設定の「招待できる人」） */
export function mayInvite(user: Pick<User, "id" | "role">, channelCreatedBy: string | null, settings: GuestSettings): boolean {
  if (user.role === "admin") return true;
  return user.role === "member" && settings.inviters === "owners" && channelCreatedBy === user.id;
}

/** 有効な参加があるゲストの数 */
export async function activeGuestCount(env: Env): Promise<number> {
  return (
    (await env.DB.prepare(`SELECT count(DISTINCT g.user_id) AS n FROM guest_channels g ${ACTIVE} WHERE g.expires_at IS NULL OR g.expires_at > ?`).bind(now()).first<number>("n")) ?? 0
  );
}

const domainOf = (email: string) => email.split("@")[1] ?? "";

/** このメールアドレスを外部ゲストとして招待できるか（できないときは理由） */
export async function checkGuestEmail(env: Env, email: string, settings: GuestSettings, t: Translate): Promise<string | null> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) return t("メールアドレスを確かめてください");
  const domain = domainOf(email);
  if (settings.allowDomains.length && !settings.allowDomains.includes(domain)) return t("このドメインのメールアドレスは招待できません（管理者の設定）");
  if (settings.denyDomains.includes(domain)) return t("このドメインのメールアドレスは招待できません（管理者の設定）");
  if (await memberRole(env, email)) return t("この人は Kumo のメンバーです。メンバーとしてチャンネルに追加してください");
  const disabled = await env.DB.prepare("SELECT 1 FROM users WHERE email = ? AND disabled = 1").bind(email).first();
  if (disabled) return t("この人は管理者に外されています。招待するには管理者に相談してください");
  return null;
}

/** 招待を受け取る（Google のログインと開発用ログインから呼ぶ）。email は確認済みのもの */
export async function acceptInvite(
  c: Context<AppEnv>,
  token: string,
  profile: { email: string; name?: string; picture?: string },
): Promise<{ ok: true; user: User; pageId: string } | { ok: false; error: "invite_invalid" | "invite_email" | "invite_closed" }> {
  const env = c.env;
  const inv = await openInvite(env, token);
  if (!inv) return { ok: false, error: "invite_invalid" };
  const email = normEmail(profile.email);
  // 招待したメールアドレスの本人だけ（リンクが転送されても、ほかの人は入れない）。招待は使わずに残す
  if (email !== inv.email) return { ok: false, error: "invite_email" };
  const settings = await guestSettings(env);
  const channel = await guestChannel(env, inv.page_id);
  if (isDemo(env) || !settings.enabled || !channel) return { ok: false, error: "invite_closed" };
  // 招待した人が、今も招待できる人か（外された人・招待できなくなった人の招待は使えない）
  const inviterRow = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(inv.invited_by).first<UserRow>();
  const inviterRole = inviterRow ? await memberRole(env, inviterRow.email) : null;
  if (!inviterRow || !inviterRole || !mayInvite({ id: inviterRow.id, role: inviterRole }, channel.created_by, settings)) return { ok: false, error: "invite_closed" };
  const existing = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<UserRow>();
  if (existing?.disabled) return { ok: false, error: "invite_closed" };
  const member = await memberRole(env, email);
  if (!member) {
    // 新しいゲストなら人数の上限を確かめる
    const already = existing ? await env.DB.prepare("SELECT 1 FROM guest_channels WHERE user_id = ? LIMIT 1").bind(existing.id).first() : null;
    if (!already && (await activeGuestCount(env)) >= settings.maxGuests) return { ok: false, error: "invite_closed" };
  }
  // 1 回だけ成功する（同時に開かれても、受け取れるのは 1 回）
  const at = now();
  const claimed = await env.DB.prepare("UPDATE guest_invites SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?")
    .bind(at, inv.id, at)
    .run();
  if (!claimed.meta.changes) return { ok: false, error: "invite_invalid" };

  const db = env.DB;
  let user: User;
  if (member) {
    // ワークスペースのメンバーなら、ふつうに非公開チャンネルへ参加させる（ゲストにはしない）
    user = await upsertUser(env, profile, member);
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(inv.page_id, user.id, at),
      db.prepare("INSERT OR IGNORE INTO page_permissions (page_id, email, access) VALUES (?, ?, 'edit')").bind(inv.page_id, email),
    ]);
  } else {
    user = await upsertUser(env, profile, "guest");
    const expires = inv.access_days ? at + inv.access_days * 86400e3 : null;
    await db.batch([
      db.prepare(
        `INSERT INTO guest_channels (user_id, page_id, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, page_id) DO UPDATE SET invited_by = excluded.invited_by, expires_at = excluded.expires_at`,
      ).bind(user.id, inv.page_id, inv.invited_by, at, expires),
      db.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(inv.page_id, user.id, at),
    ]);
  }
  await db.prepare("UPDATE guest_invites SET accepted_by = ? WHERE id = ?").bind(user.id, inv.id).run();
  const info = clientInfo(c.req.raw);
  await logAccess(env, { event: "guest_joined", info, userId: user.id, email, detail: `#${channel.title}` });
  if (!member) {
    c.executionCtx.waitUntil(
      notifyAdmins(env, (t) => t("外部ゲストの {0}（{1}）が #{2} に参加しました（招待: {3}）", user.name, email, channel.title, inviterRow.name)).catch(() => {}),
    );
  }
  await sync(env, inv.page_id);
  return { ok: true, user, pageId: inv.page_id };
}

/** チャンネルの参加者に、チャットの一覧を読み直してもらう */
async function sync(env: Env, pageId: string) {
  const { results } = await env.DB.prepare("SELECT user_id FROM chat_members WHERE page_id = ?").bind(pageId).all<{ user_id: string }>();
  await notifyUsers(env, results.map((r) => r.user_id), { type: "chat-sync", pageId });
}

// ---------- 4. 外す・追い出す ----------

/** チャンネルの部屋と WorkspaceHub から、この人たちの接続をすぐ切る */
export async function kick(env: Env, userIds: string[], pageIds: string[]) {
  if (!userIds.length) return;
  const body = JSON.stringify({ userIds });
  for (const pageId of pageIds) {
    await (await getServerByName(env.ChatRoom, roomName(env, pageId))).fetch("https://do/kick", { method: "POST", body }).catch((e) => console.warn("kick room", e));
  }
  await disconnectUsers(env, userIds);
}

/**
 * ゲストをチャンネルから外す。参加がなくなればログインも消す（次のリクエストからログアウト扱い）。
 * by: 外した人（記録用。期限切れなら null）
 */
export async function removeGuest(env: Env, userId: string, pageIds: string[], by: string | null, reason: string) {
  if (!pageIds.length) return;
  const db = env.DB;
  const ids = JSON.stringify(pageIds);
  await db.batch([
    db.prepare("DELETE FROM guest_channels WHERE user_id = ? AND page_id IN (SELECT value FROM json_each(?))").bind(userId, ids),
    db.prepare("DELETE FROM chat_members WHERE user_id = ? AND page_id IN (SELECT value FROM json_each(?))").bind(userId, ids),
    db.prepare("DELETE FROM chat_threads WHERE user_id = ? AND page_id IN (SELECT value FROM json_each(?))").bind(userId, ids),
    db.prepare("DELETE FROM chat_saved WHERE user_id = ? AND page_id IN (SELECT value FROM json_each(?))").bind(userId, ids),
  ]);
  const left = await db.prepare("SELECT count(*) AS n FROM guest_channels WHERE user_id = ?").bind(userId).first<number>("n");
  const u = await db.prepare("SELECT email, role FROM users WHERE id = ?").bind(userId).first<{ email: string; role: string }>();
  if (!left && u?.role === "guest") {
    await db.batch([db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId), db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(userId)]);
  }
  await logAccess(env, { event: "guest_removed", userId: by, email: u?.email ?? null, detail: reason });
  await kick(env, [userId], pageIds);
  for (const p of pageIds) await sync(env, p);
}

/** このチャンネルのゲストを全員外し、使われていない招待を取り消す（ゲスト可をやめたとき・非公開でなくなったとき） */
export async function closeGuestChannel(env: Env, pageId: string, by: string | null) {
  const { results } = await env.DB.prepare("SELECT user_id FROM guest_channels WHERE page_id = ?").bind(pageId).all<{ user_id: string }>();
  for (const r of results) await removeGuest(env, r.user_id, [pageId], by, "channel_closed");
  await env.DB.prepare("UPDATE guest_invites SET revoked_at = ?, revoked_by = ? WHERE page_id = ? AND accepted_at IS NULL AND revoked_at IS NULL").bind(now(), by, pageId).run();
}

/** 毎時: 期限が切れた参加を外す */
export async function expireGuests(env: Env) {
  const { results } = await env.DB.prepare("SELECT user_id, page_id FROM guest_channels WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 200").bind(now()).all<{ user_id: string; page_id: string }>();
  for (const r of results) await removeGuest(env, r.user_id, [r.page_id], null, "expired");
}

/** 外部ゲストをやめたとき: 全員の接続を切る（ログインは役割の判定で無効になる） */
export async function kickAllGuests(env: Env) {
  const { results } = await env.DB.prepare("SELECT user_id, page_id FROM guest_channels").all<{ user_id: string; page_id: string }>();
  const users = [...new Set(results.map((r) => r.user_id))];
  const pages = [...new Set(results.map((r) => r.page_id))];
  await kick(env, users, pages);
}

/** 画面に出すメールアドレス（招待リンクを開いた人に、どのアカウントでログインするかを伝える） */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, local.length - 2)))}@${domain}`;
}

// ---------- 管理者: 設定・一覧・外す（/api/admin/guests。requireAdmin の下） ----------
export const guestAdminRoutes = new Hono<AppEnv>();

guestAdminRoutes.get("/", async (c) => {
  const env = c.env;
  type Row = { id: string; name: string; email: string; last_login_at: number | null; page_id: string; title: string; expires_at: number | null; joined_at: number; invited_by: string | null };
  const [{ results: rows }, { results: invites }, access] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.last_login_at, g.page_id, p.title, g.expires_at, g.created_at AS joined_at, g.invited_by
       FROM guest_channels g JOIN users u ON u.id = g.user_id JOIN pages p ON p.id = g.page_id ORDER BY u.name, p.title`,
    ).all<Row>(),
    env.DB.prepare(
      `SELECT i.id, i.email, i.page_id, p.title, i.invited_by, i.created_at, i.expires_at FROM guest_invites i JOIN pages p ON p.id = i.page_id
       WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC LIMIT 200`,
    )
      .bind(now())
      .all<{ id: string; email: string; page_id: string; title: string; invited_by: string; created_at: number; expires_at: number }>(),
    getAccessMap(env, c.get("user")),
  ]);
  const guests = new Map<string, { id: string; name: string; email: string; lastLoginAt: number | null; channels: { id: string; name: string; expiresAt: number | null; joinedAt: number; invitedBy: string | null }[] }>();
  for (const r of rows) {
    if (access.get(r.page_id) === "none") continue;
    const g = guests.get(r.id) ?? { id: r.id, name: r.name, email: r.email, lastLoginAt: r.last_login_at, channels: [] };
    g.channels.push({ id: r.page_id, name: r.title, expiresAt: r.expires_at, joinedAt: r.joined_at, invitedBy: r.invited_by });
    guests.set(r.id, g);
  }
  return c.json({
    settings: await guestSettings(env),
    demo: isDemo(env),
    guests: [...guests.values()],
    invites: invites.filter((i) => access.get(i.page_id) !== "none").map((i) => ({ id: i.id, email: i.email, channel: { id: i.page_id, name: i.title }, invitedBy: i.invited_by, createdAt: i.created_at, expiresAt: i.expires_at })),
  });
});

const domainList = z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(200);
const settingsBody = z.object({
  enabled: z.boolean(),
  inviters: z.enum(["owners", "admins"]),
  maxGuests: z.number().int().min(1).max(10000),
  allowDomains: domainList,
  denyDomains: domainList,
});

guestAdminRoutes.put("/settings", async (c) => {
  if (isDemo(c.env)) return c.json({ error: "demo" }, 403);
  const parsed = settingsBody.safeParse(await c.req.json().catch(() => null));
  const t = c.get("t");
  if (!parsed.success) return c.json({ error: t("ドメインの書き方を確かめてください（例: example.com）") }, 400);
  const before = await guestSettings(c.env);
  await setSetting(c.env, "guests", parsed.data, c.get("user").id);
  // オフにしたら、つながっているゲストもすぐに切る（ログインは役割の判定で無効になる）
  if (before.enabled && !parsed.data.enabled) await kickAllGuests(c.env);
  return c.json({ ok: true });
});

/** 使われていない招待を取り消す */
guestAdminRoutes.delete("/invites/:id", async (c) => {
  const user = c.get("user");
  const r = await c.env.DB.prepare("UPDATE guest_invites SET revoked_at = ?, revoked_by = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email")
    .bind(now(), user.id, c.req.param("id"))
    .first<{ email: string }>();
  if (r) await logAccess(c.env, { event: "invite_revoked", info: clientInfo(c.req.raw), userId: user.id, email: r.email });
  return c.json({ ok: true });
});

/** ゲストをすべてのチャンネルから外す */
guestAdminRoutes.delete("/:userId", async (c) => {
  const userId = c.req.param("userId");
  const { results } = await c.env.DB.prepare("SELECT page_id FROM guest_channels WHERE user_id = ?").bind(userId).all<{ page_id: string }>();
  await removeGuest(c.env, userId, results.map((r) => r.page_id), c.get("user").id, "removed_by_admin");
  return c.json({ ok: true });
});
