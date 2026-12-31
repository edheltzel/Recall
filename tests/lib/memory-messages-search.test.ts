import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ensurePublishedMessageViews, getDb } from '../../src/db/connection';
import { notMarkedDuplicateSql } from '../../src/lib/dedup';
import {
  countActiveLifecycleGenerations,
  getLifecycleSearchCapabilities,
  repairLifecycleSearchIndex,
} from '../../src/lib/lifecycle-search';
import {
  addMessage,
  addMessagesBatch,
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

type MessagesJoin = 'messages' | 'published_messages';

function duplicateFilter(options: MemorySearchOptions | undefined, idExpr: string): string {
  if (options?.includeDuplicates) return '';
  return `AND ${notMarkedDuplicateSql(`'messages'`, idExpr)}`;
}

function generationExcludeSql(): string {
  return `AND NOT EXISTS (
    SELECT 1
    FROM host_ingest_generation_messages AS generated
    JOIN host_ingest_state AS state
      ON state.active_generation = generated.generation_id
     AND state.source = generated.source
     AND state.session_id = generated.session_id
    WHERE generated.message_id = m.id
  )`;
}

function publishedHostFilterSql(): string {
  return `AND (m.host_ingest_token IS NULL OR EXISTS (
    SELECT 1 FROM host_ingest_messages AS stored WHERE stored.message_id = m.id
  ))`;
}

/** Old production first-query (JOIN published_messages) vs the rewrite (JOIN messages). */
function messagesFirstQuerySql(
  join: MessagesJoin,
  generationStorageAvailable: boolean,
  options?: MemorySearchOptions,
): string {
  const joinFilter = join === 'messages' && generationStorageAvailable
    ? publishedHostFilterSql()
    : '';
  const generationFilter = generationStorageAvailable ? generationExcludeSql() : '';
  return `
    SELECT m.id, m.content, m.project, m.timestamp as created_at, m.provenance, f.rank
    FROM messages_fts f
    JOIN ${join} m ON m.id = f.rowid
    WHERE messages_fts MATCH ?
    ${joinFilter}
    ${generationFilter}
    ${duplicateFilter(options, 'm.id')}
    ${options?.project ? 'AND m.project = ?' : ''}
    ORDER BY f.rank
    LIMIT ?
  `;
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

function fuseMessageSearchGroups(groups: RankedSearchRow[][]): SearchResult[] {
  const populated = groups.filter(group => group.length > 0);
  if (populated.length <= 1) {
    return (populated[0] ?? []).map(asSearchResult);
  }
  const scores = new Map<number, number>();
  const rows = new Map<number, RankedSearchRow>();
  for (const group of populated) {
    group.forEach((row, index) => {
      rows.set(row.id, row);
      scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (60 + index + 1));
    });
  }
  const ranked = [...rows.values()].sort((left, right) =>
    (scores.get(right.id) ?? 0) - (scores.get(left.id) ?? 0) ||
    right.created_at.localeCompare(left.created_at) || left.id - right.id
  );
  const rawRanks = ranked.map(row => row.rank).sort((left, right) => left - right);
  const best = rawRanks[0] ?? -Number.EPSILON;
  const worst = rawRanks.at(-1) ?? best;
  return ranked.map((row, index) => ({
    ...asSearchResult(row),
    rank: ranked.length === 1
      ? best
      : best + ((worst - best) * index) / (ranked.length - 1),
  }));
}

function runFirstQuery(
  join: MessagesJoin,
  query: string,
  options: MemorySearchOptions | undefined,
  generationStorageAvailable: boolean,
): RankedSearchRow[] {
  const db = getDb();
  const sql = messagesFirstQuerySql(join, generationStorageAvailable, options);
  const params: Array<string | number> = [query];
  if (options?.project) params.push(options.project);
  params.push(options?.limit || 20);
  return db.query(sql).all(...params) as RankedSearchRow[];
}

function runGenerationQuery(query: string, options?: MemorySearchOptions): RankedSearchRow[] {
  const db = getDb();
  const params: Array<string | number> = [query];
  if (options?.project) params.push(options.project);
  params.push(options?.limit || 20);
  return db.prepare(`
    SELECT generated.message_id AS id, generated.content, generated.project,
      generated.timestamp AS created_at, generated.provenance, f.rank
    FROM host_ingest_generation_messages_fts AS f
    JOIN host_ingest_generation_messages AS generated
      ON generated.message_id = f.rowid
    JOIN host_ingest_generations AS generation
      ON generation.generation_id = generated.generation_id
     AND generation.status = 'active'
     AND generation.fts_ready = 1
    JOIN host_ingest_state AS state
      ON state.active_generation = generated.generation_id
     AND state.source = generated.source
     AND state.session_id = generated.session_id
    WHERE host_ingest_generation_messages_fts MATCH ?
      AND generated.message_id IS NOT NULL
      AND (generated.source NOT IN ('grok', 'omp') OR generated.source_position IS NOT NULL)
      ${duplicateFilter(options, 'generated.message_id')}
      ${options?.project ? 'AND generated.project = ?' : ''}
    ORDER BY f.rank LIMIT ?
  `).all(...params) as RankedSearchRow[];
}

/** Replicates search()'s messages branch against a chosen JOIN table. */
function searchMessagesViaJoin(join: MessagesJoin, query: string, options?: MemorySearchOptions): SearchResult[] {
  const db = getDb();
  const capabilities = getLifecycleSearchCapabilities(db);
  const groups: RankedSearchRow[][] = [
    runFirstQuery(join, query, options, capabilities.storage),
  ];
  let activeGeneration = false;
  if (capabilities.storage) {
    repairLifecycleSearchIndex(db, { project: options?.project, maxPages: 1 });
    activeGeneration = countActiveLifecycleGenerations(db, options?.project) > 0;
  }
  if (activeGeneration && capabilities.fts && capabilities.readiness) {
    groups.push(runGenerationQuery(query, options));
  }
  const results = fuseMessageSearchGroups(groups);
  results.sort((a, b) => (a.rank || 0) - (b.rank || 0));
  return results.slice(0, options?.limit || 20);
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

function expectSearchMatchesView(query: string, options?: MemorySearchOptions): SearchResult[] {
  const viaSearch = search(query, { table: 'messages', ...options });
  const viaView = searchMessagesViaJoin('published_messages', query, options);
  expect(snapshot(viaSearch)).toEqual(snapshot(viaView));
  expect(snapshot(viaSearch)).toEqual(snapshot(
    searchMessagesViaJoin('messages', query, options),
  ));
  return viaSearch;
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

function messagesCaseSql(): string {
  const src = readFileSync(join(import.meta.dir, '../../src/lib/memory.ts'), 'utf8');
  const match = src.match(/case 'messages':([\s\S]*?)\n\s*break;/);
  if (!match) throw new Error('could not find case \'messages\' in src/lib/memory.ts');
  return match[1];
}

describe('messages search SQL shape', () => {
  test('joins messages when generation storage exists, published_messages otherwise', () => {
    const block = messagesCaseSql();
    const ternary = /JOIN \$\{directMessagesJoin \? ['"]messages['"] : ['"]published_messages['"]\} m ON m\.id = f\.rowid/;
    const directMessages = /JOIN messages m ON m\.id = f\.rowid/.test(block);
    const directPublished = /JOIN published_messages m ON m\.id = f\.rowid/.test(block);
    expect(ternary.test(block) || (directMessages && directPublished)).toBe(true);
    expect(block).toContain('directMessagesJoin');
    expect(block).toContain('generationStorageAvailable');
    expect(block).toContain('m.host_ingest_token IS NULL');
    expect(block).toContain('host_ingest_messages');
  });
});

describe('identical results vs the published_messages query', () => {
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

  test('active generation messages match the view-based search', () => {
    seedActiveGeneration({
      sessionId: 'active-gen-sess',
      generationId: 'gen:active',
      messageId: 91001,
      content: 'activegenxyz current frame',
    });
    const results = expectSearchMatchesView('activegenxyz');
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

  test('retired generation messages match the view-based search', () => {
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
    const results = expectSearchMatchesView('retiredgenxyz');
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

    const viaSearch = search('legacysearchxyz', { table: 'messages' });
    const viaOriginal = searchMessagesViaJoin('published_messages', 'legacysearchxyz');
    expect(snapshot(viaSearch)).toEqual(snapshot(viaOriginal));
    expect(viaSearch.map(row => row.content)).toEqual(['legacysearchxyz kept message']);
  });
});

describe('messages search speed', () => {
  // 40k rows reproduced ~23ms through published_messages vs ~0.24ms JOIN messages
  // on this runner. 10× rewritten-query overhead + 10ms slack is well above the
  // rewritten path (and search()'s JS/repair work) but below the view-backed
  // search (~25ms here, 323ms on the scout's production DB). The bound must fail
  // before the rewrite: search() still JOINs the view.
  const CORPUS = 40_000;
  const VIEW_VS_REWRITTEN_MIN = 10;
  const SEARCH_OVERHEAD_MULT = 10;
  const SEARCH_OVERHEAD_SLACK_MS = 10;

  function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  }

  function timeMedianMs(fn: () => void, repeats = 7): number {
    fn();
    const samples: number[] = [];
    for (let i = 0; i < repeats; i++) {
      const start = performance.now();
      fn();
      samples.push(performance.now() - start);
    }
    return median(samples);
  }

  test('search() tracks the rewritten query, not the published_messages view', () => {
    createSession({ session_id: 'speed-sess', started_at: '2026-06-01T00:00:00.000Z', project: 'speed' });
    const timestamp = '2026-06-01T00:00:00.000Z';
    const batch = Array.from({ length: CORPUS }, (_, index) => ({
      session_id: 'speed-sess',
      timestamp,
      role: 'user' as const,
      content: index % 200 === 0
        ? `speedneedlexyz filler ${index}`
        : `ordinary filler text ${index} lorem ipsum`,
      project: 'speed',
    }));
    addMessagesBatch(batch);

    const options: MemorySearchOptions = { table: 'messages', limit: 20 };
    const viewSql = messagesFirstQuerySql('published_messages', true, options);
    const rewrittenSql = messagesFirstQuerySql('messages', true, options);
    const db = getDb();
    const viewStmt = db.query(viewSql);
    const rewrittenStmt = db.query(rewrittenSql);

    const viewMedian = timeMedianMs(() => {
      viewStmt.all('speedneedlexyz', 20);
    });
    const rewrittenMedian = timeMedianMs(() => {
      rewrittenStmt.all('speedneedlexyz', 20);
    });
    const searchMedian = timeMedianMs(() => {
      search('speedneedlexyz', options);
    });

    console.log(
      `messages search speed: view ${viewMedian.toFixed(2)}ms, ` +
      `rewritten ${rewrittenMedian.toFixed(2)}ms, search() ${searchMedian.toFixed(2)}ms ` +
      `(corpus ${CORPUS}; require search <= rewritten*${SEARCH_OVERHEAD_MULT}+${SEARCH_OVERHEAD_SLACK_MS}ms; ` +
      `view >= rewritten*${VIEW_VS_REWRITTEN_MIN})`,
    );

    expect(rewrittenMedian).toBeGreaterThan(0);
    expect(viewMedian).toBeGreaterThanOrEqual(rewrittenMedian * VIEW_VS_REWRITTEN_MIN);
    expect(searchMedian).toBeLessThanOrEqual(
      rewrittenMedian * SEARCH_OVERHEAD_MULT + SEARCH_OVERHEAD_SLACK_MS,
    );
  }, 60_000);
});
