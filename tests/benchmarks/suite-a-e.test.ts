// Suites A and E — shape, determinism and isolation. Scores are measurements,
// so no test pins how well search ranks.

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildScenario,
  playSession,
  TOPICS,
  withTempMemory,
  type TopicRecord,
} from '../../docs/benchmarks/suites/cross-session-scenario';
import { rankAnswers, runSuiteA } from '../../docs/benchmarks/suites/suite-a-cross-session';
import { runSuiteE } from '../../docs/benchmarks/suites/suite-e-replay';
import { getDb } from '../../src/db/connection';
import { search } from '../../src/lib/memory';

describe('cross-session scenario', () => {
  test('is deterministic, and every revised topic has its old choice first', () => {
    const scenario = buildScenario(40);
    expect(buildScenario(40)).toEqual(scenario);

    for (const topic of TOPICS) {
      const choices = scenario.filter((s) => s.topic?.key === topic.key).map((s) => s.topic!.choice);
      expect(choices).toEqual(topic.previous ? ['previous', 'current'] : ['current']);
    }
  });

  test('rejects a history too short to hold every topic', () => {
    expect(() => buildScenario(5)).toThrow('at least 16 sessions');
  });

  test('a stale conversation is told apart from the current one, and small talk counts as neither', () => {
    withTempMemory(() => {
      const topics = new Map<string, TopicRecord>();
      buildScenario(20).forEach((session, index) => playSession(session, index, topics));
      const topic = TOPICS.find((t) => t.key === 'background-jobs')!;
      const record = topics.get(topic.key)!;
      const rank = (results: ReturnType<typeof search>) => rankAnswers(results, topic, record);

      expect(rank(search('BullMQ', { table: 'messages' }))).toEqual({ current: -1, stale: 0 });
      expect(rank(search('"SKIP LOCKED"', { table: 'messages' }))).toEqual({ current: 0, stale: -1 });

      const smallTalk = (getDb().prepare(
        'SELECT id, content, timestamp AS created_at FROM published_messages WHERE session_id = ?'
      ).all(record.currentSession!) as Array<{ id: number; content: string; created_at: string }>)
        .filter((m) => m.content !== topic.current.exchange[1])
        .map((m) => ({ ...m, table: 'messages' }));
      expect(smallTalk.length).toBeGreaterThan(0);
      expect(rank(smallTalk)).toEqual({ current: -1, stale: -1 });
    });
  });

  test('restores the environment and removes the temp database, even on failure', () => {
    const before = { ...process.env };
    let path = '';
    expect(() => withTempMemory(() => {
      path = process.env.RECALL_DB_PATH!;
      expect(existsSync(path)).toBe(true);
      throw new Error('boom');
    })).toThrow('boom');
    expect({ ...process.env }).toEqual(before);
    expect(existsSync(path)).toBe(false);
  });

  test('a new benchmark database never imports real session summaries', () => {
    const home = mkdtempSync(join(tmpdir(), 'recall-bench-home-'));
    const savedHome = process.env.HOME;
    try {
      mkdirSync(join(home, '.claude', 'MEMORY'), { recursive: true });
      writeFileSync(join(home, '.claude', 'MEMORY', 'SESSION_INDEX.json'), JSON.stringify([
        { sessionId: 'real', project: 'real', timestamp: '2026-01-01', summary: 'private summary' },
      ]));
      process.env.HOME = home;
      withTempMemory(() => {
        expect(getDb().prepare('SELECT COUNT(*) AS c FROM extraction_sessions').get()).toEqual({ c: 0 });
      });
    } finally {
      process.env.HOME = savedHome;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test('Suite A reports both question forms with ratios in range', async () => {
  const result = await runSuiteA({ sessions: [20], repeats: 1 });
  const forms = new Set(result.samples.filter((s) => s.name === 'session_hit_at_5').map((s) => s.scope));
  expect(forms).toEqual(new Set(['sessions=20 ask=keywords', 'sessions=20 ask=question']));
  for (const sample of result.samples.filter((s) => s.unit.startsWith('ratio'))) {
    expect(sample.value).toBeGreaterThanOrEqual(0);
    expect(sample.value).toBeLessThanOrEqual(1);
  }
  // Sentences carry punctuation search() cannot parse, and the report must say so.
  const errors = (name: string, form: string) =>
    result.samples.find((s) => s.name === name && s.scope.endsWith(`ask=${form}`))!.value;
  for (const name of ['query_error', 'false_hit_query_error']) {
    expect(errors(name, 'keywords')).toBe(0);
    expect(errors(name, 'question')).toBe(1);
  }
});

test('Suite E asks from the session right after each decision', async () => {
  const result = await runSuiteE({ sessions: 20 });
  const startHelp = result.samples.find((s) => s.name === 'start_help' && s.scope === 'sessions_since_decision=1');
  // The newest decision of default importance always fits in session start.
  expect(startHelp?.value).toBe(1);
  expect(startHelp?.unit).toBe(`ratio (n=${TOPICS.length})`);
  expect(result.samples.find((s) => s.name === 'search_query_error')?.value).toBe(1);
});
