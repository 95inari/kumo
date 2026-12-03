-- ===== スレッドのお気に入り =====
-- starred: お気に入り（スレッドの一覧の「お気に入り」に出る）
-- joined: 返信した・親を書いた・メンションされた人。0 ならお気に入りにしただけ（外すと一覧から消える）
-- お気に入りにした人にも、新しい返信を一覧に反映する（ChatRoom）
ALTER TABLE chat_threads ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_threads ADD COLUMN joined INTEGER NOT NULL DEFAULT 1;
CREATE INDEX chat_threads_starred ON chat_threads(user_id, last_reply_at DESC) WHERE starred = 1;
CREATE INDEX chat_threads_root ON chat_threads(page_id, root_seq);
