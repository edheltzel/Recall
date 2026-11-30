import { constants, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, openSync, closeSync } from 'fs';
import { randomUUID } from 'crypto';
import { join, resolve } from 'path';
import { getDb } from '../db/connection.js';
import { getLearningsOutputDir, setLearningsOutputDir } from '../lib/output-dir.js';

type LearningsExportOptions = {
  since: string;
  dir?: string;
  dryRun?: boolean;
  json?: boolean;
};

type ExportLearning = {
  id: number;
  created_at: string;
  project: string | null;
  problem: string;
  solution: string | null;
  prevention: string | null;
  confidence: string | null;
  importance: number | null;
};

function windowStart(since: string, now: Date): Date {
  const match = /^(\d+)(h|d|w)$/.exec(since ?? '');
  const units: Record<string, number> = { h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const duration = match ? Number(match[1]) * units[match[2]] : NaN;
  const start = new Date(now.getTime() - duration);
  if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isFinite(start.getTime())) {
    throw new Error('--since requires a positive recent window: 24h, 48h, 72h, 1w, Nd, or Nh; full-history export is not supported');
  }
  return start;
}

function checkFolder(directory: string): void {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new Error(`Output folder must be a directory, not a symlink: ${directory}`);
  }
}

export function ownerLine(persist: boolean): string {
  const db = getDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'export_owner_id'").get() as { value: string } | null;
  let id = row?.value;
  if (!id) {
    id = randomUUID();
    if (persist) db.prepare("INSERT INTO settings (key, value) VALUES ('export_owner_id', ?)").run(id);
  }
  return `recall_db: ${id}`;
}

function checkNote(path: string, owner: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Refusing non-regular output note: ${path}`);
  }
  if (!readFileSync(path, 'utf8').split('\n').includes(owner)) {
    throw new Error(`Refusing to replace ${path}: it was not written by this Recall database. Move it or choose another --dir.`);
  }
}

function renderLearning(row: ExportLearning, owner: string): string {
  const metadata = [
    '---',
    'tags: [recall]',
    owner,
    `id: ${row.id}`,
    `created_at: ${JSON.stringify(row.created_at)}`,
    `project: ${JSON.stringify(row.project)}`,
  ];
  if (row.confidence != null) metadata.push(`confidence: ${JSON.stringify(row.confidence)}`);
  if (row.importance != null) metadata.push(`importance: ${row.importance}`);
  metadata.push('---', '', `# Learning ${row.id}`, '', '## Problem', '', row.problem);
  for (const [heading, body] of [['Solution', row.solution], ['Prevention', row.prevention]]) {
    if (body) metadata.push('', `## ${heading}`, '', body);
  }
  return metadata.join('\n') + '\n';
}

function writeNote(directory: string, canonical: string, filename: string, content: string, owner: string): void {
  checkFolder(directory);
  if (realpathSync(directory) !== canonical) throw new Error('Output folder changed during export');
  const target = join(canonical, filename);
  checkNote(target, owner);
  const temporary = join(canonical, `.recall-${randomUUID()}.tmp`);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    checkFolder(directory);
    if (realpathSync(directory) !== canonical) throw new Error('Output folder changed during export');
    checkNote(target, owner);
    renameSync(temporary, target);
  } finally {
    try { unlinkSync(temporary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export type NoteFile = { filename: string; content: string };

export function resolveExportFolder(dir: string | undefined): string {
  if (dir !== undefined && (!dir.trim() || dir.includes('\0'))) {
    throw new Error('--dir must be a non-empty folder path');
  }
  const chosen = dir ?? getLearningsOutputDir();
  if (!chosen) throw new Error('No Obsidian output folder is stored. Pass --dir <folder> on the first run.');
  const directory = resolve(chosen);
  checkFolder(directory);
  return directory;
}

export function writeNotes(directory: string, notes: NoteFile[], owner: string, options: { dir?: string; dryRun?: boolean }): string[] {
  const files = notes.map(note => join(directory, note.filename));
  for (const file of files) checkNote(file, owner);
  if (!options.dryRun) {
    mkdirSync(directory, { recursive: true });
    checkFolder(directory);
    const canonical = realpathSync(directory);
    for (const note of notes) writeNote(directory, canonical, note.filename, note.content, owner);
    if (options.dir !== undefined) setLearningsOutputDir(directory);
  }
  return files;
}

export function runLearningsExport(options: LearningsExportOptions): void {
  const now = new Date();
  const since = windowStart(options.since, now).toISOString();
  const directory = resolveExportFolder(options.dir);
  const rows = getDb().prepare(`
    SELECT id, created_at, project, problem, solution, prevention, confidence, importance
    FROM learnings
    WHERE julianday(created_at) >= julianday(?) AND julianday(created_at) <= julianday(?)
    ORDER BY julianday(created_at), id
  `).all(since, now.toISOString()) as ExportLearning[];
  const owner = ownerLine(!options.dryRun);
  const files = writeNotes(directory, rows.map(row => ({ filename: `recall-learning-${row.id}.md`, content: renderLearning(row, owner) })), owner, options);
  const result = { directory, since, until: now.toISOString(), dry_run: !!options.dryRun, count: rows.length, files };
  if (options.json) console.log(JSON.stringify(result));
  else console.log(`${options.dryRun ? 'Would write' : 'Wrote'} ${rows.length} learning note(s) to ${directory}${files.length ? '\n' + files.join('\n') : ''}`);
}
