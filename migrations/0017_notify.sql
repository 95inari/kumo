-- ===== 通知（Web Push と、開いている画面への知らせ） =====
-- 端末ごとのプッシュの登録。endpoint はプッシュの配信元（Google・Mozilla・Apple・Microsoft）の URL。session_id はログアウトで消すため
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);
CREATE INDEX push_subscriptions_session ON push_subscriptions(session_id);

-- 人ごとの通知の設定: 内容を出すか・通知しない時間帯（その人のタイムゾーンの時。start == end なら無し）
CREATE TABLE notify_settings (
  user_id TEXT PRIMARY KEY,
  preview INTEGER NOT NULL DEFAULT 1,
  quiet_start INTEGER,
  quiet_end INTEGER,
  updated_at INTEGER NOT NULL
);
