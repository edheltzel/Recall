// Stage consumer updates before moving the database, and retain pre-commit
// bytes and modes so a later failure can roll back every committed file.
// User-facing migration behavior: docs/cli-reference.md#admin.

import { empryoMigrationBlock } from '../../lib/empryo-mcp.js';
import { closeDb, getDbPath } from '../db/connection.js';
import { existsSync, mkdirSync, statSync, lstatSync, copyFileSync, readFileSync, realpathSync } from 'fs';
import { basename, dirname, isAbsolute, join } from 'path';
import { randomUUID } from 'crypto';
import { renameExclusive } from '../lib/rename-exclusive.js';
import { recallUserHome } from '../lib/runtime-paths.js';
import { execFileSync } from 'child_process';
import { configurableHosts, type McpConfigTarget } from '../hosts/index.js';
import {
  parseJsonc,
  stageFileAtomic,
  stageJsonAtomic,
  validateClaudeConfigShape,
  type StagedFileWrite,
} from '../../lib/jsonc-mcp.js';

export const migrateTestHooks = { failCommitPath: '', failAfterCommitPath: '', commitProbeExecutable: '' };

export interface MigrateOptions {
  to: string;
  dryRun?: boolean;
}

function expandHome(p: string, home: string): string {
  if (p.startsWith('~/')) return `${home}/${p.slice(2)}`;
  if (p === '~') return home;
  return p;
}

function fileIdentity(p: string): string {
  const parent = dirname(p);
  if (!existsSync(parent)) return p;
  const { dev, ino } = statSync(parent, { bigint: true });
  return `${dev}:${ino}/${basename(p)}`;
}

function isOpen(path: string): boolean {
  try {
    // `lsof -- <path>` exits 0 if the file has an open handle.
    execFileSync('lsof', ['--', path], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const DEST_SIDECARS = ['-wal', '-shm', '-journal'] as const;
const MOVED_SIDECARS = ['-wal', '-shm'] as const;
// UF/SF immutable and append. Rename over these fails with EPERM; mode bits do not.
const BLOCKING_FLAGS = 0x2 | 0x4 | 0x00020000 | 0x00040000;

function refuseDestination(path: string): never {
  console.error(`Error: destination already exists: ${path}`);
  console.error('Refusing to overwrite. Delete the file or choose a different path.');
  process.exit(1);
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function existingDestinationSidecar(dest: string): string | undefined {
  for (const ext of DEST_SIDECARS) {
    if (pathExists(dest + ext)) return dest + ext;
  }
  return undefined;
}

function commitBlocked(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  if (!statSync(path).isFile()) return `not a replaceable file: ${path}`;
  if (process.platform === 'darwin' || process.platform === 'freebsd') {
    const probe = migrateTestHooks.commitProbeExecutable || 'stat';
    const flags = Number.parseInt(execFileSync(probe, ['-f', '%f', path], { encoding: 'utf-8' }).trim(), 10);
    if ((flags & BLOCKING_FLAGS) !== 0) return `immutable: ${path}`;
  } else if (process.platform === 'linux') {
    try {
      const probe = migrateTestHooks.commitProbeExecutable || 'lsattr';
      const attrs = execFileSync(probe, ['-d', path], { encoding: 'utf-8' }).trim().split(/\s+/)[0] ?? '';
      if (attrs.includes('i') || attrs.includes('a')) return `immutable: ${path}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

type ConfigFile = { path: string; targets: McpConfigTarget[] };

/** Hosts can share one config through symlinks; each real file gets one patch and one write. */
function detectConfigs(home: string): ConfigFile[] {
  const files = new Map<string, ConfigFile>();
  for (const target of configurableHosts.flatMap(host => host.mcpConfigTargets(home))) {
    const real = existsSync(target.path) ? realpathSync(target.path) : target.path;
    const file = files.get(real) ?? { path: target.path, targets: [] };
    file.targets.push(target);
    files.set(real, file);
  }
  return [...files.values()];
}

type ConfigPatchResult =
  | { status: 'changed'; config: Record<string, unknown>; original: string }
  | { status: 'skipped'; reason: string }
  | { status: 'error'; reason: string };

type PreparedConfigPatch = {
  target: ConfigFile;
  result: ConfigPatchResult;
};

type StagedWrite = {
  path: string;
  original: string;
  write: StagedFileWrite;
};

type AgeScriptRewrite =
  | { kind: 'absent' }
  | { kind: 'unchanged' }
  | { kind: 'changed'; text: string; original: string }
  | { kind: 'error'; reason: string };

function parseAgeDbAssignment(line: string): string | undefined {
  const quoted = line.slice('export RECALL_DB_PATH='.length);
  if (!quoted.startsWith("'")) return undefined;
  let index = 1;
  let value = '';
  while (index < quoted.length) {
    if (quoted.startsWith("'\\''", index)) {
      value += "'";
      index += 4;
      continue;
    }
    const char = quoted[index];
    if (char === undefined) return undefined;
    if (char === "'") {
      if (index !== quoted.length - 1) return undefined;
      return value;
    }
    if (char === '\n' || char === '\0') return undefined;
    value += char;
    index += 1;
  }
  return undefined;
}

function rewriteAgeScript(text: string, dbPath: string): AgeScriptRewrite {
  if (dbPath.includes('\n') || dbPath.includes('\0')) {
    return { kind: 'error', reason: 'database path contains a newline or NUL' };
  }
  const endsWithNewline = text.endsWith('\n');
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split('\n');
  let found = -1;
  let parsed: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.startsWith('export RECALL_DB_PATH=')) continue;
    if (found !== -1) return { kind: 'error', reason: 'wrapper has more than one RECALL_DB_PATH assignment' };
    parsed = parseAgeDbAssignment(line);
    if (parsed === undefined) return { kind: 'error', reason: 'wrapper RECALL_DB_PATH assignment cannot be read' };
    found = i;
  }
  if (parsed === undefined || found < 0) return { kind: 'error', reason: 'wrapper has no RECALL_DB_PATH assignment' };
  if (parsed === dbPath) return { kind: 'unchanged' };
  lines[found] = `export RECALL_DB_PATH='${dbPath.replaceAll("'", "'\\''")}'`;
  return { kind: 'changed', original: text, text: `${lines.join('\n')}${endsWithNewline ? '\n' : ''}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function patchEntry(parsed: Record<string, unknown>, envPath: string[], newDbPath: string):
  { status: 'changed' } | { status: 'skipped' | 'error'; reason: string } {
  let node = parsed;
  for (let i = 0; i < envPath.length - 1; i++) {
    const next = node[envPath[i]];
    if (next === undefined) return { status: 'skipped', reason: 'recall-memory entry absent' };
    if (!isRecord(next)) return { status: 'error', reason: 'invalid recall-memory config' };
    node = next;
  }

  const envKey = envPath[envPath.length - 1];
  const currentEnv = node[envKey];
  if (currentEnv !== undefined && !isRecord(currentEnv)) {
    return { status: 'error', reason: 'invalid recall-memory environment' };
  }
  const env = currentEnv ?? {};
  if (env.RECALL_DB_PATH === newDbPath) return { status: 'skipped', reason: 'already up-to-date' };

  env.RECALL_DB_PATH = newDbPath;
  if ('MEM_DB_PATH' in env) delete env.MEM_DB_PATH;
  node[envKey] = env;
  return { status: 'changed' };
}

function prepareConfigPatch(target: ConfigFile, newDbPath: string): ConfigPatchResult {
  if (!existsSync(target.path)) return { status: 'skipped', reason: 'not present' };
  let raw: string;
  try {
    raw = readFileSync(target.path, 'utf-8');
  } catch (e) {
    return { status: 'error', reason: `read error: ${(e as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = parseJsonc(raw);
  } catch (e) {
    return { status: 'error', reason: `invalid JSONC: ${(e as Error).message}` };
  }
  if (!isRecord(parsed)) return { status: 'error', reason: 'invalid JSONC root' };
  if (target.targets.some(({ host }) => host === 'claude')) {
    try {
      validateClaudeConfigShape(parsed);
    } catch (e) {
      return { status: 'error', reason: `invalid Claude config: ${(e as Error).message}` };
    }
  }

  let changed = false;
  let reason = '';
  for (const { envPath } of target.targets) {
    const entry = patchEntry(parsed, envPath, newDbPath);
    if (entry.status === 'error') return { status: 'error', reason: entry.reason };
    if (entry.status === 'changed') changed = true;
    else if (!changed) reason = entry.reason;
  }
  return changed ? { status: 'changed', config: parsed, original: raw } : { status: 'skipped', reason };
}

export function runMigrate(opts: MigrateOptions, home = recallUserHome()): void {
  if (!opts.to || opts.to.trim() === '') {
    console.error('Error: --to <path> is required');
    process.exit(2);
  }

  const dryRun = !!opts.dryRun;
  // Literal, not resolve(): collapsing `link/..` lexically can name a different file (#324).
  const configured = getDbPath();
  const src = isAbsolute(configured) ? configured : `${process.cwd()}/${configured}`;
  const destination = expandHome(opts.to, home);
  const dest = isAbsolute(destination) ? destination : `${process.cwd()}/${destination}`;

  console.log(`recall migrate${dryRun ? ' (dry-run)' : ''}`);
  console.log(`  source:      ${src}`);
  console.log(`  destination: ${dest}`);
  console.log('');

  if (!existsSync(src)) {
    console.log(`Source database does not exist at ${src} — nothing to migrate.`);
    console.log(`Set RECALL_DB_PATH or run from a host where Recall is installed.`);
    return;
  }

  if (fileIdentity(src) === fileIdentity(dest)) {
    console.log('Source and destination are identical — nothing to do.');
    return;
  }

  const blocked = empryoMigrationBlock(home);
  if (blocked) {
    console.error('Error: ' + blocked);
    process.exit(1);
  }

  if (pathExists(dest)) refuseDestination(dest);
  const sidecar = existingDestinationSidecar(dest);
  if (sidecar) refuseDestination(sidecar);

  // Refuse to migrate if the source DB is open. lsof's absence on the host
  // is treated as "probably safe" — best-effort check.
  if (isOpen(src)) {
    console.error(`Error: source database is currently open: ${src}`);
    console.error('Stop recall-mcp (`pkill -f recall-mcp`) and any active `recall` CLI, then retry.');
    process.exit(1);
  }

  // Close our own connection before moving the file.
  closeDb();

  for (const host of configurableHosts) {
    const reason = host.migrationBlocker?.(home, dest);
    if (reason) {
      console.error(`Error: ${reason}`);
      process.exit(1);
    }
  }

  const targets = detectConfigs(home);
  const patches: PreparedConfigPatch[] = targets.map(target => ({
    target,
    result: prepareConfigPatch(target, dest),
  }));
  for (const patch of patches) {
    if (patch.result.status === 'error') {
      console.error(`Error: cannot patch ${patch.target.path} (${patch.result.reason})`);
      process.exit(1);
    }
  }

  const ageScript = join(home, '.agents', 'Recall', 'shared', 'age-quarterly.sh');
  let ageRewrite: AgeScriptRewrite = { kind: 'absent' };
  if (existsSync(ageScript)) {
    let raw: string;
    try {
      raw = readFileSync(ageScript, 'utf-8');
    } catch (error) {
      console.error(`Error: cannot read ${ageScript} (${error instanceof Error ? error.message : String(error)})`);
      process.exit(1);
    }
    ageRewrite = rewriteAgeScript(raw, dest);
    if (ageRewrite.kind === 'error') {
      console.error(`Error: cannot patch ${ageScript} (${ageRewrite.reason})`);
      process.exit(1);
    }
  }


  // Build the pre-migrate snapshot path under the install root.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19).replace('T', '_').replace(/-/g, '');
  const snapshotDir = join(home, '.agents', 'Recall', 'backups', `${stamp}-${randomUUID()}`, 'pre-migrate');

  console.log('Plan:');
  console.log(`  1. snapshot source + configs to ${snapshotDir}`);
  console.log(`  2. move ${src} → ${dest}`);
  for (const ext of MOVED_SIDECARS) {
    if (existsSync(src + ext)) console.log(`  3. move ${src + ext} → ${dest + ext}`);
  }
  let configIdx = 4;
  for (const { target, result } of patches) {
    if (result.status === 'changed') console.log(`  ${configIdx++}. patch RECALL_DB_PATH in ${target.path}`);
  }
  if (ageRewrite.kind === 'changed') {
    console.log(`  ${configIdx++}. patch RECALL_DB_PATH in ${ageScript}`);
  }
  console.log('');

  if (dryRun) {
    console.log('--dry-run: no changes made.');
    return;
  }

  // 1. Snapshot.
  mkdirSync(snapshotDir, { recursive: true });
  copyFileSync(src, join(snapshotDir, 'source.db'));
  for (const ext of MOVED_SIDECARS) {
    if (existsSync(src + ext)) {
      copyFileSync(src + ext, join(snapshotDir, `source.db${ext}`));
    }
  }
  for (const t of targets) {
    if (!existsSync(t.path)) continue;
    const rel = t.path.startsWith(home + '/') ? t.path.slice(home.length + 1) : t.path.replace(/^\//, '');
    const outFile = join(snapshotDir, rel);
    mkdirSync(dirname(outFile), { recursive: true });
    copyFileSync(t.path, outFile);
  }
  console.log(`✓ Snapshot: ${snapshotDir}`);

  const staged: StagedWrite[] = [];
  function stage(path: string, original: string, prepare: () => StagedFileWrite) {
    try {
      staged.push({ path, original, write: prepare() });
    } catch (error) {
      for (const item of staged) item.write.cleanup();
      console.error(`Error: cannot stage ${path} (${error instanceof Error ? error.message : String(error)})`);
      process.exit(1);
    }
  }
  for (const { target, result } of patches) {
    if (result.status !== 'changed') continue;
    stage(target.path, result.original, () => stageJsonAtomic(target.path, result.config));
  }
  if (ageRewrite.kind === 'changed') {
    const { original, text } = ageRewrite;
    stage(ageScript, original, () => stageFileAtomic(ageScript, text));
  }

  for (const patch of staged) {
    try {
      const blocked = commitBlocked(patch.write.target);
      if (!blocked) continue;
      throw new Error(blocked);
    } catch (error) {
      for (const item of staged) item.write.cleanup();
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`Error: cannot commit ${patch.path} (${reason})`);
      process.exit(1);
    }
  }

  // 2. Move DB + sidecars. Roll renames and already-committed configs back on failure.
  const movedExts: string[] = [];
  const committedConfigs: { path: string; bytes: Buffer; mode: number; write: StagedFileWrite }[] = [];
  try {
    mkdirSync(dirname(dest), { recursive: true });
    for (const ext of ['', ...MOVED_SIDECARS]) {
      if (ext && !existsSync(src + ext)) continue;
      renameExclusive(src + ext, dest + ext);
      movedExts.push(ext);
    }
    for (const ext of DEST_SIDECARS) {
      if (!movedExts.includes(ext) && pathExists(dest + ext)) throw new Error(`unexpected sidecar: ${dest}${ext}`);
    }
    console.log(`✓ Moved DB: ${dest}`);

    // 3. Patch configs, then the age wrapper. Record pre-commit bytes so a later commit can be undone.
    for (const patch of staged) {
      const path = patch.write.target;
      const prior = { path, bytes: readFileSync(path), mode: statSync(path).mode, write: patch.write };
      if (!prior.bytes.equals(Buffer.from(patch.original))) throw new Error(`config changed during migration: ${path}`);
      if (migrateTestHooks.failCommitPath === patch.path) throw new Error('injected commit failure');
      patch.write.commit();
      committedConfigs.push(prior);
      console.log(`✓ Patched ${path}`);
      if (migrateTestHooks.failAfterCommitPath === patch.path) throw new Error('injected commit failure');
    }
  } catch (error) {
    const problems = [error instanceof Error ? error.message : String(error)];
    let databaseAtSource = false;
    try {
      for (const ext of movedExts) {
        if (pathExists(src + ext)) throw new Error(`source was recreated: ${src}${ext}`);
      }
      for (const ext of movedExts.reverse()) renameExclusive(dest + ext, src + ext);
      databaseAtSource = true;
      problems.push(`the database is at ${src}; if you set RECALL_DB_PATH to ${dest} for this move, set it back before restarting any host`);
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      problems.push(`failed to move database files back from ${dest} (${message}); snapshot: ${snapshotDir}`);
      // Configs follow the database: one restored to the old path would open whatever is there now.
      const committed = new Set(committedConfigs.map(({ path }) => path));
      const unwritten = staged.map(({ write }) => write.target).filter(path => !committed.has(path));
      if (committed.size) problems.push(`migration wrote ${dest} to: ${[...committed].join(', ')}`);
      if (unwritten.length) problems.push(`migration did not change: ${unwritten.join(', ')}`);
      problems.push(`check that RECALL_DB_PATH is ${dest} in each of them before restarting any host`);
    }
    for (const prior of databaseAtSource ? committedConfigs.reverse() : []) {
      try {
        const restore = stageFileAtomic(prior.path, prior.bytes, prior.mode);
        try {
          if (!prior.write.matchesTarget()) throw new Error('config changed after migration write');
          restore.commit();
        } finally {
          restore.cleanup();
        }
      } catch (rollbackError) {
        const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        problems.push(`failed to restore ${prior.path} (${message})`);
      }
    }
    for (const item of staged) item.write.cleanup();
    console.error(`Error: migration failed (${problems.join('; ')})`);
    process.exit(1);
  }

  for (const patch of patches) {
    if (patch.result.status === 'skipped' && patch.result.reason !== 'not present') {
      console.log(`  Skipped ${patch.target.path} (${patch.result.reason})`);
    }
  }

  console.log('');
  console.log('Migration complete.');
  const configuredHosts = [...new Set(targets.filter(t => existsSync(t.path)).flatMap(t => t.targets.map(({ host }) => host)))];
  if (configuredHosts.length > 0) {
    console.log(`Restart ${configuredHosts.join(' / ')} so their MCP servers reload with the new path.`);
  }

  // Hint: if MEM_DB_PATH is still set in the shell, warn the user that it'd
  // be ignored on next session since RECALL_DB_PATH takes precedence.
  if (process.env.MEM_DB_PATH && !process.env.RECALL_DB_PATH) {
    console.log('');
    console.log(`Note: MEM_DB_PATH=${process.env.MEM_DB_PATH} is still set in this shell.`);
    console.log('It will be ignored when RECALL_DB_PATH is set elsewhere; consider unsetting it.');
  }
}
