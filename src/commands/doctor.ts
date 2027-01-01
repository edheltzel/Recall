// recall doctor — health check for all memory subsystems

import { existsSync, statSync, readFileSync, lstatSync, readlinkSync, mkdirSync, copyFileSync, unlinkSync, symlinkSync, readdirSync } from 'fs';
import { basename, dirname, join } from 'path';
import { execSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { homedir } from 'os';
import { getDb, getDbPath } from '../db/connection.js';
import { vecIndexHealth } from '../db/vec.js';
import { checkAllFts } from '../lib/repair.js';
import { embeddingMarkerStatus, expectedEmbeddingMarker } from '../lib/embedding-marker.js';
import { checkEmbeddingService } from '../lib/embeddings.js';
import { getLifecycleSearchReadiness } from '../lib/lifecycle-search.js';
import { VERSION } from '../version.js';
import { CLAUDE_PLUGIN_ID, claudeMcpConfigTargets, claudePaths, claudePluginState, inspectClaudeCli, type ClaudePluginState } from '../hosts/claude.js';
import { probeEmpryo } from '../hosts/empryo.js';
import type { McpConfigTarget } from '../hosts/types.js';
import { getRecallHome, recallUserHome } from '../lib/runtime-paths.js';
import {
  configuredMcpDbPath,
  parseJsonc,
  selectMcpDbPath,
  validateClaudeConfigShape,
  validateClaudeMcpConfigShape,
  writeJsonAtomic,
} from '../../lib/jsonc-mcp.js';
import { findTailDestinations, readRecallBlock, type RecallBlockInfo, type TailDestinationScan } from '../lib/learned-tail.js';
export interface DoctorOptions {
  fix?: boolean;
  json?: boolean;
}

// ANSI color helpers
const C = {
  pass: '\x1b[32m',   // green
  warn: '\x1b[33m',   // yellow
  fail: '\x1b[31m',   // red
  dim:  '\x1b[2m',    // dim
  bold: '\x1b[1m',    // bold
  reset: '\x1b[0m',
};

type Status = 'PASS' | 'WARN' | 'FAIL' | 'INFO';

interface CheckResult {
  label: string;
  status: Status;
  message: string;
}

function icon(status: Status): string {
  switch (status) {
    case 'PASS': return `${C.pass}[PASS]${C.reset}`;
    case 'WARN': return `${C.warn}[WARN]${C.reset}`;
    case 'FAIL': return `${C.fail}[FAIL]${C.reset}`;
    case 'INFO': return `${C.dim}[INFO]${C.reset}`;
  }
}

function printResult(result: CheckResult): void {
  console.log(`  ${icon(result.status)} ${result.label}`);
  console.log(`         ${C.dim}${result.message}${C.reset}`);
}

// ─────────────────────────────────────────
// Check 1: Database exists and is readable
// ─────────────────────────────────────────
function checkDatabase(): CheckResult {
  const label = 'Database exists and readable';
  const dbPath = getDbPath();

  if (!existsSync(dbPath)) {
    return { label, status: 'FAIL', message: `Database not found at ${dbPath}` };
  }

  try {
    const stats = statSync(dbPath);
    const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
    // Attempt to open — will throw if corrupt or unreadable
    getDb();
    return { label, status: 'PASS', message: `Database found (${sizeMb} MB) at ${dbPath}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Cannot open database: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check 2: Messages count and recency
// ─────────────────────────────────────────
function checkMessages(): CheckResult {
  const label = 'Messages: count and recency';

  try {
    const db = getDb();
    const row = db.prepare<{ count: number; latest: string | null }, []>(
      'SELECT COUNT(*) as count, MAX(timestamp) as latest FROM published_messages'
    ).get();

    if (!row || row.count === 0) {
      return { label, status: 'FAIL', message: '0 messages in database' };
    }

    if (!row.latest) {
      return { label, status: 'WARN', message: `${row.count} messages but no timestamp data` };
    }

    const latestMs = new Date(row.latest).getTime();
    const ageHours = (Date.now() - latestMs) / (1000 * 60 * 60);

    if (ageHours < 48) {
      const hoursStr = ageHours.toFixed(1);
      return {
        label,
        status: 'PASS',
        message: `${row.count.toLocaleString()} messages, most recent ${hoursStr}h ago`,
      };
    } else {
      const daysStr = (ageHours / 24).toFixed(1);
      return {
        label,
        status: 'WARN',
        message: `${row.count.toLocaleString()} messages, most recent ${daysStr}d ago (stale)`,
      };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Query failed: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check 3: Structured data counts
// ─────────────────────────────────────────
function checkStructuredData(): CheckResult {
  const label = 'Structured data (LoA, decisions, learnings, breadcrumbs)';

  try {
    const db = getDb();
    const loa   = (db.prepare<{ count: number }, []>('SELECT COUNT(*) as count FROM loa_entries').get()?.count) ?? 0;
    const dec   = (db.prepare<{ count: number }, []>('SELECT COUNT(*) as count FROM decisions').get()?.count) ?? 0;
    const learn = (db.prepare<{ count: number }, []>('SELECT COUNT(*) as count FROM learnings').get()?.count) ?? 0;
    const bc    = (db.prepare<{ count: number }, []>('SELECT COUNT(*) as count FROM breadcrumbs').get()?.count) ?? 0;

    const total = loa + dec + learn + bc;
    const summary = `LoA: ${loa}, Decisions: ${dec}, Learnings: ${learn}, Breadcrumbs: ${bc}`;

    if (total === 0) {
      return { label, status: 'WARN', message: `All structured tables empty (extraction may not be working). ${summary}` };
    }

    return { label, status: 'PASS', message: summary };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Query failed: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check: FTS5 index health
// ─────────────────────────────────────────
//
// Read-only by design (issue #46): doctor only RECOMMENDS `recall repair`.
// This check is exported as a plain CheckResult with no repair fn, so the
// --fix loop (install/configuration drift only) can never run data repair implicitly.
export function checkFtsIndexes(): CheckResult {
  const label = 'FTS5 search indexes in sync';

  try {
    const db = getDb();
    const reports = checkAllFts(db);
    const problems = reports.filter(r => r.status !== 'ok');
    const lifecycle = getLifecycleSearchReadiness(db);

    if (problems.length === 0 && lifecycle.status === 'ready') {
      return { label, status: 'PASS', message: `All ${reports.length} FTS indexes in sync with source tables` };
    }

    const summaries = problems.map(
      p => `${p.ftsTable}: ${p.status} (${p.detail})`
    );
    if (lifecycle.status === 'retryable') {
      summaries.push(
        `lifecycle messages: ${lifecycle.pendingGenerations} generation(s) pending`
      );
    }
    const summary = summaries.join('; ');
    return {
      label,
      status: 'WARN',
      message: `${summary} — run 'recall repair' to inspect, 'recall repair --execute' to fix`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Check failed: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check: sqlite-vec index and embedding model (#241)
// ─────────────────────────────────────────
// Read-only, like checkFtsIndexes: doctor recommends the repair, never runs it.
export function checkVectorIndex(): CheckResult {
  const label = 'Vector index in sync (semantic search)';

  try {
    const { indexed, expected, unindexable, dirty, inSync } = vecIndexHealth(getDb());
    if (indexed === null) {
      return expected + unindexable === 0
        ? { label, status: 'INFO', message: 'sqlite-vec unavailable; no embeddings stored yet' }
        : {
            label,
            status: 'WARN',
            message: `sqlite-vec unavailable: semantic search scans all ${expected + unindexable} embeddings by brute force` +
              (process.platform === 'darwin' ? " — run 'brew install sqlite' to enable the index" : ''),
          };
    }
    if (inSync && unindexable > 0) {
      return {
        label,
        status: 'WARN',
        message: `${indexed} of ${expected + unindexable} embeddings indexed; ${unindexable} have another dimension — run 'recall embed rebackfill'`,
      };
    }
    if (inSync) return { label, status: 'PASS', message: `${indexed} of ${expected} embeddings indexed` };
    const fix = "run 'recall repair --execute' (starting recall-mcp also rebuilds it)";
    if (indexed !== expected) {
      return { label, status: 'FAIL', message: `${indexed} of ${expected} embeddings indexed — ${fix}` };
    }
    return { label, status: 'WARN', message: `Embeddings changed since the last rebuild${dirty ? ' (index marked dirty)' : ''} — ${fix}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Check failed: ${msg}` };
  }
}

export function checkEmbeddingModel(): CheckResult {
  const label = 'Embedding model current';

  try {
    const { model, dimensions } = expectedEmbeddingMarker();
    switch (embeddingMarkerStatus(getDb())) {
      case 'absent':
        return { label, status: 'INFO', message: 'No embeddings stored yet' };
      case 'match':
        return { label, status: 'PASS', message: `All embeddings use ${model} (${dimensions}d)` };
      case 'unmarked':
        return {
          label,
          status: 'WARN',
          message: `All embeddings use ${model} (${dimensions}d) but the model marker is missing — run 'recall repair --execute' (no re-embedding needed)`,
        };
      case 'stale':
        return {
          label,
          status: 'WARN',
          message: `Some embeddings were made by another model or dimension — run 'recall embed rebackfill' to re-embed them with ${model} (${dimensions}d)`,
        };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `Check failed: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check 4: Extraction output files
// ─────────────────────────────────────────
function checkExtractionFiles(): CheckResult {
  const label = 'Extraction output files present';
  const memDir = claudePaths(homedir()).memory;

  const files = [
    'DISTILLED.md',
    'HOT_RECALL.md',
    'SESSION_INDEX.json',
    'DECISIONS.log',
  ];

  const missing = files.filter(f => !existsSync(join(memDir, f)));

  if (missing.length === 0) {
    return { label, status: 'PASS', message: 'All extraction outputs present' };
  }

  if (missing.length === files.length) {
    return { label, status: 'FAIL', message: `Missing: ${missing.join(', ')}` };
  }

  return { label, status: 'WARN', message: `Missing: ${missing.join(', ')}` };
}

// ─────────────────────────────────────────
// Check 5: EXTRACT_LOG.txt status
// ─────────────────────────────────────────
function checkExtractLog(): CheckResult {
  const label = 'Extraction log status';
  const logPath = join(claudePaths(homedir()).memory, 'EXTRACT_LOG.txt');

  if (!existsSync(logPath)) {
    return { label, status: 'WARN', message: 'No extraction log found at MEMORY/EXTRACT_LOG.txt' };
  }

  try {
    const content = readFileSync(logPath, 'utf-8').trim();
    const lines = content.split('\n').filter(l => l.trim());
    const lastLine = lines[lines.length - 1] ?? '';

    if (lastLine.includes('SUCCESS')) {
      // Try to extract timestamp — typically "SUCCESS at 2026-03-05T..." or just append context
      const ts = lastLine.replace('SUCCESS', '').replace('at', '').trim();
      return {
        label,
        status: 'PASS',
        message: `Last extraction: SUCCESS${ts ? ` at ${ts}` : ''}`,
      };
    }

    if (lastLine.includes('FAILED') || lastLine.includes('ERROR')) {
      return { label, status: 'WARN', message: `Last extraction: FAILED — ${lastLine.slice(0, 120)}` };
    }

    // Log exists but last line is ambiguous
    return { label, status: 'WARN', message: `Last log line: ${lastLine.slice(0, 120)}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'WARN', message: `Could not read log: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check: learned tail (#279)
// ─────────────────────────────────────────
// For each harness file the learned tail writes, report whether the Recall pair
// is present, when it was last updated, and how many tokens it occupies. A
// missing block is INFO (recall learn has not run); a malformed pair is WARN.
// Exported and path-injected so tests never touch the real HOME.
export function probeLearnedTail(scan: TailDestinationScan, read: (path: string) => string | null): CheckResult[] {
  if (scan.destinations.length === 0) {
    return [{ label: 'Learned tail', status: 'INFO', message: 'No learned-tail destinations' }];
  }
  return scan.destinations.map((dest) => {
    const label = `Learned tail (${basename(dest.path)})`;
    let text: string | null;
    try {
      text = read(dest.path);
    } catch {
      text = null;
    }
    if (text === null) return { label, status: 'WARN', message: `unreadable ${dest.path}` };
    const info = readRecallBlock(text);
    return { label, status: learnedTailStatus(info), message: formatLearnedTail(info, dest.path) };
  });
}

function learnedTailStatus(info: RecallBlockInfo): Status {
  if (info.malformed) return 'WARN';
  if (info.present) return 'PASS';
  return 'INFO';
}

function formatLearnedTail(info: RecallBlockInfo, path: string): string {
  if (info.malformed) return `malformed Recall block in ${path}`;
  if (!info.present) return `block absent in ${path}`;
  return `block present, last updated ${info.updated ?? 'unknown'}, ${info.tokens} tokens`;
}

// ─────────────────────────────────────────
// Check 6: Extraction tracker lockouts
// ─────────────────────────────────────────
function checkTrackerLockouts(): CheckResult {
  const label = 'Extraction tracker lockouts';
  const trackerPath = join(claudePaths(homedir()).memory, '.extraction_tracker.json');

  if (!existsSync(trackerPath)) {
    return { label, status: 'PASS', message: 'No tracker file (no lockouts possible)' };
  }

  try {
    const raw = readFileSync(trackerPath, 'utf-8');
    const tracker: Record<string, unknown> = JSON.parse(raw);

    const now = Date.now();
    const lockouts: string[] = [];

    for (const [file, value] of Object.entries(tracker)) {
      // Tracker entries typically store { lockedUntil: ISO string } or a timestamp
      let lockedUntil: number | null = null;

      if (typeof value === 'string') {
        lockedUntil = new Date(value).getTime();
      } else if (typeof value === 'object' && value !== null) {
        const v = value as Record<string, unknown>;
        if (typeof v.lockedUntil === 'string') {
          lockedUntil = new Date(v.lockedUntil).getTime();
        } else if (typeof v.until === 'string') {
          lockedUntil = new Date(v.until).getTime();
        } else if (typeof v.expires === 'string') {
          lockedUntil = new Date(v.expires).getTime();
        }
      } else if (typeof value === 'number') {
        lockedUntil = value;
      }

      if (lockedUntil !== null && lockedUntil > now) {
        const d = new Date(lockedUntil).toISOString();
        lockouts.push(`${file} until ${d}`);
      }
    }

    if (lockouts.length === 0) {
      return { label, status: 'PASS', message: 'No stuck lockouts' };
    }

    return { label, status: 'WARN', message: `Lockout: ${lockouts.join('; ')}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'WARN', message: `Could not parse tracker: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check 7: Ollama reachable
// ─────────────────────────────────────────
// Asks the same question search asks: is this model served at this URL?
async function checkOllama(): Promise<CheckResult> {
  const label = 'Ollama reachable (semantic search)';

  const service = await Promise.race([
    checkEmbeddingService(),
    Bun.sleep(3000).then(() => null),
  ]);
  if (service?.available) {
    return { label, status: 'PASS', message: `${service.model} available at ${service.url}` };
  }
  const reason = service ? service.reason : 'Ollama did not answer within 3 seconds';
  return { label, status: 'WARN', message: `${reason} (semantic search degraded to keyword-only)` };
}

// ─────────────────────────────────────────
// Check 8: MCP server responds
// ─────────────────────────────────────────
function checkMcpServer(): CheckResult {
  const label = 'MCP server responds';

  const initMsg = JSON.stringify({
    jsonrpc: '2.0',
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'doctor', version: '0.1.0' },
    },
    id: 1,
  });

  try {
    const result = spawnSync('recall-mcp', [], {
      input: initMsg + '\n',
      encoding: 'utf-8',
      timeout: 5000,
    });

    if (result.error) {
      throw result.error;
    }

    const stdout = result.stdout ?? '';

    // Parse first JSON line from stdout
    const firstLine = stdout.split('\n').find(l => l.trim().startsWith('{'));
    if (!firstLine) {
      return { label, status: 'FAIL', message: 'MCP server not responding (no JSON output)' };
    }

    const parsed = JSON.parse(firstLine) as { result?: { serverInfo?: { version?: string } } };
    const version = parsed.result?.serverInfo?.version ?? VERSION;
    return { label, status: 'PASS', message: `MCP server responds (recall-memory v${version})` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label, status: 'FAIL', message: `MCP server not responding: ${msg}` };
  }
}

// ─────────────────────────────────────────
// Check 9: Claude CLI findable + CLAUDECODE
// ─────────────────────────────────────────
function checkClaudeCli(): CheckResult {
  const label = 'Claude CLI available (for extraction)';

  const readiness = inspectClaudeCli(homedir());
  if (!readiness.path) {
    return { label, status: 'WARN', message: readiness.warnings.join('; ') };
  }

  const base = `Claude CLI at ${readiness.path}`;
  if (readiness.warnings.length > 0) {
    return { label, status: 'WARN', message: `${base} — ${readiness.warnings.join('; ')}` };
  }

  return { label, status: 'PASS', message: base };
}

// ─────────────────────────────────────────
// Check 10: Growth report
// ─────────────────────────────────────────
function checkGrowth(): CheckResult {
  const label = 'Memory growth report';
  const memDir = claudePaths(homedir()).memory;
  const warnings: string[] = [];
  const info: string[] = [];

  // Count WORK/ dirs
  let workCount = 0;
  const workDir = join(memDir, 'WORK');
  if (existsSync(workDir)) {
    try {
      const entries = execSync(`ls -1 "${workDir}" 2>/dev/null | wc -l`, { encoding: 'utf-8' }).trim();
      workCount = parseInt(entries, 10) || 0;
    } catch {
      workCount = 0;
    }
  }
  info.push(`WORK: ${workCount} dirs`);
  if (workCount > 2000) {
    warnings.push(`WORK has ${workCount} dirs (threshold: 2000)`);
  }

  // Count algorithms/ files
  let algCount = 0;
  const algDir = join(memDir, 'algorithms');
  if (existsSync(algDir)) {
    try {
      const entries = execSync(`find "${algDir}" -type f 2>/dev/null | wc -l`, { encoding: 'utf-8' }).trim();
      algCount = parseInt(entries, 10) || 0;
    } catch {
      algCount = 0;
    }
  }
  info.push(`Algorithms: ${algCount} files`);

  // Count voice-greeted/ files
  let voiceCount = 0;
  const voiceDir = join(memDir, 'voice-greeted');
  if (existsSync(voiceDir)) {
    try {
      const entries = execSync(`find "${voiceDir}" -type f 2>/dev/null | wc -l`, { encoding: 'utf-8' }).trim();
      voiceCount = parseInt(entries, 10) || 0;
    } catch {
      voiceCount = 0;
    }
  }
  info.push(`Voice: ${voiceCount} files`);

  const summary = info.join(', ');

  if (warnings.length > 0) {
    return { label, status: 'WARN', message: `${summary} — ${warnings.join('; ')}` };
  }

  return { label, status: 'INFO', message: summary };
}

// ─────────────────────────────────────────
// Check: Recall-managed symlinks resolve correctly
// ─────────────────────────────────────────
//
// Returns an array of (CheckResult, optional repair fn). If --fix is set,
// runDoctor invokes the repair fn for any non-PASS result and re-checks.
export interface SymlinkProbe {
  label: string;
  target: string;     // path that should be the symlink (e.g. ~/.claude/hooks/X.ts)
  canonical: string;  // path the symlink should point at
}

// Enumerate the depth-1 skill canonical files (name/file pairs) under the
// install root's shared/skills dir. Shared by buildSymlinkProbes (to derive
// per-file symlink probes) and probeSkillSurface (to floor the command surface,
// #235) so both agree on what counts as a shipped skill file.
export function listSkillCanonicalFiles(root: string): { name: string; file: string }[] {
  const skillsCanonicalDir = join(root, 'shared', 'skills');
  if (!existsSync(skillsCanonicalDir)) return [];
  let skillNames: string[] = [];
  try { skillNames = readdirSync(skillsCanonicalDir); } catch { return []; }
  const out: { name: string; file: string }[] = [];
  for (const name of skillNames) {
    if (name.startsWith('.')) continue;
    const dir = join(skillsCanonicalDir, name);
    let dirStat;
    try { dirStat = statSync(dir); } catch { continue; }
    if (!dirStat.isDirectory()) continue;
    let files: string[] = [];
    try { files = readdirSync(dir); } catch { continue; }
    for (const file of files) {
      if (file.startsWith('.')) continue;
      let fileStat;
      try { fileStat = statSync(join(dir, file)); } catch { continue; }
      if (!fileStat.isFile()) continue;
      out.push({ name, file });
    }
  }
  return out;
}

export function buildSymlinkProbes(
  home = homedir(),
  root = getRecallHome(),
  pluginState: ClaudePluginState = claudePluginState(home),
): SymlinkProbe[] {
  const claude = claudePaths(home);
  const probes: SymlinkProbe[] = [];

  // Hooks — managed by install-lib.sh as per-file symlinks. Use the new
  // Phase 2 names (RecallExtract.ts etc.) since fresh installs ship those.
  const hooks = ['RecallExtract', 'RecallStart', 'RecallPreCompact', 'RecallBatchExtract', 'RecallClearExtract'];
  for (const h of hooks) {
    probes.push({
      label: `hook: ${h}.ts`,
      target: join(claude.hooks, `${h}.ts`),
      canonical: join(root, 'shared', 'hooks', `${h}.ts`),
    });
  }
  probes.push({
    label: 'extract_prompt.md',
    target: join(claude.memory, 'extract_prompt.md'),
    canonical: join(root, 'shared', 'extract_prompt.md'),
  });
  probes.push({
    label: 'Recall_GUIDE.md (Claude)',
    target: claude.guide,
    canonical: join(root, 'claude', 'Recall_GUIDE.md'),
  });

  // Agent Skills — discovered dynamically from whatever canonicals exist
  // under the install root, so doctor adapts as skills are added/removed.
  // We hit this class of breakage in one user's install (install.sh ran
  // recall_copy_canonical but never reached recall_link); covering it here
  // lets `recall doctor --fix` repair without reinstall. (The former slash
  // commands migrated to these skills — #228.)
  //
  // Added only when plugin state confirms lifecycle ownership. An active plugin
  // supplies the same skills, while unreadable state cannot safely choose an owner.
  if (pluginState.status === 'absent' || pluginState.status === 'disabled') {
    for (const { name, file } of listSkillCanonicalFiles(root)) {
      probes.push({
        label: `agent skill: ${name}/${file}`,
        target: join(claude.skills, name, file),
        canonical: join(root, 'shared', 'skills', name, file),
      });
    }
  }

  return probes;
}

// Skill command surface floor (#235). Since #228 the agent skills are the sole
// command surface, and buildSymlinkProbes derives probes from whatever
// canonicals exist — so a missing/empty shared/skills dir yields zero probes and
// doctor stays green on a blanked surface. Surface it as a WARN when the install
// root exists but no skill canonicals are present. Exported + path-injected for
// unit testing, mirroring probeInstallSentinel.
export function probeSkillSurface(root: string): CheckResult {
  const label = 'Agent skill command surface';
  if (!existsSync(root)) {
    return { label, status: 'INFO', message: 'Recall install root not present — skipping skill surface check' };
  }
  const count = listSkillCanonicalFiles(root).length;
  if (count === 0) {
    return {
      label,
      status: 'WARN',
      message: 'No agent skill canonicals under shared/skills — the do-recall-* command surface is blank; re-run ./packaging/install.sh to converge',
    };
  }
  return { label, status: 'PASS', message: `${count} agent skill file(s) present` };
}

// Native Claude plugin (see docs/CLAUDE_INTEGRATION.md). Claude namespaces plugin
// components, so an active plugin and a legacy lifecycle install do not collide —
// they coexist, and the user silently pays for both: nine skills listed twice and
// two recall-memory MCP servers exposing the same nine tools. install.sh/update.sh
// reconcile that; this check reports the un-reconciled state and how to clear it.
// Exported + path-injected for unit testing, mirroring probeSkillSurface.
export function probeClaudePlugin(
  home: string,
  root: string,
  state: ClaudePluginState = claudePluginState(home),
): CheckResult {
  const label = 'Claude native plugin';
  if (state.status === 'unknown') {
    return {
      label,
      status: 'WARN',
      message: 'Plugin state is unreadable; ownership is unknown, so doctor skipped ownership-dependent skill and MCP repairs',
    };
  }
  if (state.status === 'absent') {
    return { label, status: 'INFO', message: `Not installed — lifecycle install owns skills and MCP (${CLAUDE_PLUGIN_ID})` };
  }
  if (state.status === 'disabled') {
    return { label, status: 'INFO', message: 'Installed but disabled — lifecycle install owns skills and MCP' };
  }

  const skillsDir = claudePaths(home).skills;
  const leftoverSkills = [...new Set(listSkillCanonicalFiles(root).map(entry => entry.name))]
    .filter(name => existsSync(join(skillsDir, name)));
  const leftoverMcp: string[] = [];
  const invalidMcp: string[] = [];
  for (const target of claudeMcpConfigTargets(home)) {
    if (!existsSync(target.path)) continue;
    try {
      const cfg: unknown = parseJsonc(readFileSync(target.path, 'utf-8'));
      validateClaudeConfigShape(cfg);
      const servers = cfg.mcpServers;
      if (servers && Object.prototype.hasOwnProperty.call(servers, 'recall-memory')) {
        leftoverMcp.push(basename(target.path));
      }
    } catch {
      invalidMcp.push(basename(target.path));
    }
  }

  const duplicates: string[] = [];
  if (leftoverSkills.length) duplicates.push(`${leftoverSkills.length} skill(s) also in ~/.claude/skills`);
  if (leftoverMcp.length) duplicates.push(`recall-memory also registered in ${leftoverMcp.join(', ')}`);
  if (invalidMcp.length) {
    const knownDuplicates = duplicates.length ? ` Known duplicates: ${duplicates.join('; ')}.` : '';
    return {
      label,
      status: 'WARN',
      message: `Plugin active${state.version ? ` (v${state.version})` : ''}, but sole MCP ownership is unknown due to invalid config: ${invalidMcp.join(', ')}.${knownDuplicates}`,
    };
  }
  if (duplicates.length) {
    return {
      label,
      status: 'WARN',
      message: `Plugin active${state.version ? ` (v${state.version})` : ''} alongside the legacy install — ${duplicates.join('; ')}. Run ./packaging/update.sh to reconcile`,
    };
  }
  return {
    label,
    status: 'PASS',
    message: `Active${state.version ? ` (v${state.version})` : ''} and sole owner of the do-recall-* skills and recall-memory MCP`,
  };
}

function hashFile(path: string): string | null {
  try {
    const buf = readFileSync(path);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

// Shared probe contract: a pure check plus an optional repair closure that
// runDoctor invokes under --fix. Used by both probeSymlink and probeMcpEnv.
interface ProbeCheck {
  result: CheckResult;
  repair?: () => CheckResult;
}

// Apply a probe's repair under --fix, degrading a thrown repair to a FAIL
// result so a single broken repair can't abort the doctor run before its
// summary prints. Exported for unit tests; the mcp-env call site in runDoctor
// routes through this. (The symlink-probe loop keeps its own inline handling.)
export function resolveProbeResult(check: ProbeCheck, fix: boolean): CheckResult {
  if (fix && check.repair && check.result.status !== 'PASS' && check.result.status !== 'INFO') {
    try {
      return check.repair();
    } catch (err) {
      return {
        label: check.result.label,
        status: 'FAIL',
        message: `Repair failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return check.result;
}

function doctorFixBackupDir(home = recallUserHome()): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19).replace(/-/g, '');
  return join(home, '.agents', 'Recall', 'backups', stamp, 'doctor-fix');
}

// Exported for unit tests. The probe is pure (state lives entirely in the
// filesystem args, not in module globals); doctor's main loop iterates the
// build-time list and accumulates results.
export function probeSymlink(probe: SymlinkProbe): ProbeCheck {
  const { label, target, canonical } = probe;

  if (!existsSync(canonical)) {
    return {
      result: { label, status: 'INFO', message: `Canonical not present at ${canonical}` },
    };
  }
  if (!statSync(canonical).isFile()) {
    return {
      result: { label, status: 'INFO', message: `Canonical is not a file at ${canonical}` },
    };
  }

  let st;
  try {
    st = lstatSync(target);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
    if (code === 'EACCES' || code === 'EPERM') {
      return { result: { label, status: 'FAIL', message: `Cannot read target: ${target}` } };
    }
    return {
      result: { label, status: 'WARN', message: `Target missing: ${target}` },
      repair: () => {
        mkdirSync(dirname(target), { recursive: true });
        symlinkSync(canonical, target);
        return { label, status: 'PASS', message: `Created symlink: ${target}` };
      },
    };
  }

  if (st.isSymbolicLink()) {
    const current = readlinkSync(target);
    if (current === canonical) {
      return { result: { label, status: 'PASS', message: `Symlink OK: ${target}` } };
    }
    if (!existsSync(target)) {
      return {
        result: { label, status: 'FAIL', message: `Dangling symlink: ${target} → ${current}` },
        repair: () => {
          unlinkSync(target);
          symlinkSync(canonical, target);
          return { label, status: 'PASS', message: `Re-linked: ${target}` };
        },
      };
    }
    // Symlink points elsewhere (foreign symlink). Back up + relink.
    return {
      result: { label, status: 'WARN', message: `Foreign symlink: ${target} → ${current}` },
      repair: () => {
        const backupDir = doctorFixBackupDir();
        mkdirSync(backupDir, { recursive: true });
        copyFileSync(target, join(backupDir, target.replace(/[/\\]/g, '_')));
        unlinkSync(target);
        symlinkSync(canonical, target);
        return { label, status: 'PASS', message: `Backed up foreign link and re-linked: ${target}` };
      },
    };
  }

  // Regular file at the target — compare hashes.
  const tHash = hashFile(target);
  const cHash = hashFile(canonical);
  if (tHash && cHash && tHash === cHash) {
    return {
      result: { label, status: 'WARN', message: `Regular file (identical to canonical): ${target}` },
      repair: () => {
        unlinkSync(target);
        symlinkSync(canonical, target);
        return { label, status: 'PASS', message: `Converted identical file to symlink: ${target}` };
      },
    };
  }
  return {
    result: { label, status: 'WARN', message: `Drifted file (user-modified): ${target}` },
    repair: () => {
      const backupDir = doctorFixBackupDir();
      mkdirSync(backupDir, { recursive: true });
      copyFileSync(target, join(backupDir, target.replace(/[/\\]/g, '_')));
      unlinkSync(target);
      symlinkSync(canonical, target);
      return { label, status: 'PASS', message: `Backed up drifted file and re-linked: ${target}` };
    },
  };
}

// ─────────────────────────────────────────
// Check: MCP registration carries a canonical env.RECALL_DB_PATH
// ─────────────────────────────────────────
//
// Pre-Phase-1 installs registered recall-memory via `claude mcp add`, which
// can't set an env block, leaving `env: {}`. The MCP server then resolves the
// DB path from defaults instead of the user's explicit RECALL_DB_PATH, so the
// server's DB view can silently diverge from the CLI's after the next Claude
// restart (issue #28). This probe + repair is the in-place fix for installs
// that predate lifecycle MCP reconciliation in lib/install-lib.sh.
//
export interface McpEnvProbe {
  targets: McpConfigTarget[];
  resolvedDbPath: string;
  runtimeDbPathOverride?: string;
  home?: string;
}

interface McpEntry {
  env?: Record<string, unknown>;
  [key: string]: unknown;
}

interface McpRegistration {
  target: McpConfigTarget;
  primaryDbPath: string | undefined;
  configuredDbPath: string | undefined;
  hasLegacyDbPath: boolean;
}

interface McpScan {
  owners: McpRegistration[];
  // Existing config files that could not be fully validated. A readable MCP
  // registration still participates even when an unrelated Claude field fails.
  invalidConfigs: string[];
}

// Locate every config file that owns an mcpServers["recall-memory"] entry.
// Mirrors lifecycle MCP reconciliation file selection (exists + contains the
// registration). Invalid config is never fatal, but it is recorded so the
// caller can distinguish it from a missing registration.
function parseHostConfig(target: McpConfigTarget): Record<string, unknown> {
  const config = parseJsonc(readFileSync(target.path, 'utf-8'));
  if (target.host === 'claude') {
    validateClaudeMcpConfigShape(config);
    return config;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('root is not an object');
  }
  return config as Record<string, unknown>;
}

function mcpEntryAt(config: Record<string, unknown>, target: McpConfigTarget): McpEntry | null {
  let node: unknown = config;
  for (const segment of target.envPath.slice(0, -1)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    node = (node as Record<string, unknown>)[segment];
  }
  return node && typeof node === 'object' && !Array.isArray(node) ? node as McpEntry : null;
}

function findMcpRegistrations(targets: McpConfigTarget[]): McpScan {
  const owners: McpRegistration[] = [];
  const invalidConfigs: string[] = [];
  for (const target of targets) {
    if (!existsSync(target.path)) continue;
    let cfg: Record<string, unknown>;
    try {
      cfg = parseHostConfig(target);
    } catch {
      invalidConfigs.push(target.path);
      continue;
    }
    if (target.host === 'claude') {
      try {
        validateClaudeConfigShape(cfg);
      } catch {
        invalidConfigs.push(target.path);
      }
    }
    const entry = mcpEntryAt(cfg, target);
    if (!entry) continue;
    const envKey = target.envPath[target.envPath.length - 1];
    const env = entry[envKey];
    const envRecord = env && typeof env === 'object' && !Array.isArray(env)
      ? env as Record<string, unknown>
      : undefined;
    const raw = envRecord?.RECALL_DB_PATH;
    owners.push({
      target,
      primaryDbPath: typeof raw === 'string' && raw.length > 0 ? raw : undefined,
      configuredDbPath: configuredMcpDbPath(envRecord),
      hasLegacyDbPath: !!envRecord && Object.prototype.hasOwnProperty.call(envRecord, 'MEM_DB_PATH'),
    });
  }
  return { owners, invalidConfigs };
}

// Exported for unit tests. Pure with respect to its args (config-file paths +
// resolved DB path); the repair closure patches the owning config file(s).
export function probeMcpEnv(probe: McpEnvProbe): ProbeCheck {
  const label = 'MCP env carries RECALL_DB_PATH';
  const { targets, resolvedDbPath, runtimeDbPathOverride } = probe;

  const { owners, invalidConfigs } = findMcpRegistrations(targets);

  // A config that exists but can't be parsed is never silently dropped: doctor
  // names it and leaves it untouched. When there are no valid owners this is the
  // whole result (WARN); when there are valid owners it rides along as a note so
  // the malformed sibling can't hide behind a PASS/WARN/FAIL on the others.
  const invalidNote = invalidConfigs.length > 0
    ? ` — invalid or unparseable config: ${invalidConfigs.join(', ')}`
    : '';

  // No config file owns the registration. Distinguish a genuinely-absent
  // registration (INFO — nothing to do) from a config that exists but is
  // unparseable (WARN — doctor refuses to touch a file it can't parse).
  if (owners.length === 0) {
    if (invalidConfigs.length > 0) {
      return {
        result: {
          label,
          status: 'WARN',
          message: `config present but unparseable — refusing to touch ${invalidConfigs.join(', ')}`,
        },
      };
    }
    return {
      result: { label, status: 'INFO', message: 'No recall-memory MCP registration found in user config' },
    };
  }

  const selection = selectMcpDbPath(
    owners.map(owner => owner.configuredDbPath),
    resolvedDbPath,
    runtimeDbPathOverride,
  );
  if (selection.status === 'conflict') {
    return {
      result: {
        label,
        status: 'WARN',
        message: `conflicting stored database paths: ${selection.paths.join(', ')} — refusing to rewrite MCP registrations${invalidNote}`,
      },
    };
  }

  if (!runtimeDbPathOverride && selection.path !== resolvedDbPath) {
    return {
      result: {
        label,
        status: 'WARN',
        message: `stored MCP database path ${selection.path} differs from current CLI path ${resolvedDbPath}; export RECALL_DB_PATH=${selection.path} before launching Recall and Claude${invalidNote}`,
      },
    };
  }

  const desiredDbPath = resolvedDbPath;
  const stale = owners.filter(owner =>
    owner.primaryDbPath !== desiredDbPath || owner.hasLegacyDbPath
  );
  if (stale.length === 0) {
    return {
      result: {
        label,
        status: invalidConfigs.length > 0 ? 'WARN' : 'PASS',
        message: `env.RECALL_DB_PATH is canonical in ${owners.length} config file(s)${invalidNote}`,
      },
    };
  }

  const detail = stale
    .map(o => `${o.target.path} (${o.primaryDbPath === undefined ? 'env.RECALL_DB_PATH missing' : `has ${o.primaryDbPath}`}; expected ${desiredDbPath})`)
    .join('; ');
  const repairableStale = stale.filter(owner => !invalidConfigs.includes(owner.target.path));
  const result: CheckResult = {
    label,
    status: 'WARN',
    message: `${detail} — MCP server may diverge from CLI on next Claude restart${invalidNote}`,
  };
  if (repairableStale.length === 0) return { result };
  return {
    result,
    repair: () => {
      const backupDir = doctorFixBackupDir(probe.home);
      const patched: string[] = [];
      const failed: string[] = [];
      for (const owner of repairableStale) {
        // Per-file isolation: a write failure on one owner (EACCES, full disk,
        // read-only settings.json) must not abort the others or escape the loop.
        try {
          const cfg = parseHostConfig(owner.target);
          if (owner.target.host === 'claude') validateClaudeConfigShape(cfg);
          const entry = mcpEntryAt(cfg, owner.target);
          if (!entry) continue; // registration vanished between probe and repair — nothing to back up or patch
          const envKey = owner.target.envPath[owner.target.envPath.length - 1];
          if (!entry[envKey] || typeof entry[envKey] !== 'object' || Array.isArray(entry[envKey])) entry[envKey] = {};
          const env = entry[envKey] as Record<string, unknown>;
          env.RECALL_DB_PATH = desiredDbPath;
          delete env.MEM_DB_PATH;
          // Back up only once the write is confirmed to happen (after the re-read
          // + entry guard), so a vanished registration leaves no orphan backup.
          mkdirSync(backupDir, { recursive: true });
          copyFileSync(owner.target.path, join(backupDir, owner.target.path.replace(/[/\\]/g, '_')));
          writeJsonAtomic(owner.target.path, cfg);
          patched.push(owner.target.path);
        } catch (err) {
          // Capture the cause so a real EACCES/disk-full is diagnosable.
          failed.push(`${owner.target.path} (${err instanceof Error ? err.message : String(err)})`);
        }
      }
      // Every stale owner's registration vanished before we could patch it —
      // don't claim work that didn't happen.
      if (patched.length === 0 && failed.length === 0) {
        return { label, status: invalidConfigs.length > 0 ? 'WARN' : 'PASS', message: `Nothing to patch — registration(s) vanished before repair${invalidNote}` };
      }
      if (failed.length > 0) {
        const patchedNote = patched.length ? `patched ${patched.join(', ')}; ` : '';
        return { label, status: 'FAIL', message: `${patchedNote}failed to patch ${failed.join(', ')}${invalidNote}` };
      }
      return { label, status: invalidConfigs.length > 0 ? 'WARN' : 'PASS', message: `Patched env.RECALL_DB_PATH in ${patched.join(', ')}${invalidNote}` };
    },
  };
}

// ─────────────────────────────────────────
// Check: completion sentinel (#27)
// ─────────────────────────────────────────
//
// install.sh / update.sh write $RECALL_DIR/.install-incomplete at start and
// remove it only after the post-install self-check passes. A leftover marker
// means a prior run was interrupted before it could verify (SIGKILL, closed
// terminal, power loss) — the install may be partial. Warn-only: re-running
// ./packaging/install.sh converges (it is idempotent). Exported + path-injected so it is
// unit-testable without the real install root, mirroring probeSymlink/probeMcpEnv.
export function probeInstallSentinel(markerPath: string): CheckResult {
  const label = 'Install completed (no interrupted run)';
  if (!existsSync(markerPath)) {
    return { label, status: 'PASS', message: 'No interrupted install/update detected' };
  }
  let detail = '';
  try { detail = readFileSync(markerPath, 'utf-8').trim(); } catch { /* unreadable — still flag it */ }
  const suffix = detail ? ` (${detail})` : '';
  return {
    label,
    status: 'WARN',
    message: `A previous install/update did not finish${suffix} - re-run ./packaging/install.sh to converge (idempotent), or 'recall doctor --fix' for install/configuration drift`,
  };
}

// ─────────────────────────────────────────
// Main entry point
// ─────────────────────────────────────────
export async function runDoctor(opts: DoctorOptions = {}): Promise<void> {
  if (!opts.json) {
    console.log('');
    console.log(`${C.bold}recall doctor — Memory Subsystem Health Check${C.reset}`);
    console.log(`${C.dim}${'─'.repeat(50)}${C.reset}`);
    console.log('');
  }

  const results: CheckResult[] = [];

  // Run synchronous checks
  results.push(checkDatabase());
  results.push(checkMessages());
  results.push(checkStructuredData());
  results.push(checkFtsIndexes());
  results.push(checkVectorIndex());
  results.push(checkEmbeddingModel());
  results.push(checkExtractionFiles());
  results.push(checkExtractLog());
  results.push(checkTrackerLockouts());

  // Async check
  results.push(await checkOllama());

  // More synchronous checks
  results.push(checkMcpServer());
  results.push(checkClaudeCli());
  results.push(checkGrowth());

  // Symlink health checks (new in Phase 3 of the install-layout refactor).
  // Each probe returns a result + optional repair fn; with --fix we apply
  // repairs and substitute the post-repair result for the report.
  const home = homedir();
  const root = getRecallHome();
  const pluginState = claudePluginState(home);
  const symlinkChecks = buildSymlinkProbes(home, root, pluginState).map(probeSymlink);
  for (const sc of symlinkChecks) {
    results.push(resolveProbeResult(sc, !!opts.fix));
  }

  // Skill command surface floor (#235): the per-file probes above go silent
  // when zero skill canonicals exist, so add an explicit WARN for a blanked
  // command surface — the sole command surface since #228.
  results.push(probeSkillSurface(root));
  results.push(probeClaudePlugin(home, root, pluginState));
  results.push(...probeEmpryo(home, root, getDbPath()));

  const mcpEnvCheck = probeMcpEnv({
    targets: claudeMcpConfigTargets(home),
    resolvedDbPath: getDbPath(),
    runtimeDbPathOverride: process.env.RECALL_DB_PATH || process.env.MEM_DB_PATH || undefined,
  });
  results.push(resolveProbeResult(mcpEnvCheck, !!opts.fix && pluginState.status !== 'unknown'));

  // Completion sentinel (#27): a leftover .install-incomplete marker means a
  // prior install/update was interrupted before its self-check ran. Warn-only —
  // re-running ./packaging/install.sh converges; doctor does not auto-repair it.
  results.push(probeInstallSentinel(join(getRecallHome(), '.install-incomplete')));

  results.push(
    ...probeLearnedTail(findTailDestinations(), (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    }),
  );

  if (opts.json) {
    console.log(JSON.stringify({
      checks: results.map(r => ({ label: r.label, status: r.status, message: r.message })),
      passing: results.filter(r => r.status === 'PASS' || r.status === 'INFO').length,
      total: results.length,
      failed: results.filter(r => r.status === 'FAIL').length,
      warned: results.filter(r => r.status === 'WARN').length,
    }));
    return;
  }

  // Print all results
  for (const r of results) {
    printResult(r);
  }

  // Score: PASS + INFO count as "passing"
  const passing = results.filter(r => r.status === 'PASS' || r.status === 'INFO').length;
  const total = results.length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const warned = results.filter(r => r.status === 'WARN').length;

  console.log('');
  console.log(`${C.dim}${'─'.repeat(50)}${C.reset}`);

  const scoreColor = failed > 0 ? C.fail : warned > 0 ? C.warn : C.pass;
  console.log(`  ${scoreColor}${C.bold}Health score: ${passing}/${total} checks passed${C.reset}`);

  if (failed > 0) {
    console.log(`  ${C.fail}${failed} critical failure(s) require attention${C.reset}`);
  }
  if (warned > 0) {
    console.log(`  ${C.warn}${warned} warning(s) may indicate degraded functionality${C.reset}`);
  }
  if (failed === 0 && warned === 0) {
    console.log(`  ${C.pass}All systems nominal${C.reset}`);
  }

  console.log('');
}
