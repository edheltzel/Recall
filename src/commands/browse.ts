import * as readline from 'readline';
import { getDb } from '../db/connection.js';
import { getStats, search } from '../lib/memory.js';
import { accent, blank, bold, dim, isTTY, oneLine, print, rule, shortDate, tag } from '../lib/display.js';

interface BrowseOptions {
  project?: string;
  limit?: number;
}

type Kind = 'decisions' | 'learnings' | 'breadcrumbs' | 'loa' | 'messages';

const KINDS: { key: string; kind: Kind; label: string }[] = [
  { key: '1', kind: 'decisions', label: 'decisions' },
  { key: '2', kind: 'learnings', label: 'learnings' },
  { key: '3', kind: 'breadcrumbs', label: 'breadcrumbs' },
  { key: '4', kind: 'loa', label: 'loa' },
  { key: '5', kind: 'messages', label: 'messages' },
];

interface Row {
  ref: string;
  table: string;
  id: number;
  when: string;
  title: string;
  detail: string;
  meta: string;
}

const PAGE = 12;

export async function runBrowse(options: BrowseOptions): Promise<void> {
  const limit = options.limit && options.limit > 0 ? options.limit : 200;
  const stats = getStats();
  let kind: Kind = 'decisions';
  let query = '';
  let cursor = 0;
  let scroll = 0;
  let open: Row | null = null;

  const load = (): Row[] => loadRows(kind, query, options.project, limit);

if (!isTTY || !process.stdin.isTTY) {
      renderPlain(stats, load());
      return;
    }

  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  readline.emitKeypressEvents(stdin);
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();

  const paint = () => {
    const rows = load();
    if (cursor >= rows.length) cursor = Math.max(0, rows.length - 1);
    if (cursor < scroll) scroll = cursor;
    if (cursor >= scroll + PAGE) scroll = cursor - PAGE + 1;
    draw(stats, kind, query, rows, cursor, scroll, open, options.project);
  };

  const done = () => {
    if (stdin.isTTY) stdin.setRawMode(!!wasRaw);
    stdin.pause();
    process.stdout.write('\u001b[?25h\u001b[0m');
    print(dim('left browse'));
  };

  paint();
  process.stdout.write('\u001b[?25l');

  await new Promise<void>((resolve) => {
    const onKey = (_str: string, key: { name?: string; ctrl?: boolean; sequence?: string }) => {
      if (key.ctrl && key.name === 'c') { done(); resolve(); return; }
      if (open) {
        if (key.name === 'escape' || key.name === 'q' || key.name === 'return' || key.name === 'backspace') open = null;
        paint();
        return;
      }
      if (key.name === 'q' || key.name === 'escape') { done(); resolve(); return; }
      const picked = KINDS.find((k) => k.key === key.name || k.key === key.sequence);
      if (picked) { kind = picked.kind; query = ''; cursor = 0; scroll = 0; paint(); return; }
      if (key.name === 'tab' || key.name === 'right') { kind = step(kind, 1); query = ''; cursor = 0; scroll = 0; paint(); return; }
      if (key.name === 'left') { kind = step(kind, -1); query = ''; cursor = 0; scroll = 0; paint(); return; }
      if (key.name === 'down' || key.name === 'j') { cursor += 1; paint(); return; }
      if (key.name === 'up' || key.name === 'k') { cursor = Math.max(0, cursor - 1); paint(); return; }
      if (key.name === 'return') { open = load()[cursor] ?? null; paint(); return; }
      if (key.name === 'backspace') { query = query.slice(0, -1); cursor = 0; scroll = 0; paint(); return; }
      if (key.sequence && key.sequence.length === 1 && /[^\u0000-\u001f]/.test(key.sequence)) {
        query += key.sequence;
        cursor = 0;
        scroll = 0;
        paint();
      }
    };
    stdin.on('keypress', onKey);
  });
}

function step(kind: Kind, dir: number): Kind {
  const i = KINDS.findIndex((k) => k.kind === kind);
  return KINDS[(i + dir + KINDS.length) % KINDS.length].kind;
}

function loadRows(kind: Kind, query: string, project: string | undefined, limit: number): Row[] {
  const trimmed = query.trim();
  if (trimmed.length > 0) {
    return search(trimmed, { table: kind === 'loa' ? 'loa' : kind, project, limit: Math.min(limit, 50) }).map((r) => ({
      ref: `${r.table}#${r.id}`,
      table: r.table,
      id: r.id,
      when: shortDate(r.created_at),
      title: oneLine(r.content, 96),
      detail: r.content,
      meta: r.project ? tag(r.project) : '',
    }));
  }
  return listKind(kind, project, limit);
}

function listKind(kind: Kind, project: string | undefined, limit: number): Row[] {
  const db = getDb();
  const where = project ? 'WHERE project = ?' : '';
  const args = project ? [project, limit] : [limit];
  const rows = (sql: string) => db.prepare(sql).all(...args) as Record<string, unknown>[];

  switch (kind) {
    case 'decisions':
      return rows(`SELECT id, created_at, project, decision, reasoning, status FROM decisions ${where} ORDER BY created_at DESC LIMIT ?`).map((r) => ({
        ref: `decisions#${r.id}`, table: 'decisions', id: Number(r.id), when: shortDate(String(r.created_at ?? '')),
        title: oneLine(String(r.decision), 96), detail: [r.decision, r.reasoning].filter(Boolean).join('\n\n'),
        meta: `${tag(String(r.status))}${r.project ? ' ' + tag(String(r.project)) : ''}`,
      }));
    case 'learnings':
      return rows(`SELECT id, created_at, project, problem, solution FROM learnings ${where} ORDER BY created_at DESC LIMIT ?`).map((r) => ({
        ref: `learnings#${r.id}`, table: 'learnings', id: Number(r.id), when: shortDate(String(r.created_at ?? '')),
        title: oneLine(String(r.problem), 96), detail: [r.problem, r.solution].filter(Boolean).join('\n\n'),
        meta: r.project ? tag(String(r.project)) : '',
      }));
    case 'breadcrumbs':
      return rows(`SELECT id, created_at, project, content, importance FROM breadcrumbs ${where} ORDER BY created_at DESC LIMIT ?`).map((r) => ({
        ref: `breadcrumbs#${r.id}`, table: 'breadcrumbs', id: Number(r.id), when: shortDate(String(r.created_at ?? '')),
        title: oneLine(String(r.content), 96), detail: String(r.content),
        meta: `${r.project ? tag(String(r.project)) + ' ' : ''}${dim('i' + r.importance)}`,
      }));
    case 'loa':
      return rows(`SELECT id, created_at, project, title, fabric_extract FROM loa_entries ${where} ORDER BY created_at DESC LIMIT ?`).map((r) => ({
        ref: `loa#${r.id}`, table: 'loa', id: Number(r.id), when: shortDate(String(r.created_at ?? '')),
        title: oneLine(String(r.title), 96), detail: String(r.fabric_extract ?? ''),
        meta: r.project ? tag(String(r.project)) : '',
      }));
    case 'messages':
      return rows(`SELECT id, timestamp, project, role, content FROM published_messages ${where} ORDER BY timestamp DESC LIMIT ?`).map((r) => ({
        ref: `messages#${r.id}`, table: 'messages', id: Number(r.id), when: shortDate(String(r.timestamp ?? '')),
        title: oneLine(String(r.content), 96), detail: String(r.content),
        meta: tag(String(r.role)),
      }));
  }
}

function draw(
  stats: ReturnType<typeof getStats>,
  kind: Kind,
  query: string,
  rows: Row[],
  cursor: number,
  scroll: number,
  open: Row | null,
  project?: string,
): void {
  const width = Math.max(60, process.stdout.columns || 80);
  const out: string[] = ['\u001b[2J\u001b[H'];
  const size = (stats.db_size_bytes / (1024 * 1024)).toFixed(1);
  out.push(`${bold(accent('recall'))}  ${dim('browse')}   ${dim(`${stats.decisions} decisions · ${stats.learnings} learnings · ${stats.breadcrumbs} breadcrumbs · ${stats.loa_entries} loa · ${size} MB`)}`);
  if (project) out.push(dim(`project ${project}`));
  out.push(rule(Math.min(width - 2, 72)));

  const tabs = KINDS.map((k) => (k.kind === kind ? bold(accent(`${k.key} ${k.label}`)) : dim(`${k.key} ${k.label}`))).join(dim('   '));
  out.push(tabs);
  out.push(`${dim('filter')}  ${query.length > 0 ? query : dim('type to search this table')}${query.length > 0 ? dim('  ⌫ clears') : ''}`);
  out.push(rule(Math.min(width - 2, 72)));

  if (open) {
    out.push(`${bold(open.ref)}  ${dim(open.when)}  ${open.meta}`);
    out.push('');
    for (const line of open.detail.split('\n').slice(0, 24)) out.push(oneLine(line, width - 4) || ' ');
    out.push('');
    out.push(dim('esc back · q quit'));
  } else if (rows.length === 0) {
    out.push(dim(query ? 'Nothing matches.' : 'Nothing here yet.'));
    out.push('');
    out.push(dim('1–5 switch table · type to filter · q quit'));
  } else {
    const slice = rows.slice(scroll, scroll + PAGE);
    slice.forEach((r, i) => {
      const on = scroll + i === cursor;
      const mark = on ? accent('▸') : ' ';
      const head = on ? bold(r.title) : r.title;
      out.push(`${mark} ${dim(r.when)}  ${head}`);
      out.push(`  ${dim(r.ref)}  ${r.meta}`);
    });
    const more = rows.length - (scroll + slice.length);
    out.push('');
    out.push(dim(`${cursor + 1}/${rows.length}${more > 0 ? ` · ${more} more` : ''}   ↑↓ move · enter open · 1–5 table · q quit`));
  }

  process.stdout.write(out.join('\n') + '\n');
}

function renderPlain(stats: ReturnType<typeof getStats>, rows: Row[]): void {
  const size = (stats.db_size_bytes / (1024 * 1024)).toFixed(2);
  print(`${bold('recall browse')}  ${dim(`${size} MB · not a terminal, listing decisions`)}`);
  blank();
  if (rows.length === 0) { print(dim('Nothing here yet.')); return; }
  for (const r of rows.slice(0, 40)) {
    print(`${dim(r.when)}  ${r.title}`);
    print(`  ${dim(r.ref)}  ${r.meta}`);
  }
  if (rows.length > 40) print(dim(`… ${rows.length - 40} more`));
}
