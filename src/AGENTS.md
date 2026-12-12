# src — CLI, MCP server, data layer

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `src/`.

## Purpose

TypeScript source for the `recall` CLI (Commander), the `recall-mcp` MCP server, the SQLite data layer, and the core memory operations they share.

## Ownership

- `index.ts` — CLI entry (Commander)
- `api.ts` — public `recall-memory/api` library entry (re-exports start/drop/capture/inject seams)
- `commands/start.ts` — public `recall start` L0/L1 inject renderer
- `mcp-server.ts` — MCP server entry (`@modelcontextprotocol/sdk`)
- `version.ts` — version sourced from `package.json`
- `commands/` — CLI subcommands (`capture.ts` is the public ambient ingress) · `db/` — connection + schema/FTS5 · `lib/` — host-neutral core memory, embeddings, import, project utils, immediate transcript ingest, lifecycle delegation (`lifecycle.ts` → install.sh/update.sh/uninstall.sh), harness seam registry (`harness-seams.ts`) · `hosts/` — native host paths, config schemas, transcript adapters, and native command discovery · `providers/` — external model-provider adapters · `types/` — shared types

Not owned here: lifecycle hooks (`hooks/` — standalone, must NOT import from `src/`) and build output (`dist/`, generated).

## Local Contracts

- Empryo uses name-based MCP lookup, not a static array index. Keep doctor read-only. Block migration at preflight for registered Empryo servers; do not add them to the config writer.

- Runtime is Bun. Use `bun:sqlite` directly; never a Node SQLite driver. Shebang `#!/usr/bin/env bun`.
- Keep `bun:sqlite` and the CLI migration helper’s `bun:ffi` external in tsup; the build step rewrites the `node` shebang to `bun`.
- DB lives at `~/.agents/Recall/recall.db` (override `RECALL_DB_PATH`; legacy `MEM_DB_PATH` accepted). WAL mode. FTS5 with sync triggers — keep table defs and triggers in `db/schema.ts` aligned.
- DB-path resolution lives in `db/connection.ts` for the CLI and `hooks/lib/db-path.ts` for hooks. Import the hook resolver for shared logic; never fork the logic.
- Extractor config is resolved in `hooks/lib/` and re-exported from here. Curated LoA (`loa`, dump extraction, conversation-import extraction) allowlist is `fabric` only. Do not parse `config.json` a second time.
- Identity-path resolution is shared with hooks via `hooks/lib/identity-path.ts`; onboarding consumes that resolver instead of owning parallel path logic. The only install root is `~/.agents/Recall`; never add user-facing or discovered install-root relocation (no `RECALL_DIR` honoring in TypeScript, no guide-link or marker-file root discovery).
- Recall-owned mutable state and logs resolve through `lib/runtime-paths.ts` (`RECALL_HOME`, default `~/.agents/Recall`) — never place generic runtime state under a native host's config directory.
- Native host paths, transcript formats, config ownership, command lookup, and authentication assumptions belong under `hosts/`; host-neutral commands and MCP handlers depend on their interfaces rather than branching on host details.
- Cursor capture is an on-disk catalog parser (`hosts/cursor-capture.ts`) of `state.vscdb` + CLI JSONL + fail-soft `~/.cursor/chats/<md5(cwd)>/` blobs. It does not join `recall host-hook`, `host-ingest`, or `LifecycleHost`, and does not dump transcript bodies into query.
- Cursor inject (`hosts/cursor-inject.ts`) is sessionStart `{ additional_context }` via hooks.json + MCP (`recall-mcp`) + a rule, calling `recall start --format cursor`. Snippets live under `templates/cursor/`. Do not ship a Cursor marketplace plugin. Cursor.app GUI PATH typically lacks `~/.bun/bin`, so sessionStart is a no-op until `recall` is on that app PATH; durable PATH accuracy is pending FM-321/327 — do not add a `~/.cursor/hooks` wrapper or a machine-specific prefix.
- Public harness extension surface is `src/api.ts` (`recall-memory/api`) plus `lib/harness-seams.ts`. Register hooks are in-process (`registerStartFormat`, `registerSessionSource`). Drop-dir hosts extend via `MEMORY/<host>-sessions/`, not a registry. Do not add a `HostDescriptor` or Cursor `host-hook` glue. Published types are `src/api.public.d.ts` (copied to `dist/api.d.ts`) because `tsup --dts` cannot follow the existing `src/` → `hooks/` imports without widening `rootDir`.
- Markdown drop-dir ingest is shared (`hosts/markdown-session-source.ts` + `hooks/lib/markdown-drop.ts`). Do not add a drop-dir branch to `lib/host-ingest.ts`.
- Supported native lifecycle transcripts enter SQLite only through `lib/host-ingest.ts`, which owns scrub, source/project attribution, native session IDs, persistent dedup keys, watermarks, bounded shadow generations outside live messages/FTS, checkpoint-CAS pointer activation through `published_messages`, delta-only FTS publication with project-scoped typed readiness and bounded independent repair, retention-aware exact terminal lineage with immutable resume cursors, prune-preserving replace-on-resume finalization, and current-publication semantic filtering with version-matched embedding invalidation and atomically dirtied vector caches. Thin, bounded-stream host payload routing belongs in `commands/host-hook.ts`. Public ambient adapters call `recall capture` (`commands/capture.ts`) with raw text; that command decodes Empryo turn boundaries when supplied (never infer roles from quoted text), otherwise builds a text-only `HostTranscript` (`source` is the harness id) and calls the same ingest path. For Empryo, a replaced flattened message retains its ID and key with null role and content so search can remove it without counting it as pruned history. Do not advertise hidden `host-hook` as the community API.
- omp `session_stop` sends ordered branch text through `recall capture` from `omp/recall.ts` (`turn_end`). Hidden `host-hook omp` still validates full active-branch input in `hosts/omp-lifecycle.ts`. omp and Grok use source-position visibility; keep generation ordering, FTS, LoA lineage, embedding filters, and upgrade DDL aligned when changing reconciliation.
- Database moves use `lib/rename-exclusive.ts` in both directions. Never fall back to replacing a destination. Check host-specific requirements through `NativeHostAdapter.migrationBlocker` before staging.
- Lifecycle-aware prune mutations fail closed with retryable readiness when lifecycle schema objects are unavailable.
- Automatic terminal capture must not degrade curated memory quality: its LoA rows (`tags` `automatic-capture,<source>`) insert **below** the curated tier at importance 6 in `lib/host-ingest.ts`. Codex drops host-injected user turns (prefixes `# AGENTS.md instructions for `, `<environment_context>`, `<user_instructions>`) in both `hosts/codex-lifecycle.ts` and the plugin capture adapter, so those instruction blocks never become verbatim memory. The typed prompt survives as its own turn.
- External text-generation commands belong behind `providers/text-generation.ts`; callers must not shell a native model CLI directly.
- `providers/jev.ts` re-exports the canonical scorer in `hooks/lib/jev.ts`. `scoreCandidate` is the CLI singular Choice adapter (`recall jev`): one `keep` / `demote` / `drop` decision, no database write. A missing key, after the `$HOME/.env` fallback, on a terminal prompts for one run and shows `https://console.typesafe.ai/keys`; it does not save or print the key. A non-interactive run exits 1. Extraction writers call `scoreCandidates`, `jevCounts`, and `applyChoices` from that same module. Hooks never import `src/` and never prompt.
- All project-path handling goes through `lib/project.ts` (`validateDirPath` injection guard) — never assemble project paths ad hoc.
- Explicit add paths (`recall add` CLI + `memory_add` MCP) redact secrets at the choke point: `addDecision`/`addLearning`/`addBreadcrumb` in `lib/memory.ts` `scrub()` every free-text field before insert and report redacted kinds via the optional `redactionsOut` arg. A new explicit write path must route through these — never INSERT user free-text directly.
- `recall repair --execute` may delete derived orphan embeddings and synchronize the vector index; repairable cleanup check failures remain retryable non-success results, while source-record and lineage invariant findings remain report-only. Route embedding cleanup through `lib/embedding-store.ts` so canonical rows and vector readiness change transactionally.

- `recall learnings export` is manual-only and requires a recent `--since` window. Shared output-folder helpers live in `lib/output-dir.ts` (`getLearningsOutputDir`, `setLearningsOutputDir`); the database `settings.learnings_output_dir` value is the exact absolute folder, never a config.json field or a Recall child directory.

## Work Guidance

- Add a CLI subcommand: create `commands/<name>.ts`, then wire it into `index.ts`.
- Add an MCP tool: add a handler in `mcp-server.ts`.
- Extend core memory ops (search/add/import) in `lib/memory.ts` — don't duplicate them in a command.
- Add ambient capture through `commands/capture.ts`, not `host-hook`. Hidden `host-hook` is deprecated for ambient writes and remains for Codex SessionStart injection. Cursor is not a lifecycle host: capture is the on-disk catalog, inject is `recall start`.
- Add a drop-dir or snippet harness through `recall-memory/api` (`docs/api.md`) rather than forking core.

## Verification

- `bun run lint` (tsc --noEmit) and `bun test`.

## Child DOX Index

No child docs — `commands/`, `db/`, `lib/`, `types/` share these contracts; the add-command / add-tool patterns above cover them.
