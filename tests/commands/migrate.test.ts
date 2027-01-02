import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

// Smoke tests for `recall migrate`. Exercises:
//   - dry-run prints a plan without touching files
//   - real run moves DB + sidecars to the destination
//   - refusal to overwrite a non-empty destination
//
// We bypass the lsof open-handle check by closing our own DB connection
// inside the test before invoking runMigrate (the resolver doesn't open
// handles from other processes during these tests).

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync, statSync, lstatSync, symlinkSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { migrateTestHooks, runMigrate } from '../../src/commands/migrate';
import { CLAUDE_PLUGIN_ID } from '../../src/hosts/claude';
import { closeDb } from '../../src/db/connection';
import { atomicTempEntries } from '../helpers/fs';

let tempDir: string;
let srcDb: string;
let destDb: string;
let originalLog: typeof console.log;
let originalErr: typeof console.error;
let captured: string[] = [];
let capturedErr: string[] = [];
const immutabilityProbe = process.platform === 'darwin' || process.platform === 'freebsd'
  ? 'stat'
  : process.platform === 'linux'
    ? 'lsattr'
    : undefined;
const chflags = process.platform === 'darwin' || process.platform === 'freebsd'
  ? Bun.which('chflags')
  : null;

function withExitThrow(run: () => void): void {
  const originalExit = process.exit;
  process.exit = ((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as never;
  try {
    run();
  } finally {
    process.exit = originalExit;
  }
}

function peerWriteAfter(progress: string, path: string) {
  console.log = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    captured.push(line);
    if (!line.startsWith(progress)) return;
    execFileSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], "peer")', path]);
  };
}

function runMigrateCli(to: string): string {
  return execFileSync(process.execPath, [join(import.meta.dir, '../../src/index.ts'), 'migrate', '--to', to], {
    cwd: tempDir,
    env: { ...process.env, HOME: tempDir, RECALL_HOME: join(tempDir, '.agents', 'Recall') },
    encoding: 'utf-8',
  });
}

beforeEach(() => {
  migrateTestHooks.failCommitPath = '';
  migrateTestHooks.failAfterCommitPath = '';
  migrateTestHooks.commitProbeExecutable = '';
  tempDir = mkdtempSync(join(tmpdir(), 'recall-migrate-test-'));
  srcDb = join(tempDir, 'src', 'recall.db');
  destDb = join(tempDir, 'dest', 'recall.db');

  // Seed source DB + sidecars.
  mkdirSync(join(tempDir, 'src'), { recursive: true });
  writeFileSync(srcDb, 'fake-sqlite-bytes');
  writeFileSync(srcDb + '-wal', 'wal');
  writeFileSync(srcDb + '-shm', 'shm');

  process.env.RECALL_DB_PATH = srcDb;
  closeDb(); // ensure no stale handle

  originalLog = console.log;
  originalErr = console.error;
  captured = [];
  capturedErr = [];
  console.log = (...args: unknown[]) => captured.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => capturedErr.push(args.map(String).join(' '));
});

afterEach(() => {
  console.log = originalLog;
  console.error = originalErr;
  closeDb();
  delete process.env.RECALL_DB_PATH;
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
});

describe('recall migrate', () => {
  test('--dry-run prints a plan and changes nothing', () => {
    runMigrate({ to: destDb, dryRun: true }, tempDir);
    const out = captured.join('\n');
    expect(out).toContain('dry-run');
    expect(out).toContain(srcDb);
    expect(out).toContain(destDb);
    // No mutation: source still exists, dest does not.
    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(destDb)).toBe(false);
  });

  test('moves DB + sidecars to destination', () => {
    runMigrate({ to: destDb }, tempDir);
    expect(existsSync(srcDb)).toBe(false);
    expect(existsSync(destDb)).toBe(true);
    expect(existsSync(destDb + '-wal')).toBe(true);
    expect(existsSync(destDb + '-shm')).toBe(true);
    // Migration log mentions the move.
    expect(captured.join('\n')).toContain('Moved DB');
  });

  test('moves the database a symlink/.. source path names, not its lexical twin (#324)', () => {
    mkdirSync(join(tempDir, 'store', 'leaf'), { recursive: true });
    symlinkSync(join(tempDir, 'store', 'leaf'), join(tempDir, 'link'));
    writeFileSync(join(tempDir, 'store', 'recall.db'), 'intended');
    writeFileSync(join(tempDir, 'recall.db'), 'decoy');
    process.env.RECALL_DB_PATH = `${tempDir}/link/../recall.db`;

    runMigrate({ to: destDb }, tempDir);

    expect(readFileSync(destDb, 'utf-8')).toBe('intended');
    expect(readFileSync(join(tempDir, 'recall.db'), 'utf-8')).toBe('decoy');
  });

  test.each(['literal path', 'physical alias'])('does nothing when --to names the symlink/.. source via %s (#324)', (form) => {
    mkdirSync(join(tempDir, 'store', 'leaf'), { recursive: true });
    symlinkSync(join(tempDir, 'store', 'leaf'), join(tempDir, 'link'));
    const dbPath = `${tempDir}/link/../recall.db`;
    writeFileSync(join(tempDir, 'store', 'recall.db'), 'intended');
    writeFileSync(join(tempDir, 'store', 'recall.db-wal'), 'wal');
    writeFileSync(join(tempDir, 'store', 'recall.db-shm'), 'shm');
    process.env.RECALL_DB_PATH = dbPath;
    const configPath = join(tempDir, '.claude.json');
    const config = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: dbPath } } },
    });
    writeFileSync(configPath, config);
    const inodes = ['', '-wal', '-shm'].map(ext => statSync(dbPath + ext).ino);

    const output = runMigrateCli(form === 'literal path' ? dbPath : join(tempDir, 'store', 'recall.db'));

    expect(output).toContain('Source and destination are identical');
    expect(readFileSync(dbPath, 'utf-8')).toBe('intended');
    expect(readFileSync(dbPath + '-wal', 'utf-8')).toBe('wal');
    expect(readFileSync(dbPath + '-shm', 'utf-8')).toBe('shm');
    expect(['', '-wal', '-shm'].map(ext => statSync(dbPath + ext).ino)).toEqual(inodes);
    expect(existsSync(join(tempDir, 'recall.db'))).toBe(false);
    expect(readFileSync(configPath, 'utf-8')).toBe(config);
    expect(existsSync(join(tempDir, '.agents'))).toBe(false);
  });

  test('migrates between distinct symlink/.. paths with existing parents (#324)', () => {
    for (const name of ['source', 'destination']) {
      mkdirSync(join(tempDir, `${name}  store`, 'leaf'), { recursive: true });
      symlinkSync(join(tempDir, `${name}  store`, 'leaf'), join(tempDir, `${name}  link`));
    }
    const source = `${tempDir}/source  link/../recall.db`;
    const destination = `${tempDir}/destination  link/../recall.db`;
    const physicalDestination = join(tempDir, 'destination  store', 'recall.db');
    const contents = [['', 'intended'], ['-wal', 'wal'], ['-shm', 'shm']];
    for (const [ext, content] of contents) writeFileSync(source + ext, content);
    const inodes = contents.map(([ext]) => statSync(source + ext).ino);
    process.env.RECALL_DB_PATH = source;
    const configPath = join(tempDir, '.claude.json');
    writeFileSync(configPath, JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: source } } },
    }));

    expect(runMigrateCli(destination)).toContain('Migration complete');

    for (const [ext, content] of contents) {
      expect(existsSync(source + ext)).toBe(false);
      expect(readFileSync(physicalDestination + ext, 'utf-8')).toBe(content);
    }
    expect(contents.map(([ext]) => statSync(physicalDestination + ext).ino)).toEqual(inodes);
    expect(existsSync(join(tempDir, 'recall.db'))).toBe(false);
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destination);
  });

  describe('Claude plugin database selection', () => {
    let settings: string;
    let installed: string;
    beforeEach(() => {
      settings = join(tempDir, '.claude', 'settings.json');
      installed = join(tempDir, '.claude', 'plugins', 'installed_plugins.json');
      mkdirSync(dirname(installed), { recursive: true });
      writeFileSync(installed, JSON.stringify({ plugins: { [CLAUDE_PLUGIN_ID]: [{ version: '1' }] } }));
    });

    test('a user MCP entry cannot redirect the separate plugin server', () => {
      const legacy = join(tempDir, '.claude.json');
      for (const dryRun of [true, false]) {
        if (!dryRun) writeFileSync(legacy, JSON.stringify({ mcpServers: { 'recall-memory': {} } }));
        expect(() => withExitThrow(() => runMigrate({ to: destDb, dryRun }, tempDir))).toThrow('exit:1');
      }
      expect(capturedErr.join(' ')).toContain('env.RECALL_DB_PATH');
      expect(existsSync(srcDb)).toBe(true);
      expect(existsSync(destDb)).toBe(false);
      expect(existsSync(join(tempDir, '.agents'))).toBe(false);
    });

    test('unknown plugin state stops migration before moving the source', () => {
      writeFileSync(installed, '{');
      expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
      expect(existsSync(srcDb)).toBe(true);
    });

    test.each([true, false])('allows a matching durable environment or disabled plugin: active=%s', active => {
      const body = JSON.stringify(active ? { env: { RECALL_DB_PATH: destDb } } : { enabledPlugins: { [CLAUDE_PLUGIN_ID]: false } });
      writeFileSync(settings, body);
      expect(runMigrateCli(destDb)).toContain('Migration complete');
      expect(readFileSync(settings, 'utf8')).toBe(body);
      expect(existsSync(destDb)).toBe(true);
    });

    test.each([
      ['the current project', 'settings.local.json', '.'],
      ['a parent folder', 'settings.json', 'nested'],
    ])('a project override in %s blocks the move before any file changes', (_where, name, cwd) => {
      const project = join(tempDir, 'project');
      mkdirSync(join(project, '.claude'), { recursive: true });
      mkdirSync(join(project, cwd), { recursive: true });
      writeFileSync(settings, JSON.stringify({ env: { RECALL_DB_PATH: destDb } }));
      const override = join(project, '.claude', name);
      writeFileSync(override, JSON.stringify({ env: { RECALL_DB_PATH: srcDb } }));
      const previous = process.cwd();
      process.chdir(join(project, cwd));
      try {
        expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
        expect(capturedErr.join(' ')).toContain(name);
        expect(existsSync(srcDb)).toBe(true);
        expect(existsSync(destDb)).toBe(false);

        writeFileSync(override, JSON.stringify({ env: { RECALL_DB_PATH: destDb } }));
        runMigrate({ to: destDb }, tempDir);
        expect(existsSync(destDb)).toBe(true);
      } finally {
        process.chdir(previous);
      }
    });

    test('a project that turns the plugin back on must also use the destination', () => {
      const project = join(tempDir, 'project');
      mkdirSync(join(project, '.claude'), { recursive: true });
      writeFileSync(settings, JSON.stringify({ enabledPlugins: { [CLAUDE_PLUGIN_ID]: false }, env: { RECALL_DB_PATH: destDb } }));
      writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({
        enabledPlugins: { [CLAUDE_PLUGIN_ID]: true }, env: { RECALL_DB_PATH: srcDb },
      }));
      const previous = process.cwd();
      process.chdir(project);
      try {
        expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
        expect(existsSync(srcDb)).toBe(true);
      } finally {
        process.chdir(previous);
      }
    });

    test('a plugin in CLAUDE_CONFIG_DIR is checked too', () => {
      const custom = join(tempDir, 'custom-claude');
      mkdirSync(join(custom, 'plugins'), { recursive: true });
      writeFileSync(join(custom, 'plugins', 'installed_plugins.json'), readFileSync(installed));
      rmSync(installed);
      const previous = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = custom;
      try {
        expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
        expect(capturedErr.join(' ')).toContain(join(custom, 'settings.json'));
        expect(existsSync(srcDb)).toBe(true);
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
  });

  test('patches Claude, OpenCode, and Pi JSONC registrations', () => {
    const configs = [
      {
        path: join(tempDir, '.claude.json'),
        body: `{
          // Claude legacy settings.
          "mcpServers": {
            "__proto__": { "command": "keep", },
            "recall-memory": { "env": { "RECALL_DB_PATH": "${srcDb}", }, },
          },
        }`,
        readPath: ['mcpServers', 'recall-memory', 'env'],
      },
      {
        path: join(tempDir, '.claude', 'settings.json'),
        body: `{
          // Claude settings.
          "mcpServers": {
            "__proto__": { "command": "keep", },
            "recall-memory": { "env": { "RECALL_DB_PATH": "${srcDb}", }, },
          },
        }`,
        readPath: ['mcpServers', 'recall-memory', 'env'],
      },
      {
        path: join(tempDir, '.config', 'opencode', 'opencode.json'),
        body: `{
          // OpenCode settings.
          "mcp": {
            "__proto__": { "command": "keep", },
            "recall-memory": { "environment": { "RECALL_DB_PATH": "${srcDb}", }, },
          },
        }`,
        readPath: ['mcp', 'recall-memory', 'environment'],
      },
      {
        path: join(tempDir, '.pi', 'agent', 'mcp.json'),
        body: `{
          // Pi settings.
          "mcpServers": {
            "__proto__": { "command": "keep", },
            "recall-memory": { "env": { "RECALL_DB_PATH": "${srcDb}", }, },
          },
        }`,
        readPath: ['mcpServers', 'recall-memory', 'env'],
      },
    ];
    for (const config of configs) {
      mkdirSync(dirname(config.path), { recursive: true });
      writeFileSync(config.path, config.body);
    }

    runMigrate({ to: destDb }, tempDir);

    for (const config of configs) {
      const parsed = JSON.parse(readFileSync(config.path, 'utf-8')) as Record<string, unknown>;
      const registry = parsed[config.readPath[0]] as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(registry, '__proto__')).toBe(true);
      expect(registry.__proto__).toEqual({ command: 'keep' });
      let value: unknown = parsed;
      for (const segment of config.readPath) value = (value as Record<string, unknown>)[segment];
      expect((value as Record<string, unknown>).RECALL_DB_PATH).toBe(destDb);
    }
    expect(existsSync(srcDb)).toBe(false);
    expect(existsSync(destDb)).toBe(true);
  });

  test('patches a symlinked host config through its real target', () => {
    const target = join(tempDir, 'managed', 'claude.json');
    const config = join(tempDir, '.claude.json');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    }));
    symlinkSync(target, config);

    runMigrate({ to: destDb }, tempDir);

    expect(lstatSync(config).isSymbolicLink()).toBe(true);
    const parsed = JSON.parse(readFileSync(target, 'utf-8'));
    expect(parsed.mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destDb);
  });

  test('patches one config shared by three hosts in a single write', () => {
    const config = join(tempDir, '.claude.json');
    const pi = join(tempDir, '.pi', 'agent', 'mcp.json');
    const openCode = join(tempDir, '.config', 'opencode', 'opencode.json');
    writeFileSync(config, JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
      mcp: { 'recall-memory': { environment: { RECALL_DB_PATH: srcDb } } },
    }));
    for (const link of [pi, openCode]) {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(config, link);
    }

    runMigrate({ to: destDb }, tempDir);

    const parsed = JSON.parse(readFileSync(config, 'utf-8'));
    expect(parsed.mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destDb);
    expect(parsed.mcp['recall-memory'].environment.RECALL_DB_PATH).toBe(destDb);
    expect(existsSync(srcDb)).toBe(false);
  });

  test('moves a symlinked database as a link, never as a second name for the same file', () => {
    const real = join(tempDir, 'real.db');
    writeFileSync(real, readFileSync(srcDb));
    rmSync(srcDb);
    symlinkSync(real, srcDb);

    runMigrate({ to: destDb }, tempDir);

    expect(lstatSync(destDb).isSymbolicLink()).toBe(true);
    expect(statSync(real).nlink).toBe(1);
    expect(existsSync(srcDb)).toBe(false);
  });

  test('rejects malformed host config before moving the database', () => {
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(join(tempDir, '.claude'), { recursive: true });
    writeFileSync(settings, '{ "mcpServers": { "recall-memory": { } }');

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(destDb)).toBe(false);
    expect(capturedErr.join('\n')).toContain('cannot patch');
  });

  test('rejects an invalid Claude Recall entry before moving the database', () => {
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(join(tempDir, '.claude'), { recursive: true });
    writeFileSync(settings, '{"mcpServers":{"recall-memory":[]}}');

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(destDb)).toBe(false);
    expect(capturedErr.join('\n')).toContain('cannot patch');
  });

  test('leaves a sibling .tmp directory untouched while staging a unique temp', () => {
    const legacy = join(tempDir, '.claude.json');
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(dirname(settings), { recursive: true });
    const legacyOriginal = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    });
    const settingsOriginal = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    });
    writeFileSync(legacy, legacyOriginal);
    writeFileSync(settings, settingsOriginal);
    mkdirSync(`${settings}.tmp`);
    chmodSync(`${settings}.tmp`, 0o751);
    const legacyTempsBefore = atomicTempEntries(legacy);
    const settingsTempsBefore = atomicTempEntries(settings);

    runMigrate({ to: destDb }, tempDir);

    expect(existsSync(srcDb)).toBe(false);
    expect(existsSync(destDb)).toBe(true);
    expect(JSON.parse(readFileSync(settings, 'utf-8')).mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destDb);
    expect(JSON.parse(readFileSync(legacy, 'utf-8')).mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destDb);
    expect(atomicTempEntries(legacy)).toEqual(legacyTempsBefore);
    expect(atomicTempEntries(settings)).toEqual(settingsTempsBefore);
    expect(statSync(`${settings}.tmp`).isDirectory()).toBe(true);
    expect(statSync(`${settings}.tmp`).mode & 0o777).toBe(0o751);
  });

  test.each(['', '-wal', '-shm', '-journal'])('preserves a peer destination created after preflight: %s', ext => {
    mkdirSync(dirname(destDb));
    peerWriteAfter('✓ Snapshot:', destDb + ext);
    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
    expect(readFileSync(destDb + ext, 'utf8')).toBe('peer');
    expect(readFileSync(srcDb, 'utf8')).toBe('fake-sqlite-bytes');
    expect(readFileSync(srcDb + '-wal', 'utf8')).toBe('wal');
    expect(readFileSync(srcDb + '-shm', 'utf8')).toBe('shm');
  });

  test.each(['', '-wal', '-shm'])('rollback preserves a recreated source and keeps the moved set together: %s', ext => {
    const settings = join(tempDir, '.claude.json');
    writeFileSync(settings, JSON.stringify({ mcpServers: { 'recall-memory': {} } }));
    migrateTestHooks.failAfterCommitPath = settings;
    peerWriteAfter('✓ Patched', srcDb + ext);
    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
    expect(readFileSync(srcDb + ext, 'utf8')).toBe('peer');
    expect(readFileSync(destDb, 'utf8')).toBe('fake-sqlite-bytes');
    expect(readFileSync(destDb + '-wal', 'utf8')).toBe('wal');
    expect(readFileSync(destDb + '-shm', 'utf8')).toBe('shm');
    // The database stayed at the destination, so its config must not go back to the peer's file.
    expect(JSON.parse(readFileSync(settings, 'utf8')).mcpServers['recall-memory'].env.RECALL_DB_PATH).toBe(destDb);
    expect(capturedErr.join(' ')).toContain(`migration wrote ${destDb} to: `);
  });

  test.each(['✓ Moved DB:', '✓ Patched'])('does not overwrite a host edit after %s', progress => {
    const file = join(tempDir, '.claude.json');
    writeFileSync(file, JSON.stringify({ mcpServers: { 'recall-memory': {} } }));
    migrateTestHooks.failAfterCommitPath = file;
    peerWriteAfter(progress, file);
    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
    expect(readFileSync(file, 'utf8')).toBe('peer');
    expect(capturedErr.join(' ')).toContain('changed');
    expect(existsSync(srcDb)).toBe(true);
    expect(capturedErr.join(' ')).toContain(`the database is at ${srcDb}`);
    expect(atomicTempEntries(file)).toEqual([]);
  });

  test('rejects existing empty and dangling destinations even in a dry run', () => {
    mkdirSync(dirname(destDb));
    writeFileSync(destDb, '');
    const link = destDb + '.link';
    symlinkSync(destDb + '.absent', link);
    for (const to of [destDb, link]) {
      expect(() => withExitThrow(() => runMigrate({ to, dryRun: true }, tempDir))).toThrow('exit:1');
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(statSync(destDb).size).toBe(0);
  });

  test('refuses to overwrite non-empty destination', () => {
    mkdirSync(join(tempDir, 'dest'), { recursive: true });
    writeFileSync(destDb, 'pre-existing');
    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow(/exit:1/);
    expect(existsSync(srcDb)).toBe(true);
    expect(statSync(destDb).size).toBeGreaterThan(0);
  });

  test('refuses a destination sidecar of any type or size and does not unlink it', () => {
    mkdirSync(join(tempDir, 'dest'), { recursive: true });
    writeFileSync(destDb + '-wal', '');
    mkdirSync(destDb + '-shm');
    writeFileSync(destDb + '-journal', 'old-journal');
    rmSync(srcDb + '-wal');

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(destDb)).toBe(false);
    expect(statSync(destDb + '-wal').size).toBe(0);
    expect(lstatSync(destDb + '-shm').isDirectory()).toBe(true);
    expect(readFileSync(destDb + '-journal', 'utf-8')).toBe('old-journal');
    const err = capturedErr.join('\n');
    expect(err).toContain(`destination already exists: ${destDb}-wal`);
    expect(err).toContain('Refusing to overwrite');
  });

  test('refuses to overwrite a foreign destination WAL when the source also has one', () => {
    mkdirSync(join(tempDir, 'dest'), { recursive: true });
    writeFileSync(destDb + '-wal', 'FOREIGN');

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(srcDb + '-wal')).toBe(true);
    expect(readFileSync(srcDb + '-wal', 'utf-8')).toBe('wal');
    expect(existsSync(destDb)).toBe(false);
    expect(readFileSync(destDb + '-wal', 'utf-8')).toBe('FOREIGN');
  });

  test.skipIf(chflags === null)('aborts before moving when a staged config commit would fail', () => {
    const legacy = join(tempDir, '.claude.json');
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(dirname(settings), { recursive: true });
    const body = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    });
    writeFileSync(legacy, body);
    writeFileSync(settings, body);
    execFileSync(chflags!, ['uchg', settings]);
    try {
      expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
      expect(existsSync(srcDb)).toBe(true);
      expect(existsSync(srcDb + '-wal')).toBe(true);
      expect(existsSync(destDb)).toBe(false);
      expect(readFileSync(legacy, 'utf-8')).toBe(body);
      expect(readFileSync(settings, 'utf-8')).toBe(body);
      expect(capturedErr.join('\n')).toContain(`cannot commit ${settings}`);
    } finally {
      execFileSync(chflags!, ['nouchg', settings]);
    }
  });

  test.skipIf(immutabilityProbe === undefined)('cleans staged configs when commit preflight fails', () => {
    const legacy = join(tempDir, '.claude.json');
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(dirname(settings), { recursive: true });
    const body = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    });
    writeFileSync(legacy, body);
    writeFileSync(settings, body);

    const binDir = join(tempDir, 'bin');
    const probe = join(binDir, 'commit-probe');
    mkdirSync(binDir);
    writeFileSync(probe, '#!/bin/sh\nexit 1\n');
    chmodSync(probe, 0o755);
    migrateTestHooks.commitProbeExecutable = probe;
    const legacyTempsBefore = atomicTempEntries(legacy);
    const settingsTempsBefore = atomicTempEntries(settings);
    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(srcDb + '-wal')).toBe(true);
    expect(existsSync(srcDb + '-shm')).toBe(true);
    expect(existsSync(destDb)).toBe(false);
    expect(readFileSync(legacy, 'utf-8')).toBe(body);
    expect(readFileSync(settings, 'utf-8')).toBe(body);
    expect(atomicTempEntries(legacy)).toEqual(legacyTempsBefore);
    expect(atomicTempEntries(settings)).toEqual(settingsTempsBefore);
    expect(capturedErr.join('\n')).toContain(`cannot commit ${legacy}`);
  });

  test('restores an already-committed config when a later commit fails', () => {
    const legacy = join(tempDir, '.claude.json');
    const settings = join(tempDir, '.claude', 'settings.json');
    mkdirSync(dirname(settings), { recursive: true });
    const body = JSON.stringify({
      mcpServers: { 'recall-memory': { env: { RECALL_DB_PATH: srcDb } } },
    });
    writeFileSync(legacy, body);
    writeFileSync(settings, body);
    chmodSync(legacy, 0o444);
    migrateTestHooks.failCommitPath = settings;

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(srcDb + '-wal')).toBe(true);
    expect(existsSync(destDb)).toBe(false);
    expect(readFileSync(legacy, 'utf-8')).toBe(body);
    expect(statSync(legacy).mode & 0o777).toBe(0o444);
    expect(readFileSync(settings, 'utf-8')).toBe(body);
    expect(capturedErr.join('\n')).toContain('injected commit failure');
  });

  test('does not leave the database moved when the destination WAL is a directory', () => {
    mkdirSync(destDb + '-wal', { recursive: true });

    expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');

    expect(existsSync(srcDb)).toBe(true);
    expect(readFileSync(srcDb + '-wal', 'utf-8')).toBe('wal');
    expect(existsSync(destDb)).toBe(false);
    expect(lstatSync(destDb + '-wal').isDirectory()).toBe(true);
  });

  test('source absent → graceful no-op', () => {
    rmSync(srcDb);
    rmSync(srcDb + '-wal');
    rmSync(srcDb + '-shm');
    runMigrate({ to: destDb }, tempDir);
    expect(captured.join('\n')).toContain('does not exist');
    expect(existsSync(destDb)).toBe(false);
  });

  test('rewrites the age wrapper database and restores it when a later commit fails', () => {
    const script = join(tempDir, '.agents', 'Recall', 'shared', 'age-quarterly.sh');
    const quotedDest = join(tempDir, "dest's data", 'recall%.db');
    mkdirSync(dirname(script), { recursive: true });
    const original = `#!/bin/sh\nexport RECALL_DB_PATH='${srcDb}'\nexec '/bun' '/runner' age --execute >> '/log' 2>&1\n`;
    writeFileSync(script, original, { mode: 0o700 });

    runMigrate({ to: quotedDest }, tempDir);

    const rewritten = readFileSync(script, 'utf-8');
    expect(rewritten).toBe(
      `#!/bin/sh\nexport RECALL_DB_PATH='${quotedDest.replaceAll("'", "'\\''")}'\nexec '/bun' '/runner' age --execute >> '/log' 2>&1\n`,
    );
    expect(statSync(script).mode & 0o777).toBe(0o700);
    expect(existsSync(quotedDest)).toBe(true);
    expect(existsSync(srcDb)).toBe(false);

    rmSync(quotedDest, { force: true });
    rmSync(quotedDest + '-wal', { force: true });
    rmSync(quotedDest + '-shm', { force: true });
    writeFileSync(script, original, { mode: 0o700 });
    writeFileSync(srcDb, 'fake-sqlite-bytes');
    migrateTestHooks.failAfterCommitPath = script;
    expect(() => withExitThrow(() => runMigrate({ to: quotedDest }, tempDir))).toThrow('exit:1');
    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(quotedDest)).toBe(false);
    expect(readFileSync(script, 'utf-8')).toBe(original);
    expect(statSync(script).mode & 0o777).toBe(0o700);
  });

  test.each(['export RECALL_DB_PATH=not-quoted', "RECALL_DB_PATH='/stored.db'"])(
    'does not move the database with an unsupported age wrapper assignment: %s',
    (assignment) => {
      const script = join(tempDir, '.agents', 'Recall', 'shared', 'age-quarterly.sh');
      mkdirSync(dirname(script), { recursive: true });
      const original = `#!/bin/sh\n${assignment}\n`;
      writeFileSync(script, original, { mode: 0o700 });

      expect(() => withExitThrow(() => runMigrate({ to: destDb }, tempDir))).toThrow('exit:1');
      expect(existsSync(srcDb)).toBe(true);
      expect(existsSync(destDb)).toBe(false);
      expect(readFileSync(script, 'utf-8')).toBe(original);
      expect(capturedErr.join('\n')).toContain('cannot patch');
    },
  );

  test('dry-run plans an age wrapper rewrite without writing it', () => {
    const script = join(tempDir, '.agents', 'Recall', 'shared', 'age-quarterly.sh');
    mkdirSync(dirname(script), { recursive: true });
    const original = `#!/bin/sh\nexport RECALL_DB_PATH='${srcDb}'\nexec '/bun' '/runner' age --execute >> '/log' 2>&1\n`;
    writeFileSync(script, original, { mode: 0o700 });

    runMigrate({ to: destDb, dryRun: true }, tempDir);

    expect(captured.join('\n')).toContain(`patch RECALL_DB_PATH in ${script}`);
    expect(readFileSync(script, 'utf-8')).toBe(original);
    expect(existsSync(srcDb)).toBe(true);
    expect(existsSync(destDb)).toBe(false);
  });

  test('does not create an age wrapper when none is installed', () => {
    runMigrate({ to: destDb }, tempDir);
    expect(existsSync(join(tempDir, '.agents', 'Recall', 'shared', 'age-quarterly.sh'))).toBe(false);
  });

  test('CLI migrate writes pre-migrate under HOME', () => {
    runMigrateCli(destDb);
    const backups = join(tempDir, '.agents', 'Recall', 'backups');
    const stamps = readdirSync(backups).filter(name =>
      existsSync(join(backups, name, 'pre-migrate', 'source.db')),
    );
    expect(stamps).toHaveLength(1);
    expect(readFileSync(join(backups, stamps[0], 'pre-migrate', 'source.db'), 'utf-8')).toBe('fake-sqlite-bytes');
  });
});
