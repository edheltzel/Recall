# tui: recall-tui terminal UI

> Child DOX. Root `AGENTS.md` carries repo-wide rules; this file owns local detail for `hosts/tui/`.

## Purpose

Optional Go terminal UI (Bubble Tea, Lip Gloss, Bubbles) for browsing LoA entries and writing curated ones. It is a client of the `recall` CLI, not a second data layer. Not part of `packaging/install.sh`; `recall browse` stays the zero-dependency fallback.

## Ownership

- `main.go`: flags, TTY check, locating `recall`, starting the program
- `internal/recall/client.go`: the only place that runs `recall`; typed JSON structs
- `internal/ui/`: models and views (`model.go` routing, `list.go`, `detail.go`, `write.go`, `styles.go`)

## Local Contracts

- Never open `recall.db` and never import or copy schema, redaction, or provenance logic. Read through `recall <cmd> --json`; write only through `recall loa write`.
- JSON shapes are defined once in [`docs/tui-contract.md`](../../docs/tui-contract.md) and enforced by `tests/commands/loa-json.test.ts`. Change a shape there and in the Go structs together.
- Never block in `Update`; every CLI call is a `tea.Cmd`. Curated write asks for confirmation first because it calls the Extractor.
- Colours are `lipgloss.AdaptiveColor` so light and dark terminals both read. The UI must work at 80x24. Terminals that never answer the background-colour query stall the first paint for a few seconds; `RECALL_TUI_THEME=dark|light` skips the query.

## Work Guidance

- Add a screen by adding a message type, a `tea.Cmd` in the model, and a test that drives `Update` directly (see `internal/ui/*_test.go`).
- Client tests use a fake `recall` shell script; no network, no real database.

## Verification

- `cd hosts/tui && gofmt -l . && go vet ./... && go test ./...`
- `bun test tests/commands/loa-json.test.ts`

## Child DOX Index

No child docs.
