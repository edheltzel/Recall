# TUI JSON contract

`recall-tui` (`hosts/tui`) never opens `recall.db`. It reads through these `--json` commands and writes only through `recall loa write`. This page is the single definition of the shapes; the tests in `tests/commands/loa-json.test.ts` pin them.

Every `--json` command prints exactly one JSON document on stdout. Errors go to stderr with a non-zero exit code (`LoA #N not found` exits 1).

## LoA record

Used by `recall loa list --json` (array) and `recall loa show <id> --json` (object).

| Key | Type |
| --- | --- |
| `id` | number \| null |
| `title` | string |
| `project` | string \| null |
| `parent_loa_id` | number \| null |
| `message_count` | number |
| `message_range_start`, `message_range_end` | number \| null |
| `tags` | string \| null |
| `created_at` | string \| null |
| `body` | string (the extract) |

## `recall loa quote <id> --json`

The LoA record plus `messages_present` (number), `messages_pruned` (number) and `messages`: an array of `{id, role, timestamp, content}`.

## `recall search <query> --json`

An array (empty when nothing matches) of `{table, id, project, created_at, provenance, content}`. `content` is the full text, not the 100-character preview. Only records with every word are returned; the closest-match list that `recall search` prints without `--json` is not included.

## `recall recent decisions|learnings --json`

Arrays (empty when none). Decision: `{id, created_at, project, category, status, confidence, importance, decision, reasoning, alternatives}`. Learning: `{id, created_at, project, category, confidence, importance, tags, problem, solution, prevention}`. Other tables reject `--json` with exit 1.

## `recall stats --json`

One object: `database` (string) plus every numeric count from `recall stats` (`sessions`, `messages`, `loa_entries`, `decisions_active`, ...).

## `recall doctor --json`

`{checks: [{label, status, message}], passing, total, failed, warned}`; `status` is PASS, WARN, FAIL or INFO. Same checks and `--fix` behaviour as the text report.

## Write path

`recall loa write <title> [-p project] [-t tags] --json` calls the fabric Extractor and prints one object: `{written, id, project, message_count}`. `written` is false and `id` is null when there were no new messages. Without `--json` it prints text. Failures exit non-zero with the reason on stderr.
