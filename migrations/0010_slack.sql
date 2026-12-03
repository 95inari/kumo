-- ===== Slack 連携 =====
-- Slack のユーザーと Kumo のユーザーの対応（Slack のメールアドレスで照合した結果を覚えておく）。
-- user_id が NULL なら、そのメールの Kumo アカウントが無かった（しばらくしてから確かめ直す）
CREATE TABLE slack_users (
  slack_user_id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  user_id TEXT,
  email TEXT,
  name TEXT NOT NULL DEFAULT '',
  checked_at INTEGER NOT NULL
);

-- 連携などの設定（管理画面で変える）
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
