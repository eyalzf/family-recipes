CREATE TABLE members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor','admin')),
  created_at TEXT NOT NULL
);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','consumed','revoked')),
  created_at TEXT NOT NULL,
  consumed_at TEXT
);
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  label TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT,
  gluten_free INTEGER NOT NULL DEFAULT 0,
  vegetarian INTEGER NOT NULL DEFAULT 0,
  prep_minutes INTEGER,
  has_freeze INTEGER NOT NULL DEFAULT 0,
  added_by TEXT REFERENCES members(id),
  demo INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_recipes_category ON recipes(category);
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  recipe_id TEXT,
  member_id TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_recipe ON audit(recipe_id, created_at);
CREATE TABLE shopping_sends (
  id TEXT PRIMARY KEY,
  recipe_id TEXT,
  member_id TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE images (
  key TEXT PRIMARY KEY,
  recipe_id TEXT,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
