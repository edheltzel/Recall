// recall embed command - Generate and store embeddings for semantic search

import { getDb } from '../db/connection.js';
import { embed, embeddingToBlob, blobToEmbedding, cosineSimilarity, checkEmbeddingService, reciprocalRankFusion, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from '../lib/embeddings.js';
import { writeEmbeddingMarker } from '../lib/embedding-marker.js';
import { reindexVec, isVecAvailable } from '../db/vec.js';
import { notMarkedDuplicateSql } from '../lib/dedup.js';
import { embeddingTextFor, EMBED_SOURCES, MIN_EMBED_TEXT_LENGTH } from '../lib/repair.js';
import { searchClosest, vectorRowContentProvenance } from '../lib/memory.js';
import { formatProvenanceTag } from './provenance-display.js';
import { runSearch } from './search.js';
import { publishedEmbeddingSql, publishedRecordTable } from '../lib/published-records.js';
import { finishEmbeddingPass, upsertEmbedding, upsertEmbeddingsInTransaction } from '../lib/embedding-store.js';
import { formatHybridModeNote } from '../lib/search-fallback.js';

// Marked duplicates (recall dedup, issue #45) keep their embeddings but are
// hidden from the semantic search paths, matching the FTS5 default. Exported
// so the dedup-hiding contract for the semantic + hybrid vector paths can be
// pinned by tests (issue #74).
export function embeddingsWhere(db: ReturnType<typeof getDb>, table?: string): string {
  const conditions = [
    notMarkedDuplicateSql('source_table', 'source_id'),
    publishedEmbeddingSql(db),
  ];
  if (table) conditions.push(`source_table = '${table}'`);
  return `WHERE ${conditions.join(' AND ')}`;
}

interface EmbedOptions {
  table?: 'loa' | 'decisions' | 'messages' | 'learnings';
  limit?: number;
  force?: boolean;
}

/**
 * Get content to embed for a given table. The per-table composition rules
 * live in src/lib/repair.ts (shared with recall repair); this only maps the
 * CLI's short 'loa' alias to the real table name.
 */
function getContentForTable(table: string, row: any): string {
  return embeddingTextFor(table === 'loa' ? 'loa_entries' : table, row);
}

/**
 * Backfill embeddings for a table
 */
export async function runEmbedBackfill(options: EmbedOptions): Promise<void> {
  const db = getDb();
  const table = options.table || 'loa';
  const limit = options.limit || 100;

  // Check embedding service
  console.log('Checking embedding service...');
  const serviceStatus = await checkEmbeddingService();

  if (!serviceStatus.available) {
    console.error(`\nError: Embedding service not available at ${serviceStatus.url}`);
    console.error(`Make sure Ollama is running with ${serviceStatus.model} model.`);
    console.error(`\nTo install: ollama pull ${serviceStatus.model}`);
    process.exit(1);
  }

  console.log(`✓ Embedding service available (${serviceStatus.model} @ ${serviceStatus.url})\n`);

  // Get rows to embed
  let sourceTable: string;
  let query: string;

  switch (table) {
    case 'loa':
      sourceTable = 'loa_entries';
      query = options.force
        ? `SELECT id, title, fabric_extract FROM loa_entries ORDER BY created_at DESC LIMIT ?`
        : `SELECT l.id, l.title, l.fabric_extract FROM loa_entries l
           LEFT JOIN embeddings e ON e.source_table = 'loa_entries' AND e.source_id = l.id
           WHERE e.id IS NULL
           ORDER BY l.created_at DESC LIMIT ?`;
      break;
    case 'decisions':
      sourceTable = 'decisions';
      query = options.force
        ? `SELECT id, decision, reasoning FROM decisions ORDER BY created_at DESC LIMIT ?`
        : `SELECT d.id, d.decision, d.reasoning FROM decisions d
           LEFT JOIN embeddings e ON e.source_table = 'decisions' AND e.source_id = d.id
           WHERE e.id IS NULL
           ORDER BY d.created_at DESC LIMIT ?`;
      break;
    case 'learnings':
      sourceTable = 'learnings';
      query = options.force
        ? `SELECT id, problem, solution FROM learnings ORDER BY created_at DESC LIMIT ?`
        : `SELECT l.id, l.problem, l.solution FROM learnings l
           LEFT JOIN embeddings e ON e.source_table = 'learnings' AND e.source_id = l.id
           WHERE e.id IS NULL
           ORDER BY l.created_at DESC LIMIT ?`;
      break;
    case 'messages': {
      sourceTable = 'messages';
      const publishedMessages = publishedRecordTable(sourceTable);
      query = options.force
        ? `SELECT id, content FROM ${publishedMessages} WHERE role = 'assistant' ORDER BY timestamp DESC LIMIT ?`
        : `SELECT m.id, m.content FROM ${publishedMessages} m
           LEFT JOIN embeddings e ON e.source_table = 'messages' AND e.source_id = m.id
           WHERE e.id IS NULL AND m.role = 'assistant'
           ORDER BY m.timestamp DESC LIMIT ?`;
      break;
    }
    default:
      console.error(`Unknown table: ${table}`);
      process.exit(1);
  }

  const rows = db.prepare(query).all(limit) as any[];

  if (rows.length === 0) {
    console.log(`No ${table} entries to embed (all already embedded or none exist).`);
    return;
  }

  console.log(`Embedding ${rows.length} ${table} entries...\n`);

  let success = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const content = getContentForTable(table, row);

    // Skip empty content
    if (!content || content.trim().length < 10) {
      console.log(`  [${i + 1}/${rows.length}] Skipping #${row.id} (empty content)`);
      failed++;
      continue;
    }

    try {
      process.stdout.write(`  [${i + 1}/${rows.length}] Embedding #${row.id}... `);

      const result = await embed(content);
      const blob = embeddingToBlob(result.embedding);

      upsertEmbedding(db, {
        sourceTable,
        sourceId: row.id,
        model: result.model,
        dimensions: result.dimensions,
        embedding: blob,
        sourceContent: sourceTable === 'messages' ? String(row.content ?? '') : undefined,
      });

      console.log(`✓ (${result.dimensions}d)`);
      success++;
    } catch (err) {
      console.log(`✗ ${err instanceof Error ? err.message : err}`);
      failed++;
    }
  }

  if (success > 0) {
    const index = finishEmbeddingPass(db);
    if (index.status === 'failed') {
      console.error(`\nFAILED vector reindex: ${index.error}`);
      process.exitCode = 1;
    }
  }

  console.log(`\nDone: ${success} embedded, ${failed} failed`);
}

/**
 * Atomic re-backfill (issue #107): re-embed EVERY currently-embedded row with
 * the current model, then swap them in under one transaction. This is the
 * one-time migration after the model/dimension swap (nomic 768 → qwen3 1024).
 *
 * Atomicity: all embeddings are produced FIRST (no DB writes); only if every
 * one succeeds do we open a single transaction that clears the embeddings
 * table, re-inserts the new vectors, and writes the marker. A failure mid-way
 * (e.g. the embedding service dies) throws before any mutation, so the DB is
 * never left in a mixed-model state. Orphaned rows (source deleted) and rows
 * whose source text is now too short are pruned as a side effect of the clear.
 *
 * OPTIONAL invariant: if the embedding service is unavailable this is a no-op
 * with a clear message — re-backfill is a graceful enhancement, never required.
 */
export async function runRebackfill(): Promise<void> {
  const db = getDb();

  const serviceStatus = await checkEmbeddingService();
  if (!serviceStatus.available) {
    console.error(`Error: Embedding service not available at ${serviceStatus.url}`);
    console.error(`Make sure Ollama is running with ${serviceStatus.model} model.`);
    console.error(`\nTo install: ollama pull ${serviceStatus.model}`);
    console.error('\nRe-backfill skipped (no changes made). Search continues to work on FTS5.');
    process.exit(1);
  }

  const total = (db.prepare('SELECT COUNT(*) AS c FROM embeddings').get() as { c: number }).c;
  if (total === 0) {
    writeEmbeddingMarker(db);
    console.log(`No embeddings to re-backfill. Marker set to ${EMBEDDING_MODEL} (${EMBEDDING_DIMENSIONS}d).`);
    return;
  }

  console.log(`Re-backfilling ${total} embeddings → ${EMBEDDING_MODEL} (${EMBEDDING_DIMENSIONS}d)...\n`);

  // Phase 1: produce every new embedding up front (no DB writes yet). We embed
  // only rows that still have a resolvable, long-enough source — the rest are
  // dropped by the clear in phase 2, keeping the table uniform.
  const updates: Array<{
    table: string;
    id: number;
    model: string;
    dimensions: number;
    blob: Buffer;
    sourceContent?: string;
  }> = [];
  let processed = 0;

  for (const config of EMBED_SOURCES) {
    const sourceTable = publishedRecordTable(config.table);
    const cols = config.columns.map(c => `t.${c}`).join(', ');
    const rows = db.prepare(
      `SELECT t.id AS id, ${cols}
       FROM ${sourceTable} t
       JOIN embeddings e ON e.source_table = ? AND e.source_id = t.id`
    ).all(config.table) as Array<Record<string, unknown>>;

    for (const row of rows) {
      processed++;
      const sourceContent = embeddingTextFor(config.table, row);
      const text = sourceContent.trim();
      if (text.length < MIN_EMBED_TEXT_LENGTH) continue; // pruned by the clear

      process.stdout.write(`  [${processed}/${total}] Re-embedding ${config.table}#${row.id}... `);
      const result = await embed(text); // throws on failure → aborts before any mutation
      updates.push({
        table: config.table,
        id: row.id as number,
        model: result.model,
        dimensions: result.dimensions,
        blob: embeddingToBlob(result.embedding),
        sourceContent: config.table === 'messages' ? sourceContent : undefined,
      });
      console.log(`✓ (${result.dimensions}d)`);
    }
  }

  // Phase 2: atomic swap. Clear the old (possibly mixed-model) rows, insert the
  // freshly produced ones, and stamp the marker — all or nothing.
  const swap = db.transaction(() => {
    db.prepare('DELETE FROM embeddings').run();
    upsertEmbeddingsInTransaction(db, updates.map(u => ({
      sourceTable: u.table,
      sourceId: u.id,
      model: u.model,
      dimensions: u.dimensions,
      embedding: u.blob,
      sourceContent: u.sourceContent,
    })));
    writeEmbeddingMarker(db);
  });
  swap();

  // Rebuild the sqlite-vec index (#148) from the new canonical BLOBs. The BLOBs
  // are the atomic source of truth; the vec index is a derived cache (and
  // self-heals via ensureVecIndexSynced on next startup). No-op when unavailable.
  const indexed = reindexVec(db);

  console.log(`\nDone: ${updates.length} re-embedded, ${total - updates.length} pruned (orphan/too-short).`);
  console.log(`Marker set to ${EMBEDDING_MODEL} (${EMBEDDING_DIMENSIONS}d).`);
  if (isVecAvailable()) {
    console.log(`Vector index rebuilt: ${indexed} entries.`);
  }
}

/**
 * Rebuild the sqlite-vec index (#148) from the canonical embeddings BLOBs.
 * Use after a manual change to the embeddings table, or to recover a dropped
 * index. No-op (with a note) when the sqlite-vec extension is unavailable.
 */
export function runReindex(): void {
  const db = getDb();
  if (!isVecAvailable()) {
    console.log('sqlite-vec extension unavailable — nothing to reindex. Search uses FTS5 + brute-force cosine.');
    return;
  }
  const indexed = reindexVec(db);
  console.log(`Vector index rebuilt: ${indexed} entries.`);
}

type StoredEmbeddingRow = { source_table: string; source_id: number; embedding: Buffer };

/** Score stored vectors against the query, skipping a dimension mismatch instead of throwing. */
function scoreAgainstQuery(
  rows: StoredEmbeddingRow[],
  queryEmbedding: number[],
): Array<{ source_table: string; source_id: number; similarity: number }> {
  const results: Array<{ source_table: string; source_id: number; similarity: number }> = [];
  let skipped = 0;
  for (const row of rows) {
    const embedding = blobToEmbedding(row.embedding);
    if (embedding.length !== queryEmbedding.length) {
      skipped++;
      continue;
    }
    results.push({
      source_table: row.source_table,
      source_id: row.source_id,
      similarity: cosineSimilarity(queryEmbedding, embedding),
    });
  }
  if (skipped > 0) {
    console.error(
      `Warning: skipped ${skipped} stored embedding(s) with a different dimension than the query (${queryEmbedding.length}). Run \`recall embed rebackfill\` to repair.`,
    );
  }
  return results;
}


/**
 * Semantic search using embeddings
 */
export async function runSemanticSearch(query: string, options: { table?: string; limit?: number; showProvenance?: boolean }): Promise<void> {
  const db = getDb();
  const limit = options.limit || 10;

  // Check embedding service
  const serviceStatus = await checkEmbeddingService();
  if (!serviceStatus.available) {
    console.error(`Error: Embedding service not available at ${serviceStatus.url}`);
    process.exit(1);
  }

  console.log(`Searching for: "${query}"\n`);

  // Embed the query
  const queryResult = await embed(query);
  const queryEmbedding = queryResult.embedding;

  // Get all embeddings (for now, brute force - will optimize later)
  const embeddings = db.prepare(`
    SELECT id, source_table, source_id, embedding
    FROM embeddings
    ${embeddingsWhere(db, options.table)}
  `).all() as Array<{ id: number; source_table: string; source_id: number; embedding: Buffer }>;

  if (embeddings.length === 0) {
    console.log('No embeddings found. Run `recall embed --backfill` first.');
    return;
  }

  const results = scoreAgainstQuery(embeddings, queryEmbedding);
  if (results.length === 0) {
    // Every stored vector was a different dimension (#163). Same remediation
    // warning as a partial skip, then the keyword path recall search already uses.
    console.error('Falling back to keyword-only search...\n');
    runSearch(query, {
      table: options.table === 'loa_entries' ? 'loa' : options.table,
      limit,
      showProvenance: options.showProvenance,
    });
    return;
  }

  // Sort by similarity (descending)
  results.sort((a, b) => b.similarity - a.similarity);

  // Display top results
  console.log(`Found ${results.length} embeddings, showing top ${limit} (semantic backend: bruteforce):\n`);

  const metaLabels: Record<string, string> = {
    loa_entries: 'LoA',
    decisions: 'Decision',
    messages: 'Message',
    learnings: 'Learning'
  };

  for (let i = 0; i < Math.min(limit, results.length); i++) {
    const r = results[i];
    const score = (r.similarity * 100).toFixed(1);

    // Resolve content + provenance for every embedded table via the shared
    // resolver (issue #67) instead of ad-hoc per-table SELECTs. The provenance
    // tag follows the same display contract as recall search (issue #75).
    const { content, provenance } = vectorRowContentProvenance(r.source_table, r.source_id);
    const meta = metaLabels[r.source_table] ? `[${metaLabels[r.source_table]} #${r.source_id}]` : '';
    const preview = content.slice(0, 80).replace(/\n/g, ' ');
    const provenanceTag = formatProvenanceTag(provenance, options.showProvenance);

    console.log(`${score}% ${meta} ${preview}...${provenanceTag}`);
  }
}

/**
 * Show embedding stats
 */
export function runEmbedStats(): void {
  const db = getDb();

  console.log('Embedding Statistics');
  console.log('====================\n');

  // Count by table
  const stats = db.prepare(`
    SELECT source_table, COUNT(*) as count, model
    FROM embeddings
    GROUP BY source_table, model
  `).all() as Array<{ source_table: string; count: number; model: string }>;

  if (stats.length === 0) {
    console.log('No embeddings yet. Run `recall embed --backfill --table loa` to start.');
    return;
  }

  for (const s of stats) {
    console.log(`${s.source_table}: ${s.count} (${s.model})`);
  }

  // Total
  const total = stats.reduce((sum, s) => sum + s.count, 0);
  console.log(`\nTotal: ${total} embeddings`);

  // Storage size
  const sizeResult = db.prepare(`
    SELECT SUM(LENGTH(embedding)) as bytes FROM embeddings
  `).get() as { bytes: number };

  if (sizeResult.bytes) {
    const mb = (sizeResult.bytes / 1024 / 1024).toFixed(2);
    console.log(`Storage: ${mb} MB`);
  }
}

/**
 * Hybrid search combining FTS5 keywords + vector semantics with RRF fusion
 */
export async function runHybridSearch(query: string, options: { table?: string; limit?: number; showProvenance?: boolean }): Promise<void> {
  const db = getDb();
  const limit = options.limit || 10;

  // Check embedding service
  const serviceStatus = await checkEmbeddingService();
  if (!serviceStatus.available) {
    console.error(`Error: Embedding service not available at ${serviceStatus.url}`);
    console.error('Falling back to keyword-only search...\n');
    // Fall back to FTS5 only
    const { results: ftsResults, closest } = searchClosest(query, { table: options.table === 'loa_entries' ? 'loa' : options.table, limit });
    console.log(`Keyword search results (${ftsResults.length}) ${formatHybridModeNote(false, 'none', closest)}:\n`);
    for (const r of ftsResults) {
      const provenanceTag = formatProvenanceTag(r.provenance, options.showProvenance);
      console.log(`[${r.table} #${r.id}] ${r.content?.slice(0, 80)}...${provenanceTag}`);
    }
    return;
  }

  console.log(`Hybrid search for: "${query}"\n`);
  console.log('Running keyword search (FTS5)...');

  // 1. FTS5 keyword search
  const ftsTable = options.table === 'loa_entries' ? 'loa' : options.table;
  const { results: ftsResults, closest } = searchClosest(query, { table: ftsTable, limit: limit * 2 }); // Get more for fusion

  console.log(`  Found ${ftsResults.length} ${closest ? 'partial ' : ''}keyword matches`);

  // 2. Semantic search
  console.log('Running semantic search (embeddings)...');

  const queryResult = await embed(query);
  const queryEmbedding = queryResult.embedding;

  // Get embeddings from database
  const embeddings = db.prepare(`
    SELECT id, source_table, source_id, embedding
    FROM embeddings
    ${embeddingsWhere(db, options.table)}
  `).all() as Array<{ id: number; source_table: string; source_id: number; embedding: Buffer }>;

  const semanticResults = scoreAgainstQuery(embeddings, queryEmbedding);

  // Sort by similarity (descending)
  semanticResults.sort((a, b) => b.similarity - a.similarity);
  const topSemantic = semanticResults.slice(0, limit * 2);

  console.log(`  Found ${embeddings.length} embeddings, top ${topSemantic.length} by similarity\n`);

  // 3. Apply Reciprocal Rank Fusion
  console.log('Applying Reciprocal Rank Fusion (RRF)...\n');

  // Convert to common format for RRF: "table:id"
  const ftsRanked = ftsResults.map(r => ({
    id: `${r.table === 'loa' ? 'loa_entries' : r.table}:${r.id}`,
    score: r.rank
  }));

  const semanticRanked = topSemantic.map(r => ({
    id: `${r.source_table}:${r.source_id}`,
    score: r.similarity
  }));

  // Apply RRF
  const fusedScores = reciprocalRankFusion([ftsRanked, semanticRanked]);

  // Sort by fused score (descending)
  const sortedResults = Array.from(fusedScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);

  // Display results with source indicators
  const partialNote = closest ? '; no record has every word, so keyword matches are partial' : '';
  console.log(`Top ${sortedResults.length} hybrid results (semantic backend: bruteforce${partialNote}):\n`);
  console.log('Score   | Source      | Preview');
  console.log('--------|-------------|' + '-'.repeat(60));

  for (const [key, score] of sortedResults) {
    const [table, idStr] = key.split(':');
    const id = parseInt(idStr, 10);

    // Check which lists this result appeared in
    const inFts = ftsRanked.some(r => r.id === key);
    const inSemantic = semanticRanked.some(r => r.id === key);
    const sourceIndicator = inFts && inSemantic ? 'FTS+VEC' : inFts ? 'FTS   ' : 'VEC   ';

    // Resolve preview + meta + provenance via the shared resolver (issue #67,
    // #119): one source of the per-table column mapping for all five hybrid
    // tables (the four embeddable ones plus FTS-fused breadcrumbs), so a
    // provenance column can't be silently dropped here. Covered by the resolver
    // tests plus the hybrid vec-branch test.
    const { preview, meta, provenance } = vectorRowContentProvenance(table, id);

    const provenanceTag = formatProvenanceTag(provenance, options.showProvenance);
    const scoreStr = (score * 100).toFixed(2).padStart(6);
    console.log(`${scoreStr}% | ${sourceIndicator} | [${meta}] ${preview}...${provenanceTag}`);
  }

  // Summary stats
  const bothCount = sortedResults.filter(([key]) => {
    return ftsRanked.some(r => r.id === key) && semanticRanked.some(r => r.id === key);
  }).length;

  console.log(`\n--- Fusion Summary ---`);
  console.log(`Results in both FTS + Vector: ${bothCount}`);
  console.log(`FTS5-only contributions: ${sortedResults.filter(([key]) => ftsRanked.some(r => r.id === key) && !semanticRanked.some(r => r.id === key)).length}`);
  console.log(`Vector-only contributions: ${sortedResults.filter(([key]) => !ftsRanked.some(r => r.id === key) && semanticRanked.some(r => r.id === key)).length}`);
}
