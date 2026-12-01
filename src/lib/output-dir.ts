import { resolve } from 'path';
import { getDb } from '../db/connection.js';

export function getLearningsOutputDir(): string | undefined {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = 'learnings_output_dir'").get() as { value: string } | null;
  return row?.value;
}

export function setLearningsOutputDir(directory: string): string {
  if (!directory.trim() || directory.includes('\0')) throw new Error('--dir must be a non-empty folder path');
  const absolute = resolve(directory);
  getDb().prepare(`INSERT INTO settings (key, value) VALUES ('learnings_output_dir', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(absolute);
  return absolute;
}
