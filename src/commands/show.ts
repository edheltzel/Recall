// recall show command

import { getDb } from '../db/connection.js';
import { getLoaEntry, SEARCH_TABLES } from '../lib/memory.js';
import { showRecord } from '../lib/record-source.js';
import type { Session, Message, Decision, Learning, Breadcrumb } from '../types/index.js';
import { blank, bold, dim, heading, kv, print } from '../lib/display.js';

const na = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? dim('—') : String(value);

export function runShow(table: string, id: number, withSource = false): void {
  const db = getDb();
  const searchable = SEARCH_TABLES.find((name) =>
    name === table || name === `${table}s` || (name === 'loa' && table === 'loa_entries'));
  if (withSource && !searchable) {
    console.error(`--source does not apply to ${table}. Use one of: ${SEARCH_TABLES.join(', ')}`);
    process.exit(1);
  }

  switch (table) {
    case 'session':
    case 'sessions': {
      const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Session | undefined;
      if (!row) return missing('Session', id);
      print(heading(`session  #${row.id}`));
      blank();
      print(kv('session', row.session_id));
      print(kv('project', na(row.project)));
      print(kv('started', row.started_at));
      print(kv('ended', na(row.ended_at)));
      print(kv('cwd', na(row.cwd)));
      print(kv('branch', na(row.git_branch)));
      if (row.summary) { blank(); print(dim('summary')); print(row.summary); }
      break;
    }

    case 'message':
    case 'messages': {
      const row = db.prepare('SELECT * FROM published_messages WHERE id = ?').get(id) as Message | undefined;
      if (!row) return missing('Message', id);
      print(heading(`message  #${row.id}`));
      blank();
      print(kv('session', row.session_id));
      print(kv('role', bold(row.role)));
      print(kv('when', row.timestamp));
      print(kv('project', na(row.project)));
      blank();
      print(row.content);
      break;
    }

    case 'decision':
    case 'decisions': {
      const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(id) as Decision | undefined;
      if (!row) return missing('Decision', id);
      print(heading(`decision  #${row.id}`));
      blank();
      print(kv('created', na(row.created_at)));
      print(kv('project', na(row.project)));
      print(kv('category', na(row.category)));
      print(kv('status', bold(row.status)));
      blank();
      print(dim('decision'));
      print(row.decision);
      if (row.reasoning) { blank(); print(dim('why')); print(row.reasoning); }
      if (row.alternatives) { blank(); print(dim('alternatives')); print(row.alternatives); }
      break;
    }

    case 'learning':
    case 'learnings': {
      const row = db.prepare('SELECT * FROM learnings WHERE id = ?').get(id) as Learning | undefined;
      if (!row) return missing('Learning', id);
      print(heading(`learning  #${row.id}`));
      blank();
      print(kv('created', na(row.created_at)));
      print(kv('project', na(row.project)));
      print(kv('category', na(row.category)));
      print(kv('tags', na(row.tags)));
      blank();
      print(dim('problem'));
      print(row.problem);
      if (row.solution) { blank(); print(dim('solution')); print(row.solution); }
      if (row.prevention) { blank(); print(dim('prevention')); print(row.prevention); }
      break;
    }

    case 'breadcrumb':
    case 'breadcrumbs': {
      const row = db.prepare('SELECT * FROM breadcrumbs WHERE id = ?').get(id) as Breadcrumb | undefined;
      if (!row) return missing('Breadcrumb', id);
      print(heading(`breadcrumb  #${row.id}`));
      blank();
      print(kv('created', na(row.created_at)));
      print(kv('project', na(row.project)));
      print(kv('category', na(row.category)));
      print(kv('importance', String(row.importance)));
      print(kv('expires', na(row.expires_at) === dim('—') ? dim('never') : na(row.expires_at)));
      blank();
      print(row.content);
      break;
    }

    case 'loa':
    case 'loa_entries': {
      const row = getLoaEntry(id);
      if (!row) return missing('LoA', id);
      print(heading(`loa  #${row.id}`));
      blank();
      print(kv('title', bold(row.title)));
      print(kv('created', na(row.created_at)));
      print(kv('project', na(row.project)));
      print(kv('messages', `${row.message_count || 0}   ${dim(`${row.message_range_start}–${row.message_range_end}`)}`));
      if (row.parent_loa_id) print(kv('continues', `loa #${row.parent_loa_id}`));
      if (row.tags) print(kv('tags', row.tags));
      blank();
      print(dim('extract'));
      blank();
      print(row.fabric_extract);
      break;
    }

    default:
      console.error(`Unknown table: ${table}`);
      console.error('Valid tables: sessions, messages, decisions, learnings, breadcrumbs, loa');
      process.exit(1);
  }

  if (withSource && searchable) {
    blank();
    print(dim('source'));
    print(showRecord(searchable, id)!.sourceText);
  }
}

function missing(label: string, id: number): void {
  console.error(`${label} #${id} not found`);
  process.exit(1);
}
