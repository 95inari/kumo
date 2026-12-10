import { roomName, workspaceUrl } from "../lib/workspaces";
/**
 * チャット（Slack 風）の API（/api/chat）。メッセージのやりとりは WebSocket（/parties/chat-room/:id → ChatRoom）。
 *
 *   GET    /overview                        サイドバー: 参加しているチャンネル・DM と、未読
 *   GET    /browse                          チャンネルを探す
 *   POST   /channels                        チャンネルを作る
 *   PATCH  /channels/:id                    名前・トピック・非公開・全員参加
 *   POST   /channels/:id/join | /leave      参加する・抜ける
 *   PATCH  /channels/:id/me                 通知を止める・スター
 *   PUT    /order                           サイドバーの並び順（ドラッグで並べた順。reset で名前順に戻す）
 *   GET    /channels/:id/members            参加者
 *   POST   /channels/:id/members            招待する
 *   DELETE /channels/:id/members/:userId    外す
 *   POST   /dms                             DM を開く（同じ顔ぶれなら同じ DM）
 *   GET    /channels/:id                    会話 1 つの情報（ヘッダー・詳細）
 *   GET|POST /channels/:id/bookmarks, PATCH|DELETE /channels/:id/bookmarks/:bookmarkId  共有ブックマーク
 *   PATCH  /channels/:id/bookmarks/:bookmarkId/position    共有ブックマークの並べ替え・移動
 *   GET|POST /channels/:id/invites, DELETE /channels/:id/invites/:inviteId   外部ゲストの招待（guests.ts）
 *   GET    /threads                         参加しているスレッドと、お気に入りのスレッド
 *   POST   /threads/star                    スレッドをお気に入りにする・外す
 *   GET    /activity                        メンション・返信
 *   POST   /activity/:id/read               1 件を既読に
 *   GET    /saved, POST /saved, DELETE /saved/:pageId/:seq   保存したメッセージ
 *
 * チャンネルはページ（type = 'chat'）。非公開チャンネルは「権限を絞ったページ」で、参加者に編集の権限を付ける。
 * DM（pages.dm = 1）は参加者だけが見られる（管理者でも見られない。access.ts）。
 * 外部ゲストは、この中の一部の API だけを使える（guests.ts の許可リスト）。
 */
import { Hono, type Context } from "hono";
import { getServerByName } from "partyserver";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { Access, User } from "../../shared/types";
import {
  channelName,
  type ChatActivityItem,
  type ChatBookmark,
  type ChatBrowseItem,
  type ChatChannelDetail,
  type ChatConversation,
  type ChatOverview,
  type ChatSavedItem,
  type ChatThreadItem,
  type GuestInvite,
} from "../../shared/chat";
import { canAtLeast, getAccessMap, getPageAccess } from "../access";
import { toUser, type UserRow } from "../auth";
import { notify, notifyUsers } from "../hub";
import { getPageRow, insertPage, type PageRow } from "../lib/pages";
import { ftsSetTitle } from "../lib/fts";
import { newId, now, randomToken, sha256 } from "../lib/util";
import { logAccess, clientInfo } from "../security";
import { INVITE_TTL, activeGuestCount, checkGuestEmail, closeGuestChannel, guestSettings, mayInvite, removeGuest } from "../guests";

export const chatRoutes = new Hono<AppEnv>();

const id = z.string().min(1).max(128);
const invalid = { error: "invalid_request" } as const;

type Fail = { error: string; status: 400 | 403 | 404 };

/** チャンネル（DM も）と、自分の権限。min に足りなければエラー */
async function channelFor(env: Env, user: User, pageId: string, min: Access, opts: { archived?: boolean } = {}): Promise<{ row: PageRow; access: Access } | Fail> {
  const row = await getPageRow(env, pageId);
  if (!row || row.type !== "chat" || (row.archived_at && !opts.archived)) return { error: "not_found", status: 404 };
  const { access } = await getPageAccess(env, user, pageId);
  if (access === "none") return { error: "not_found", status: 404 };
  if (!canAtLeast(access, min)) return { error: "forbidden", status: 403 };
  return { row, access };
}

/** 使えるユーザー（無効にされた人を除く） */
async function activeUsers(env: Env, ids: string[]): Promise<{ id: string; email: string; name: string; role: string }[]> {
  if (!ids.length) return [];
  const { results } = await env.DB.prepare("SELECT id, email, name, role FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(ids))
    .all<{ id: string; email: string; name: string; role: string }>();
  return results;
}

async function nameTaken(env: Env, name: string, except = ""): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 FROM pages WHERE type = 'chat' AND dm = 0 AND archived_at IS NULL AND lower(title) = lower(?) AND id != ?").bind(name, except).first());
}

/** チャンネルの持ち主（作った人か管理者）。非公開・全員参加・外部ゲストの切り替えと、人を外すことができる（ゲストは持ち主にならない） */
const isOwner = (user: User, row: PageRow) => user.role === "admin" || (user.role === "member" && row.created_by === user.id);

/** チャンネルの設定（chat_heads。無ければ既定） */
async function headOf(env: Env, pageId: string) {
  return (
    (await env.DB.prepare("SELECT topic, everyone, guests_allowed FROM chat_heads WHERE page_id = ?").bind(pageId).first<{ topic: string; everyone: number; guests_allowed: number }>()) ?? {
      topic: "",
      everyone: 0,
      guests_allowed: 0,
    }
  );
}

/** 自分のチャットの一覧を読み直してもらう */
const sync = (env: Env, userIds: string[], pageId: string, membershipChanged?: boolean) => notifyUsers(env, userIds, { type: "chat-sync", pageId, membershipChanged });

chatRoutes.get("/groups", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name FROM user_groups ORDER BY name, id").all<{ id: string; name: string }>();
  return c.json(results);
});

// ---------- サイドバー ----------
chatRoutes.get("/overview", async (c) => {
  const user = c.get("user");
  const env = c.env;
  type ConvRow = {
    id: string;
    title: string;
    dm: number;
    restricted: number;
    created_by: string | null;
    muted: number;
    notify_all: number;
    starred: number;
    position: number | null;
    last_seq: number;
    last_at: number;
    top_count: number;
    topic: string;
    everyone: number;
    guests_allowed: number;
    read_seq: number;
    read_count: number;
  };
  const [convs, notes, threads] = await env.DB.batch([
    env.DB.prepare(
      `WITH mine(page_id, muted, notify_all, starred, position) AS (
         SELECT page_id, muted, notify_all, starred, position FROM chat_members WHERE user_id = ?
         UNION ALL
         SELECT page_id, 0, 0, 0, NULL FROM chat_heads WHERE everyone = 1 AND page_id NOT IN (SELECT page_id FROM chat_members WHERE user_id = ?)
       )
       SELECT p.id, p.title, p.dm, p.restricted, p.created_by, mine.muted, mine.notify_all, mine.starred, mine.position,
         coalesce(h.last_seq, 0) AS last_seq, coalesce(h.last_at, p.created_at) AS last_at, coalesce(h.top_count, 0) AS top_count,
         coalesce(h.topic, '') AS topic, coalesce(h.everyone, 0) AS everyone, coalesce(h.guests_allowed, 0) AS guests_allowed,
         coalesce(r.last_seq, 0) AS read_seq, coalesce(r.read_count, 0) AS read_count
       FROM mine JOIN pages p ON p.id = mine.page_id AND p.type = 'chat' AND p.archived_at IS NULL
       LEFT JOIN chat_heads h ON h.page_id = p.id
       LEFT JOIN chat_reads r ON r.page_id = p.id AND r.user_id = ?`,
    ).bind(user.id, user.id, user.id),
    env.DB.prepare(
      `SELECT n.page_id, n.kind, count(*) AS n FROM notifications n JOIN pages p ON p.id = n.page_id AND p.type = 'chat' AND p.archived_at IS NULL
       WHERE n.user_id = ? AND n.read_at IS NULL AND n.kind IN ('mention', 'reply') GROUP BY n.page_id, n.kind`,
    ).bind(user.id),
    env.DB.prepare("SELECT page_id FROM chat_threads WHERE user_id = ? AND last_reply_at > read_at").bind(user.id),
  ]);
  const access = await getAccessMap(env, user);
  const can = (pageId: string) => (access.get(pageId) ?? "none") !== "none";
  const rows = (convs.results as ConvRow[]).filter((r) => can(r.id));
  // DM の参加者
  const dmIds = rows.filter((r) => r.dm).map((r) => r.id);
  const members = new Map<string, string[]>();
  if (dmIds.length) {
    const { results } = await env.DB.prepare("SELECT page_id, user_id FROM chat_members WHERE page_id IN (SELECT value FROM json_each(?)) ORDER BY joined_at")
      .bind(JSON.stringify(dmIds))
      .all<{ page_id: string; user_id: string }>();
    for (const m of results) members.set(m.page_id, [...(members.get(m.page_id) ?? []), m.user_id]);
  }
  const mentions = new Map<string, number>();
  let activityUnread = 0;
  for (const n of notes.results as { page_id: string; kind: string; n: number }[]) {
    if (!can(n.page_id)) continue;
    activityUnread += n.n;
    if (n.kind === "mention") mentions.set(n.page_id, (mentions.get(n.page_id) ?? 0) + n.n);
  }
  const conversations: ChatConversation[] = [];
  for (const r of rows) {
    // まだ何も書かれていない DM は、開いた人のサイドバーにだけ出す
    if (r.dm && r.last_seq === 0 && r.created_by !== user.id && !r.starred) continue;
    const unread = r.last_seq > r.read_seq;
    conversations.push({
      id: r.id,
      name: r.title,
      dm: !!r.dm,
      private: !r.dm && !!r.restricted,
      everyone: !r.dm && !!r.everyone,
      topic: r.topic,
      members: members.get(r.id) ?? [],
      createdBy: r.created_by,
      guests: !r.dm && !!r.guests_allowed,
      muted: !!r.muted,
      notifyAll: !r.dm && !!r.notify_all,
      starred: !!r.starred,
      position: r.position,
      unread,
      // 件数を数え始める前（0012 より前）に読んだチャンネルは、未読を 1 件として扱う
      unreadCount: !unread ? 0 : r.read_seq > 0 && r.read_count === 0 ? 1 : Math.max(1, r.top_count - r.read_count),
      mentions: mentions.get(r.id) ?? 0,
      lastAt: r.last_at,
    });
  }
  const threadsUnread = (threads.results as { page_id: string }[]).filter((t) => can(t.page_id)).length;
  return c.json({ conversations, threadsUnread, activityUnread } satisfies ChatOverview);
});

// ---------- チャンネルを探す ----------
chatRoutes.get("/browse", async (c) => {
  const user = c.get("user");
  const [list, users] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT p.id, p.title, p.restricted, p.created_at, p.created_by, coalesce(h.topic, '') AS topic, coalesce(h.everyone, 0) AS everyone,
         (SELECT count(*) FROM chat_members m WHERE m.page_id = p.id) AS member_count,
         EXISTS (SELECT 1 FROM chat_members m WHERE m.page_id = p.id AND m.user_id = ?) AS joined
       FROM pages p LEFT JOIN chat_heads h ON h.page_id = p.id
       WHERE p.type = 'chat' AND p.dm = 0 AND p.archived_at IS NULL ORDER BY p.title LIMIT 500`,
    ).bind(user.id),
    c.env.DB.prepare("SELECT count(*) AS n FROM users WHERE disabled = 0"),
  ]);
  const access = await getAccessMap(c.env, user);
  const everyoneCount = (users.results[0] as { n: number }).n;
  type Row = { id: string; title: string; restricted: number; created_at: number; created_by: string | null; topic: string; everyone: number; member_count: number; joined: number };
  const out = (list.results as Row[]).flatMap((r): ChatBrowseItem[] => {
    const canView = (access.get(r.id) ?? "none") !== "none";
    if (!canView && !r.restricted) return [];
    const everyone = !r.restricted && !!r.everyone;
    // 非公開チャンネルの名前と参加状態は一覧に出す。トピックなどは閲覧できる人にだけ返す。
    return [{
      id: r.id,
      name: r.title,
      private: !!r.restricted,
      everyone,
      canView,
      topic: canView ? r.topic : "",
      memberCount: canView ? (everyone ? everyoneCount : r.member_count) : null,
      joined: !!r.joined || everyone,
      ...(canView ? { createdAt: r.created_at, createdBy: r.created_by } : {}),
    }];
  });
  return c.json(out);
});

// ---------- チャンネルを作る・変える ----------
const createBody = z.object({
  name: z.string().max(200),
  private: z.boolean().optional(),
  topic: z.string().max(250).optional(),
  members: z.array(id).max(200).optional(),
});

chatRoutes.post("/channels", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const parsed = createBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const b = parsed.data;
  const name = channelName(b.name);
  if (!name) return c.json({ error: t("チャンネル名を入れてください") }, 400);
  if (await nameTaken(c.env, name)) return c.json({ error: t("同じ名前のチャンネルがあります") }, 409);
  const at = now();
  const pageId = newId();
  const members = await activeUsers(c.env, [...new Set([user.id, ...(b.members ?? [])])]);
  const db = c.env.DB;
  const extra: D1PreparedStatement[] = [
    db.prepare("INSERT INTO chat_heads (page_id, last_seq, last_at, topic) VALUES (?, 0, ?, ?)").bind(pageId, at, (b.topic ?? "").trim()),
    ...members.map((m) => db.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(pageId, m.id, at)),
  ];
  if (b.private) {
    // 非公開: ページの権限を絞り、招待した人に編集の権限を付ける（作った人は作った人としてフルアクセス）
    extra.push(db.prepare("UPDATE pages SET restricted = 1, default_access = 'none' WHERE id = ?").bind(pageId));
    for (const m of members) if (m.id !== user.id) extra.push(db.prepare("INSERT OR REPLACE INTO page_permissions (page_id, email, access) VALUES (?, ?, 'edit')").bind(pageId, m.email));
  }
  await insertPage(c.env, user, { id: pageId, type: "chat", parentId: null, title: name }, extra);
  await notify(c.env, { type: "pages" });
  await sync(c.env, members.map((m) => m.id), pageId);
  return c.json({ id: pageId, name }, 201);
});

const patchBody = z.object({
  name: z.string().max(200).optional(),
  topic: z.string().max(250).optional(),
  private: z.boolean().optional(),
  everyone: z.boolean().optional(),
  /** 外部ゲストを招待できる（非公開チャンネルだけ） */
  guests: z.boolean().optional(),
});

chatRoutes.patch("/channels/:id", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const pageId = c.req.param("id");
  const parsed = patchBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const b = parsed.data;
  const ch = await channelFor(c.env, user, pageId, "edit");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  if (ch.row.dm) return c.json({ error: t("ダイレクトメッセージは変更できません") }, 400);
  // 非公開・全員参加・外部ゲストの切り替えは、作った人と管理者だけ（公開のページはだれでもフルアクセスのため）
  if ((b.private !== undefined || b.everyone !== undefined || b.guests !== undefined) && !isOwner(user, ch.row)) return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const at = now();
  const stmts: D1PreparedStatement[] = [];
  const head = await headOf(c.env, pageId);
  const willPrivate = b.private ?? !!ch.row.restricted;
  const willEveryone = b.everyone ?? !!head.everyone;
  const hadGuests = !!head.guests_allowed;
  const willGuests = b.guests ?? hadGuests;
  if (willPrivate && willEveryone) return c.json({ error: t("非公開のチャンネルは、全員が参加するチャンネルにできません") }, 400);
  if (willGuests && !willPrivate) return c.json({ error: t("外部ゲストを招待できるのは非公開チャンネルだけです") }, 400);
  if (b.guests && !hadGuests) {
    const settings = await guestSettings(c.env);
    if (!settings.enabled) return c.json({ error: t("外部ゲストは、管理者が管理画面でオンにすると使えます") }, 400);
    if (!mayInvite(user, ch.row.created_by, settings)) return c.json({ error: "forbidden" }, 403);
  }
  if (b.guests !== undefined && b.guests !== hadGuests) {
    stmts.push(
      db.prepare("INSERT INTO chat_heads (page_id, last_seq, last_at, guests_allowed) VALUES (?, 0, ?, ?) ON CONFLICT(page_id) DO UPDATE SET guests_allowed = excluded.guests_allowed").bind(
        pageId,
        at,
        b.guests ? 1 : 0,
      ),
    );
  }
  if (b.name !== undefined) {
    const name = channelName(b.name);
    if (!name) return c.json({ error: t("チャンネル名を入れてください") }, 400);
    if (await nameTaken(c.env, name, pageId)) return c.json({ error: t("同じ名前のチャンネルがあります") }, 409);
    stmts.push(db.prepare("UPDATE pages SET title = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(name, at, user.id, pageId), ftsSetTitle(c.env, pageId, name));
  }
  if (b.topic !== undefined || b.everyone !== undefined) {
    stmts.push(
      db.prepare(
        `INSERT INTO chat_heads (page_id, last_seq, last_at, topic, everyone) VALUES (?, 0, ?, ?, ?)
         ON CONFLICT(page_id) DO UPDATE SET topic = coalesce(?, topic), everyone = coalesce(?, everyone)`,
      ).bind(pageId, at, (b.topic ?? "").trim(), b.everyone ? 1 : 0, b.topic === undefined ? null : b.topic.trim(), b.everyone === undefined ? null : b.everyone ? 1 : 0),
    );
  }
  if (b.private !== undefined && b.private !== !!ch.row.restricted) {
    if (b.private) {
      // 参加している人だけが見られるようにする
      const { results } = await db.prepare("SELECT u.email, u.id FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.page_id = ? AND u.disabled = 0").bind(pageId).all<{ email: string; id: string }>();
      stmts.push(db.prepare("UPDATE pages SET restricted = 1, default_access = 'none', updated_at = ? WHERE id = ?").bind(at, pageId));
      for (const m of results) if (m.id !== ch.row.created_by) stmts.push(db.prepare("INSERT OR IGNORE INTO page_permissions (page_id, email, access) VALUES (?, ?, 'edit')").bind(pageId, m.email));
    } else {
      stmts.push(
        db.prepare("UPDATE pages SET restricted = 0, default_access = 'edit', updated_at = ? WHERE id = ?").bind(at, pageId),
        db.prepare("DELETE FROM page_permissions WHERE page_id = ?").bind(pageId),
      );
    }
  }
  if (stmts.length) await db.batch(stmts);
  if (b.private !== undefined && b.private !== !!ch.row.restricted) {
    const room = await getServerByName(c.env.ChatRoom, roomName(c.env, pageId));
    await room.recheckConnections();
  }
  // 外部ゲストをやめたら、ゲストを全員外して招待も取り消す
  if (hadGuests && !willGuests) await closeGuestChannel(c.env, pageId, user.id);
  await notify(c.env, { type: "pages", ...(willPrivate ? {} : { ids: [pageId] }) });
  const { results } = await db.prepare("SELECT user_id FROM chat_members WHERE page_id = ?").bind(pageId).all<{ user_id: string }>();
  if (willEveryone || b.everyone === false) await notify(c.env, { type: "chat-sync", pageId: willPrivate ? "" : pageId });
  else await sync(c.env, results.map((r) => r.user_id), pageId);
  return c.json({ ok: true });
});

// ---------- 参加・抜ける・通知を止める ----------
chatRoutes.post("/channels/:id/join", async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("id");
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  if (ch.row.dm) return c.json(invalid, 400);
  await c.env.DB.prepare(`INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at)
    SELECT id, ?, ? FROM pages WHERE id = ? AND restricted = 0 AND dm = 0`).bind(user.id, now(), pageId).run();
  await sync(c.env, [user.id], pageId, true);
  return c.json({ ok: true });
});

chatRoutes.post("/channels/:id/leave", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const pageId = c.req.param("id");
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  if (ch.row.dm) return c.json(invalid, 400);
  const everyone = await c.env.DB.prepare("SELECT everyone FROM chat_heads WHERE page_id = ?").bind(pageId).first<number>("everyone");
  if (everyone) return c.json({ error: t("全員が参加するチャンネルからは抜けられません") }, 400);
  await removeMember(c.env, ch.row, user.id, user.email);
  return c.json({ ok: true });
});

/** 参加者から外す。非公開チャンネルなら接続も切る。 */
async function removeMember(env: Env, row: PageRow, userId: string, email: string, by: string | null = null) {
  // 外部ゲストは、参加と接続もすぐに外す（guests.ts）
  const guest = await env.DB.prepare("SELECT 1 FROM guest_channels WHERE user_id = ? AND page_id = ?").bind(userId, row.id).first();
  if (guest) return removeGuest(env, userId, [row.id], by, "removed");
  const stmts = [env.DB.prepare("DELETE FROM chat_members WHERE page_id = ? AND user_id = ?").bind(row.id, userId)];
  if (row.restricted) stmts.push(env.DB.prepare("DELETE FROM page_permissions WHERE page_id = ? AND email = ?").bind(row.id, email));
  await env.DB.batch(stmts);
  if (row.restricted) {
    const room = await getServerByName(env.ChatRoom, roomName(env, row.id));
    await room.recheckConnections(userId);
    await notify(env, { type: "pages" });
  }
  await sync(env, [userId], row.id, true);
}

chatRoutes.patch("/channels/:id/me", async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("id");
  // 通知の段階: all = すべてのメッセージ / default = メンションと自分のスレッドへの返信 / off = メンションだけ（muted）
  const parsed = z
    .object({ muted: z.boolean().optional(), starred: z.boolean().optional(), notify: z.enum(["all", "default", "off"]).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const { starred, notify } = parsed.data;
  const muted = notify ? notify === "off" : parsed.data.muted;
  // DM はもともと全部知らせるので「すべてのメッセージ」は無い。ミュートにしたら「すべて」もやめる
  const notifyAll = notify ? notify === "all" && !ch.row.dm : muted ? false : undefined;
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at)
      SELECT id, ?, ? FROM pages WHERE id = ? AND restricted = 0 AND dm = 0`).bind(user.id, now(), pageId),
    c.env.DB.prepare("UPDATE chat_members SET muted = coalesce(?, muted), notify_all = coalesce(?, notify_all), starred = coalesce(?, starred) WHERE page_id = ? AND user_id = ?").bind(
      muted === undefined ? null : muted ? 1 : 0,
      notifyAll === undefined ? null : notifyAll ? 1 : 0,
      starred === undefined ? null : starred ? 1 : 0,
      pageId,
      user.id,
    ),
  ]);
  await sync(c.env, [user.id], pageId);
  return c.json({ ok: true });
});

// ---------- サイドバーの並び順 ----------
chatRoutes.put("/order", async (c) => {
  const user = c.get("user");
  const parsed = z.object({ ids: z.array(id).max(500), reset: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const db = c.env.DB;
  if (parsed.data.reset) {
    await db.prepare("UPDATE chat_members SET position = NULL WHERE user_id = ?").bind(user.id).run();
  } else {
    // 自分の一覧にある会話（参加しているもの・全員が参加するチャンネル）だけ。ほかの ID は無視する（並べ替えで参加させない）
    const { results } = await db
      .prepare(
        `SELECT page_id FROM chat_members WHERE user_id = ?
         UNION SELECT page_id FROM chat_heads WHERE everyone = 1`,
      )
      .bind(user.id)
      .all<{ page_id: string }>();
    const mine = new Set(results.map((r) => r.page_id));
    const access = await getAccessMap(c.env, user);
    const ids = [...new Set(parsed.data.ids)].filter((p) => mine.has(p) && (access.get(p) ?? "none") !== "none");
    const at = now();
    if (ids.length) {
      await db.batch(
        ids.map((p, i) =>
          db.prepare(`INSERT INTO chat_members (page_id, user_id, joined_at, position)
            SELECT id, ?, ?, ? FROM pages WHERE id = ? AND (
              (restricted = 0 AND dm = 0) OR EXISTS (SELECT 1 FROM chat_members WHERE page_id = pages.id AND user_id = ?)
            ) ON CONFLICT(page_id, user_id) DO UPDATE SET position = excluded.position`).bind(user.id, at, i, p, user.id),
        ),
      );
    }
  }
  await sync(c.env, [user.id], "");
  return c.json({ ok: true });
});

// ---------- 参加者 ----------
chatRoutes.get("/channels/:id/members", async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("id");
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const everyone = !ch.row.dm && !!(await c.env.DB.prepare("SELECT everyone FROM chat_heads WHERE page_id = ?").bind(pageId).first<number>("everyone"));
  const { results } = everyone
    ? await c.env.DB.prepare("SELECT id AS user_id FROM users WHERE disabled = 0 ORDER BY name").all<{ user_id: string }>()
    : await c.env.DB.prepare("SELECT m.user_id FROM chat_members m JOIN users u ON u.id = m.user_id AND u.disabled = 0 WHERE m.page_id = ? ORDER BY m.joined_at")
        .bind(pageId)
        .all<{ user_id: string }>();
  return c.json({ members: results.map((r) => r.user_id), everyone });
});

chatRoutes.post("/channels/:id/members", async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("id");
  const parsed = z.object({ userIds: z.array(id).min(1).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const ch = await channelFor(c.env, user, pageId, "edit");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  // DM の顔ぶれは変えない（人を足すときは別の DM を開く）
  if (ch.row.dm) return c.json(invalid, 400);
  const db = c.env.DB;
  const all = await activeUsers(c.env, [...new Set(parsed.data.userIds)]);
  // 外部ゲストは招待のリンクからだけ参加できる（ここでは足さない）
  const targets = all.filter((u) => u.role !== "guest");
  if (ch.row.restricted && targets.length) {
    // 非公開チャンネル: 招待した人に編集の権限を付ける（もっと強い権限があればそのまま）
    await db.batch(targets.map((u) => db.prepare("INSERT OR IGNORE INTO page_permissions (page_id, email, access) VALUES (?, ?, 'edit')").bind(pageId, u.email)));
  }
  // 見られない人（権限を絞った親ページの中のチャンネルなど）は参加させない
  const added: string[] = [];
  const skipped: string[] = all.filter((u) => u.role === "guest").map((u) => u.id);
  const { results: rows } = await db.prepare("SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(targets.map((u) => u.id))).all<UserRow>();
  for (const row of rows) {
    const { access } = await getPageAccess(c.env, toUser(row), pageId, { invitingToChannel: true });
    (access === "none" ? skipped : added).push(row.id);
  }
  const at = now();
  if (added.length) await db.batch(added.map((u) => db.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(pageId, u, at)));
  if (ch.row.restricted) await notify(c.env, { type: "pages" });
  await sync(c.env, added, pageId, true);
  return c.json({ added, skipped });
});

chatRoutes.delete("/channels/:id/members/:userId", async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("id");
  const target = c.req.param("userId");
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  if (ch.row.dm) return c.json(invalid, 400);
  if (target !== user.id && !isOwner(user, ch.row)) return c.json({ error: "forbidden" }, 403);
  const email = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(target).first<string>("email");
  if (!email) return c.json({ error: "not_found" }, 404);
  await removeMember(c.env, ch.row, target, email, user.id);
  return c.json({ ok: true });
});

// ---------- 会話 1 つの情報 ----------
chatRoutes.get("/channels/:id", async (c) => {
  const user = c.get("user");
  const ch = await channelFor(c.env, user, c.req.param("id"), "view", { archived: true });
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const [head, settings] = await Promise.all([headOf(c.env, ch.row.id), guestSettings(c.env)]);
  const guests = !ch.row.dm && !!head.guests_allowed;
  const out: ChatChannelDetail = {
    id: ch.row.id,
    name: ch.row.title,
    dm: !!ch.row.dm,
    private: !ch.row.dm && !!ch.row.restricted,
    everyone: !ch.row.dm && !!head.everyone,
    guests,
    topic: head.topic,
    createdBy: ch.row.created_by,
    createdAt: ch.row.created_at,
    access: ch.row.archived_at ? "view" : ch.access,
    archived: !!ch.row.archived_at,
    owner: !ch.row.dm && isOwner(user, ch.row),
    canInviteGuests: !ch.row.dm && !ch.row.archived_at && settings.enabled && !!ch.row.restricted && mayInvite(user, ch.row.created_by, settings),
  };
  return c.json(out);
});

// ---------- チャンネルの共有ブックマーク ----------
const bookmarkName = z.string().trim().min(1).max(120);
const bookmarkCreate = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), name: bookmarkName }),
  z.object({ kind: z.literal("thread"), name: bookmarkName, folderId: id.nullable(), root: z.int().positive(), reply: z.int().positive().nullable() }),
]);
const bookmarkEdit = z.object({ name: bookmarkName, folderId: id.nullable() });
const bookmarkPosition = z.discriminatedUnion("side", [
  z.object({ side: z.literal("end"), folderId: id.nullable() }),
  z.object({ side: z.enum(["before", "after"]), folderId: id.nullable(), anchorId: id }),
]);
const bookmarksPath = "/channels/:id/bookmarks";

async function channelForBookmarks(c: Context<AppEnv>, write = false): Promise<string | Response> {
  const user = c.get("user");
  const pageId = c.req.param("id")!;
  const ch = await channelFor(c.env, user, pageId, write ? "edit" : "view", { archived: !write });
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  if (ch.row.dm) return c.json({ error: "not_found" }, 404);
  if (write) {
    const member = await c.env.DB.prepare(`SELECT 1 FROM chat_members WHERE page_id = ? AND user_id = ?
      UNION ALL SELECT 1 FROM chat_heads WHERE page_id = ? AND everyone = 1`).bind(pageId, user.id, pageId).first();
    if (!member || user.role === "guest") return c.json({ error: "forbidden" }, 403);
  }
  return pageId;
}

async function notifyBookmarksChanged(env: Env, pageId: string) {
  try {
    const room = await getServerByName(env.ChatRoom, roomName(env, pageId));
    await room.bookmarksChanged();
  } catch (e) {
    console.warn("bookmarks sync failed", e);
  }
}

chatRoutes.get(bookmarksPath, async (c) => {
  const pageId = await channelForBookmarks(c);
  if (typeof pageId !== "string") return pageId;
  const { results } = await c.env.DB.prepare(`SELECT id, name, folder_id AS folderId, root_seq AS root, reply_seq AS reply
    FROM chat_bookmarks WHERE page_id = ? ORDER BY folder_id, position, id`).bind(pageId)
    .all<{ id: string; name: string; folderId: string | null; root: number | null; reply: number | null }>();
  const items: ChatBookmark[] = results.map(({ id, name, folderId, root, reply }) =>
    root === null ? { id, name, kind: "folder" } : { id, name, kind: "thread", folderId, root, reply },
  );
  return c.json(items);
});

chatRoutes.post(bookmarksPath, async (c) => {
  const pageId = await channelForBookmarks(c, true);
  if (typeof pageId !== "string") return pageId;
  const parsed = bookmarkCreate.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const t = c.get("t");
  const item = parsed.data;
  if (item.kind === "thread") {
    const room = await getServerByName(c.env.ChatRoom, roomName(c.env, pageId));
    if (!(await room.bookmarkTargetExists(item.root, item.reply))) {
      return c.json({ error: t("リンク先のスレッドが見つかりません。") }, 404);
    }
  }
  const { folderId, root, reply } = item.kind === "thread" ? item : { folderId: null, root: null, reply: null };
  const saved = await c.env.DB.prepare(`INSERT INTO chat_bookmarks (page_id, id, name, folder_id, root_seq, reply_seq, created_at, position)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, (
      SELECT coalesce(max(position), 0) + 1 FROM chat_bookmarks WHERE page_id = ?1 AND folder_id IS ?4
    ) WHERE ?4 IS NULL OR EXISTS (
      SELECT 1 FROM chat_bookmarks WHERE page_id = ?1 AND id = ?4 AND root_seq IS NULL
    ) RETURNING id`).bind(pageId, newId(), item.name, folderId, root, reply, now()).first<{ id: string }>();
  if (!saved) return c.json({ error: t("フォルダが見つかりません。") }, 404);
  await notifyBookmarksChanged(c.env, pageId);
  return c.json(saved, 201);
});

chatRoutes.patch(`${bookmarksPath}/:bookmarkId`, async (c) => {
  const pageId = await channelForBookmarks(c, true);
  if (typeof pageId !== "string") return pageId;
  const parsed = bookmarkEdit.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const t = c.get("t");
  const { name, folderId } = parsed.data;
  const edited = await c.env.DB.prepare(`UPDATE chat_bookmarks SET name = ?1, folder_id = ?2,
    position = CASE WHEN folder_id IS ?2 THEN position ELSE (
      SELECT coalesce(max(position), 0) + 1 FROM chat_bookmarks WHERE page_id = ?3 AND folder_id IS ?2
    ) END
    WHERE page_id = ?3 AND id = ?4 AND (?2 IS NULL OR (root_seq IS NOT NULL AND EXISTS (
      SELECT 1 FROM chat_bookmarks WHERE page_id = ?3 AND id = ?2 AND root_seq IS NULL
    ))) RETURNING id`).bind(name, folderId, pageId, c.req.param("bookmarkId")).first();
  if (!edited) return c.json({ error: t("ブックマークまたはフォルダが見つかりません。") }, 404);
  await notifyBookmarksChanged(c.env, pageId);
  return c.json({ ok: true });
});

chatRoutes.patch(`${bookmarksPath}/:bookmarkId/position`, async (c) => {
  const pageId = await channelForBookmarks(c, true);
  if (typeof pageId !== "string") return pageId;
  const parsed = bookmarkPosition.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const t = c.get("t");
  const target = parsed.data;
  const anchorId = target.side === "end" ? null : target.anchorId;

  // 移動先の確認と並べ替えを 1 文で行い、同時に操作してもほかの項目の順序を上書きしない。
  const moved = await c.env.DB.prepare(`WITH destination(position) AS MATERIALIZED (
      SELECT CASE WHEN ?4 IS NULL THEN (
        SELECT coalesce(max(position), 0) + 1 FROM chat_bookmarks WHERE page_id = ?1 AND folder_id IS ?3
      ) ELSE (
        SELECT position + ?5 FROM chat_bookmarks WHERE page_id = ?1 AND folder_id IS ?3 AND id = ?4 AND id <> ?2
      ) END
      FROM chat_bookmarks WHERE page_id = ?1 AND id = ?2 AND (?3 IS NULL OR (root_seq IS NOT NULL AND EXISTS (
        SELECT 1 FROM chat_bookmarks WHERE page_id = ?1 AND id = ?3 AND root_seq IS NULL
      )))
    )
    UPDATE chat_bookmarks
    SET folder_id = CASE WHEN id = ?2 THEN ?3 ELSE folder_id END,
        position = CASE WHEN id = ?2 THEN (SELECT position FROM destination) ELSE position + 1 END
    WHERE page_id = ?1 AND (SELECT position FROM destination) IS NOT NULL
      AND (id = ?2 OR (folder_id IS ?3 AND position >= (SELECT position FROM destination)))`)
    .bind(pageId, c.req.param("bookmarkId"), target.folderId, anchorId, target.side === "after" ? 1 : 0).run();
  if (!moved.meta.changes) return c.json({ error: t("ブックマークまたはフォルダが見つかりません。") }, 404);
  await notifyBookmarksChanged(c.env, pageId);
  return c.json({ ok: true });
});

chatRoutes.delete(`${bookmarksPath}/:bookmarkId`, async (c) => {
  const pageId = await channelForBookmarks(c, true);
  if (typeof pageId !== "string") return pageId;
  const db = c.env.DB;
  const bookmarkId = c.req.param("bookmarkId");
  const [, removed] = await db.batch([
    db.prepare(`WITH bar AS MATERIALIZED (
      SELECT coalesce(max(position), 0) AS last_position FROM chat_bookmarks WHERE page_id = ?1 AND folder_id IS NULL
    ) UPDATE chat_bookmarks SET folder_id = NULL, position = position + (SELECT last_position FROM bar)
      WHERE page_id = ?1 AND folder_id = ?2`).bind(pageId, bookmarkId),
    db.prepare("DELETE FROM chat_bookmarks WHERE page_id = ? AND id = ?").bind(pageId, bookmarkId),
  ]);
  if (removed.meta.changes) await notifyBookmarksChanged(c.env, pageId);
  return c.json({ ok: true });
});

// ---------- 外部ゲストの招待（作り方・受け取り方は guests.ts） ----------
/** 招待できる人か（機能がオン・非公開でゲスト可のチャンネル・招待できる人） */
async function inviteContext(c: Context<AppEnv>, pageId: string): Promise<{ row: PageRow } | Response> {
  const user = c.get("user");
  const t = c.get("t");
  const ch = await channelFor(c.env, user, pageId, "edit");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const settings = await guestSettings(c.env);
  if (!settings.enabled) return c.json({ error: t("外部ゲストは、管理者が管理画面でオンにすると使えます") }, 400);
  if (ch.row.dm || !ch.row.restricted || !(await headOf(c.env, pageId)).guests_allowed) return c.json({ error: t("このチャンネルでは外部ゲストを招待できません") }, 400);
  if (!mayInvite(user, ch.row.created_by, settings)) return c.json({ error: "forbidden" }, 403);
  return { row: ch.row };
}

const inviteBody = z.object({ email: z.string().max(254), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).nullable() });

chatRoutes.post("/channels/:id/invites", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const pageId = c.req.param("id");
  const ctx = await inviteContext(c, pageId);
  if (ctx instanceof Response) return ctx;
  const parsed = inviteBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const email = parsed.data.email.trim().toLowerCase();
  const settings = await guestSettings(c.env);
  const problem = await checkGuestEmail(c.env, email, settings, t);
  if (problem) return c.json({ error: problem }, 400);
  const db = c.env.DB;
  const at = now();
  // 人数の上限（もうゲストの人は数えない）
  const already = await db.prepare("SELECT 1 FROM users u JOIN guest_channels g ON g.user_id = u.id WHERE u.email = ? LIMIT 1").bind(email).first();
  if (!already && (await activeGuestCount(c.env)) >= settings.maxGuests) return c.json({ error: t("外部ゲストの人数が上限（{0} 人）に達しています", settings.maxGuests) }, 400);
  // 作りすぎを止める（1 人 1 日 50 件まで）
  const recent = await db.prepare("SELECT count(*) AS n FROM guest_invites WHERE invited_by = ? AND created_at > ?").bind(user.id, at - 86400e3).first<number>("n");
  if ((recent ?? 0) >= 50) return c.json({ error: t("しばらくしてからもう一度お試しください") }, 429);
  // 同じ人への使われていない招待は取り消し、新しいリンクだけを使えるようにする
  const token = randomToken(32);
  const id = newId();
  await db.batch([
    db.prepare("UPDATE guest_invites SET revoked_at = ?, revoked_by = ? WHERE page_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL").bind(at, user.id, pageId, email),
    db.prepare("INSERT INTO guest_invites (id, token_hash, email, page_id, invited_by, access_days, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
      id,
      await sha256(token),
      email,
      pageId,
      user.id,
      parsed.data.days,
      at,
      at + INVITE_TTL,
    ),
  ]);
  await logAccess(c.env, { event: "guest_invited", info: clientInfo(c.req.raw), userId: user.id, email, detail: `#${ctx.row.title}` });
  const origin = workspaceUrl(c.env, c.req.url);
  // リンク（トークン）はここで一度だけ返す。Kumo にはハッシュしか残らない
  return c.json({ id, url: `${origin}/auth/invite/${token}`, expiresAt: at + INVITE_TTL }, 201);
});

chatRoutes.get("/channels/:id/invites", async (c) => {
  const ctx = await inviteContext(c, c.req.param("id"));
  if (ctx instanceof Response) return ctx;
  type Row = { id: string; email: string; invited_by: string | null; created_at: number; expires_at: number; access_days: number | null; accepted_at: number | null; revoked_at: number | null };
  const { results } = await c.env.DB.prepare(
    "SELECT id, email, invited_by, created_at, expires_at, access_days, accepted_at, revoked_at FROM guest_invites WHERE page_id = ? ORDER BY created_at DESC LIMIT 100",
  )
    .bind(ctx.row.id)
    .all<Row>();
  const out: GuestInvite[] = results.map((r) => ({
    id: r.id,
    email: r.email,
    invitedBy: r.invited_by,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    accessDays: r.access_days,
    acceptedAt: r.accepted_at,
    revokedAt: r.revoked_at,
  }));
  return c.json(out);
});

chatRoutes.delete("/channels/:id/invites/:inviteId", async (c) => {
  const user = c.get("user");
  const ctx = await inviteContext(c, c.req.param("id"));
  if (ctx instanceof Response) return ctx;
  const r = await c.env.DB.prepare("UPDATE guest_invites SET revoked_at = ?, revoked_by = ? WHERE id = ? AND page_id = ? AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email")
    .bind(now(), user.id, c.req.param("inviteId"), ctx.row.id)
    .first<{ email: string }>();
  if (r) await logAccess(c.env, { event: "invite_revoked", info: clientInfo(c.req.raw), userId: user.id, email: r.email, detail: `#${ctx.row.title}` });
  return c.json({ ok: true });
});

// ---------- DM ----------
chatRoutes.post("/dms", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const parsed = z.object({ userIds: z.array(id).max(8) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const ids = [...new Set([user.id, ...parsed.data.userIds])].sort();
  const users = await activeUsers(c.env, ids);
  if (users.length !== ids.length) return c.json({ error: t("ユーザーが見つかりません") }, 400);
  if (users.some((u) => u.role === "guest")) return c.json({ error: t("外部ゲストとはダイレクトメッセージを使えません") }, 400);
  // 同じ顔ぶれなら同じ DM（ID を顔ぶれから決める）
  const pageId = "dm-" + (await sha256(`dm:${ids.join(",")}`)).slice(0, 26);
  const existing = await getPageRow(c.env, pageId);
  if (existing) {
    if (existing.archived_at) await c.env.DB.prepare("UPDATE pages SET archived_at = NULL, archived_by = NULL WHERE id = ?").bind(pageId).run();
    return c.json({ id: pageId });
  }
  const at = now();
  const byId = new Map(users.map((u) => [u.id, u.name]));
  const db = c.env.DB;
  try {
    await insertPage(c.env, user, { id: pageId, type: "chat", parentId: null, title: ids.map((u) => byId.get(u)).join(", "), dm: true }, [
      ...ids.map((u) => db.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(pageId, u, at)),
      db.prepare("INSERT OR IGNORE INTO chat_heads (page_id, last_seq, last_at) VALUES (?, 0, ?)").bind(pageId, at),
    ]);
  } catch (e) {
    // 同時に開かれたときは、先にできた方を使う
    if (!(await getPageRow(c.env, pageId))) throw e;
  }
  return c.json({ id: pageId }, 201);
});

// ---------- スレッド・アクティビティ・保存 ----------
chatRoutes.get("/threads", async (c) => {
  const user = c.get("user");
  type Row = {
    page_id: string;
    root_seq: number;
    root_user_id: string | null;
    root_text: string;
    last_text: string;
    last_user_id: string | null;
    last_reply_at: number;
    read_at: number;
    starred: number;
    title: string;
    dm: number;
  };
  // 新しい返信のあった 50 件と、お気に入り（古くても出す）
  const [recent, stars] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT t.*, p.title, p.dm FROM chat_threads t JOIN pages p ON p.id = t.page_id AND p.archived_at IS NULL
       WHERE t.user_id = ? ORDER BY t.last_reply_at DESC LIMIT 50`,
    ).bind(user.id),
    c.env.DB.prepare(
      `SELECT t.*, p.title, p.dm FROM chat_threads t JOIN pages p ON p.id = t.page_id AND p.archived_at IS NULL
       WHERE t.user_id = ? AND t.starred = 1 ORDER BY t.last_reply_at DESC LIMIT 200`,
    ).bind(user.id),
  ]);
  const seen = new Set<string>();
  const results = [...(recent.results as Row[]), ...(stars.results as Row[])]
    .filter((r) => {
      const k = `${r.page_id}:${r.root_seq}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.last_reply_at - a.last_reply_at);
  const access = await getAccessMap(c.env, user);
  const out: ChatThreadItem[] = results
    .filter((r) => (access.get(r.page_id) ?? "none") !== "none")
    .map((r) => ({
      pageId: r.page_id,
      name: r.title,
      dm: !!r.dm,
      root: r.root_seq,
      rootUserId: r.root_user_id,
      rootText: r.root_text,
      lastText: r.last_text,
      lastUserId: r.last_user_id,
      lastReplyAt: r.last_reply_at,
      unread: r.last_reply_at > r.read_at,
      starred: !!r.starred,
    }));
  return c.json(out);
});

chatRoutes.post("/threads/star", async (c) => {
  const user = c.get("user");
  const parsed = z.object({ pageId: id, root: z.number().int().positive(), starred: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const { pageId, root, starred } = parsed.data;
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const db = c.env.DB;
  if (!starred) {
    // お気に入りにしただけなら一覧から消し、参加しているスレッドなら印だけ外す
    await db.batch([
      db.prepare("DELETE FROM chat_threads WHERE user_id = ? AND page_id = ? AND root_seq = ? AND joined = 0").bind(user.id, pageId, root),
      db.prepare("UPDATE chat_threads SET starred = 0 WHERE user_id = ? AND page_id = ? AND root_seq = ?").bind(user.id, pageId, root),
    ]);
    await sync(c.env, [user.id], pageId);
    return c.json({ ok: true });
  }
  // スレッドの親（返信を選んだときも親にする）
  const room = await getServerByName(c.env.ChatRoom, roomName(c.env, pageId));
  const res = await room.fetch(`https://do/message?seq=${root}`);
  if (!res.ok) return c.json({ error: "not_found" }, 404);
  let m = await res.json<{ seq: number; parent: number | null; userId: string; at: number; text: string; lastReplyAt: number | null }>();
  if (m.parent) {
    const r2 = await room.fetch(`https://do/message?seq=${m.parent}`);
    if (!r2.ok) return c.json({ error: "not_found" }, 404);
    m = await r2.json<typeof m>();
  }
  const at = now();
  await db
    .prepare(
      `INSERT INTO chat_threads (user_id, page_id, root_seq, root_user_id, root_text, last_text, last_user_id, last_reply_at, read_at, starred, joined) VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?, 1, 0)
       ON CONFLICT(user_id, page_id, root_seq) DO UPDATE SET starred = 1`,
    )
    .bind(user.id, pageId, m.seq, m.userId, m.text.slice(0, 300), m.lastReplyAt ?? m.at, at)
    .run();
  return c.json({ ok: true, root: m.seq });
});

chatRoutes.get("/activity", async (c) => {
  const user = c.get("user");
  type Row = { id: string; kind: "mention" | "reply"; page_id: string; anchor: string | null; actor_id: string | null; body: string; read_at: number | null; created_at: number; title: string; dm: number };
  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.kind, n.page_id, n.anchor, n.actor_id, n.body, n.read_at, n.created_at, p.title, p.dm
     FROM notifications n JOIN pages p ON p.id = n.page_id AND p.type = 'chat' AND p.archived_at IS NULL
     WHERE n.user_id = ? AND n.kind IN ('mention', 'reply') ORDER BY n.created_at DESC LIMIT 60`,
  )
    .bind(user.id)
    .all<Row>();
  const access = await getAccessMap(c.env, user);
  const out: ChatActivityItem[] = results
    .filter((r) => (access.get(r.page_id) ?? "none") !== "none")
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      pageId: r.page_id,
      name: r.title,
      dm: !!r.dm,
      anchor: r.anchor,
      actorId: r.actor_id,
      body: r.body,
      readAt: r.read_at,
      createdAt: r.created_at,
    }));
  return c.json(out);
});

chatRoutes.post("/activity/:id/read", async (c) => {
  const user = c.get("user");
  const r = await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL RETURNING page_id")
    .bind(now(), c.req.param("id"), user.id)
    .first<{ page_id: string }>();
  if (r) {
    await notifyUsers(c.env, [user.id], { type: "notifications", userId: user.id });
    await sync(c.env, [user.id], r.page_id);
  }
  return c.json({ ok: true });
});

chatRoutes.get("/saved", async (c) => {
  const user = c.get("user");
  type Row = { page_id: string; seq: number; parent_seq: number | null; text: string; author_id: string | null; message_at: number; created_at: number; title: string; dm: number };
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, p.title, p.dm FROM chat_saved s JOIN pages p ON p.id = s.page_id AND p.archived_at IS NULL
     WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 200`,
  )
    .bind(user.id)
    .all<Row>();
  const access = await getAccessMap(c.env, user);
  const out: ChatSavedItem[] = results
    .filter((r) => (access.get(r.page_id) ?? "none") !== "none")
    .map((r) => ({
      pageId: r.page_id,
      name: r.title,
      dm: !!r.dm,
      seq: r.seq,
      parent: r.parent_seq,
      text: r.text,
      authorId: r.author_id,
      messageAt: r.message_at,
      savedAt: r.created_at,
    }));
  return c.json(out);
});

chatRoutes.post("/saved", async (c) => {
  const user = c.get("user");
  const parsed = z.object({ pageId: id, seq: z.number().int().positive() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json(invalid, 400);
  const { pageId, seq } = parsed.data;
  const ch = await channelFor(c.env, user, pageId, "view");
  if ("error" in ch) return c.json({ error: ch.error }, ch.status);
  const res = await (await getServerByName(c.env.ChatRoom, roomName(c.env, pageId))).fetch(`https://do/message?seq=${seq}`);
  if (!res.ok) return c.json({ error: "not_found" }, 404);
  const m = await res.json<{ seq: number; parent: number | null; userId: string; at: number; text: string }>();
  await c.env.DB.prepare(
    `INSERT INTO chat_saved (user_id, page_id, seq, parent_seq, text, author_id, message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, page_id, seq) DO UPDATE SET text = excluded.text`,
  )
    .bind(user.id, pageId, seq, m.parent, m.text.slice(0, 1000), m.userId, m.at, now())
    .run();
  return c.json({ ok: true }, 201);
});

chatRoutes.delete("/saved/:pageId/:seq", async (c) => {
  await c.env.DB.prepare("DELETE FROM chat_saved WHERE user_id = ? AND page_id = ? AND seq = ?")
    .bind(c.get("user").id, c.req.param("pageId"), Number(c.req.param("seq")))
    .run();
  return c.json({ ok: true });
});
