import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { createSession, addDecision, addLearning, addBreadcrumb, createLoaEntry } from '../../src/lib/memory';
import { runStats } from '../../src/commands/stats';
import { runRecent } from '../../src/commands/recent';
import { runShow } from '../../src/commands/show';
import { runBrowse } from '../../src/commands/browse';

const originalLog = console.log;
const originalError = console.error;
const originalExit = process.exit;
let output: string;

function capture() {
  output = '';
  console.log = (msg?: unknown) => { output += `${String(msg ?? '')}\n`; };
  console.error = (msg?: unknown) => { output += `${String(msg ?? '')}\n`; };
}

describe('cli display', () => {
  beforeEach(() => {
    setupTestDb();
    capture();
    process.exit = (() => { throw new Error('exit'); }) as never;
    createSession({ session_id: 'disp-1', started_at: '2026-03-01T00:00:00Z', project: 'demo', summary: 'wired the dashboard' });
    addDecision({ session_id: 'disp-1', decision: 'keep sqlite', reasoning: 'one file', status: 'active', project: 'demo' });
    addLearning({ session_id: 'disp-1', problem: 'bind limit', solution: 'chunk the list', project: 'demo' });
    addBreadcrumb({ session_id: 'disp-1', content: 'user wants a terminal dashboard', importance: 8, project: 'demo' });
    createLoaEntry({ title: 'dashboard notes', fabric_extract: 'a read-only screen over memory', project: 'demo', provenance: 'user_authored' });
  });

  afterEach(() => {
    console.log = originalLog;
    console.error = originalError;
    process.exit = originalExit;
    teardownTestDb();
  });

  test('stats names every record group and the database', () => {
    runStats();
    for (const label of ['sessions', 'messages', 'decisions', 'learnings', 'breadcrumbs', 'loa', 'embeddings', 'total']) {
      expect(output).toContain(label);
    }
    expect(output).toContain('1 active');
    expect(output).not.toContain('\u001b[');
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

  test('recent rejects an unknown table and names the valid ones', () => {
    expect(() => runRecent('nope', {})).toThrow('exit');
    expect(output).toContain('Unknown table: nope');
    expect(output).toContain('sessions, docs, telos');
  });

  test('show prints the full decision', () => {
    runShow('decisions', 1);
    expect(output).toContain('keep sqlite');
    expect(output).toContain('one file');
    expect(output).toContain('active');
  });

  test('browse outside a terminal lists decisions and writes nothing', () => {
    expect(process.stdout.isTTY).toBeFalsy();
    return runBrowse({}).then(() => {
      expect(output).toContain('keep sqlite');
      expect(output).toContain('decisions#');
      expect(output).toContain('not a terminal');
    });
  });
});
