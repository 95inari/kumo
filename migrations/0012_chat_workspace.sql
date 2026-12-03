-- ===== チャット（Slack 風）: DM・チャンネルへの参加・スレッドの一覧・保存 =====

-- pages.dm = 1 はダイレクトメッセージ。参加者（chat_members）だけが見られる（管理者でも見られない）
ALTER TABLE pages ADD COLUMN dm INTEGER NOT NULL DEFAULT 0;
CREATE INDEX pages_dm ON pages(dm) WHERE dm = 1;
CREATE INDEX pages_chat ON pages(type) WHERE type = 'chat';

-- チャンネル・DM に参加している人（チャットのサイドバーに出す・通知を止める・スターを付ける）
CREATE TABLE chat_members (
  page_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, user_id)
);
CREATE INDEX chat_members_user ON chat_members(user_id);

-- 今あるチャンネルは、作った人と、読んだことのある人を参加者にする
INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at)
  SELECT id, created_by, created_at FROM pages WHERE type = 'chat' AND created_by IS NOT NULL;
INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at)
  SELECT r.page_id, r.user_id, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM chat_reads r JOIN pages p ON p.id = r.page_id AND p.type = 'chat';

-- 未読の件数: チャンネル直下のメッセージの数と、読んだときのその数
ALTER TABLE chat_heads ADD COLUMN top_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_reads ADD COLUMN read_count INTEGER NOT NULL DEFAULT 0;
-- チャンネルのトピック（名前の横に出す説明）と、全員が参加するチャンネル（抜けられない。#全体 など）
ALTER TABLE chat_heads ADD COLUMN topic TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_heads ADD COLUMN everyone INTEGER NOT NULL DEFAULT 0;
CREATE INDEX chat_heads_everyone ON chat_heads(everyone) WHERE everyone = 1;

-- 参加しているスレッド（「スレッド」の一覧。返信した人と、親のメッセージを書いた人）
CREATE TABLE chat_threads (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  root_seq INTEGER NOT NULL,
  root_user_id TEXT,
  root_text TEXT NOT NULL DEFAULT '',
  last_text TEXT NOT NULL DEFAULT '',
  last_user_id TEXT,
  last_reply_at INTEGER NOT NULL,
  read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, page_id, root_seq)
);
CREATE INDEX chat_threads_user ON chat_threads(user_id, last_reply_at DESC);

-- 保存したメッセージ（あとで読む）
CREATE TABLE chat_saved (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_seq INTEGER,
  text TEXT NOT NULL DEFAULT '',
  author_id TEXT,
  message_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id, seq)
);
CREATE INDEX chat_saved_user ON chat_saved(user_id, created_at DESC);
