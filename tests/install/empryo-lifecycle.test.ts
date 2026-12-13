import { inspectEmpryo, planEmpryo } from '../../lib/empryo-mcp';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';

let home: string, config: string, root: string, skill: string, source: string;
function shell(cmd: string) {
  return execFileSync('bash', ['-ec', 'source lib/install-lib.sh; ' + cmd], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      HOME: home,
      RECALL_NO_GUM: '1',
      RECALL_INSTALL_LOG: join(home, 'install.log'),
      RECALL_DIR: root,
      CLAUDE_DIR: join(home, '.claude'),
      RECALL_REPO_DIR: process.cwd(),
      PATH: home + '/bin:/usr/bin:/bin',
    },
  });
}
const install = 'recall_install_empryo_platform install';
const update = 'recall_install_empryo_platform update';
const remove = 'recall_uninstall_empryo_platform';
const read = () => readFileSync(config, 'utf8');
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'empryo-'));
  config = join(home, '.empryo/config.json');
  root = join(home, '.agents/Recall');
  skill = join(home, '.empryo/skills/do-recall-test/SKILL.md');
  source = join(root, 'shared/skills/do-recall-test/SKILL.md');
  for (const dir of ['bin', '.empryo', '.claude', '.agents/Recall/shared/skills/do-recall-test'])
    mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(source, 'fixture');
  for (const cmd of ['bun', 'recall', 'recall-mcp', 'empryo'])
    symlinkSync(process.execPath, join(home, 'bin', cmd));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('detect and enroll once; uninstall after CLI removal', () => {
  expect(shell('recall_detect_platforms')).toContain('Detected: Empryo');
  shell(update);
  expect(existsSync(config)).toBe(false);
  shell(install);
  const first = read();
  expect(readlinkSync(skill)).toBe(source);
  expect(JSON.parse(first).mcpServers[0].env.RECALL_DB_PATH).toBe(join(root, 'recall.db'));
  shell(install + '; ' + update);
  expect(read()).toBe(first);
  rmSync(join(home, 'bin/empryo'));
  shell(remove);
  expect(JSON.parse(read()).mcpServers).toEqual([]);
  expect(existsSync(skill)).toBe(false);
});

test('keep external registration, disabled choices and custom skills', () => {
  const raw = JSON.stringify({
    mcpServers: { 'recall-memory': { command: ['bun', 'custom'], enabled: false } },
  });
  writeFileSync(config, raw);
  mkdirSync(join(home, '.agents/skills/do-recall-test'), { recursive: true });
  writeFileSync(join(home, '.agents/skills/do-recall-test/SKILL.md'), 'custom');
  shell(install + '; ' + update + '; ' + remove);
  expect(read()).toBe(raw);
  expect(existsSync(skill)).toBe(false);
});

test('ownership survives reordering but not edits or duplicates', () => {
  const paths = { bun: '/bin/bun', server: '/bin/recall-mcp', db: '/tmp/db' };
  for (const container of [[], {}]) {
    const raw = planEmpryo(JSON.stringify({ mcpServers: container }), 'install', paths).text;
    const config = JSON.parse(raw);
    const servers = config.mcpServers;
    const entry = Object.values(servers)[0] as { command: string };
    if (Array.isArray(servers)) {
      servers.unshift({ name: 'other' });
      expect(() => inspectEmpryo({ mcpServers: [entry, entry] })).toThrow();
    }
    expect(inspectEmpryo(config).status).toBe('managed');
    entry.command = '/custom';
    expect(planEmpryo(JSON.stringify(config), 'remove').text).toBe(JSON.stringify(config));
  }
  expect(() => planEmpryo('{"mcpServers":[],"mcpServers":[]}', 'install', paths)).toThrow();
});

test('plugin transition, removal and custom DB survive refresh', () => {
  const shared = join(home, '.claude/skills/do-recall-test');
  mkdirSync(shared, { recursive: true });
  symlinkSync(source, join(shared, 'SKILL.md'));
  shell('RECALL_DB_PATH="$HOME/custom.db" ' + install);
  expect(existsSync(skill)).toBe(false);
  rmSync(join(shared, 'SKILL.md'));
  shell(update);
  expect(readlinkSync(skill)).toBe(source);
  expect(JSON.parse(read()).mcpServers[0].env.RECALL_DB_PATH).toBe(join(home, 'custom.db'));
  writeFileSync(config, '{}');
  shell(update);
  expect(read()).toBe('{}');
});

test('refuses lossy rewrite and symlinks before linking skills', () => {
  writeFileSync(config, '{/* keep */}');
  expect(() => shell(install)).toThrow();
  expect(read()).toBe('{/* keep */}');
  rmSync(config);
  symlinkSync(source, config);
  expect(() => shell(install)).toThrow();
  expect(existsSync(skill)).toBe(false);
});

test('uninstall preview and skip preserve enrollment', () => {
  shell(install);
  const original = read();
  symlinkSync('/usr/bin/true', join(home, 'bin/crontab'));
  const uninstall =
    'RECALL_SKIP_BUN_UNLINK=true bash packaging/uninstall.sh --no-confirm --no-gum --skip-opencode --skip-pi --skip-grok --skip-omp ';
  expect(shell(uninstall + '--dry-run')).toContain('managed Empryo');
  expect(read()).toBe(original);
  expect(shell(uninstall + '--skip-empryo')).toContain('Skipping: Empryo');
  expect(read()).toBe(original);
  expect(readlinkSync(skill)).toBe(source);
  shell(remove);
  expect(existsSync(skill)).toBe(false);
});

test('legacy migration stops before moving an Empryo database or sidecars', () => {
  const db = join(home, '.claude/memory.db');
  writeFileSync(config, JSON.stringify({mcpServers:{'recall-memory':{env:{RECALL_DB_PATH:db}}}}));
  for (const ext of ['', '-wal', '-shm']) writeFileSync(db+ext,'fixture');
  expect(() => shell('recall_auto_migrate')).toThrow();
  for (const ext of ['', '-wal', '-shm']) expect(readFileSync(db+ext,'utf8')).toBe('fixture');
});

test('relative database overrides become literal absolute paths and restore recovers the settings', () => {
  const raw = '{"theme":"dark"}';
  writeFileSync(config,raw);
  shell('export RECALL_DB_PATH=data/./recall.db; recall_create_backup; '+install);
  expect(JSON.parse(read()).mcpServers[0].env.RECALL_DB_PATH).toBe(process.cwd()+'/data/./recall.db');
  shell('_confirm() { return 0; }; recall_do_restore');
  expect(read()).toBe(raw);
});

test('preview and live migration reject an unresolved Empryo config link', () => {
  const db = join(home, '.claude/memory.db');
  writeFileSync(db,'fixture');
  symlinkSync(join(home, 'missing'), config);
  expect(() => shell('source packaging/update.sh; DRY_RUN=true; step_auto_migrate')).toThrow();
  expect(() => shell('recall_auto_migrate')).toThrow();
  expect(readFileSync(db,'utf8')).toBe('fixture');
});

test('restore checks symlink conflicts before touching Claude settings', () => {
  const claude = join(home,'.claude.json');
  writeFileSync(claude,'{}');
  writeFileSync(config,'{}');
  shell('recall_create_backup');
  writeFileSync(claude,'{"later":true}');
  rmSync(config);
  symlinkSync(claude, config);
  expect(() => shell('_confirm() { return 0; }; recall_do_restore')).toThrow();
  expect(readFileSync(claude,'utf8')).toBe('{"later":true}');
});

test('a blocked update cannot advance the checkout before setup', () => {
  const trace = join(home, 'pulled');
  writeFileSync(join(home, '.claude/memory.db'), 'fixture');
  writeFileSync(config, JSON.stringify({mcpServers:{'recall-memory':{command:'custom'}}}));
  const harness = 'source packaging/update.sh; step_version_check() { :; }; step_confirm() { :; }; step_backup() { :; }; step_fetch_and_pull() { touch "$HOME/pulled"; }; run_post_pull_steps() { :; }; main';
  expect(() => shell(harness)).toThrow();
  expect(existsSync(trace)).toBe(false);
  shell('export RECALL_DB_PATH="$HOME/.claude/memory.db"; ' + harness);
  expect(existsSync(trace)).toBe(true);
});
