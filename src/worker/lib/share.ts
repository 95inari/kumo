import type { Env } from "../env";
import { isInsidePrivateChat } from "../access";

/**
 * Web公開リンク（share token）で pageId を閲覧してよいか。
 * 公開ページ自身、またはその配下で途中に「権限を制限したページ」がないものだけ許可する
 * （公開ページに埋め込んだボード・データベースを表示するため）。
 */
export async function canViewWithShareToken(env: Env, token: string, pageId: string): Promise<boolean> {
  const shared = await env.DB.prepare("SELECT id FROM pages WHERE share_token = ? AND archived_at IS NULL").bind(token).first<{ id: string }>();
  if (!shared || await isInsidePrivateChat(env, pageId)) return false;
  if (shared.id === pageId) return true;
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE chain(id, parent_id, restricted, archived_at, depth) AS (
       SELECT id, parent_id, restricted, archived_at, 0 FROM pages WHERE id = ?
       UNION ALL SELECT p.id, p.parent_id, p.restricted, p.archived_at, c.depth + 1 FROM pages p JOIN chain c ON p.id = c.parent_id WHERE c.depth < 64
     ) SELECT id, restricted, archived_at FROM chain ORDER BY depth`,
  )
    .bind(pageId)
    .all<{ id: string; restricted: number; archived_at: number | null }>();
  const idx = results.findIndex((r) => r.id === shared.id);
  if (idx <= 0) return false;
  // 対象〜公開ページの手前までに、制限付き・ゴミ箱のページがあれば不可
  return results.slice(0, idx).every((r) => !r.restricted && r.archived_at == null);
}
