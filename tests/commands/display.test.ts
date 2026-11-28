import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { join } from 'path';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { getDb } from '../../src/db/connection';
import { getStats, createSession, addDecision, addLearning, addBreadcrumb, createLoaEntry } from '../../src/lib/memory';
import { runRecent } from '../../src/commands/recent';
import { runShow } from '../../src/commands/show';
import { frame, handleKey, loadRows, newView } from '../../src/commands/browse';

const CLI = join(import.meta.dir, '../../src/index.ts');
const originalLog = console.log;
const originalError = console.error;
const originalExit = process.exit;
const longReasoning = 'one file to back up, '.repeat(12).trim();
const longExtract = `${'a read-only screen over memory. '.repeat(10)}tail-marker`;
let output: string;

function capture() {
  output = '';
  console.log = (msg?: unknown) => { output += `${String(msg ?? '')}\n`; };
  console.error = (msg?: unknown) => { output += `${String(msg ?? '')}\n`; };
}

function piped(...args: string[]): string {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NO_COLOR') env[k] = v;
  const run = Bun.spawnSync(['bun', CLI, ...args], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  expect(run.exitCode).toBe(0);
  return run.stdout.toString();
}

describe('cli display', () => {
  beforeEach(() => {
    setupTestDb();
    capture();
    process.exit = (() => { throw new Error('exit'); }) as never;
    createSession({ session_id: 'disp-1', started_at: '2026-03-01T00:00:00Z', project: 'demo', summary: 'wired the dashboard' });
    addDecision({ session_id: 'disp-1', decision: 'keep sqlite', reasoning: longReasoning, status: 'active', project: 'demo' });
    addLearning({ session_id: 'disp-1', problem: 'bind limit', solution: 'chunk the list', project: 'demo' });
    addBreadcrumb({ session_id: 'disp-1', content: 'user wants a terminal dashboard', importance: 8, project: 'demo' });
    createLoaEntry({ title: 'dashboard notes', fabric_extract: longExtract, project: 'demo', provenance: 'user_authored' });
  });

  afterEach(() => {
    console.log = originalLog;
    console.error = originalError;
    process.exit = originalExit;
    teardownTestDb();
  });

  test('stats names every record group and prints no ANSI to a pipe', () => {
    const out = piped('stats');
    for (const label of ['sessions', 'messages', 'decisions', 'learnings', 'breadcrumbs', 'loa', 'embeddings', 'total']) {
      expect(out).toContain(label);
    }
    expect(out).toContain('1 active');
    expect(out).not.toContain('\u001b[');
  });

  test('browse to a pipe lists decisions without taking over the screen', () => {
    const out = piped('browse');
    expect(out).toContain('keep sqlite');
    expect(out).toContain('decisions#');
    expect(out).toContain('not a terminal');
    expect(out).not.toContain('\u001b[');
  });

  test('recent all lists each kind, and recent loa is its own table', () => {
    runRecent('all', {});
    for (const section of ['decisions', 'learnings', 'breadcrumbs', 'loa']) expect(output).toContain(section);
    expect(output).toContain('keep sqlite');
    expect(output).toContain('dashboard notes');

    capture();
    runRecent('loa', { limit: 5 });
    expect(output).toContain('dashboard notes');
    expect(output).toContain('1 loa');
  });

  test('recent decisions keeps the full reasoning', () => {
    runRecent('decisions', {});
    expect(output).toContain(longReasoning);
  });

  test('recent rejects an unknown table and names the valid ones', () => {
    expect(() => runRecent('nope', {})).toThrow('exit');
    expect(output).toContain('Unknown table: nope');
    expect(output).toContain('sessions, docs, telos');
  });

  test('recent docs and telos reject --project', () => {
    for (const table of ['docs', 'telos']) {
      capture();
      expect(() => runRecent(table, { project: 'demo' })).toThrow('exit');
      expect(output).toContain(`--project does not apply to ${table}`);
    }
  });

  test('show prints the full decision', () => {
    runShow('decisions', 1);
    expect(output).toContain('keep sqlite');
    expect(output).toContain(longReasoning);
    expect(output).toContain('active');
  });

  test('browse filter mode takes q, j, k and digits as text', () => {
    const view = newView();
    expect(handleKey(view, { name: 'slash', sequence: '/' })).toBe('paint');
    for (const ch of ['j', 'q', 'k', '1']) expect(handleKey(view, { name: ch, sequence: ch })).toBe('reload');
    expect(view.query).toBe('jqk1');
    expect(view.kind).toBe('decisions');
    expect(handleKey(view, { name: 'return', sequence: '\r' })).toBe('paint');
    expect(view.filtering).toBe(false);
    expect(view.query).toBe('jqk1');
    expect(handleKey(view, { name: 'q', sequence: 'q' })).toBe('quit');
  });

  test('a filtered row opens with the same fields as the unfiltered row', () => {
    for (const [kind, query] of [['decisions', 'sqlite'], ['loa', 'dashboard']] as const) {
      const listed = loadRows(kind, '', undefined, 10)[0];
      const filtered = loadRows(kind, query, undefined, 10)[0];
      expect(filtered.detail).toBe(listed.detail);
    }
    expect(loadRows('loa', 'dash', undefined, 10)[0].detail).toContain('tail-marker');
    expect(loadRows('decisions', '"sql', undefined, 10).map((r) => r.id)).toEqual([1]);
    expect(loadRows('decisions', 'AND OR (', undefined, 10)).toEqual([]);
  });

  test('filtering messages leaves the database untouched', () => {
    const db = getDb();
    const before = db.query('SELECT total_changes() AS n').get() as { n: number };
    loadRows('messages', 'dashboard', undefined, 10);
    const after = db.query('SELECT total_changes() AS n').get() as { n: number };
    expect(after.n).toBe(before.n);
  });

  test('a browse frame fits an 80x24 terminal and keeps the cursor visible', () => {
    for (let i = 0; i < 13; i++) addDecision({ session_id: 'disp-1', decision: `decision ${i} ${'x'.repeat(120)}`, reasoning: 'r', status: 'active', project: 'demo' });
    const rows = loadRows('decisions', '', undefined, 200);
    const view = newView();
    const stats = getStats();
    for (const cursor of [0, 5, rows.length - 1]) {
      view.cursor = cursor;
      const lines = frame(stats, view, rows, { columns: 80, rows: 24 }).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split('\n');
      expect(lines.length).toBeLessThanOrEqual(24);
      for (const line of lines) expect(line.length).toBeLessThan(80);
      expect(lines.some((l) => l.startsWith('▸'))).toBe(true);
    }
  });
});
