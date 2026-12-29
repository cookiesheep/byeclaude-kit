-- One verified public repository per immutable GitHub repository ID.
-- Only this table contributes counts. Timestamps are UTC milliseconds.
CREATE TABLE IF NOT EXISTS github_repositories (
  id INTEGER PRIMARY KEY CHECK (id > 0),
  repo TEXT NOT NULL UNIQUE COLLATE NOCASE,
  stars INTEGER NOT NULL CHECK (stars >= 0),
  language TEXT,
  revision TEXT NOT NULL,
  license_path TEXT NOT NULL,
  declaration_path TEXT,
  first_seen INTEGER NOT NULL,
  verified_at INTEGER NOT NULL,
  next_check INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS github_fresh ON github_repositories(verified_at);
CREATE INDEX IF NOT EXISTS github_refresh ON github_repositories(next_check);

-- Search results are public hints only. Never display a queue entry as evidence.
CREATE TABLE IF NOT EXISTS github_candidates (
  repo TEXT NOT NULL COLLATE NOCASE,
  path TEXT NOT NULL,
  due INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL,
  PRIMARY KEY (repo, path)
) STRICT;
CREATE INDEX IF NOT EXISTS github_candidates_due ON github_candidates(due);

-- Badge and lookup submissions are unverified. Store only a short-lived encrypted
-- job and a deduplication digest, never a sender, network address or raw slug.
CREATE TABLE IF NOT EXISTS github_requests (
  digest TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  due INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS github_requests_due ON github_requests(due);

-- A single progress cursor survives isolate restarts. No access tokens in D1.
CREATE TABLE IF NOT EXISTS github_sweep (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cursor TEXT,
  last_scan INTEGER,
  next_search INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  leased_until INTEGER NOT NULL DEFAULT 0,
  backoff INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO github_sweep(id) VALUES (1) ON CONFLICT(id) DO NOTHING;
