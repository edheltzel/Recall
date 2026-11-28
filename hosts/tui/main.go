package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/edheltzel/Recall/hosts/tui/internal/recall"
	"github.com/edheltzel/Recall/hosts/tui/internal/ui"
	"golang.org/x/term"
)

func main() {
	if !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
		fmt.Fprintln(os.Stderr, "recall-tui needs an interactive terminal")
		os.Exit(1)
	}
	bin := os.Getenv("RECALL_BIN")
	if bin == "" {
		bin = "recall"
	}
	path, err := exec.LookPath(bin)
	if err != nil {
		fmt.Fprintf(os.Stderr, "recall-tui: %q not found on PATH (set RECALL_BIN to override)\n", bin)
		os.Exit(1)
	}
	client := recall.New(path)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	err = client.Check(ctx)
	cancel()
	if err != nil {
		fmt.Fprintf(os.Stderr, "recall-tui: this recall does not support the JSON contract (docs/tui-contract.md): %v\n", err)
		os.Exit(1)
	}
	if _, err := tea.NewProgram(ui.New(client)).Run(); err != nil {
		fmt.Fprintln(os.Stderr, "recall-tui:", err)
		os.Exit(1)
	}
}
