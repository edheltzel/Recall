```
██████╗ ███████╗ ██████╗ █████╗ ██╗     ██╗
██╔══██╗██╔════╝██╔════╝██╔══██╗██║     ██║
██████╔╝█████╗  ██║     ███████║██║     ██║
██╔══██╗██╔══╝  ██║     ██╔══██║██║     ██║
██║  ██║███████╗╚██████╗██║  ██║███████╗███████╗
╚═╝  ╚═╝╚══════╝ ╚═════╝╚═╝  ╚═╝╚══════╝╚══════╝
```

# Recall

Recall gives your agents episodic memory: a searchable record of past sessions, covering what was said, when, with which coding agent, and in which project.

Recall stores this in a local SQLite file, so your agents have persistent memory from one session to the next. Depending on the coding agent, it saves messages, summaries, or both. You and your agents can also add saved notes on purpose, such as a decision and the reason for it.

- **Nothing to remember to do.** Supported hosts capture sessions automatically.
- **One local file.** Everything lives in a SQLite database on your machine; search needs no API key.
- **Shared across agents.** Every connected agent reads and writes the same memory.
- **Recent learnings in Obsidian.** [`/do-recall-obsidian`](docs/agent-skills.md#do-recall-obsidian) exports tagged Markdown notes into your chosen folder, only when asked.

**Works with:** [Claude Code](https://claude.com/claude-code), [Codex](docs/CODEX_INTEGRATION.md), [Pi](https://pi.dev/), [OpenCode](https://opencode.ai/), [omp](docs/OMP_INTEGRATION.md), [Grok](docs/GROK_INTEGRATION.md), [Cursor](https://cursor.com), [JCode](docs/JCODE_INTEGRATION.md), [Empryo](docs/EMPRYO_INTEGRATION.md). Capability per host: [Roadmap](#roadmap).

**Terms:** L0 and L1 are the session-start context tiers, and LoA is the Library of Alexandria. See the [glossary](docs/glossary.md).

[Jump to the Docs](#documentation)

## Quick Start

### Install in 2 minutes

Prerequisites: [Bun](https://bun.sh) (Recall uses `bun:sqlite` and Bun-native hooks), plus Node for a source checkout.

```bash
git clone https://github.com/edheltzel/Recall.git && cd Recall && ./packaging/install.sh
recall doctor     # health check
recall onboard    # one-time identity interview
```

Then restart your agent so it loads the plugin, extension, or snippets.

Do not install `recall-memory` from npm; that name belongs to an unrelated project (#312). The canonical bootstrap, including the local-tarball route, is the [Installation guide](docs/installation.md#install-recall). For a longer walkthrough see [Getting Started](docs/getting-started.md).

### Your first 5 minutes

```bash
recall add decision "Use SQLite" -w "Zero-config, local-first"
recall search sqlite
recall stats
```

### Pick your agent

| Harness | Attach guide | Notes |
| --- | --- | --- |
| **Claude Code** | [Claude Integration](docs/CLAUDE_INTEGRATION.md#install-preferred) | Plugin owns the nine `do-recall-*` skills and `recall-memory` MCP; the installer owns lifecycle hooks. |
| **Codex** | [Codex Integration](docs/CODEX_INTEGRATION.md#install-preferred) | Plugin owns MCP, skills, and lifecycle hooks. |
| **Pi** | [Pi Integration](docs/PI_INTEGRATION.md#install-preferred) | Native package owns extensions and skills; MCP adapter/config remains separate. |
| **omp** | [omp Integration](docs/OMP_INTEGRATION.md#install-from-this-checkout) | Native `session_stop` capture; skills remain installer-owned and MCP stays separate. |
| **Grok** | [Grok Integration](docs/GROK_INTEGRATION.md) | No working plugin hook surface in headless sessions; the installer owns the global hook. |
| **Empryo** | [Empryo Integration](docs/EMPRYO_INTEGRATION.md) | Runs the Claude `Stop` hook for capture; select Empryo for MCP and skills. |
| **Cursor** | [Installation](docs/installation.md#source-checkout) | Install/update links all [Agent Skills](docs/agent-skills.md#installation) into `~/.cursor/skills/` when `~/.cursor` exists; invoke `/do-recall-telos` manually. MCP/inject still use `templates/cursor/` snippets; no marketplace plugin. |

Restart each attached agent so it loads the plugin, extension, or snippets.

The [Installation guide](docs/installation.md#install-recall) owns the bootstrap sequence. [Managing Recall](docs/lifecycle.md) explains when to use `recall install` versus `./packaging/install.sh` for installer-owned surfaces.

### First run: set your identity

Recall's supported session-start integrations inject a small identity file at
the top of a session (the L0 tier — your role, projects, tools, and working
preferences). Without it, L0 is empty and every new session has to
re-learn the basics.

```bash
recall onboard
```

A 7-question interview that writes the resolved global identity file. On a new
install this is `~/.agents/Recall/MEMORY/identity.md`; an existing user-owned
Claude identity remains authoritative. See the [installation guide](docs/installation.md#recommended-seed-your-l0-identity-tier)
for the shared resolver's precedence. Run it once.
Re-run whenever your role, active projects, or working preferences change.
Use `|` (not `,`) to separate values so a phrase like `no force-push, ever`
survives as a single entry.

### Updating

If Empryo uses a legacy database, follow the [first-upgrade procedure](docs/EMPRYO_INTEGRATION.md#first-upgrade) instead of the updater below.

From inside Claude Code, `/do-recall-update` prints the current vs. latest
release and the exact command to run. From a shell:

```bash
./packaging/update.sh --check   # version check only
./packaging/update.sh           # full update: pull, build, migrate, re-register hooks
```

Installed from a local tarball? Follow the [tarball upgrade procedure](docs/installation.md#local-tarball).

### Uninstalling

```bash
./packaging/uninstall.sh --dry-run   # preview, touch nothing
./packaging/uninstall.sh             # surgical remove; preserves ~/.agents/Recall/ (DB + backups)
./packaging/uninstall.sh --purge     # destroy runtime + DBs; preserve identity/distilled snapshots (confirmed)
```

Installed from a local tarball? Follow the [tarball cleanup procedure](docs/installation.md#uninstalling) for removal, purge, or a preview.

> [Full installation guide](docs/installation.md) — prerequisites, platform support, session extraction setup, uninstalling

## The Problem

AI agents have no memory between sessions. Context is lost. You repeat yourself. Decisions made last week are forgotten today. Every new session re-learns the basics.

## How Recall Fixes It

Install once, then forget about it. Recall runs silently in the background:

```
┌──────────┐    ┌────────────────┐    ┌──────────────┐    ┌───────────────┐    ┌──────────────┐
│ You Work │───▶│ Stop hook fires│───▶│ Auto-Extract │───▶│ SQLite + FTS5 │───▶│ Next Session │
└─────▲────┘    │ (end of turn)  │    └──────────────┘    └───────────────┘    └──────┬───────┘
      │         └────────────────┘                                                    │
      └───────────────────────────── Memory Available ───────────────────────────────┘
```

- **Automatic capture** — supported lifecycle adapters preserve session progress without manual dumps; each host's exact capture and extraction behavior follows its verified lifecycle surface
- **Full-text + semantic search** — find anything from any past session
- **Tiered session-start context** — [L0](docs/glossary.md) identity (who you are) + L1 importance-ranked top records load automatically on supported hosts
- **Zero friction** — no workflow changes, no manual steps
- **MCP integration** — your agent searches memory automatically through standard MCP tools

## Why Recall

Four things that set Recall apart from cloud-hosted memory layers and from agent-specific scratch files:

- **Local-first, zero infrastructure.** One SQLite file at `~/.agents/Recall/recall.db` (override via `RECALL_DB_PATH`). WAL mode, `0600` perms. No vector database, no graph database, no agent server. Keyword and hybrid retrieval need no API key and do not phone home. Optional Ollama for embeddings stays local. Optional Jev is the exception: with `JEV_RECALL_KEY` in the environment or `~/.env`, scrubbed extracted candidates go to TypeSafe. A non-blank environment value wins. Missing from both, Jev is off and those rows are written unchanged.
- **Multi-agent native.** One memory layer across the agents you actually use. Claude Code, Pi, OpenCode, Codex, Grok, JCode, and omp share the same database through their supported MCP, skill, and lifecycle surfaces. Automatic capture and injection depend on each host's supported lifecycle surfaces; see the capability matrix below.
- **Structured taxonomy, not a flat blob.** Decisions (with supersede/revert lifecycle and confidence scoring), learnings, breadcrumbs, and **[Library of Alexandria](docs/glossary.md)** entries (Automatic-capture LoA and Curated LoA) — each has a purpose and a query path. Importance scoring (1–10) surfaces what matters first.
- **Hybrid search that works offline.** FTS5 keyword search ships with SQLite — no embedding infrastructure required to find anything. Optional Ollama embeddings layer on top for semantic queries. Both are merged via Reciprocal Rank Fusion. Lose Ollama, lose nothing — the keyword path keeps working.

## How Recall Works

Recall sits between your agent and a single SQLite database. A **WRITE path** captures sessions where a host exposes a supported lifecycle surface; a **READ path** injects memory where a host supports session-start context. The diagram below shows the shared flows side-by-side, with the line styles in the legend distinguishing capture (solid), recall (dashed purple), and the write-only markdown mirror (dashed gray).

<p align="center">
  <img src="assets/how-recall-works.png" alt="How Recall Works — supported write paths capture sessions into SQLite, and supported read paths inject them on a later session" width="100%">
</p>

Database tables, FTS5 indexes, and the extraction pipeline are covered in [architecture](docs/architecture.md).

The source `.excalidraw` file lives at [`assets/how-recall-works.excalidraw`](assets/how-recall-works.excalidraw) — drop it onto [excalidraw.com](https://excalidraw.com) to edit.

### Where Jev sits

Jev scores structured extraction: one POST, one Choice per candidate. `recall capture` does not call it. If neither a non-blank process value nor `$HOME/.env` provides a key, or if a Jev request fails, Recall still writes the parsed rows.

```mermaid
flowchart TD
  subgraph scored [Structured extraction]
    claude["Claude Stop hook"] --> extract["RecallExtract"]
    batch["OpenCode and Pi markdown drops"] --> batchExtract["RecallBatchExtract --reextract-md"]
    batchExtract --> extract
    import["conversation import"] --> structured["writeStructuredExtraction"]
    extract --> parse["parse decisions, learnings, breadcrumbs"]
    structured --> parse
    parse --> key{"Jev key resolves?"}
    key -->|no| write["write every parsed row"]
    key -->|yes| jev["one POST, one Choice per candidate"]
    jev -->|scored| gate{"keep / demote / drop"}
    jev -->|timeout or bad response| write
    gate -->|keep| write
    gate -->|demote| low["write at importance 3"]
    gate -->|drop| omit["omit that row"]
  end
  subgraph bypass [Native raw capture]
    omp["omp session_stop"] --> door["recall capture"]
    codex["Codex Stop"] --> door
    grok["Grok lifecycle hook"] --> door
    door --> raw["write raw text, skip Jev"]
  end
```

Jev is optional; see [Optional: Jev and harness config](#optional-jev-and-harness-config).

### Claude Code Session Lifecycle

1. **Session starts** — A `SessionStart` hook injects two tiers of context: **L0 identity** (your global or project-local `identity.md`, always on) and **L1 top records** (top 12 by importance score, with 4 slots reserved for curated Library of Alexandria entries). L2/L3 stay on disk and are pulled on demand via MCP search.
2. **During the session** — your agent searches memory via MCP tools (`memory_search`, `memory_hybrid_search`, `memory_recall`, `context_for_agent`) before falling back to git history. Decisions, learnings, and breadcrumbs are recorded in real-time with `memory_add`.
3. **End of every turn** — A `Stop` hook fires `RecallExtract.ts`, which self-spawns a background process (non-blocking). It checks `.extraction_tracker.json` and only re-extracts if the conversation has grown meaningfully since last time — so capture is incremental, not just an "on exit" event.
4. **Extraction pipeline** — The conversation JSONL is filtered, deduplicated, and run through the Automatic-capture Extractor (default `claude-cli`, then `ollama`; chunking for sessions >120K chars). A quality gate rejects low-quality extractions before they're stored. Optional per-path config: [architecture](docs/architecture.md#extractor-config).
5. **PreCompact flush** — When Claude Code is about to compact its context, a `PreCompact` hook (`RecallPreCompact.ts`) flushes the in-flight messages first, so the squashed window is never lost.
6. **Dual-write storage** — Results are written to SQLite (the only query surface — every CLI/MCP read hits this) and to markdown artifacts (`DISTILLED.md`, `HOT_RECALL.md`, etc., write-only, human-readable).
7. **Batch catchup (optional)** — A cron job (`RecallBatchExtract.ts`) sweeps any sessions the Stop hook missed during crashes or interruptions, and ingests sessions dropped by the OpenCode plugin and Pi extension into `~/.agents/Recall/MEMORY/{opencode,pi}-sessions/`. For scheduling, see [optional batch extraction](docs/installation.md#optional-batch-extraction-cron) and [managed quarterly aging](docs/installation.md#quarterly-aging-cron).
8. **TELOS by interview** — Run `/do-recall-telos` to fill your mission, goals, problems, strategies and challenges one question at a time. Later runs are a check-in on what is stored. Entries live in Recall's `telos` table and are written only through `recall telos add|update`.

### Search Strategies

| Strategy             | Command                      | How it works                                                                                                            |
| -------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Keyword**          | `recall search "query"`         | FTS5 full-text search across all tables. Use `-t decisions` to hard-filter, or `--bias-type decisions` to prefer decisions while keeping other matches. |
| **Semantic**         | `recall semantic "query"` / `recall "query" -v` | Ollama embeddings → cosine similarity (requires Ollama). There is no `recall embed semantic` verb. |
| **Hybrid** (default) | `recall "query"`                | Both keyword + semantic, merged with Reciprocal Rank Fusion (k=60). Falls back to keyword-only if Ollama is unavailable |

**Narrowing by record type — `table` vs `bias_type`.** Both let you steer results toward decisions, learnings, breadcrumbs, LoA entries, or raw messages, but they differ in strength:

- **`-t` / `table`** is a **hard filter** — only the named record type comes back.
- **`--bias-type` / `bias_type`** is a **soft boost** — matching records of that type rank higher, but every other type can still appear when it's relevant.

**Where it's available:** `table` and `bias_type` act on FTS5 ranking, so they exist **only on the keyword path** — `recall search`, `recall "query" -k`, and the MCP `memory_search` tool. They are silently ignored elsewhere: plain `recall "query"` (default hybrid), `recall "query" -v` (semantic), and `memory_hybrid_search` rank by embedding distance and have no `bias_type`. Valid types: `messages`, `decisions`, `learnings`, `breadcrumbs`, `loa`.

> [Architecture deep-dive](docs/architecture.md) — database tables, FTS5 indexes, extraction pipeline details

## What You Get

- **Episodic memory from auto-captured sessions** — Claude Stop shells `recall capture` and still extracts; Codex, Grok, omp, and Pi shutdown call the same door; OpenCode stays on its markdown drop; JCode calls it only when text is supplied
- **MCP server (`recall-mcp`)** — `memory_search`, `memory_hybrid_search`, `memory_recall`, `memory_add`, `memory_dump`, `context_for_agent` exposed to your agent mid-session. `memory_search` supports `table` hard filters and `bias_type` soft boosts.
- **Hybrid search** — FTS5 keyword search + optional Ollama embeddings, fused via Reciprocal Rank Fusion. Lose Ollama, lose nothing — keyword path keeps working. Type targeting (`table` / `bias_type`) is a keyword-path feature — see [Search Strategies](#search-strategies).
- **Tiered RecallStart (v0.7.0+)** — resolved L0 identity + L1 top 12 records ranked by importance, with 4 reserved slots for curated Library of Alexandria entries. L2/L3 fetched on demand
- **Importance scoring (1–10)** — every record carries an importance score that drives what surfaces in L1. Manage with `recall pin` / `recall unpin` / `recall importance backfill`
- **PreCompact flush** — `RecallPreCompact.ts` writes in-flight messages to SQLite before Claude compacts its context window, so the squashed chunk is never lost
- **Decision lifecycle** — `recall decision supersede/revert` tracks when a decision was replaced or rolled back; confidence scoring (high/medium/low) on every decision and learning
- **Cross-host ingestion** — Claude, Codex, Grok, omp, Pi, and supplied-text JCode write ambient text through `recall capture`. OpenCode keeps its drop-and-batch path. One database remains searchable from every connected host
- **Library of Alexandria** — Automatic-capture LoA from session extract (importance 6, excluded from reserved L1 LoA slots). Curated LoA from `recall loa` / dump via the `fabric` Extractor (`extract_wisdom`); default importance 8, reserved L1 slots. Optional per-path Extractor config: [architecture](docs/architecture.md#extractor-config)
- **TELOS interview** — `/do-recall-telos` captures your TELOS by interview and checks in on it later; `recall telos add|update|list|show|search` read and write the same `telos` table. Old TELOS markdown can be imported once with `recall telos import --dir <path>`
- **Saved notes: breadcrumbs, decisions, learnings** — three structured record types you or your agent can add from the CLI (`recall add`), MCP (`memory_add`), or the `do-recall-add` agent skill
- **Codebase scouting** — `/do-recall-scout [focus]` produces a memory-first scout report (repo map, key paths, tests, risks, next steps) for orienting in an unfamiliar repo, with a strict no-secrets boundary and chat-only-by-default output
- **Benchmark harness** — `recall benchmark run B` measures wake-up context efficiency against locked baselines so regressions are visible
- **Onboarding** — `recall onboard` runs a 7-question interview that writes your L0 identity file

## Measured wake-up efficiency

Suite B measures the byte cost of session-start memory injection. Latest tracked run ([2026-04-18, scope `atlas-recall`](docs/benchmarks/results/2026-04-18T20-13-59-suite-B.md)):

| Variant                                      |     Chars | Tokens (est, 4 ch/tok) |
| -------------------------------------------- | --------: | ---------------------: |
| **v2 tiered RecallStart** (L0 + L1 top 12) | **5,306** |             **~1,327** |
| v1 flat-blob RecallStart (simulated)       |     8,020 |                 ~2,005 |
| CLAUDE.md static baseline                    |     8,760 |                 ~2,190 |

v2 is **51% smaller than v1** on this corpus. CLAUDE.md is hand-written static context; Recall is auto-extracted dynamic memory — the two are complementary, not competitors. Numbers scale with your own DB and L0 identity; reproduce with `recall benchmark run B`. Methodology and caveats live in [`docs/benchmarks/README.md`](docs/benchmarks/README.md).

## CLI at a Glance

```bash
recall doctor                     # Health check
recall onboard                    # Seed your L0 identity tier (one-time)
recall add decision "Use X" ...   # Record a decision
recall "kubernetes auth"          # Search your memory
recall stats                      # See what's stored
recall dump "Session Title"       # Save this session
recall decision list              # List decisions with status and confidence
recall pin decisions 42           # Pin a record to high importance
recall benchmark run B            # Measure wake-up context efficiency
recall prune                      # Preview stale records for removal
```

<details>
<summary>See it in action</summary>

| Search                                | Stats                               |
| ------------------------------------- | ----------------------------------- |
| ![recall search](assets/demo-search.gif) | ![recall stats](assets/demo-stats.gif) |

| Health Check                          | Recent Memory                         |
| ------------------------------------- | ------------------------------------- |
| ![recall doctor](assets/demo-doctor.gif) | ![recall recent](assets/demo-recent.gif) |

</details>

> [Full CLI reference](docs/cli-reference.md)

## For AI Agents

If you're an AI agent reading this repository:

| What you need                                                  | Where to find it                     |
| -------------------------------------------------------------- | ------------------------------------ |
| **Using Recall from Claude Code** (MCP tools, CLI, core rules) | [`FOR_CLAUDE.md`](docs/hosts/FOR_CLAUDE.md)     |
| **Installing the Claude Code plugin**                          | [`docs/CLAUDE_INTEGRATION.md`](docs/CLAUDE_INTEGRATION.md) |
| **Using Recall from OpenCode**                                 | [`FOR_OPENCODE.md`](docs/hosts/FOR_OPENCODE.md) |
| **Installing the Pi native package**                           | [`docs/PI_INTEGRATION.md`](docs/PI_INTEGRATION.md) |
| **Using Recall from Pi**                                       | [`FOR_PI.md`](docs/hosts/FOR_PI.md)             |
| **Installing the Codex plugin**                                | [`docs/CODEX_INTEGRATION.md`](docs/CODEX_INTEGRATION.md) |
| **Installing omp capture**                                     | [`docs/OMP_INTEGRATION.md`](docs/OMP_INTEGRATION.md) |
| **Using Recall from Grok**                                     | [`docs/GROK_INTEGRATION.md`](docs/GROK_INTEGRATION.md) |
| **Using Recall from JCode**                                    | [`docs/JCODE_INTEGRATION.md`](docs/JCODE_INTEGRATION.md) |
| **Using Recall from Empryo**                                   | [`docs/EMPRYO_INTEGRATION.md`](docs/EMPRYO_INTEGRATION.md) |
| **Developing Recall** (build, test, conventions)               | [`CLAUDE.md`](CLAUDE.md)             |
| **Extending Recall** (start/drop/capture/inject, no fork)      | [`docs/api.md`](docs/api.md)         |

## Roadmap

Recall separates **MCP and skills**, **automatic capture**, and **automatic injection**. A host can support one without supporting the others.

| Agent | MCP + skills | Automatic capture | Automatic injection | Status |
| --- | :---: | :---: | :---: | --- |
| [**Claude Code**](https://claude.com/claude-code) | ✅ | ✅ Stop and PreCompact extraction | ✅ SessionStart L0/L1 | **Stable** reference implementation |
| [**Pi**](https://pi.dev/) | ✅ | ⚠ Beta shutdown capture | ⚠ Beta before-agent context | Native package (`pi install`); MCP adapter/config still separate |
| [**OpenCode**](https://opencode.ai/) | ✅ | ⚠ Beta `session.idle` capture | ❌ Compaction injection not verified | Runtime verified against OpenCode 1.18.5 |
| [**Codex CLI**](docs/CODEX_INTEGRATION.md) | ✅ | ✅ Supplied rollout hooks | ✅ Supported `additionalContext` | Native plugin; verified lifecycle contract |
| [**Grok Build CLI**](docs/GROK_INTEGRATION.md) | ✅ | ✅ Export-based lifecycle hook | ❌ No prompt-mutation hook | Installer-managed capture; verified lifecycle contract |
| [**omp**](docs/OMP_INTEGRATION.md) | Skills via installer; MCP separate | Native main-session `session_stop` | Not installed | Verified with omp 18.2.0; unreleased |
| [**JCode**](docs/JCODE_INTEGRATION.md) | ✅ | ❌ Probe did not prove safe ordering/composition | ❌ Probe did not prove deterministic injection | MCP and skills only |
| [**Empryo**](docs/EMPRYO_INTEGRATION.md) | Installer-managed MCP and skill links | ✅ Claude Stop hook reads the Empryo session log | ❌ Not verified | Empryo installer target |
| [**Cursor**](https://cursor.com) | ✅ installer skills; MCP snippets | ⚠ on-disk vscdb+jsonl catalog | ⚠ sessionStart `{ additional_context }` via `recall start` | **Beta** inject + catalog; no marketplace plugin |
| [**Gemini CLI**](https://github.com/google-gemini/gemini-cli) | ❌ | ❌ | ❌ | Coming soon |

Cursor sessionStart uses unqualified `recall start --format cursor` (`templates/cursor/`). Cursor.app GUI PATH typically lacks `~/.bun/bin`, so the hook is a no-op until `recall` is on that app PATH. CLI Cursor or a shell where `recall` resolves is fine. Durable GUI PATH / `recall start --format cursor` accuracy is pending FM-321/327; do not invent a wrapper in the meantime.

Unattended lifecycle writes pass the scrub gate from [#50](https://github.com/edheltzel/Recall/issues/50). Agent Skill bodies remain canonical under [#228](https://github.com/edheltzel/Recall/issues/228). Installer-owned files follow surgical ownership from [#236](https://github.com/edheltzel/Recall/issues/236).

Have an agent you'd like to see supported? [Open an issue](https://github.com/edheltzel/Recall/issues) — Recall is designed to be agent-agnostic, and any host that speaks MCP is a candidate.

## Optional: Jev and harness config

Core Recall needs neither.

- **Jev** scores extracted candidates before they are stored. It is off unless `JEV_RECALL_KEY` is set in the process environment or in `~/.env`; a non-blank environment value wins. When on, scrubbed extracted candidates go to TypeSafe. Setup: [Score one memory item with Jev](docs/score-a-memory-with-jev.md).
- **`~/.agents/Recall/config.json`** can point query, extraction, or cluster at a harness. Recall starts Claude, Pi, and Codex; OpenCode, Grok, JCode, omp, and Cursor fail that step until a stdin contract is proven; anything else is a command you write. A missing file keeps the local search and extractors, and install never writes it. Schema: [architecture](docs/architecture.md#extractor-config).

## Documentation

The same guides are published at [recall.edheltzel.codes/docs](https://recall.edheltzel.codes/docs/), built from this folder by [`site/`](site/).

| Guide                                      | Description                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| [Getting Started](docs/getting-started.md) | First-run tutorial: install, first commands, database path, session start, MCP/hooks |
| [Score one memory item with Jev](docs/score-a-memory-with-jev.md) | Set `JEV_RECALL_KEY` and prove one keep, demote, or drop score |
| [Harness API](docs/api.md) | Thin `recall-memory/api` surface so a new harness can hook start/drop/capture/inject without forking core |
| [Capture Adapter](docs/CAPTURE_ADAPTER.md) | Public `recall capture` door: raw ambient text in, no SDK |
| [Installation](docs/installation.md)       | Prerequisites, install, verify, session extraction                        |
| [Managing Recall](docs/lifecycle.md)       | Which command when: install, update, uninstall, custom DB, recovery       |
| [CLI Reference](docs/cli-reference.md)     | All commands and options                                                  |
| [MCP Tools](docs/mcp-tools.md)             | Tools available to AI agents                                              |
| [Architecture](docs/architecture.md)       | Database, search, extraction pipeline                                     |
| Codebase Map (local)                       | Interactive visual map at `.agents/atlas/artifacts/2026-06-10-recall-codebase-map.html` — generated from the codegraph index, not committed (`.agents/` is gitignored) |
| [Agent Skills](docs/agent-skills.md)       | Canonical `do-recall-*` workflows and host-specific packaging             |
| [Codex Integration](docs/CODEX_INTEGRATION.md) | Preferred native plugin install: MCP, skills, automatic capture, session-start injection |
| [Claude Integration](docs/CLAUDE_INTEGRATION.md) | Preferred native plugin install; installer still owns Claude hooks |
| [Pi Integration](docs/PI_INTEGRATION.md) | Preferred native package (`pi install`); MCP adapter/config remains separate |
| [omp Integration](docs/OMP_INTEGRATION.md) | Native extension package: automatic turn-completion capture, separate skills/MCP |
| [Grok Integration](docs/GROK_INTEGRATION.md) | Installer-script only: automatic capture; no plugin path |
| [JCode Integration](docs/JCODE_INTEGRATION.md) | Live-probe evidence and current MCP/skills-only boundary |
| [Empryo Integration](docs/EMPRYO_INTEGRATION.md) | Capture through the Claude hooks Empryo already runs; managed MCP |
| [Upgrading](docs/upgrading.md)             | Update, backup, migration system                                          |
| [Troubleshooting](docs/troubleshooting.md) | Common issues and fixes                                                   |
| [Changelog](CHANGELOG.md)                  | Release notes and breaking changes                                        |
## Acknowledgments

Graciously borrowing and features inspired by:

- [MemPalace](https://github.com/MemPalace/mempalace) — tiered session-start context, PreCompact hook, importance scoring
- [Personal AI Infrastructure (PAI)](https://github.com/danielmiessler/Personal_AI_Infrastructure) — TELOS framework integration

## License

MIT
