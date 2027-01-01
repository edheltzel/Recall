// Suite E — Replay.
//
// Replays the synthetic project history in order. When a later session needs an
// earlier decision, it asks: did memory help, or point the wrong way? It checks
// the two things an agent sees: the context injected at session start, and the
// result of searching for its opening question. Each check runs against only
// the sessions that had happened by then.

import { gatherContext } from '../../../hooks/lib/session-start-context.js';
import { getLastSearchErrors, searchClosest } from '../../../src/lib/memory.js';
import { estimateTokens, type MetricSample, type SuiteResult } from '../types.js';
import {
  buildScenario,
  playSession,
  SCENARIO_PROJECT,
  SCENARIO_SEED,
  TOPICS,
  withTempMemory,
  type TopicRecord,
} from './cross-session-scenario.js';
import { rankAnswers } from './suite-a-cross-session.js';
import { K, mean } from './suite-c-internals.js';

export interface SuiteEOptions {
  /** History length. Default 300 sessions. */
  sessions?: number;
}

/** How many sessions after the decision the asking session is. 1 is the very next one. */
const GAPS = [1, 20, 100];

export async function runSuiteE(options: SuiteEOptions = {}): Promise<SuiteResult> {
  const started = performance.now();
  const sessionCount = options.sessions ?? 300;

  const samples = withTempMemory(() => {
    const topics = new Map<string, TopicRecord>();
    const outcomes: Array<{
      gap: number; start: boolean; asked: boolean; failed: boolean; wrong: boolean; startTokens: number;
    }> = [];

    buildScenario(sessionCount).forEach((session, index) => {
      playSession(session, index, topics);
      // Memory now holds exactly what session index + 1 would start with.
      for (const topic of TOPICS) {
        const record = topics.get(topic.key);
        if (record?.currentIndex === undefined) continue;
        const gap = index + 1 - record.currentIndex;
        if (!GAPS.includes(gap)) continue;
        const context = gatherContext();
        const { results } = searchClosest(topic.question, { project: SCENARIO_PROJECT, limit: K });
        const failed = getLastSearchErrors().length > 0;
        const { current, stale } = rankAnswers(results, topic, record);
        const start = context.includes(topic.current.decision);
        outcomes.push({
          gap,
          start,
          asked: current >= 0,
          failed,
          wrong: !start && stale >= 0 && (current < 0 || stale < current)
            || (topic.previous !== undefined && context.includes(topic.previous.decision)),
          startTokens: estimateTokens(context.length),
        });
      }
    });

    return GAPS.flatMap((gap): MetricSample[] => {
      const group = outcomes.filter((o) => o.gap === gap);
      if (group.length === 0) return [];
      const scope = `sessions_since_decision=${gap}`;
      const rate = (name: string, flags: boolean[]): MetricSample => ({
        name,
        value: Math.round(mean(flags.map(Number)) * 10_000) / 10_000,
        unit: `ratio (n=${flags.length})`,
        scope,
      });
      return [
        rate('start_help', group.map((o) => o.start)),
        rate('search_help', group.map((o) => o.asked)),
        rate('search_query_error', group.map((o) => o.failed)),
        rate('any_help', group.map((o) => o.start || o.asked)),
        rate('wrong_direction', group.map((o) => o.wrong)),
        { name: 'start_tokens_mean', value: Math.round(mean(group.map((o) => o.startTokens))), unit: 'tokens (est)', scope },
      ];
    });
  });

  return {
    suite: 'E',
    name: 'Replay',
    description:
      `Replays ${sessionCount} synthetic sessions in order and checks, ${GAPS.join(', ')} sessions after each decision, ` +
      'whether session-start context or a search for the opening question surfaces it.',
    ranAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    samples,
    caveats: [
      `Synthetic history (seed ${SCENARIO_SEED}), at most ${TOPICS.length} decisions per gap. Later gaps have fewer, because a decision near the end has no later session. Real session history is never read.`,
      'The opening question is a full sentence searched as typed. An agent may choose better keywords; Suite A measures both forms.',
      'start_help and search_help are measured separately. any_help is their union, not an average.',
      'search_query_error is the share of questions search could not run. They count as no help, and say nothing about ranking.',
      'wrong_direction means the replaced answer was injected at session start, or search ranked it above the current one and session start did not correct it.',
      'Retrieval only: whether an agent would act on the memory is not measured.',
      'All decisions have default importance, so session start orders them by date.',
    ],
  };
}
