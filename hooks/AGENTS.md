# hooks — lifecycle hooks & cron jobs

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `hooks/`.

## Purpose

Standalone scripts that hosts run across a session lifecycle, plus cron jobs that recover missed work and sync Telos.

## Ownership

- `RecallExtract.ts` — Stop hook (extracts sessions via Claude Haiku on exit)
- `RecallStart.ts` — Claude SessionStart wrapper around the shared L0/L1 assembler (`lib/session-start-context.ts`). Public `recall start` and Codex SessionStart call the same assembler.
- `RecallPreCompact.ts` — PreCompact hook (flush in-flight messages before compaction)
- `RecallInSession.ts` — PostToolUse + UserPromptSubmit hook. Two independent, default-OFF features on the same fire: the mid-session learning loop (#51, `RECALL_INSESSION_ENABLED=1`) and correction capture (#52, `RECALL_CORRECTIONS_ENABLED=1`). The fast-path proceeds if EITHER flag is on.
- `RecallBatchExtract.ts` — cron (batch-extract sessions missed during crashes)
- `extract_prompt.md` — extraction prompt template (copied to `~/.claude/MEMORY/`)
- `grok/RecallLifecycle.json` — installer-owned global Grok capture events. `grok/capture.ts` runs `grok export` and calls `recall capture`. No SessionStart injection.
- `lib/` — shared host-neutral hook helpers; `lib/hosts/` owns native lifecycle payloads, paths, commands, authentication, and extraction providers

TypeScript hooks are installed as per-file symlinks into `~/.claude/hooks/` from `~/.agents/Recall/shared/hooks/`. The Grok descriptor and `capture.ts` are copied to `~/.agents/Recall/grok/hooks/`; the descriptor is linked into `~/.grok/hooks/`.

## Local Contracts

- Hooks are SELF-CONTAINED: never import from `src/`. Shared hook logic lives in `lib/` here.
- Ambient capture shells out to `recall capture` (stdin JSON, contract 1) through `lib/hosts/capture-door.ts`. Claude Stop uses `lib/hosts/claude/ambient-capture.ts` and does not replace Automatic-capture LoA extraction. Empryo runs the Claude hooks with its own session log as `transcript_path`; `lib/hosts/empryo/ambient-capture.ts` owns that format, its role boundaries and the exact legacy text used for replay matching. Only use the main checkout or bare repository name for a verified, bidirectional Git worktree link. Both immediate capture and background extraction use that adapter, never a Claude transcript fallback. Scrub Empryo input before invoking the extractor. Its worker writes knowledge only, not another LoA or Claude Markdown. Operators without hooks run `lib/hosts/claude/ambient-capture.ts` against `~/.claude/projects`. Pi keeps its MEMORY drop and also calls the same door from `hosts/pi/RecallExtract.ts`.
- Generic hook helpers depend on `lib/events.ts`, `lib/extraction-provider.ts`, and the native-provider registry in `lib/hosts/`; native payloads, path encoding, commands, auth, and recursion guards stay in a host adapter.
- Extractor config resolver is canonical in `lib/` (hooks consume it; `src/` re-exports). Automatic-capture LoA allowlist is `claude-cli` \| `ollama`. Do not parse `config.json` in a second schema.
- Documented DRY exception: small utilities (e.g. bun-path resolution) are intentionally duplicated inside `RecallExtract.ts` / `RecallBatchExtract.ts` so they never reach into `src/`. Do not "DRY this up."
- DB-path resolution is centralized in `lib/db-path.ts` — the CLI and every hook agree through it.
- Identity-path resolution is centralized in `lib/identity-path.ts` — `recall onboard` and the shared session-start assembler agree through it. The global identity root is fixed at `~/.agents/Recall`; do not add env-based or discovered root relocation.
- Session-start L0/L1 assembly lives in `lib/session-start-context.ts` (published caps `MAX_L0_CHARS=1200`, `MAX_L1_CHARS=6000`, `MAX_TOTAL_CHARS=8000`). Claude `RecallStart.ts` is a thin wrapper; `recall start` and Codex host-hook SessionStart call the same assembler. Empty DB / missing identity.md fail-soft to a short degrade line.
- Markdown drop-dir ingest lives in `lib/markdown-drop.ts`. `RecallBatchExtract.ts` scans `MEMORY/*-sessions/` generically; adding a drop-dir host does not mean copying OpenCode/Pi extract+precompact files.
- **An EXPLICIT transaction that reads before it writes must be IMMEDIATE.** SQLite fails a read-to-write upgrade inside a DEFERRED transaction with `SQLITE_BUSY` *instantly*, never consulting `busy_timeout` — so with two hosts extracting into the shared WAL database, the duplicate probe in `lib/sqlite-writers.ts` turned a peer's short transaction into a lost record. Those batches use `insertMany.immediate(...)`. Two shapes need nothing: a transaction whose first statement is a write (`consolidate-core.ts`, `RecallPreCompact.ts`), and a read-then-write pair with NO explicit transaction around it — `writeLoaEntryFromExtraction`'s probe autocommits and releases its read lock before the INSERT takes the write lock with `busy_timeout` honoured. The rule buys lock-wait behavior, NOT atomicity: two concurrent replays of the same extraction can still both pass that LoA probe and insert. Regression: `tests/hooks/sqlite-writers-concurrency.test.ts`.
- Extraction dual-write is REPLAYED (archive crash or partial SQLite failure both leave the conversation retryable), so `dualWriteToSqlite` passes `skipDuplicates` to the plain-INSERT writers in `lib/sqlite-writers.ts`: a row already present for the same session, keyed on (session_id, content), is skipped. Content-scoped, never session-scoped: in-session windows write many different rows under one session_id. The flag is opt-in: the correction writer must keep recording repeated identical corrections.
- `lib/jev.ts` is the canonical Jev scorer. `src/providers/jev.ts` re-exports it. This file does not import `src/`. `dualWriteToSqlite` scores parsed decisions, learnings, and breadcrumbs in one POST before the batch writers, then applies `jevCounts` and `applyChoices`. A missing or blank `JEV_RECALL_KEY` falls back to `$HOME/.env`; missing from both skips the call and sets `jev.skipped`. HTTP failure, timeout, or a bad body writes the original rows and sets `failures.jev`. `drop` omits the row. `demote` sets importance 3. `keep` leaves the writer default. LoA rows and extraction errors are not scored. The request is not inside a SQLite transaction.
- `RecallStart.ts` sweeps expired breadcrumbs together with their embeddings in one immediate transaction and durably invalidates vector state without depending on optional source-delete triggers. That sweep lives in the shared assembler.
- The assembler `fetchLoa` excludes automatic terminal-capture LoA (`tags LIKE 'automatic-capture,%'`) from the L1 pool so their template summaries never take the reserved LoA slots ahead of curated entries; `tableColumns()` reads the column set in one PRAGMA so the importance/tags probes share a single DB open.
- Shebang `#!/usr/bin/env bun`. No build step — editing the canonical file updates the live symlink.
- Claude hook registration (`Stop`, `SessionStart`, `PreCompact`, `PostToolUse`, `UserPromptSubmit`) lives in `~/.claude/settings.json`. Grok capture registration is the single managed JSON file under its user hook directory.

## Work Guidance

- Add a hook helper: create `lib/<name>.ts` (standalone), then add its installed path to `uninstall.sh:RECALL_HOOK_LIB_FILES`; `tests/install/uninstall.test.ts` audits parity with the recursive installer.
- Modify extraction: edit `RecallExtract.ts`; the quality gate is `lib/extraction-quality.ts` (requires SUMMARY + MAIN IDEAS).
- The host-neutral extraction cascade + topic/summary helpers live in `lib/extract-model.ts`; they honor the resolved automatic Extractor. Native providers register through `lib/hosts/index.ts`, with Claude-specific behavior in `lib/hosts/claude/extraction-provider.ts`. Reuse the provider interface; don't call a native model command from generic hook code.
- Mid-session learning loop logic is `lib/insession.ts` (pure/dbPath-injectable: config, cadence, window slice, lock-cooperative extraction). `RecallInSession.ts` is the thin hook wrapper.
- Correction capture (#52) is the pure `lib/correction-detector.ts` (two-pass strong/weak+directive/negative classifier) plus `handleCorrection`/`correctionAllowed`/`readCorrectionsConfig` in `lib/insession.ts`. It writes VERBATIM user text, so it `scrub()`s before `writeLearningsBatch` and rate-limits 1-per-3 prompts via the MONOTONIC `prompts_seen`/`last_correction_turn` columns (never the per-window `turns_seen`, which `resetWindow` zeroes).
- Reuse `lib/extraction-{lock,semaphore,tracker}.ts` for locking/concurrency/dedup state. Both sides of a detached extraction transfer the same reservation to the worker PID before proceeding; only the owner releases it.
- Claude Code project-folder path encoding is `lib/hosts/claude/path-encoding.ts`.

## Verification

- `bun test` — hook tests in `tests/hooks/` (incl. `path-encoding.test.ts`).

## Child DOX Index

No child docs — `lib/` and `lib/hosts/` share these contracts.
