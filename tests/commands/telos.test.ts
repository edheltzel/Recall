import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { runTelosAdd, runTelosUpdate, runTelosList, runImportTelos } from '../../src/commands/import-telos.js';
import { getDb } from '../../src/db/connection.js';
import { setupTestDb, teardownTestDb } from '../helpers/setup';

describe('recall telos writer', () => {
  const log = console.log;
  const err = console.error;
  let out: string[];
  let errs: string[];

  beforeEach(() => {
    setupTestDb();
    out = [];
    errs = [];
    process.exitCode = 0;
    console.log = (m?: unknown) => { out.push(String(m ?? '')); };
    console.error = (m?: unknown) => { errs.push(String(m ?? '')); };
  });

  afterEach(() => {
    console.log = log;
    console.error = err;
    process.exitCode = 0;
    teardownTestDb();
  });

  const rows = () => getDb().prepare('SELECT code, type, title, content FROM telos ORDER BY code').all();

  test('add assigns the next free code per type and stores the content', () => {
    runTelosAdd('goal', 'Ship 1.0', { content: 'Ship Recall 1.0 this year' });
    runTelosAdd('goal', 'Write more');
    runTelosAdd('mission', 'Help agents remember');
    expect(rows()).toEqual([
      { code: 'G0', type: 'goal', title: 'Ship 1.0', content: 'Ship Recall 1.0 this year' },
      { code: 'G1', type: 'goal', title: 'Write more', content: 'Write more' },
      { code: 'M0', type: 'mission', title: 'Help agents remember', content: 'Help agents remember' },
    ]);
  });

  test('add never overwrites an existing code', () => {
    runTelosAdd('goal', 'Original', { code: 'G0' });
    runTelosAdd('goal', 'Replacement', { code: 'g0' });
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('already exists');
    expect(rows()).toEqual([{ code: 'G0', type: 'goal', title: 'Original', content: 'Original' }]);
  });

  test('add rejects an unknown type', () => {
    runTelosAdd('dream', 'x');
    expect(process.exitCode).toBe(1);
    expect(rows()).toEqual([]);
  });

  test('update changes only the fields passed', () => {
    runTelosAdd('goal', 'Ship 1.0', { content: 'old text' });
    runTelosUpdate('g0', { content: 'new text' });
    expect(rows()).toEqual([{ code: 'G0', type: 'goal', title: 'Ship 1.0', content: 'new text' }]);
  });

  test('update of a missing code or with no fields fails without writing', () => {
    runTelosUpdate('G9', { title: 'x' });
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    runTelosAdd('goal', 'Keep');
    runTelosUpdate('G0', {});
    expect(process.exitCode).toBe(1);
    expect(rows()).toEqual([{ code: 'G0', type: 'goal', title: 'Keep', content: 'Keep' }]);
  });

  test('list --json is the interview entry point: [] when empty, records after add', () => {
    runTelosList({ json: true });
    expect(JSON.parse(out[0])).toEqual([]);
    runTelosAdd('challenge', 'Too little time');
    out = [];
    runTelosList({ json: true });
    const [rec] = JSON.parse(out[0]);
    expect(Object.keys(rec).sort()).toEqual(['category', 'code', 'content', 'created_at', 'title', 'type', 'updated_at']);
    expect(rec).toMatchObject({ code: 'C0', type: 'challenge', title: 'Too little time' });
  });

  test('import requires --dir and never defaults to PAI or LifeOS paths', () => {
    runImportTelos({ yes: true });
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('--dir');
    expect(rows()).toEqual([]);
  });

  test('import --dir adds new codes and keeps existing ones unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'telos-'));
    writeFileSync(join(dir, 'GOALS.md'), '# My goals\nfrom file');
    writeFileSync(join(dir, 'MISSION.md'), '# My mission\nfrom file');
    runTelosAdd('goal', 'Kept goal', { code: 'GOALS' });
    runImportTelos({ dir, yes: true });
    expect(rows()).toEqual([
      { code: 'GOALS', type: 'goal', title: 'Kept goal', content: 'Kept goal' },
      { code: 'MISSION', type: 'mission', title: 'My mission', content: '# My mission\nfrom file' },
    ]);
  });

  test('add and update scrub secret-like text before it is stored', () => {
    const key = 'sk-ant-api03-' + 'A'.repeat(40);
    runTelosAdd('goal', 'Rotate keys', { content: `old key ${key}` });
    runTelosUpdate('G0', { title: `new ${key}` });
    const all = JSON.stringify(rows());
    expect(all).not.toContain(key);
    expect(errs.join('\n')).toContain('Redacted');
  });

  test('list --json returns every row of the requested type, not the first 50 overall', () => {
    for (let i = 0; i < 55; i++) runTelosAdd('challenge', `c${i}`);
    runTelosAdd('goal', 'Only goal');
    out = [];
    runTelosList({ json: true, type: 'goal' });
    expect(JSON.parse(out[0]).map((r: { code: string }) => r.code)).toEqual(['G0']);
    out = [];
    runTelosList({ json: true });
    expect(JSON.parse(out[0])).toHaveLength(56);
  });

  test('import refuses two files that map to the same code and writes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'telos-'));
    writeFileSync(join(dir, 'MISSION.md'), '# A');
    writeFileSync(join(dir, 'mission.md'), '# B');
    if (readdirSync(dir).length < 2) return;
    runImportTelos({ dir, yes: true });
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('Two files map to TELOS code MISSION');
    expect(rows()).toEqual([]);
  });

  test('import scrubs and reports secret-like text from markdown', () => {
    const key = 'sk-ant-api03-' + 'B'.repeat(40);
    const dir = mkdtempSync(join(tmpdir(), 'telos-'));
    writeFileSync(join(dir, 'GOALS.md'), `# Goals ${key}\nbody`);
    runImportTelos({ dir, yes: true });
    expect(JSON.stringify(rows())).not.toContain(key);
    expect(errs.join('\n')).toContain('Redacted');
  });

  test('list rejects a bad --limit instead of crashing', () => {
    runTelosList({ limit: Number.NaN });
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('--limit');
  });
});
