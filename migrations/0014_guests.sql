-- ===== 外部ゲスト: 招待されたチャンネルだけを使える、ワークスペースの外の人 =====
-- users.role に 'guest' が入る（role は TEXT なので列は変えない）。ゲストは許可リストに入れず、ここだけで決まる。

-- 招待。リンクのトークンはハッシュだけを持つ。1 回限り・期限つき・招待したメールアドレスでしか受け取れない
CREATE TABLE guest_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  page_id TEXT NOT NULL,           -- 招待したチャンネル
  invited_by TEXT NOT NULL,
  access_days INTEGER,             -- 参加してから使える日数（NULL = 期限なし）
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,     -- リンクの期限
  accepted_at INTEGER,
  accepted_by TEXT,
  revoked_at INTEGER,
  revoked_by TEXT
);
CREATE INDEX guest_invites_page ON guest_invites(page_id, created_at DESC);
CREATE INDEX guest_invites_email ON guest_invites(email);

-- ゲストが参加しているチャンネル（ゲストが見られるのはここにあるチャンネルだけ）
CREATE TABLE guest_channels (
  user_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,              -- NULL = 期限なし
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX guest_channels_page ON guest_channels(page_id);

-- チャンネルごとの「外部ゲストを招待できる」（非公開チャンネルだけ）
ALTER TABLE chat_heads ADD COLUMN guests_allowed INTEGER NOT NULL DEFAULT 0;
