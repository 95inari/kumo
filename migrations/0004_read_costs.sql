-- D1 の読み取り行数を減らす（無料枠: 1日500万行）
--
-- 全文検索（page_fts）の page_id は FTS の索引の対象外なので、
-- 「WHERE page_id = ?」で更新・削除すると毎回すべての行を読んでしまう。
-- ページごとの行番号（rowid）を page_fts_rows に持たせ、rowid で直接更新する。
CREATE TABLE page_fts_rows (
  rid INTEGER PRIMARY KEY,
  page_id TEXT NOT NULL UNIQUE
);
INSERT INTO page_fts_rows (rid, page_id) SELECT max(rowid), page_id FROM page_fts GROUP BY page_id;
-- 同じページの古い行・消えたページの行を片付ける
DELETE FROM page_fts WHERE rowid NOT IN (SELECT rid FROM page_fts_rows);
DELETE FROM page_fts WHERE rowid IN (SELECT rid FROM page_fts_rows WHERE page_id NOT IN (SELECT id FROM pages));
DELETE FROM page_fts_rows WHERE page_id NOT IN (SELECT id FROM pages);

-- 権限を絞ったページだけをすぐに探せるように（権限の計算で全ページを読まない）
CREATE INDEX pages_restricted ON pages(restricted) WHERE restricted = 1;

-- ページを完全に削除するときの後片付け用
CREATE INDEX favorites_page ON favorites(page_id);
CREATE INDEX recents_page ON recents(page_id);
