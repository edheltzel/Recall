import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { runLoaList, runLoaShow, runLoaQuote } from '../../src/commands/loa.js';
import { runSearch } from '../../src/commands/search.js';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { createSession, addMessage, createLoaEntry } from '../../src/lib/memory';

const LOA_KEYS = ['body', 'created_at', 'id', 'message_count', 'message_range_end', 'message_range_start', 'parent_loa_id', 'project', 'tags', 'title'];

describe('--json contract (docs/tui-contract.md)', () => {
  const originalLog = console.log;
  let lines: string[];
  let loaId: number;

  beforeEach(() => {
    setupTestDb();
    lines = [];
    createSession({ session_id: 'json-1', started_at: '2026-01-01T00:00:00Z', project: 'demo' });
    const a = addMessage({ session_id: 'json-1', timestamp: '2026-01-01T00:00:01Z', role: 'user', content: 'zanzibar question' });
    const b = addMessage({ session_id: 'json-1', timestamp: '2026-01-01T00:00:02Z', role: 'assistant', content: 'zanzibar answer' });
    loaId = createLoaEntry({
      title: 'Json LoA',
      fabric_extract: 'zanzibar extract body',
      message_range_start: a,
      message_range_end: b,
      session_id: 'json-1',
      project: 'demo',
      tags: 'a,b',
      message_count: 2,
    });
    console.log = (msg?: unknown) => { lines.push(String(msg ?? '')); };
  });

  afterEach(() => {
    console.log = originalLog;
    teardownTestDb();
  });

  test('loa list --json emits one JSON array with the stable key set', () => {
    runLoaList(10, true);
    expect(lines).toHaveLength(1);
    const rows = JSON.parse(lines[0]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(LOA_KEYS);
    expect(rows[0]).toMatchObject({ id: loaId, title: 'Json LoA', project: 'demo', message_count: 2, body: 'zanzibar extract body' });
  });

  test('loa list --json on an empty store is []', () => {
    teardownTestDb();
    setupTestDb();
    runLoaList(10, true);
    expect(JSON.parse(lines[0])).toEqual([]);
  });

  test('loa show --json emits the same record shape', () => {
    runLoaShow(loaId, true);
    const rec = JSON.parse(lines[0]);
    expect(Object.keys(rec).sort()).toEqual(LOA_KEYS);
    expect(rec.id).toBe(loaId);
  });

  test('loa quote --json adds messages and prune counts', () => {
    runLoaQuote(loaId, true);
    const rec = JSON.parse(lines[0]);
    expect(Object.keys(rec).sort()).toEqual([...LOA_KEYS, 'messages', 'messages_present', 'messages_pruned'].sort());
    expect(rec.messages_present).toBe(2);
    expect(rec.messages_pruned).toBe(0);
    expect(rec.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(Object.keys(rec.messages[0]).sort()).toEqual(['content', 'id', 'role', 'timestamp']);
  });

  test('search --json emits an array with the stable key set, [] when empty', () => {
    runSearch('zanzibar', { json: true });
    const rows = JSON.parse(lines[0]);
    expect(rows.length).toBeGreaterThan(0);
    expect(Object.keys(rows[0]).sort()).toEqual(['content', 'created_at', 'id', 'project', 'provenance', 'table']);
    lines.length = 0;
    runSearch('nonexistentqqq', { json: true });
    expect(JSON.parse(lines[0])).toEqual([]);
  });
});
