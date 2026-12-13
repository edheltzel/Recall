import { planEmpryo } from '../../lib/empryo-mcp';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';

test('doctor reports a disabled manual server without enabling it', () => {
  const home = mkdtempSync(join(tmpdir(), 'empryo-cli-'));
  try {
    mkdirSync(join(home, '.empryo'));
    const file = join(home, '.empryo/config.json');
    const raw = JSON.stringify({
      mcpServers: [{ name: 'recall-memory', disabled: true, command: 'custom' }],
    });
    writeFileSync(file, raw);
    const result = spawnSync(process.execPath, ['src/index.ts', 'doctor', '--json', '--fix'], {
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin', RECALL_DB_PATH: join(home, 'fixture.db') },
    });
    expect(result.stdout).toMatch(/Empryo[^}]*disabled/i);
    expect(readFileSync(file, 'utf8')).toBe(raw);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('migration refuses Empryo registrations before moving data or modifying config', () => {
  const home = mkdtempSync(join(tmpdir(), 'empryo-move-'));
  try {
    mkdirSync(join(home, '.empryo'));
    const file = join(home, '.empryo/config.json');
    const db = join(home, 'source.db');
    const dest = join(home, 'destination.db');
    const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin', RECALL_DB_PATH: db };
    const cli = (...args: string[]) => spawnSync(process.execPath, ['src/index.ts', ...args], {env, encoding:'utf8'});
    expect(cli('init').status).toBe(0);
    for (const raw of [
      planEmpryo('{}', 'install', {bun:process.execPath, server:'/bin/recall-mcp', db}).text,
      '{"mcpServers":{"recall-memory":{"command":"custom"}}}',
      '{"mcpServers":[{"name":"recall-memory","disabled":true}]}',
      '{broken',
    ]) {
      writeFileSync(file, raw);
      for (const flags of [['--dry-run'], []]) {
        const result = cli('migrate', '--to', dest, ...flags);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Empryo');
        expect(readFileSync(file, 'utf8')).toBe(raw);
        expect(existsSync(db)).toBe(true);
        expect(existsSync(dest)).toBe(false);
      }
    }
    writeFileSync(file, '{"mcpServers":[{"name":"unrelated"}]}');
    expect(cli('migrate', '--to', dest).status).toBe(0);
  } finally { rmSync(home, {recursive:true,force:true}); }
}, 30000);
