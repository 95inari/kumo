-- ===== 取り込み（選んだ文章 → データベースの決まった場所） =====
-- captures: 取り込んだ記録。行に「出典」を出す・取り消す・同じ操作の二重登録を防ぐのに使う
CREATE TABLE captures (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,                   -- 'doc' | 'chat' | 'slack' | 'web' | 'ai'
  source_ref TEXT NOT NULL,                    -- 例: chat:<チャンネルID>:<メッセージ番号> / slack:<チーム>:<チャンネル>:<ts>
  source_url TEXT,
  source_label TEXT NOT NULL DEFAULT '',       -- 表示用（例: 「#開発 · 田中」）
  excerpt TEXT NOT NULL,                       -- 選んだ文章（そのまま）
  database_id TEXT NOT NULL,
  page_id TEXT NOT NULL,                       -- 入れた行
  property_id TEXT NOT NULL,                   -- 項目ID / 'title' / 'body'
  created_row INTEGER NOT NULL DEFAULT 0,      -- 1 = この取り込みで行を作った
  undo TEXT,                                   -- 取り消しに使う情報（JSON）
  created_at INTEGER NOT NULL,
  undone_at INTEGER,
  UNIQUE (user_id, request_id)
);
CREATE INDEX captures_page ON captures(page_id, created_at DESC);
CREATE INDEX captures_source ON captures(source_ref);

-- capture_presets: よく使う保存先（「バグ DB に新しい行」など）。owner_id が NULL なら全員で使う
CREATE TABLE capture_presets (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  created_by TEXT NOT NULL,
  name TEXT NOT NULL,
  database_id TEXT NOT NULL,
  row_id TEXT,                                 -- NULL = 毎回新しい行
  property_id TEXT NOT NULL,                   -- 項目ID / 'title' / 'body'
  mode TEXT NOT NULL DEFAULT 'set',            -- 'set' | 'append'
  defaults TEXT NOT NULL DEFAULT '[]',         -- 一緒に入れる値（MCP の fields と同じ形）
  created_at INTEGER NOT NULL
);
CREATE INDEX capture_presets_owner ON capture_presets(owner_id, created_at);
