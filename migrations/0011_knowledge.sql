-- ===== ナレッジの自動まとめ（src/worker/knowledge） =====
-- まとめる元（チャンネル・Slack のチャンネル・会議メモ）と、入れる先のナレッジベース
CREATE TABLE knowledge_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                      -- 'chat' | 'slack' | 'meet'
  ref TEXT NOT NULL,                       -- chat: チャンネルのページID / slack: チャンネルID / meet: '*'（届いた会議メモすべて）
  label TEXT NOT NULL DEFAULT '',
  database_id TEXT NOT NULL,               -- ナレッジベース
  task_database_id TEXT,                   -- 会議の「次のステップ」を入れるデータベース（任意）
  mode TEXT NOT NULL DEFAULT 'threads',    -- 'threads'（返信のあるスレッド）| 'flagged'（📝 などを付けたもの）| 'all'
  owner_id TEXT NOT NULL,                  -- この人の権限で読み書きする
  cursor TEXT,                             -- どこまで読んだか
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);

-- Apps Script などから届いた会議メモ（まとめたら processed_at を入れる）
CREATE TABLE knowledge_inbox (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- 'meet'
  key TEXT NOT NULL,                       -- 例: Google ドキュメントの ID
  title TEXT NOT NULL,
  url TEXT,
  body TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  processed_at INTEGER,
  UNIQUE (user_id, kind, key)
);
CREATE INDEX knowledge_inbox_pending ON knowledge_inbox(kind, processed_at);

-- 実行の記録（管理画面に出す）。external は、Muse など MCP でつないだ AI に渡した「まとめ待ち」の束
CREATE TABLE knowledge_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  summarizer TEXT NOT NULL DEFAULT 'builtin',  -- 'builtin'（Kumo が Claude API で）| 'external'（MCP でつないだ AI）
  user_id TEXT,                                -- external: 束を受け取った人
  checkpoint TEXT,                             -- external: 終わったときに進める位置（JSON: { cursor, inbox }）
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  units INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  tasks INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX knowledge_runs_source ON knowledge_runs(source_id, started_at DESC);

-- 個人用トークンの使い道: 'mcp'（AI 連携）| 'ingest'（会議メモの送信だけ）
ALTER TABLE mcp_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'mcp';
