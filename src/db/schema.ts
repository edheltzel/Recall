export const SETTINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);
`;

// Database schema for RECALL
// Version tracking uses PRAGMA user_version (see migrations.ts)

export const LOA_MESSAGE_SOURCES_SCHEMA = `
CREATE TABLE IF NOT EXISTS loa_message_sources (
  loa_id INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  timestamp DATETIME NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  project TEXT,
  importance INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  PRIMARY KEY (loa_id, ordinal),
  UNIQUE (loa_id, message_id),
  FOREIGN KEY (loa_id) REFERENCES loa_entries(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_loa_message_sources_message_id
ON loa_message_sources(message_id);
`;

export const LOA_MESSAGE_RETENTION_SCHEMA = `
CREATE TRIGGER IF NOT EXISTS loa_automatic_message_ranges_bd
BEFORE DELETE ON messages BEGIN
  UPDATE loa_entries SET
    message_range_start = CASE WHEN message_range_start = old.id THEN NULL ELSE message_range_start END,
    message_range_end = CASE WHEN message_range_end = old.id THEN NULL ELSE message_range_end END
  WHERE tags LIKE 'automatic-capture,%'
    AND (message_range_start = old.id OR message_range_end = old.id);
END;
CREATE TRIGGER IF NOT EXISTS loa_message_sources_messages_ad
AFTER DELETE ON messages BEGIN
  UPDATE loa_message_sources SET content = '' WHERE message_id = old.id;
END;
`;

export const HOST_INGEST_GENERATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS host_ingest_generations (
  generation_id TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  max_message_id INTEGER NOT NULL DEFAULT 0,
  ready         INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  fts_ready     INTEGER NOT NULL DEFAULT 0 CHECK (fts_ready IN (0, 1)),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'active', 'superseded'))
);

CREATE TABLE IF NOT EXISTS host_ingest_generation_messages (
  generation_id  TEXT NOT NULL,
  ordinal        INTEGER NOT NULL,
  source         TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  message_key    TEXT NOT NULL,
  message_id     INTEGER,
  timestamp      DATETIME,
  role           TEXT CHECK (role IN ('user', 'assistant', 'system')),
  content        TEXT,
  project        TEXT,
  importance     INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance     TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  source_position INTEGER,
  fts_pending    INTEGER NOT NULL DEFAULT 0 CHECK (fts_pending IN (0, 1)),
  PRIMARY KEY (generation_id, message_key),
  UNIQUE (generation_id, ordinal),
  FOREIGN KEY (generation_id) REFERENCES host_ingest_generations(generation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS host_ingest_embedding_invalidations (
  generation_id TEXT NOT NULL,
  message_id    INTEGER NOT NULL,
  PRIMARY KEY (generation_id, message_id),
  FOREIGN KEY (generation_id) REFERENCES host_ingest_generations(generation_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_host_ingest_generation_session
  ON host_ingest_generations(source, session_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_host_ingest_generation_status_max
  ON host_ingest_generations(status, max_message_id);
CREATE INDEX IF NOT EXISTS idx_host_ingest_generation_pending
  ON host_ingest_generations(status, created_at);
CREATE INDEX IF NOT EXISTS idx_host_ingest_generation_message_id
  ON host_ingest_generation_messages(message_id);
`;

export const HOST_INGEST_GENERATION_FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS host_ingest_generation_messages_fts USING fts5(
  content,
  project,
  generation_id UNINDEXED
);
CREATE TRIGGER IF NOT EXISTS host_ingest_generation_messages_fts_ad
AFTER DELETE ON host_ingest_generation_messages
WHEN old.message_id IS NOT NULL BEGIN
  DELETE FROM host_ingest_generation_messages_fts
  WHERE rowid = old.message_id AND NOT EXISTS (
    SELECT 1
    FROM host_ingest_generation_messages AS generated
    JOIN host_ingest_generations AS generation
      ON generation.generation_id = generated.generation_id
     AND generation.status = 'active'
    JOIN host_ingest_state AS state
      ON state.active_generation = generated.generation_id
     AND state.source = generated.source
     AND state.session_id = generated.session_id
    WHERE generated.message_id = old.message_id
      AND generated.content IS NOT NULL
      AND (generated.source NOT IN ('grok', 'omp') OR generated.source_position IS NOT NULL)
  );
END;
CREATE TRIGGER IF NOT EXISTS host_ingest_generation_messages_fts_au
AFTER UPDATE OF message_id, content, project, source_position
ON host_ingest_generation_messages BEGIN
  DELETE FROM host_ingest_generation_messages_fts
  WHERE rowid = old.message_id AND EXISTS (
    SELECT 1 FROM host_ingest_generations AS generation
    JOIN host_ingest_state AS state
      ON state.active_generation = generation.generation_id
     AND state.source = generation.source
     AND state.session_id = generation.session_id
    WHERE generation.generation_id = old.generation_id
      AND generation.status = 'active'
  );
  INSERT INTO host_ingest_generation_messages_fts(
    rowid, content, project, generation_id
  )
  SELECT new.message_id, new.content, new.project, new.generation_id
  WHERE new.content IS NOT NULL
    AND new.message_id IS NOT NULL
    AND (new.source NOT IN ('grok', 'omp') OR new.source_position IS NOT NULL)
    AND EXISTS (
      SELECT 1 FROM host_ingest_generations AS generation
      WHERE generation.generation_id = new.generation_id
        AND generation.status = 'active'
    );
END;
`;

export const REBUILD_HOST_INGEST_GENERATION_FTS = `
UPDATE host_ingest_generations SET fts_ready = 0;
UPDATE host_ingest_generation_messages SET fts_pending = 1;
DELETE FROM host_ingest_generation_messages_fts;
INSERT INTO host_ingest_generation_messages_fts(
  rowid, content, project, generation_id
)
SELECT generated.message_id, generated.content, generated.project,
  generated.generation_id
FROM host_ingest_generation_messages AS generated
JOIN host_ingest_generations AS generation
  ON generation.generation_id = generated.generation_id
 AND generation.status = 'active'
JOIN host_ingest_state AS state
  ON state.active_generation = generated.generation_id
 AND state.source = generated.source
 AND state.session_id = generated.session_id
WHERE generated.content IS NOT NULL
  AND generated.message_id IS NOT NULL
  AND (generated.source NOT IN ('grok', 'omp') OR generated.source_position IS NOT NULL);
UPDATE host_ingest_generation_messages SET fts_pending = 0
WHERE EXISTS (
  SELECT 1 FROM host_ingest_generations AS generation
  JOIN host_ingest_state AS state
    ON state.active_generation = generation.generation_id
   AND state.source = generation.source
   AND state.session_id = generation.session_id
  WHERE generation.generation_id = host_ingest_generation_messages.generation_id
    AND generation.status = 'active'
);
UPDATE host_ingest_generations SET fts_ready = 1
WHERE status = 'active' AND EXISTS (
  SELECT 1 FROM host_ingest_state AS state
  WHERE state.active_generation = host_ingest_generations.generation_id
);
`;

export const CREATE_TABLES = `
${SETTINGS_SCHEMA}
-- Sessions table: tracks coding agent sessions (Claude Code, OpenCode, etc.)
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  summary TEXT,
  project TEXT,
  cwd TEXT,
  git_branch TEXT,
  model TEXT,
  source TEXT DEFAULT 'unknown'
);

-- Messages table: conversation turns (user/assistant)
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  timestamp DATETIME NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  project TEXT,
  importance INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  access_count INTEGER DEFAULT 0,
  last_accessed DATETIME,
  host_ingest_token TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

-- Decisions table: architectural and process decisions
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  session_id TEXT,
  category TEXT,
  project TEXT,
  decision TEXT NOT NULL,
  reasoning TEXT,
  alternatives TEXT,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'reverted')),
  importance INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  access_count INTEGER DEFAULT 0,
  last_accessed DATETIME,
  confidence TEXT DEFAULT 'medium' CHECK (confidence IN ('high', 'medium', 'low')),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

-- Learnings table: problems solved and patterns discovered
CREATE TABLE IF NOT EXISTS learnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  session_id TEXT,
  category TEXT,
  project TEXT,
  problem TEXT NOT NULL,
  solution TEXT,
  prevention TEXT,
  tags TEXT,
  importance INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  access_count INTEGER DEFAULT 0,
  last_accessed DATETIME,
  confidence TEXT DEFAULT 'medium' CHECK (confidence IN ('high', 'medium', 'low')),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

-- Breadcrumbs table: context, notes, references
CREATE TABLE IF NOT EXISTS breadcrumbs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  session_id TEXT,
  content TEXT NOT NULL,
  category TEXT,
  project TEXT,
  importance INTEGER DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  expires_at DATETIME,
  access_count INTEGER DEFAULT 0,
  last_accessed DATETIME,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

-- Schema version tracking
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Library of Alexandria entries (curated knowledge with lineage)
CREATE TABLE IF NOT EXISTS loa_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  title TEXT NOT NULL,
  description TEXT,
  fabric_extract TEXT NOT NULL,
  message_range_start INTEGER,
  message_range_end INTEGER,
  snapshot_max_message_id INTEGER,
  parent_loa_id INTEGER,
  session_id TEXT,
  project TEXT,
  tags TEXT,
  message_count INTEGER,
  importance INTEGER DEFAULT 8 CHECK (importance BETWEEN 1 AND 10),
  provenance TEXT CHECK (provenance IN ('verbatim', 'user_authored', 'extracted', 'derived')),
  -- Source lineage: JSON references to records this entry was built from.
  -- parent_loa_id chains LoA→LoA. Nullable when exact lineage is unavailable
  -- (ADR-0001).
  source_ids TEXT,
  access_count INTEGER DEFAULT 0,
  last_accessed DATETIME,
  FOREIGN KEY (parent_loa_id) REFERENCES loa_entries(id),
  FOREIGN KEY (message_range_start) REFERENCES messages(id),
  FOREIGN KEY (message_range_end) REFERENCES messages(id)
);

${LOA_MESSAGE_SOURCES_SCHEMA}
${LOA_MESSAGE_RETENTION_SCHEMA}

-- TELOS entries: Purpose framework sections (Problems, Missions, Goals, Challenges, Strategies)
CREATE TABLE IF NOT EXISTS telos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('identity', 'problem', 'mission', 'goal', 'challenge', 'strategy', 'project', 'skill', 'aspiration', 'metric', 'other')),
  category TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  parent_code TEXT,
  source_file TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Documents table: standalone knowledge files (diary, reference, wisdom extracts)
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('diary', 'reference', 'wisdom', 'plan', 'memory', 'enterprise', 'other')),
  content TEXT NOT NULL,
  summary TEXT,
  size_bytes INTEGER,
  file_modified_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Extraction tracker (replaces .extraction_tracker.json)
CREATE TABLE IF NOT EXISTS extraction_tracker (
  conversation_path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  extracted_at TEXT,
  failed_at TEXT,
  retry_after TEXT,
  error TEXT,
  skipped INTEGER DEFAULT 0
);

-- Extraction sessions (replaces SESSION_INDEX.json and HOT_RECALL.md)
CREATE TABLE IF NOT EXISTS extraction_sessions (
  session_id TEXT PRIMARY KEY,
  project TEXT,
  branch TEXT,
  timestamp TEXT NOT NULL,
  summary TEXT,
  topics TEXT,
  conversation_path TEXT
);

-- Extraction errors (replaces ERROR_PATTERNS.json)
CREATE TABLE IF NOT EXISTS extraction_errors (
  error_key TEXT PRIMARY KEY,
  error TEXT NOT NULL,
  fix TEXT,
  context TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

-- Extraction locks (counting semaphore for concurrent extractors)
CREATE TABLE IF NOT EXISTS extraction_locks (
  conversation_path TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL
);

-- Procedures (synthesized from clustered learnings)
CREATE TABLE IF NOT EXISTS procedures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  title TEXT NOT NULL,
  trigger_context TEXT,
  steps TEXT NOT NULL,
  source_learnings TEXT,
  project TEXT,
  times_observed INTEGER DEFAULT 2,
  confidence TEXT DEFAULT 'medium' CHECK (confidence IN ('high', 'medium', 'low'))
);

-- Dedup lineage (issue #45): persistent audit trail of duplicate marking.
-- Non-destructive by default — a 'marked' row hides the duplicate from search
-- while the underlying record stays intact. 'deleted' records a destructive
-- opt-in removal. 'reverted' is reserved vocabulary for a future unmark path
-- (CHECK constraints cannot be widened later without a table rebuild).
CREATE TABLE IF NOT EXISTS dedup_lineage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  survivor_table TEXT NOT NULL,
  survivor_id INTEGER NOT NULL,
  duplicate_table TEXT NOT NULL,
  duplicate_id INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('exact', 'semantic')),
  similarity REAL,
  status TEXT NOT NULL DEFAULT 'marked' CHECK (status IN ('marked', 'deleted', 'reverted')),
  detail TEXT
);

-- Session progress (issue #51): per-session turn/tool counters + the
-- incremental-extraction cursor for the mid-session learning loop. Hooks fire
-- as stateless processes, so this state must persist in the DB rather than in
-- memory. CRUD lives in hooks/lib/session-progress.ts (self-contained,
-- dbPath-injected). Also created by migration 10 → 11 for upgrade parity.
-- prompts_seen / last_correction_turn back the issue #52 correction rate-limit:
-- prompts_seen is MONOTONIC (every UserPromptSubmit, never reset by resetWindow)
-- so a "prompts since last correction" gap survives the per-window counter reset.
CREATE TABLE IF NOT EXISTS session_progress (
  session_id           TEXT PRIMARY KEY,
  conversation_path    TEXT,
  turns_seen           INTEGER DEFAULT 0,
  tools_seen           INTEGER DEFAULT 0,
  last_offset          INTEGER DEFAULT 0,
  runs_this_session    INTEGER DEFAULT 0,
  prompts_seen         INTEGER DEFAULT 0,
  last_correction_turn INTEGER DEFAULT 0,
  updated_at           TEXT
);

/* Automatic lifecycle capture for hosts that supply a stable transcript or
   export command. The state row is the durable watermark; message keys make a
   repeated or overlapping hook delivery idempotent without rewriting sessions. */
CREATE TABLE IF NOT EXISTS host_ingest_state (
  source            TEXT NOT NULL,
  session_id        TEXT NOT NULL,
  transcript_ref    TEXT,
  watermark         TEXT,
  transcript_digest TEXT NOT NULL,
  active_generation TEXT,
  finalized_at      TEXT,
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (source, session_id),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS host_ingest_messages (
  source          TEXT NOT NULL,
  session_id      TEXT NOT NULL,
  message_key     TEXT NOT NULL,
  message_id      INTEGER,
  source_position INTEGER,
  PRIMARY KEY (source, session_id, message_key),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
);

${HOST_INGEST_GENERATION_SCHEMA}
${HOST_INGEST_GENERATION_FTS_SCHEMA}
`;

export const CREATE_INDEXES = `
-- Session indexes
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);

-- Message indexes
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project);
CREATE INDEX IF NOT EXISTS idx_host_ingest_message_id ON host_ingest_messages(message_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_host_ingest_token
  ON messages(host_ingest_token) WHERE host_ingest_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_host_ingest_generation_fts_pending
  ON host_ingest_generation_messages(generation_id, fts_pending, ordinal);
CREATE INDEX IF NOT EXISTS idx_host_ingest_embedding_invalidations_message
  ON host_ingest_embedding_invalidations(message_id, generation_id);
CREATE INDEX IF NOT EXISTS idx_host_ingest_state_active_generation
  ON host_ingest_state(active_generation);

-- Decision indexes
CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project);
CREATE INDEX IF NOT EXISTS idx_decisions_category ON decisions(category);
CREATE INDEX IF NOT EXISTS idx_decisions_created ON decisions(created_at);
CREATE INDEX IF NOT EXISTS idx_decisions_status ON decisions(status);

-- Learning indexes
CREATE INDEX IF NOT EXISTS idx_learnings_project ON learnings(project);
CREATE INDEX IF NOT EXISTS idx_learnings_category ON learnings(category);
CREATE INDEX IF NOT EXISTS idx_learnings_created ON learnings(created_at);

-- Breadcrumb indexes
CREATE INDEX IF NOT EXISTS idx_breadcrumbs_project ON breadcrumbs(project);
CREATE INDEX IF NOT EXISTS idx_breadcrumbs_importance ON breadcrumbs(importance);
CREATE INDEX IF NOT EXISTS idx_breadcrumbs_created ON breadcrumbs(created_at);

-- LoA indexes
CREATE INDEX IF NOT EXISTS idx_loa_project ON loa_entries(project);
CREATE INDEX IF NOT EXISTS idx_loa_created ON loa_entries(created_at);
CREATE INDEX IF NOT EXISTS idx_loa_parent ON loa_entries(parent_loa_id);
CREATE INDEX IF NOT EXISTS idx_loa_importance ON loa_entries(importance);
CREATE INDEX IF NOT EXISTS idx_loa_range_start ON loa_entries(message_range_start);
CREATE INDEX IF NOT EXISTS idx_loa_range_end ON loa_entries(message_range_end);

-- Importance indexes for tiered loading (L1 assembly)
CREATE INDEX IF NOT EXISTS idx_messages_importance ON messages(importance);
CREATE INDEX IF NOT EXISTS idx_decisions_importance ON decisions(importance);
CREATE INDEX IF NOT EXISTS idx_learnings_importance ON learnings(importance);

-- TELOS indexes
CREATE INDEX IF NOT EXISTS idx_telos_type ON telos(type);
CREATE INDEX IF NOT EXISTS idx_telos_category ON telos(category);
CREATE INDEX IF NOT EXISTS idx_telos_parent ON telos(parent_code);

-- Documents indexes
CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(type);
CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at);

-- Extraction session indexes
CREATE INDEX IF NOT EXISTS idx_extraction_sessions_ts ON extraction_sessions(timestamp DESC);

-- Dedup lineage indexes: the partial unique index guarantees a record can be
-- an actively marked duplicate at most once (idempotence); the survivor index
-- supports lineage audits.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dedup_lineage_duplicate
  ON dedup_lineage(duplicate_table, duplicate_id) WHERE status = 'marked';
CREATE INDEX IF NOT EXISTS idx_dedup_lineage_survivor
  ON dedup_lineage(survivor_table, survivor_id);
`;

export const PUBLISHED_MESSAGES_SCHEMA = `
DROP VIEW IF EXISTS active_host_ingest_messages;
DROP VIEW IF EXISTS published_messages;
CREATE VIEW active_host_ingest_messages AS
SELECT stored.source, stored.session_id, stored.message_key,
  stored.message_id, stored.source_position
FROM host_ingest_messages AS stored
WHERE NOT EXISTS (
  SELECT 1
  FROM host_ingest_state AS state
  JOIN host_ingest_generation_messages AS generated
    ON generated.generation_id = state.active_generation
   AND generated.source = state.source
   AND generated.session_id = state.session_id
  WHERE state.source = stored.source
    AND state.session_id = stored.session_id
    AND generated.message_key = stored.message_key
)
UNION ALL
SELECT generated.source, generated.session_id, generated.message_key,
  generated.message_id, generated.source_position
FROM host_ingest_generation_messages AS generated
JOIN host_ingest_state AS state
  ON state.active_generation = generated.generation_id
 AND state.source = generated.source
 AND state.session_id = generated.session_id;

CREATE VIEW IF NOT EXISTS published_messages AS
SELECT message.* FROM messages AS message
WHERE (message.host_ingest_token IS NULL OR EXISTS (
    SELECT 1 FROM host_ingest_messages AS stored
    WHERE stored.message_id = message.id
  ))
  AND NOT EXISTS (
    SELECT 1
    FROM host_ingest_state AS state
    JOIN host_ingest_generation_messages AS generated
      ON generated.generation_id = state.active_generation
     AND generated.source = state.source
     AND generated.session_id = state.session_id
    WHERE generated.message_id = message.id
  )
UNION ALL
SELECT generated.message_id AS id, generated.session_id, generated.timestamp,
  generated.role, generated.content, generated.project, generated.importance,
  generated.provenance, 0 AS access_count, NULL AS last_accessed,
  generated.generation_id AS host_ingest_token
FROM host_ingest_generation_messages AS generated
JOIN host_ingest_state AS state
  ON state.active_generation = generated.generation_id
 AND state.source = generated.source
 AND state.session_id = generated.session_id
WHERE generated.message_id IS NOT NULL
  AND generated.content IS NOT NULL
  AND (generated.source NOT IN ('grok', 'omp') OR generated.source_position IS NOT NULL);
`;

// Per-source-table FTS5 DDL. Single source of truth: the CREATE_FTS /
// CREATE_FTS_TRIGGERS strings consumed by initDb are derived from this map,
// and `recall repair` uses individual entries to recreate one missing index
// without touching the others. All statements are idempotent (IF NOT EXISTS).
//
// The `*_au` triggers are scoped `AFTER UPDATE OF <indexed source columns>` (the
// exact columns each FTS table indexes) — NOT a bare `AFTER UPDATE`. This is the
// frecency bump-on-use guard (issue #153): an access-only UPDATE of
// access_count/last_accessed must not re-fire a full FTS delete+reinsert on the
// hot read path. A real edit to any indexed column still reindexes. Migration
// 13→14 added the access columns; migration 14→15 rescopes these triggers for
// existing installs from THESE SAME strings, so fresh-install DDL, the migration,
// and `recall repair`/`doctor` never drift.
export interface FtsTableSchema {
  /** FTS5 virtual table name (e.g. messages_fts). */
  ftsTable: string;
  createTable: string;
  createTriggers: string;
}

export const FTS_SCHEMA: Record<string, FtsTableSchema> = {
  messages: {
    ftsTable: 'messages_fts',
    createTable: `
-- FTS5 virtual table for messages (conversation search)
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  project,
  content='messages',
  content_rowid='id'
);
`,
    createTriggers: `
-- Messages FTS triggers
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content, project) VALUES (new.id, new.content, new.project);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, project) VALUES('delete', old.id, old.content, old.project);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF content, project ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, project) VALUES('delete', old.id, old.content, old.project);
  INSERT INTO messages_fts(rowid, content, project) VALUES (new.id, new.content, new.project);
END;
`,
  },
  decisions: {
    ftsTable: 'decisions_fts',
    createTable: `
-- FTS5 virtual table for decisions
CREATE VIRTUAL TABLE IF NOT EXISTS decisions_fts USING fts5(
  decision,
  reasoning,
  project,
  content='decisions',
  content_rowid='id'
);
`,
    createTriggers: `
-- Decisions FTS triggers
CREATE TRIGGER IF NOT EXISTS decisions_ai AFTER INSERT ON decisions BEGIN
  INSERT INTO decisions_fts(rowid, decision, reasoning, project) VALUES (new.id, new.decision, new.reasoning, new.project);
END;
CREATE TRIGGER IF NOT EXISTS decisions_ad AFTER DELETE ON decisions BEGIN
  INSERT INTO decisions_fts(decisions_fts, rowid, decision, reasoning, project) VALUES('delete', old.id, old.decision, old.reasoning, old.project);
END;
CREATE TRIGGER IF NOT EXISTS decisions_au AFTER UPDATE OF decision, reasoning, project ON decisions BEGIN
  INSERT INTO decisions_fts(decisions_fts, rowid, decision, reasoning, project) VALUES('delete', old.id, old.decision, old.reasoning, old.project);
  INSERT INTO decisions_fts(rowid, decision, reasoning, project) VALUES (new.id, new.decision, new.reasoning, new.project);
END;
`,
  },
  learnings: {
    ftsTable: 'learnings_fts',
    createTable: `
-- FTS5 virtual table for learnings
CREATE VIRTUAL TABLE IF NOT EXISTS learnings_fts USING fts5(
  problem,
  solution,
  tags,
  project,
  content='learnings',
  content_rowid='id'
);
`,
    createTriggers: `
-- Learnings FTS triggers
CREATE TRIGGER IF NOT EXISTS learnings_ai AFTER INSERT ON learnings BEGIN
  INSERT INTO learnings_fts(rowid, problem, solution, tags, project) VALUES (new.id, new.problem, new.solution, new.tags, new.project);
END;
CREATE TRIGGER IF NOT EXISTS learnings_ad AFTER DELETE ON learnings BEGIN
  INSERT INTO learnings_fts(learnings_fts, rowid, problem, solution, tags, project) VALUES('delete', old.id, old.problem, old.solution, old.tags, old.project);
END;
CREATE TRIGGER IF NOT EXISTS learnings_au AFTER UPDATE OF problem, solution, tags, project ON learnings BEGIN
  INSERT INTO learnings_fts(learnings_fts, rowid, problem, solution, tags, project) VALUES('delete', old.id, old.problem, old.solution, old.tags, old.project);
  INSERT INTO learnings_fts(rowid, problem, solution, tags, project) VALUES (new.id, new.problem, new.solution, new.tags, new.project);
END;
`,
  },
  breadcrumbs: {
    ftsTable: 'breadcrumbs_fts',
    createTable: `
-- FTS5 virtual table for breadcrumbs
CREATE VIRTUAL TABLE IF NOT EXISTS breadcrumbs_fts USING fts5(
  content,
  category,
  project,
  content='breadcrumbs',
  content_rowid='id'
);
`,
    createTriggers: `
-- Breadcrumbs FTS triggers
CREATE TRIGGER IF NOT EXISTS breadcrumbs_ai AFTER INSERT ON breadcrumbs BEGIN
  INSERT INTO breadcrumbs_fts(rowid, content, category, project) VALUES (new.id, new.content, new.category, new.project);
END;
CREATE TRIGGER IF NOT EXISTS breadcrumbs_ad AFTER DELETE ON breadcrumbs BEGIN
  INSERT INTO breadcrumbs_fts(breadcrumbs_fts, rowid, content, category, project) VALUES('delete', old.id, old.content, old.category, old.project);
END;
CREATE TRIGGER IF NOT EXISTS breadcrumbs_au AFTER UPDATE OF content, category, project ON breadcrumbs BEGIN
  INSERT INTO breadcrumbs_fts(breadcrumbs_fts, rowid, content, category, project) VALUES('delete', old.id, old.content, old.category, old.project);
  INSERT INTO breadcrumbs_fts(rowid, content, category, project) VALUES (new.id, new.content, new.category, new.project);
END;
`,
  },
  loa_entries: {
    ftsTable: 'loa_fts',
    createTable: `
-- FTS5 virtual table for LoA entries
CREATE VIRTUAL TABLE IF NOT EXISTS loa_fts USING fts5(
  title,
  description,
  fabric_extract,
  tags,
  project,
  content='loa_entries',
  content_rowid='id'
);
`,
    createTriggers: `
-- LoA FTS triggers
CREATE TRIGGER IF NOT EXISTS loa_ai AFTER INSERT ON loa_entries BEGIN
  INSERT INTO loa_fts(rowid, title, description, fabric_extract, tags, project) VALUES (new.id, new.title, new.description, new.fabric_extract, new.tags, new.project);
END;
CREATE TRIGGER IF NOT EXISTS loa_ad AFTER DELETE ON loa_entries BEGIN
  INSERT INTO loa_fts(loa_fts, rowid, title, description, fabric_extract, tags, project) VALUES('delete', old.id, old.title, old.description, old.fabric_extract, old.tags, old.project);
END;
CREATE TRIGGER IF NOT EXISTS loa_au AFTER UPDATE OF title, description, fabric_extract, tags, project ON loa_entries BEGIN
  INSERT INTO loa_fts(loa_fts, rowid, title, description, fabric_extract, tags, project) VALUES('delete', old.id, old.title, old.description, old.fabric_extract, old.tags, old.project);
  INSERT INTO loa_fts(rowid, title, description, fabric_extract, tags, project) VALUES (new.id, new.title, new.description, new.fabric_extract, new.tags, new.project);
END;
`,
  },
  telos: {
    ftsTable: 'telos_fts',
    createTable: `
-- FTS5 virtual table for TELOS
CREATE VIRTUAL TABLE IF NOT EXISTS telos_fts USING fts5(
  code,
  type,
  title,
  content,
  category,
  content='telos',
  content_rowid='id'
);
`,
    createTriggers: `
-- TELOS FTS triggers
CREATE TRIGGER IF NOT EXISTS telos_ai AFTER INSERT ON telos BEGIN
  INSERT INTO telos_fts(rowid, code, type, title, content, category) VALUES (new.id, new.code, new.type, new.title, new.content, new.category);
END;
CREATE TRIGGER IF NOT EXISTS telos_ad AFTER DELETE ON telos BEGIN
  INSERT INTO telos_fts(telos_fts, rowid, code, type, title, content, category) VALUES('delete', old.id, old.code, old.type, old.title, old.content, old.category);
END;
CREATE TRIGGER IF NOT EXISTS telos_au AFTER UPDATE ON telos BEGIN
  INSERT INTO telos_fts(telos_fts, rowid, code, type, title, content, category) VALUES('delete', old.id, old.code, old.type, old.title, old.content, old.category);
  INSERT INTO telos_fts(rowid, code, type, title, content, category) VALUES (new.id, new.code, new.type, new.title, new.content, new.category);
END;
`,
  },
  documents: {
    ftsTable: 'documents_fts',
    createTable: `
-- FTS5 virtual table for documents
CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  title,
  type,
  content,
  summary,
  path,
  content='documents',
  content_rowid='id'
);
`,
    createTriggers: `
-- Documents FTS triggers
CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts(rowid, title, type, content, summary, path) VALUES (new.id, new.title, new.type, new.content, new.summary, new.path);
END;
CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, title, type, content, summary, path) VALUES('delete', old.id, old.title, old.type, old.content, old.summary, old.path);
END;
CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, title, type, content, summary, path) VALUES('delete', old.id, old.title, old.type, old.content, old.summary, old.path);
  INSERT INTO documents_fts(rowid, title, type, content, summary, path) VALUES (new.id, new.title, new.type, new.content, new.summary, new.path);
END;
`,
  },
};

export const CREATE_FTS = Object.values(FTS_SCHEMA).map(s => s.createTable).join('');

export const CREATE_FTS_TRIGGERS = Object.values(FTS_SCHEMA).map(s => s.createTriggers).join('');

// Vector embeddings tables (requires sqlite-vec extension)
export const EMBEDDING_CLEANUP_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS embeddings_ad
AFTER DELETE ON embeddings BEGIN
  INSERT INTO schema_meta (key, value) VALUES ('vec_index_generation', '1')
  ON CONFLICT(key) DO UPDATE SET value = CAST(schema_meta.value AS INTEGER) + 1;
  INSERT INTO schema_meta (key, value) VALUES ('vec_index_dirty', '1')
  ON CONFLICT(key) DO UPDATE SET value = '1';
END;

CREATE TRIGGER IF NOT EXISTS messages_embedding_ad
AFTER DELETE ON messages BEGIN
  DELETE FROM embeddings WHERE source_table = 'messages' AND source_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS decisions_embedding_ad
AFTER DELETE ON decisions BEGIN
  DELETE FROM embeddings WHERE source_table = 'decisions' AND source_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS learnings_embedding_ad
AFTER DELETE ON learnings BEGIN
  DELETE FROM embeddings WHERE source_table = 'learnings' AND source_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS breadcrumbs_embedding_ad
AFTER DELETE ON breadcrumbs BEGIN
  DELETE FROM embeddings WHERE source_table = 'breadcrumbs' AND source_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS loa_entries_embedding_ad
AFTER DELETE ON loa_entries BEGIN
  DELETE FROM embeddings WHERE source_table = 'loa_entries' AND source_id = old.id;
END;
`;

export const CREATE_VECTOR_TABLES = `
-- Embedding metadata: tracks what's embedded and with which model
CREATE TABLE IF NOT EXISTS embeddings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_table TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  model TEXT NOT NULL DEFAULT 'qwen3-embedding:0.6b',
  dimensions INTEGER NOT NULL DEFAULT 1024,
  embedding BLOB NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(source_table, source_id)
);

-- Index for efficient lookups
CREATE INDEX IF NOT EXISTS idx_embeddings_source ON embeddings(source_table, source_id);
CREATE INDEX IF NOT EXISTS idx_embeddings_model ON embeddings(model);

${EMBEDDING_CLEANUP_TRIGGERS}
`;

// Note: sqlite-vec virtual tables are created dynamically after loading the extension
// They use: CREATE VIRTUAL TABLE vec_xxx USING vec0(embedding float[1024]);

// Migration SQL lives in src/db/migrations.ts (ordered migration array)
