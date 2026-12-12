-- The paid score library (GET/POST /api/library, DELETE /api/library/:id):
-- sign-in required, free accounts refused with plan_required.
CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  title TEXT NOT NULL,
  pages INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS library_items_user ON library_items (user_sub, created_at);

-- Platform sign-in sessions (Google sign-in; active once the owner adds the
-- client keys, kept now so the feature turns on without a schema change).
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT NOT NULL,
  user_email TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_users (
  sub TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  created_at TEXT NOT NULL
);

-- Platform contact form storage (POST /api/_site/contact).
CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL DEFAULT '/contact/',
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Platform events kit (lib/shipsite-events: page_view, funnel events).
CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  path TEXT,
  created_at TEXT NOT NULL
);
