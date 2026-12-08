import type { Env } from "./env";
import type { Access, User } from "../shared/types";
import { ACCESS_RANK } from "../shared/types";
import { guestChannelIds, guestPageAccess } from "./guests";

interface ChainRow {
  id: string;
  type?: string;
  parent_id: string | null;
  restricted: number;
  default_access: string;
  created_by: string | null;
  archived_at: number | null;
  dm?: number;
}

function decide(user: User, restrictedRow: ChainRow | undefined, permission?: Access): Access {
  if (user.role === "admin") return "full";
  if (!restrictedRow) return "full";
  if (restrictedRow.created_by === user.id) return "full";
  return permission ?? (restrictedRow.default_access as Access) ?? "none";
}

async function accessChain(env: Env, pageId: string) {
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE chain(id, type, parent_id, restricted, default_access, created_by, archived_at, dm, depth) AS (
       SELECT id, type, parent_id, restricted, default_access, created_by, archived_at, dm, 0 FROM pages WHERE id = ?
       UNION ALL
       SELECT p.id, p.type, p.parent_id, p.restricted, p.default_access, p.created_by, p.archived_at, p.dm, c.depth + 1
       FROM pages p JOIN chain c ON p.id = c.parent_id WHERE c.depth < 64
     ) SELECT * FROM chain ORDER BY depth`,
  ).bind(pageId).all<ChainRow>();
  return results;
}

const privateChat = (row: ChainRow) => row.type === "chat" && (row.dm || row.restricted);

export async function isInsidePrivateChat(env: Env, pageId: string): Promise<boolean> {
  return (await accessChain(env, pageId)).some(privateChat);
}

/** 非公開チャンネルと DM は、その中のページも参加者だけが見られる。 */
async function memberAccess(env: Env, chain: ChainRow[], users: User[], invitingToChannel = false): Promise<Map<string, Access>> {
  const page = chain[0];
  if (!page || !users.length) return new Map();
  const channelIds = chain.filter((r) => privateChat(r) && !(invitingToChannel && r.id === page.id && !r.dm)).map((r) => r.id);
  const restricted = page.dm ? undefined : chain.find((r) => r.restricted);
  const [membership, permissions] = await Promise.all([
    channelIds.length
      ? env.DB.prepare(`SELECT user_id, count(*) AS n FROM chat_members WHERE page_id IN (SELECT value FROM json_each(?))
          AND user_id IN (SELECT value FROM json_each(?)) GROUP BY user_id`)
          .bind(JSON.stringify(channelIds), JSON.stringify(users.map((u) => u.id))).all<{ user_id: string; n: number }>()
      : null,
    restricted
      ? env.DB.prepare("SELECT email, access FROM page_permissions WHERE page_id = ? AND email IN (SELECT value FROM json_each(?))")
          .bind(restricted.id, JSON.stringify(users.map((u) => u.email))).all<{ email: string; access: Access }>()
      : null,
  ]);
  const members = new Set(membership?.results.filter((m) => m.n === channelIds.length).map((m) => m.user_id));
  const perms = new Map(permissions?.results.map((p) => [p.email, p.access]));
  return new Map(users.filter((u) => !channelIds.length || members.has(u.id)).map((u) => [
    u.id, page.dm ? "edit" : decide(u, restricted, perms.get(u.email)),
  ]));
}

/** 1ページの実効権限（祖先で最も近い restricted ページの設定を継承） */
export async function getPageAccess(
  env: Env,
  user: User,
  pageId: string,
  { invitingToChannel = false }: { invitingToChannel?: boolean } = {},
): Promise<{ access: Access; exists: boolean; archived: boolean }> {
  if (user.role === "guest") return guestPageAccess(env, user, pageId);
  const chain = await accessChain(env, pageId);
  const access = (await memberAccess(env, chain, [user], invitingToChannel)).get(user.id);
  return { access: access ?? "none", exists: access !== undefined, archived: access !== undefined && chain[0].archived_at != null };
}

/** メンションなどの通知先を、同じページの権限でまとめて絞る。 */
export async function pageViewers(env: Env, pageId: string, users: User[]): Promise<Set<string>> {
  if (!users.length) return new Set();
  const chain = await accessChain(env, pageId);
  if (!chain.length || chain[0].archived_at != null) return new Set();
  const access = await memberAccess(env, chain, users.filter((u) => u.role !== "guest"));
  const ids = new Set([...access].filter(([, level]) => level !== "none").map(([id]) => id));
  for (const u of users) {
    if (u.role === "guest" && (await guestPageAccess(env, u, pageId)).access !== "none") ids.add(u.id);
  }
  return ids;
}

/** 含まれていないページは既定の権限を返す Map（権限を絞っていないページは全員フルアクセス） */
class AccessMap extends Map<string, Access> {
  constructor(private readonly fallback: Access) {
    super();
  }
  override get(id: string): Access {
    return super.get(id) ?? this.fallback;
  }
}

/**
 * 全ページの実効権限をまとめて計算（サイドバー・検索用）。
 * 読み取り行数を抑えるため、管理者は計算せずフルアクセス、それ以外は「権限を絞ったページとその中のページ」だけを読む。
 */
export async function getAccessMap(env: Env, user: User): Promise<Map<string, Access>> {
  // 外部ゲストは「無し」が既定で、参加しているチャンネルだけ編集（DM も含めない）
  if (user.role === "guest") {
    const map = new AccessMap("none");
    for (const id of await guestChannelIds(env, user.id)) map.set(id, "edit");
    return map;
  }
  const [map, { results: channelAccess }] = await Promise.all([
    pageAccessMap(env, user),
    env.DB.prepare(
      `WITH RECURSIVE hidden(id) AS (
         SELECT p.id FROM pages p
         WHERE p.type = 'chat' AND (p.restricted = 1 OR p.dm = 1)
           AND NOT EXISTS (SELECT 1 FROM chat_members m WHERE m.page_id = p.id AND m.user_id = ?)
         UNION
         SELECT p.id FROM pages p JOIN hidden h ON p.parent_id = h.id
       )
       SELECT p.id, 'edit' AS access FROM pages p JOIN chat_members m ON m.page_id = p.id
       WHERE p.dm = 1 AND m.user_id = ? AND p.id NOT IN (SELECT id FROM hidden)
       UNION ALL SELECT id, 'none' AS access FROM hidden`,
    ).bind(user.id, user.id).all<{ id: string; access: Access }>(),
  ]);
  for (const row of channelAccess) map.set(row.id, row.access);
  return map;
}

async function pageAccessMap(env: Env, user: User): Promise<Map<string, Access>> {
  if (user.role === "admin") return new AccessMap("full");
  const [{ results: rows }, { results: permRows }] = await Promise.all([
    env.DB.prepare(
      `WITH RECURSIVE sub(id, parent_id, restricted, default_access, created_by, archived_at, depth) AS (
         SELECT id, parent_id, restricted, default_access, created_by, archived_at, 0 FROM pages WHERE restricted = 1
         UNION
         SELECT p.id, p.parent_id, p.restricted, p.default_access, p.created_by, p.archived_at, s.depth + 1
         FROM pages p JOIN sub s ON p.parent_id = s.id WHERE s.depth < 64
       ) SELECT DISTINCT id, parent_id, restricted, default_access, created_by, archived_at FROM sub`,
    ).all<ChainRow>(),
    env.DB.prepare("SELECT page_id, access FROM page_permissions WHERE email = ?").bind(user.email).all<{ page_id: string; access: Access }>(),
  ]);
  if (!rows.length) return new AccessMap("full");
  const byId = new Map(rows.map((r) => [r.id, r]));
  const perms = new Map(permRows.map((p) => [p.page_id, p.access]));
  const memo = new Map<string, ChainRow | null>();
  const nearestRestricted = (id: string, depth = 0): ChainRow | null => {
    if (memo.has(id)) return memo.get(id)!;
    const r = byId.get(id);
    let out: ChainRow | null = null;
    if (r && depth < 64) out = r.restricted ? r : r.parent_id ? nearestRestricted(r.parent_id, depth + 1) : null;
    memo.set(id, out);
    return out;
  };
  const map = new AccessMap("full");
  for (const r of rows) {
    const restricted = nearestRestricted(r.id);
    map.set(r.id, decide(user, restricted ?? undefined, restricted ? perms.get(restricted.id) : undefined));
  }
  return map;
}

export const canAtLeast = (a: Access, min: Access) => ACCESS_RANK[a] >= ACCESS_RANK[min];
