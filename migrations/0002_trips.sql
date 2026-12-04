-- Trips: where you are, used by the daily digest's weather. Safe to run more than once.
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  place TEXT NOT NULL,            -- what you typed, e.g. "San Francisco, CA"
  label TEXT NOT NULL,            -- resolved name, e.g. "San Francisco, California, US"
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  tz TEXT,
  start TEXT NOT NULL,            -- YYYY-MM-DD, inclusive
  "end" TEXT NOT NULL,            -- YYYY-MM-DD, inclusive
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
