import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { spawnSync } from 'child_process';

const root = resolve(import.meta.dir, '../..');
const cli = join(root, 'src/index.ts');
let temp: string;
let env: NodeJS.ProcessEnv;

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' });
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'recall-telos-export-'));
  env = { ...process.env, RECALL_DB_PATH: join(temp, 'recall.db'), RECALL_HOME: join(temp, 'home'), RECALL_SKIP_LEGACY_DATA_MIGRATIONS: '1' };
  expect(run('init').status).toBe(0);
  const db = new Database(env.RECALL_DB_PATH!);
  db.prepare("INSERT INTO telos (code, type, title, content) VALUES ('M0', 'mission', 'Help agents remember', 'Durable memory')").run();
  db.prepare("INSERT INTO telos (code, type, category, title, content) VALUES ('G/1', 'goal', 'work', 'Ship', 'Ship it')").run();
  db.prepare("INSERT INTO telos (code, type, title, content) VALUES ('G_1', 'goal', 'Other', 'Distinct')").run();
  db.close();
});

afterEach(() => rmSync(temp, { recursive: true, force: true }));

describe('recall telos export', () => {
  test('first run without a stored folder fails and writes nothing', () => {
    const result = run('telos', 'export');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--dir');
  });

  test('writes one tagged note per entry, reuses the folder, and shares it with learnings export', () => {
    const dir = join(temp, 'Vault');
    const first = run('telos', 'export', '--dir', dir, '--json');
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout).count).toBe(3);
    expect(readdirSync(dir).sort()).toEqual(['recall-telos-G_00002f1.md', 'recall-telos-G_00005f1.md', 'recall-telos-M0.md']);
    const note = readFileSync(join(dir, 'recall-telos-M0.md'), 'utf8');
    expect(note).toContain('tags: [recall, telos]');
    expect(note).toContain('# M0: Help agents remember');
    expect(existsSync(join(dir, 'Recall'))).toBe(false);

    const again = run('telos', 'export', '--json');
    expect(again.status).toBe(0);
    expect(JSON.parse(again.stdout).directory).toBe(dir);
    expect(readdirSync(dir)).toHaveLength(3);

    const learnings = run('learnings', 'export', '--since', '24h', '--json');
    expect(learnings.status).toBe(0);
    expect(JSON.parse(learnings.stdout).directory).toBe(dir);
  });

  test('very long codes get bounded, distinct note names', () => {
    const db = new Database(env.RECALL_DB_PATH!);
    const long = 'X'.repeat(300);
    db.prepare("INSERT INTO telos (code, type, title, content) VALUES (?, 'goal', 'a', 'a')").run(long + 'A');
    db.prepare("INSERT INTO telos (code, type, title, content) VALUES (?, 'goal', 'b', 'b')").run(long + 'B');
    db.close();
    const dir = join(temp, 'Long');
    expect(run('telos', 'export', '--dir', dir).status).toBe(0);
    const names = readdirSync(dir).filter(n => n.startsWith('recall-telos-X'));
    expect(names).toHaveLength(2);
    for (const n of names) expect(n.length).toBeLessThan(120);
    for (const n of names) expect(n).toContain('_h');
  });

  test('codes with different characters never share an encoded name', () => {
    const db = new Database(env.RECALL_DB_PATH!);
    db.prepare("INSERT INTO telos (code, type, title, content) VALUES ('PLAN!0', 'goal', 'a', 'a')").run();
    db.prepare("INSERT INTO telos (code, type, title, content) VALUES ('PLAN\u0210', 'goal', 'b', 'b')").run();
    db.close();
    const dir = join(temp, 'Encoded');
    expect(run('telos', 'export', '--dir', dir).status).toBe(0);
    expect(readdirSync(dir).filter(n => n.startsWith('recall-telos-PLAN'))).toHaveLength(2);
  });

  test('codes that differ only in case are refused instead of sharing a file', () => {
    const db = new Database(env.RECALL_DB_PATH!);
    db.prepare("INSERT INTO telos (code, type, title, content) VALUES ('m0', 'mission', 'lower', 'lower')").run();
    db.close();
    const dir = join(temp, 'Case');
    const result = run('telos', 'export', '--dir', dir);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('same note');
    expect(existsSync(dir)).toBe(false);
  });

  test('dry run writes nothing and does not store the folder', () => {
    const dir = join(temp, 'Preview');
    expect(run('telos', 'export', '--dir', dir, '--dry-run').status).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(run('telos', 'export').status).not.toBe(0);
  });
});
