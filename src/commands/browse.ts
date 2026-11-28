import * as readline from 'readline';
import { getDb } from '../db/connection.js';
import { getStats } from '../lib/memory.js';
import { accent, blank, bold, dim, oneLine, print, rule, shortDate, tag } from '../lib/display.js';

interface BrowseOptions {
  project?: string;
  limit?: number;
}

export type Kind = 'decisions' | 'learnings' | 'breadcrumbs' | 'loa' | 'messages';

const KINDS: { key: string; kind: Kind; label: string; short: string }[] = [
  { key: '1', kind: 'decisions', label: 'decisions', short: 'dec' },
  { key: '2', kind: 'learnings', label: 'learnings', short: 'learn' },
  { key: '3', kind: 'breadcrumbs', label: 'breadcrumbs', short: 'crumb' },
  { key: '4', kind: 'loa', label: 'loa', short: 'loa' },
  { key: '5', kind: 'messages', label: 'messages', short: 'msg' },
];

export interface Row {
  ref: string;
  table: string;
  id: number;
  when: string;
  title: string;
  detail: string;
  meta: string;
}

type DbRow = { [key: string]: unknown };

interface Source {
  table: string;
  fts: string;
  columns: string;
  order: string;
  map: (r: DbRow) => Row;
}

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

const SOURCES: { [K in Kind]: Source } = {
  decisions: {
    table: 'decisions', fts: 'decisions_fts', order: 't.created_at',
    columns: 't.id, t.created_at, t.project, t.decision, t.reasoning, t.status',
    map: (r) => ({
      ref: `decisions#${r.id}`, table: 'decisions', id: Number(r.id), when: shortDate(text(r.created_at)),
      title: text(r.decision), detail: [r.decision, r.reasoning].filter(Boolean).join('\n\n'),
      meta: `${tag(text(r.status))}${r.project ? ' ' + tag(text(r.project)) : ''}`,
    }),
  },
  learnings: {
    table: 'learnings', fts: 'learnings_fts', order: 't.created_at',
    columns: 't.id, t.created_at, t.project, t.problem, t.solution',
    map: (r) => ({
      ref: `learnings#${r.id}`, table: 'learnings', id: Number(r.id), when: shortDate(text(r.created_at)),
      title: text(r.problem), detail: [r.problem, r.solution].filter(Boolean).join('\n\n'),
      meta: r.project ? tag(text(r.project)) : '',
    }),
  },
  breadcrumbs: {
    table: 'breadcrumbs', fts: 'breadcrumbs_fts', order: 't.created_at',
    columns: 't.id, t.created_at, t.project, t.content, t.importance',
    map: (r) => ({
      ref: `breadcrumbs#${r.id}`, table: 'breadcrumbs', id: Number(r.id), when: shortDate(text(r.created_at)),
      title: text(r.content), detail: text(r.content),
      meta: `${r.project ? tag(text(r.project)) + ' ' : ''}${dim('i' + r.importance)}`,
    }),
  },
  loa: {
    table: 'loa_entries', fts: 'loa_fts', order: 't.created_at',
    columns: 't.id, t.created_at, t.project, t.title, t.fabric_extract',
    map: (r) => ({
      ref: `loa#${r.id}`, table: 'loa', id: Number(r.id), when: shortDate(text(r.created_at)),
      title: text(r.title), detail: [r.title, r.fabric_extract].filter(Boolean).join('\n\n'),
      meta: r.project ? tag(text(r.project)) : '',
    }),
  },
  messages: {
    table: 'published_messages', fts: 'messages_fts', order: 't.timestamp',
    columns: 't.id, t.timestamp, t.project, t.role, t.content',
    map: (r) => ({
      ref: `messages#${r.id}`, table: 'messages', id: Number(r.id), when: shortDate(text(r.timestamp)),
      title: text(r.content), detail: text(r.content),
      meta: tag(text(r.role)),
    }),
  },
};

export function ftsQuery(query: string): string {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"`);
  if (terms.length === 0) return '';
  terms[terms.length - 1] += '*';
  return terms.join(' ');
}

export function loadRows(kind: Kind, query: string, project: string | undefined, limit: number): Row[] {
  const db = getDb();
  const source = SOURCES[kind];
  const match = ftsQuery(query);
  const scope = project ? 'AND t.project = ?' : '';
  try {
    if (match) {
      const sql = `SELECT ${source.columns} FROM ${source.fts} f JOIN ${source.table} t ON t.id = f.rowid WHERE ${source.fts} MATCH ? ${scope} ORDER BY f.rank LIMIT ?`;
      const args = project ? [match, project, limit] : [match, limit];
      return (db.prepare(sql).all(...args) as DbRow[]).map(source.map);
    }
    const sql = `SELECT ${source.columns} FROM ${source.table} t WHERE 1 = 1 ${scope} ORDER BY ${source.order} DESC LIMIT ?`;
    const args = project ? [project, limit] : [limit];
    return (db.prepare(sql).all(...args) as DbRow[]).map(source.map);
  } catch {
    return [];
  }
}

export interface View {
  kind: Kind;
  query: string;
  filtering: boolean;
  cursor: number;
  scroll: number;
  open: Row | null;
  detailTop: number;
}

export interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

export type Effect = 'quit' | 'open' | 'reload' | 'paint' | 'none';

export function newView(): View {
  return { kind: 'decisions', query: '', filtering: false, cursor: 0, scroll: 0, open: null, detailTop: 0 };
}

function printable(key: Key): string | null {
  if (key.ctrl || key.meta || !key.sequence || key.sequence.length !== 1) return null;
  return /[\u0020-\u007e\u00a0-\uffff]/.test(key.sequence) ? key.sequence : null;
}

function switchTo(view: View, kind: Kind): Effect {
  view.kind = kind;
  view.query = '';
  view.filtering = false;
  view.cursor = 0;
  view.scroll = 0;
  return 'reload';
}

function resetCursor(view: View): Effect {
  view.cursor = 0;
  view.scroll = 0;
  return 'reload';
}

export function handleKey(view: View, key: Key): Effect {
  if (key.ctrl && key.name === 'c') return 'quit';

  if (view.open) {
    if (key.name === 'down' || key.name === 'j') { view.detailTop += 1; return 'paint'; }
    if (key.name === 'up' || key.name === 'k') { view.detailTop = Math.max(0, view.detailTop - 1); return 'paint'; }
    if (key.name === 'q') return 'quit';
    if (key.name === 'escape' || key.name === 'return' || key.name === 'backspace' || key.name === 'left') {
      view.open = null;
      return 'paint';
    }
    return 'none';
  }

  if (key.name === 'down') { view.cursor += 1; return 'paint'; }
  if (key.name === 'up') { view.cursor = Math.max(0, view.cursor - 1); return 'paint'; }
  if (key.name === 'tab') return switchTo(view, step(view.kind, key.shift ? -1 : 1));
  if (key.name === 'return') {
    if (view.filtering) { view.filtering = false; return 'paint'; }
    return 'open';
  }

  if (view.filtering) {
    if (key.name === 'escape') { view.filtering = false; view.query = ''; return resetCursor(view); }
    if (key.name === 'backspace') { view.query = view.query.slice(0, -1); return resetCursor(view); }
    const ch = printable(key);
    if (ch === null) return 'none';
    view.query += ch;
    return resetCursor(view);
  }

  if (key.name === 'q' || key.name === 'escape') return 'quit';
  if (key.name === 'j') { view.cursor += 1; return 'paint'; }
  if (key.name === 'k') { view.cursor = Math.max(0, view.cursor - 1); return 'paint'; }
  if (key.name === 'right' || key.name === 'l') return switchTo(view, step(view.kind, 1));
  if (key.name === 'left' || key.name === 'h') return switchTo(view, step(view.kind, -1));
  if (key.sequence === '/') { view.filtering = true; return 'paint'; }
  if (key.name === 'backspace' && view.query) { view.query = ''; return resetCursor(view); }
  const picked = KINDS.find((k) => k.key === key.sequence);
  if (picked) return switchTo(view, picked.kind);
  return 'none';
}

export async function runBrowse(options: BrowseOptions): Promise<void> {
  const limit = options.limit && options.limit > 0 ? options.limit : 200;
  const stats = getStats();
  const view = newView();

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    renderPlain(stats, loadRows(view.kind, '', options.project, limit));
    return;
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  const wasRaw = stdin.isRaw;
  let rows = loadRows(view.kind, view.query, options.project, limit);

  readline.emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();

  const paint = () => {
    stdout.write(frame(stats, view, rows, { columns: stdout.columns || 80, rows: stdout.rows || 24 }, options.project));
  };

  stdout.write('\u001b[?1049h\u001b[?25l');
  paint();
  stdout.on('resize', paint);

  await new Promise<void>((resolve) => {
    const onKey = (_str: string, key: Key) => {
      const effect = handleKey(view, key ?? {});
      if (effect === 'quit') {
        stdin.off('keypress', onKey);
        stdout.off('resize', paint);
        stdin.setRawMode(!!wasRaw);
        stdin.pause();
        stdout.write('\u001b[0m\u001b[?25h\u001b[?1049l');
        resolve();
        return;
      }
      if (effect === 'reload') rows = loadRows(view.kind, view.query, options.project, limit);
      if (effect === 'open') {
        view.open = rows[view.cursor] ?? null;
        view.detailTop = 0;
      }
      if (effect !== 'none') paint();
    };
    stdin.on('keypress', onKey);
  });
}

function step(kind: Kind, dir: number): Kind {
  const i = KINDS.findIndex((k) => k.kind === kind);
  return KINDS[(i + dir + KINDS.length) % KINDS.length].kind;
}

function wrap(body: string, width: number): string[] {
  const lines: string[] = [];
  for (const raw of body.replace(/\t/g, '  ').split('\n')) {
    let line = raw.trimEnd();
    if (line.length === 0) { lines.push(''); continue; }
    while (line.length > width) {
      const cut = line.lastIndexOf(' ', width);
      const at = cut > width / 2 ? cut : width;
      lines.push(line.slice(0, at));
      line = line.slice(at).trimStart();
    }
    lines.push(line);
  }
  return lines;
}

export function frame(
  stats: ReturnType<typeof getStats>,
  view: View,
  rows: Row[],
  screen: { columns: number; rows: number },
  project?: string,
): string {
  const width = Math.max(20, screen.columns) - 1;
  const height = Math.max(8, screen.rows);
  const size = (stats.db_size_bytes / (1024 * 1024)).toFixed(1);
  const head: string[] = [];
  const summary = oneLine(`${stats.decisions} decisions · ${stats.learnings} learnings · ${stats.breadcrumbs} breadcrumbs · ${stats.loa_entries} loa · ${size} MB`, Math.max(1, width - 17));
  head.push(`${bold(accent('recall'))}  ${dim('browse')}   ${dim(summary)}`);
  if (project) head.push(dim(oneLine(`project ${project}`, width)));
  head.push(rule(Math.min(width, 72)));
  const long = KINDS.map((k) => `${k.key} ${k.label}`).join('   ').length <= width;
  head.push(KINDS.map((k) => {
    const label = `${k.key} ${long ? k.label : k.short}`;
    return k.kind === view.kind ? bold(accent(label)) : dim(label);
  }).join(dim(long ? '   ' : ' ')));
  if (view.filtering) head.push(`${accent('/')} ${oneLine(view.query, width - 4)}${accent('▏')}`);
  else if (view.query) head.push(`${dim('filter')}  ${oneLine(view.query, width - 20)}${dim('  ⌫ clears')}`);
  else head.push(dim('/ to filter'));
  head.push(rule(Math.min(width, 72)));

  const body: string[] = [];
  const room = height - head.length - 2;
  let footer: string;

  if (view.open) {
    const open = view.open;
    const lines = wrap(open.detail, width - 2);
    const visible = Math.max(1, room - 2);
    view.detailTop = Math.max(0, Math.min(view.detailTop, lines.length - visible));
    body.push(`${bold(open.ref)}  ${dim(open.when)}  ${open.meta}`);
    body.push('');
    for (const line of lines.slice(view.detailTop, view.detailTop + visible)) body.push(`  ${line}`);
    const more = lines.length > visible ? `${view.detailTop + 1}–${Math.min(lines.length, view.detailTop + visible)}/${lines.length} · ↑↓ scroll · ` : '';
    footer = `${more}esc back · q quit`;
  } else if (rows.length === 0) {
    body.push(dim(view.query ? 'Nothing matches.' : 'Nothing here yet.'));
    footer = view.filtering ? 'enter keep · esc clear' : '1–5 table · / filter · q quit';
  } else {
    const page = Math.max(1, Math.floor(room / 2));
    if (view.cursor >= rows.length) view.cursor = rows.length - 1;
    if (view.cursor < view.scroll) view.scroll = view.cursor;
    if (view.cursor >= view.scroll + page) view.scroll = view.cursor - page + 1;
    const slice = rows.slice(view.scroll, view.scroll + page);
    slice.forEach((r, i) => {
      const on = view.scroll + i === view.cursor;
      const title = oneLine(r.title, Math.max(1, width - 14));
      body.push(`${on ? accent('▸') : ' '} ${dim(r.when.padEnd(10))}  ${on ? bold(title) : title}`);
      body.push(`  ${dim(r.ref)}  ${r.meta}`);
    });
    const more = rows.length - (view.scroll + slice.length);
    const keys = view.filtering ? 'enter keep · esc clear' : '↑↓ move · enter open · / filter · 1–5 table · q quit';
    footer = `${view.cursor + 1}/${rows.length}${more > 0 ? ` · ${more} more` : ''}   ${keys}`;
  }

  const lines = [...head, ...body.slice(0, room)];
  while (lines.length < height - 1) lines.push('');
  lines.push(dim(oneLine(footer, width)));
  return `\u001b[H\u001b[2J${lines.join('\n')}`;
}

function renderPlain(stats: ReturnType<typeof getStats>, rows: Row[]): void {
  const size = (stats.db_size_bytes / (1024 * 1024)).toFixed(2);
  print(`${bold('recall browse')}  ${dim(`${size} MB · not a terminal, listing decisions`)}`);
  blank();
  if (rows.length === 0) { print(dim('Nothing here yet.')); return; }
  for (const r of rows.slice(0, 40)) {
    print(`${dim(r.when)}  ${oneLine(r.title, 96)}`);
    print(`  ${dim(r.ref)}  ${r.meta}`);
  }
  if (rows.length > 40) print(dim(`… ${rows.length - 40} more`));
}
