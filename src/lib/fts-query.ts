// Turn what a person or agent typed into an FTS5 MATCH expression.
//
// FTS5 has its own syntax, so an ordinary '?', apostrophe, file path or
// hyphen is an error, and plain words must ALL appear in one record. Queries
// that are valid FTS5 stay exactly as typed; these builders cover the rest.

import { STOP_WORDS } from './stop-words.js';

/** A long task description would otherwise scan the index once per word. */
const MAX_ANY_WORDS = 24;

const quoted = (word: string) => `"${word.replaceAll('"', '""')}"`;

/** Every word, none of it read as syntax. 'src/db/vec.ts' becomes a phrase. */
export function literalQuery(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).map(quoted).join(' ');
}

/**
 * Names whose meaning is in a symbol the index throws away: it stores 'C++'
 * and 'C#' as the letter 'c'. Callers must check these against the record text.
 */
export function symbolNames(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+[+#]+/gu))];
}

/** Any of the meaningful words, or '' when there are none. */
export function anyWordQuery(text: string): string {
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/['’]s$/, ''))
    // A single letter, including what is left of 'C#', matches almost anything.
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  return [...new Set(words)].slice(0, MAX_ANY_WORDS).map(quoted).join(' OR ');
}

/** Whether the writer used FTS5 operators, and so means exactly what they typed. */
export function hasOperators(text: string): boolean {
  return /["*^]|\b(AND|OR|NOT|NEAR)\b/.test(text);
}

/** Whether FTS5 refused the query text itself, as opposed to the database failing. */
export function isQueryTextError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /^fts5:|no such column|unterminated string|unknown special query/.test(message);
}
