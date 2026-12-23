-- Remember Mark platform schema v1
-- Timestamps are ISO 8601 UTC strings. Ids are prefixed ULIDs (see docs/api-contract.md).

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,           -- JSON
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Server-generated secrets (signing key, hash salt) and hashed credentials (event code).
CREATE TABLE secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('facebook','instagram','google_photos','upload','other')),
  url TEXT,                      -- private provenance, admin only
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('image','video')),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  orientation INTEGER NOT NULL DEFAULT 1,
  sha256 TEXT NOT NULL,
  original_key TEXT NOT NULL,    -- private original in media store
  origin TEXT NOT NULL CHECK (origin IN ('import','guest')),
  source_id TEXT REFERENCES sources(id),
  source_ref TEXT,
  taken_at TEXT,
  caption TEXT,
  review_state TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_state IN ('unreviewed','approved','set_aside','unsure')),
  favorite INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'visible' CHECK (visibility IN ('visible','hidden')),
  contribution_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX assets_import_sha ON assets(sha256) WHERE origin = 'import';
CREATE INDEX assets_review ON assets(origin, review_state, visibility);
CREATE INDEX assets_created ON assets(created_at);

CREATE TABLE derivatives (
  asset_id TEXT NOT NULL REFERENCES assets(id),
  variant TEXT NOT NULL CHECK (variant IN ('display','thumb')),
  key TEXT NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, variant)
);

CREATE TABLE contributions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('live','pending','hidden')),
  display_name TEXT,
  memory_text TEXT,
  caption TEXT,
  asset_id TEXT REFERENCES assets(id),
  visitor_hash TEXT,
  ip_hash TEXT,
  live_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX contributions_status ON contributions(status, created_at);

CREATE TABLE reactions (
  target_type TEXT NOT NULL CHECK (target_type IN ('asset','contribution')),
  target_id TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('love','moved')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (target_type, target_id, visitor_hash, kind)
);
CREATE INDEX reactions_target ON reactions(target_id, kind);

CREATE TABLE removal_requests (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('asset','contribution')),
  target_id TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','withdrawn','actioned','dismissed')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX removal_status ON removal_requests(status, created_at);
CREATE INDEX removal_target ON removal_requests(target_id, status);

CREATE TABLE reviewers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_by TEXT,
  revoked_at TEXT,
  last_seen_at TEXT
);

CREATE TABLE review_leases (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id),
  reviewer_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX leases_reviewer ON review_leases(reviewer_id, expires_at);

CREATE TABLE review_decisions (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  actor TEXT NOT NULL,            -- reviewer:<id> | admin:<email> | key:<id>
  reviewer_id TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('approve','set_aside','favorite','unsure','reset')),
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX decisions_asset ON review_decisions(asset_id, created_at);
CREATE INDEX decisions_reviewer ON review_decisions(reviewer_id);

CREATE TABLE songs (
  id TEXT PRIMARY KEY,
  title TEXT,
  artist TEXT,
  url TEXT,
  contributor_name TEXT,
  story TEXT,
  group_key TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  visitor_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX songs_group ON songs(group_key);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_by TEXT,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT                    -- JSON
);
CREATE INDEX audit_at ON audit_log(at);

-- Slide change feed for incremental slideshow polling. Readers keep their own cursor.
CREATE TABLE slide_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  slide_id TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX slide_changes_id ON slide_changes(slide_id);

CREATE TABLE idempotency (
  key TEXT PRIMARY KEY,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

-- Fallback media store when R2 is not available.
CREATE TABLE blobs (
  key TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  parts INTEGER NOT NULL
);
CREATE TABLE blob_parts (
  key TEXT NOT NULL,
  part INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (key, part)
);
