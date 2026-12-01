-- Gemini API など、Authorization ヘッダーを指定できるクライアント用の個人トークン。
CREATE TABLE mcp_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  can_write INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX mcp_tokens_owner ON mcp_tokens(user_id);

-- 招待を取り消したあと再登録しても、以前の OAuth 同意や個人用トークンは復活させない。
ALTER TABLE users ADD COLUMN mcp_grant_generation INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER mcp_revoke_on_disable AFTER UPDATE OF disabled ON users
WHEN NEW.disabled = 1 AND OLD.disabled = 0
BEGIN
  UPDATE users SET mcp_grant_generation = mcp_grant_generation + 1 WHERE id = NEW.id;
  DELETE FROM mcp_tokens WHERE user_id = NEW.id;
END;
