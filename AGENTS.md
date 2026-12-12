# Recall — Persistent Memory for AI Coding Agents

> **Canonical agent guide.** This is the single source of truth for developing Recall, written to the cross-agent [`AGENTS.md`](https://agents.md) standard. `CLAUDE.md` is a symlink to this file so Claude Code loads it automatically — do not duplicate content there. See **Agent Context Files** at the bottom.

## Project Overview

Recall gives AI coding agents persistent memory across sessions. It's a CLI (`recall`), MCP server (`recall-mcp`), and extraction hook system that stores conversations, decisions, learnings, and breadcrumbs in SQLite with FTS5 search. It targets Claude Code first, with OpenCode, Pi, omp, Codex, and Grok as additional lifecycle-supported hosts.

**If you're an AI agent that needs to _use_ Recall** (MCP tools, CLI commands, core rules), read [`docs/hosts/FOR_CLAUDE.md`](docs/hosts/FOR_CLAUDE.md) — it's the guide written specifically for you. This file (`AGENTS.md`) is for _developing_ the Recall codebase.

## Build & Test

```bash
bun install          # Install dependencies
bun run build        # Build with tsup (ESM, replaces node shebang with bun)
bun test             # Run all tests (bun:test)
bun run lint         # TypeScript type checking (tsc --noEmit)
```

## Project Structure

Top-level directories, by purpose (one line each — not a file enumeration):

- `src/` — the `recall` CLI (Commander) + `recall-mcp` MCP server + SQLite data layer + core memory ops
- `hooks/` — self-contained Claude lifecycle hooks + cron jobs, plus the installer-owned Grok hook descriptor
- `tests/` — `bun:test` suite mirroring source areas, plus install-lifecycle tests
- `docs/benchmarks/` — wake-up context-efficiency benchmark harness
- `agent-skills/` — canonical Agent Skills (SKILL.md, one per skill dir) installed to `~/.claude/skills`, `~/.omp/agent/skills`, and `~/.cursor/skills` (only when `~/.cursor` exists), discovered by Pi through the root package manifest, and generated into native host plugin payloads — the single `do-recall-*` command surface (the former `/Recall:*` slash commands, #228)
- `hosts/plugins/` — native host plugin bundles, one per host: Codex in `hosts/plugins/recall/`, Claude Code in `hosts/plugins/recall-claude/`
- `docs/` — user-facing published docs, ADRs, host guides (`docs/hosts/`), and the benchmark harness (`docs/benchmarks/`)
- `lib/` — shared bash for the install / update / uninstall lifecycle scripts, plus the dependency-free `jsonc-mcp.ts` runtime helper they shell out to for JSONC config edits
- `hosts/opencode/` — OpenCode host integration
- `hosts/pi/` — Pi package extensions for native lifecycle capture and memory injection
- `hosts/omp/` — native omp package extension for main-session turn-completion capture; setup and limits in [`docs/OMP_INTEGRATION.md`](docs/OMP_INTEGRATION.md)
- `hosts/jcode/` — supplied-text capture helper only; no hook install and no private-file watcher. Limits in [`docs/JCODE_INTEGRATION.md`](docs/JCODE_INTEGRATION.md)
- `packaging/` — shipped `install.sh`, `update.sh`, and `uninstall.sh`
- `scripts/` — dev / CI helper scripts (version check, e2e)
- `templates/` — install templates (`CLAUDE.md.template`, `mcp.json.template`) plus tiny host-wire snippets under `templates/cursor/`
- `assets/` — README banner + VHS demo tapes / gifs
- `site/` — public website (landing + docs from `docs/`), a static Nimbus/Astro build with its own npm tooling; deployed to https://recall.edheltzel.codes by Cloudflare Pages

Key root files: `AGENTS.md` (canonical guide), `CLAUDE.md` (symlink to it), `CHANGELOG.md`, `CONTEXT.md`, `package.json`, `tsconfig.json`. Host guides live in `docs/hosts/`. Lifecycle scripts live in `packaging/`.

For the **live source tree** (every file, current symbols, callers), use the **codegraph** index (`codegraph_*` MCP tools / `codegraph_explore`) or `fd` — never an enumerated tree that drifts. `docs/architecture.md` is complementary: it documents the installed/runtime layout under `~/.agents/Recall/`, not the source tree.

## Check GitHub Issues Before Planning (MANDATORY)

**Before producing any plan, design, or proposal — and before opening a new issue — search this repo's GitHub issues to confirm the work isn't already tracked.** A bug, enhancement, or feature is often already documented; planning or filing without checking duplicates effort and fragments the record.

- Search open **and** closed issues — a closed issue may carry a prior decision, a rejected approach, or context that reshapes the plan.
- Use `gh` (never the web UI or raw API): `gh issue list --search "<keywords>" --state all`, then `gh issue view <n>` for any near-match.
- If a matching issue exists: extend or reference it rather than starting fresh. Link it in the plan and surface it to the user before proceeding.
- If none exists: proceed, and reference the new issue number once filed.

This applies to every agent and every planning surface (`EnterPlanMode`, design docs, proposals) — no exceptions.

## Plans Directory (MANDATORY)

**All plans, specs, and design documents MUST be stored in `.agents/atlas/` at the project root.** This applies to every agent, skill, plugin, and extension — no exceptions.

- Plan-mode / design plans (e.g. Claude Code `EnterPlanMode`) → `.agents/atlas/plans/`
- Superpowers plugin plans and specs → `.atlas/plans/` and `.agents/atlas/specs/`
- Any skill or extension that generates planning artifacts → `.agents/atlas/plans/`
- Handoff documents → `.agents/atlas/handoffs/`
- Completed plans → `.agents/atlas/plans/archive/`

**Never store plans in `docs/`.** The `docs/` directory is exclusively for user-facing published documentation.

## Scout Artifacts Directory (MANDATORY)

Codebase scout reports (`do-recall-scout`, see `agent-skills/do-recall-scout/SKILL.md`) are **chat-only by default — write nothing to disk.** When a scout report (or any generated agent artifact) is persisted, it MUST be written to `.agents/atlas/artifacts/` — and only there.

- Generated scout reports and agent artifacts → `.agents/atlas/artifacts/`
- This directory is **opt-in**: write to it only when it already exists or the user explicitly asks for a saved report
- File naming: `YYYY-MM-DD-scout-<focus>.md` (kebab-case)
- `.agents/atlas/handoffs/` stays **reserved for session handoff documents** — never write scout artifacts there

**Codebase map:** an interactive visual map of this codebase (topology diagram + module cards, built from the codegraph index) lives at `.agents/atlas/artifacts/2026-06-10-recall-codebase-map.html`. It is a local artifact (`.agents/` is gitignored) — open it in a browser for orientation, and regenerate it after major structural changes rather than hand-editing it.

## Agent skills

### Version control and GitHub

- Use plain `git` for branches, commits, and pushes. Do all work on a feature branch (`type/short-name`), never directly on `main`; stage explicit paths, never the whole tree, because other tabs and agents may share the checkout.
- Use `gh` for GitHub issues, pull requests, reviews, and Actions.
- Use **`Atlas-Key`** to create a GitHub PR only when that account has access to this repository. Otherwise, use an authenticated account that already has access; do not add access just to publish or change another project's active account. Verify the authenticated API login matches the account selected.
- The required reviewer is defined in [`.github/CODEOWNERS`](.github/CODEOWNERS). Request that reviewer on every PR, including automated publishing and drafts; after creation, verify author and reviewer through `gh`. Existing PR authors cannot be changed; do not close/recreate a PR without explicit permission. If the selected author is the only required reviewer, do not create the PR; ask the user to select a different publishing account that already has repository access and is distinct from the required reviewer. Resume only after verifying that account, and never request review from the author.
- Maintainer release exception: `npm run release:{major,minor,patch}` runs the documented one-command release from clean, synchronized `main`. It owns the version commit, annotated tag, atomic push, and GitHub release. Do not use it to publish feature work around the normal PR gate. See [`docs/releasing.md`](docs/releasing.md).
### Issue tracker

Issues and PRDs are tracked in GitHub Issues for `edheltzel/Recall`; use the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The tracker uses colon-namespaced labels — `type:*` (kind), `agent:*` (`ready` / `blocked` / `complete`), `risk:*` (judgement required), `needs:human`, plus `needs-triage` / `needs-info` for intake. Labels carry signal the board `Status` field can't; they never mirror a board column. See `docs/agents/triage-labels.md`.

### Board status

Work is tracked across **per-phase GitHub Project boards** (one board per phase: #15 Phase 0 complete, #16 Phase 1, #17 Phase 2, #18 Phase 3, #19 Phase 4). Each board's `Status` field is the single source of truth for position-in-flow. When a PR opens for an item (or a reviewer is dispatched) move its Status to `In Review`; move to `Done` **only after the PR merges** (Done auto-closes the issue). No labels mirror Status. As of 2026-06-18 every board (#15–#19) carries the full `Todo / In Progress / In Review / Done` lifecycle. Canonical rule, per-board field IDs, and the auto-close caveat: `docs/agents/board-status.md`.

### Domain docs

This is a single-context repo: use root `CONTEXT.md` when present and root `docs/adr/` for architectural decisions. See `docs/agents/domain.md`.

### Worker flow

Workers use coordinator-assigned feature branches and exclusive file ownership. See [`docs/agents/worker-flow.md`](docs/agents/worker-flow.md) for shared-workspace and isolation rules.

## DRY — Single Source of Truth (MANDATORY)

**Don't Repeat Yourself.** Every piece of knowledge — logic, configuration, prompt/workflow text, user-facing copy — must have exactly one authoritative definition. Duplication is treated as a defect, not a style preference.

- **Code**: extract shared logic into one function/module and call it; never copy-paste a block to a second location. If you are about to duplicate more than ~3 lines, factor it out first.
- **Lifecycle scripts**: shared behavior lives in `lib/install-lib.sh` only — never re-implemented across `install.sh` / `update.sh` / `uninstall.sh`.
- **Prompt / guide / workflow text**: when the same workflow must reach multiple guides (`docs/hosts/FOR_CLAUDE.md`, `docs/hosts/FOR_PI.md`, `docs/hosts/FOR_OPENCODE.md`, `hosts/opencode/recall-memory.md`), author the workflow body **once** as a canonical block; each platform guide carries only its platform-specific tool-name mapping plus a reference to that canonical block. Do not hand-copy a full workflow into four files and hope they stay aligned.
- **Host memory bootstraps**: generated `## MEMORY` sections point to the installed `Recall_GUIDE.md` and live MCP schemas; they never copy tool call syntax and carry `<!-- RECALL_MANAGED_MEMORY -->`. `recall_append_memory_section` is the shared separator-safe append path. `recall_memory_section_mutate` is the single Claude/Pi ownership classifier used by install, update, and uninstall: install/update refresh marked sections and migrate only normalized exact matches of complete legacy-generated bodies; uninstall removes those same owned sections. Unmarked customized/external sections survive. The marker explicitly retains Recall ownership even when the body is edited; remove it before taking external ownership. When `~/.claude/rules/memory.md` contains a Recall-specific marker (`Recall_GUIDE.md` or `recall-memory`), that external rule owns the Claude contract and install/update leave `~/.claude/CLAUDE.md` unchanged. An unrelated memory rule does not suppress Recall configuration.
- **Agent context files**: this `AGENTS.md` is canonical; `CLAUDE.md` is a symlink to it. Never replace that symlink with a copy.
- **Tests / docs**: assert or document a fact in one place; cross-reference rather than restate it.

Before adding code or content, search for an existing definition and extend it. Code review **must** reject diffs that introduce copy-paste duplication.

**Documented exception:** the self-contained hooks (`RecallExtract.ts`, `RecallBatchExtract.ts`) intentionally duplicate small utilities (e.g. bun-path resolution) so they never import from `src/` — see the Key Conventions note below. That carve-out is deliberate; do not "DRY it up."

## Key Conventions

- Empryo setup reuses Claude Stop. `lib/empryo-mcp.ts` owns registration and skill receipts; never register a second capture hook.

- **Runtime**: Bun (not Node). Uses `bun:sqlite` directly. Shebangs are `#!/usr/bin/env bun`.
- **npm name**: keep `package.json` private while `recall-memory` belongs to an unrelated registry package (#312). Install from source or a local `npm pack` tarball.
- **Build**: tsup produces ESM. Build script replaces node shebang with bun shebang.
- **Database**: SQLite at `~/.agents/Recall/recall.db` (override via `RECALL_DB_PATH`; legacy `MEM_DB_PATH` still accepted). WAL mode. FTS5 full-text search with sync triggers.
- **Install layout**: Canonical files live under `~/.agents/Recall/` (`shared/hooks/`, `shared/skills/`, `opencode/plugins/`, `grok/hooks/`, `MEMORY/`, `backups/`). That is the only install root: there is no user-facing relocation and no root discovery at runtime (`RECALL_DIR` is the lifecycle scripts' internal variable; its env default exists only so tests and e2e harnesses can sandbox the tree). Claude lifecycle hooks and OpenCode integration receive **per-file symlinks** back to canonicals; when the optional Claude plugin is active, it owns skills + MCP and the installer reconciles the legacy duplicates. Pi loads `pi/*.ts` and the canonical Agent Skills from the root package's native `package.json#pi` manifest; its MCP adapter and `mcp.json` registration remain separate because Pi packages have no MCP resource. Grok receives one managed global lifecycle-hook symlink from `grok/hooks/`; Codex lifecycle hooks stay in its native plugin. The collision rule in `lib/install-lib.sh:recall_link` backs up any existing user file before replacing it with a symlink.
- **Uninstall preservation**: `--purge` snapshots canonical `identity.md` / `DISTILLED.md` with the databases and materializes them into Claude's MEMORY directory when that does not overwrite a foreign file. Installed root hooks and recursive `hooks/lib/` helpers must also appear in the matching `uninstall.sh` inventories; the uninstall test audits both.
- **MCP registration**: User scope in `~/.claude/settings.json` (or `~/.claude.json` if managed by `claude mcp add`) under `mcpServers`. The `env.RECALL_DB_PATH` block is populated by the installer.
- **Hook registration**: Claude events live in `~/.claude/settings.json`; Codex events live in `hosts/plugins/recall/hooks/hooks.json`; Grok capture uses the managed `~/.grok/hooks/RecallLifecycle.json` file.
- **omp capture ownership**: the root `package.json#omp.extensions` loads `hosts/omp/recall.ts` through omp's native plugin manager. Only the awaited main-session `session_stop` event captures; native task/subagent sessions are excluded by omp. The installer still owns skills only. The extension sends ordered branch text to package-local `dist/index.js capture` and does not write SQLite. No duplicate database writer or Pi fallback. It skips `--no-session` chats. Background curation is opt-in (`extractor.curated.auto: true`): only then does a successful capture detach `recall loa omp-end --auto`, when that session's Curated snapshot is missing or behind and no child is already running; fabric failure keeps the basic summary. See [omp integration](docs/OMP_INTEGRATION.md).
- **Hooks are self-contained**: `RecallExtract.ts`, `RecallStart.ts`, etc. are standalone scripts symlinked into `~/.claude/hooks/` from `~/.agents/Recall/shared/hooks/`. They don't import from `src/`. DB-path ownership follows the [source contracts](src/AGENTS.md#local-contracts).
- **omp skill launches**: capture and `recall_dump` keep only the submitted prompt (`details.prompt`) of a user-attributed `skill-prompt` entry. Never store the skill body or skills omp loads itself, and never rebuild a missing prompt from `name`/`args`; capture warns instead, once per session per omp process.
- **Input-scaled SQL bind lists**: any `IN (...)` or multi-row `VALUES` whose placeholder count grows with input MUST chunk through `src/lib/chunk.ts`'s `chunked()` (conservative 500, under SQLite's bind-variable limit) — never bind the whole list at once. Because hooks can't import `src/` (see above), a hook with an input-scaled list inlines a local equivalent. Partly enforced by `tests/lib/chunk-audit.test.ts`, which fails when a new input-scaled placeholder list appears in a file that doesn't already route some query through `chunked()` (and isn't allowlisted fixed-size). The guard is **file-granular**, not per-statement: a file that already calls `chunked()` anywhere is exempt wholesale, so a new un-chunked sibling `IN (...)` added to such a file (e.g. `memory.ts`, `dump.ts`, `aging.ts`, `dedup.ts` — the bulk-SQL files most likely to grow one) is NOT caught. Chunk those by hand and rely on review, not the guard, there.
- **Shell-to-JS safety**: `install.sh` passes variables to `bun -e` via environment variables, never shell interpolation in JS strings.
- **Tests**: `bun:test` (not vitest, despite devDependency). Test files at `tests/**/*.test.ts`.
- **No Fabric dependency**: Fabric is optional. Core functionality works without it.

## Common Tasks

- **Add a CLI command**: Create `src/commands/foo.ts`, wire it in `src/index.ts`
- **Add an MCP tool**: Add handler in `src/mcp-server.ts`
- **Modify extraction**: Automatic-capture LoA cascade in `hooks/lib/extract-model.ts` plus the config resolver in `hooks/lib/`; Curated LoA in `src/commands/loa.ts` via the `src/` re-export. Stop-hook remains `hooks/RecallExtract.ts` (self-contained, no build step).
- **Add a hook helper**: Create `hooks/lib/foo.ts` — kept standalone so hooks don't import from `src/`
- **Edit lifecycle scripts**: `packaging/install.sh`, `packaging/update.sh`, and `packaging/uninstall.sh` share `lib/install-lib.sh` — put shared bash functions there, not duplicated across scripts. Validate each with `bash -n`.
- **Add an Agent Skill**: Create `agent-skills/<name>/SKILL.md` - the install/update/uninstall scripts pick it up automatically (canonical copy under `$RECALL_SHARED_SKILLS_DIR`, per-file symlinks into `~/.claude/skills`, `~/.omp/agent/skills`, and existing `~/.cursor/skills`; Pi discovers it through the root native package manifest). Add its Codex route in `scripts/build-codex-plugin.ts`; explicit-only skills also need its `explicitOnly` metadata map. Add `<name>` to `RECALL_SKILL_NAMES` in `packaging/uninstall.sh`, update package/plugin skill tests and `scripts/e2e-pi-integration.ts`, then regenerate both native plugin bundles with `bun run build:codex-plugin` and `bun run build:claude-plugin` (their tests fail on drift).
- **Update the Claude guide**: Edit `docs/hosts/FOR_CLAUDE.md` (installer copies it to `~/.claude/Recall_GUIDE.md`). Keep `docs/hosts/FOR_OPENCODE.md` and `docs/hosts/FOR_PI.md` in sync if lifecycle commands change.
- **Cut a release**: `npm run release:major`, `release:minor`, or `release:patch` from clean, synchronized `main`. `scripts/release.ts` synchronizes package/plugin versions, changelog, annotated tag, and GitHub release. See `docs/releasing.md` for preflight, dry run, and recovery.

## Agent Context Files

`AGENTS.md` (this file) is the **single source of truth** for agent guidance. To load it, each host points at it its own way:

- **Claude Code** does not read `AGENTS.md` natively — it auto-loads `CLAUDE.md`. So `CLAUDE.md` is a **symlink** to `AGENTS.md` (git mode `120000`): Claude Code opens `CLAUDE.md`, git hands it this file, and only one copy ever exists on disk.
- Other hosts that honor the `AGENTS.md` standard read this file directly.

**Do not run `/init` in this repo.** Claude Code's `/init` regenerates `CLAUDE.md` from scratch, which would replace the symlink with a full duplicate copy and silently reintroduce the drift this layout exists to prevent. If `CLAUDE.md` ever becomes a regular file, restore it with `ln -sf AGENTS.md CLAUDE.md` and move any new guidance into this file.

**Known limitation — checkouts without symlink support.** With `core.symlinks=false` (a common Windows default) git materializes `CLAUDE.md` as a plain file whose entire content is the literal string `AGENTS.md` — and Claude Code would load *that* as the guide, silently and with no error. `tests/commands/scout-workflow.test.ts` asserts both that `CLAUDE.md` is a symlink and that it has not degraded into a literal-path file, so this fails loudly in CI instead of shipping a broken guide. It affects only contributors working on Recall; the `CLAUDE.md` that Recall *installs* for users comes from `templates/CLAUDE.md.template` and is unaffected.


# DOX framework

- DOX is highly performant AGENTS.md hierarchy installed here
- Agent must follow DOX instructions across any edits

## Core Contract

- AGENTS.md files are binding work contracts for their subtrees
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable AGENTS.md plus every parent AGENTS.md above it

For the full editing procedure (read-before-editing, update-after-editing, hierarchy, child-doc shape, style, closeout), see [`docs/agents/dox-framework.md`](docs/agents/dox-framework.md).

## User Preferences

When the user requests a durable behavior change, record it here or in the relevant child AGENTS.md

- **Install is opinionated: `~/.agents/Recall` is the only install root** (Ed, 2026-08-19). Users do not choose a custom or relocated install directory. Do not re-propose relocated-root discovery, default-root locator/symlink machinery, foreign-root activation, or user-facing `RECALL_DIR` relocation; PR #254 was closed after exactly that cascade grew on it (see its closing comment). `RECALL_DB_PATH` (database file location) is a separate, pre-existing override and is unaffected.
- **Graph capabilities: build on CodeGraph, never from scratch** (Ed, 2026-07-13). Any future graph/edge/related-memories feature must be scoped as a Recall↔CodeGraph integration, not a new edge table + traversal engine in `recall.db`. This generalizes the #196→#214 knowledge-graph revert; do not re-propose an in-Recall graph layer. (Recall decision #2892.)
- **Extractor config** (Ed, 2026-08-27, #258): optional `~/.agents/Recall/config.json`; install never writes it. Canonical resolver in `hooks/lib/`; `src/` re-exports. Automatic-capture LoA allowlist `claude-cli` \| `ollama`; Curated LoA allowlist `fabric`. File selects IDs and fallback lists. `RECALL_FABRIC_MODEL` and `Recall_OLLAMA_MODEL` override matching file model fields. `OLLAMA_URL` is the existing shared Ollama endpoint (embeddings and automatic `ollama` Extractor), not a config.json field. Missing file = split defaults. Unparseable JSON fails both paths. An illegal ID fails that path closed. Schema: [`docs/architecture.md`](docs/architecture.md). Terms: [`CONTEXT.md`](CONTEXT.md).
- **omp background curation is off by default** (Ed, 2026-12-29). Never send omp conversations to a model in the background unless `config.json` sets `extractor.curated.auto: true`. The worker rechecks it before every extraction. Explicit `recall loa`, dumps, and other hosts' automatic extraction are unaffected.
- **Ponytail simplification** (Ed, 2026-09-16): apply concrete, verified code simplifications. Do not commit Ponytail benchmark reports or scoreboard artifacts, or treat published benchmark percentages as targets for this repo. Existing Recall benchmarks are separate and stay untouched unless requested.
- **Jev is optional** (Ed, 2026-09-23). Core install, hooks, and ingest must work with no Jev key and no TypeSafe account. When `JEV_RECALL_KEY` is missing or blank in the process environment and absent from `~/.env`, ingest skips scoring and writes candidates unchanged; skipping Jev does not fail ingestion. A non-blank environment value always wins; otherwise Recall reads `JEV_RECALL_KEY` from `$HOME/.env` (Ed, 2026-10-10). Never print or copy the key. (Recall decision #4571.)

- **Auto-merge low-risk PRs** (Ed, 2026-10-11). When Ed calls a PR low risk, or the no-mistakes review rates it low risk, and CI is green, it is not a draft, and nothing blocks it, the agent merges it without asking. Medium or high risk, drafts, and blocked PRs wait for Ed. (Recall decision #4620.)

## Child DOX Index

Child AGENTS.md files own domain-specific local rules. Read the applicable one before editing inside its subtree.

- [`src/AGENTS.md`](src/AGENTS.md) — `recall` CLI (Commander), `recall-mcp` MCP server, SQLite data layer, core memory ops
- [`hooks/AGENTS.md`](hooks/AGENTS.md) — self-contained lifecycle hooks + cron jobs (never import from `src/`)
- [`tests/AGENTS.md`](tests/AGENTS.md) — `bun:test` suite mirroring source areas, plus install-lifecycle tests
- [`docs/benchmarks/AGENTS.md`](docs/benchmarks/AGENTS.md) — wake-up context-efficiency benchmark harness
- [`docs/AGENTS.md`](docs/AGENTS.md) — user-facing published docs, ADRs, agent skill docs (never plans/specs)
- [`agent-skills/AGENTS.md`](agent-skills/AGENTS.md) — `do-recall-*` Agent Skill definitions
- [`hosts/plugins/AGENTS.md`](hosts/plugins/AGENTS.md) — per-host native plugin manifests, MCP registration, and generated skill payloads
- [`hosts/opencode/AGENTS.md`](hosts/opencode/AGENTS.md) — OpenCode adapter plugins, their shared helpers, and the runtime contract they must satisfy
- [`hosts/tui/AGENTS.md`](hosts/tui/AGENTS.md) — optional Go Bubble Tea TUI for LoA; talks to the CLI `--json` contract only, never the database
- [`hosts/jcode/AGENTS.md`](hosts/jcode/AGENTS.md) — Jcode capture helper; supplied text only, no private history
- [`site/AGENTS.md`](site/AGENTS.md) — public website: landing page, build-time docs from `docs/`, isolated npm tooling, Cloudflare Pages

Owned at root (no child doc): `lib/install-lib.sh` and `lib/jsonc-mcp.ts`; `packaging/` lifecycle scripts; `scripts/` (dev/CI helpers + the per-host isolated e2e harnesses); `CONTEXT.md`; and `assets/` (banner + VHS demo tapes/gifs).

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
