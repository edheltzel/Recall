// Open a search result: the whole record, and the conversation it came from.
//
// Extracted records carry a session id but not the message that prompted them.
// The closest passage is found by shared words, weighted towards words that are
// rare in that session. It is labelled as a match, never as a recorded link.

import { existsSync } from 'fs';
import { getDb } from '../db/connection.js';
import type { LoaEntry, Message } from '../types/index.js';
import {
  getBreadcrumb,
  getDecision,
  getLearning,
  getLoaEntry,
  getLoaMessages,
  type SearchTable,
} from './memory.js';
import { provenanceLabel } from './provenance.js';
import { STOP_WORDS } from './stop-words.js';

const NEIGHBOURS = 2;
const PASSAGE_CHARS = 1200;
const NEIGHBOUR_CHARS = 400;
const LOA_EXTRACT_CHARS = 4000;

export interface RecordSource {
  sessionId: string | null;
  /** Stored messages in the session. Zero when none were kept. */
  stored: number;
  /** The closest passage and its neighbours, in conversation order. */
  messages: Message[];
  /** The message in `messages` that matched, or null when nothing came close. */
  matchId: number | null;
  /** The host's own transcript, when its messages are not stored but the file still exists. */
  transcriptPath: string | null;
}

interface OpenedRecord {
  fields: Array<[label: string, value: string | number | null | undefined]>;
  body: Array<[heading: string, text: string | null | undefined]>;
  sessionId: string | null;
  /** Words to look for in the conversation. */
  matchText: string;
  /** Set when the record is itself a message. */
  message?: Message;
  /** Set for LoA entries, which record exactly which messages they came from. */
  loa?: LoaEntry;
}

function openRecord(table: SearchTable, id: number): OpenedRecord | undefined {
  switch (table) {
    case 'decisions': {
      const row = getDecision(id);
      return row && {
        fields: [['Status', row.status], ['Created', row.created_at], ['Project', row.project], ['Confidence', row.confidence], ['Record', provenanceLabel(row.provenance)]],
        body: [['Decision', row.decision], ['Why', row.reasoning], ['Alternatives', row.alternatives]],
        sessionId: row.session_id ?? null,
        matchText: `${row.decision} ${row.reasoning ?? ''}`,
      };
    }
    case 'learnings': {
      const row = getLearning(id);
      return row && {
        fields: [['Created', row.created_at], ['Project', row.project], ['Tags', row.tags], ['Confidence', row.confidence], ['Record', provenanceLabel(row.provenance)]],
        body: [['Problem', row.problem], ['Solution', row.solution], ['Prevention', row.prevention]],
        sessionId: row.session_id ?? null,
        matchText: `${row.problem} ${row.solution ?? ''}`,
      };
    }
    case 'breadcrumbs': {
      const row = getBreadcrumb(id);
      return row && {
        fields: [['Created', row.created_at], ['Project', row.project], ['Expires', row.expires_at], ['Record', provenanceLabel(row.provenance)]],
        body: [['Breadcrumb', row.content]],
        sessionId: row.session_id ?? null,
        matchText: row.content,
      };
    }
    case 'loa': {
      const loa = getLoaEntry(id);
      return loa && {
        fields: [['Title', loa.title], ['Created', loa.created_at], ['Project', loa.project], ['Tags', loa.tags], ['Record', provenanceLabel(loa.provenance)]],
        body: [['Extract', loa.fabric_extract.length > LOA_EXTRACT_CHARS
          ? `${loa.fabric_extract.slice(0, LOA_EXTRACT_CHARS)}\n\n[cut at ${LOA_EXTRACT_CHARS} characters: loa_show or 'recall loa show ${id}' has the rest]`
          : loa.fabric_extract]],
        sessionId: loa.session_id ?? null,
        matchText: `${loa.title} ${loa.fabric_extract}`,
        loa,
      };
    }
    case 'messages': {
      const message = getDb().prepare('SELECT * FROM published_messages WHERE id = ?').get(id) as Message | null;
      return message ? {
        fields: [['Role', message.role], ['When', message.timestamp], ['Project', message.project], ['Record', provenanceLabel(message.provenance)]],
        body: [['Message', message.content]],
        sessionId: message.session_id,
        matchText: '',
        message,
      } : undefined;
    }
  }
}

function wordsOf(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

/** The index of the message sharing the most telling words with `text`, or -1. */
export function closestMessage(messages: Message[], text: string): number {
  const wanted = wordsOf(text);
  const shared = messages.map((message) => {
    const words = wordsOf(message.content);
    return new Set([...wanted].filter((word) => words.has(word)));
  });
  const seenIn = new Map<string, number>();
  for (const words of shared) for (const word of words) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);

  let best = -1;
  let bestScore = 0;
  shared.forEach((words, index) => {
    // One shared word is a coincidence unless the record only has one.
    if (words.size < Math.min(2, wanted.size)) return;
    let score = 0;
    for (const word of words) score += Math.log(1 + messages.length / seenIn.get(word)!);
    if (score > bestScore) [best, bestScore] = [index, score];
  });
  return best;
}

function findSource(record: OpenedRecord): RecordSource {
  const db = getDb();
  const { sessionId } = record;
  const { loa } = record;
  // An old LoA entry with an id range but no session spans whatever was written
  // at the time, including other sessions, so its range proves nothing. Entries
  // from the Claude Stop hook record only their session.
  const exact = loa && (loa.source_ids || (sessionId !== null && loa.message_range_start));
  const messages = exact
    ? getLoaMessages(loa.id!)
    : sessionId === null
      ? []
      : db.prepare('SELECT * FROM published_messages WHERE session_id = ? ORDER BY timestamp, id').all(sessionId) as Message[];

  if (messages.length === 0) {
    const path = sessionId === null ? undefined : (db.prepare(
      'SELECT conversation_path AS path FROM extraction_sessions WHERE session_id = ?'
    ).get(sessionId) as { path: string | null } | null)?.path;
    return { sessionId, stored: 0, messages: [], matchId: null, transcriptPath: path && existsSync(path) ? path : null };
  }

  const at = record.message
    ? messages.findIndex((message) => message.id === record.message!.id)
    : closestMessage(messages, record.matchText);
  return {
    sessionId,
    stored: messages.length,
    messages: at < 0 ? [] : messages.slice(Math.max(0, at - NEIGHBOURS), at + NEIGHBOURS + 1),
    matchId: at < 0 ? null : messages[at].id!,
    transcriptPath: null,
  };
}

/** At most `limit` characters, starting just before the longest shared word. */
function excerpt(content: string, limit: number, matchText: string): string {
  if (content.length <= limit) return content;
  const inContent = wordsOf(content);
  const shared = [...wordsOf(matchText)].filter((word) => inContent.has(word));
  const longest = shared.reduce((a, b) => (b.length > a.length ? b : a), '');
  const first = content.toLowerCase().indexOf(longest);
  const start = Math.max(0, Math.min(first - 100, content.length - limit));
  const end = start + limit;
  return `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`;
}

function renderSource(table: SearchTable, source: RecordSource, matchText: string): string {
  if (source.stored === 0) {
    if (source.transcriptPath) return `The messages are not stored in Recall. The host's transcript is at ${source.transcriptPath}`;
    return source.sessionId === null
      ? 'None recorded. This record was not linked to a session when it was saved.'
      : `Session ${source.sessionId}, but none of its messages are stored.`;
  }
  const session = `Session ${source.sessionId ?? 'unknown'}, ${source.stored} stored message(s).`;
  if (source.matchId === null) return `${session} No message comes close to this record's wording.`;
  const note = table === 'messages' ? session : `${session} Closest passage by shared words (→), not a recorded link:`;
  const passages = source.messages.map((message) => {
    const match = message.id === source.matchId;
    // A message result already shows its full text above, so here it only needs placing.
    const limit = match && table !== 'messages' ? PASSAGE_CHARS : NEIGHBOUR_CHARS;
    const text = excerpt(message.content, limit, matchText);
    return `${match ? '→ ' : ''}[messages#${message.id}] ${message.role}, ${message.timestamp}\n${text}`;
  });
  return [note, ...passages].join('\n\n');
}

export interface ShownRecord {
  text: string;
  /** Just the source section, for callers that print the record themselves. */
  sourceText: string;
  source: RecordSource;
}

/** Everything a reader needs to check one search result, or undefined if it does not exist. */
export function showRecord(table: SearchTable, id: number): ShownRecord | undefined {
  const record = openRecord(table, id);
  if (!record) return undefined;
  const source = findSource(record);
  const sourceText = renderSource(table, source, record.matchText);
  const text = [
    `# ${table}#${id}`,
    record.fields.filter(([, value]) => value).map(([label, value]) => `**${label}:** ${value}`).join('\n'),
    ...record.body.filter(([, value]) => value).map(([heading, value]) => `## ${heading}\n\n${value}`),
    `## Source\n\n${sourceText}`,
  ].join('\n\n');
  return { text, sourceText, source };
}
