import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { runLoaList, runLoaQuote, runLoaShow } from '../../src/commands/loa';
import { addMessage, createLoaEntry, createSession } from '../../src/lib/memory';
import { setupTestDb, teardownTestDb } from '../helpers/setup';

function capture(run: () => void): string {
  const lines: string[] = [];
  const spy = spyOn(console, 'log').mockImplementation((line?: unknown) => {
    lines.push(String(line));
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return lines.join('\n');
}

let loaId: number;

beforeEach(() => {
  setupTestDb();
  createSession({ session_id: 's1', started_at: '2026-01-01T09:59:00Z', project: 'p1' });
  const first = addMessage({ session_id: 's1', role: 'user', content: 'hello there', timestamp: '2026-01-01T10:00:00Z', project: 'p1' });
  const last = addMessage({ session_id: 's1', role: 'assistant', content: 'general kenobi', timestamp: '2026-01-01T10:00:05Z', project: 'p1' });
  loaId = createLoaEntry({
    title: 'First LoA',
    fabric_extract: 'The extract body',
    message_range_start: first,
    message_range_end: last,
    message_count: 2,
    project: 'p1',
  });
  createLoaEntry({ title: 'Other project', fabric_extract: 'x', project: 'p2', message_count: 0 });
});

afterEach(() => teardownTestDb());

describe('loa --json contract', () => {
  test('list emits an array of summaries without the extract body', () => {
    const rows = JSON.parse(capture(() => runLoaList(10, { json: true })));
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[0]).sort()).toEqual([
      'created_at', 'id', 'message_count', 'message_range_end', 'message_range_start',
      'parent_loa_id', 'project', 'tags', 'title',
    ]);
  });

  test('list filters by project', () => {
    const rows = JSON.parse(capture(() => runLoaList(10, { json: true, project: 'p2' })));
    expect(rows.map((r: { title: string }) => r.title)).toEqual(['Other project']);
  });

  test('list is an empty array, not prose, when there are no entries', () => {
    expect(JSON.parse(capture(() => runLoaList(10, { json: true, project: 'none' })))).toEqual([]);
  });

  test('show adds fabric_extract to the summary', () => {
    const row = JSON.parse(capture(() => runLoaShow(loaId, { json: true })));
    expect(row).toMatchObject({ id: loaId, title: 'First LoA', project: 'p1', message_count: 2, fabric_extract: 'The extract body' });
  });

  test('quote emits the raw messages and prune counts', () => {
    const q = JSON.parse(capture(() => runLoaQuote(loaId, { json: true })));
    expect(q).toMatchObject({ id: loaId, title: 'First LoA', expected: 2, present: 2, pruned: 0 });
    expect(q.messages.map((m: { content: string }) => m.content)).toEqual(['hello there', 'general kenobi']);
    expect(Object.keys(q.messages[0]).sort()).toEqual(['content', 'id', 'role', 'timestamp']);
  });

  test('text output is unchanged without --json', () => {
    expect(capture(() => runLoaList(10))).toContain('Recent 2 LoA entries');
  });
});
