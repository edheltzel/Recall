← [Back to README](../README.md)

# TUI JSON Contract

`recall-tui` (the Go terminal UI in `hosts/tui/`) never opens `recall.db`. It runs the `recall` CLI and reads JSON from stdout. This page is the one definition of those shapes; `tests/commands/loa-json.test.ts` enforces them.

Rules: JSON is one document on stdout, nothing else. Errors go to stderr with exit code 1. Fields are never removed or renamed without a note here; new fields may be added.

## `recall loa list --json [-l <n>] [-p <project>]`

An array, newest first. An empty database returns `[]`.

| Field | Type |
|-------|------|
| `id` | number |
| `title` | string |
| `project` | string or null |
| `created_at` | string (ISO) or null |
| `parent_loa_id` | number or null |
| `message_count` | number |
| `message_range_start`, `message_range_end` | number or null |
| `tags` | string or null |

## `recall loa show <id> --json`

One object with every field above plus `fabric_extract` (string, the LoA body). Unknown id: exit 1.

## `recall loa quote <id> --json`

| Field | Type |
|-------|------|
| `id`, `title`, `created_at` | as above |
| `message_range_start`, `message_range_end` | number or null |
| `expected`, `present`, `pruned` | number (`pruned` = captured messages removed by `recall age`) |
| `messages` | array of `{ id, role, timestamp, content }` |

## Writing

The TUI writes only through `recall loa write <title>` (and `-p`, `--continues`, `--tags`). It never edits records any other way.
