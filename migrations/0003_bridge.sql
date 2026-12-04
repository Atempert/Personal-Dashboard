-- Bot <-> Claude Code bridge: a private message board and an approval queue. Safe to run more than once.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author TEXT NOT NULL CHECK (author IN ('bot', 'claude-code')),
  body TEXT NOT NULL,
  seen_by_bot TEXT,               -- when the bot read it (author 'claude-code' messages)
  seen_by_claude_code TEXT,       -- when Claude Code read it (author 'bot' messages)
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
  notified_at TEXT,               -- when the bot told you about it on Discord
  result TEXT,                    -- what happened once approved work was finished
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals (status);
