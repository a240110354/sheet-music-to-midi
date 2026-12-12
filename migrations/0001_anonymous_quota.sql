-- Anonymous conversion quota for the free converter (backend contract): the
-- free plan converts 5 pages per UTC month per visitor. GET /api/quota never
-- creates a row; a row appears only when pages are consumed.
CREATE TABLE IF NOT EXISTS anonymous_quota (
  id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, period_start)
);

-- One row per successful recognition; conversion_id makes /api/quota/consume
-- idempotent, so a retried request never counts pages twice.
CREATE TABLE IF NOT EXISTS anonymous_conversions (
  conversion_id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL,
  pages INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
