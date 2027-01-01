import { describe, test, expect, beforeAll, afterAll, mock } from 'bun:test';
import * as vecReal from '../src/db/vec';
import * as embeddingsReal from '../src/lib/embeddings';
import type { VecHit } from '../src/db/vec';
import type { hybridSearch as HybridSearchFn } from '../src/mcp-server';
import { formatHybridModeNote } from '../src/lib/search-fallback';

// 🔒 sqlite-vec runtime invariants (issues #146/#148): this file drives
// hybridSearch through both semantic tiers without requiring a host sqlite-vec
// extension. The vec module seam is forced per test: unavailable → real
// brute-force fallback over seeded embeddings; available → deterministic KNN
// hits returned by the sqlite-vec mock. The query text matches NOTHING via FTS
// in both cases, so vec/both results prove the semantic path supplied the row.
const QV = new Array(1024).fill(0);
QV[0] = 1;
const KNN_VECTOR = new Array(1024).fill(0);
KNN_VECTOR[1] = 1;

let vecAvailable = false;
let ensureVecIndexSyncedCalls = 0;
let vecSynced = true;
let knnCalls: Array<{ queryEmbedding: number[]; k: number }> = [];
// VecHit[] to return, or an Error for the mocked knnSearch to throw (pins the
// knn→bruteforce catch fallback).
let knnHits: VecHit[] | Error | ((k: number) => VecHit[]) = [];
let afterConsistentSearch: (() => void) | undefined;
let afterReadSnapshot: (() => void) | undefined;

// bun's mock.module is PROCESS-GLOBAL and applies to every test file sharing
// the run, so BOTH mocks below must delegate to the real module unless this
// file's tests are actually running (mockEngaged, set in beforeAll / cleared
// in afterAll). Without the gate, tests/db/vec.test.ts sees the stub knnSearch
// (empty hits) and fails whenever the two files run in one invocation.
let mockEngaged = false;
// When engaged, makes the mocked embed() reject — pins the stale-liveness
// window where checkEmbeddingService said available but the embed call fails.
let embedThrows = false;

// Snapshot the real implementations BEFORE mock.module registers below: bun
// patches existing importers too, so a namespace/require lookup made after
// registration resolves to the mock — delegating through it would self-recurse.
// (The `...require(...)` spread inside each factory is safe: it runs while the
// factory executes, where bun still serves the original module.)
const realIsVecAvailable = vecReal.isVecAvailable;
const realEnsureVecIndexSynced = vecReal.ensureVecIndexSynced;
const realKnnSearch = vecReal.knnSearch;
const realWithReadSnapshot = vecReal.withReadSnapshot;
const realWithConsistentVecIndex = vecReal.withConsistentVecIndex;
const realEmbed = embeddingsReal.embed;
const realCheckEmbeddingService = embeddingsReal.checkEmbeddingService;

function resetVecMock(): void {
  vecAvailable = false;
  ensureVecIndexSyncedCalls = 0;
  vecSynced = true;
  knnCalls = [];
  knnHits = [];
  afterConsistentSearch = undefined;
  afterReadSnapshot = undefined;
  embedThrows = false;
}

mock.module('../src/db/vec', () => ({
  ...require('../src/db/vec'),
  isVecAvailable: () => (mockEngaged ? vecAvailable : realIsVecAvailable()),
  ensureVecIndexSynced: (db: Parameters<typeof realEnsureVecIndexSynced>[0]) => {
    if (!mockEngaged) return realEnsureVecIndexSynced(db);
    ensureVecIndexSyncedCalls += 1;
    return vecSynced;
  },
  knnSearch: (db: Parameters<typeof realKnnSearch>[0], queryEmbedding: number[], k: number) => {
    if (!mockEngaged) return realKnnSearch(db, queryEmbedding, k);
    knnCalls.push({ queryEmbedding, k });
    if (knnHits instanceof Error) throw knnHits;
    return typeof knnHits === 'function' ? knnHits(k) : knnHits;
  },
  withReadSnapshot: <T>(
    db: Parameters<typeof realKnnSearch>[0],
    read: () => T,
  ): T => {
    if (!mockEngaged) return realWithReadSnapshot(db, read);
    const result = read();
    afterReadSnapshot?.();
    return result;
  },
  withConsistentVecIndex: <T>(
    db: Parameters<typeof realKnnSearch>[0],
    search: () => T,
  ): T | null => {
    if (!mockEngaged) return realWithConsistentVecIndex(db, search);
    ensureVecIndexSyncedCalls += 1;
    if (!vecSynced) return null;
    const result = search();
    afterConsistentSearch?.();
    return result;
  },
}));
mock.module('../src/lib/embeddings', () => ({
  ...require('../src/lib/embeddings'),
  embed: async (text: string) => {
    if (!mockEngaged) return realEmbed(text);
    if (embedThrows) throw new Error('mock embed failure (stale liveness window)');
    return { embedding: QV, model: 'test', dimensions: 1024 };
  },
  checkEmbeddingService: async () => {
    if (!mockEngaged) return realCheckEmbeddingService();
    return { available: true, model: 'test', url: 'mock://embed' };
  },
}));

import { setupTestDb, teardownTestDb } from './helpers/setup';
import { getDb } from '../src/db/connection';
import { embeddingToBlob } from '../src/lib/embeddings';
import { createSession, addDecision } from '../src/lib/memory';

let hybridSearch: typeof HybridSearchFn;
let bruteForceDecisionId: number;
let knnDecisionId: number;

describe('hybridSearch sqlite-vec semantic backends (issues #146/#148)', () => {
  beforeAll(async () => {
    mockEngaged = true;
    setupTestDb();
    // Dynamic import is required: mcp-server performs import-time DB
    // initialization, so setupTestDb() must set RECALL_DB_PATH first.
    ({ hybridSearch } = await import('../src/mcp-server'));

    createSession({ session_id: 'vec-fallback-1', started_at: '2026-01-01T00:00:00Z', project: 'demo' });
    bruteForceDecisionId = addDecision({ session_id: 'vec-fallback-1', decision: 'wibblefrotz zharkon decision', status: 'active' });
    knnDecisionId = addDecision({ session_id: 'vec-fallback-1', decision: 'knn deterministic vector-only issue 146', status: 'active' });
    // Embedding identical to the query vector → cosine similarity 1 via brute-force.
    getDb().prepare(
      `INSERT OR REPLACE INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', ?, 'qwen3-embedding:0.6b', 1024, ?)`
    ).run(bruteForceDecisionId, embeddingToBlob(QV));
    getDb().prepare(
      `INSERT OR REPLACE INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', ?, 'qwen3-embedding:0.6b', 1024, ?)`
    ).run(knnDecisionId, embeddingToBlob(KNN_VECTOR));
  });
  afterAll(() => {
    mockEngaged = false;
    teardownTestDb();
  });

  test('reports brute-force backend while preserving the vector fallback result', async () => {
    resetVecMock();
    vecAvailable = false;
    // Query matches nothing in FTS, so the result can only come from the vector path.
    const { results, embeddingsAvailable, semanticBackend } = await hybridSearch('nonmatchingkeyword12345', {});

    expect(embeddingsAvailable).toBe(true);
    expect(semanticBackend).toBe('bruteforce');
    const hit = results.find((r) => r.table === 'decisions' && r.id === bruteForceDecisionId);
    expect(hit).toBeDefined();
    expect(['vec', 'both']).toContain(hit!.source);
  });

  test('materializes canonical fallback content inside the guarded read', async () => {
    resetVecMock();
    afterReadSnapshot = () => {
      getDb().prepare('UPDATE decisions SET decision = ? WHERE id = ?')
        .run('replacement content published after canonical search', bruteForceDecisionId);
    };

    try {
      const { results, semanticBackend } = await hybridSearch('canonicalguardquery109', { limit: 5 });

      expect(semanticBackend).toBe('bruteforce');
      const hit = results.find((r) => r.table === 'decisions' && r.id === bruteForceDecisionId);
      expect(hit?.content).toContain('wibblefrotz zharkon decision');
    } finally {
      getDb().prepare('UPDATE decisions SET decision = ? WHERE id = ?')
        .run('wibblefrotz zharkon decision', bruteForceDecisionId);
    }
  });

  test('filters orphan embeddings before capping canonical candidates', async () => {
    resetVecMock();
    const orphanIds = Array.from({ length: 25 }, (_, index) => 100_000 + index);
    const insertOrphan = getDb().prepare(
      `INSERT INTO embeddings (source_table, source_id, model, dimensions, embedding)
       VALUES ('decisions', ?, 'qwen3-embedding:0.6b', 1024, ?)`,
    );

    try {
      getDb().prepare(
        `UPDATE embeddings SET embedding = ?
         WHERE source_table = 'decisions' AND source_id = ?`,
      ).run(embeddingToBlob(KNN_VECTOR), bruteForceDecisionId);
      for (const id of orphanIds) insertOrphan.run(id, embeddingToBlob(QV));

      const { results, semanticBackend } = await hybridSearch('orphanfilterquery111', { limit: 5 });

      expect(semanticBackend).toBe('bruteforce');
      expect(results.some(
        (result) => result.table === 'decisions' && result.id === bruteForceDecisionId,
      )).toBe(true);
    } finally {
      getDb().prepare(
        `DELETE FROM embeddings
         WHERE source_table = 'decisions' AND source_id >= 100000`,
      ).run();
      getDb().prepare(
        `UPDATE embeddings SET embedding = ?
         WHERE source_table = 'decisions' AND source_id = ?`,
      ).run(embeddingToBlob(QV), bruteForceDecisionId);
    }
  });

  test('reports knn backend while preserving the sqlite-vec KNN result', async () => {
    resetVecMock();
    vecAvailable = true;
    knnHits = [{ source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 }];

    const { results, embeddingsAvailable, semanticBackend } = await hybridSearch('knnnonmatchingkeyword146', { limit: 5 });

    expect(embeddingsAvailable).toBe(true);
    expect(semanticBackend).toBe('knn');
    expect(ensureVecIndexSyncedCalls).toBe(1);
    expect(knnCalls).toHaveLength(1);
    expect(knnCalls[0]!.queryEmbedding).toEqual(QV);
    expect(knnCalls[0]!.k).toBe(10);

    const hit = results.find((r) => r.table === 'decisions' && r.id === knnDecisionId);
    expect(hit).toBeDefined();
    expect(hit!.source).toBe('vec');
    expect(hit!.content).toContain('knn deterministic vector-only issue 146');
  });

  test('filters bounded KNN pages until a published source is found', async () => {
    resetVecMock();
    vecAvailable = true;
    const orphans = Array.from({ length: 10 }, (_, index) => ({
      source_table: 'decisions',
      source_id: 200_000 + index,
      distance: 0.001 + index * 0.0001,
    }));
    knnHits = (k) => k === 10
      ? orphans
      : [...orphans, { source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 }];

    const { results, semanticBackend } = await hybridSearch('knnorphancandidatequery111', { limit: 5 });

    expect(semanticBackend).toBe('knn');
    expect(knnCalls.map(call => call.k)).toEqual([10, 20]);
    expect(results.some(
      (result) => result.table === 'decisions' && result.id === knnDecisionId,
    )).toBe(true);
  });

  test('deduplicates identities when near-tied KNN pages reorder', async () => {
    resetVecMock();
    vecAvailable = true;
    const orphans = Array.from({ length: 9 }, (_, index) => ({
      source_table: 'decisions',
      source_id: 210_000 + index,
      distance: 0.001 + index * 0.0001,
    }));
    knnHits = (k) => k === 10
      ? [...orphans, { source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 }]
      : [
          { source_table: 'decisions', source_id: bruteForceDecisionId, distance: 0.0005 },
          ...orphans,
          { source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 },
        ];

    const { results, semanticBackend } = await hybridSearch('knnreorderedcandidatequery115', { limit: 5 });

    expect(semanticBackend).toBe('knn');
    expect(knnCalls.map(call => call.k)).toEqual([10, 20]);
    expect(results.some(
      (result) => result.table === 'decisions' && result.id === bruteForceDecisionId,
    )).toBe(true);
    expect(results.some(
      (result) => result.table === 'decisions' && result.id === knnDecisionId,
    )).toBe(true);
  });

  test('falls back when bounded KNN filtering cannot reach published results', async () => {
    resetVecMock();
    vecAvailable = true;
    knnHits = (k) => Array.from({ length: k }, (_, index) => ({
      source_table: 'decisions',
      source_id: 220_000 + index,
      distance: 0.001 + index * 0.0001,
    }));

    const { results, semanticBackend } = await hybridSearch('knnexhaustedcandidatequery114', { limit: 5 });

    expect(semanticBackend).toBe('bruteforce');
    expect(knnCalls.map(call => call.k)).toEqual([10, 20, 30, 40]);
    expect(results.some(
      (result) => result.table === 'decisions' && result.id === bruteForceDecisionId,
    )).toBe(true);
  });

  test('materializes vector-only content inside the guarded KNN read', async () => {
    resetVecMock();
    vecAvailable = true;
    knnHits = [{ source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 }];
    afterConsistentSearch = () => {
      getDb().prepare('UPDATE decisions SET decision = ? WHERE id = ?')
        .run('replacement content published after guarded search', knnDecisionId);
    };

    try {
      const { results, semanticBackend } = await hybridSearch('guardedcontentquery108', { limit: 5 });

      expect(semanticBackend).toBe('knn');
      const hit = results.find((r) => r.table === 'decisions' && r.id === knnDecisionId);
      expect(hit?.content).toContain('knn deterministic vector-only issue 146');
    } finally {
      getDb().prepare('UPDATE decisions SET decision = ? WHERE id = ?')
        .run('knn deterministic vector-only issue 146', knnDecisionId);
    }
  });

  test('treats empty KNN over non-empty embeddings as failure and falls back to brute-force (#217 ruling)', async () => {
    resetVecMock();
    vecAvailable = true;
    knnHits = []; // e.g. a failed self-heal left an empty vec index behind

    const { results, embeddingsAvailable, semanticBackend } = await hybridSearch('wibblefrotz zharkon', { limit: 5 });

    expect(knnCalls).toHaveLength(1); // KNN ran and came back empty...
    expect(semanticBackend).toBe('bruteforce'); // ...a failure, so the fallback scan served the query
    expect(embeddingsAvailable).toBe(true);
    const hit = results.find((r) => r.table === 'decisions' && r.id === bruteForceDecisionId);
    expect(hit).toBeDefined();
    expect(['vec', 'both']).toContain(hit!.source); // the semantic hit came from brute-force
  });

  test('falls back to brute-force and reports it when the KNN tier throws', async () => {
    // The most SLO-relevant transition (#224 review): vec available but failing
    // (e.g. dimension-mismatched or corrupt index) must reach the brute-force
    // scan, not lose the semantic tier.
    resetVecMock();
    vecAvailable = true;
    knnHits = new Error('mock vec failure (corrupt index)');

    const { results, embeddingsAvailable, semanticBackend } = await hybridSearch('nonmatchingkeyword12345', {});

    expect(knnCalls).toHaveLength(1); // KNN was attempted...
    expect(semanticBackend).toBe('bruteforce'); // ...and the fallback ran
    expect(embeddingsAvailable).toBe(true);
    const hit = results.find((r) => r.table === 'decisions' && r.id === bruteForceDecisionId);
    expect(hit).toBeDefined(); // the seeded row still surfaces via brute-force
  });

  test('falls back to canonical embeddings when vec synchronization is unconfirmed', async () => {
    resetVecMock();
    vecAvailable = true;
    vecSynced = false;
    knnHits = [{ source_table: 'decisions', source_id: knnDecisionId, distance: 0.01 }];

    const { results, semanticBackend } = await hybridSearch('wibblefrotz zharkon', { limit: 5 });

    expect(ensureVecIndexSyncedCalls).toBe(1);
    expect(knnCalls).toHaveLength(0);
    expect(semanticBackend).toBe('bruteforce');
    expect(results.some((r) => r.table === 'decisions' && r.id === bruteForceDecisionId)).toBe(true);
  });

  test('reports embeddings unavailable and backend none when the query embed throws', async () => {
    // Stale-liveness window (#224 review): checkEmbeddingService said available
    // but embed() fails. For THIS query embeddings were not available, so the
    // flag must reset and the semantic tier reports it never executed.
    resetVecMock();
    embedThrows = true;

    // Fresh query text: embedQueryCached would serve a prior test's cached
    // embedding for a reused query and never reach the throwing embed().
    // 'zharkon' still FTS-matches the seeded decision.
    const { results, embeddingsAvailable, semanticBackend } = await hybridSearch('zharkon', { limit: 5 });

    expect(embeddingsAvailable).toBe(false);
    expect(semanticBackend).toBe('none');
    expect(results.every((r) => r.source === 'fts')).toBe(true);
    expect(results.some((r) => r.table === 'decisions' && r.id === bruteForceDecisionId)).toBe(true);
  });

  test('formats the external MCP hybrid-search mode note with backend detail', () => {
    expect(formatHybridModeNote(true, 'knn')).toBe('(hybrid: FTS5 + embeddings; semantic backend: knn)');
    expect(formatHybridModeNote(true, 'bruteforce')).toBe('(hybrid: FTS5 + embeddings; semantic backend: bruteforce)');
    expect(formatHybridModeNote(false, 'none')).toBe('(keyword-only: embeddings unavailable; semantic backend: none)');
    expect(formatHybridModeNote(false, 'none', true)).toContain('no record has every word');
  });

  test('zero-hit labels over an EMPTY embeddings table: knn stays "knn", brute-force stays "bruteforce"', async () => {
    // Runs last in this file — it empties the canonical embeddings table.
    // #217 ruling: with nothing to index, an empty KNN result is a valid knn
    // run (not a failure), and a brute-force scan that ran reports itself.
    resetVecMock();
    getDb().prepare('DELETE FROM embeddings').run();

    vecAvailable = true;
    knnHits = [];
    let out = await hybridSearch('emptycorpuslabelquery217a', { limit: 5 });
    expect(out.semanticBackend).toBe('knn');

    resetVecMock();
    vecAvailable = false;
    out = await hybridSearch('emptycorpuslabelquery217b', { limit: 5 });
    expect(out.semanticBackend).toBe('bruteforce');
    expect(out.results).toEqual([]);
  });
});
