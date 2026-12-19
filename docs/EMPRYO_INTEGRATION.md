# Empryo Integration

[Back to README](../README.md)

[Empryo](https://empryo.com) runs the hooks in Claude Code's settings, so Recall's automatic capture reaches it through the Claude install. Select Empryo during installation to configure its global MCP server and fill gaps in skill discovery. No second hook is installed.

| Surface | How Empryo gets it | Status |
| --- | --- | --- |
| Lifecycle hooks | Empryo runs hooks from `~/.claude/settings.json` ([Empryo hooks](https://empryo.com/docs/tools/hooks#where-hooks-are-read-from)) | Automatic capture shipped |
| `do-recall-*` skills | [Empryo discovery](https://empryo.com/docs/tools/skills#scopes) uses shared or Claude links, with native `~/.empryo/skills/` links for missing skills | Includes Claude plugin mode |
| `recall-memory` MCP | [Global stdio registration](https://empryo.com/docs/tools/mcp) in `~/.empryo/config.json` | Added if absent |
| SessionStart L0/L1 injection | `RecallStart.ts` runs, but Empryo documents `additionalContext` only for tool events | Not verified |

## Install

1. Run [Recall installation](installation.md#install-recall) with `empryo` on PATH or executable at `~/.empryo/bin/empryo`. Interactive installs let you deselect Empryo. Noninteractive installs include detected hosts. A settings directory alone does not select it. Deselecting skips native setup, not inherited Claude hooks.
2. Check `/hooks`, `/skills` and `/mcp` in Empryo. Run `recall doctor` for read-only checks of global setup. Project settings can override it. Session-start memory delivery remains unverified.

Updates refresh enrolled installations only. Recall leaves manual, edited and disabled entries alone. Use `recall uninstall --skip-empryo` to keep native setup; shared hooks still follow Claude removal. Otherwise uninstall removes unchanged managed entries and links.

## First upgrade

If Empryo uses the legacy database, do not start with the old updater. It can move the database before fetching the new code. Stop Recall clients and back up the database and sidecars.

**Local tarball:** Export `RECALL_DB_PATH` to the existing absolute database path before initialization and setup. Follow [Local tarball](installation.md#local-tarball) instead of the source commands below. After `recall init`, run `recall install` in the same shell and select Empryo. Complete the launcher setup below before restarting.

**Source checkout:** For later updates, export the same `RECALL_DB_PATH` in the shell running `recall update`. For the first upgrade, run `git pull --ff-only origin main` from a clean Recall main checkout after the fix is released. Confirm the checkout includes `lib/empryo-mcp.ts` before running the installer. Set `RECALL_DB_PATH` to the existing file for the installer and all clients. For example, if Empryo already uses `~/.claude/memory.db`:

```bash
export RECALL_DB_PATH="$HOME/.claude/memory.db"
test -f "$RECALL_DB_PATH" && test -f lib/empryo-mcp.ts && ./packaging/install.sh
```

Before restarting Empryo, follow [Custom database](#custom-database) to forward the same pinned path to hooks in your launcher. Check the database path in `recall doctor`. The guard checks global settings only. Check project-level Empryo registrations manually before any database move.

**Database moves:** Keep the database in place. Both `recall migrate` and its dry run stop before making changes if Empryo has any global `recall-memory` registration (including manual and disabled entries) or if Recall cannot verify the config. Install and update apply the same check before moving a legacy database. Uninstall cannot combine `--purge` with `--skip-empryo` while the skill receipt exists.

### Manual fallback

If the executable is not detected or you manage MCP yourself:

1. Verify the shared Claude Stop hook in `/hooks`.
2. Add a server only if absent. Empryo accepts an array or a keyed object; this example uses an array:

   ```json
   {
     "mcpServers": [
       {
         "name": "recall-memory",
         "command": "bun",
         "args": ["run", "/Users/you/.bun/bin/recall-mcp"],
         "env": { "RECALL_DB_PATH": "/Users/you/.agents/Recall/recall.db" }
       }
     ]
   }
   ```

   Use your own paths. Run `/mcp` in Empryo to confirm the server connects.

### Custom database

The MCP `env` block applies only to the MCP server. Empryo [filters the environment passed to hooks](https://empryo.com/docs/tools/hooks#how-a-hook-talks-to-empryo), so a custom database also needs explicit forwarding. Before launching Empryo, set the same absolute path as the MCP server and append the variable name to `EMPRYO_HOOK_ENV`:

```bash
export RECALL_DB_PATH="/data/recall.db"
export EMPRYO_HOOK_ENV="${EMPRYO_HOOK_ENV:+$EMPRYO_HOOK_ENV }RECALL_DB_PATH"
empryo
```

Use your existing initialized database. If you use legacy `MEM_DB_PATH` instead, export it and append `MEM_DB_PATH` to `EMPRYO_HOOK_ENV`; `RECALL_DB_PATH` takes precedence when both are set. Whichever launcher starts Empryo, including a desktop host, must supply these variables to its process.

## How capture works

Empryo passes its own session log to the Claude hooks as `transcript_path` (`<project>/.empryo/sessions/<id>/session.jsonl`). That log is not Claude JSONL. `RecallExtract.ts` recognizes the path and hands it to `hooks/lib/hosts/empryo/ambient-capture.ts`, which calls [`recall capture`](CAPTURE_ADAPTER.md) with harness `empryo`.

| Hook event | Captured |
| --- | --- |
| `Stop` | For each tab that finished a turn within 10 minutes of the newest one, that tab's latest completed turn: the visible prompt and the final answer. A turn resent by a later `Stop` is stored once |
| `SessionEnd` | Not registered by the installer. If you add `RecallExtract.ts` under `SessionEnd` yourself: every completed turn, once. When the JSON sent to `recall capture` would pass its 25 MiB cap, the newest turns that fit |
| `PreCompact` | Nothing. The Claude flush is skipped |
| `PostToolUse`, `UserPromptSubmit` | In-session extraction skips the Empryo log. Correction capture still reads the prompt text |

What is left out:

- Tool calls and tool output.
- Prompts Empryo marks hidden, such as agent-to-agent link messages, and the replies to them.
- A turn that has not finished.
- Any log whose `meta` line is not format version 1. A new Empryo log format captures nothing until the adapter learns it.
- Session logs larger than 128 MiB. The adapter skips the whole log.

Recall stores the visible prompt and final answer as separate messages. A verified linked Git worktree keeps its own working directory but uses the main checkout's folder name as its project. For a bare repository, it uses the repository name without a trailing `.git`. When a turn or complete session is replayed after an upgrade, Recall retires an exact match for the old combined message. Unmatched history stays searchable.

After capture, the shared Stop worker redacts recognized credentials in completed visible turns before sending them to the configured Automatic-capture Extractor. The SessionEnd size limit applies. Redaction is pattern-based, so do not paste secrets into a session. The usual minimum length, growth, retry and quality checks apply. Decisions, learnings and breadcrumbs go to SQLite, not Claude's Markdown archive. If extraction fails, the basic summary remains available.

Summary rows are tagged `automatic-capture,empryo`. The Claude Stop hook never falls back to a Claude transcript for an Empryo session, so an Empryo turn cannot trigger extraction of an unrelated Claude session in the same directory.

Several tabs can finish close together, and each `Stop` hook may read the log after all of them landed. Sending every recent tab's latest turn covers that case. A tab with two turns between `Stop` hooks, or one idle more than 10 minutes behind the newest turn, still loses the older turn.

## Prove it

1. In an Empryo session, send a prompt with a unique word made of letters and digits, for example `empryoproof42`, and let the turn finish.
2. Run `recall search "empryoproof42" -t messages` from a shell with the same database setting as MCP and the hooks.

The turn should appear. If it does not, confirm `recall` is on Empryo's hook `PATH` and that `~/.claude/settings.json` still lists `RecallExtract.ts` under `Stop`.

If MCP connects but custom-database capture is missing, check the launch environment and forwarding in [Custom database](#custom-database). Without forwarding, hooks use `~/.agents/Recall/recall.db`, so capture can land in a different database or fail if that database is absent.
