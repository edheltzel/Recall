# tests — automated test suite

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `tests/`.

## Purpose

Automated coverage for the CLI, MCP server, hooks, data layer, libraries, install lifecycle, and benchmarks.

## Ownership

`tests/**` mirroring the source areas — `commands/`, `db/`, `hooks/`, `hosts/`, `lib/`, `plugins/`, `integration/`, `docs/benchmarks/`, `install/` — plus `fixtures/` (static fixtures, incl. extraction samples) and the shared harness `helpers/setup.ts`. Also `api.test.ts` (`recall-memory/api`), `mcp-server.test.ts`, `version.test.ts`.

## Local Contracts

- Empryo lifecycle tests require isolated homes and a stub CLI. Test Stop against the real capture command with an absolute command fixture and no fallback in `hooks/empryo-capture.test.ts`. Wait for the worker lock to clear before teardown. Cover legacy-to-native replay and linked worktrees with both bare and non-bare repositories. The packed MCP / Stop proof does not establish SessionStart delivery.

- Runner is `bun:test` — NOT vitest, despite the devDependency. Import from `bun:test`.
- Test files are `tests/**/*.test.ts`.
- Reuse `fixtures/` rather than inlining large fixtures; use `helpers/setup.ts` for harness setup.
- `install/` tests exercise `install.sh` / `update.sh` / `uninstall.sh` - keep them current when those scripts change. `skills.test.ts` and `update.test.ts` cover Cursor's existing-home gate, canonical skill parity, collision backups, and managed-only uninstall.
- Any end-to-end test that can open SQLite must set its own disposable `RECALL_DB_PATH` and `RECALL_HOME`, state those paths before writes, and prove the production database was not changed.
- **A test that claims to exercise concurrency must contend across PROCESSES.** The SQLite writers are synchronous, so `Promise.all` over two of them just runs them back to back and passes on code that loses records. Model contention on `peerHoldingWriteLock` in `hooks/sqlite-writers-concurrency.test.ts`, and prove the new test fails against the unfixed code before trusting it.
- Assert ordering, not elapsed wall-clock. A `toBeGreaterThan(<ms>)` floor is a flake on a loaded runner; have the peer stamp a timestamp while it still holds the resource and assert a happens-before against that.
- Search regression tests compare the public `search()` result with one independent reference (the `published_messages` view) or explicit expected rows. They do not reimplement the production search path. Query-plan assertions belong in the required suite; wall-clock search timings belong in benchmark Suite F.
- For live install, update or link checks, isolate `HOME`, `BUN_INSTALL`, `BUN_INSTALL_GLOBAL_DIR`, `BUN_INSTALL_BIN` and `NPM_CONFIG_PREFIX` in the same disposable tree. Never link a test checkout into the account registry.
- A test that shells out to a lifecycle script must shadow every host CLI that script may invoke (`pi`, `bun unlink`, `npm`) with a stub on `PATH`. Otherwise the test inherits whatever the developer has installed — `pi remove` costs ~10s on a machine with Pi, and nothing at all on CI, so the same test is fast, slow, or over bun's 5s default depending on the host. See `stubPiOnPath` in `install/uninstall.test.ts`. Give any hook that must run a genuinely slow command (`bun run build`, `npm pack`) an explicit timeout argument instead of the 5s default.

## Work Guidance

- Mirror the source layout: a test for `src/commands/foo.ts` goes in `tests/commands/`; a hook test in `tests/hooks/`. `tests/commands/capture.test.ts` covers the public `recall capture` door against disposable `RECALL_DB_PATH` / `RECALL_HOME`.
- `commands/learnings-export.test.ts` exercises windowed exports through the CLI with disposable database/home paths, destination persistence, symlink refusal, dry runs, stable notes, and settings migration.
- Extractor config (#258): one behavior seam per runner — automatic cascade wiring, curated LoA/dump wiring. Resolver tests cover malformed JSON, allowlists, and `RECALL_FABRIC_MODEL` / `Recall_OLLAMA_MODEL` precedence. `OLLAMA_URL` is the shared Ollama endpoint, not an Extractor-config field. Inject fake backends; do not require live Claude CLI, Ollama, or Fabric.
- `scripts/e2e-codex-plugin.ts` owns isolated current-CLI verification for the native Codex marketplace, all MCP tools, five lifecycle hooks, session-start context, immediate rows, deduplication, extraction, and cleanup.
- `scripts/e2e-claude-plugin.ts` does the same for Claude, and additionally seeds a legacy lifecycle install to prove the migration removes the duplicate skill symlinks and MCP registration idempotently. It must isolate the Claude home too (`HOME` + `CLAUDE_DIR`), not just the database, and assert both were left unchanged.
- `scripts/e2e-pi-integration.ts` owns the isolated current-CLI verification for Pi's separate package, MCP adapter/config, lifecycle capture, and all skills and tools.
- `scripts/e2e-omp.ts` exercises native omp plugin link/uninstall and real `session_stop` capture with a localhost model fixture and disposable HOME/Recall database. It uses the packaged CLI throughout, asserts exact ordered message contents and stable identities on resume, and requires a completed post-uninstall assistant turn before checking an unchanged capture snapshot. It supplies no live model credentials and checks metadata for selected default production paths; the precise coverage limits live in `docs/OMP_INTEGRATION.md`.
- `scripts/e2e-grok-lifecycle.ts` owns isolated current-CLI verification for the installer-managed global Grok hook, headless export capture, immediate rows, deduplication, and surgical cleanup. It must not claim session-start injection.
- OpenCode is split across two scripts on purpose. `scripts/e2e-opencode.ts` owns the pipeline (export → drop → `RecallBatchExtract` → search, plus retry, concurrent writers, installer/uninstall JSONC); it imports the adapter and supplies its own `$` and event payload, so it can never prove what the host actually does. `scripts/e2e-opencode-runtime.ts` owns the live-server contract — plugin discovery from the installed path, zero plugin load errors, OpenCode's own `session.idle` emission and frequency, and multi-turn drop completeness. Put host-behaviour claims in the runtime script; a claim the pipeline script cannot support does not belong in it.

## Verification

- `bun test` runs the whole suite; `bun run lint` for types.

## Child DOX Index

No child docs — subfolders mirror source areas and share these contracts.
