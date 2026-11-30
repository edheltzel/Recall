import { createHash } from 'crypto';
import { getDb } from '../db/connection.js';
import { ownerLine, recordLine, resolveExportFolder, writeNotes } from './learnings-export.js';

type TelosExportOptions = {
  dir?: string;
  dryRun?: boolean;
  json?: boolean;
};

type TelosNote = {
  created_at: string;
  code: string;
  type: string;
  category: string | null;
  title: string;
  content: string;
  updated_at: string;
};

function safeCode(code: string): string {
  const encoded = code.replace(/[^A-Za-z0-9-]/g, c => '_' + c.codePointAt(0)!.toString(16).padStart(6, '0'));
  if (encoded.length <= 80) return encoded;
  return encoded.slice(0, 60) + '_h' + createHash('sha256').update(code).digest('hex').slice(0, 16);
}

function identityOf(row: TelosNote): string {
  return recordLine(row.code, row.created_at);
}

function renderTelos(row: TelosNote, owner: string): string {
  const lines = [
    '---',
    'tags: [recall, telos]',
    owner,
    `code: ${JSON.stringify(row.code)}`,
    `type: ${JSON.stringify(row.type)}`,
    identityOf(row),
  ];
  if (row.category) lines.push(`category: ${JSON.stringify(row.category)}`);
  lines.push(`updated_at: ${JSON.stringify(row.updated_at)}`, '---', '', `# ${row.code}: ${row.title}`, '', row.content);
  return lines.join('\n') + '\n';
}

export function runTelosExport(options: TelosExportOptions): void {
  const directory = resolveExportFolder(options.dir);
  const rows = getDb().prepare('SELECT code, type, category, title, content, created_at, updated_at FROM telos ORDER BY type, code').all() as TelosNote[];
  const owner = ownerLine(!options.dryRun);
  const files = writeNotes(directory, rows.map(row => ({ filename: `recall-telos-${safeCode(row.code)}.md`, content: renderTelos(row, owner), identity: identityOf(row) })), owner, options);
  const result = { directory, dry_run: !!options.dryRun, count: rows.length, files };
  if (options.json) console.log(JSON.stringify(result));
  else console.log(`${options.dryRun ? 'Would write' : 'Wrote'} ${rows.length} TELOS note(s) to ${directory}${files.length ? '\n' + files.join('\n') : ''}`);
}
