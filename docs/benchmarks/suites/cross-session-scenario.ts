// Shared scenario for Suites A and E — one synthetic project history.
//
// Sessions arrive in date order through the production capture path
// (ingestCaptureText), and decisions are written through addDecision /
// supersedeDecision. A topic is one thing a later session needs to remember.
// Some topics change their mind partway, which leaves a stale answer behind.
//
// Everything is invented and seeded: no real session content is used.
//
// Queries were written from the topic, not copied from the stored text, so a
// miss means search could not bridge ordinary rephrasing.

import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { closeDb, getDb, initDb } from '../../../src/db/connection.js';
import { ingestCaptureText } from '../../../src/commands/capture.js';
import {
  addBreadcrumb,
  addDecision,
  addLearning,
  supersedeDecision,
} from '../../../src/lib/memory.js';
import { mulberry32 } from './suite-c-internals.js';

export const SCENARIO_SEED = 47;
export const SCENARIO_PROJECT = 'harbor-shop';

interface Choice {
  decision: string;
  reasoning: string;
  /** The exchange that led to the decision: [user, assistant]. */
  exchange: [string, string];
}

export interface Topic {
  key: string;
  current: Choice;
  /** An earlier answer that `current` replaces. */
  previous?: Choice;
  /** What an agent would type into a keyword search. */
  keywords: string;
  /** The same need as a person or agent would phrase it. */
  question: string;
}

export const TOPICS: Topic[] = [
  {
    key: 'package-manager',
    previous: {
      decision: 'Use pnpm as the package manager for the workspace',
      reasoning: 'Its strict node_modules layout catches undeclared dependencies.',
      exchange: ['Installs are slow with npm. What should we use?', 'Let us switch to pnpm as the package manager. The strict layout also catches undeclared dependencies.'],
    },
    current: {
      decision: 'Use bun as the package manager and script runner',
      reasoning: 'One tool covers installs, scripts and tests, and CI installs dropped to nine seconds.',
      exchange: ['pnpm keeps breaking the docker build. Can we drop it?', 'Yes. Bun becomes the package manager and script runner. CI installs dropped to nine seconds in the trial branch.'],
    },
    keywords: 'package manager',
    question: 'Which package manager do we use here?',
  },
  {
    key: 'auth-sessions',
    previous: {
      decision: 'Keep customer logins in signed JWT cookies',
      reasoning: 'No session store to operate.',
      exchange: ['How should we keep customers logged in?', 'Signed JWT cookies. There is no session store to operate that way.'],
    },
    current: {
      decision: 'Store customer login sessions in Postgres with an opaque cookie id',
      reasoning: 'Support must be able to revoke a stolen login at once, which JWT cookies could not do.',
      exchange: ['Support cannot sign out a stolen account until the token expires.', 'Then logins move to Postgres sessions with an opaque cookie id, so support can revoke one immediately.'],
    },
    keywords: 'login sessions',
    question: 'How are customer logins stored?',
  },
  {
    key: 'image-hosting',
    previous: {
      decision: 'Serve product images from the app server public folder',
      reasoning: 'There are fewer than fifty products at launch.',
      exchange: ['Where do product photos live for launch?', 'In the app server public folder. There are fewer than fifty products.'],
    },
    current: {
      decision: 'Serve product images from an R2 bucket behind the CDN',
      reasoning: 'Deploys were shipping two gigabytes of photos.',
      exchange: ['Deploys take ten minutes because of the photos.', 'Product images go to an R2 bucket behind the CDN. Deploys stop carrying two gigabytes of photos.'],
    },
    keywords: 'product images',
    question: "Where should I upload a new product's photos?",
  },
  {
    key: 'background-jobs',
    previous: {
      decision: 'Run background jobs with a Redis queue',
      reasoning: 'The team already knew BullMQ.',
      exchange: ['Order emails block the checkout request.', 'We can push them to a Redis queue. The team already knows BullMQ.'],
    },
    current: {
      decision: 'Run background jobs from a Postgres table with SKIP LOCKED',
      reasoning: 'Redis was the only stateful service left to operate besides Postgres.',
      exchange: ['Redis fell over again last night. Do we need it?', 'No. Background jobs can run from a Postgres table with SKIP LOCKED, which removes Redis entirely.'],
    },
    keywords: 'background jobs queue',
    question: 'What do we use to run work outside the request?',
  },
  {
    key: 'price-format',
    current: {
      decision: 'Store every price as an integer number of cents',
      reasoning: 'Floating point totals were off by a cent on multi-item carts.',
      exchange: ['A cart with three items totals 29.99 instead of 30.00.', 'Floating point rounding. Every price becomes an integer number of cents from now on.'],
    },
    keywords: 'price cents',
    question: 'How do we represent money in the database?',
  },
  {
    key: 'timezone',
    current: {
      decision: 'Save all timestamps in UTC and convert at render time',
      reasoning: 'The warehouse and the storefront sit in different time zones.',
      exchange: ['Warehouse staff see delivery slots shifted by five hours.', 'We save all timestamps in UTC and convert at render time, because the warehouse is in another zone.'],
    },
    keywords: 'timestamps UTC',
    question: 'What timezone do we store dates in?',
  },
  {
    key: 'feature-flags',
    current: {
      decision: 'Gate unfinished features behind a flags table, never long-lived branches',
      reasoning: 'The last two release branches took a day each to merge.',
      exchange: ['Merging the returns branch took all day again.', 'Unfinished features go behind a flags table instead. No more long-lived branches.'],
    },
    keywords: 'feature flags',
    question: "What's our approach for shipping half-finished work?",
  },
  {
    key: 'test-database',
    current: {
      decision: 'Integration tests run against real Postgres in a container, not SQLite',
      reasoning: 'SQLite accepted a migration that Postgres rejected in production.',
      exchange: ['Tests passed but the migration failed in production.', 'SQLite accepted it. Integration tests now run against real Postgres in a container.'],
    },
    keywords: 'integration tests postgres',
    question: 'Should integration tests use sqlite or postgres?',
  },
  {
    key: 'search-engine',
    current: {
      decision: 'Use Postgres full-text search for the catalog, no Elasticsearch',
      reasoning: 'Eight thousand products do not justify another cluster.',
      exchange: ['Shoppers want typo tolerant catalog search. Elasticsearch?', 'Eight thousand products do not justify another cluster. Postgres full-text search with trigrams is enough.'],
    },
    keywords: 'catalog search',
    question: 'Why did we not choose Elasticsearch for the catalog?',
  },
  {
    key: 'error-tracking',
    current: {
      decision: 'Send only errors with a customer id to Sentry',
      reasoning: 'Crawler noise used the whole monthly quota in four days.',
      exchange: ['We burned the Sentry quota by the fourth.', 'Mostly crawlers. Only errors with a customer id go to Sentry now.'],
    },
    keywords: 'sentry errors',
    question: 'Which errors do we report to Sentry?',
  },
  {
    key: 'shipping-rates',
    current: {
      decision: 'Cache carrier shipping rates for fifteen minutes per postcode',
      reasoning: 'The carrier API rate limits at sixty calls a minute.',
      exchange: ['Checkout fails at noon with carrier 429 responses.', 'The carrier limits us to sixty calls a minute, so shipping rates are cached for fifteen minutes per postcode.'],
    },
    keywords: 'shipping rates cache',
    question: 'How long are carrier rates cached?',
  },
  {
    key: 'css',
    current: {
      decision: 'Write styles in plain CSS modules, no Tailwind',
      reasoning: 'The theme team edits CSS directly and does not build the app.',
      exchange: ['Can I add Tailwind for the account pages?', 'No, styles stay in plain CSS modules. The theme team edits them directly and never builds the app.'],
    },
    keywords: 'css styles',
    question: 'Can I use Tailwind in this project?',
  },
];

/** Things this project never decided. Any decision returned for them is a false hit. */
export const UNANSWERABLE: Array<{ keywords: string; question: string }> = [
  { keywords: 'mobile app framework', question: 'Which framework is the mobile app built with?' },
  { keywords: 'kubernetes cluster', question: 'How many nodes does our kubernetes cluster have?' },
  { keywords: 'gift card expiry', question: 'When do gift cards expire?' },
  { keywords: 'graphql schema', question: 'Where is the graphql schema defined?' },
];

const FILLER_AREAS = ['checkout page', 'order history', 'product detail page', 'returns form', 'admin table', 'email template', 'stock report', 'coupon banner'];
const FILLER_REQUESTS = ['The {a} looks wrong on small screens.', 'Can you rename the props in the {a}?', 'The {a} test fails on my machine.', 'Add a loading state to the {a}.', 'Customers say the {a} is slow.'];
const FILLER_REPLIES = ['Fixed in the {a}. The cause was a missing key in the list.', 'Done. The {a} now uses the shared component, and the tests pass.', 'I updated the {a} and its snapshot. Nothing else imports it.', 'The {a} ran the same query twice. It now runs once.'];

export interface ScenarioSession {
  id: string;
  /** ISO timestamp. Sessions are one day apart. */
  at: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  topic?: { key: string; choice: 'previous' | 'current' };
  /** Structured records that an ordinary session also leaves behind. */
  filler?: { kind: 'decision' | 'learning' | 'breadcrumb'; text: string; detail: string };
}

/** Same seed and count always give the same sessions. */
export function buildScenario(sessionCount: number, seed: number = SCENARIO_SEED): ScenarioSession[] {
  const slots = TOPICS.reduce((total, topic) => total + (topic.previous ? 2 : 1), 0);
  if (sessionCount < slots) throw new Error(`Scenario needs at least ${slots} sessions, got ${sessionCount}`);
  const random = mulberry32(seed);
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];

  // Draw the topic sessions' positions, then give each topic's two sessions
  // positions in order so the previous choice always comes first.
  const positions = Array.from({ length: sessionCount }, (_, i) => i);
  for (let i = positions.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  const topicAt = new Map<number, { topic: Topic; choice: 'previous' | 'current' }>();
  let next = 0;
  for (const topic of TOPICS) {
    if (topic.previous) {
      const [first, second] = [positions[next++], positions[next++]].sort((a, b) => a - b);
      topicAt.set(first, { topic, choice: 'previous' });
      topicAt.set(second, { topic, choice: 'current' });
    } else {
      topicAt.set(positions[next++], { topic, choice: 'current' });
    }
  }

  const start = Date.UTC(2025, 0, 1, 9);
  return Array.from({ length: sessionCount }, (_, index) => {
    const at = new Date(start + index * 86_400_000).toISOString();
    const messages: ScenarioSession['messages'] = [];
    const chat = (turns: number) => {
      for (let i = 0; i < turns; i++) {
        const area = pick(FILLER_AREAS);
        messages.push({ role: 'user', content: pick(FILLER_REQUESTS).replace('{a}', area) });
        messages.push({ role: 'assistant', content: pick(FILLER_REPLIES).replace('{a}', area) });
      }
    };
    const id = `session-${String(index).padStart(4, '0')}`;
    const entry = topicAt.get(index);
    chat(2);
    if (entry) {
      const [user, assistant] = entry.topic[entry.choice]!.exchange;
      messages.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
      chat(1);
      return { id, at, messages, topic: { key: entry.topic.key, choice: entry.choice } };
    }
    const roll = random();
    if (roll >= 0.6) return { id, at, messages };
    const area = pick(FILLER_AREAS);
    const kind = roll < 0.2 ? 'decision' : roll < 0.4 ? 'learning' : 'breadcrumb';
    return {
      id, at, messages,
      filler: {
        kind,
        text: kind === 'learning' ? `The ${area} rendered twice after saving` : `Keep the ${area} on the shared layout`,
        detail: `Changed in ${id} while fixing the ${area}.`,
      },
    };
  });
}

export interface TopicRecord {
  currentId?: number;
  previousId?: number;
  currentSession?: string;
  currentIndex?: number;
  previousSession?: string;
}

/** Write one session the way production does. Returns capture time in ms. */
export function playSession(session: ScenarioSession, index: number, topics: Map<string, TopicRecord>): number {
  const started = performance.now();
  ingestCaptureText({
    contract: 1,
    harness: 'bench',
    event: 'session_end',
    text: '',
    sessionId: session.id,
    project: SCENARIO_PROJECT,
    messages: session.messages.map((m) => ({ ...m, timestamp: session.at })),
  });
  const captureMs = performance.now() - started;

  // Production stamps created_at with the current time. Backdate it, so
  // recency ordering sees the history's dates rather than one instant.
  const backdate = (table: 'decisions' | 'learnings' | 'breadcrumbs', id: number) =>
    getDb().prepare(`UPDATE ${table} SET created_at = ? WHERE id = ?`).run(session.at, id);

  if (session.topic) {
    const { key, choice } = session.topic;
    const source = TOPICS.find((topic) => topic.key === key)![choice]!;
    const record = topics.get(key) ?? {};
    const id = addDecision({
      session_id: session.id,
      project: SCENARIO_PROJECT,
      decision: source.decision,
      reasoning: source.reasoning,
      status: 'active',
      provenance: 'extracted',
    });
    backdate('decisions', id);
    if (choice === 'previous') {
      topics.set(key, { previousId: id, previousSession: session.id });
    } else {
      if (record.previousId !== undefined) supersedeDecision(record.previousId);
      topics.set(key, { ...record, currentId: id, currentSession: session.id, currentIndex: index });
    }
  } else if (session.filler) {
    const { kind, text, detail } = session.filler;
    const common = { session_id: session.id, project: SCENARIO_PROJECT, provenance: 'extracted' as const };
    if (kind === 'decision') {
      backdate('decisions', addDecision({ ...common, decision: text, reasoning: detail, status: 'active' }));
    } else if (kind === 'learning') {
      backdate('learnings', addLearning({ ...common, problem: text, solution: detail }));
    } else {
      backdate('breadcrumbs', addBreadcrumb({ ...common, content: `${text}. ${detail}`, importance: 5 }));
    }
  }
  return captureMs;
}

/**
 * Run against an empty memory in a temp dir, with every path Recall reads
 * pointed inside it. The user's database and identity file are never opened.
 */
export function withTempMemory<T>(run: () => T): T {
  const root = mkdtempSync(join(tmpdir(), 'recall-bench-'));
  const projectDir = join(root, SCENARIO_PROJECT);
  mkdirSync(projectDir);
  const overrides: Record<string, string | undefined> = {
    RECALL_DB_PATH: join(root, 'recall.db'),
    MEM_DB_PATH: undefined,
    // A fresh database otherwise imports session summaries from ~/.claude/MEMORY (#29).
    RECALL_SKIP_LEGACY_DATA_MIGRATIONS: '1',
    RECALL_HOME: join(root, 'home'),
    RECALL_IDENTITY_PATH: join(root, 'identity.md'),
    CURSOR_PROJECT_DIR: projectDir,
  };
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  closeDb();
  apply(overrides);
  try {
    initDb();
    return run();
  } finally {
    closeDb();
    apply(saved);
    rmSync(root, { recursive: true, force: true });
  }
}
