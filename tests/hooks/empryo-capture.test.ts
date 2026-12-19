import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { Database } from 'bun:sqlite';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, join, relative } from 'path';
import { CAPTURE_MAX_BYTES, payloadBytes } from '../../hooks/lib/hosts/capture-door';
import { empryoHookPayloads, isEmpryoTranscript } from '../../hooks/lib/hosts/empryo/ambient-capture';

const REPO = join(import.meta.dir, '..', '..');
const CLI = join(REPO, 'src', 'index.ts');
const HOOKS = join(REPO, 'hooks');
const PRODUCTION_DB = join(homedir(), '.agents', 'Recall', 'recall.db');
const LATEST = 'empryoquokka812';
const EARLIER = 'empryoearlier812';
const HIDDEN = 'empryohidden812';
const CLAUDE_ONLY = 'claudeonly812';
const SIDE = 'empryoside812';
const STALE_TAB = 'empryostaletab812';

const roots: string[] = [];
const productionBefore = metadata(PRODUCTION_DB);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  expect(metadata(PRODUCTION_DB)).toEqual(productionBefore);
});

function metadata(path: string): { exists: boolean; size?: number; mtimeMs?: number; ino?: number } {
  if (!existsSync(path)) return { exists: false };
  const stat = statSync(path);
  return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino };
}

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await Bun.sleep(25);
  }
  throw new Error('Timed out waiting for the isolated extraction worker');
}

async function waitForWorker(db: Database): Promise<void> {
  const locks = db.query('SELECT 1 FROM extraction_locks LIMIT 1');
  await waitFor(() => !locks.get());
}

function isolationEnv(root: string, bin: string): NodeJS.ProcessEnv {
  const config = join(root, '.agents', 'Recall');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'config.json'), JSON.stringify({
    extraction: { automatic: { primary: { argv: [process.execPath, join(bin, 'extract.ts')], model: 'fixture' }, fallback: [] } },
  }));
  writeFileSync(join(bin, 'extract.ts'), 'process.exit(1);');
  return {
    ...process.env,
    JEV_RECALL_KEY: '',
    OLLAMA_URL: 'http://127.0.0.1:0',
    HOME: root,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    RECALL_DB_PATH: join(root, 'recall.db'),
    RECALL_HOME: join(root, 'recall-home'),
    RECALL_SKIP_LEGACY_DATA_MIGRATIONS: '1',
  };
}

function writeJsonl(path: string, lines: unknown[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
}

const MINUTE = 60_000;

function sessionLog(project: string, id = 'mvf812-abc', version = 1): string {
  const path = join(project, '.empryo', 'sessions', id, 'session.jsonl');
  const ui = (content: string, hidden?: boolean) => ({ id: 'x', role: 'r', content, timestamp: 1, ...(hidden ? { hidden } : {}) });
  writeJsonl(path, [
    { k: 'meta', v: version, id, cwd: project, host: 'desktop', startedAt: 1, seq: 1, ts: 1 },
    { k: 'user', tabId: 'old', turnId: 'o1', ui: ui(`Old tab ${STALE_TAB}`), seq: 2, ts: 1 },
    { k: 'assistant', tabId: 'old', turnId: 'o1', status: 'complete', ui: ui('Old tab answer.'), seq: 2, ts: 2 },
    { k: 'user', tabId: 'main', turnId: 't1', ui: ui(`Earlier ask ${EARLIER}`), seq: 2, ts: 30 * MINUTE },
    { k: 'tool-start', tabId: 'main', turnId: 't1', name: 'shell', args: { command: 'secret noise' }, seq: 3, ts: 30 * MINUTE + 1 },
    { k: 'assistant', tabId: 'main', turnId: 't1', status: 'complete', ui: ui('Earlier answer.'), seq: 4, ts: 30 * MINUTE + 2 },
    { k: 'user', tabId: 'tab2', turnId: 'link1', ui: ui(`Agent link ${HIDDEN}`, true), seq: 5, ts: 30 * MINUTE + 3 },
    { k: 'assistant', tabId: 'tab2', turnId: 'link1', status: 'complete', ui: ui('Acknowledged.'), seq: 6, ts: 30 * MINUTE + 4 },
    { k: 'user', tabId: 'side', turnId: 's1', ui: ui(`Side ask ${SIDE}`), seq: 7, ts: 30 * MINUTE + 5 },
    { k: 'user', tabId: 'main', turnId: 't2', ui: ui(`Remember ${LATEST} for Empryo.`), seq: 7, ts: 30 * MINUTE + 6 },
    { k: 'assistant', tabId: 'side', turnId: 's1', status: 'complete', ui: ui('Side answer.'), seq: 8, ts: 30 * MINUTE + 7 },
    { k: 'assistant', tabId: 'main', turnId: 't2', status: 'complete', ui: ui(`Stored ${LATEST}.`), seq: 8, ts: 30 * MINUTE + 8 },
    { k: 'user', tabId: 'main', turnId: 't3', ui: ui('Still running'), seq: 9, ts: 30 * MINUTE + 9 },
  ]);
  return path;
}

function recallShim(root: string): string {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const recall = join(bin, 'recall');
  writeFileSync(recall, `#!/bin/sh\nexec bun ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(recall, 0o755);
  return bin;
}

function search(env: NodeJS.ProcessEnv, term: string): string {
  const result = spawnSync('bun', [CLI, 'search', term, '-t', 'messages'], { env, encoding: 'utf-8' });
  expect(result.status).toBe(0);
  return result.stdout;
}

describe('Empryo session log payloads', () => {
  test('recognizes only Empryo session logs', () => {
    expect(isEmpryoTranscript('/p/.empryo/sessions/abc/session.jsonl')).toBe(true);
    expect(isEmpryoTranscript('/home/u/.claude/projects/-p/abc.jsonl')).toBe(false);
    expect(isEmpryoTranscript('/p/.empryo/sessions/abc/session.jsonl.bak')).toBe(false);
    expect(isEmpryoTranscript(undefined)).toBe(false);
  });

  test('Stop sends each recent tab its latest completed visible turn as harness empryo', () => {
    const project = join(tempRoot('recall-empryo-shape-'), 'Recall');
    const payloads = empryoHookPayloads(sessionLog(project), { hookEvent: 'Stop' });
    expect(payloads.map(payload => payload.text)).toEqual([
      `user: Side ask ${SIDE}\n\nassistant: Side answer.`,
      `user: Remember ${LATEST} for Empryo.\n\nassistant: Stored ${LATEST}.`,
    ]);
    for (const payload of payloads) {
      expect(payload).toMatchObject({
        contract: 1,
        harness: 'empryo',
        event: 'turn_end',
        session_id: 'mvf812-abc',
        cwd: project,
        project: 'Recall',
      });
    }
  });

  test('SessionEnd sends every completed turn but never hidden agent traffic or tool output', () => {
    const project = join(tempRoot('recall-empryo-end-'), 'Recall');
    const [payload, ...rest] = empryoHookPayloads(sessionLog(project), { hookEvent: 'SessionEnd' });
    expect(rest).toEqual([]);
    expect(payload?.event).toBe('session_end');
    for (const kept of [STALE_TAB, EARLIER, SIDE, LATEST]) expect(payload?.text).toContain(kept);
    expect(payload?.text).not.toContain(HIDDEN);
    expect(payload?.text).not.toContain('secret noise');
    expect(payload?.text).not.toContain('Still running');
  });

  test('oversized SessionEnd keeps the newest turns whose escaped JSON fits the door', () => {
    const project = join(tempRoot('recall-empryo-cap-'), 'Recall');
    const path = join(project, '.empryo', 'sessions', 'mvf812-big', 'session.jsonl');
    const quotes = '"'.repeat(9 * 1024 * 1024);
    const lines: unknown[] = [{ k: 'meta', v: 1, id: 'mvf812-big', cwd: project }];
    for (const [n, marker] of ['oldestturn812', 'middleturn812', 'newestturn812'].entries()) {
      lines.push({ k: 'user', tabId: 'main', turnId: `t${n}`, ui: { content: `${marker} ${quotes}` }, ts: n * 10 });
      lines.push({ k: 'assistant', tabId: 'main', turnId: `t${n}`, status: 'complete', ui: { content: 'ok' }, ts: n * 10 + 1 });
    }
    writeJsonl(path, lines);

    const [payload] = empryoHookPayloads(path, { hookEvent: 'SessionEnd' });
    expect(payload).toBeDefined();
    // Two turns of raw text fit the cap, so a raw-byte budget would keep the middle turn too.
    expect(Buffer.byteLength(payload!.text, 'utf-8') * 2).toBeLessThan(CAPTURE_MAX_BYTES);
    expect(payloadBytes(payload!)).toBeLessThanOrEqual(CAPTURE_MAX_BYTES);
    expect(payload!.text).toContain('newestturn812');
    expect(payload!.text).not.toContain('middleturn812');
    expect(payload!.text).not.toContain('oldestturn812');
  }, 30_000);

  test.each([false, true])('resolves a linked worktree without changing cwd (bare: %s)', bare => {
    const root = tempRoot('recall-empryo-tree-');
    const project = join(root, bare ? 'AmbientMusic.git' : 'AmbientMusic');
    const cwd = join(bare ? root : project, '.worktrees', 'review-fixes');
    expect(spawnSync('git', ['init', ...(bare ? ['--bare'] : []), project]).status).toBe(0);
    expect(spawnSync('git', ['-C', project, 'worktree', 'add', '--orphan', '-b', 'review', cwd]).status).toBe(0);
    expect(empryoHookPayloads(sessionLog(cwd))[0]).toMatchObject({ cwd, project: 'AmbientMusic' });
  });

  test('rejects one-way worktree metadata, relative paths and inherited Git directories', () => {
    const root = tempRoot('recall-empryo-ownership-');
    const victim = join(root, 'VictimProject');
    const other = join(root, 'other');
    const cwd = join(root, 'untrusted');
    const fake = join(cwd, 'fake');
    mkdirSync(fake, { recursive: true });
    expect(spawnSync('git', ['init', victim]).status).toBe(0);
    expect(spawnSync('git', ['-C', victim, 'worktree', 'add', '--orphan', '-b', 'review', other]).status).toBe(0);
    const log = sessionLog(cwd);
    writeFileSync(join(cwd, '.git'), 'gitdir: ./fake\n');
    writeFileSync(join(fake, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(fake, 'commondir'), join(victim, '.git') + '\n');
    const project = (dir: string) => empryoHookPayloads(log, { cwd: dir })[0].project;
    expect(project(cwd)).toBe('untrusted');
    expect(project(relative(process.cwd(), other))).toBe('other');
    const link = readFileSync(join(other, '.git'), 'utf8');
    writeFileSync(join(cwd, '.git'), link);
    expect(project(cwd)).toBe('untrusted');
    const odd = join(root, 'wrong', '.git\nactual');
    expect(spawnSync('git', ['init', odd]).status).toBe(0);
    expect(project(odd)).toBe(basename(odd));
    const previous = process.env.GIT_DIR;
    try {
      process.env.GIT_DIR = link.slice('gitdir: '.length).trim();
      expect(project(root)).toBe(basename(root));
    } finally {
      if (previous === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previous;
    }
  });

  test('an unknown log version captures nothing', () => {
    const project = join(tempRoot('recall-empryo-version-'), 'Recall');
    expect(empryoHookPayloads(sessionLog(project, 'mvf812-v2', 2))).toEqual([]);
  });
});

describe('Empryo through the Claude Stop hook', () => {
  test('native replay replaces only matching legacy turns across the upgrade', () => {
    const root = tempRoot('recall-empryo-upgrade-');
    const env = isolationEnv(root, recallShim(root));
    const path = join(root, '.empryo', 'sessions', 's1', 'session.jsonl');
    const rows: unknown[] = [{ k: 'meta', v: 1, id: 's1', cwd: root }];
    const capture = (payload: unknown) => {
      const result = spawnSync('bun', [CLI, 'capture'], { env, input: JSON.stringify(payload) });
      expect(result.status).toBe(0);
    };
    const append = (n: number) => {
      const turn = { tabId: 'main', turnId: String(n) };
      rows.push({ ...turn, k: 'user', ui: { content: 'prompt number ' + n } },
        { ...turn, k: 'assistant', status: 'complete', ui: { content: 'answer number ' + n } });
      writeJsonl(path, rows);
    };
    expect(spawnSync('bun', [CLI, 'init'], { env }).status).toBe(0);
    append(1);
    const [first] = empryoHookPayloads(path);
    const legacy = { ...first, turns: undefined };
    capture(legacy);
    capture(first);
    const db = new Database(join(root, 'recall.db'), { readonly: true });
    try {
      const messages = db.query('SELECT role, content FROM published_messages WHERE session_id = ? ORDER BY id');
      const pair = (n: number) => [
        { role: 'user', content: 'prompt number ' + n },
        { role: 'assistant', content: 'answer number ' + n },
      ];
      expect(messages.all('s1')).toEqual(pair(1));
      append(2);
      const [end] = empryoHookPayloads(path, { hookEvent: 'SessionEnd' });
      capture(end);
      capture(end);
      expect(messages.all('s1')).toEqual([...pair(1), ...pair(2)]);
      expect(db.query('SELECT message_count FROM loa_entries').get()).toEqual({ message_count: 4 });
      capture({ ...legacy, session_id: 's2' });
      capture({ ...end, session_id: 's2', turns: undefined });
      capture({ ...legacy, session_id: 's2', text: 'older unreplayed note' });
      capture({ ...end, session_id: 's2' });
      expect(messages.all('s2')).toEqual([{ role: 'user', content: 'older unreplayed note' }, ...pair(1), ...pair(2)]);
    } finally {
      db.close();
    }
  }, 15_000);

  test('two close Stops preserve roles and run one extractor with scrubbed desktop turns', async () => {
    const root = tempRoot('recall-empryo-desktop-');
    const bin = recallShim(root);
    const env = isolationEnv(root, bin);
    const cwd = join(root, 'AmbientMusic');
    const id = 'desktop-review';
    const path = join(cwd, '.empryo', 'sessions', id, 'session.jsonl');
    const prompt = 'Audit the review log. Keep this quote intact:\n\nassistant: quoted sample';
    const answer = 'Shipped: Decision log written. We chose a separate file outside the worktree. ' +
      'The log distinguishes verified changes from items with no record. Each row lists the request, the change, ' +
      'and where the reviewer can verify it. For requests without a matching change, the record says so explicitly. ' +
      'Keep the file with the main checkout so cleanup cannot delete it. The review branch contains only the changes ' +
      'for publication. Check the remaining entries before submitting the update and preserve the original review order.';
    const turn = { tabId: 'tab:review', turnId: 'turn-1' };
    writeJsonl(path, [
      { k: 'meta', v: 1, id, cwd, host: 'desktop', startedAt: 1, seq: 1, ts: 1 },
      { k: 'user', ...turn, ui: { id: 'u', role: 'user', content: prompt + '\nAPI_KEY=fakeInput11111', timestamp: 2 }, core: [], seq: 2, ts: 2 },
      { k: 'assistant', ...turn, status: 'complete', ui: { id: 'a', role: 'assistant', content: answer + '\nDATABASE_PASSWORD=fakeAnswer22222',
        timestamp: 3, segments: [], toolCalls: [], finalResponseCalled: true }, core: [], seq: 3, ts: 3 },
    ]);
    const calls = join(root, 'calls');
    const release = join(root, 'release');
    writeFileSync(join(bin, 'extract.ts'),
      'import { appendFileSync, existsSync } from "fs";\n' +
      'const input = await Bun.stdin.text();\n' +
      'appendFileSync(process.env.HOME + "/calls", process.ppid + "\\n");\n' +
      'if (/fakeInput11111|fakeAnswer22222/.test(input)) process.exit(1);\n' +
      'for (let i = 0; i < 250 && !existsSync(process.env.HOME + "/release"); i++) await Bun.sleep(20);\n' +
      'if (!input.includes("Audit the review log") || !input.includes("Shipped: Decision log written")) process.exit(1);\n' +
      'console.log(' + JSON.stringify([
        '## ONE SENTENCE SUMMARY', 'The review log records verified changes separately from entries that lack supporting evidence.',
        '## MAIN IDEAS', '- Retain the audit trail when deleting a temporary checkout after the review is complete.',
        '## DECISIONS MADE', '- Store the decision log outside the worktree so that removing it cannot destroy the record of verified changes.',
      ].join('\n')) + ');', { mode: 0o755 });
    expect(spawnSync('bun', [CLI, 'init'], { env }).status).toBe(0);
    const input = JSON.stringify({ hook_event_name: 'Stop', session_id: id, transcript_path: path, cwd });
    const stop = () => spawnSync('bun', [join(HOOKS, 'RecallExtract.ts')], { input, env });
    expect(stop().status).toBe(0);
    const db = new Database(join(root, 'recall.db'), { readonly: true });
    try {
      await waitFor(() => existsSync(calls));
      const worker = Number(readFileSync(calls, 'utf8').trim());
      const lock = db.query('SELECT pid FROM extraction_locks WHERE conversation_path = ?');
      expect(lock.get(path)).toEqual({ pid: worker });
      expect(stop().status).toBe(0);
      expect(lock.get(path)).toEqual({ pid: worker });
      writeFileSync(release, '');
      await waitForWorker(db);
      expect(readFileSync(calls, 'utf8')).toBe(worker + '\n');
      expect(db.query('SELECT role, content FROM published_messages ORDER BY id').all()).toEqual([
        { role: 'user', content: prompt + '\nAPI_KEY=[REDACTED:generic-assignment]' },
        { role: 'assistant', content: answer + '\nDATABASE_PASSWORD=[REDACTED:generic-assignment]' },
      ]);
      expect(db.query('SELECT fabric_extract FROM loa_entries WHERE tags = ?').get('automatic-capture,empryo')).toMatchObject({
        fabric_extract: expect.stringContaining('Final response covered: Shipped: Decision log written'),
      });
      const decision = db.query('SELECT decision FROM decisions WHERE session_id = ?');
      expect(db.query('SELECT count(*) AS n FROM breadcrumbs').get()).toEqual({ n: 1 });
      expect(decision.all(id)).toEqual([{ decision: expect.stringContaining('outside the worktree') }]);
      const [end] = empryoHookPayloads(path, { hookEvent: 'SessionEnd' });
      expect(spawnSync('bun', [CLI, 'capture'], { env, input: JSON.stringify(end) }).status).toBe(0);
      expect(db.query('SELECT count(*) AS n FROM published_messages').get()).toEqual({ n: 2 });
      expect(db.query('SELECT count(*) AS n FROM loa_entries').get()).toEqual({ n: 1 });
    } finally {
      writeFileSync(release, '');
      await waitForWorker(db);
      db.close();
    }
  }, 15_000);

  test('a hooks tree without src stores each recent tab turn and no unrelated Claude transcript', async () => {
    const root = tempRoot('recall-empryo-stop-');
    // Installed hooks are a copy with no src/ beside them; run that shape.
    const hooks = join(root, 'installed', 'hooks');
    cpSync(HOOKS, hooks, { recursive: true });
    const env = isolationEnv(root, recallShim(root));
    expect(spawnSync('bun', [CLI, 'init'], { env, encoding: 'utf-8' }).status).toBe(0);

    const project = join(root, 'Recall');
    const transcript = sessionLog(project);
    writeJsonl(join(root, '.claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), 'stale.jsonl'), [
      { type: 'user', sessionId: 'stale', cwd: project, message: { role: 'user', content: `Old ${CLAUDE_ONLY}` } },
      { type: 'assistant', sessionId: 'stale', cwd: project, message: { role: 'assistant', content: 'Old reply.' } },
    ]);

    const hook = spawnSync('bun', [join(hooks, 'RecallExtract.ts')], {
      input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'mvf812-abc', transcript_path: transcript, cwd: project }),
      env,
      encoding: 'utf-8',
      timeout: 30_000,
    });
    expect(hook.status).toBe(0);

    expect(search(env, LATEST)).toContain(LATEST);
    expect(search(env, SIDE)).toContain(SIDE);
    expect(search(env, EARLIER)).not.toContain(EARLIER);
    expect(search(env, STALE_TAB)).not.toContain(STALE_TAB);
    expect(search(env, CLAUDE_ONLY)).not.toContain(CLAUDE_ONLY);

    const db = new Database(join(root, 'recall.db'), { readonly: true });
    try {
      await waitForWorker(db);
      const loa = db.query<{ tags: string }, []>('SELECT tags FROM loa_entries').all();
      expect(loa).toEqual([{ tags: 'automatic-capture,empryo' }]);
    } finally {
      db.close();
    }
  }, 30_000);
});
