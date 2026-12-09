-- MemVault Phase 0 initial schema
-- All timestamps are INTEGER Unix milliseconds from the Worker clock.

CREATE TABLE context_packs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id TEXT NOT NULL REFERENCES context_packs(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked', 'expired')),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 300),
  source_type TEXT NOT NULL CHECK (source_type IN ('user_stated', 'ai_inferred', 'export_import')),
  source_model TEXT,
  confidence REAL NOT NULL,
  supersedes_id INTEGER REFERENCES facts(id),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  CHECK (status <> 'active' OR activated_at IS NOT NULL)
);

CREATE TABLE model_connections (
  model_id TEXT PRIMARY KEY,
  allowed_packs TEXT NOT NULL,
  max_facts INTEGER NOT NULL DEFAULT 20,
  last_seen_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  action TEXT NOT NULL,
  pack_ids TEXT,
  fact_count INTEGER NOT NULL DEFAULT 0,
  est_tokens INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE facts_fts USING fts5(
  content,
  content='facts',
  content_rowid='id'
);

CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
  INSERT INTO facts_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER facts_ad AFTER DELETE ON facts BEGIN
  INSERT INTO facts_fts(facts_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;

CREATE TRIGGER facts_au AFTER UPDATE ON facts BEGIN
  INSERT INTO facts_fts(facts_fts, rowid, content) VALUES ('delete', old.id, old.content);
  INSERT INTO facts_fts(rowid, content) VALUES (new.id, new.content);
END;

INSERT OR IGNORE INTO context_packs (id, name) VALUES
  ('core', 'Core Profile'),
  ('coding', 'Coding & Stack'),
  ('work', 'Work & Projects'),
  ('personal', 'Personal Preferences');

-- Claude gets all four packs so Phase 0 validation can test personal preferences; editable per deployment.
INSERT OR IGNORE INTO model_connections (model_id, allowed_packs, max_facts, last_seen_at) VALUES
  ('claude', '["core","coding","work","personal"]', 20, 0),
  ('chatgpt', '["core","personal"]', 20, 0),
  ('gemini', '["core","work"]', 20, 0);
