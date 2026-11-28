// recall recent command

import { getDb } from '../db/connection.js';
import {
  recentMessages,
  recentDecisions,
  recentLearnings,
  recentBreadcrumbs,
  recentLoaEntries,
} from '../lib/memory.js';
import type { Session } from '../types/index.js';
import { blank, bold, dim, heading, oneLine, print, shortDate, tag } from '../lib/display.js';

interface RecentOptions {
  project?: string;
  limit?: number;
  json?: boolean;
}

const TABLES = ['messages', 'decisions', 'learnings', 'breadcrumbs', 'loa', 'sessions', 'docs', 'telos', 'all'] as const;

interface DocRow { id: number; title: string; type: string; created_at?: string }
interface TelosRow { id: number; code: string; type: string; title: string; updated_at?: string }

export function runRecent(table: string | undefined, options: RecentOptions): void {
  const limit = options.limit || 10;

  if ((table === 'docs' || table === 'telos') && options.project) {
    console.error(`--project does not apply to ${table}: those records are not stored per project.`);
    process.exit(1);
  }

  if (options.json) {
    emitRecentJson(table, limit, options.project);
    return;
  }

  if (!table || table === 'all') {
    showRecentAll(limit, options.project);
    return;
  }

  switch (table) {
    case 'messages': return showRecentMessages(limit, options.project);
    case 'decisions': return showRecentDecisions(limit, options.project);
    case 'learnings': return showRecentLearnings(limit, options.project);
    case 'breadcrumbs': return showRecentBreadcrumbs(limit, options.project);
    case 'loa': return showRecentLoa(limit, options.project);
    case 'sessions': return showRecentSessions(limit, options.project);
    case 'docs': return showRecentDocs(limit);
    case 'telos': return showRecentTelos(limit);
    default:
      console.error(`Unknown table: ${table}`);
      console.error(`Valid tables: ${TABLES.join(', ')}`);
      process.exit(1);
  }
}

function emitRecentJson(table: string | undefined, limit: number, project?: string): void {
  switch (table) {
    case 'decisions':
      console.log(JSON.stringify(recentDecisions(limit, project).map(d => ({
        id: d.id ?? null,
        created_at: d.created_at ?? null,
        project: d.project ?? null,
        category: d.category ?? null,
        status: d.status,
        confidence: d.confidence ?? null,
        importance: d.importance ?? null,
        decision: d.decision,
        reasoning: d.reasoning ?? null,
        alternatives: d.alternatives ?? null,
      }))));
      return;
    case 'learnings':
      console.log(JSON.stringify(recentLearnings(limit, project).map(l => ({
        id: l.id ?? null,
        created_at: l.created_at ?? null,
        project: l.project ?? null,
        category: l.category ?? null,
        confidence: l.confidence ?? null,
        importance: l.importance ?? null,
        tags: l.tags ?? null,
        problem: l.problem,
        solution: l.solution ?? null,
        prevention: l.prevention ?? null,
      }))));
      return;
    default:
      console.error('recent --json supports: decisions, learnings');
      process.exit(1);
  }
}

function section(title: string): void {
  print(dim(title));
}

function row(head: string, body: string): void {
  print(`  ${head}`);
  print(`  ${dim(body)}`);
}

function showRecentAll(limit: number, project?: string): void {
  const per = Math.max(2, Math.min(3, limit));
  print(heading('recent'));
  blank();

  const messages = recentMessages(per, project);
  if (messages.length > 0) {
    section('messages');
    for (const m of messages) row(`${tag(m.role)} ${shortDate(m.timestamp)}`, oneLine(m.content, 88));
    blank();
  }

  const decisions = recentDecisions(per, project);
  if (decisions.length > 0) {
    section('decisions');
    for (const d of decisions) row(`${bold(`#${d.id}`)} ${shortDate(d.created_at)}`, oneLine(d.decision, 88));
    blank();
  }

  const learnings = recentLearnings(per, project);
  if (learnings.length > 0) {
    section('learnings');
    for (const l of learnings) row(`${bold(`#${l.id}`)} ${shortDate(l.created_at)}`, oneLine(l.problem, 88));
    blank();
  }

  const breadcrumbs = recentBreadcrumbs(per, project);
  if (breadcrumbs.length > 0) {
    section('breadcrumbs');
    for (const b of breadcrumbs) row(`${bold(`#${b.id}`)} ${shortDate(b.created_at)}`, oneLine(b.content, 88));
    blank();
  }

  const loa = recentLoaEntries(per, project);
  if (loa.length > 0) {
    section('loa');
    for (const e of loa) row(`${bold(`#${e.id}`)} ${shortDate(e.created_at)}`, oneLine(e.title, 88));
  }
}

function block(body: string, style: (s: string) => string = (s) => s): void {
  for (const line of body.trimEnd().split('\n')) print(`  ${style(line)}`);
}

function empty(what: string): void {
  print(dim(`No ${what}.`));
}

function showRecentMessages(limit: number, project?: string): void {
  const messages = recentMessages(limit, project);
  if (messages.length === 0) return empty('messages');
  print(heading(`${messages.length} messages`));
  blank();
  for (const m of messages) {
    row(`${tag(m.role)} ${shortDate(m.timestamp)} ${dim(m.timestamp.split('T')[1]?.slice(0, 5) ?? '')}`, oneLine(m.content, 100));
    blank();
  }
}

function showRecentDecisions(limit: number, project?: string): void {
  const decisions = recentDecisions(limit, project);
  if (decisions.length === 0) return empty('decisions');
  print(heading(`${decisions.length} decisions`));
  blank();
  for (const d of decisions) {
    const projectTag = d.project ? ` ${tag(d.project)}` : '';
    const conf = d.confidence && d.confidence !== 'medium' ? ` ${dim(d.confidence)}` : '';
    print(`  ${bold(`#${d.id}`)}${projectTag}${conf}  ${dim(shortDate(d.created_at))}`);
    block(d.decision);
    if (d.reasoning) block(d.reasoning, dim);
    blank();
  }
}

function showRecentLearnings(limit: number, project?: string): void {
  const learnings = recentLearnings(limit, project);
  if (learnings.length === 0) return empty('learnings');
  print(heading(`${learnings.length} learnings`));
  blank();
  for (const l of learnings) {
    const projectTag = l.project ? ` ${tag(l.project)}` : '';
    print(`  ${bold(`#${l.id}`)}${projectTag}  ${dim(shortDate(l.created_at))}`);
    block(l.problem);
    if (l.solution) block(l.solution, dim);
    blank();
  }
}

function showRecentBreadcrumbs(limit: number, project?: string): void {
  const breadcrumbs = recentBreadcrumbs(limit, project);
  if (breadcrumbs.length === 0) return empty('breadcrumbs');
  print(heading(`${breadcrumbs.length} breadcrumbs`));
  blank();
  for (const b of breadcrumbs) {
    const projectTag = b.project ? ` ${tag(b.project)}` : '';
    const importance = b.importance !== 5 ? ` ${dim(`i${b.importance}`)}` : '';
    print(`  ${bold(`#${b.id}`)}${projectTag}${importance}  ${dim(shortDate(b.created_at))}`);
    block(b.content);
    blank();
  }
}

function showRecentLoa(limit: number, project?: string): void {
  const entries = recentLoaEntries(limit, project);
  if (entries.length === 0) return empty('LoA entries');
  print(heading(`${entries.length} loa`));
  blank();
  for (const e of entries) {
    const projectTag = e.project ? ` ${tag(e.project)}` : '';
    const parent = e.parent_loa_id ? ` ${dim(`→ #${e.parent_loa_id}`)}` : '';
    print(`  ${bold(`#${e.id}`)}${projectTag}  ${dim(shortDate(e.created_at))}${parent}`);
    print(`  ${oneLine(e.title, 120)}`);
    print(`  ${dim(`${e.message_count || 0} messages`)}`);
    blank();
  }
}

function showRecentSessions(limit: number, project?: string): void {
  const db = getDb();
  const sql = project
    ? 'SELECT * FROM sessions WHERE project = ? ORDER BY started_at DESC LIMIT ?'
    : 'SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?';
  const sessions = db.prepare(sql).all(...(project ? [project, limit] : [limit])) as Session[];
  if (sessions.length === 0) return empty('sessions');
  print(heading(`${sessions.length} sessions`));
  blank();
  for (const s of sessions) {
    const projectTag = s.project ? ` ${tag(s.project)}` : '';
    print(`  ${bold(`#${s.id}`)}${projectTag}  ${dim(shortDate(s.started_at))}`);
    print(`  ${oneLine(s.summary || s.session_id, 120)}`);
    blank();
  }
}

function showRecentDocs(limit: number): void {
  const db = getDb();
  const docs = db.prepare('SELECT id, title, type, created_at FROM documents ORDER BY created_at DESC LIMIT ?').all(limit) as DocRow[];
  if (docs.length === 0) return empty('documents');
  print(heading(`${docs.length} documents`));
  blank();
  for (const d of docs) {
    print(`  ${bold(`#${d.id}`)} ${tag(d.type)}  ${dim(shortDate(d.created_at))}`);
    print(`  ${oneLine(d.title, 120)}`);
    blank();
  }
}

function showRecentTelos(limit: number): void {
  const db = getDb();
  const rows = db.prepare('SELECT id, code, type, title, updated_at FROM telos ORDER BY updated_at DESC LIMIT ?').all(limit) as TelosRow[];
  if (rows.length === 0) return empty('telos entries');
  print(heading(`${rows.length} telos`));
  blank();
  for (const t of rows) {
    print(`  ${bold(t.code)} ${tag(t.type)}`);
    print(`  ${oneLine(t.title, 120)}`);
    blank();
  }
}
