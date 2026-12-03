-- Adds "source" (e.g. 'email') and "ref" (an opaque id from the creator, used to avoid duplicates) to todos.
-- Run ONCE against an existing database:  npm run db:migrate
ALTER TABLE todos ADD COLUMN source TEXT;
ALTER TABLE todos ADD COLUMN ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_ref ON todos(ref) WHERE ref IS NOT NULL;
