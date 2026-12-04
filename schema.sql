CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT,
  due TEXT,                       -- YYYY-MM-DD
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  source TEXT,                    -- e.g. 'email' for to-dos created from the inbox check
  ref TEXT                        -- opaque id from the creator; never returned by the API; prevents duplicates
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_ref ON todos(ref) WHERE ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board TEXT NOT NULL DEFAULT 'personal',   -- personal | research
  title TEXT NOT NULL,
  body TEXT,
  tags TEXT,
  status TEXT NOT NULL DEFAULT 'spark',     -- spark | exploring | active | shelved | done
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS research (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'paper',       -- paper | experiment | deadline | reading
  title TEXT NOT NULL,
  url TEXT,
  due TEXT,
  status TEXT NOT NULL DEFAULT 'todo',      -- todo | in-progress | done
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Events added through the API (e.g. by the Discord bot). Merged into the calendar view.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  start TEXT NOT NULL,            -- ISO 8601 with offset/Z, or YYYY-MM-DD for all-day
  "end" TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Where you are (private: the API requires the token even to read). Used for the digest's weather.
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  place TEXT NOT NULL,
  label TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  tz TEXT,
  start TEXT NOT NULL,
  "end" TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Bot <-> Claude Code bridge (private: every endpoint needs the token, even to read).
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author TEXT NOT NULL CHECK (author IN ('bot', 'claude-code')),
  body TEXT NOT NULL,
  seen_by_bot TEXT,
  seen_by_claude_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  proposed_by TEXT NOT NULL CHECK (proposed_by IN ('bot', 'claude-code')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'done')),
  decided_via TEXT CHECK (decided_via IN ('ui', 'discord')),
  decided_at TEXT,
  notified_at TEXT,
  result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals (status);
