import { describe, expect, test } from 'bun:test';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveDbPath } from '../hooks/lib/db-path';
import { ingestCaptureText, validateCapturePayload } from '../src/commands/capture';
import { closeDb, initDb } from '../src/db/connection';
import {
  captureOmpSessionStop,
  curatedSnapshotBehind,
  dumpOmpSession,
  exclusiveLoaLock,
  MAX_OMP_STDIN_BYTES,
  runBoundedChild,
  spawnLoaOmpEnd,
  type OmpExtensionContext,
} from '../hosts/omp/recall';

function uiCtx(
  notify: (message: string, type?: string) => void,
  extras: Partial<OmpExtensionContext> = {},
): OmpExtensionContext {
  return {
    cwd: '/work/Recall',
    hasUI: true,
    ui: { notify },
    sessionManager: {
      getSessionId: () => 'sess-1',
      getBranch: () => [{ type: 'message', id: 'a', message: { role: 'user', content: 'hi' } }],
    },
    ...extras,
  };
}

/** Fifth capture arg: Curated snapshot already matches, so do not spawn. */
const curatedCurrent = () => false;

describe('omp native extension', () => {
  test('nonzero child warns via ui.notify without transcript', async () => {
    const messages: string[] = [];
    await captureOmpSessionStop({}, uiCtx((message) => messages.push(message)), undefined, async () => 1);
    expect(messages).toEqual(['Recall omp capture failed']);
    expect(messages.join('')).not.toContain('hi');
  });

  test('large tool output does not block capture of small conversation text', async () => {
    let stdin = '';
    await captureOmpSessionStop({}, uiCtx(() => {}, {
      sessionManager: {
        getSessionId: () => 'sess-tools',
        getBranch: () => [
          { type: 'message', id: 'u1', message: { role: 'user', content: 'keep this question' } },
          {
            type: 'message',
            id: 'r1',
            message: { role: 'toolResult', content: [{ type: 'text', text: 'x'.repeat(MAX_OMP_STDIN_BYTES) }] },
          },
        ],
      },
    }), undefined, async (_file, _args, childStdin) => {
      stdin = childStdin;
      return 0;
    }, curatedCurrent);
    expect(JSON.parse(stdin).text).toBe('keep this question');
  });

  test('oversize conversation text is trimmed and still captured', async () => {
    const messages: string[] = [];
    let spawned = false;
    let stdin = '';
    const head = 'HEAD_KEEP_omp_capture';
    const tail = 'TAIL_KEEP_omp_capture';
    await captureOmpSessionStop(
      {},
      uiCtx((message) => messages.push(message), {
        sessionManager: {
          getSessionId: () => 'sess-big',
          getBranch: () => [
            {
              type: 'message',
              id: 'u1',
              message: { role: 'user', content: `${head}${'x'.repeat(MAX_OMP_STDIN_BYTES)}${tail}` },
            },
          ],
        },
      }),
      undefined,
      async (_file, _args, childStdin) => {
        spawned = true;
        stdin = childStdin;
        return 0;
      }, curatedCurrent);
    expect(spawned).toBe(true);
    expect(Buffer.byteLength(stdin, 'utf8')).toBeLessThanOrEqual(MAX_OMP_STDIN_BYTES);
    const payload = JSON.parse(stdin);
    expect(payload.text.startsWith(head)).toBe(true);
    expect(payload.text.endsWith(tail)).toBe(true);
    expect(payload.text).toContain('[Recall omp capture truncated]');
    expect(messages[0]).toMatch(/^Recall omp capture truncated: \d+ bytes dropped$/);
    expect(Number(messages[0].match(/(\d+)/)?.[1])).toBeGreaterThan(0);
  });

  test('escaped oversize text keeps head and tail, not only the marker', async () => {
    let stdin = '';
    const head = 'HEAD_ESC_omp';
    const tail = 'TAIL_ESC_omp';
    // Quote and backslash expand 2x in JSON. A plain char every third keeps a correct fit above half the limit.
    const unit = '"\\a';
    const content = `${head}${unit.repeat(Math.ceil(MAX_OMP_STDIN_BYTES * 0.7 / unit.length))}${tail}`;
    await captureOmpSessionStop(
      {},
      uiCtx(() => {}, {
        sessionManager: {
          getSessionId: () => 'sess-esc',
          getBranch: () => [
            { type: 'message', id: 'u1', message: { role: 'user', content } },
          ],
        },
      }),
      undefined,
      async (_file, _args, childStdin) => {
        stdin = childStdin;
        return 0;
      }, curatedCurrent);
    expect(Buffer.byteLength(stdin, 'utf8')).toBeLessThanOrEqual(MAX_OMP_STDIN_BYTES);
    const payload = JSON.parse(stdin);
    expect(payload.text.startsWith(head)).toBe(true);
    expect(payload.text.endsWith(tail)).toBe(true);
    expect(payload.text).toContain('[Recall omp capture truncated]');
    expect(payload.text.length).toBeGreaterThan(MAX_OMP_STDIN_BYTES / 2);
  });

  test('trim does not keep a secret fragment split off its password= key', async () => {
    let stdin = '';
    const secret = `k9Qx7mP2vL8nR4wT6yU0zA1bC3dE5fH7${'m'.repeat(180)}`;
    const cut = Math.floor(MAX_OMP_STDIN_BYTES * 0.6);
    const content = `${'x'.repeat(cut - 200)} password=${secret} ${'y'.repeat(MAX_OMP_STDIN_BYTES)}`;
    await captureOmpSessionStop(
      {},
      uiCtx(() => {}, {
        sessionManager: {
          getSessionId: () => 'sess-secret',
          getBranch: () => [{
            type: 'message',
            id: 'u1',
            message: { role: 'user', content },
          }],
        },
      }),
      undefined,
      async (_file, _args, childStdin) => {
        stdin = childStdin;
        return 0;
      }, curatedCurrent);
    expect(Buffer.byteLength(stdin, 'utf8')).toBeLessThanOrEqual(MAX_OMP_STDIN_BYTES);
    const text = JSON.parse(stdin).text as string;
    expect(text).toContain('[Recall omp capture truncated]');
    expect(text).toContain('[REDACTED:generic-assignment]');
    for (let index = 0; index + 12 <= secret.length; index++) {
      expect(text).not.toContain(secret.slice(index, index + 12));
    }
  }, 60_000);

  test('session_stop sends ordered branch text through recall capture', async () => {
    let args: readonly string[] = [];
    let stdin = '';
    await captureOmpSessionStop({}, uiCtx(() => {}, {
      sessionManager: {
        getSessionId: () => 'sess-order',
        getBranch: () => [
          { type: 'message', id: 'u1', message: { role: 'user', content: 'first leaf' } },
          { type: 'tool', id: 't1' },
          {
            type: 'message',
            id: 'a1',
            message: { role: 'assistant', content: [{ type: 'text', text: 'second leaf' }] },
          },
        ],
      },
    }), undefined, async (_file, childArgs, childStdin) => {
      args = childArgs;
      stdin = childStdin;
      return 0;
    }, curatedCurrent);
    expect(args[0]?.endsWith('/dist/index.js')).toBe(true);
    expect(args[0]).not.toContain('/hosts/dist/');
    expect(args[1]).toBe('capture');
    expect(args).not.toContain('host-hook');
    const payload = JSON.parse(stdin);
    expect(payload).toMatchObject({
      contract: 1,
      harness: 'omp',
      event: 'turn_end',
      session_id: 'sess-order',
      cwd: '/work/Recall',
    });
    expect(payload.text.indexOf('first leaf')).toBeLessThan(payload.text.indexOf('second leaf'));
    expect(payload.text).not.toContain('t1');
  });

  test('skill launches keep the submitted prompt, drop the skill body, and warn once when it is missing', async () => {
    const skill = (id: string, details: unknown, attribution = 'user', customType = 'skill-prompt') => ({
      type: 'custom_message', id, customType, attribution, content: 'SKILL_BODY', details,
    });
    const captured: string[] = [];
    const warnings: string[] = [];
    const capture = (sessionId: string, branch: unknown[]) => captureOmpSessionStop(
      {},
      uiCtx(message => warnings.push(message), { sessionManager: { getSessionId: () => sessionId, getBranch: () => branch } }),
      undefined,
      async (_file, _args, stdin) => {
        captured.push(JSON.parse(stdin).text);
        return 0;
      },
      curatedCurrent,
    );
    const branch = [
      skill('s1', { name: 'do-regroup', prompt: 'run /skill:do-regroup password=abcdefghijk' }),
      { type: 'message', id: 'a1', message: { role: 'assistant', content: 'regroup reply' } },
      skill('s2', { name: 'autoloaded', prompt: 'AUTOLOADED' }, 'agent'),
      skill('c1', { name: 'advisor', prompt: 'ADVISOR_NOTE' }, 'user', 'advisor'),
    ];
    const expected = 'run /skill:do-regroup password=[REDACTED:generic-assignment]\n\nregroup reply';

    await capture('sess-skill', branch);
    expect(captured).toEqual([expected]);
    expect(warnings).toEqual([]);

    const unrecorded = [...branch, skill('s3', { name: 'do-commit', args: 'land' }), skill('s4', null), { ...skill('s5', { name: 'x', prompt: 'UNKNOWN_SENDER' }), attribution: undefined }];
    await capture('sess-skill-old', unrecorded);
    await capture('sess-skill-old', unrecorded);
    expect(captured).toEqual([expected, expected, expected]);
    expect(warnings).toEqual(['Recall omp capture: could not identify the submitted prompt of a skill launch, so it was not saved']);
  });

  test('malformed branch does not spawn', async () => {
    const messages: string[] = [];
    let spawned = false;
    await captureOmpSessionStop({}, uiCtx(message => messages.push(message), {
      sessionManager: {
        getSessionId: () => 'sess-bad',
        getBranch: () => [null],
      },
    }), undefined, async () => {
      spawned = true;
      return 0;
    });
    expect(spawned).toBe(false);
    expect(messages).toEqual(['Recall omp capture failed']);
  });

  test('headless failure writes stderr and logger, not notify', async () => {
    const logs: string[] = [];
    const ctx: OmpExtensionContext = {
      cwd: '/work',
      hasUI: false,
      sessionManager: {
        getSessionId: () => 'sess-1',
        getBranch: () => [{ type: 'message', id: 'a', message: { role: 'user', content: 'hi' } }],
      },
    };
    const stderrWrite = process.stderr.write.bind(process.stderr);
    let stderr = '';
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stderr.write;
    try {
      await captureOmpSessionStop(
        {},
        ctx,
        { on() {}, logger: { warn: message => logs.push(message) } },
        async () => 1,
      );
    } finally {
      process.stderr.write = stderrWrite;
    }
    expect(logs).toEqual(['Recall omp capture failed']);
    expect(stderr).toContain('Recall omp capture failed');
  });

  test('aborted signal skips spawn and warns cancelled', async () => {
    const messages: string[] = [];
    let spawned = false;
    const ac = new AbortController();
    ac.abort();
    await captureOmpSessionStop(
      { signal: ac.signal },
      uiCtx((message) => messages.push(message)),
      undefined,
      async () => {
        spawned = true;
        return 0;
      },
    );
    expect(spawned).toBe(false);
    expect(messages).toEqual(['Recall omp capture cancelled']);
  });

  test('hung child is killed by abort and does not hang', async () => {
    // Real subprocess SIGTERM: fake timers cannot kill a bun child.
    const ac = new AbortController();
    const pending = runBoundedChild(
      process.execPath,
      ['-e', 'await Bun.sleep(60_000)'],
      '',
      ac.signal,
    );
    ac.abort();
    const code = await pending;
    expect(code).not.toBe(0);
  });

  test.skipIf(process.platform === 'win32')('abort kills a TERM-resistant grandchild after its parent exits', async () => {
    const ac = new AbortController();
    let pid = 0;
    const run = runBoundedChild('/bin/sh', [
      '-c', 'trap "" TERM; sleep 15 </dev/null >/dev/null 2>&1 & echo $!; trap - TERM; wait',
    ], '', ac.signal, chunk => {
      pid = Number(chunk.trim());
      ac.abort();
    });
    try {
      await run;
      expect(pid).toBeGreaterThan(1);
      const running = () => {
        const ps = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)]);
        return ps.exitCode === 0 && !ps.stdout.toString().trim().startsWith('Z');
      };
      for (let i = 0; i < 40 && running(); i++) await Bun.sleep(25);
      expect(running()).toBe(false);
    } finally {
      if (pid > 1) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
  });

  test('in-flight abort cancels a hung runChild', async () => {
    const messages: string[] = [];
    const ac = new AbortController();
    await captureOmpSessionStop(
      { signal: ac.signal },
      uiCtx(message => messages.push(message)),
      undefined,
      (_file, _args, _stdin, signal) => {
        const { promise, resolve } = Promise.withResolvers<number | null>();
        signal.addEventListener('abort', () => resolve(null), { once: true });
        ac.abort();
        return promise;
      },
    );
    expect(messages).toEqual(['Recall omp capture cancelled']);
  });

  test('recall_dump writes nothing unless the user confirms in the UI', async () => {
    let spawned = 0;
    const child = async () => { spawned++; return 0; };
    const declined = await dumpOmpSession({ title: 't' }, uiCtx(() => {}, {
      ui: { notify: () => {}, confirm: async () => false },
    }), undefined, child);
    const headless = await dumpOmpSession({ title: 't' }, uiCtx(() => {}, { hasUI: false }), undefined, child);
    expect(spawned).toBe(0);
    expect(declined.content[0].text).toContain('declined');
    expect(headless.content[0].text).toContain('nothing was saved');
  });

  test('already cancelled dump skips confirmation and child dispatch', async () => {
    let confirmed = false;
    let spawned = false;
    const result = await dumpOmpSession({ title: 't' }, uiCtx(() => {}, {
      ui: { notify: () => {}, confirm: async () => { confirmed = true; return true; } },
    }), AbortSignal.abort(), async () => { spawned = true; return 0; });
    expect(confirmed).toBe(false);
    expect(spawned).toBe(false);
    expect(result.content[0].text).toBe('Recall dump cancelled');
  });

  test('abort dismisses pending confirmation and finishes the dump without spawning', async () => {
    const ac = new AbortController();
    const confirmation = Promise.withResolvers<boolean>();
    let dialogOpen = false;
    let spawned = false;
    const pending = dumpOmpSession({ title: 't' }, uiCtx(() => {}, {
      ui: {
        notify: () => {},
        confirm: (_title, _message, options) => {
          dialogOpen = true;
          options?.signal?.addEventListener('abort', () => {
            dialogOpen = false;
            confirmation.resolve(false);
          }, { once: true });
          return confirmation.promise;
        },
      },
    }), ac.signal, async () => { spawned = true; return 0; });
    try {
      expect(dialogOpen).toBe(true);
      ac.abort();
      expect(dialogOpen).toBe(false);
      const result = await pending;
      expect(spawned).toBe(false);
      expect(result.content[0].text).toBe('Recall dump cancelled');
    } finally {
      ac.abort();
      confirmation.resolve(false);
      await pending;
    }
  });

  test.each(['approve', 'reject'] as const)('cancellation takes precedence when confirmation settles with %s', async outcome => {
    const ac = new AbortController();
    let spawned = false;
    const result = await dumpOmpSession({ title: 't' }, uiCtx(() => {}, {
      ui: {
        notify: () => {},
        confirm: async () => {
          ac.abort();
          if (outcome === 'reject') throw ac.signal.reason;
          return true;
        },
      },
    }), ac.signal, async () => { spawned = true; return 0; });
    expect(spawned).toBe(false);
    expect(result.content[0].text).toBe('Recall dump cancelled');
  });

  test.each(['capture', 'dump'] as const)('%s skips child dispatch when branch reading aborts the signal', async action => {
    const ac = new AbortController();
    const messages: string[] = [];
    let spawned = false;
    const ctx = uiCtx(message => messages.push(message), {
      ui: { notify: message => messages.push(message), confirm: async () => true },
      sessionManager: {
        getSessionId: () => 'sess-cancelled',
        getBranch: () => {
          ac.abort();
          return [{ type: 'message', id: 'u1', message: { role: 'user', content: 'hi' } }];
        },
      },
    });
    const child = async () => { spawned = true; return 0; };
    if (action === 'capture') {
      await captureOmpSessionStop({ signal: ac.signal }, ctx, undefined, child);
      expect(messages).toEqual(['Recall omp capture cancelled']);
    } else {
      const result = await dumpOmpSession({ title: 't' }, ctx, ac.signal, child);
      expect(result.content[0].text).toBe('Recall dump cancelled');
    }
    expect(spawned).toBe(false);
  });

  test('already cancelled bounded child never attempts to execute a missing command', async () => {
    await expect(runBoundedChild(
      `${import.meta.dir}/missing-omp-child`,
      [],
      '',
      AbortSignal.abort(),
    )).resolves.toBeNull();
  });

  test('spawns loa omp-end only when the curated snapshot is behind and unlocked', async () => {
    const home = mkdtempSync(join(tmpdir(), 'recall-omp-loa-'));
    const previous = process.env.RECALL_HOME;
    process.env.RECALL_HOME = home;
    try {
      const session = () => ({
        sessionManager: {
          getSessionId: () => 'sess-loa',
          getBranch: () => [{ type: 'message', id: 'u1', message: { role: 'user', content: 'turn' } }],
        },
      });
      const ok = async () => 0;
      const spawned: string[] = [];
      const spawn = (sessionId: string) => { spawned.push(sessionId); };

      await captureOmpSessionStop({}, uiCtx(() => {}, session()), undefined, ok, curatedCurrent, () => true, spawn);
      expect(spawned).toEqual([]);

      writeFileSync(join(home, 'omp-loa-sess-loa.pid'), 'held');
      await captureOmpSessionStop({}, uiCtx(() => {}, session()), undefined, ok, () => true, exclusiveLoaLock, spawn);
      expect(spawned).toEqual([]);
      rmSync(join(home, 'omp-loa-sess-loa.pid'));

      let lockedBeforeSpawn = false;
      await captureOmpSessionStop({}, uiCtx(() => {}, session()), undefined, ok, () => true, exclusiveLoaLock, (id) => {
        lockedBeforeSpawn = existsSync(join(home, `omp-loa-${id}.pid`));
        spawned.push(id);
      });
      expect(lockedBeforeSpawn).toBe(true);
      expect(spawned).toEqual(['sess-loa']);

      await captureOmpSessionStop({}, uiCtx(() => {}, session()), undefined, async () => 1, () => true, () => {
        throw new Error('lock should not run');
      }, spawn);
      expect(spawned).toEqual(['sess-loa']);

      const messages: string[] = [];
      rmSync(join(home, 'omp-loa-sess-loa.pid'));
      await captureOmpSessionStop({}, uiCtx(message => messages.push(message), session()), undefined, ok, () => true, exclusiveLoaLock, () => {
        throw new Error('spawn failed');
      });
      expect(messages).toEqual(['Recall omp curated extract failed']);
      expect(existsSync(join(home, 'omp-loa-sess-loa.pid'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.RECALL_HOME;
      else process.env.RECALL_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('--no-session chats are not captured; saved chats are', async () => {
    const captured: string[] = [];
    const capture = (getSessionFile: () => string | undefined) => captureOmpSessionStop({}, uiCtx(() => {}, {
      sessionManager: {
        getSessionId: () => 'sess-file',
        getSessionFile,
        getBranch: () => [{ type: 'message', id: 'u1', message: { role: 'user', content: 'hi' } }],
      },
    }), undefined, async (_file, _args, stdin) => {
      captured.push(JSON.parse(stdin).text);
      return 0;
    }, curatedCurrent);
    await capture(() => undefined);
    expect(captured).toEqual([]);
    await capture(() => '/sessions/saved.jsonl');
    expect(captured).toEqual(['hi']);
  });

  test('curation stays off until config.json opts in', async () => {
    const home = mkdtempSync(join(tmpdir(), 'recall-omp-optin-'));
    const previous = { HOME: process.env.HOME, RECALL_DB_PATH: process.env.RECALL_DB_PATH, RECALL_HOME: process.env.RECALL_HOME };
    closeDb();
    process.env.HOME = home;
    process.env.RECALL_DB_PATH = join(home, 'recall.db');
    process.env.RECALL_HOME = home;
    try {
      initDb();
      const spawned: string[] = [];
      const capture = () => captureOmpSessionStop({}, uiCtx(() => {}), undefined, async (_file, _args, stdin) => {
        ingestCaptureText(validateCapturePayload(JSON.parse(stdin)));
        return 0;
      }, undefined, undefined, id => { spawned.push(id); });

      await capture();
      expect(curatedSnapshotBehind('sess-1')).toBe(true);
      expect(spawned).toEqual([]);

      mkdirSync(join(home, '.agents', 'Recall'), { recursive: true });
      writeFileSync(
        join(home, '.agents', 'Recall', 'config.json'),
        JSON.stringify({ extractor: { curated: { id: 'fabric', auto: true } } }),
      );
      await capture();
      expect(spawned).toEqual(['sess-1']);
    } finally {
      closeDb();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('detached loa spawn ignores stdio and unrefs', () => {
    let args: unknown[] = [];
    let unrefed = false;
    spawnLoaOmpEnd('sess-x', ((file, argv, opts) => {
      args = [file, argv, opts];
      return { unref() { unrefed = true; }, once() { return this; } };
    }) as typeof spawn);
    expect(args[0]).toBe('bun');
    expect(args[1]).toEqual([expect.stringContaining('dist/index.js'), 'loa', 'omp-end', '--auto', 'sess-x']);
    expect(args[2]).toEqual({ detached: true, stdio: 'ignore' });
    expect(unrefed).toBe(true);
  });

  test('async spawn error releases the lock and warns', async () => {
    const home = mkdtempSync(join(tmpdir(), 'recall-omp-spawn-err-'));
    const previous = process.env.RECALL_HOME;
    process.env.RECALL_HOME = home;
    try {
      const messages: string[] = [];
      const { promise, resolve } = Promise.withResolvers<void>();
      await captureOmpSessionStop({}, uiCtx(message => {
        messages.push(message);
        resolve();
      }, {
        sessionManager: {
          getSessionId: () => 'sess-enoent',
          getBranch: () => [{ type: 'message', id: 'u1', message: { role: 'user', content: 'turn' } }],
        },
      }), undefined, async () => 0, () => true, exclusiveLoaLock, undefined, (() => {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('error', new Error('spawn bun ENOENT')));
        return Object.assign(child, { unref() {} });
      }) as typeof spawn);
      await promise;
      expect(messages).toEqual(['Recall omp curated extract failed']);
      expect(existsSync(join(home, 'omp-loa-sess-enoent.pid'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.RECALL_HOME;
      else process.env.RECALL_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('MEM_DB_PATH-only curated check reads the database the child would write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recall-omp-memdb-'));
    const dbPath = join(dir, 'recall.db');
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE active_host_ingest_messages (source TEXT, session_id TEXT, message_id INTEGER, source_position INTEGER);
      CREATE TABLE published_messages (
        id INTEGER, session_id TEXT, timestamp TEXT, role TEXT, content TEXT, project TEXT, importance INTEGER, provenance TEXT
      );
      CREATE TABLE loa_entries (
        id INTEGER PRIMARY KEY, session_id TEXT, description TEXT, snapshot_max_message_id INTEGER
      );
      CREATE TABLE loa_message_sources (
        loa_id INTEGER, ordinal INTEGER, message_id INTEGER, session_id TEXT, timestamp TEXT, role TEXT,
        content TEXT, project TEXT, importance INTEGER, provenance TEXT
      );
      INSERT INTO active_host_ingest_messages VALUES ('omp', 'ses-mem', 7, 0);
      INSERT INTO published_messages VALUES (7, 'ses-mem', '2026-10-18T00:00:00Z', 'user', 'captured frame', NULL, 5, 'verbatim');
    `);
    db.close();
    const previousRecall = process.env.RECALL_DB_PATH;
    const previousMem = process.env.MEM_DB_PATH;
    delete process.env.RECALL_DB_PATH;
    process.env.MEM_DB_PATH = dbPath;
    try {
      expect(resolveDbPath()).toBe(dbPath);
      expect(curatedSnapshotBehind('ses-mem')).toBe(true);
      const marked = new Database(dbPath);
      marked.prepare(`
        INSERT INTO loa_entries (session_id, description, snapshot_max_message_id)
        VALUES (?, 'Curated fabric extraction from omp session end.', 7)
      `).run('ses-mem');
      marked.exec(`
        INSERT INTO loa_message_sources
        SELECT 1, 0, id, session_id, timestamp, role, content, project, importance, provenance
        FROM published_messages;
      `);
      marked.close();
      expect(curatedSnapshotBehind('ses-mem')).toBe(false);
    } finally {
      if (previousRecall === undefined) delete process.env.RECALL_DB_PATH;
      else process.env.RECALL_DB_PATH = previousRecall;
      if (previousMem === undefined) delete process.env.MEM_DB_PATH;
      else process.env.MEM_DB_PATH = previousMem;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a missing lock directory is created; a non-directory parent warns and does not skip quietly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'recall-omp-lockdir-'));
    const previous = process.env.RECALL_HOME;
    process.env.RECALL_HOME = join(root, 'Recall');
    try {
      expect(exclusiveLoaLock('ses-new')).toBe(true);
      expect(existsSync(join(root, 'Recall', 'omp-loa-ses-new.pid'))).toBe(true);

      const blocker = join(root, 'not-a-dir');
      writeFileSync(blocker, 'x');
      process.env.RECALL_HOME = join(blocker, 'Recall');
      const messages: string[] = [];
      let spawned = false;
      await captureOmpSessionStop({}, uiCtx(message => messages.push(message), {
        sessionManager: {
          getSessionId: () => 'ses-new',
          getBranch: () => [{ type: 'message', id: 'u1', message: { role: 'user', content: 'turn' } }],
        },
      }), undefined, async () => 0, () => true, exclusiveLoaLock, () => { spawned = true; });
      expect(spawned).toBe(false);
      expect(messages).toEqual(['Recall omp curated extract failed']);
    } finally {
      if (previous === undefined) delete process.env.RECALL_HOME;
      else process.env.RECALL_HOME = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
