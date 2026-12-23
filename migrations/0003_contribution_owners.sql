-- No contributor email addresses are stored in plaintext.
CREATE TABLE IF NOT EXISTS contribution_owners (
  kind TEXT NOT NULL CHECK (kind IN ('contribution','song')),
  item_id TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (kind,item_id)
);
CREATE INDEX IF NOT EXISTS contribution_owners_email ON contribution_owners(owner_hash,kind);
