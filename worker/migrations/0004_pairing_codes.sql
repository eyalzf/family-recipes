-- Device pairing codes (Eyal 2026-12-29): a registered member generates a
-- 6-digit code on one browser to enroll another browser/PWA as themselves.
-- Single-use, 5-minute expiry, one active code per member, stored hashed
-- (salted with APP_SECRET in the worker, never plaintext).
CREATE TABLE pairing_codes (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id),
  code_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','consumed','revoked','expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX idx_pairing_member_status ON pairing_codes(member_id, status);
CREATE INDEX idx_pairing_hash ON pairing_codes(code_hash);
-- Brute-force guard for the anonymous redeem endpoint: failures per IP
-- (stored hashed), locked after 5 wrong tries.
CREATE TABLE pairing_rate (
  ip_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT
);
