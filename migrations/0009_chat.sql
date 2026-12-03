-- ===== チャンネル（Slack 風のチャット） =====
-- メッセージの本文は、チャンネルごとの Durable Object（ChatRoom）の SQLite に保存する。
-- D1 には、サイドバーの未読表示・横断検索・通知に要るものだけを置く。

-- チャンネルの最新のメッセージ番号（スレッドの返信は数えない）
CREATE TABLE chat_heads (
  page_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);

-- ユーザーごとの、読んだところ
CREATE TABLE chat_reads (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX chat_reads_page ON chat_reads(page_id);

-- メッセージの全文検索。rowid は ChatRoom が覚えていて、更新・削除は rowid で行う（全行を読まないため）
CREATE VIRTUAL TABLE chat_fts USING fts5(page_id UNINDEXED, seq UNINDEXED, body, tokenize = 'trigram');

-- 通知から、そのページの中の場所（チャンネルのメッセージ番号など）へ飛ぶための目印
ALTER TABLE notifications ADD COLUMN anchor TEXT;
CREATE INDEX notifications_page_unread ON notifications(user_id, page_id) WHERE read_at IS NULL;
