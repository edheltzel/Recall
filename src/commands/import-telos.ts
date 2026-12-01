// TELOS: the telos table is canonical. Filled by the do-recall-telos interview through add/update; import is a one-shot from a user-supplied folder.

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join, basename, resolve } from 'path';
import { getDb } from '../db/connection.js';
import { scrubFreeText } from '../lib/memory.js';

export const TELOS_TYPES = ['identity', 'problem', 'mission', 'goal', 'challenge', 'strategy', 'project', 'skill', 'aspiration', 'metric', 'other'] as const;
export type TelosType = typeof TELOS_TYPES[number];

const CODE_PREFIX: Record<TelosType, string> = {
  identity: 'I',
  problem: 'P',
  mission: 'M',
  goal: 'G',
  challenge: 'C',
  strategy: 'S',
  project: 'PR',
  skill: 'SK',
  aspiration: 'A',
  metric: 'K',
  other: 'O',
};

const TYPE_MAP: Record<string, TelosType> = {
  GOALS: 'goal',
  PROBLEMS: 'problem',
  MISSION: 'mission',
  CHALLENGES: 'challenge',
  STRATEGIES: 'strategy',
  PROJECTS: 'project',
  TELOS: 'identity',
};

interface TelosRow {
  id: number;
  code: string;
  type: TelosType;
  category: string | null;
  title: string;
  content: string;
  parent_code: string | null;
  created_at: string;
  updated_at: string;
}

interface TelosEntry {
  code: string;
  type: TelosType;
  category: string | null;
  title: string;
  content: string;
  sourceFile: string | null;
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

function warnRedactions(kinds: string[]): void {
  if (kinds.length > 0) console.error(`Redacted secret-like text before saving: ${kinds.join(', ')}`);
}

export function isTelosType(value: string): value is TelosType {
  return (TELOS_TYPES as readonly string[]).includes(value);
}

function getTelos(code: string): TelosRow | undefined {
  return getDb().prepare('SELECT * FROM telos WHERE code = ? COLLATE NOCASE').get(code) as TelosRow | undefined;
}

export function nextTelosCode(type: TelosType): string {
  const prefix = CODE_PREFIX[type];
  const rows = getDb().prepare('SELECT code FROM telos WHERE code LIKE ?').all(`${prefix}%`) as { code: string }[];
  const pattern = new RegExp(`^${prefix}(\\d+)$`);
  let top = -1;
  for (const { code } of rows) {
    const m = code.match(pattern);
    if (m) top = Math.max(top, parseInt(m[1], 10));
  }
  return `${prefix}${top + 1}`;
}

function insertTelos(raw: TelosEntry): string[] {
  const { record: entry, redactions } = scrubFreeText(raw, ['title', 'content', 'category']);
  getDb().prepare(`
    INSERT INTO telos (code, type, category, title, content, parent_code, source_file)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(entry.code, entry.type, entry.category, entry.title, entry.content, null, entry.sourceFile);
  return redactions;
}

function telosRecord(row: TelosRow) {
  return {
    code: row.code,
    type: row.type,
    category: row.category,
    title: row.title,
    content: row.content,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface TelosAddOptions {
  content?: string;
  code?: string;
  category?: string;
  json?: boolean;
}

export function runTelosAdd(type: string, title: string, options: TelosAddOptions = {}): void {
  if (!isTelosType(type)) {
    fail(`Unknown TELOS type '${type}'. Use one of: ${TELOS_TYPES.join(', ')}`);
    return;
  }
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    fail('A TELOS entry needs a title.');
    return;
  }
  const code = (options.code?.trim() || nextTelosCode(type)).toUpperCase();
  const existing = getTelos(code);
  if (existing) {
    fail(`TELOS ${existing.code} already exists ("${existing.title}"). Nothing changed. Use \`recall telos update ${existing.code}\` to change it.`);
    return;
  }
  const redactions = insertTelos({
    code,
    type,
    category: options.category?.trim() || null,
    title: cleanTitle,
    content: options.content?.trim() || cleanTitle,
    sourceFile: null,
  });
  const row = getTelos(code)!;
  warnRedactions(redactions);
  if (options.json) {
    console.log(JSON.stringify(telosRecord(row)));
    return;
  }
  console.log(`Added TELOS ${row.code} (${row.type}): ${row.title}`);
}

export interface TelosUpdateOptions {
  title?: string;
  content?: string;
  type?: string;
  category?: string;
  json?: boolean;
}

export function runTelosUpdate(code: string, options: TelosUpdateOptions): void {
  const row = getTelos(code);
  if (!row) {
    fail(`TELOS ${code} not found. Use \`recall telos add\` to create it.`);
    return;
  }
  if (options.type !== undefined && !isTelosType(options.type)) {
    fail(`Unknown TELOS type '${options.type}'. Use one of: ${TELOS_TYPES.join(', ')}`);
    return;
  }
  const { record: clean, redactions } = scrubFreeText({
    title: options.title?.trim() ?? '',
    content: options.content?.trim() ?? '',
    category: options.category?.trim() ?? '',
  }, ['title', 'content', 'category']);
  const changes: [string, string | null][] = [];
  if (clean.title) changes.push(['title', clean.title]);
  if (clean.content) changes.push(['content', clean.content]);
  if (options.type !== undefined) changes.push(['type', options.type]);
  if (options.category !== undefined) changes.push(['category', clean.category || null]);
  if (changes.length === 0) {
    fail('Nothing to update. Pass --title, --content, --type or --category.');
    return;
  }
  getDb().prepare(`UPDATE telos SET ${changes.map(([k]) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(...changes.map(([, v]) => v), row.id);
  const updated = getTelos(row.code)!;
  warnRedactions(redactions);
  if (options.json) {
    console.log(JSON.stringify(telosRecord(updated)));
    return;
  }
  console.log(`Updated TELOS ${updated.code}: ${changes.map(([k]) => k).join(', ')}`);
}

function parseTelosDirectory(dirPath: string): TelosEntry[] {
  return readdirSync(dirPath)
    .filter(f => f.endsWith('.md'))
    .flatMap(file => {
      const filePath = join(dirPath, file);
      const code = basename(file, '.md').toUpperCase();
      const content = readFileSync(filePath, 'utf-8').trim();
      if (!content) return [];
      const titleMatch = content.match(/^#\s+(.+)$/m);
      return [{
        code,
        type: TYPE_MAP[code] || 'other',
        category: null,
        title: titleMatch ? titleMatch[1].trim() : code,
        content,
        sourceFile: filePath,
      }];
    });
}

export interface ImportTelosOptions {
  dir?: string;
  dryRun?: boolean;
  verbose?: boolean;
  yes?: boolean;
}

export function runImportTelos(options: ImportTelosOptions): void {
  if (!options.dir) {
    fail('recall telos import needs --dir <path> to a folder of leftover TELOS markdown. To fill TELOS, run the do-recall-telos interview or `recall telos add`.');
    return;
  }
  const dir = resolve(options.dir);
  if (!existsSync(dir)) {
    fail(`Directory not found: ${dir}`);
    return;
  }

  const entries = parseTelosDirectory(dir);
  const seen = new Map<string, string>();
  for (const e of entries) {
    const prior = seen.get(e.code);
    if (prior) {
      fail(`Two files map to TELOS code ${e.code}: ${basename(prior)} and ${basename(e.sourceFile!)}. Rename one and run again. Nothing imported.`);
      return;
    }
    seen.set(e.code, e.sourceFile!);
  }
  const fresh = entries.filter(e => !getTelos(e.code));
  const kept = entries.length - fresh.length;
  console.log(`Source: ${dir}`);
  console.log(`Found ${entries.length} files: ${fresh.length} new, ${kept} already in TELOS (kept as is)`);
  if (options.verbose) {
    for (const e of entries) console.log(`  [${fresh.includes(e) ? 'NEW' : 'KEEP'}] ${e.code}: ${e.title.slice(0, 50)}`);
  }

  if (fresh.length === 0) {
    console.log('Nothing to import.');
    return;
  }
  if (options.dryRun) {
    console.log('[DRY RUN] Nothing written.');
    return;
  }
  if (!options.yes) {
    console.log('Run again with --yes to import, or --dry-run to preview.');
    return;
  }

  const redactions: string[] = [];
  getDb().transaction(() => {
    for (const e of fresh) redactions.push(...insertTelos(e));
  })();
  warnRedactions([...new Set(redactions)]);
  console.log(`Imported ${fresh.length}. Existing entries were not changed; use \`recall telos update <code>\` for those.`);
}

// List TELOS entries
export function runTelosList(options: { type?: string; limit?: number; json?: boolean }): void {
  const params: (string | number)[] = [];
  let sql = 'SELECT * FROM telos';
  if (options.type) {
    sql += ' WHERE type = ?';
    params.push(options.type);
  }
  sql += ' ORDER BY type, code';
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    fail('--limit must be a positive whole number.');
    return;
  }
  const limit = options.limit ?? (options.json ? undefined : 50);
  if (limit !== undefined) {
    sql += ' LIMIT ?';
    params.push(limit);
  }
  const rows = getDb().prepare(sql).all(...params) as TelosRow[];

  if (options.json) {
    console.log(JSON.stringify(rows.map(telosRecord)));
    return;
  }
  if (rows.length === 0) {
    console.log('No TELOS entries yet. Run the do-recall-telos interview, or `recall telos add <type> "<title>"`.');
    return;
  }

  console.log(`TELOS Entries (${rows.length}):\n`);
  const grouped: Record<string, TelosRow[]> = {};
  for (const row of rows) (grouped[row.type] ??= []).push(row);
  for (const [type, entries] of Object.entries(grouped)) {
    console.log(`## ${type.toUpperCase()} (${entries.length})`);
    for (const entry of entries) {
      const cat = entry.category ? ` [${entry.category}]` : '';
      console.log(`  ${entry.code}: ${entry.title}${cat}`);
    }
    console.log('');
  }
}

// Show a specific TELOS entry
export function runTelosShow(code: string): void {
  const row = getTelos(code);
  if (!row) {
    fail(`TELOS entry '${code}' not found.`);
    return;
  }

  console.log(`# ${row.code}: ${row.title}\n`);
  console.log(`**Type:** ${row.type}`);
  if (row.category) console.log(`**Category:** ${row.category}`);
  console.log(`**Updated:** ${row.updated_at}\n`);
  console.log('---\n');
  console.log(row.content);
}

// Search TELOS
export function runTelosSearch(query: string, options: { type?: string; limit?: number }): void {
  const db = getDb();
  const limit = options.limit || 10;

  let sql = `
    SELECT t.code, t.type, t.category, t.title, SUBSTR(t.content, 1, 200) as preview, f.rank
    FROM telos_fts f
    JOIN telos t ON t.id = f.rowid
    WHERE telos_fts MATCH ?
  `;
  const params: (string | number)[] = [query];

  if (options.type) {
    sql += ' AND t.type = ?';
    params.push(options.type);
  }

  sql += ' ORDER BY f.rank LIMIT ?';
  params.push(limit);

  try {
    const rows = db.prepare(sql).all(...params) as Array<{
      code: string;
      type: string;
      category: string | null;
      title: string;
      preview: string;
      rank: number;
    }>;

    if (rows.length === 0) {
      console.log(`No TELOS entries found for: "${query}"`);
      return;
    }

    console.log(`Found ${rows.length} TELOS entries for "${query}":\n`);

    for (const row of rows) {
      const cat = row.category ? ` [${row.category}]` : '';
      console.log(`**${row.code}** (${row.type}${cat}): ${row.title}`);
      console.log(`  ${row.preview.replace(/\n/g, ' ').slice(0, 150)}...`);
      console.log('');
    }
  } catch {
    console.log(`Search error. Try a simpler query.`);
  }
}
