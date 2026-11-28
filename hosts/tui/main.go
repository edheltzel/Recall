package main

import (
	"flag"
	"fmt"
	"os"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/mattn/go-isatty"

	"github.com/edheltzel/recall/hosts/tui/internal/recall"
	"github.com/edheltzel/recall/hosts/tui/internal/ui"
)

func main() {
	bin := flag.String("recall", "", "path to the recall CLI (default: RECALL_BIN, then PATH)")
	project := flag.String("project", "", "only show this project")
	limit := flag.Int("limit", 200, "max entries to load")
	flag.Parse()

	switch os.Getenv("RECALL_TUI_THEME") {
	case "dark":
		lipgloss.SetHasDarkBackground(true)
	case "light":
		lipgloss.SetHasDarkBackground(false)
	}

	if !isatty.IsTerminal(os.Stdout.Fd()) {
		fail("recall-tui needs an interactive terminal; use `recall loa list` in scripts")
	}
	client, err := recall.Locate(*bin)
	if err != nil {
		fail(err.Error())
	}
	if err := client.Version(); err != nil {
		fail(err.Error())
	}

	program := tea.NewProgram(ui.New(client, ui.Options{Limit: *limit, Project: *project}), tea.WithAltScreen())
	if _, err := program.Run(); err != nil {
		fail(err.Error())
	}
}

func fail(message string) {
	fmt.Fprintln(os.Stderr, "recall-tui:", message)
	os.Exit(1)
}
