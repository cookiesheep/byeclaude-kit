-- Public counts form a single consistent read. No sample or estimated data.
CREATE TABLE IF NOT EXISTS report_totals (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  batches INTEGER NOT NULL DEFAULT 0 CHECK (batches BETWEEN 0 AND 9007199254740991),
  sessions INTEGER NOT NULL DEFAULT 0 CHECK (sessions BETWEEN 0 AND 9007199254740991),
  skills INTEGER NOT NULL DEFAULT 0 CHECK (skills BETWEEN 0 AND 9007199254740991),
  blocks INTEGER NOT NULL DEFAULT 0 CHECK (blocks BETWEEN 0 AND 9007199254740991)
) STRICT;
INSERT INTO report_totals (id) VALUES (1) ON CONFLICT(id) DO NOTHING;

-- Permanent idempotency markers. No individual counts, times or device IDs.
CREATE TABLE IF NOT EXISTS report_batches (
  digest TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  claim TEXT NOT NULL
) STRICT;

-- Site and nonce form one digest. Marker lifetime covers the full signature window.
CREATE TABLE IF NOT EXISTS report_nonces (
  digest TEXT PRIMARY KEY,
  claim TEXT NOT NULL,
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS report_nonces_expiry ON report_nonces(expires);

-- Keyed, short-lived bucket IDs rotate every window. Never store network addresses.
CREATE TABLE IF NOT EXISTS rate_buckets (
  digest TEXT PRIMARY KEY,
  used INTEGER NOT NULL CHECK (used > 0),
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS rate_buckets_expiry ON rate_buckets(expires);
