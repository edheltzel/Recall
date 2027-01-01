// Searching with ordinary text: punctuation is not syntax, and a question that
// no record answers word for word still finds the closest ones, labelled.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { setupTestDb, teardownTestDb } from '../helpers/setup';
import { ingestCaptureText } from '../../src/commands/capture';
import { getDb } from '../../src/db/connection';
import { anyWordQuery } from '../../src/lib/fts-query';
import {
  addBreadcrumb,
  addDecision,
  createLoaEntry,
  getLastSearchErrors,
  getLastSearchReadiness,
  search,
  searchClosest,
} from '../../src/lib/memory';

const contents = (results: Array<{ content: string }>) => results.map((r) => r.content);

describe('plain-language search', () => {
  beforeAll(() => {
    setupTestDb();
    addDecision({ decision: 'Use bun as the package manager', status: 'active', confidence: 'medium' });
    addDecision({ decision: 'Keep the manager dashboard on one page', status: 'active', confidence: 'high' });
    addBreadcrumb({ content: "Don't edit src/db/vec.ts or bun.lock by hand", importance: 5 });
    addBreadcrumb({ content: 'The user-facing C++ module was removed', importance: 5 });
    addDecision({ decision: 'Drop the vitamin c banner', status: 'active' });
    addDecision({ decision: 'Port the importer', reasoning: 'The C# version leaks memory', status: 'active' });
    createLoaEntry({ title: 'Toolchain notes', description: 'Moving off C++', tags: 'C#', fabric_extract: 'Summary of the move.' });
    // A lifecycle capture activates the second message index, which has its own query path.
    ingestCaptureText({
      contract: 1, harness: 'bench', event: 'session_end', text: 'We renamed the coupon banner', sessionId: 's1', project: 'demo',
    });
  });
  afterAll(() => teardownTestDb());

  for (const query of ['bun.lock', 'src/db/vec.ts', "don't edit", 'user-facing', 'C++', '(removed', 'removed?', '"unbalanced removed', 'nothing:removed']) {
    test(`${query} is searched as text, and never reported as a broken index`, () => {
      search(query);
      expect(getLastSearchErrors()).toEqual([]);
      expect(getLastSearchReadiness().status).toBe('ready');
    });
  }

  test('a path matches as a phrase', () => {
    expect(contents(search('src/db/vec.ts'))).toEqual(["Don't edit src/db/vec.ts or bun.lock by hand"]);
    expect(search('src/vec/db.ts')).toEqual([]);
  });

  test('C++ and C# are not the letter c', () => {
    const inRecords = (query: string) => contents(search(query)).filter((content) => !content.startsWith('Toolchain'));
    expect(inRecords('C++')).toEqual(['The user-facing C++ module was removed']);
    // Found through the reasoning, which is indexed but not shown.
    expect(inRecords('c#?')).toEqual(['Port the importer']);
    expect(searchClosest('F#')).toEqual({ results: [], closest: false });
    expect(contents(searchClosest('which C# wombat importer?').results)).toContain('Port the importer');
  });

  test('a versioned name is not the letter c and a number', () => {
    const ids = [
      addBreadcrumb({ content: 'Upgrade to C++17', importance: 5 }),
      addBreadcrumb({ content: 'A vitamin C 17 mg supplement', importance: 5 }),
    ];
    for (const query of ['C++17', '"C++17"']) expect(contents(search(query))).toEqual(['Upgrade to C++17']);
    for (const id of ids) getDb().prepare('DELETE FROM breadcrumbs WHERE id = ?').run(id);
  });

  test('a question whose only telling word is C++ still finds it, and only it', () => {
    const { results, closest } = searchClosest('How did we use C++?');
    expect(closest).toBe(true);
    expect(contents(results)).toContain('The user-facing C++ module was removed');
    expect(contents(results)).not.toContain('Drop the vitamin c banner');
    expect(contents(results)).not.toContain('Port the importer');
  });

  test('symbols are checked in every indexed field', () => {
    for (const query of ['description:"C++"', 'tags:"C#"']) {
      expect(search(query).map((r) => r.table)).toEqual(['loa']);
    }
    expect(search('description:"F#"')).toEqual([]);
  });

  test('a database failure is reported, not mistaken for odd query text', () => {
    getDb().exec('ALTER TABLE breadcrumbs RENAME TO breadcrumbs_away');
    try {
      search('bun', { table: 'breadcrumbs' });
      expect(getLastSearchErrors()).toHaveLength(1);
    } finally {
      getDb().exec('ALTER TABLE breadcrumbs_away RENAME TO breadcrumbs');
    }
  });

  test('operators and column filters keep their meaning', () => {
    expect(contents(search('bun NOT lock'))).toEqual(['Use bun as the package manager']);
    expect(search('pack*')).toHaveLength(1);
    expect(search('"manager package"')).toEqual([]);
    expect(contents(search('decision:bun', { table: 'decisions' }))).toEqual(['Use bun as the package manager']);
  });

  test('a column filter never turns into plain words, in any table', () => {
    const id = addBreadcrumb({ content: 'The decision leaks were discussed', importance: 5 });
    // 'leaks' is in a decision's reasoning, and 'decision leaks' is in the breadcrumb.
    expect(search('decision:leaks')).toEqual([]);
    expect(searchClosest('decision:leaks')).toEqual({ results: [], closest: false });
    expect(search('decision:bun', { table: 'breadcrumbs' })).toEqual([]);
    expect(getLastSearchErrors()).toEqual([]);
    getDb().prepare('DELETE FROM breadcrumbs WHERE id = ?').run(id);
  });

  test('one damaged index does not change how the others read plain text', () => {
    getDb().exec('ALTER TABLE learnings_fts RENAME TO learnings_fts_away');
    try {
      expect(contents(search('bun.lock'))).toEqual(["Don't edit src/db/vec.ts or bun.lock by hand"]);
      expect(getLastSearchErrors()).toHaveLength(1);
    } finally {
      getDb().exec('ALTER TABLE learnings_fts_away RENAME TO learnings_fts');
    }
  });

  test('a question finds the closest record, best match first, and says it is not exact', () => {
    const { results, closest } = searchClosest('Which package manager do we use here?');
    expect(closest).toBe(true);
    // Not ordered by confidence: the high-confidence record shares fewer words.
    expect(contents(results)).toEqual(['Use bun as the package manager', 'Keep the manager dashboard on one page']);
  });

  test('an exact match is never diluted with partial ones', () => {
    const { results, closest } = searchClosest('package manager');
    expect(closest).toBe(false);
    expect(results).toHaveLength(1);
  });

  test('a query written with operators is never loosened', () => {
    expect(searchClosest('bun AND wombat')).toEqual({ results: [], closest: false });
    expect(searchClosest('"manager package"')).toEqual({ results: [], closest: false });
    expect(searchClosest('manager + package')).toEqual({ results: [], closest: false });
  });

  test('a miss with no partial match is not called a closest match', () => {
    expect(searchClosest('zanzibar quokka?')).toEqual({ results: [], closest: false });
  });

  test('prose that merely contains an operator word is still loosened', () => {
    expect(searchClosest('Do NOT change the package manager, ok?').closest).toBe(true);
  });

  test('the closest matches respect table and project filters', () => {
    expect(searchClosest('which coupon wombat', { table: 'decisions' }).results).toEqual([]);
    expect(searchClosest('which coupon wombat', { project: 'other' }).results).toEqual([]);
    expect(searchClosest('which coupon wombat', { project: 'demo' }).results.length).toBeGreaterThan(0);
  });

  test('a query of only filler words finds nothing rather than everything', () => {
    expect(searchClosest('what do we do about it?')).toEqual({ results: [], closest: false });
    expect(searchClosest('???')).toEqual({ results: [], closest: false });
    expect(searchClosest('   ')).toEqual({ results: [], closest: false });
  });
});

test('a long task becomes a bounded number of distinct words', () => {
  const task = Array.from({ length: 500 }, (_, i) => `word${i % 100}`).join(' ');
  expect(anyWordQuery(task).split(' OR ')).toHaveLength(24);
  expect(anyWordQuery("the product's photos, photos!")).toBe('"product" OR "photos"');
});
