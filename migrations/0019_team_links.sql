-- 各メンバーが切り替え先として登録した Kumo の URL
CREATE TABLE team_links (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (user_id, origin)
);
