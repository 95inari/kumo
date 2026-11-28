-- ===== アクセスの足跡・ブロック =====
ALTER TABLE sessions ADD COLUMN ip TEXT;
ALTER TABLE sessions ADD COLUMN country TEXT;
ALTER TABLE sessions ADD COLUMN city TEXT;
ALTER TABLE sessions ADD COLUMN device_id TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;

CREATE TABLE access_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  email TEXT,
  session_id TEXT,
  device_id TEXT,
  event TEXT NOT NULL,          -- login | login_denied | login_failed | logout | blocked | session_revoked | block_added | block_removed
  ip TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  asn INTEGER,
  as_org TEXT,
  user_agent TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX access_logs_created ON access_logs(created_at DESC);
CREATE INDEX access_logs_user ON access_logs(user_id, created_at DESC);
CREATE INDEX access_logs_ip ON access_logs(ip, created_at DESC);

CREATE TABLE blocks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,           -- ip（IP/CIDR）| device（端末）| country（国コード）
  value TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE UNIQUE INDEX blocks_kind_value ON blocks(kind, value);
