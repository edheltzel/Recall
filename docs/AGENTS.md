# docs — user-facing published documentation

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `docs/`.

## Purpose

User-facing published documentation: installation, CLI / MCP / agent-skill reference, architecture, troubleshooting, releasing/upgrading, host integration guides, ADRs, and agent skill docs.

## Ownership

- Reference & guides — `getting-started.md`, `installation.md`, `score-a-memory-with-jev.md`, `cli-reference.md`, `mcp-tools.md`, `agent-skills.md`, `api.md`, `architecture.md`, `troubleshooting.md`, `releasing.md`, `upgrading.md`, `CAPTURE_ADAPTER.md`, `OPENCODE_INTEGRATION.md`, `PI_INTEGRATION.md`, `CODEX_INTEGRATION.md`, `GROK_INTEGRATION.md`, `JCODE_INTEGRATION.md`, `CLAUDE_INTEGRATION.md`, `OMP_INTEGRATION.md`, `EMPRYO_INTEGRATION.md`
- `adr/` — architectural decision records
- `agents/` — agent skill docs (`issue-tracker.md`, `triage-labels.md`, `board-status.md`, `domain.md`, `worker-flow.md`, `dox-framework.md`)

## Local Contracts

- `docs/` is user-facing published docs, plus two moved trees: `hosts/` (agent guides) and `benchmarks/` (the wake-up harness). NEVER store plans, specs, designs, handoffs, or scout artifacts here — those live under `.agents/atlas/` (see root `AGENTS.md`).
- ADRs are numbered and append-only: change a decision by adding a new `NNNN-*.md`; don't rewrite a past ADR's decision.
- Keep docs in sync with behavior — a command, MCP, or lifecycle change must update the matching reference (`cli-reference`, `mcp-tools`, `agent-skills`, `api`, `installation`, `upgrading`).
- Host integration guides stay aligned with `hosts/FOR_OPENCODE.md` and `hosts/FOR_PI.md`. Ambient capture for Claude, Codex, Pi, Grok, omp, Empryo, and supplied-text JCode is `recall capture` ([CAPTURE_ADAPTER.md](CAPTURE_ADAPTER.md)). Hidden `host-hook` is not that door; Codex SessionStart injection still uses it. OpenCode stays on its markdown drop until the post-v1 adapter. Codex's canonical guide is `CODEX_INTEGRATION.md` because the preferred Codex attach is the native plugin rather than the lifecycle installer. Grok's guide must distinguish installer-owned automatic capture from unsupported automatic injection. JCode's guide records the supplied-text capture helper and the probe limit: no installed hook, no private-file watcher. `EMPRYO_INTEGRATION.md` owns shared Stop capture and background extraction limits. `OMP_INTEGRATION.md` owns native extension setup and capture limits; skills and MCP remain separate.

- `EMPRYO_INTEGRATION.md` owns setup, hook environment forwarding and the distinction between capture and unverified startup injection.
- `CLAUDE_INTEGRATION.md` covers preferred native plugin *install* (skills + MCP) and how it divides ownership with the lifecycle installer (installer: hooks). `hosts/FOR_CLAUDE.md` stays the agent-facing usage guide — keep the split, don't merge them.
- The website (`site/`) publishes the files listed in `site/src/docs.ts` straight from this folder at build time. Each published file keeps exactly one `#` title and relative links to files that exist; renaming or deleting one also updates `site/src/docs.ts` (and `site/public/_redirects` when its URL changes). `cd site && npm run build && npm run check:dist` verifies both.

## Work Guidance

- Start troubleshooting docs from `recall doctor` output. Keep database relocation and rollback guidance in `cli-reference.md#migrate`; link host guides there.
- `cli-reference.md#export-learnings-to-obsidian` owns the windowed Markdown export contract; `agent-skills.md#do-recall-obsidian` documents its explicit-only skill. Published docs are consumed directly by the site.

## Verification

For published pages, see [`site/AGENTS.md` verification](../site/AGENTS.md#verification). Verify other referenced commands and links manually.

## Child DOX Index

- [`benchmarks/AGENTS.md`](benchmarks/AGENTS.md) — wake-up context-efficiency benchmark harness
