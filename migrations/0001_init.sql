-- ===== ユーザー・認証 =====
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member',        -- 'admin' | 'member'
  color TEXT NOT NULL DEFAULT '#2563eb',
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

-- Admin が登録した「ログインしてよいメールアドレス」
CREATE TABLE allowed_emails (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'member',
  added_by TEXT,
  created_at INTEGER NOT NULL
);

-- ドメイン単位の許可（例: example.com の全員）
CREATE TABLE allowed_domains (
  domain TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'member',
  added_by TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                         -- sha256(token)
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- ===== ページ =====
CREATE TABLE pages (
  id TEXT PRIMARY KEY,
  parent_id TEXT,                              -- 親ページ（NULL=ルート）
  database_id TEXT,                            -- データベースの行なら所属DBのページID
  type TEXT NOT NULL,                          -- 'doc' | 'board' | 'database'
  title TEXT NOT NULL DEFAULT '',
  icon TEXT,
  cover TEXT,
  sort_key TEXT NOT NULL,
  properties TEXT NOT NULL DEFAULT '{}',       -- DB行のプロパティ値 (JSON)
  is_template INTEGER NOT NULL DEFAULT 0,
  full_width INTEGER NOT NULL DEFAULT 0,
  restricted INTEGER NOT NULL DEFAULT 0,       -- 1 = 権限を個別設定（子ページに継承）
  default_access TEXT NOT NULL DEFAULT 'edit', -- restricted=1 のときワークスペース全員の権限 'none'|'view'|'edit'|'full'
  share_token TEXT UNIQUE,                     -- Web公開リンク
  created_by TEXT,
  updated_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER,
  archived_by TEXT
);
CREATE INDEX pages_parent ON pages(parent_id, sort_key);
CREATE INDEX pages_database ON pages(database_id, sort_key);
CREATE INDEX pages_archived ON pages(archived_at);

-- ページごとの個別権限（principal = メールアドレス）
CREATE TABLE page_permissions (
  page_id TEXT NOT NULL,
  email TEXT NOT NULL,
  access TEXT NOT NULL,                        -- 'none'|'view'|'edit'|'full'
  PRIMARY KEY (page_id, email)
);

CREATE TABLE favorites (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  sort_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id)
);

CREATE TABLE recents (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  visited_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX recents_user ON recents(user_id, visited_at DESC);

-- ページ間リンク（バックリンク用）
CREATE TABLE page_links (
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  PRIMARY KEY (source_id, target_id)
);
CREATE INDEX page_links_target ON page_links(target_id);

-- 全文検索（trigram で日本語も部分一致できるようにする）
CREATE VIRTUAL TABLE page_fts USING fts5(page_id UNINDEXED, title, body, tokenize = 'trigram');

-- ===== データベース =====
CREATE TABLE db_properties (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  sort_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX db_properties_db ON db_properties(database_id, sort_key);

CREATE TABLE db_views (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,                          -- 'table'|'board'|'list'|'gallery'|'calendar'
  config TEXT NOT NULL DEFAULT '{}',
  sort_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX db_views_db ON db_views(database_id, sort_key);

-- ===== 通知（@メンション） =====
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  actor_id TEXT,
  page_id TEXT,
  kind TEXT NOT NULL,                          -- 'mention' | 'comment' | 'share'
  body TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);
