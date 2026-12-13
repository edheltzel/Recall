import { createHash } from 'crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
} from 'fs';
import { dirname, isAbsolute, join } from 'path';
import { parseJsonc, stageFileAtomic } from './jsonc-mcp.js';

type Config = Record<string, unknown>;
type Paths = { bun: string; server: string; db: string };
const name = 'recall-memory';
const marker = 'RECALL_EMPRYO_OWNER';
const record = (v: unknown): v is Config => !!v && typeof v === 'object' && !Array.isArray(v);
const absolute = (v: unknown): v is string => typeof v === 'string' && isAbsolute(v);
export const empryoConfig = (home: string) => join(home, '.empryo/config.json');
export const enrollment = (root: string) => join(root, 'empryo-links.json');

function entryFor({ bun, server, db }: Paths, named: boolean) {
  if (![bun, server, db].every(absolute))
    throw Error('Empryo requires absolute executable and database paths');
  const digest = createHash('sha256')
    .update(JSON.stringify([bun, server, db]))
    .digest('hex');
  return {
    ...(named ? { name } : {}),
    command: bun,
    args: ['run', server],
    env: { RECALL_DB_PATH: db, [marker]: 'v1:' + digest },
  };
}

export function inspectEmpryo(config: unknown) {
  if (!record(config)) throw Error('Invalid Empryo config');
  const root = config;
  const servers = config.mcpServers ?? [];
  if (config.mcpServers === null || (!record(servers) && !Array.isArray(servers)))
    throw Error('Invalid Empryo mcpServers');
  const named = Array.isArray(servers);
  const keyed = record(servers) ? servers : {};
  const entries = named
    ? servers.filter((item) => record(item) && item.name === name)
    : name in servers
      ? [keyed[name]]
      : [];
  if (entries.length > 1) throw Error('Ambiguous Empryo registration');
  const entry: unknown = entries[0];
  if (entries.length && !record(entry)) throw Error('Invalid Empryo registration');
  const item = record(entry) ? entry : {};
  const env = item.env ?? item.environment ?? {};
  if (!record(env)) throw Error('Invalid Empryo environment');
  const db = env.RECALL_DB_PATH || env.MEM_DB_PATH;
  const server: unknown = Array.isArray(item.args) ? item.args[1] : undefined;
  const paths =
    absolute(item.command) && absolute(server) && absolute(db)
      ? { bun: item.command, server, db }
      : undefined;
  const managed =
    paths &&
    Object.keys(item).length === (named ? 4 : 3) &&
    (!named || item.name === name) &&
    Array.isArray(item.args) &&
    item.args.length === 2 &&
    item.args[0] === 'run' &&
    item.env === env &&
    Object.keys(env).length === 2 &&
    env.RECALL_DB_PATH === db &&
    env[marker] === entryFor(paths, named).env[marker];
  const status = !entry
    ? 'absent'
    : item.disabled === true || item.enabled === false
      ? 'disabled'
      : managed
        ? 'managed'
        : 'external';
  const remote = !!(item.url || item.httpUrl || item.serverUrl);
  function replace(next?: Paths) {
    if (status !== 'absent' && !managed) throw Error('Refusing to replace external registration');
    const fresh = next && entryFor(next, named);
    if (named) {
      if (entry) servers.splice(servers.indexOf(entry), 1, ...(fresh ? [fresh] : []));
      else if (fresh) servers.push(fresh);
    } else if (fresh) keyed[name] = fresh;
    else delete keyed[name];
    root.mcpServers = servers;
  }
  return { status, remote, db, paths, replace };
}

export function readRegistration(home: string) {
  let raw: string;
  try {
    raw = readFileSync(empryoConfig(home), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const file = empryoConfig(home);
    if (lstatSync(file, {throwIfNoEntry:false}) || (lstatSync(dirname(file), {throwIfNoEntry:false}) && !existsSync(dirname(file)))) throw error;
    raw = '{}';
  }
  const config = parseJsonc(raw);
  return {config, scan: inspectEmpryo(config)};
}

export function empryoMigrationBlock(home: string): string | undefined {
  try {
    if (readRegistration(home).scan.status !== 'absent') {
      return 'Database migration is not supported while Empryo has a global recall-memory registration. Keep the current database in place.';
    }
  } catch {
    return 'Cannot verify Empryo registration. Check ~/.empryo/config.json before migrating.';
  }
}

function checkConfigPath(file: string) {
  for (const path of [dirname(file), file]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Refusing symlinked Empryo config');
  }
}

export function assertWritableEmpryo(file: string, raw: string) {
  checkConfigPath(file);
  try {
    JSON.parse(raw);
  } catch {
    throw Error('Cannot safely rewrite Empryo JSONC');
  }
}

export function planEmpryo(raw: string, mode: 'install' | 'update' | 'remove', paths?: Paths) {
  const config = parseJsonc(raw);
  const scan = inspectEmpryo(config);
  const change = scan.status === 'managed' || (mode === 'install' && scan.status === 'absent');
  if (!change) return { status: scan.status, text: raw };
  if (mode !== 'remove' && !paths) throw Error('Missing Empryo paths');
  const before = JSON.stringify(config);
  scan.replace(mode === 'remove' ? undefined : paths);
  return {
    status: mode === 'remove' ? 'removed' : 'managed',
    text: JSON.stringify(config) === before ? raw : JSON.stringify(config, null, 2) + '\n',
  };
}

function contents(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw Error('Expected regular Empryo file');
  return readFileSync(path, 'utf8');
}

export function skillNames(root: string) {
  const dir = join(root, 'shared/skills');
  return existsSync(dir)
    ? readdirSync(dir).filter((n) => /^do-recall-[a-z0-9-]+$/.test(n) && existsSync(join(dir, n, 'SKILL.md')))
    : [];
}

export function sharedSkill(home: string, id: string) {
  return ['.agents', '.claude', '.soulforge'].some((folder) =>
    existsSync(join(home, folder, 'skills', id, 'SKILL.md')),
  );
}

export function inheritedStop(home: string) {
  const path = join(home, '.claude/settings.json');
  if (!existsSync(path)) return false;
  const config = parseJsonc(readFileSync(path, 'utf8'));
  if (!record(config) || config.disableAllHooks || !record(config.hooks)) return false;
  const stop = config.hooks.Stop;
  return (
    Array.isArray(stop) &&
    stop.some(
      (rule) =>
        Array.isArray(rule?.hooks) &&
        rule.hooks.some(
          (hook: Config) =>
            hook?.type === 'command' &&
            typeof hook.command === 'string' &&
            hook.command.includes('RecallExtract.ts'),
        ),
    )
  );
}

export function reconcileEmpryo(
  home: string,
  root: string,
  mode: 'install' | 'update' | 'remove',
  paths: Paths,
) {
  const receipt = enrollment(root);
  const prior = contents(receipt);
  if (!prior && mode !== 'install') return 'not enrolled';
  const owned: unknown = JSON.parse(prior ?? '[]');
  if (
    !Array.isArray(owned) ||
    !owned.every((id) => typeof id === 'string' && /^do-recall-[a-z0-9-]+$/.test(id))
  )
    throw Error('Invalid Empryo receipt');
  const file = empryoConfig(home);
  checkConfigPath(file);
  const original = contents(file);
  const raw = original ?? '{}';
  const previous = inspectEmpryo(parseJsonc(raw));
  if (
    previous.paths &&
    (mode === 'update' ||
      (mode === 'install' &&
        paths.db === join(root, 'recall.db') &&
        !process.env.RECALL_DB_PATH &&
        !process.env.MEM_DB_PATH))
  ) {
    paths = { ...paths, db: previous.paths.db };
  }
  const { status, text } = planEmpryo(raw, mode, paths);
  if (text !== raw) assertWritableEmpryo(file, raw);
  const wanted = mode === 'remove' ? [] : skillNames(root).filter((id) => !sharedSkill(home, id));
  const keep: string[] = [];
  const changes: { link: string; target: string; add: boolean }[] = [];
  for (const id of new Set<string>([...owned, ...wanted])) {
    const link = join(home, '.empryo/skills', id, 'SKILL.md');
    const target = join(root, 'shared/skills', id, 'SKILL.md');
    for (const parent of [dirname(link), dirname(dirname(link))]) {
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('Unsafe Empryo skill directory');
    }
    const stat = lstatSync(link, { throwIfNoEntry: false });
    if (stat && !(owned.includes(id) && stat.isSymbolicLink() && readlinkSync(link) === target)) continue;
    const add = wanted.includes(id);
    if (add) keep.push(id);
    if (add !== !!stat) changes.push({ link, target, add });
  }
  const next = JSON.stringify(keep);
  const undo: (() => void)[] = [];
  const staged: ReturnType<typeof stageFileAtomic>[] = [];
  try {
    const stage = (path: string, data: string) => {
      mkdirSync(dirname(path), { recursive: true });
      const write = stageFileAtomic(path, data, existsSync(path) ? undefined : 0o600);
      staged.push(write);
      return write;
    };
    const config = text === raw ? undefined : stage(file, text);
    let recorded = prior;
    if (changes.some(change => change.add)) {
      recorded = JSON.stringify([...new Set([...owned, ...keep])]);
      if (recorded !== prior) {
        const pending = stage(receipt, recorded);
        if (contents(receipt) !== prior) throw Error('Empryo receipt changed');
        pending.commit();
        undo.push(() => {
          if (!pending.matchesTarget()) return;
          if (prior === undefined) unlinkSync(receipt);
          else stage(receipt, prior).commit();
        });
      }
    }
    const recordLinks = mode !== 'remove' && recorded !== next ? stage(receipt, next) : undefined;
    for (const { link, target, add } of changes) {
      if (add) {
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(target, link);
        undo.push(() => {
          if (readlinkSync(link) === target) unlinkSync(link);
        });
      } else {
        if (readlinkSync(link) !== target) throw Error('Empryo skill changed');
        unlinkSync(link);
        undo.push(() => symlinkSync(target, link));
      }
    }
    checkConfigPath(file);
    if (contents(file) !== original || contents(receipt) !== recorded) throw Error('Empryo files changed');
    if (config) {
      config.commit();
      undo.push(() => {
        if (!config.matchesTarget()) return;
        if (original === undefined) unlinkSync(file);
        else stage(file, original).commit();
      });
    }
    if (mode === 'remove') unlinkSync(receipt);
    else recordLinks?.commit();
    return status;
  } catch (error) {
    for (const rollback of undo.reverse()) rollback();
    throw error;
  } finally {
    for (const write of staged) write.cleanup();
  }
}
