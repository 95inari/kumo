import type { Env } from "../env";

/**
 * 全文検索（page_fts）の更新。
 * page_fts の page_id は FTS の索引の対象外で、WHERE page_id = ? だと毎回全行を読んでしまう。
 * page_fts_rows にページごとの行番号を持たせ、必ず rowid で更新・削除する（1ページあたり数行の読み取りで済む）。
 */
const RID = "(SELECT rid FROM page_fts_rows WHERE page_id = ?)";

/** 本文ごと入れ直す（ドキュメント・ボードの保存時） */
export function ftsUpsert(env: Env, pageId: string, title: string, body: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("INSERT OR IGNORE INTO page_fts_rows (page_id) VALUES (?)").bind(pageId),
    env.DB.prepare(`DELETE FROM page_fts WHERE rowid = ${RID}`).bind(pageId),
    env.DB.prepare(`INSERT INTO page_fts (rowid, page_id, title, body) VALUES (${RID}, ?, ?, ?)`).bind(pageId, pageId, title, body),
  ];
}

/** タイトルだけ変える */
export const ftsSetTitle = (env: Env, pageId: string, title: string): D1PreparedStatement =>
  env.DB.prepare(`UPDATE page_fts SET title = ? WHERE rowid = ${RID}`).bind(title, pageId);

/** ページを完全に削除したとき */
export function ftsDelete(env: Env, pageId: string): D1PreparedStatement[] {
  return [
    env.DB.prepare(`DELETE FROM page_fts WHERE rowid = ${RID}`).bind(pageId),
    env.DB.prepare("DELETE FROM page_fts_rows WHERE page_id = ?").bind(pageId),
  ];
}

/** まとめて作成（取り込み用）。json は [{ id, title }] の配列 */
export function ftsInsertMany(env: Env, json: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("INSERT OR IGNORE INTO page_fts_rows (page_id) SELECT json_extract(value, '$.id') FROM json_each(?)").bind(json),
    env.DB.prepare(
      `INSERT INTO page_fts (rowid, page_id, title, body)
       SELECT r.rid, r.page_id, json_extract(j.value, '$.title'), ''
       FROM json_each(?) j JOIN page_fts_rows r ON r.page_id = json_extract(j.value, '$.id')`,
    ).bind(json),
  ];
}
