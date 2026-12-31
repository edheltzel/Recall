import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensurePublishedMessageViews, getDb } from '../../src/db/connection';
import { notMarkedDuplicateSql } from '../../src/lib/dedup';
import { getLifecycleSearchCapabilities } from '../../src/lib/lifecycle-search';
import {
  addMessage,
  createSession,
  getLastSearchErrors,
  search,
  type MemorySearchOptions,
} from '../../src/lib/memory';
import type { SearchResult } from '../../src/types';
import { setupTestDb, teardownTestDb } from '../helpers/setup';

beforeEach(() => {
  setupTestDb();
});

afterEach(() => {
  teardownTestDb();
});

type RankedSearchRow = {
  id: number;
  content: string;
  project: string | null;
  created_at: string;
  provenance: SearchResult['provenance'];
  rank: number;
};

function duplicateFilter(options: MemorySearchOptions | undefined, idExpr: string): string {
  if (options?.includeDuplicates) return '';
  return `AND ${notMarkedDuplicateSql(`'messages'`, idExpr)}`;
}

function asSearchResult(row: RankedSearchRow): SearchResult {
  return {
    table: 'messages',
    id: row.id,
    content: row.content,
    project: row.project || undefined,
    created_at: row.created_at,
    provenance: row.provenance ?? null,
    rank: row.rank,
  };
}

function snapshot(results: SearchResult[]) {
  return results.map(row => ({
    table: row.table,
    id: row.id,
    content: row.content,
    project: row.project ?? null,
    created_at: row.created_at,
    provenance: row.provenance ?? null,
    rank: row.rank,
  }));
}

/** Independent reference: FTS joined to the published_messages view, not a copy of search(). */
function searchPublishedMessagesView(query: string, options?: MemorySearchOptions): SearchResult[] {
  const params: Array<string | number> = [query];
  if (options?.project) params.push(options.project);
  params.push(options?.limit || 20);
  const rows = getDb().query(`
    SELECT m.id, m.content, m.project, m.timestamp as created_at, m.provenance, f.rank
    FROM messages_fts f
    JOIN published_messages m ON m.id = f.rowid
    WHERE messages_fts MATCH ?
    ${duplicateFilter(options, 'm.id')}
    ${options?.project ? 'AND m.project = ?' : ''}
    ORDER BY f.rank
    LIMIT ?
  `).all(...params) as RankedSearchRow[];
  return rows.map(asSearchResult);
}

function expectSearchMatchesView(query: string, options?: MemorySearchOptions): SearchResult[] {
  const viaSearch = search(query, { table: 'messages', ...options });
  expect(snapshot(viaSearch)).toEqual(snapshot(searchPublishedMessagesView(query, options)));
  return viaSearch;
}

type CapturedQuery = { sql: string; params: unknown[] };

function captureMessagesJoinSql(run: () => void): CapturedQuery {
  const db = getDb();
  const originalQuery = db.query.bind(db);
  let captured: CapturedQuery | undefined;
  db.query = ((sql: string) => {
    const stmt = originalQuery(sql);
    if (
      typeof sql === 'string'
      && sql.includes('messages_fts')
      && /JOIN\s+\S+\s+m ON m\.id = f\.rowid/i.test(sql)
    ) {
      const originalAll = stmt.all.bind(stmt);
      stmt.all = ((...args: unknown[]) => {
        captured = { sql, params: args };
        return originalAll(...args);
      }) as typeof stmt.all;
    }
    return stmt;
  }) as typeof db.query;
  try {
    run();
  } finally {
    db.query = originalQuery;
  }
  if (!captured) throw new Error('search() did not run a messages_fts JOIN query');
  return captured;
}

function explainQueryPlan(sql: string, params: unknown[]): string {
  const plan = getDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>;
  return plan.map(row => row.detail).join('\n');
}

function insertHostMessage(opts: {
  sessionId: string;
  content: string;
  project?: string;
  hostIngestToken?: string | null;
  timestamp?: string;
}): number {
  const db = getDb();
  return Number(db.prepare(`
    INSERT INTO messages (session_id, timestamp, role, content, project, importance, provenance, host_ingest_token)
    VALUES (?, ?, 'user', ?, ?, 5, 'verbatim', ?)
  `).run(
    opts.sessionId,
    opts.timestamp ?? '2026-06-01T00:00:00.000Z',
    opts.content,
    opts.project ?? null,
    opts.hostIngestToken ?? null,
  ).lastInsertRowid);
}

function markDuplicate(survivorId: number, duplicateId: number): void {
  getDb().prepare(`
    INSERT INTO dedup_lineage
      (survivor_table, survivor_id, duplicate_table, duplicate_id, reason, status)
    VALUES ('messages', ?, 'messages', ?, 'exact', 'marked')
  `).run(survivorId, duplicateId);
}

function seedActiveGeneration(opts: {
  sessionId: string;
  generationId: string;
  messageId: number;
  content: string;
  source?: string;
}): void {
  const db = getDb();
  const now = '2026-06-01T12:00:00.000Z';
  const source = opts.source ?? 'codex';
  db.prepare(`
    INSERT OR IGNORE INTO sessions (session_id, started_at, source)
    VALUES (?, ?, ?)
  `).run(opts.sessionId, now, source);
  db.prepare(`
    INSERT INTO host_ingest_generations
      (generation_id, source, session_id, created_at, status, ready, fts_ready, message_count)
    VALUES (?, ?, ?, ?, 'active', 1, 1, 1)
  `).run(opts.generationId, source, opts.sessionId, now);
  db.prepare(`
    INSERT INTO host_ingest_state (
      source, session_id, transcript_digest, active_generation, updated_at
    ) VALUES (?, ?, 'digest', ?, ?)
  `).run(source, opts.sessionId, opts.generationId, now);
  db.prepare(`
    INSERT INTO host_ingest_generation_messages (
      generation_id, ordinal, source, session_id, message_key, message_id,
      timestamp, role, content, provenance, source_position, fts_pending
    ) VALUES (?, 1, ?, ?, ?, ?, ?, 'user', ?, 'verbatim', 0, 0)
  `).run(
    opts.generationId, source, opts.sessionId, 'native:1', opts.messageId,
    now, opts.content,
  );
  db.prepare(`
    INSERT INTO host_ingest_generation_messages_fts(rowid, content, project, generation_id)
    VALUES (?, ?, NULL, ?)
  `).run(opts.messageId, opts.content, opts.generationId);
}

function stripHostIngestTokenColumn(): void {
  const db = getDb();
  db.exec(`
    DROP INDEX IF EXISTS idx_messages_host_ingest_token;
    DROP VIEW IF EXISTS temp.published_messages;
    DROP VIEW IF EXISTS temp.active_host_ingest_messages;
    DROP VIEW IF EXISTS main.published_messages;
    DROP VIEW IF EXISTS main.active_host_ingest_messages;
    ALTER TABLE messages DROP COLUMN host_ingest_token;
  `);
  ensurePublishedMessageViews(db);
}

function stripGenerationStorage(): void {
  const db = getDb();
  db.exec(`
    DROP TRIGGER IF EXISTS host_ingest_generation_messages_fts_ai;
    DROP TRIGGER IF EXISTS host_ingest_generation_messages_fts_ad;
    DROP TRIGGER IF EXISTS host_ingest_generation_messages_fts_au;
    DROP TABLE IF EXISTS host_ingest_generation_messages_fts;
    DROP TABLE IF EXISTS host_ingest_generation_messages;
    DROP TABLE IF EXISTS host_ingest_embedding_invalidations;
    DROP TABLE IF EXISTS host_ingest_generations;
    DROP TABLE IF EXISTS host_ingest_state;
    DROP VIEW IF EXISTS published_messages;
    DROP VIEW IF EXISTS active_host_ingest_messages;
  `);
  ensurePublishedMessageViews(db);
}

describe('messages search query plan', () => {
  test('search() seeks messages by primary key and never scans published_messages', () => {
    createSession({ session_id: 'plan-sess', started_at: '2026-06-01T00:00:00.000Z' });
    addMessage({
      session_id: 'plan-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'planwordxyz deploy the cluster',
    });

    const captured = captureMessagesJoinSql(() => {
      search('planwordxyz', { table: 'messages' });
    });
    expect(captured.sql).toMatch(/JOIN\s+messages\s+m ON m\.id = f\.rowid/);
    expect(captured.sql).not.toMatch(/published_messages/);

    const plan = explainQueryPlan(captured.sql, captured.params);
    expect(plan).toMatch(/SEARCH m USING INTEGER PRIMARY KEY \(rowid=\?\)/);
    expect(plan.toLowerCase()).not.toContain('published_messages');
  });
});

describe('identical results vs the published_messages view', () => {
  test('plain messages keep the same rows and order', () => {
    createSession({ session_id: 'plain-sess', started_at: '2026-06-01T00:00:00.000Z', project: 'alpha' });
    addMessage({
      session_id: 'plain-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'plainsearchxyz deploy the cluster',
      project: 'alpha',
    });
    addMessage({
      session_id: 'plain-sess',
      timestamp: '2026-06-01T00:00:02.000Z',
      role: 'assistant',
      content: 'plainsearchxyz cluster looks healthy',
      project: 'alpha',
    });
    addMessage({
      session_id: 'plain-sess',
      timestamp: '2026-06-01T00:00:03.000Z',
      role: 'user',
      content: 'plainsearchxyz unrelated cooking notes',
      project: 'beta',
    });

    const all = expectSearchMatchesView('plainsearchxyz');
    expect(all.map(row => row.content).sort()).toEqual([
      'plainsearchxyz cluster looks healthy',
      'plainsearchxyz deploy the cluster',
      'plainsearchxyz unrelated cooking notes',
    ]);
    expect(all).toHaveLength(3);

    const scoped = expectSearchMatchesView('plainsearchxyz', { project: 'alpha' });
    expect(scoped.map(row => row.project)).toEqual(['alpha', 'alpha']);
  });

  test('unpublished host-ingest messages stay excluded', () => {
    createSession({ session_id: 'host-sess', started_at: '2026-06-01T00:00:00.000Z' });
    const publishedId = insertHostMessage({
      sessionId: 'host-sess',
      content: 'hostingestxyz published frame',
      hostIngestToken: 'token-published',
    });
    getDb().prepare(`
      INSERT INTO host_ingest_messages (source, session_id, message_key, message_id)
      VALUES ('codex', 'host-sess', 'native:published', ?)
    `).run(publishedId);
    insertHostMessage({
      sessionId: 'host-sess',
      content: 'hostingestxyz unpublished shadow',
      hostIngestToken: 'token-shadow',
    });
    addMessage({
      session_id: 'host-sess',
      timestamp: '2026-06-01T00:00:04.000Z',
      role: 'user',
      content: 'hostingestxyz plain sidecar',
    });

    const results = expectSearchMatchesView('hostingestxyz');
    expect(results.map(row => row.content).sort()).toEqual([
      'hostingestxyz plain sidecar',
      'hostingestxyz published frame',
    ]);
    expect(results.some(row => row.content.includes('unpublished'))).toBe(false);
  });

  test('active generation messages are returned from generation content', () => {
    seedActiveGeneration({
      sessionId: 'active-gen-sess',
      generationId: 'gen:active',
      messageId: 91001,
      content: 'activegenxyz current frame',
    });
    const results = search('activegenxyz', { table: 'messages' });
    expect(results.map(row => row.content)).toEqual(['activegenxyz current frame']);
  });

  test('an active generation hides the physical stale content for that id', () => {
    createSession({ session_id: 'overlay-sess', started_at: '2026-06-01T00:00:00.000Z' });
    const id = addMessage({
      session_id: 'overlay-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'oldstaleword physical frame',
    });
    seedActiveGeneration({
      sessionId: 'overlay-sess',
      generationId: 'gen:overlay',
      messageId: id,
      content: 'newcurrentword current frame',
    });

    const stale = search('oldstaleword', { table: 'messages' });
    expect(stale).toEqual([]);

    const current = search('newcurrentword', { table: 'messages' });
    expect(current.map(row => ({ id: row.id, content: row.content }))).toEqual([
      { id, content: 'newcurrentword current frame' },
    ]);
  });

  test('a message referenced only by a superseded generation stays searchable', () => {
    createSession({ session_id: 'superseded-sess', started_at: '2026-06-01T00:00:00.000Z' });
    const id = insertHostMessage({
      sessionId: 'superseded-sess',
      content: 'supersededxyz still published',
      hostIngestToken: 'gen:superseded',
    });
    const db = getDb();
    db.prepare(`
      INSERT INTO host_ingest_messages (source, session_id, message_key, message_id)
      VALUES ('codex', 'superseded-sess', 'native:1', ?)
    `).run(id);
    db.prepare(`
      INSERT INTO host_ingest_generations
        (generation_id, source, session_id, created_at, status, ready, fts_ready, message_count)
      VALUES ('gen:superseded', 'codex', 'superseded-sess', '2026-06-01T12:00:00.000Z', 'superseded', 1, 1, 1)
    `).run();
    db.prepare(`
      INSERT INTO host_ingest_generation_messages (
        generation_id, ordinal, source, session_id, message_key, message_id,
        timestamp, role, content, provenance, source_position, fts_pending
      ) VALUES ('gen:superseded', 1, 'codex', 'superseded-sess', 'native:1', ?,
        '2026-06-01T12:00:00.000Z', 'user', 'supersededxyz still published', 'verbatim', 0, 0)
    `).run(id);

    const results = search('supersededxyz', { table: 'messages' });
    expect(results.map(row => ({ id: row.id, content: row.content }))).toEqual([
      { id, content: 'supersededxyz still published' },
    ]);
  });

  test('retired generation messages stay searchable beside an unrelated active generation', () => {
    createSession({ session_id: 'retired-gen-sess', started_at: '2026-06-01T00:00:00.000Z' });
    const retiredId = insertHostMessage({
      sessionId: 'retired-gen-sess',
      content: 'retiredgenxyz first frame',
      hostIngestToken: 'gen:retired',
    });
    getDb().prepare(`
      INSERT INTO host_ingest_messages (source, session_id, message_key, message_id)
      VALUES ('codex', 'retired-gen-sess', 'native:1', ?)
    `).run(retiredId);
    seedActiveGeneration({
      sessionId: 'retired-gen-sess-active',
      generationId: 'gen:retired-active',
      messageId: 91002,
      content: 'retiredgenxyz second frame',
    });
    const results = search('retiredgenxyz', { table: 'messages' });
    expect(results.map(row => row.content).sort()).toEqual([
      'retiredgenxyz first frame',
      'retiredgenxyz second frame',
    ]);
  });

  test('marked duplicates stay hidden unless includeDuplicates is set', () => {
    createSession({ session_id: 'dup-sess', started_at: '2026-06-01T00:00:00.000Z' });
    const survivor = addMessage({
      session_id: 'dup-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'dupsearchxyz survivor copy of the prompt',
    });
    const duplicate = addMessage({
      session_id: 'dup-sess',
      timestamp: '2026-06-01T00:00:02.000Z',
      role: 'user',
      content: 'dupsearchxyz duplicate copy of the prompt',
    });
    markDuplicate(survivor, duplicate);

    const hidden = expectSearchMatchesView('dupsearchxyz');
    expect(hidden.map(row => row.id)).toEqual([survivor]);

    const shown = expectSearchMatchesView('dupsearchxyz', { includeDuplicates: true });
    expect(shown.map(row => row.id).sort()).toEqual([survivor, duplicate].sort());
  });
});

describe('interrupted upgrade missing host_ingest_token', () => {
  test('search() returns the legacy message and records no error', () => {
    createSession({ session_id: 'partial-sess', started_at: '2026-06-01T00:00:00.000Z' });
    addMessage({
      session_id: 'partial-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'partialupgradexyz kept on interrupted schema',
    });

    stripHostIngestTokenColumn();
    const db = getDb();
    const capabilities = getLifecycleSearchCapabilities(db);
    expect(capabilities.storage).toBe(true);
    expect(capabilities.directMessagesJoin).toBe(false);
    const columns = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;
    expect(columns.some(column => column.name === 'host_ingest_token')).toBe(false);
    expect(db.prepare(`
      SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'host_ingest_messages'
    `).get()).toBeDefined();

    const captured = captureMessagesJoinSql(() => {
      search('partialupgradexyz', { table: 'messages' });
    });
    expect(captured.sql).toMatch(/JOIN\s+published_messages\s+m ON m\.id = f\.rowid/);

    const results = search('partialupgradexyz', { table: 'messages' });
    expect(results.map(row => row.content)).toEqual([
      'partialupgradexyz kept on interrupted schema',
    ]);
    expect(getLastSearchErrors()).toEqual([]);
  });
});

describe('older databases without generation storage', () => {
  test('keep the published_messages query and the same rows', () => {
    createSession({ session_id: 'legacy-sess', started_at: '2026-06-01T00:00:00.000Z' });
    addMessage({
      session_id: 'legacy-sess',
      timestamp: '2026-06-01T00:00:01.000Z',
      role: 'user',
      content: 'legacysearchxyz kept message',
    });
    insertHostMessage({
      sessionId: 'legacy-sess',
      content: 'legacysearchxyz unpublished shadow',
      hostIngestToken: 'legacy-shadow',
    });

    stripGenerationStorage();
    expect(getLifecycleSearchCapabilities(getDb()).storage).toBe(false);
    expect(getLifecycleSearchCapabilities(getDb()).directMessagesJoin).toBe(false);

    const captured = captureMessagesJoinSql(() => {
      search('legacysearchxyz', { table: 'messages' });
    });
    expect(captured.sql).toMatch(/JOIN\s+published_messages\s+m ON m\.id = f\.rowid/);
    explainQueryPlan(captured.sql, captured.params);

    const viaSearch = search('legacysearchxyz', { table: 'messages' });
    expect(snapshot(viaSearch)).toEqual(snapshot(searchPublishedMessagesView('legacysearchxyz')));
    expect(viaSearch.map(row => row.content)).toEqual(['legacysearchxyz kept message']);
  });
});
