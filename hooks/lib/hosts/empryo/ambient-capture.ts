// Empryo ambient capture. Empryo runs the Claude hooks registered in
// ~/.claude/settings.json and hands them its own session log as
// `transcript_path` (<project>/.empryo/sessions/<id>/session.jsonl). That log is
// not Claude JSONL, so RecallExtract routes it here instead of to the Claude
// parser and never falls back to an unrelated Claude transcript.
//
// Setup, supported events, and capture limits: docs/EMPRYO_INTEGRATION.md.

import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'path';
import {
  CAPTURE_MAX_BYTES,
  capturePayload,
  cleanId,
  isSessionEndHook,
  payloadBytes,
  type CaptureHints,
  type CapturePayload,
} from '../capture-door';

type TurnBoundary = [id: string, promptLength: number, answerLength: number];
export type EmpryoCapturePayload = CapturePayload<'empryo'> & { turns: TurnBoundary[] };

const EMPRYO_SESSION_LOG = /[\\/]\.empryo[\\/]sessions[\\/][^\\/]+[\\/]session\.jsonl$/;
const SUPPORTED_LOG_VERSION = 1;
const USER = 'user: ';
const ASSISTANT = '\n\nassistant: ';
const TURN_SEPARATOR = '\n\n';
const RECENT_TAB_MS = 10 * 60 * 1000;
// The log also holds tool calls, so it can outgrow the capture text cap.
const LOG_MAX_BYTES = 128 * 1024 * 1024;

interface EmpryoLine {
  k?: unknown;
  v?: unknown;
  id?: unknown;
  cwd?: unknown;
  tabId?: unknown;
  turnId?: unknown;
  status?: unknown;
  ts?: unknown;
  ui?: { content?: unknown; hidden?: unknown };
}

interface Turn {
  tabId: string;
  prompt?: string;
  answer?: string;
  completedAt: number;
}

interface CompletedTurn {
  boundary: TurnBoundary;
  tabId: string;
  completedAt: number;
  text: string;
}

interface ParsedLog {
  sessionId?: string;
  cwd?: string;
  turns: CompletedTurn[];
}

export function isEmpryoTranscript(path: string | undefined): boolean {
  return typeof path === 'string' && EMPRYO_SESSION_LOG.test(path);
}

function contentText(line: EmpryoLine): string {
  return typeof line.ui?.content === 'string' ? line.ui.content.trim() : '';
}

function parseLog(path: string): ParsedLog | null {
  let raw: string;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > LOG_MAX_BYTES) return null;
    raw = readFileSync(path, 'utf-8');
  } catch {
    return null;
  }

  let sessionId: string | undefined;
  let cwd: string | undefined;
  let versioned = false;
  const turns = new Map<string, Turn>();

  for (const row of raw.split('\n')) {
    if (!row.trim()) continue;
    let line: EmpryoLine;
    try {
      line = JSON.parse(row);
      if (!line) continue;
    } catch {
      continue;
    }
    if (line.k === 'meta') {
      if (line.v !== SUPPORTED_LOG_VERSION) return null;
      versioned = true;
      sessionId = cleanId(line.id);
      if (typeof line.cwd === 'string' && line.cwd) cwd = line.cwd;
      continue;
    }
    if (line.k !== 'user' && line.k !== 'assistant') continue;
    if (typeof line.tabId !== 'string' || typeof line.turnId !== 'string') continue;
    const text = contentText(line);
    if (!text || line.ui?.hidden === true) continue;
    const key = `${line.tabId}\u0000${line.turnId}`;
    const turn = turns.get(key) ?? { tabId: line.tabId, completedAt: Number.POSITIVE_INFINITY };
    if (line.k === 'user') {
      turn.prompt ??= text;
    } else {
      if (line.status !== 'complete') continue;
      turn.answer = text;
      turn.completedAt = typeof line.ts === 'number' ? line.ts : turns.size;
    }
    turns.set(key, turn);
  }
  if (!versioned) return null;

  const ordered = [...turns.entries()]
    .filter((entry): entry is [string, Required<Turn>] => Boolean(entry[1].prompt && entry[1].answer))
    .sort((a, b) => a[1].completedAt - b[1].completedAt)
    .map(([key, turn]): CompletedTurn => ({
      boundary: [createHash('sha256').update(key).digest('hex'), turn.prompt.length, turn.answer.length],
      tabId: turn.tabId,
      completedAt: turn.completedAt,
      text: `${USER}${turn.prompt}${ASSISTANT}${turn.answer}`,
    }));
  return { sessionId, cwd, turns: ordered };
}

/** Escaped size of `text` inside a JSON string, without its quotes. */
function jsonTextBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), 'utf-8') - 2;
}

/**
 * Every turn when the serialized payload fits the capture cap, else the newest
 * turns that do. The budget is the JSON stdin `recall capture` reads, so escaping
 * and metadata count, not just raw text.
 */
function sessionEndPayload(turns: CompletedTurn[], probe: CapturePayload<'empryo'>): EmpryoCapturePayload | null {
  const payload: EmpryoCapturePayload = { ...probe, turns: [] };
  let bytes = payloadBytes(payload) - 1;
  const separator = jsonTextBytes(TURN_SEPARATOR);
  let start = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    const next = bytes + jsonTextBytes(turns[i].text) + Buffer.byteLength(JSON.stringify(turns[i].boundary))
      + (start < turns.length ? separator + 1 : 0);
    if (next > CAPTURE_MAX_BYTES) break;
    bytes = next;
    start = i;
  }
  if (start === turns.length) return null;
  const kept = turns.slice(start);
  payload.text = kept.map(turn => turn.text).join(TURN_SEPARATOR);
  payload.turns = kept.map(turn => turn.boundary);
  return payload;
}

function mainCheckout(cwd: string): string | undefined {
  if (!isAbsolute(cwd) || /[\r\n\0]/.test(cwd)) return undefined;
  try {
    if (!statSync(cwd).isDirectory()) return undefined;
    const git = spawnSync('git', [
      'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel',
    ], { cwd, encoding: 'utf8', timeout: 2000, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } });
    if (git.status !== 0) return undefined;
    const lines = git.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines.length !== 3 || !lines.every(isAbsolute)) return undefined;
    const [common, local, root] = lines.map(path => realpathSync(path));
    if (dirname(local) !== join(common, 'worktrees')) return undefined;
    const actual = realpathSync(cwd);
    if (actual !== root && !actual.startsWith(root + sep)) return undefined;
    const backlink = join(local, 'gitdir');
    const info = lstatSync(backlink);
    if (!info.isFile() || info.size > 8192 || !lstatSync(join(root, '.git')).isFile()) return undefined;
    const target = readFileSync(backlink, 'utf8').replace(/\r?\n$/, '');
    if (realpathSync(resolve(local, target)) !== join(root, '.git')) return undefined;
    return basename(common) === '.git' ? basename(dirname(common)) : basename(common, '.git');
  } catch {
    return undefined;
  }
}

/** Payloads an Empryo Stop / SessionEnd hook sends for this session log. */
export function empryoHookPayloads(path: string, hints?: CaptureHints): EmpryoCapturePayload[] {
  const parsed = parseLog(path);
  if (!parsed || parsed.turns.length === 0) return [];
  const sessionId = parsed.sessionId ?? cleanId(hints?.sessionId) ?? cleanId(basename(dirname(path)));
  const cwd = hints?.cwd || parsed.cwd;
  const event = isSessionEndHook(hints?.hookEvent) ? 'session_end' : 'turn_end';
  const probe = capturePayload('empryo', event, 'x', sessionId, cwd);
  if (!probe) return [];
  if (cwd) probe.project = mainCheckout(cwd) ?? probe.project;
  if (event === 'session_end') {
    const ended = sessionEndPayload(parsed.turns, probe);
    return ended ? [ended] : [];
  }
  const newest = parsed.turns[parsed.turns.length - 1].completedAt;
  const latestPerTab = new Map<string, CompletedTurn>();
  for (const turn of parsed.turns) {
    if (newest - turn.completedAt <= RECENT_TAB_MS) latestPerTab.set(turn.tabId, turn);
  }
  return [...latestPerTab.values()]
    .sort((a, b) => a.completedAt - b.completedAt)
    .flatMap(turn => {
      const payload = { ...probe, text: turn.text, turns: [turn.boundary] };
      return payloadBytes(payload) <= CAPTURE_MAX_BYTES ? [payload] : [];
    });
}

export function decodeEmpryoTurns(text: string, turns: unknown) {
  if (!Array.isArray(turns) || !turns.length) return null;
  const messages: { role: 'user' | 'assistant'; content: string; nativeId: string }[] = [];
  const legacyUserTexts: string[] = [];
  let offset = 0;
  for (const boundary of turns) {
    if (!Array.isArray(boundary) || boundary.length !== 3) return null;
    const [id, prompt, answer] = boundary;
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null;
    if (offset) {
      if (!text.startsWith(TURN_SEPARATOR, offset)) return null;
      offset += TURN_SEPARATOR.length;
    }
    const start = offset;
    for (const [role, prefix, length] of [['user', USER, prompt], ['assistant', ASSISTANT, answer]] as const) {
      if (!Number.isSafeInteger(length) || length < 1 || !text.startsWith(prefix, offset)) return null;
      offset += prefix.length;
      const content = text.slice(offset, offset + length);
      if (!content.trim()) return null;
      messages.push({ role, content, nativeId: id + ':' + role });
      offset += length;
    }
    legacyUserTexts.push(text.slice(start, offset));
  }
  if (legacyUserTexts.length > 1) legacyUserTexts.push(text);
  return offset === text.length ? { messages, legacyUserTexts } : null;
}
