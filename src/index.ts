#!/usr/bin/env node

// RECALL - Persistent AI Memory System
// CLI entry point

import { Command } from 'commander';
import { VERSION, DISPLAY_NAME } from './version.js';
import { runInit } from './commands/init.js';
import { runAddBreadcrumb, runAddDecision, runAddLearning } from './commands/add.js';
import { runSearch } from './commands/search.js';
import { runBrowse } from './commands/browse.js';
import { runRecent } from './commands/recent.js';
import { runShow } from './commands/show.js';
import { runStats } from './commands/stats.js';
import { runImport } from './commands/import.js';
import { runImportConversations } from './commands/import-conversations.js';
import { runLoa, runLoaOmpEnd, runLoaQuote, runLoaShow, runLoaList } from './commands/loa.js';
import { runDump } from './commands/dump.js';
import { runHostHook } from './commands/host-hook.js';
import { runCapture } from './commands/capture.js';
import { runStart } from './commands/start.js';
import { runImportLegacy } from './commands/import-legacy.js';
import { runScrubArchive } from './commands/scrub-archive.js';
import { runImportTelos, runTelosAdd, runTelosUpdate, runTelosList, runTelosShow, runTelosSearch, TELOS_TYPES } from './commands/import-telos.js';
import { runImportDocs, runDocsList, runDocsSearch, runDocsShow } from './commands/import-docs.js';
import { runSupersede, runRevert, runList as runDecisionList } from './commands/decision.js';
import { runPrune } from './commands/prune.js';
import { runAge } from './commands/age.js';
import { runConsolidate } from './commands/consolidate.js';
import { DEFAULT_WINDOW_DAYS, DEFAULT_MIN_CLUSTER_SIZE } from './lib/consolidate.js';
import { runCluster } from './commands/cluster.js';
import { runLearn } from './commands/learn.js';
import { runPromote } from './commands/promote.js';
import { runEmbedBackfill, runRebackfill, runReindex, runSemanticSearch, runEmbedStats, runHybridSearch } from './commands/embed.js';
import { resolveQueryHarness, unqualifiedQueryRoute } from './lib/query-harness.js';
import { runDoctor } from './commands/doctor.js';
import { runImportanceBackfill, runPin, runUnpin } from './commands/importance.js';
import { runJev } from './commands/jev.js';
import { runProvenanceBackfill } from './commands/provenance.js';
import { runBenchmark, listBenchmarks, reportLatestBenchmark } from './commands/benchmark.js';
import { runOnboard } from './commands/onboard.js';
import { runMigrate } from './commands/migrate.js';
import { runPath } from './commands/path.js';
import { runExport } from './commands/export.js';
import { runDedup } from './commands/dedup.js';
import { runRepair } from './commands/repair.js';
import { runInstall } from './commands/install.js';
import { runUpdate } from './commands/update.js';
import { runUninstall } from './commands/uninstall.js';
import { DEFAULT_SEMANTIC_THRESHOLD } from './lib/dedup.js';
import {
  DEFAULT_AGE_CUTOFF_DAYS,
  DEFAULT_BREADCRUMB_HORIZON_DAYS,
  DEFAULT_IMPORTANCE_THRESHOLD,
} from './lib/aging.js';
import { closeDb } from './db/connection.js';
import { runLearningsExport } from "./commands/learnings-export.js";
import { runTelosExport } from "./commands/telos-export.js";

const program = new Command();

program
  .name('recall')
  .description(`${DISPLAY_NAME} - Persistent AI Memory System`)
  .version(VERSION)
  .enablePositionalOptions();

// recall init
program
  .command('init')
  .description('Initialize the memory database')
  .action(() => {
    runInit();
    closeDb();
  });

// recall add breadcrumb
program
  .command('learnings')
  .description('Export recent learnings as Markdown notes')
  .command('export')
  .description('Write a recent window of learnings to your chosen folder')
  .requiredOption('--since <window>', 'Recent window: 24h, 48h, 72h, 1w, Nd, or Nh')
  .option('--dir <folder>', 'Choose and remember the exact output folder')
  .option('--dry-run', 'Preview without writing notes or storing the folder')
  .option('--json', 'Print a JSON export summary')
  .action((options) => {
    try {
      runLearningsExport(options);
    } finally {
      closeDb();
    }
  });

const addCmd = program
  .command('add')
  .description('Add a memory record');

addCmd
  .command('breadcrumb <content>')
  .description('Add a breadcrumb (context, note, reference)')
  .option('-p, --project <name>', 'Project name')
  .option('-c, --category <cat>', 'Category (context, note, todo, reference)')
  .option('-i, --importance <n>', 'Importance 1-10', '5')
  .action((content, options) => {
    runAddBreadcrumb(content, {
      project: options.project,
      category: options.category,
      importance: parseInt(options.importance, 10)
    });
    closeDb();
  });

addCmd
  .command('decision <decision>')
  .description('Record a decision')
  .option('-p, --project <name>', 'Project name')
  .option('-c, --category <cat>', 'Category (architecture, tooling, process)')
  .option('-w, --why <reasoning>', 'Why this decision was made')
  .option('-a, --alternatives <alt>', 'Alternatives considered')
  .option('--confidence <level>', 'Confidence level (high, medium, low)', 'medium')
  .action((decision, options) => {
    runAddDecision(decision, {
      project: options.project,
      category: options.category,
      why: options.why,
      alternatives: options.alternatives,
      confidence: options.confidence
    });
    closeDb();
  });

addCmd
  .command('learning <problem> <solution>')
  .description('Record a learning (problem + solution)')
  .option('-p, --project <name>', 'Project name')
  .option('-c, --category <cat>', 'Category (error, pattern, optimization)')
  .option('--prevention <text>', 'How to prevent in future')
  .option('-t, --tags <tags>', 'Comma-separated tags')
  .action((problem, solution, options) => {
    runAddLearning(problem, solution, {
      project: options.project,
      category: options.category,
      prevention: options.prevention,
      tags: options.tags
    });
    closeDb();
  });

// recall decision — lifecycle management
const decisionCmd = program
  .command('decision')
  .description('Decision lifecycle management (supersede, revert, list)');

decisionCmd
  .command('supersede <id>')
  .description('Mark a decision as superseded (replaced by a newer decision)')
  .action((id) => {
    runSupersede(parseInt(id, 10));
    closeDb();
  });

decisionCmd
  .command('revert <id>')
  .description('Mark a decision as reverted (was wrong, rolled back)')
  .action((id) => {
    runRevert(parseInt(id, 10));
    closeDb();
  });

decisionCmd
  .command('list')
  .description('List decisions with optional status filter')
  .option('-p, --project <name>', 'Filter by project')
  .option('-s, --status <status>', 'Filter by status (active, superseded, reverted)')
  .option('-l, --limit <n>', 'Max results', '20')
  .action((options) => {
    runDecisionList({
      project: options.project,
      status: options.status,
      limit: parseInt(options.limit, 10)
    });
    closeDb();
  });

// recall prune — table lifecycle management
program
  .command('prune')
  .description('Prune old/expired records (dry-run by default, --execute to delete)')
  .option('--execute', 'Actually delete rows (default is dry-run)')
  .option('--older-than <duration>', 'Retention period (e.g., 90d, 180d)', '180d')
  .option('--keep-decisions', 'Skip pruning inactive decisions')
  .action((options) => {
    runPrune({
      execute: options.execute,
      olderThan: options.olderThan,
      keepDecisions: options.keepDecisions
    });
    closeDb();
  });

// recall age — type-aware aging policy (issue #139, Phase A of #53; subsumes #38)
// Dry-run by default. Deletes old messages, expires old breadcrumbs via their
// TTL, and demotes old low-importance decisions/learnings/loa_entries.
program
  .command('age')
  .description('Age records by type: delete old messages, expire old breadcrumbs, demote old low-importance records (dry-run by default, --execute to apply)')
  .option('--execute', 'Apply the plan (default is dry-run)')
  .option('-t, --table <table>', 'Target table: messages, breadcrumbs, decisions, learnings, loa_entries, all', 'all')
  .option('--age-cutoff <duration>', 'Age cutoff for messages/decisions/learnings/loa (e.g., 90d, 180d)', `${DEFAULT_AGE_CUTOFF_DAYS}d`)
  .option('--breadcrumb-horizon <duration>', 'Age horizon for breadcrumbs (e.g., 14d)', `${DEFAULT_BREADCRUMB_HORIZON_DAYS}d`)
  .option('--importance-threshold <n>', 'Demote durable records only when importance is below this (1-10)', String(DEFAULT_IMPORTANCE_THRESHOLD))
  .action((options) => {
    runAge({
      execute: options.execute,
      table: options.table,
      ageCutoff: options.ageCutoff,
      breadcrumbHorizon: options.breadcrumbHorizon,
      importanceThreshold: parseInt(options.importanceThreshold, 10)
    });
    closeDb();
  });

// recall consolidate — LLM consolidation pass (issue #141, Phase B of #53)
// Clusters old, low-importance, un-pinned decisions/learnings per project +
// time window and compresses each cluster into a derived LoA summary, then
// demotes the sources so `recall age` retires them. Dry-run by default; the
// --execute apply step runs in the hook-side engine via subprocess.
program
  .command('consolidate')
  .description('Consolidate clusters of old low-importance decisions/learnings into derived LoA summaries and demote the sources (dry-run by default, --execute to apply)')
  .option('--execute', 'Apply the plan: summarize each cluster and demote its sources (default is dry-run)')
  .option('-t, --table <table>', 'Target table: decisions, learnings, all', 'all')
  .option('--age-cutoff <duration>', 'Only consider records older than this (e.g., 90d, 180d)', `${DEFAULT_AGE_CUTOFF_DAYS}d`)
  .option('--importance-threshold <n>', 'Only consider records with importance below this (1-10)', String(DEFAULT_IMPORTANCE_THRESHOLD))
  .option('--window-days <n>', 'Time-window bucket width for clustering, in days', String(DEFAULT_WINDOW_DAYS))
  .option('--min-cluster-size <n>', 'Minimum records for a cluster to be consolidated', String(DEFAULT_MIN_CLUSTER_SIZE))
  .action(async (options) => {
    await runConsolidate({
      execute: options.execute,
      table: options.table,
      ageCutoff: options.ageCutoff,
      importanceThreshold: parseInt(options.importanceThreshold, 10),
      windowDays: parseInt(options.windowDays, 10),
      minClusterSize: parseInt(options.minClusterSize, 10),
    });
    closeDb();
  });

// recall cluster — procedure detection from learnings
program
  .command('cluster')
  .description('Detect procedures from clustered learnings (dry-run by default)')
  .option('--execute', 'Synthesize and create procedure records')
  .option('--threshold <n>', 'Cosine similarity threshold (0-1)', '0.85')
  .action((options) => {
    runCluster({
      execute: options.execute,
      threshold: parseFloat(options.threshold)
    });
    closeDb();
  });

// recall learn — write the learned tail into each global harness file (#279).
// Dry-run prints the selection, destinations and diff and writes nothing.
program
  .command('learn')
  .description('Write the learned tail into each global harness file (writes only when the content changes)')
  .option('--dry-run', 'Print the selection, destinations and diff without writing')
  .option('--json', 'JSON output for scripting')
  .action((options) => {
    runLearn({ dryRun: options.dryRun, json: options.json });
    closeDb();
  });

// recall promote — read-only list of tail notes ready for a GAP pull request (#279).
program
  .command('promote')
  .description('List learned-tail notes that hold across projects and are ready to promote into GAP (read-only)')
  .option('--json', 'JSON output for scripting')
  .action((options) => {
    runPromote({ json: options.json });
    closeDb();
  });
// recall search
program
  .command('search <query>')
  .description('Full-text search across all memory')
  .option('-p, --project <name>', 'Filter by project')
  .option('-t, --table <table>', 'Hard-filter to one table (messages, loa, decisions, learnings, breadcrumbs)')
  .option('--bias-type <table>', 'Softly boost one table without filtering others (messages, loa, decisions, learnings, breadcrumbs)')
  .option('-l, --limit <n>', 'Max results', '20')
  .option('--show-provenance', 'Show provenance for every result (default: only unknown provenance is flagged)')
  .option('--include-duplicates', 'Include records marked as duplicates by recall dedup (hidden by default)')
  .option('--json', 'Emit results as a JSON array (see docs/tui-contract.md)')
    .action((query, options) => {
    runSearch(query, {
      json: options.json,
      project: options.project,
      table: options.table,
      biasType: options.biasType,
      limit: parseInt(options.limit, 10),
      showProvenance: options.showProvenance,
      includeDuplicates: options.includeDuplicates
    });
    closeDb();
  });

// recall recent
program
  .command('recent [table]')
  .description('Show recent records (messages, decisions, learnings, breadcrumbs, loa, sessions, docs, telos, all)')
  .option('-p, --project <name>', 'Filter by project')
  .option('-l, --limit <n>', 'Max results', '10')
  .option('--json', 'Emit decisions or learnings as a JSON array (see docs/tui-contract.md)')
    .action((table, options) => {
      runRecent(table, {
      project: options.project,
        limit: parseInt(options.limit, 10),
      json: options.json,
    });
    closeDb();
  });

// recall show
program
  .command('show <table> <id>')
  .description('Show full details of a record')
  .option('--source', 'Also show the conversation passage the record came from')
  .action((table, id, options) => {
    runShow(table, parseInt(id, 10), options.source);
    closeDb();
  });

// recall browse
program
  .command('browse')
  .description('Browse memory in a read-only terminal dashboard')
  .option('-p, --project <name>', 'Filter by project')
  .option('-l, --limit <n>', 'Max records to load', '200')
  .action(async (opts) => {
    await runBrowse({ project: opts.project, limit: parseInt(opts.limit, 10) });
    closeDb();
  });

// recall stats
program
  .command('stats')
  .description('Show database statistics')
  .option('--json', 'Emit counts as JSON (see docs/tui-contract.md)')
    .action((options) => {
    runStats(options.json);
      closeDb();
  });

// recall import
program
  .command('import')
  .description('Import conversations from Claude Code session files')
  .option('--dry-run', 'Preview what would be imported without making changes')
  .option('-v, --verbose', 'Show detailed progress')
  .option('-y, --yes', 'Confirm import (required to actually import)')
  .action((options) => {
    runImport({
      dryRun: options.dryRun,
      verbose: options.verbose,
      yes: options.yes
    });
    closeDb();
  });

// recall import-conversations
program
  .command('import-conversations <path>')
  .description('Import Claude.ai, ChatGPT, or Slack JSON conversation exports')
  .option('--format <format>', 'Format: auto, claude-ai, chatgpt, slack', 'auto')
  .option('--no-extract', 'Import raw messages only; skip the curated Extractor')
  .option('--dry-run', 'Preview what would be imported without making changes')
  .option('-v, --verbose', 'Show detailed progress')
  .option('-p, --project <name>', 'Override project name for imported records')
  .action(async (inputPath, options) => {
    await runImportConversations(inputPath, {
      format: options.format,
      noExtract: options.extract === false,
      dryRun: options.dryRun,
      verbose: options.verbose,
      project: options.project
    });
    closeDb();
  });

// recall loa - Library of Alexandria
const loaCmd = program
  .command('loa')
  .description('Library of Alexandria — Automatic-capture and Curated LoA');

loaCmd
  .command('write <title>')
  .description('Capture Curated LoA since the last entry via the fabric Extractor')
  .option('-p, --project <name>', 'Project name')
  .option('-c, --continues <id>', 'Continue from a previous LoA entry')
  .option('-t, --tags <tags>', 'Comma-separated tags')
  .option('-n, --limit <n>', 'Max messages to process (default: all since last LoA)')
  .option('--json', 'Print {written, id, project, message_count} as JSON instead of text')
  .action(async (title, options) => {
    await runLoa(title, {
      json: options.json,
      project: options.project,
      continues: options.continues ? parseInt(options.continues, 10) : undefined,
      tags: options.tags,
      limit: options.limit ? parseInt(options.limit, 10) : undefined
    });
    closeDb();
  });

loaCmd
  .command('show <id>')
    .description('Show full LoA extract body')
    .option('--json', 'Emit the entry as JSON (see docs/tui-contract.md)')
    .action((id, options) => {
      runLoaShow(parseInt(id, 10), options.json);
      closeDb();
    });

loaCmd
  .command('quote <id>')
  .description('Show the raw source messages for an LoA entry')
  .option('--json', 'Emit entry and messages as JSON (see docs/tui-contract.md)')
    .action((id, options) => {
    runLoaQuote(parseInt(id, 10), options.json);
    closeDb();
  });

loaCmd
  .command('list')
  .description('List recent LoA entries')
  .option('-l, --limit <n>', 'Max entries', '10')
  .option('--json', 'Emit entries as a JSON array (see docs/tui-contract.md)')
    .action((options) => {
    runLoaList(parseInt(options.limit, 10), options.json);
    closeDb();
  });

loaCmd
  .command('omp-end <sessionId>')
  .description('Write one Curated LoA for an omp lifecycle session')
  .option('--auto', 'Background run: do nothing unless extractor.curated.auto is true')
  .action(async (sessionId: string, options: { auto?: boolean }) => {
    const code = await runLoaOmpEnd(sessionId, { auto: options.auto });
    closeDb();
    process.exit(code);
  });

// recall import-legacy - Import DISTILLED.md extracts
program
  .command('import-legacy')
  .description('Import legacy DISTILLED.md extracts as LoA entries')
  .option('--dry-run', 'Preview what would be imported')
  .option('-v, --verbose', 'Show detailed progress')
  .option('-y, --yes', 'Confirm import')
  .option('-s, --source <source>', 'Source: distilled, hot_recall, or all', 'all')
  .action((options) => {
    runImportLegacy({
      dryRun: options.dryRun,
      verbose: options.verbose,
      yes: options.yes,
      source: options.source
    });
    closeDb();
  });

// recall scrub-archive - Retroactively scrub secrets from the legacy on-disk archive (#157)
program
  .command('scrub-archive')
  .description('Scrub secrets + invisible unicode from the legacy ~/.claude/MEMORY archive in place')
  .option('--dry-run', 'Report what would be redacted without writing')
  .option('-v, --verbose', 'Show clean and missing surfaces too')
  .action((options) => {
    runScrubArchive({
      dryRun: options.dryRun,
      verbose: options.verbose
    });
    closeDb();
  });

// recall telos - TELOS framework commands
const telosCmd = program
  .command('telos')
  .description('TELOS framework - purpose, goals, strategies');

telosCmd
  .command('add <type> <title>')
  .description(`Add a TELOS entry; never overwrites an existing code (${TELOS_TYPES.join(', ')})`)
  .option('-c, --content <text>', 'Full text (defaults to the title)')
  .option('--code <code>', 'Explicit code (default: next free, e.g. G0, M0)')
  .option('--category <name>', 'Optional category')
  .option('--json', 'Print the stored entry as JSON')
  .action((type, title, options) => {
    runTelosAdd(type, title, {
      content: options.content,
      code: options.code,
      category: options.category,
      json: options.json
    });
    closeDb();
  });

telosCmd
  .command('update <code>')
  .description('Change fields of one existing TELOS entry')
  .option('--title <text>', 'New title')
  .option('-c, --content <text>', 'New full text')
  .option('-t, --type <type>', 'New type')
  .option('--category <name>', 'New category (empty clears it)')
  .option('--json', 'Print the stored entry as JSON')
  .action((code, options) => {
    runTelosUpdate(code, {
      title: options.title,
      content: options.content,
      type: options.type,
      category: options.category,
      json: options.json
    });
    closeDb();
  });

telosCmd
  .command('import')
  .description('One-shot import of leftover TELOS markdown from a folder you name; never overwrites')
  .requiredOption('-d, --dir <path>', 'Folder of TELOS .md files')
  .option('--dry-run', 'Preview what would be imported')
  .option('-v, --verbose', 'Show detailed progress')
  .option('-y, --yes', 'Confirm import')
  .action((options) => {
    runImportTelos({
      dir: options.dir,
      dryRun: options.dryRun,
      verbose: options.verbose,
      yes: options.yes
    });
    closeDb();
  });

telosCmd
  .command('export')
  .description('Write every TELOS entry as a tagged note to the stored Obsidian folder')
  .option('--dir <folder>', 'Choose and remember the exact output folder')
  .option('--dry-run', 'Preview without writing notes or storing the folder')
  .option('--json', 'Print a JSON export summary')
  .action((options) => {
    try {
      runTelosExport(options);
    } finally {
      closeDb();
    }
  });

telosCmd
  .command('list')
  .description('List TELOS entries')
  .option('-t, --type <type>', 'Filter by type (problem, mission, goal, challenge, strategy)')
  .option('-l, --limit <n>', 'Max entries (default 50; --json returns all unless set)')
  .option('--json', 'Print entries as a JSON array')
  .action((options) => {
    runTelosList({
      type: options.type,
      limit: options.limit ? parseInt(options.limit, 10) : undefined,
      json: options.json
    });
    closeDb();
  });

telosCmd
  .command('show <code>')
  .description('Show a specific TELOS entry by code (e.g., GOALS, PROJECTS, MISSION)')
  .action((code) => {
    runTelosShow(code);
    closeDb();
  });

telosCmd
  .command('search <query>')
  .description('Search TELOS entries')
  .option('-t, --type <type>', 'Filter by type')
  .option('-l, --limit <n>', 'Max results', '10')
  .action((query, options) => {
    runTelosSearch(query, {
      type: options.type,
      limit: parseInt(options.limit, 10)
    });
    closeDb();
  });

// recall dump - Flush current session + capture LoA
program
  .command('dump <title>')
  .description('Flush current session to DB and capture LoA entry')
  .option('-p, --project <name>', 'Project name')
  .option('-c, --continues <id>', 'Continue from a previous LoA entry')
  .option('-t, --tags <tags>', 'Comma-separated tags')
  .option('-n, --limit <n>', 'Max messages to process')
  .option('--skip-fabric', 'Skip the fabric Extractor and write a basic summary')
  .option('--stdin', 'Read the session as contract 1 JSON from stdin (host extensions, e.g. omp recall_dump)')
  .action(async (title, options) => {
    await runDump(title, {
      project: options.project,
      continues: options.continues ? parseInt(options.continues, 10) : undefined,
      tags: options.tags,
      limit: options.limit ? parseInt(options.limit, 10) : undefined,
      skipFabric: options.skipFabric,
      stdin: options.stdin,
    });
    closeDb();
  });

// recall start — shared L0/L1 inject renderer. Hosts call this instead of
// forking RecallStart.ts. Hidden host-hook is deprecated for ambient writes.
// Codex SessionStart still uses it (same assembler).
program
  .command('start')
  .description('Render L0/L1 session-start memory (markdown; --format cursor wraps { additional_context })')
  .option('--format <format>', 'Output format: markdown (default) or cursor', 'markdown')
  .action((options) => {
    runStart({ format: options.format === 'cursor' ? 'cursor' : 'markdown' });
    closeDb();
  });

// recall capture — public ambient ingress (contract 1). Adapters submit raw
// text here and core ranks/stores. Hidden host-hook is not this door.
program
  .command('capture')
  .description('Capture ambient turn/session text into Recall (flags or identical stdin JSON)')
  .option('--contract <n>', 'Capture contract version (default: 1)')
  .option('--harness <id>', 'Harness id (lowercase [a-z][a-z0-9-]{0,63})')
  .option('--event <event>', 'Capture event: turn_end or session_end')
  .option('--session-id <id>', 'Native session id')
  .option('--cwd <path>', 'Working directory')
  .option('--project <name>', 'Project name')
  .option('--text <string>', 'Raw text to capture')
  .option('--text-file <path>', 'Read raw text from a file')
  .action(async (options) => {
    try {
      await runCapture(options);
    } catch (error) {
      process.stderr.write(
        `Recall capture failed: ${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 1;
    }
    closeDb();
  });

// Deprecated for ambient capture. Kept hidden. Codex SessionStart injection
// still calls `host-hook codex`. Do not point new ambient adapters here.
// Cursor never joins.
program
  .command('host-hook <host>', { hidden: true })
  .action(async (host) => {
    await runHostHook(host);
    closeDb();
  });

// recall docs - Standalone document management
const docsCmd = program
  .command('docs')
  .description('Standalone documents - diary, reference, wisdom files');

docsCmd
  .command('import')
  .description('Import standalone markdown documents from ~/.claude/')
  .option('--dry-run', 'Preview what would be imported')
  .option('-v, --verbose', 'Show detailed progress')
  .option('-y, --yes', 'Confirm import')
  .action((options) => {
    runImportDocs({
      dryRun: options.dryRun,
      verbose: options.verbose,
      yes: options.yes
    });
    closeDb();
  });

docsCmd
  .command('list')
  .description('List imported documents')
  .action(() => {
    runDocsList();
    closeDb();
  });

docsCmd
  .command('search <query>')
  .description('Search documents')
  .option('-l, --limit <n>', 'Max results', '10')
  .action((query, options) => {
    runDocsSearch(query, parseInt(options.limit, 10));
    closeDb();
  });

docsCmd
  .command('show <id>')
  .description('Show a document')
  .action((id) => {
    runDocsShow(parseInt(id, 10));
    closeDb();
  });

// recall embed - Vector embeddings for semantic search
const embedCmd = program
  .command('embed')
  .description('Vector embeddings for semantic search');

embedCmd
  .command('backfill')
  .description('Generate embeddings for existing records')
  .option('-t, --table <table>', 'Table to embed: loa, decisions, messages', 'loa')
  .option('-l, --limit <n>', 'Max records to embed', '100')
  .option('-f, --force', 'Re-embed even if already embedded')
  .action(async (options) => {
    await runEmbedBackfill({
      table: options.table as 'loa' | 'decisions' | 'messages',
      limit: parseInt(options.limit, 10),
      force: options.force
    });
    closeDb();
  });

embedCmd
  .command('rebackfill')
  .description('Re-embed all existing embeddings with the current model (atomic; one-time after a model swap, issue #107)')
  .action(async () => {
    await runRebackfill();
    closeDb();
  });

embedCmd
  .command('reindex')
  .description('Rebuild the sqlite-vec vector index from the canonical embeddings (issue #148)')
  .action(() => {
    runReindex();
    closeDb();
  });

embedCmd
  .command('stats')
  .description('Show embedding statistics')
  .action(() => {
    runEmbedStats();
    closeDb();
  });

// recall semantic <query> - Semantic search
program
  .command('semantic <query>')
  .description('Semantic search using vector embeddings')
  .option('-t, --table <table>', 'Search specific table (loa_entries, decisions, messages)')
  .option('-l, --limit <n>', 'Max results', '10')
  .option('--show-provenance', 'Show provenance for every result (default: only unknown provenance is flagged)')
  .action(async (query, options) => {
    await runSemanticSearch(query, {
      table: options.table,
      limit: parseInt(options.limit, 10),
      showProvenance: options.showProvenance
    });
    closeDb();
  });

// recall hybrid <query> - Hybrid search (FTS5 + semantic with RRF fusion)
program
  .command('hybrid <query>')
  .description('Hybrid search combining keywords (FTS5) + semantics (embeddings) with RRF fusion')
  .option('-t, --table <table>', 'Search specific table (loa_entries, decisions, messages)')
  .option('-l, --limit <n>', 'Max results', '10')
  .option('--show-provenance', 'Show provenance for every result (default: only unknown provenance is flagged)')
  .action(async (query, options) => {
    await runResolvedQuery(query, options, () => runHybridSearch(query, {
      table: options.table,
      limit: parseInt(options.limit, 10),
      showProvenance: options.showProvenance
    }));
    closeDb();
  });

// recall onboard — interactive interview that creates the L0 identity tier
program
  .command('onboard')
  .description('Interactive interview to create your L0 identity.md (loaded at every session start)')
  .option('--project', 'Write to ./.atlas-recall/identity.md (project-local) instead of the global path')
  .option('--print', 'Preview the rendered markdown without writing to disk')
  .option('--yes', 'Accept all suggested defaults non-interactively')
  .option('--out <path>', 'Override the output path entirely')
  .action(async (options) => {
    // onboard never opens the DB, so closeDb() is intentionally not called.
    await runOnboard({
      project: options.project,
      print: options.print,
      yes: options.yes,
      out: options.out,
    });
  });

// recall importance — heuristic backfill for the importance column
const importanceCmd = program
  .command('importance')
  .description('Manage the importance score on memory records');

importanceCmd
  .command('backfill')
  .description('Backfill importance scores using confidence-based heuristics (dry-run by default)')
  .option('--execute', 'Apply changes (default is dry-run)')
  .option('--force', 'Overwrite non-default values too (default: only update rows still at the default)')
  .option('-t, --table <table>', 'Target table: decisions, learnings, loa_entries, all', 'all')
  .action((options) => {
    runImportanceBackfill({
      dryRun: !options.execute,
      force: options.force,
      table: options.table
    });
    closeDb();
  });

// recall provenance — conservative backfill for Record Provenance (ADR-0001).
// Provenance is automatic write-path metadata: there is intentionally no
// flag to set it on add commands; this maintenance path only classifies
// legacy NULL rows where deterministic evidence exists.
const provenanceCmd = program
  .command('provenance')
  .description('Manage Record Provenance metadata on memory records');

provenanceCmd
  .command('backfill')
  .description('Classify legacy rows with unknown provenance using deterministic write-path evidence (dry-run by default; never guesses)')
  .option('--execute', 'Apply changes (default is dry-run)')
  .option('-t, --table <table>', 'Target table: messages, decisions, learnings, breadcrumbs, loa_entries, all', 'all')
  .action((options) => {
    runProvenanceBackfill({
      dryRun: !options.execute,
      table: options.table
    });
    closeDb();
  });

// recall pin <table> <id> [importance] — force a record to a high importance (default 10)
program
  .command('pin <table> <id> [importance]')
  .description('Pin a memory record to a high importance (default 10). LoA floor of 5 enforced.')
  .action((table, id, importance) => {
    runPin(table, parseInt(id, 10), importance !== undefined ? parseInt(importance, 10) : undefined);
    closeDb();
  });

// recall unpin <table> <id> — reset importance to table default
program
  .command('unpin <table> <id>')
  .description("Reset a record's importance to its table default (5 for most, 8 for LoA)")
  .action((table, id) => {
    runUnpin(table, parseInt(id, 10));
    closeDb();
  });

// recall jev: one Choice over a candidate. Prints JSON. Does not open the database.
program
  .command('jev [text]')
  .description('Score one candidate memory item with Jev (keep, demote, or drop) and print JSON')
  .option('--kind <kind>', 'Candidate kind, when known')
  .option('-p, --project <name>', 'Project name, when known')
  .action(async (text: string | undefined, options: { kind?: string; project?: string }) => {
    await runJev({ text, kind: options.kind, project: options.project });
  });

// recall benchmark — Phase 2 benchmark harness
const benchmarkCmd = program
  .command('benchmark')
  .description('Run, list, or report Phase 2 benchmarks (see docs/benchmarks/README.md)');

benchmarkCmd
  .command('run [suite]')
  .description('Run benchmarks. Pass a suite id (A-F) to run just one; omit to run all available.')
  .option('-p, --project <name>', 'Scope the benchmark to a specific project')
  .action(async (suite, options) => {
    await runBenchmark({ suite, project: options.project });
    closeDb();
  });

benchmarkCmd
  .command('list')
  .description('List available benchmark suites and their build status')
  .action(() => {
    listBenchmarks();
  });

benchmarkCmd
  .command('report')
  .description('Show the latest benchmark report')
  .action(() => {
    reportLatestBenchmark();
  });

// recall doctor - Run health checks on all memory subsystems
program
  .command('doctor')
  .description('Run health checks on all memory subsystems')
  .option('--fix', 'Re-create missing/drifted symlinks (back up drifted files first)')
  .option('--json', 'Emit check results as JSON (see docs/tui-contract.md)')
    .action(async (options) => {
    await runDoctor({ fix: !!options.fix, json: !!options.json });
    closeDb();
  });

program
  .command('migrate')
  .description('Move the database to a new path and rewrite MCP configs')
  .requiredOption('--to <path>', 'Destination path for recall.db (absolute, or starting with ~/)')
  .option('--dry-run', 'Print the plan without making changes')
  .action((options) => {
    runMigrate({ to: options.to, dryRun: !!options.dryRun });
    closeDb();
  });

program
  .command('path')
  .description('Print resolved DB path, install root, and symlink targets')
  .option('--json', 'Output as JSON (for scripting)')
  .action((options) => {
    runPath({ json: !!options.json });
    closeDb();
  });

// recall export — portable + disaster-recovery exports (issue #43)
// --format has no Commander default: runExport defaults to json, and --backup
// must be able to tell an explicitly passed --format from an omitted one.
program
  .command('export')
  .description('Export memory to JSON, Markdown, SQL dump, or SQLite backup')
  .option('-f, --format <format>', 'Format: json, markdown, sql, sqlite (default: json)')
  .option('-o, --output <path>', 'Output file or directory (directory exports also write manifest.json)')
  .option('--backup', 'Write a timestamped SQL dump to ~/.agents/Recall/backups/ (never overwrites)')
  .action((options) => {
    try {
      runExport({
        format: options.format,
        output: options.output,
        backup: options.backup
      });
    } catch (err) {
      console.error(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
    closeDb();
  });

// recall dedup — non-destructive duplicate detection (issue #45)
// Dry-run by default; --execute marks duplicates in dedup_lineage (records
// stay intact, hidden from search); --delete is the destructive opt-in.
program
  .command('dedup')
  .description('Detect and mark duplicate memory records (dry-run by default; non-destructive)')
  .option('--execute', 'Apply the plan: mark duplicates (default is dry-run)')
  .option('--delete', "Destructive opt-in: hard-delete duplicates instead of marking (requires --execute; run 'recall export --backup' first)")
  .option('-t, --table <table>', 'Target table: messages, decisions, learnings, breadcrumbs, loa_entries, all', 'all')
  .option('-p, --project <name>', 'Scope to one project')
  .option('--threshold <n>', `Semantic similarity threshold (0-1)`, String(DEFAULT_SEMANTIC_THRESHOLD))
  .option('--no-semantic', 'Skip the semantic (embeddings) pass')
  .action((options) => {
    runDedup({
      execute: options.execute,
      delete: options.delete,
      table: options.table,
      project: options.project,
      threshold: parseFloat(options.threshold),
      semantic: options.semantic
    });
    closeDb();
  });

// recall repair — data/index maintenance (issue #46)
// Dry-run by default; --execute rebuilds FTS5 indexes, re-embeds rows missing
// embeddings and rebuilds the vector index. Separate from `recall doctor --fix`
// (install/config drift).
program
  .command('repair')
  .description('Rebuild FTS5 and vector indexes and re-embed missing embeddings (dry-run by default)')
  .option('--execute', 'Apply the planned repairs (default is dry-run)')
  .option('-t, --table <table>', 'Target table: messages, decisions, learnings, breadcrumbs, loa_entries, telos, documents, all', 'all')
  .option('--no-embed', 'Skip the embedding pass')
  .option('--no-reindex', 'Skip the vector index rebuild')
  .action(async (options) => {
    await runRepair({
      execute: options.execute,
      table: options.table,
      embed: options.embed,
      reindex: options.reindex
    });
    closeDb();
  });

async function runResolvedQuery(
  query: string,
  options: { project?: string; table?: string; biasType?: string; limit?: string; showProvenance?: boolean },
  localHybrid: () => Promise<void>,
): Promise<void> {
  const answer = await resolveQueryHarness(query, { isTTY: process.stdin.isTTY === true });
  if (answer.kind === 'text') {
    console.log(answer.text);
    return;
  }
  if (answer.kind === 'error') {
    console.error(answer.error);
    process.exitCode = 1;
    return;
  }
  if (answer.mode === 'keyword') {
    runSearch(query, {
      project: options.project,
      table: options.table,
      biasType: options.biasType,
      limit: parseInt(options.limit ?? '10', 10),
      showProvenance: options.showProvenance,
    });
    return;
  }
  if (answer.mode === 'semantic') {
    await runSemanticSearch(query, {
      table: options.table,
      limit: parseInt(options.limit ?? '10', 10),
      showProvenance: options.showProvenance,
    });
    return;
  }
  await localHybrid();
}
// Default command: recall <query> → hybrid search (Phase 3: best of both worlds)
program
  .arguments('[query]')
  .option('-p, --project <name>', 'Filter by project')
  .option('-t, --table <table>', 'Search specific table')
  .option('--bias-type <table>', 'Keyword search only: softly boost one table without filtering others')
  .option('-l, --limit <n>', 'Max results', '10')
  .option('-k, --keyword', 'Use keyword search only (FTS5)')
  .option('-v, --vector', 'Use vector search only (semantic)')
  .option('--show-provenance', 'Show provenance for every result (default: only unknown provenance is flagged)')
  .action(async (query, options) => {
    if (query && !['init', 'add', 'search', 'recent', 'show', 'browse', 'stats', 'import', 'import-conversations', 'loa', 'telos', 'docs', 'dump', 'embed', 'semantic', 'hybrid', 'doctor', 'importance', 'provenance', 'pin', 'unpin', 'decision', 'prune', 'age', 'consolidate', 'cluster', 'learn', 'promote', 'import-legacy', 'scrub-archive', 'benchmark', 'onboard', 'migrate', 'path', 'export', 'dedup', 'repair', 'start', 'capture'].includes(query)) {
      const route = unqualifiedQueryRoute(options);
      if (route === 'keyword') {
        runSearch(query, {
          project: options.project,
          table: options.table,
          biasType: options.biasType,
          limit: parseInt(options.limit, 10),
          showProvenance: options.showProvenance
        });
      } else if (route === 'semantic') {
        await runSemanticSearch(query, {
          table: options.table,
          limit: parseInt(options.limit, 10),
          showProvenance: options.showProvenance
        });
      } else {
        await runResolvedQuery(query, options, () => runHybridSearch(query, {
          table: options.table,
          limit: parseInt(options.limit, 10),
          showProvenance: options.showProvenance
        }));
      }
      closeDb();
    }
  });

// recall update / recall uninstall — lifecycle commands.
//
// These delegate verbatim to the canonical bash scripts (update.sh /
// uninstall.sh + lib/install-lib.sh), the single source of truth. We do not
// declare their flags here: allowUnknownOption + helpOption(false) let every
// flag pass straight through to the script (which owns validation and --help).
// The forwarded args are read from process.argv so nothing is consumed by
// Commander's own option parser.
function forwardedArgs(commandName: string): string[] {
  const argv = process.argv.slice(2); // drop node + script path
  const idx = argv.indexOf(commandName);
  return idx >= 0 ? argv.slice(idx + 1) : argv;
}

program
  .command('install')
  .description('Run the canonical Recall install for a packaged binary — MCP, hooks, commands, guides (delegates to install.sh in packaged mode)')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .argument('[args...]', 'Flags forwarded verbatim to install.sh; run recall install --help for the canonical list')
  .action(() => {
    process.exitCode = runInstall(forwardedArgs('install'));
  });

program
  .command('update')
  .description('Update Recall: pull latest, rebuild, migrate, refresh hooks (delegates to update.sh)')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .argument('[args...]', 'Flags forwarded verbatim to update.sh; run recall update --help for the canonical list')
  .action(() => {
    process.exitCode = runUpdate(forwardedArgs('update'));
  });

program
  .command('uninstall')
  .description('Uninstall Recall from Claude Code / OpenCode / Pi / Grok / omp (delegates to uninstall.sh)')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .argument('[args...]', 'Flags forwarded verbatim to uninstall.sh; run recall uninstall --help for the canonical list')
  .action(() => {
    process.exitCode = runUninstall(forwardedArgs('uninstall'));
  });

// Parse and run
program.parse();
