// recall repair — issue #46 acceptance criteria.
//
// Behavior under test:
// - dry-run by default: reports the plan, writes nothing
// - --execute rebuilds FTS5 indexes from source tables (drift + missing
//   index recreated from canonical DDL) and re-embeds missing embeddings
// - planned/applied actions reported with counts by table and repair type
// - embedding service unavailable: missing embeddings reported, command
//   still exits successfully (diagnostic path)
// - partial embedding repair reports skipped rows and failures
// - orphan embeddings are repaired only under --execute; other invariants stay report-only
// - repair never hard-deletes source rows or changes Record Provenance
// - --table scopes the run; invalid --table is rejected
// - doctor recommends repair but doctor --fix never runs data repair

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { statSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { closeDb, getDb } from '../../src/db/connection';
import {
  CREATE_TABLES,
  CREATE_INDEXES,
  CREATE_FTS,
  CREATE_FTS_TRIGGERS,
  CREATE_VECTOR_TABLES,
} from '../../src/db/schema';
import { runRepair, type RepairDeps } from '../../src/commands/repair';
import { checkEmbeddingModel, checkFtsIndexes, checkVectorIndex } from '../../src/commands/doctor';
import { loadVecExtension, reindexVec, vecIndexHealth } from '../../src/db/vec';
import { embedLoaEntry } from '../../src/lib/embedding-store';
import { embeddingMarkerStatus } from '../../src/lib/embedding-marker';
import { checkFts } from '../../src/lib/repair';
import {
  embeddingToBlob,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  type EmbeddingResult,
} from '../../src/lib/embeddings';
import { ingestHostTranscript } from '../../src/lib/host-ingest';
import {
  addBreadcrumb,
  addDecision,
  addLearning,
  addMessage,
  createLoaEntry,
  createSession,
  search,
} from '../../src/lib/memory';

const originalLog = console.log;
const originalError = console.error;
const originalExitCode = process.exitCode;
let logged: string[] = [];
let errored: string[] = [];

beforeEach(() => {
  setupTestDb();
  logged = [];
  errored = [];
  console.log = (...args: unknown[]) => { logged.push(args.join(' ')); };
  console.error = (...args: unknown[]) => { errored.push(args.join(' ')); };
});

afterEach(() => {
  console.log = originalLog;
  console.error = originalError;
  // Bun silently ignores assigning undefined to process.exitCode, so a bare
  // restore would leave a poisoned exit code behind (CI-red with 0 failures).
  process.exitCode = originalExitCode ?? 0;
  teardownTestDb();
});

const CRUMB = 'Always use bun for every script in this repository, never npm.';

const okEmbed = async (): Promise<EmbeddingResult> =>
  ({ embedding: [1, 0, 0], model: 'test', dimensions: 3 });

const upDeps: RepairDeps = {
  checkService: async () => ({ available: true, model: 'test', url: 'http://test' }),
  embedFn: okEmbed,
};

const downDeps: RepairDeps = {
  checkService: async () => ({ available: false, model: 'test', url: 'http://test' }),
  embedFn: async () => { throw new Error('service is down — embedFn must never be called'); },
};

function wipeIndex(ftsTable: string): void {
  getDb().prepare(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES('delete-all')`).run();
}

function dropTriggers(prefix: string): void {
  const db = getDb();
  for (const suffix of ['ai', 'ad', 'au']) {
    db.exec(`DROP TRIGGER IF EXISTS ${prefix}_${suffix}`);
  }
}

function embeddingsCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS c FROM embeddings').get() as { c: number }).c;
}

describe('dry-run vs execute', () => {
  test('repairable orphan check failures remain retryable and incomplete', async () => {
    const db = getDb();
    db.exec(`
      DROP VIEW IF EXISTS temp.published_messages;
      DROP VIEW IF EXISTS main.published_messages;
    `);

    const dryRun = (await runRepair({ table: 'messages', embed: false }))!;
    expect(dryRun.orphanEmbeddingErrors.map(error => error.check))
      .toEqual(['orphaned-embeddings:messages']);
    expect(logged).not.toContain('Nothing to repair.');
    expect(errored.some(line => line.includes('RETRYABLE:'))).toBe(true);
    expect(process.exitCode).toBe(1);

    process.exitCode = 0;
    logged = [];
    errored = [];
    const executed = (await runRepair({ execute: true, table: 'messages', embed: false }))!;
    expect(executed.orphanEmbeddingErrors.map(error => error.check))
      .toEqual(['orphaned-embeddings:messages']);
    expect(executed.orphanEmbeddingsRemoved).toBeNull();
    expect(process.exitCode).toBe(1);
  });

  test('keeps incomplete lifecycle repair in the plan, result, and exit status', async () => {
    ingestHostTranscript({
      source: 'codex',
      sessionId: 'repair-lifecycle-readiness',
      messages: [{ role: 'assistant', content: 'lifecycle readiness repair row' }],
    });
    getDb().exec(`
      DROP TRIGGER host_ingest_generation_messages_fts_ad;
      DROP TRIGGER host_ingest_generation_messages_fts_au;
      DROP TABLE host_ingest_generation_messages_fts;
    `);

    const dryRun = (await runRepair({ embed: false }))!;
    expect(dryRun.plan.lifecycle?.status).toBe('retryable');
    expect(dryRun.lifecycle?.status).toBe('retryable');
    expect(process.exitCode).not.toBe(1);

    const executed = (await runRepair({ execute: true, embed: false }))!;
    expect(executed.lifecycle?.status).toBe('retryable');
    expect(process.exitCode).toBe(1);
  });

  test('dry-run reports the plan and writes nothing', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });
    wipeIndex('breadcrumbs_fts');

    const result = (await runRepair({}, upDeps))!;

    // The plan reports the drift and the embedding gap...
    const crumbs = result.plan.fts.find(f => f.source === 'breadcrumbs')!;
    expect(crumbs.status).toBe('drift');
    expect(crumbs.action).toBe('rebuild');
    const decisionGap = result.plan.embedGaps.find(g => g.table === 'decisions')!;
    expect(decisionGap.missing).toBe(1);

    // ...but nothing was repaired.
    expect(result.fts).toBeNull();
    expect(result.embeddings).toBeNull();
    expect(checkFts(getDb(), 'breadcrumbs').status).toBe('drift');
    expect(embeddingsCount()).toBe(0);
    expect(search('bun').length).toBe(0); // index still broken
  });

  test('--execute rebuilds a drifted index and search works again', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    wipeIndex('breadcrumbs_fts');
    expect(search('bun').length).toBe(0);

    const result = (await runRepair({ execute: true, embed: false }))!;
    expect(result.fts?.rebuilt).toContain('breadcrumbs_fts');
    expect(result.fts?.failed.length).toBe(0);
    expect(search('bun').length).toBe(1);
    expect(process.exitCode).not.toBe(1);
  });

  test('--execute recreates a missing index (un-migrated DB gap) and restores sync triggers', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    dropTriggers('breadcrumbs');
    getDb().exec('DROP TABLE breadcrumbs_fts');

    const result = (await runRepair({ execute: true, embed: false }))!;
    expect(result.fts?.created).toContain('breadcrumbs_fts');
    expect(result.fts?.rebuilt).toContain('breadcrumbs_fts');

    // Old rows searchable again, and new writes are indexed via the
    // recreated triggers.
    expect(search('bun').length).toBe(1);
    addBreadcrumb({ content: 'Another breadcrumb about bun written after repair.', importance: 5 });
    expect(search('bun').length).toBe(2);
  });

  test('reports planned and applied actions with counts by table and repair type', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    wipeIndex('breadcrumbs_fts');
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });

    const result = (await runRepair({ execute: true }, upDeps))!;

    // Per-table FTS reports carry status, action, and row counts.
    for (const report of result.plan.fts) {
      expect(typeof report.status).toBe('string');
      expect(typeof report.action).toBe('string');
      expect(report.sourceRows).not.toBeNull();
    }
    // Per-table embedding gaps + applied counts by repair type.
    expect(result.plan.embedGaps.find(g => g.table === 'decisions')?.missing).toBe(1);
    expect(result.fts?.rebuilt).toEqual(['breadcrumbs_fts']);
    expect(result.embeddings?.embedded).toBe(1);
  });
});

describe('embedding repair', () => {
  test('embedding service unavailable: reports missing embeddings, exits successfully', async () => {
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });

    const result = (await runRepair({ execute: true }, downDeps))!;
    expect(result.embedSkipped).toContain('unavailable');
    expect(result.embeddings).toBeNull();
    expect(embeddingsCount()).toBe(0);
    // Diagnostic path: not a failure.
    expect(process.exitCode).not.toBe(1);
  });

  test('embedding service unavailable does not mask an FTS repair that succeeded', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });
    wipeIndex('breadcrumbs_fts');

    const result = (await runRepair({ execute: true }, downDeps))!;
    expect(result.fts?.rebuilt).toContain('breadcrumbs_fts');
    expect(search('bun').length).toBe(1);
    expect(process.exitCode).not.toBe(1);
  });

  test('partial success: failures and skipped rows are reported, successes persist', async () => {
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });
    addDecision({ decision: 'POISON row that the embedding service rejects every time.', status: 'active' });
    addDecision({ decision: 'no', status: 'active' }); // too short to embed

    const flakyDeps: RepairDeps = {
      ...upDeps,
      embedFn: async (text) => {
        if (text.includes('POISON')) throw new Error('boom');
        return okEmbed();
      },
    };

    const result = (await runRepair({ execute: true }, flakyDeps))!;
    expect(result.embeddings?.embedded).toBe(1);
    expect(result.embeddings?.skippedTooShort).toBe(1);
    expect(result.embeddings?.failed.length).toBe(1);
    expect(result.embeddings?.failed[0].error).toContain('boom');
    expect(embeddingsCount()).toBe(1);
  });

  test('per-row embed failures with the service up set a non-zero exit code (#71)', async () => {
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });

    // Service reachable, but every row fails to embed — a requested repair
    // that did not succeed must not exit 0.
    const failingDeps: RepairDeps = {
      checkService: async () => ({ available: true, model: 'test', url: 'http://test' }),
      embedFn: async () => { throw new Error('boom'); },
    };

    const result = (await runRepair({ execute: true }, failingDeps))!;
    expect(result.embeddings?.embedded).toBe(0);
    expect(result.embeddings?.failed.length).toBe(1);
    expect(process.exitCode).toBe(1);
  });

  test('a fully successful embed pass leaves the exit code clean (#71)', async () => {
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });

    const result = (await runRepair({ execute: true }, upDeps))!;
    expect(result.embeddings?.embedded).toBe(1);
    expect(result.embeddings?.failed.length).toBe(0);
    expect(process.exitCode).not.toBe(1);
  });

  test('--no-embed skips the embedding pass entirely', async () => {
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });

    const result = (await runRepair({ execute: true, embed: false }))!;
    expect(result.embedSkipped).toContain('--no-embed');
    expect(result.plan.embedGaps.length).toBe(0);
    expect(embeddingsCount()).toBe(0);
  });

  test('covers loa_entries, learnings, and assistant messages', async () => {
    createSession({ session_id: 's1', started_at: '2026-01-01T00:00:00Z' });
    addMessage({ session_id: 's1', timestamp: '2026-01-01T00:00:01Z', role: 'assistant', content: CRUMB });
    addMessage({ session_id: 's1', timestamp: '2026-01-01T00:00:02Z', role: 'user', content: CRUMB });
    addLearning({ problem: 'FTS index drifted after manual surgery on the database.', solution: 'Run recall repair.' });
    createLoaEntry({ title: 'Entry', fabric_extract: 'A fabric extract long enough to embed.' });

    const result = (await runRepair({ execute: true }, upDeps))!;
    expect(result.embeddings?.embedded).toBe(3); // assistant message + learning + loa
    const tables = getDb().prepare('SELECT DISTINCT source_table FROM embeddings ORDER BY source_table').all() as Array<{ source_table: string }>;
    expect(tables.map(t => t.source_table)).toEqual(['learnings', 'loa_entries', 'messages']);
  });
});

describe('safety invariants', () => {
  test('repair never hard-deletes source records', async () => {
    createSession({ session_id: 's1', started_at: '2026-01-01T00:00:00Z' });
    addMessage({ session_id: 's1', timestamp: '2026-01-01T00:00:01Z', role: 'assistant', content: CRUMB });
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active' });
    addLearning({ problem: 'A problem statement long enough to be embedded.', solution: 'A fix.' });
    addBreadcrumb({ content: CRUMB, importance: 5 });
    createLoaEntry({ title: 'Entry', fabric_extract: 'A fabric extract long enough to embed.' });
    const db = getDb();
    db.prepare(`INSERT INTO telos (code, type, title, content) VALUES ('G0', 'goal', 'Goal', 'Telos content')`).run();
    db.prepare(`INSERT INTO documents (path, title, type, content) VALUES ('/tmp/d.md', 'Doc', 'reference', 'Document body')`).run();
    // Orphaned embeddings are derived state and may be removed.
    db.prepare(
      `INSERT INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', 9999, 'test', 3, ?)`
    ).run(embeddingToBlob([1, 0, 0]));
    wipeIndex('messages_fts');

    const tables = ['sessions', 'messages', 'decisions', 'learnings', 'breadcrumbs', 'loa_entries', 'telos', 'documents', 'dedup_lineage'];
    const before = tables.map(t => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c);
    await runRepair({ execute: true }, upDeps);

    const after = tables.map(t => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c);
    expect(after).toEqual(before);
  });

  test('repair never changes Record Provenance', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5, provenance: 'user_authored' });
    addBreadcrumb({ content: `${CRUMB} (second)`, importance: 5, provenance: 'extracted' });
    addDecision({ decision: 'Adopt SQLite WAL mode for every database connection.', status: 'active', provenance: 'verbatim' });
    addLearning({ problem: 'A problem statement long enough to be embedded.', solution: 'A fix.' }); // NULL provenance
    wipeIndex('breadcrumbs_fts');
    wipeIndex('decisions_fts');

    const db = getDb();
    const snapshot = () => ({
      breadcrumbs: db.prepare('SELECT id, provenance FROM breadcrumbs ORDER BY id').all(),
      decisions: db.prepare('SELECT id, provenance FROM decisions ORDER BY id').all(),
      learnings: db.prepare('SELECT id, provenance FROM learnings ORDER BY id').all(),
    });
    const before = snapshot();

    await runRepair({ execute: true }, upDeps);

    expect(snapshot()).toEqual(before);
  });

  test('execute removes orphan embeddings and schedules vector synchronization', async () => {
    getDb().prepare(
      `INSERT INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', 9999, 'test', 3, ?)`
    ).run(embeddingToBlob([1, 0, 0]));

    const result = (await runRepair({
      execute: true,
      embed: false,
      table: 'decisions',
    }, upDeps))!;
    const orphan = result.plan.orphans.find(r => r.check === 'orphaned-embeddings:decisions');
    expect(orphan?.count).toBe(1);
    expect(result.orphanEmbeddingsRemoved).toBe(1);

    const remaining = getDb().prepare(
      `SELECT COUNT(*) AS c FROM embeddings WHERE source_table = 'decisions' AND source_id = 9999`
    ).get() as { c: number };
    expect(remaining.c).toBe(0);
  });

  test('a genuine pre-dedup legacy database is self-healed on open and does not crash (#202)', async () => {
    // Build the schema an install older than the dedup migration actually has:
    // full DDL of its era but no dedup_lineage table, pinned at user_version 9.
    // Before #202, getDb() ran no DDL, so repair inspected this drifted schema
    // directly and the embed gap query crashed with a raw SQLiteError on the
    // missing dedup_lineage table. getDb() now applies pending migrations on
    // open, so it recreates dedup_lineage (via CREATE_TABLES) and advances to
    // current before repair ever inspects — the crash can no longer occur.
    const legacyPath = join(dirname(process.env.RECALL_DB_PATH!), 'legacy.db');
    closeDb();
    const legacy = new Database(legacyPath);
    legacy.exec(CREATE_TABLES);
    legacy.exec(CREATE_INDEXES);
    legacy.exec(CREATE_FTS);
    legacy.exec(CREATE_FTS_TRIGGERS);
    legacy.exec(CREATE_VECTOR_TABLES);
    legacy.exec('DROP TABLE dedup_lineage');
    legacy.exec('PRAGMA user_version = 9');
    legacy.prepare(
      `INSERT INTO decisions (decision, status) VALUES ('Adopt SQLite WAL mode for every database connection.', 'active')`
    ).run();
    legacy.close();
    process.env.RECALL_DB_PATH = legacyPath;

    const result = (await runRepair({}, upDeps))!;

    // getDb() self-healed the schema on open (#202): migrations are now current
    // and dedup_lineage is back, so nothing is left pending.
    expect(result.plan.migrations.pending).toBe(0);
    expect(result.plan.migrations.current).toBe(result.plan.migrations.target);
    const dedup = getDb()
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name = 'dedup_lineage'")
      .get() as { name: string } | null;
    expect(dedup?.name).toBe('dedup_lineage');
    // The embed pass still reports the un-embedded decision row as a gap.
    expect(result.plan.embedGaps.find(g => g.table === 'decisions')?.missing).toBe(1);
    expect(process.exitCode).not.toBe(1);
  });
});

describe('scoping and validation', () => {
  test('--table scopes the FTS and embedding passes', async () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    createSession({ session_id: 's1', started_at: '2026-01-01T00:00:00Z' });
    addMessage({ session_id: 's1', timestamp: '2026-01-01T00:00:01Z', role: 'assistant', content: CRUMB });
    wipeIndex('breadcrumbs_fts');
    wipeIndex('messages_fts');

    const result = (await runRepair({ execute: true, table: 'breadcrumbs' }, upDeps))!;
    expect(result.plan.fts.length).toBe(1);
    expect(result.plan.fts[0].source).toBe('breadcrumbs');
    expect(result.plan.embedGaps.length).toBe(0); // breadcrumbs carry no embeddings

    // The scoped table is repaired; the out-of-scope one is untouched.
    expect(checkFts(getDb(), 'breadcrumbs').status).toBe('ok');
    expect(checkFts(getDb(), 'messages').status).toBe('drift');
  });

  test('invalid --table is rejected', async () => {
    expect(await runRepair({ table: 'sessions' })).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });
});

describe('doctor separation (issue #46)', () => {
  test('doctor detects drift and recommends recall repair without touching data', () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    wipeIndex('breadcrumbs_fts');

    const check = checkFtsIndexes();
    expect(check.status).toBe('WARN');
    expect(check.message).toContain('recall repair');

    // The check is read-only: the drift is still there afterwards. Doctor's
    // --fix loop only iterates symlink probes, so data repair can never run
    // implicitly — repairing requires an explicit `recall repair --execute`.
    expect(checkFts(getDb(), 'breadcrumbs').status).toBe('drift');
  });

  test('doctor reports PASS when indexes are in sync', () => {
    addBreadcrumb({ content: CRUMB, importance: 5 });
    const check = checkFtsIndexes();
    expect(check.status).toBe('PASS');
  });
});

// sqlite-vec is optional, so index assertions need a host that can load it.
const vecTest = test.skipIf(!loadVecExtension(new Database(':memory:')));

describe('vector index and marker (issue #241)', () => {
  const currentDeps: RepairDeps = {
    checkService: upDeps.checkService,
    embedFn: async () => ({
      embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1),
      model: EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
    }),
  };

  /** Embedded rows with no vec index and no marker: the state repair used to leave. */
  function seedEmbeddedWithoutIndex(): void {
    const id = addDecision({ decision: 'Use bun for every script in this repository', status: 'active' });
    getDb().prepare(
      `INSERT INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', ?, ?, ?, ?)`
    ).run(id, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, embeddingToBlob(new Array(EMBEDDING_DIMENSIONS).fill(0.1)));
  }

  vecTest('embedding missing rows leaves the index full and doctor healthy', async () => {
    addDecision({ decision: 'Use bun for every script in this repository', status: 'active' });
    const result = (await runRepair({ execute: true }, currentDeps))!;

    expect(result.vectorIndex).toEqual({ status: 'rebuilt', rows: 1 });
    expect(vecIndexHealth(getDb())).toEqual({ indexed: 1, expected: 1, unindexable: 0, dirty: false, inSync: true });
    expect(checkVectorIndex().status).toBe('PASS');
    expect(checkEmbeddingModel().status).toBe('PASS');
  });

  vecTest('an empty index is rebuilt even when no row needs embedding', async () => {
    seedEmbeddedWithoutIndex();
    expect(checkVectorIndex().status).toBe('FAIL');

    await runRepair({}, downDeps);
    expect(logged.join('\n')).toContain('0 of 1 embedding(s) indexed');
    expect(logged).not.toContain('Nothing to repair.');
    expect(vecIndexHealth(getDb()).indexed).toBe(0);

    await runRepair({ execute: true }, downDeps);
    expect(vecIndexHealth(getDb()).inSync).toBe(true);
  });

  vecTest('--no-reindex leaves the index alone', async () => {
    seedEmbeddedWithoutIndex();
    const result = (await runRepair({ execute: true, reindex: false }, downDeps))!;
    expect(result.vectorIndex).toEqual({ status: 'skipped' });
    expect(vecIndexHealth(getDb()).indexed).toBe(0);
  });

  vecTest('a missing marker alone is planned, announced and written, without re-embedding advice', async () => {
    seedEmbeddedWithoutIndex();
    reindexVec(getDb());
    const before = checkEmbeddingModel();
    expect(before.status).toBe('WARN');
    expect(before.message).not.toContain('rebackfill');

    await runRepair({}, downDeps);
    expect(logged.join('\n')).toContain('would write it');
    expect(logged).not.toContain('Nothing to repair.');
    expect(embeddingMarkerStatus(getDb())).toBe('unmarked');

    await runRepair({ execute: true }, downDeps);
    expect(embeddingMarkerStatus(getDb())).toBe('match');
  });

  test('a row from another model still advises re-embedding after repair', async () => {
    seedEmbeddedWithoutIndex();
    getDb().prepare(`UPDATE embeddings SET model = 'nomic-embed-text'`).run();
    await runRepair({ execute: true }, downDeps);
    expect(checkEmbeddingModel().message).toContain('rebackfill');
  });

  vecTest('embeddings the index cannot hold are not reported as healthy', () => {
    seedEmbeddedWithoutIndex();
    getDb().prepare(`UPDATE embeddings SET model = 'nomic-embed-text', dimensions = 768`).run();
    const check = checkVectorIndex();
    expect(check.status).toBe('WARN');
    expect(check.message).toContain('0 of 1 embeddings indexed');
  });

  vecTest('replacing an LoA embedding marks the index stale even though the row count is unchanged', async () => {
    const id = createLoaEntry({ title: 'Redump', fabric_extract: 'Rebuild the index after a replacement.' });
    const embedAs = (fill: number) => embedLoaEntry(getDb(), id, 'Redump', 'Same text', async () => ({
      embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(fill),
      model: EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
    }));

    await embedAs(0.1);
    await runRepair({ execute: true }, downDeps);
    expect(vecIndexHealth(getDb()).inSync).toBe(true);

    await embedAs(0.2);
    expect(vecIndexHealth(getDb())).toMatchObject({ indexed: 1, expected: 1, inSync: false });
    expect(checkVectorIndex().status).toBe('WARN');

    await runRepair({ execute: true }, downDeps);
    expect(vecIndexHealth(getDb()).inSync).toBe(true);
  });

  vecTest('an old-format index survives opening, a dry run and --no-reindex, and --execute replaces it', async () => {
    seedEmbeddedWithoutIndex();
    getDb().exec(`DROP TABLE vec_embeddings;
      CREATE VIRTUAL TABLE vec_embeddings USING vec0(
        source_table TEXT, source_id INTEGER, embedding float[${EMBEDDING_DIMENSIONS}] distance_metric=cosine
      );
      INSERT INTO vec_embeddings (source_table, source_id, embedding)
        SELECT source_table, source_id, embedding FROM embeddings;`);
    closeDb();
    const index = () => ({
      rows: (getDb().prepare('SELECT COUNT(*) AS c FROM vec_embeddings').get() as { c: number }).c,
      legacy: (getDb().prepare(`SELECT sql FROM sqlite_master WHERE name = 'vec_embeddings'`).get() as { sql: string })
        .sql.includes('distance_metric=cosine'),
    });

    await runRepair({}, downDeps);
    expect(logged.join('\n')).toContain('Would rebuild.');
    await runRepair({ execute: true, reindex: false }, downDeps);
    expect(index()).toEqual({ rows: 1, legacy: true });

    // A vector the new index rejects: the rebuild fails and must leave the old index whole.
    const bad = addDecision({ decision: 'This row holds a truncated vector', status: 'active' });
    getDb().prepare(
      `INSERT INTO embeddings (source_table, source_id, model, dimensions, embedding) VALUES ('decisions', ?, ?, ?, ?)`
    ).run(bad, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, Buffer.alloc(4));
    expect((await runRepair({ execute: true }, downDeps))!.vectorIndex?.status).toBe('failed');
    expect(index()).toEqual({ rows: 1, legacy: true });
    getDb().prepare('DELETE FROM decisions WHERE id = ?').run(bad);

    await runRepair({ execute: true }, downDeps);
    expect(index()).toEqual({ rows: 1, legacy: false });
    expect(vecIndexHealth(getDb()).inSync).toBe(true);
  });

  // A real process: other test files replace the embeddings module for this one.
  vecTest('re-running recall dump with a different vector marks the index stale', async () => {
    const sessionId = 'codex-redump';
    const content = 'Always rebuild the vector index after an embedding is replaced.';
    ingestHostTranscript({
      source: 'codex', sessionId, project: 'recall-test', watermark: 'bytes:42', finalize: true,
      messages: [{ role: 'user', content, timestamp: '2026-08-12T12:00:00.000Z' }],
    });
    let fill = 0.1;
    const ollama = Bun.serve({
      port: 0,
      fetch: (request) => Response.json(new URL(request.url).pathname === '/api/tags'
        ? { models: [{ name: EMBEDDING_MODEL }] }
        : { embedding: new Array<number>(EMBEDDING_DIMENSIONS).fill(fill) }),
    });
    const productionStamp = () =>
      statSync(join(homedir(), '.agents', 'Recall', 'recall.db'), { throwIfNoEntry: false })?.mtimeMs;
    const productionBefore = productionStamp();
    const home = dirname(process.env.RECALL_DB_PATH!);
    const dump = async () => {
      const child = Bun.spawn(
        ['bun', join(import.meta.dir, '../../src/index.ts'), 'dump', 'Redump', '--skip-fabric', '--stdin'],
        {
          env: {
            ...process.env, HOME: home, RECALL_HOME: join(home, 'recall'),
            OLLAMA_URL: `http://localhost:${ollama.port}`, EMBEDDING_MODEL,
          },
          stdin: 'pipe',
          stdout: 'ignore',
          stderr: 'pipe',
        },
      );
      child.stdin.write(JSON.stringify({
        contract: 1, harness: 'codex', session_id: sessionId, project: 'recall-test',
        messages: [{ role: 'assistant', content, timestamp: '2026-08-12T12:00:01.000Z' }],
      }));
      await child.stdin.end();
      const stderr = await new Response(child.stderr).text();
      expect({ code: await child.exited, stderr }).toMatchObject({ code: 0 });
    };
    try {
      await dump();
      await runRepair({ execute: true }, downDeps);
      expect(vecIndexHealth(getDb())).toMatchObject({ indexed: 1, expected: 1, inSync: true });

      fill = 0.2;
      await dump();
      expect(vecIndexHealth(getDb())).toMatchObject({ indexed: 1, expected: 1, inSync: false });
      expect(productionStamp()).toBe(productionBefore);
    } finally {
      ollama.stop(true);
    }
  });
});
