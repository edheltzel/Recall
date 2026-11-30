import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join, resolve, relative } from 'path';
import { spawnSync } from 'child_process';

const root = resolve(import.meta.dir, '../..');
const cli = process.env.RECALL_EXPORT_TEST_CLI ? resolve(root, process.env.RECALL_EXPORT_TEST_CLI) : join(root, 'src/index.ts');
const productionDb = process.env.RECALL_DB_PATH ?? join(homedir(), '.agents/Recall/recall.db');
let temp: string;
let db: Database;
let env: NodeJS.ProcessEnv;
let originalStat: ReturnType<typeof statSync> | undefined;

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, 'learnings', 'export', ...args], { cwd: root, env, encoding: 'utf8' });
}

function seed(hours: number, problem = 'A problem'): number {
  return Number(db.prepare(`INSERT INTO learnings (created_at, project, problem, solution, prevention, confidence, importance)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    new Date(Date.now() - hours * 3_600_000).toISOString(), 'vault: "demo"\nnext', problem,
    'A solution', 'A prevention', 'high', 8,
  ).lastInsertRowid);
}

beforeEach(() => {
  originalStat = existsSync(productionDb) ? statSync(productionDb) : undefined;
  temp = mkdtempSync(join(tmpdir(), 'recall-learnings-export-'));
  env = { ...process.env, RECALL_DB_PATH: join(temp, 'recall.db'), RECALL_HOME: join(temp, 'home'), RECALL_SKIP_LEGACY_DATA_MIGRATIONS: '1' };
  console.info(`Isolated learnings export: RECALL_DB_PATH=${env.RECALL_DB_PATH} RECALL_HOME=${env.RECALL_HOME}`);
  const init = spawnSync(process.execPath, [cli, 'init'], { cwd: root, env, encoding: 'utf8' });
  expect(init.status).toBe(0);
  db = new Database(env.RECALL_DB_PATH!);
});

afterEach(() => {
  db?.close();
  rmSync(temp, { recursive: true, force: true });
  if (originalStat) {
    const current = statSync(productionDb);
    expect([current.size, current.mtimeMs]).toEqual([originalStat.size, originalStat.mtimeMs]);
  } else {
    expect(existsSync(productionDb)).toBe(false);
  }
});

describe('recall learnings export', () => {
  test.each(['24h', '48h', '72h', '1w', '2d', '3h'])('exports only learnings inside %s, including SQLite timestamps', (since) => {
    const inside = seed(1);
    seed(24 * 10);
    seed(-24);
    db.prepare("INSERT INTO learnings (created_at, problem) VALUES (datetime('now', '-1 hour'), 'SQLite timestamp')").run();
    db.prepare("INSERT INTO decisions (decision) VALUES ('Not a learning')").run();
    const dir = join(temp, 'Learning');
    const result = run('--since', since, '--dir', dir, '--json');
    expect(result.status).toBe(0);
    const manifest = JSON.parse(result.stdout);
    expect(manifest.count).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([`recall-learning-${inside}.md`, 'recall-learning-4.md']);
    const note = readFileSync(join(dir, `recall-learning-${inside}.md`), 'utf8');
    expect(note).toContain('tags: [recall]');
    expect(note).toContain(`id: ${inside}`);
    expect(note).toContain('confidence: "high"');
    expect(note).toContain('importance: 8');
    expect(note).toContain(`project: ${JSON.stringify('vault: "demo"\nnext')}`);
    expect(note).toContain('A solution');
    expect(note).toContain('A prevention');
    expect(existsSync(join(dir, 'Recall'))).toBe(false);
  });

  test.each([undefined, 'all', '0h', '-1d', '1y', '1.5h', '999999999999999999999d'])('rejects missing or invalid window %s without exporting full history', (since) => {
    seed(1);
    const args = ['--dir', join(temp, 'Learning')];
    if (since !== undefined) args.push('--since', since);
    const result = run(...args);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--since');
    expect(existsSync(join(temp, 'Learning'))).toBe(false);
  });

  test.each([['24h', 1], ['48h', 2], ['72h', 3], ['1w', 4]] as const)('applies the distinct %s cutoff', (since, count) => {
    for (const hours of [1, 30, 60, 144]) seed(hours);
    const result = run('--since', since, '--dir', join(temp, 'Learning'), '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).count).toBe(count);
  });

  test('first run requires --dir, persists an absolute path, reuses it, and allows changing it', () => {
    seed(1);
    expect(run('--since', '24h').stderr).toContain('--dir');
    const chosen = join(temp, 'Learning');
    expect(run('--since', '24h', '--dir', chosen).status).toBe(0);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'learnings_output_dir'").get()).toEqual({ value: chosen });
    expect(run('--since', '24h', '--json').status).toBe(0);
    const next = join(temp, 'Other');
    expect(run('--since', '24h', '--dir', next).status).toBe(0);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'learnings_output_dir'").get()).toEqual({ value: next });
  });

  test('relative paths are stored absolute and reruns atomically overwrite the stable note', () => {
    const id = seed(1);
    const dir = join(temp, 'Learning');
    expect(run('--since', '24h', '--dir', relative(root, dir)).status).toBe(0);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'learnings_output_dir'").get()).toEqual({ value: dir });
    db.prepare('UPDATE learnings SET solution = ? WHERE id = ?').run('Updated solution', id);
    expect(run('--since', '24h').status).toBe(0);
    expect(readdirSync(dir)).toEqual([`recall-learning-${id}.md`]);
    expect(readFileSync(join(dir, `recall-learning-${id}.md`), 'utf8')).toContain('Updated solution');
  });

  test('never replaces a note it did not write, including one from another Recall database', () => {
    const id = seed(1);
    const dir = join(temp, 'Learning');
    mkdirSync(dir);
    const note = join(dir, `recall-learning-${id}.md`);
    writeFileSync(note, '# my own note');
    const refused = run('--since', '24h', '--dir', dir);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('not written for this record by this Recall database');
    expect(readFileSync(note, 'utf8')).toBe('# my own note');

    rmSync(note);
    expect(run('--since', '24h').status).not.toBe(0);
    expect(run('--since', '24h', '--dir', dir).status).toBe(0);
    const ours = readFileSync(note, 'utf8');
    const otherEnv = { ...env, RECALL_DB_PATH: join(temp, 'other.db') };
    expect(spawnSync(process.execPath, [cli, 'init'], { cwd: root, env: otherEnv }).status).toBe(0);
    const other = new Database(otherEnv.RECALL_DB_PATH!);
    other.prepare("INSERT INTO learnings (created_at, problem) VALUES (?, 'Other db')").run(new Date().toISOString());
    other.close();
    const clash = spawnSync(process.execPath, [cli, 'learnings', 'export', '--since', '24h', '--dir', dir], { cwd: root, env: otherEnv, encoding: 'utf8' });
    expect(clash.status).not.toBe(0);
    expect(readFileSync(note, 'utf8')).toBe(ours);

    const moved = join(temp, 'moved.db');
    db.exec(`VACUUM INTO '${moved}'`);
    db.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(env.RECALL_DB_PATH! + suffix, { force: true });
    const movedEnv = { ...env, RECALL_DB_PATH: moved };
    expect(spawnSync(process.execPath, [cli, 'learnings', 'export', '--since', '24h'], { cwd: root, env: movedEnv }).status).toBe(0);
    expect(spawnSync(process.execPath, [cli, 'init'], { cwd: root, env }).status).toBe(0);
    db = new Database(env.RECALL_DB_PATH!);
    db.prepare("INSERT INTO learnings (created_at, problem) VALUES (?, 'Fresh db at old path')").run(new Date().toISOString());
    expect(run('--since', '24h', '--dir', dir).status).not.toBe(0);
    expect(readFileSync(note, 'utf8')).not.toContain('Fresh db at old path');
  });

  test('a restored backup that reuses a row id cannot replace the newer note', () => {
    const dir = join(temp, 'Learning');
    seed(2, 'First');
    const second = seed(1, 'Newer learning');
    expect(run('--since', '24h', '--dir', dir).status).toBe(0);
    const note = join(dir, `recall-learning-${second}.md`);
    const before = readFileSync(note, 'utf8');
    const createdAt = (db.prepare('SELECT created_at FROM learnings WHERE id = ?').get(second) as { created_at: string } | null)?.created_at ?? new Date().toISOString();
    db.prepare('DELETE FROM learnings WHERE id = ?').run(second);
    db.prepare('INSERT INTO learnings (id, created_at, problem) VALUES (?, ?, ?)').run(second, createdAt, 'Restored different learning');
    expect(run('--since', '24h').status).not.toBe(0);
    expect(readFileSync(note, 'utf8')).toBe(before);
  });

  test('concurrent first exports share one owner id', async () => {
    seed(1);
    const runs = ['A', 'B', 'C'].map(name => Bun.spawn([process.execPath, cli, 'learnings', 'export', '--since', '24h', '--dir', join(temp, name)], { cwd: root, env, stderr: 'pipe' }));
    const codes = await Promise.all(runs.map(p => p.exited));
    expect(codes).toEqual([0, 0, 0]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'export_owner_id'").get()).toEqual({ n: 1 });
  });

  test('dry-run lists paths but does not create notes or change the stored folder', () => {
    seed(1);
    const chosen = join(temp, 'Learning');
    const result = run('--since', '24h', '--dir', chosen, '--dry-run', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ dry_run: true, count: 1, directory: chosen });
    expect(existsSync(chosen)).toBe(false);
    expect(db.prepare('SELECT * FROM settings').all()).toEqual([]);
  });

  test('refuses symlink folders and note symlinks without writing outside the folder', () => {
    const id = seed(1);
    const outside = join(temp, 'outside');
    const dir = join(temp, 'Learning');
    mkdirSync(outside);
    symlinkSync(outside, dir);
    expect(run('--since', '24h', '--dir', dir).status).not.toBe(0);
    expect(readdirSync(outside)).toEqual([]);
    rmSync(dir);
    mkdirSync(dir);
    const victim = join(outside, 'victim.md');
    writeFileSync(victim, 'unchanged');
    symlinkSync(victim, join(dir, `recall-learning-${id}.md`));
    expect(run('--since', '24h', '--dir', dir).status).not.toBe(0);
    expect(readFileSync(victim, 'utf8')).toBe('unchanged');
    expect(lstatSync(join(dir, `recall-learning-${id}.md`)).isSymbolicLink()).toBe(true);
  });

  test('migration creates settings on upgrade, preserving existing learnings', () => {
    const id = seed(1);
    db.exec('DROP TABLE IF EXISTS settings; PRAGMA user_version = 28');
    expect(run('--since', '24h', '--dir', join(temp, 'Learning')).status).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()).toEqual({ name: 'settings' });
    expect(db.prepare('SELECT id FROM learnings').get()).toEqual({ id });
  });
});
