// Suite A — Cross-session recall.
//
// Plays a synthetic project history through the production capture path, then
// asks what was decided. Every question is asked two ways: as keywords and as
// an ordinary sentence. Answer accuracy is NOT measured: no model runs here,
// so these numbers say whether the right memory was retrieved, nothing more.

import { getDb } from '../../../src/db/connection.js';
import { getLastSearchErrors, search, type SearchResult } from '../../../src/lib/memory.js';
import { estimateTokens, type MetricSample, type SuiteResult } from '../types.js';
import {
  buildScenario,
  playSession,
  SCENARIO_PROJECT,
  SCENARIO_SEED,
  TOPICS,
  UNANSWERABLE,
  withTempMemory,
  type TopicRecord,
} from './cross-session-scenario.js';
import { K, mean, percentile } from './suite-c-internals.js';

export interface SuiteAOptions {
  /** History lengths to run. Default 60 and 600 sessions. */
  sessions?: number[];
  /** Measured repeats per query, after one warmup. Default 5. */
  repeats?: number;
}

const FORMS = ['keywords', 'question'] as const;

const ratio = (flags: boolean[]): number =>
  Math.round(mean(flags.map(Number)) * 10_000) / 10_000;
const ms = (value: number): number => Math.round(value * 1000) / 1000;

/** The session a search result came from, whichever table holds it. */
export function sessionOf(result: Pick<SearchResult, 'table' | 'id'>): string | undefined {
  const table = result.table === 'loa' ? 'loa_entries'
    : result.table === 'messages' ? 'published_messages'
    : result.table;
  const row = getDb().prepare(`SELECT session_id FROM ${table} WHERE id = ?`).get(result.id) as
    { session_id: string | null } | null;
  return row?.session_id ?? undefined;
}

/** Where the current answer and the replaced one rank. -1 means absent. */
export function rankAnswers(results: SearchResult[], topic: TopicRecord): { current: number; stale: number } {
  const sessions = results.map(sessionOf);
  return {
    current: sessions.findIndex((id) => id !== undefined && id === topic.currentSession),
    stale: sessions.findIndex((id) => id !== undefined && id === topic.previousSession),
  };
}

function measure(sessionCount: number, repeats: number): MetricSample[] {
  return withTempMemory(() => {
    const samples: MetricSample[] = [];
    const topics = new Map<string, TopicRecord>();
    const captureMs = buildScenario(sessionCount).map((session, index) => playSession(session, index, topics));

    const history = `sessions=${sessionCount}`;
    samples.push(
      { name: 'capture_p50_ms', value: ms(percentile(captureMs, 50)), unit: 'ms', scope: history },
      { name: 'capture_p95_ms', value: ms(percentile(captureMs, 95)), unit: 'ms', scope: history },
    );

    for (const form of FORMS) {
      const scope = `${history} ask=${form}`;
      const latencies: number[] = [];
      const ask = (query: string, table?: string) => {
        const options = { project: SCENARIO_PROJECT, limit: K, table };
        const results = search(query, options);
        const failed = getLastSearchErrors().length > 0;
        // Time the unfiltered search only, so the metric describes one kind of query.
        for (let i = 0; i < (table ? 0 : repeats); i++) {
          const started = performance.now();
          search(query, options);
          latencies.push(performance.now() - started);
        }
        return { results, failed };
      };

      const asked = TOPICS.map((topic) => {
        const record = topics.get(topic.key)!;
        const { results, failed } = ask(topic[form]);
        return {
          record,
          failed,
          results,
          revised: topic.previous !== undefined,
          decision: results.findIndex((r) => r.table === 'decisions' && r.id === record.currentId),
          ...rankAnswers(results, record),
          evidence: rankAnswers(ask(topic[form], 'messages').results, record).current,
        };
      });
      const revised = asked.filter((a) => a.revised);
      const middle = percentile(asked.map((a) => a.record.currentIndex!), 50);
      const unanswerable = UNANSWERABLE.map((query) => ask(query[form]).results.length > 0);

      const rate = (name: string, flags: boolean[]) =>
        samples.push({ name, value: ratio(flags), unit: `ratio (n=${flags.length})`, scope });
      rate('decision_hit_at_1', asked.map((a) => a.decision === 0));
      rate('decision_hit_at_5', asked.map((a) => a.decision >= 0));
      rate('session_hit_at_5', asked.map((a) => a.current >= 0));
      rate('session_hit_at_5_older_half', asked.filter((a) => a.record.currentIndex! <= middle).map((a) => a.current >= 0));
      rate('session_hit_at_5_newer_half', asked.filter((a) => a.record.currentIndex! > middle).map((a) => a.current >= 0));
      rate('evidence_hit_at_5', asked.map((a) => a.evidence >= 0));
      rate('stale_ranked_first', revised.map((a) => a.stale >= 0 && (a.current < 0 || a.stale < a.current)));
      rate('empty', asked.map((a) => a.results.length === 0));
      rate('query_error', asked.map((a) => a.failed));
      rate('false_hit', unanswerable);
      samples.push(
        {
          name: 'result_tokens_mean',
          value: Math.round(mean(asked.map((a) => estimateTokens(a.results.reduce((sum, r) => sum + r.content.length, 0))))),
          unit: 'tokens (est)',
          scope,
        },
        { name: 'search_p50_ms', value: ms(percentile(latencies, 50)), unit: 'ms', scope },
        { name: 'search_p95_ms', value: ms(percentile(latencies, 95)), unit: 'ms', scope },
      );
    }
    return samples;
  });
}

export async function runSuiteA(options: SuiteAOptions = {}): Promise<SuiteResult> {
  const started = performance.now();
  const sessions = options.sessions ?? [60, 600];
  const repeats = options.repeats ?? 5;
  const samples = sessions.flatMap((count) => measure(count, repeats));

  // A history nobody can search at all means the harness broke, not the search.
  if (!samples.some((s) => s.name === 'session_hit_at_5' && s.value > 0)) {
    throw new Error('Suite A canary failed: no question of either form found its session.');
  }

  return {
    suite: 'A',
    name: 'Cross-session recall',
    description:
      `Asks ${TOPICS.length} questions about decisions made earlier in a synthetic project history (${sessions.join(' and ')} sessions), ` +
      'once as keywords and once as a sentence, through the keyword search path.',
    ranAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    samples,
    caveats: [
      `Synthetic history (seed ${SCENARIO_SEED}), ${TOPICS.length} topics. One topic moves a ratio by ${(100 / TOPICS.length).toFixed(1)} points, so small differences mean little. Compare runs of this suite only with each other.`,
      'Retrieval only. No model answers the questions, so answer accuracy is not measured.',
      'Keyword path only: search() is what memory_search runs first. With an embedding service, memory_search retries a zero-hit global query semantically, and that retry is not measured here.',
      'decision_hit counts the decision record. session_hit counts any record from the session that made the decision, including its messages and captured transcript. evidence_hit restricts the search to messages.',
      'stale_ranked_first counts revised topics only: the replaced answer came back without the current one, or above it. Superseded decision records are filtered by search(), so a stale hit comes from an old conversation.',
      'false_hit is the share of questions about things never decided that still returned something.',
      'Decisions are written directly, as a perfect extractor would. Extraction quality is not measured.',
    ],
  };
}
