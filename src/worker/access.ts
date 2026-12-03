import type { Env } from "./env";
import type { Access, User } from "../shared/types";
import { ACCESS_RANK } from "../shared/types";
import { guestChannelIds, guestPageAccess } from "./guests";

interface ChainRow {
  id: string;
  parent_id: string | null;
  restricted: number;
  default_access: string;
  created_by: string | null;
  archived_at: number | null;
  dm?: number;
}

function decide(user: User, restrictedRow: ChainRow | undefined, perms: Map<string, Access>): Access {
  if (user.role === "admin") return "full";
  if (!restrictedRow) return "full"; // 権限を絞っていないページはワークスペース全員がフルアクセス
  if (restrictedRow.created_by === user.id) return "full";
  const p = perms.get(restrictedRow.id);
  if (p) return p;
  return (restrictedRow.default_access as Access) ?? "none";
}

/** 1ページの実効権限（祖先で最も近い restricted ページの設定を継承） */
export async function getPageAccess(env: Env, user: User, pageId: string): Promise<{ access: Access; exists: boolean; archived: boolean }> {
  // 外部ゲストは、参加しているチャンネルだけ（ほかのページは「無い」ことにする）。管理者の判定より前に置く
  if (user.role === "guest") return guestPageAccess(env, user, pageId);
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE chain(id, parent_id, restricted, default_access, created_by, archived_at, dm, depth) AS (
       SELECT id, parent_id, restricted, default_access, created_by, archived_at, dm, 0 FROM pages WHERE id = ?
       UNION ALL
       SELECT p.id, p.parent_id, p.restricted, p.default_access, p.created_by, p.archived_at, p.dm, c.depth + 1
       FROM pages p JOIN chain c ON p.id = c.parent_id WHERE c.depth < 64
     ) SELECT * FROM chain ORDER BY depth`,
  )
    .bind(pageId)
    .all<ChainRow>();
  if (!results.length) return { access: "none", exists: false, archived: false };
  // ダイレクトメッセージは参加者だけ（管理者でも見られない）
  if (results[0].dm) {
    const member = await env.DB.prepare("SELECT 1 FROM chat_members WHERE page_id = ? AND user_id = ?").bind(pageId, user.id).first();
    // 参加していない人には、DM があること自体も見せない（ID は顔ぶれから決まるため）
    if (!member) return { access: "none", exists: false, archived: false };
    return { access: "edit", exists: true, archived: results[0].archived_at != null };
  }
  const restrictedRow = results.find((r) => r.restricted);
  const perms = new Map<string, Access>();
  if (restrictedRow) {
    const row = await env.DB.prepare("SELECT access FROM page_permissions WHERE page_id = ? AND email = ?")
      .bind(restrictedRow.id, user.email)
      .first<{ access: Access }>();
    if (row) perms.set(restrictedRow.id, row.access);
  }
  return { access: decide(user, restrictedRow, perms), exists: true, archived: results[0].archived_at != null };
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
  const map = await pageAccessMap(env, user);
  // ダイレクトメッセージは参加者だけ（管理者でも見られない）
  const { results: dms } = await env.DB.prepare(
    "SELECT p.id, m.user_id IS NOT NULL AS member FROM pages p LEFT JOIN chat_members m ON m.page_id = p.id AND m.user_id = ? WHERE p.dm = 1",
  )
    .bind(user.id)
    .all<{ id: string; member: number }>();
  for (const d of dms) map.set(d.id, d.member ? "edit" : "none");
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
  for (const r of rows) map.set(r.id, decide(user, nearestRestricted(r.id) ?? undefined, perms));
  return map;
}

export const canAtLeast = (a: Access, min: Access) => ACCESS_RANK[a] >= ACCESS_RANK[min];
