// recall loa command - Library of Alexandria capture

import { createLoaEntry, createLoaEntryFromMessages, getMessagesSinceLastLoa, getLastLoaEntry, getLoaEntry, getLoaMessages, invalidateRecordEmbedding, replaceLoaMessagePins } from '../lib/memory.js';
import { detectProject } from '../lib/project.js';
import { embed, embeddingToBlob, checkEmbeddingService } from '../lib/embeddings.js';
import { getDb } from '../db/connection.js';
import { formatMessagesForExtraction, runFabricExtract } from '../lib/extraction.js';
import { automaticCurationEnabled } from '../lib/extractor-config.js';
import { spawn } from 'node:child_process';
import type { LoaEntry, Message } from '../types/index.js';
import { exclusiveLoaLock, loadOmpLifecycleMessages, OMP_CURATED_DESCRIPTION, ompCuratedSnapshotBehind, ompSnapshotsMatch, releaseLoaLock } from '../../hosts/omp/loa-protocol.js';

interface LoaOptions {
  continues?: number;
  project?: string;
  tags?: string;
  limit?: number;
  since?: string; // ISO timestamp to start from
  json?: boolean;
}

/**
 * Auto-embed a new LoA entry for semantic search (Phase 3)
 * Runs asynchronously after LoA creation - non-blocking
 */
async function autoEmbedLoaEntry(id: number, title: string, fabricExtract: string, log: (msg: string) => void): Promise<void> {
  try {
    const serviceStatus = await checkEmbeddingService();
    if (!serviceStatus.available) {
      log(`  ⚠ Embedding skipped (service unavailable)`);
      return;
    }

    const content = `${title}\n\n${fabricExtract}`;
    const result = await embed(content);
    const blob = embeddingToBlob(result.embedding);

    const db = getDb();
    db.prepare(`
      INSERT OR REPLACE INTO embeddings (source_table, source_id, model, dimensions, embedding)
      VALUES (?, ?, ?, ?, ?)
    `).run('loa_entries', id, result.model, result.dimensions, blob);

    log(`  ✓ Auto-embedded for semantic search (${result.dimensions}d)`);
  } catch (err) {
    // Non-fatal - LoA is saved, embedding is optional enhancement
    log(`  ⚠ Embedding failed: ${err instanceof Error ? err.message : err}`);
  }
}

export async function runLoa(title: string, options: LoaOptions): Promise<void> {
  const project = options.project || detectProject();
  const log = options.json ? () => {} : (msg: string) => console.log(msg);
  const report = (written: boolean, id: number | null, count: number) => {
    if (options.json) console.log(JSON.stringify({ written, id, project: project || null, message_count: count }));
  };

  // Get messages since last LoA (with optional limit)
  const { messages, startId, endId } = getMessagesSinceLastLoa(options.limit);

  if (messages.length === 0) {
    log('No new messages since last LoA entry.');

    const lastLoa = getLastLoaEntry();
    if (lastLoa) {
      log(`\nLast LoA: #${lastLoa.id} "${lastLoa.title}" (${lastLoa.created_at})`);
    }
    report(false, null, 0);
    return;
  }

  log(`Processing ${messages.length} messages through the fabric Extractor...`);

  // Format messages for Fabric
  const fabricInput = formatMessagesForExtraction(messages);

  // Run Fabric (MANDATORY)
  let fabricExtract: string;
  try {
    fabricExtract = runFabricExtract(fabricInput);
  } catch (err) {
    console.error(`\nError: ${err instanceof Error ? err.message : err}`);
    console.error('\nFabric is MANDATORY for LoA entries. Please ensure fabric is installed and working.');
    process.exit(1);
  }

  // Create LoA entry — Fabric extract_wisdom output is generated from the
  // session messages, so the record is extracted (ADR-0001).
  const id = createLoaEntryFromMessages({
    title,
    description: `Captured ${messages.length} messages`,
    fabric_extract: fabricExtract,
    message_range_start: startId || undefined,
    message_range_end: endId || undefined,
    snapshot_max_message_id: endId,
    parent_loa_id: options.continues,
    project,
    tags: options.tags,
    message_count: messages.length,
    provenance: 'extracted'
  }, messages);

  log(`\n✓ LoA #${id} captured: "${title}"`);
  log(`  Messages: ${messages.length} (IDs ${startId}-${endId})`);
  log(`  Project: ${project || 'N/A'}`);

  // Auto-embed for semantic search (Phase 3)
  await autoEmbedLoaEntry(id, title, fabricExtract, log);

  if (options.continues) {
    const parent = getLoaEntry(options.continues);
    if (parent) {
      log(`  Continues: LoA #${options.continues} "${parent.title}"`);
    }
  }

  log(`\n--- Extract Preview ---`);
  const preview = fabricExtract.slice(0, 500);
  log(preview + (fabricExtract.length > 500 ? '...' : ''));
  report(true, id, messages.length);
}

export function runLoaQuote(loaId: number, json = false): void {
  const loa = getLoaEntry(loaId);

  if (!loa) {
    console.error(`LoA #${loaId} not found`);
    process.exit(1);
  }

  const messages = getLoaMessages(loaId);

  // The id range is fixed at capture, but interior messages can be pruned by
  // `recall age` (#139) — their content survives in the fabric_extract summary.
  // Report what actually still exists rather than asserting the captured count.
  // `present > expected` (cross-session ids in the span, see getLoaMessages)
  // collapses to a plain present-count so the line never claims a fake prune.
  const present = messages.length;
  const expected = loa.message_count ?? present;
  const pruned = Math.max(0, expected - present);

  if (json) {
    console.log(JSON.stringify({
      ...loaRecord(loa),
      messages_present: present,
      messages_pruned: pruned,
      messages: messages.map(m => ({ id: m.id ?? null, role: m.role, timestamp: m.timestamp, content: m.content })),
    }));
    return;
  }

  const countLabel = pruned > 0
    ? `Messages: ${present} of ${expected} present (${pruned} pruned)`
    : `Messages: ${present}`;

  console.log(`LoA #${loaId}: "${loa.title}"`);
  console.log(`Created: ${loa.created_at}`);
  console.log(`${countLabel} (IDs ${loa.message_range_start}-${loa.message_range_end})`);
  console.log(`\n${'='.repeat(60)}\n`);

  for (const m of messages) {
    const time = m.timestamp.split('T')[1]?.slice(0, 8) || '';
    console.log(`[${m.role.toUpperCase()} ${time}]`);
    console.log(m.content);
    console.log('\n---\n');
  }
}

export interface LoaRecord {
  id: number | null;
  title: string;
  project: string | null;
  parent_loa_id: number | null;
  message_count: number;
  message_range_start: number | null;
  message_range_end: number | null;
  tags: string | null;
  created_at: string | null;
  body: string;
}

export function loaRecord(e: LoaEntry): LoaRecord {
  return {
    id: e.id ?? null,
    title: e.title,
    project: e.project ?? null,
    parent_loa_id: e.parent_loa_id ?? null,
    message_count: e.message_count ?? 0,
    message_range_start: e.message_range_start ?? null,
    message_range_end: e.message_range_end ?? null,
    tags: e.tags ?? null,
    created_at: e.created_at ?? null,
    body: e.fabric_extract,
  };
}

export function runLoaShow(loaId: number, json = false): void {
  const loa = getLoaEntry(loaId);

  if (!loa) {
    console.error(`LoA #${loaId} not found`);
    process.exit(1);
  }

  if (json) {
    console.log(JSON.stringify(loaRecord(loa)));
    return;
  }

  console.log('Library of Alexandria Entry');
  console.log('===========================\n');

  console.log(`ID:         ${loa.id}`);
  console.log(`Title:      ${loa.title}`);
  console.log(`Created:    ${loa.created_at}`);
  console.log(`Project:    ${loa.project || 'N/A'}`);
  console.log(`Messages:   ${loa.message_count || 0} (IDs ${loa.message_range_start}-${loa.message_range_end})`);

  if (loa.parent_loa_id) {
    const parent = getLoaEntry(loa.parent_loa_id);
    console.log(`Continues:  LoA #${loa.parent_loa_id}${parent ? ` "${parent.title}"` : ''}`);
  }

  if (loa.tags) {
    console.log(`Tags:       ${loa.tags}`);
  }

  console.log(`\n--- Extract ---\n`);
  console.log(loa.fabric_extract);
}

export function runLoaList(limit: number = 10, json = false): void {
  const { recentLoaEntries } = require('../lib/memory.js');
  const entries: LoaEntry[] = recentLoaEntries(limit);

  if (json) {
    console.log(JSON.stringify(entries.map(loaRecord)));
    return;
  }

  if (entries.length === 0) {
    console.log('No LoA entries yet. Use "recall loa <title>" to create one.');
    return;
  }

  console.log(`Recent ${entries.length} LoA entries:\n`);

  for (const e of entries) {
    const date = e.created_at?.split('T')[0] || 'unknown';
    const projectTag = e.project ? ` [${e.project}]` : '';
    const parentTag = e.parent_loa_id ? ` → #${e.parent_loa_id}` : '';

    console.log(`#${e.id}${projectTag} ${date}${parentTag}`);
    console.log(`  ${e.title}`);
    console.log(`  ${e.message_count || 0} messages`);
    console.log('');
  }
}

const OMP_LOA_ATTEMPTS = 8;

/** Successors are always background work, so they carry `--auto` even after a manual run. */
function requeueOmpLoa(sessionId: string): void {
  const child = spawn('bun', [process.argv[1], 'loa', 'omp-end', '--auto', sessionId], {
    detached: true,
    stdio: 'ignore',
  });
  child.once('error', () => releaseLoaLock(sessionId));
  child.unref();
}

function writeOmpCurated(
  sessionId: string,
  messages: Message[],
  text: string,
): boolean {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!ompSnapshotsMatch(loadOmpLifecycleMessages(db, sessionId), messages)) {
      db.exec('ROLLBACK');
      return false;
    }
    const session = db.prepare('SELECT project FROM sessions WHERE session_id = ?')
      .get(sessionId) as { project: string | null } | undefined;
    const existing = db.prepare(`
      SELECT id, fabric_extract FROM loa_entries WHERE session_id = ? AND description = ?
      ORDER BY id DESC LIMIT 1
    `).get(sessionId, OMP_CURATED_DESCRIPTION) as { id: number; fabric_extract: string } | undefined;
    const highWater = messages.reduce((max, message) => Math.max(max, message.id!), 0);
    let loaId: number;
    if (!existing) {
      loaId = createLoaEntry({
        title: `Omp session ${sessionId}`,
        description: OMP_CURATED_DESCRIPTION,
        fabric_extract: text,
        snapshot_max_message_id: highWater,
        session_id: sessionId,
        project: session?.project || undefined,
        tags: 'curated,omp',
        message_count: messages.length,
        provenance: 'extracted',
      });
    } else {
      loaId = existing.id;
      db.prepare(`
        UPDATE loa_entries
        SET fabric_extract = ?, message_count = ?, snapshot_max_message_id = ?
        WHERE id = ?
      `).run(text, messages.length, highWater, existing.id);
      if (existing.fabric_extract !== text) invalidateRecordEmbedding(db, 'loa_entries', existing.id);
    }
    replaceLoaMessagePins(loaId, messages, db);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw error;
  }
}

export async function runLoaOmpEnd(
  sessionId: string,
  deps: {
    /** Background run: needs the config opt-in. A manual `recall loa omp-end` does not. */
    auto?: boolean;
    extract?: typeof runFabricExtract;
    afterLoad?: () => void;
    beforeWrite?: () => void;
    afterWrite?: () => void;
  } = {},
): Promise<number> {
  const extract = deps.extract ?? runFabricExtract;
  let handoff = false;
  let hooked = false;
  let completed = false;
  try {
    for (let attempt = 0; attempt < OMP_LOA_ATTEMPTS; attempt++) {
      // Every retry and successor passes here, so turning it off stops a running worker.
      if (deps.auto && !automaticCurationEnabled()) return 0;
      const messages = loadOmpLifecycleMessages(getDb(), sessionId) as Message[];
      if (messages.length === 0) {
        completed = true;
        return 0;
      }
      if (attempt === 0) deps.afterLoad?.();
      let text: string;
      try {
        text = extract(formatMessagesForExtraction(messages));
      } catch {
        return 0;
      }
      if (!ompSnapshotsMatch(loadOmpLifecycleMessages(getDb(), sessionId), messages)) continue;
      if (!hooked) {
        hooked = true;
        deps.beforeWrite?.();
        if (!ompSnapshotsMatch(loadOmpLifecycleMessages(getDb(), sessionId), messages)) continue;
      }
      if (writeOmpCurated(sessionId, messages, text)) {
        completed = true;
        deps.afterWrite?.();
        return 0;
      }
    }
    requeueOmpLoa(sessionId);
    handoff = true;
    return 0;
  } finally {
    if (!handoff) {
      releaseLoaLock(sessionId);
      if (completed && ompCuratedSnapshotBehind(getDb(), sessionId) && exclusiveLoaLock(sessionId)) {
        try {
          requeueOmpLoa(sessionId);
        } catch (error) {
          releaseLoaLock(sessionId);
          throw error;
        }
      }
    }
  }
}
