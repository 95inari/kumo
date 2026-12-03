-- チャンネルの通知の段階「すべてのメッセージ」（人ごと）。
-- 標準はメンションと自分のスレッドへの返信、muted = 1 はメンションだけ。notify_all と muted は同時にオンにしない
ALTER TABLE chat_members ADD COLUMN notify_all INTEGER NOT NULL DEFAULT 0;
CREATE INDEX chat_members_notify_all ON chat_members(page_id) WHERE notify_all = 1;
