// Opening a search result: the whole record plus the conversation behind it.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { getDb } from '../../src/db/connection';
import { ingestCaptureText } from '../../src/commands/capture';
import { addDecision, addMessage, createLoaEntry, createSession, search, supersedeDecision } from '../../src/lib/memory';
import { showRecord } from '../../src/lib/record-source';

const SESSION = 'session-with-decision';

/** Captured through the production door, so messages sit behind published_messages. */
function captureSession(messages: string[], sessionId = SESSION): void {
  ingestCaptureText({
    contract: 1,
    harness: 'bench',
    event: 'session_end',
    text: '',
    sessionId,
    project: 'demo',
    messages: messages.map((content, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content })),
  });
}

function decide(session_id?: string): number {
  return addDecision({
    decision: 'Run background jobs from a Postgres table',
    reasoning: 'Redis was one more service to operate',
    status: 'active',
    session_id,
  });
}

describe('showRecord', () => {
  beforeEach(() => setupTestDb());
  afterEach(() => teardownTestDb());

  test('finds the passage behind a decision and shows its neighbours in order', () => {
    captureSession([
      'The banner looks wrong on small screens.',
      'Fixed the banner spacing.',
      'Redis fell over again last night. Do we need it?',
      'No. Background jobs can run from a Postgres table, which removes Redis.',
      'Great, go ahead.',
      'Done, and the tests pass.',
      'Now rename the coupon component.',
    ]);
    const { text, source } = showRecord('decisions', decide(SESSION))!;

    expect(source.stored).toBe(7);
    expect(source.messages.map((m) => m.content.slice(0, 5))).toEqual(['Fixed', 'Redis', 'No. B', 'Great', 'Done,']);
    expect(source.messages.find((m) => m.id === source.matchId)!.content).toContain('removes Redis');
    expect(text).toContain('## Why\n\nRedis was one more service to operate');
    expect(text).toContain('not a recorded link');
  });

  test('says so when the session never mentions the decision', () => {
    captureSession(['Rename the coupon component.', 'Renamed it.']);
    const { text, source } = showRecord('decisions', decide(SESSION))!;
    expect(source).toMatchObject({ stored: 2, messages: [], matchId: null });
    expect(text).toContain('No message comes close');
  });

  test('points at the transcript file only while it exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recall-source-'));
    const path = join(dir, 'session.jsonl');
    try {
      writeFileSync(path, 'private transcript text');
      createSession({ session_id: SESSION, started_at: '2026-01-01T00:00:00Z' });
      getDb().prepare('INSERT INTO extraction_sessions (session_id, project, timestamp, summary, conversation_path) VALUES (?, ?, ?, ?, ?)')
        .run(SESSION, 'demo', '2026-01-01', 'summary', path);
      const id = decide(SESSION);

      const shown = showRecord('decisions', id)!;
      expect(shown.text).toContain(path);
      expect(shown.text).not.toContain('private transcript text');

      rmSync(path);
      expect(showRecord('decisions', id)!.source.transcriptPath).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a record added by hand reports that it has no session', () => {
    expect(showRecord('decisions', decide())!.sourceText).toStartWith('None recorded.');
  });

  test('a superseded decision is shown as superseded', () => {
    const id = decide();
    supersedeDecision(id);
    expect(showRecord('decisions', id)!.text).toContain('**Status:** superseded');
  });

  test('a message result opens at that message', () => {
    captureSession(['First question here', 'First answer here', 'Ask about wombats', 'Wombat answer']);
    const hit = search('wombats', { table: 'messages' })[0];
    const { source } = showRecord('messages', hit.id)!;
    expect(source.matchId).toBe(hit.id);
    expect(source.messages).toHaveLength(4);
  });

  test('a long message result is shown whole', () => {
    captureSession([`${'padding '.repeat(500)}the wombat ruling`]);
    const hit = search('wombat', { table: 'messages' })[0];
    expect(showRecord('messages', hit.id)!.text).toContain('the wombat ruling');
  });

  test('a captured LoA entry opens with its own messages', () => {
    captureSession(['Should we keep the wombat cache?', 'Yes, keep the wombat cache for now.']);
    const { id } = getDb().prepare('SELECT id FROM loa_entries').get() as { id: number };
    expect(showRecord('loa', id)!.source.stored).toBe(2);
  });

  test('an LoA entry that records only its session finds the stored messages', () => {
    captureSession(['Should we keep the wombat cache?', 'Yes, keep the wombat cache for now.']);
    const loa = { title: 'Wombat cache', fabric_extract: 'Keep the wombat cache.', session_id: SESSION };
    const { source } = showRecord('loa', createLoaEntry(loa))!;
    expect(source.stored).toBe(2);
    expect(source.matchId).not.toBeNull();
  });

  test('a long passage is cut around the matching words', () => {
    captureSession([`${'padding '.repeat(500)}Background jobs run from a Postgres table. ${'tail '.repeat(500)}`]);
    const { sourceText } = showRecord('decisions', decide(SESSION))!;
    expect(sourceText).toContain('Background jobs run from a Postgres table.');
    expect(sourceText.length).toBeLessThan(1600);
  });

  test('short words count, filler words do not', () => {
    captureSession(['What should we do about it?', 'use bun']);
    const id = addDecision({ decision: 'Use bun', status: 'active', session_id: SESSION });
    const { source } = showRecord('decisions', id)!;
    expect(source.messages.find((m) => m.id === source.matchId)!.content).toBe('use bun');
  });

  test("an LoA entry with no session never shows messages that may be another session's", () => {
    const at = '2026-01-01T00:00:00Z';
    createSession({ session_id: 'other', started_at: at });
    const message = addMessage({ session_id: 'other', timestamp: at, role: 'user', content: 'postgres backups secret' });
    const id = createLoaEntry({
      title: 'postgres backups',
      fabric_extract: 'postgres backups',
      message_range_start: message,
      message_range_end: message,
    });
    const { text, source } = showRecord('loa', id)!;
    expect(source.stored).toBe(0);
    expect(text).not.toContain('secret');
  });

  test('a missing record returns undefined', () => {
    expect(showRecord('learnings', 999)).toBeUndefined();
  });
});
