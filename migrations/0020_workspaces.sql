-- 同じ Kumo で作成したチームと、そのチームに入れるメールアドレス・ドメイン。
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (owner_email, request_id)
);

CREATE TABLE workspace_emails (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'blocked')),
  added_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, email)
);
CREATE INDEX workspace_emails_by_email ON workspace_emails(email, role);

CREATE TABLE workspace_domains (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  domain TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, domain)
);
CREATE INDEX workspace_domains_by_domain ON workspace_domains(domain);
