// recall stats command

import { getStats } from '../lib/memory.js';
import { getDbPath } from '../db/connection.js';
import { DISPLAY_NAME } from '../version.js';
import { blank, bold, count, dim, heading, kv, print, warn } from '../lib/display.js';

export function runStats(json = false): void {
  const stats = getStats();
  const dbPath = getDbPath();

  if (json) {
    console.log(JSON.stringify({ database: dbPath, ...stats }));
    return;
  }

  const sizeMb = (stats.db_size_bytes / (1024 * 1024)).toFixed(2);

  print(heading(`${DISPLAY_NAME}  ·  memory`));
  blank();
  print(kv('database', dim(dbPath)));
  print(kv('size', `${sizeMb} MB`));
  blank();

  print(dim('records'));
  print(count('sessions', stats.sessions));
  print(count('messages', stats.messages, stats.messages > 10000 ? warn('consider recall prune') : ''));
  print(count('loa', stats.loa_entries));
  print(count('telos', stats.telos));
  print(count('documents', stats.documents));
  print(count(
    'decisions',
    stats.decisions,
    `${stats.decisions_active} active · ${stats.decisions_superseded} superseded · ${stats.decisions_reverted} reverted`,
  ));
  print(count('learnings', stats.learnings));
  print(count('breadcrumbs', stats.breadcrumbs, stats.breadcrumbs_expired > 0 ? `${stats.breadcrumbs_expired} expired` : ''));
  print(count('embeddings', stats.embeddings));
  blank();

  print(dim('extraction'));
  print(count('tracker', stats.extraction_tracker));
  print(count('sessions', stats.extraction_sessions, stats.extraction_sessions > 500 ? warn('consider recall prune') : ''));
  print(count('errors', stats.extraction_errors, stats.extraction_errors > 0 ? warn('see recall doctor') : ''));
  blank();

  const total = stats.sessions + stats.messages + stats.loa_entries + stats.telos + stats.documents
    + stats.decisions + stats.learnings + stats.breadcrumbs
    + stats.extraction_tracker + stats.extraction_sessions + stats.extraction_errors + stats.embeddings;
  print(kv('total', bold(total.toLocaleString())));
}
