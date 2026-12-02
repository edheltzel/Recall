# hosts/tui — recall-tui (Go)

Optional Bubble Tea terminal UI with LoA, Decisions, Learnings, Stats and Doctor tabs (all read-only; only LoA has a write path). Not part of `packaging/install.sh`; `recall browse` stays the zero-dependency dashboard.

## Local contracts

- Go-only subtree (module `github.com/edheltzel/Recall/hosts/tui`). No TypeScript, no Bun.
- Never opens `recall.db`, never embeds SQL. All reads go through `recall ... --json`; all writes go through `recall loa write`. Schema, redaction, provenance and FTS rules stay in `src/lib/memory.ts` (repo DRY rule).
- `internal/recall/client.go` is the only place that execs `recall`. Shapes are defined once in [`docs/tui-contract.md`](../../docs/tui-contract.md) and pinned by `tests/commands/loa-json.test.ts`; change them together.
- `loa write` calls the fabric Extractor, so the UI asks for confirmation first. Confirmation keys must not write unless the full warning fits both the terminal width and height; `internal/ui/review_test.go` checks narrow panes.
- `RECALL_BIN` overrides the `recall` binary; startup fails with a clear message if the JSON contract is missing.
- Colours come from `lipgloss.LightDark` driven by the terminal background query, so light and dark both read.

## Build and test

```sh
cd hosts/tui && go vet ./... && go test ./... && go build -o recall-tui .
```

`go test` uses a fake `recall` shell script; no database is touched.
