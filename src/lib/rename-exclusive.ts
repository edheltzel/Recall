import { linkSync, lstatSync, readlinkSync, symlinkSync, unlinkSync } from 'fs';

/**
 * Move a file without ever replacing `to`. rename(2) overwrites; link(2) and
 * symlink(2) fail with EEXIST. Needs hard links, so both paths must share a filesystem.
 */
export function renameExclusive(from: string, to: string): void {
  try {
    // macOS link(2) follows symlinks, which would leave the database with two names.
    if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else linkSync(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? String(error);
    throw new Error(`cannot move ${from} to ${to} without replacing files (${code})`);
  }
  try {
    unlinkSync(from);
  } catch (error) {
    unlinkSync(to);
    throw error;
  }
}
