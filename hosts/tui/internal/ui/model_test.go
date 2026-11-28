package ui

import (
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/edheltzel/recall/hosts/tui/internal/recall"
)

func ready(t *testing.T) Model {
	t.Helper()
	m := New(&recall.Client{Bin: "unused"}, Options{Limit: 10})
	next, _ := m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	m = next.(Model)
	project := "demo"
	date := "2026-01-02T00:00:00Z"
	next, _ = m.Update(listLoaded{entries: []recall.Entry{
		{ID: 2, Title: "Second", Project: &project, CreatedAt: &date, MessageCount: 5},
		{ID: 1, Title: "First", MessageCount: 1},
	}})
	return next.(Model)
}

func TestListRendersEntries(t *testing.T) {
	view := ready(t).View()
	for _, want := range []string{"#2", "Second", "demo", "5 messages", "enter", "filter"} {
		if !strings.Contains(view, want) {
			t.Errorf("list view missing %q:\n%s", want, view)
		}
	}
}

func TestEmptyListShowsHint(t *testing.T) {
	m := New(&recall.Client{Bin: "unused"}, Options{})
	next, _ := m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	next, _ = next.(Model).Update(listLoaded{})
	if !strings.Contains(next.(Model).View(), "No LoA entries yet") {
		t.Fatal("empty state hint missing")
	}
}

func TestOpenDetailAndToggleQuote(t *testing.T) {
	m := ready(t)
	next, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = next.(Model)
	if cmd == nil || !m.loading {
		t.Fatal("enter should start loading the entry")
	}
	next, _ = m.Update(showLoaded{show: recall.Show{Entry: recall.Entry{ID: 2, Title: "Second"}, FabricExtract: "the extract body"}})
	m = next.(Model)
	if m.screen != detailScreen || !strings.Contains(m.View(), "the extract body") {
		t.Fatalf("detail not shown:\n%s", m.View())
	}
	next, cmd = m.Update(tea.KeyMsg{Type: tea.KeyTab})
	m = next.(Model)
	if cmd == nil {
		t.Fatal("tab should fetch the source messages")
	}
	next, _ = m.Update(quoteLoaded{id: 2, quote: recall.Quote{ID: 2, Present: 1, Messages: []recall.Message{{Role: "user", Timestamp: "2026-01-01T10:00:05Z", Content: "hello source"}}}})
	m = next.(Model)
	if !strings.Contains(m.View(), "hello source") || !strings.Contains(m.View(), "USER") {
		t.Fatalf("quote not shown:\n%s", m.View())
	}
	next, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	if next.(Model).screen != listScreen {
		t.Fatal("esc should return to the list")
	}
}

func TestErrorIsShownNotSwallowed(t *testing.T) {
	m := ready(t)
	next, _ := m.Update(showLoaded{err: errString("recall loa show 2: boom")})
	if !strings.Contains(next.(Model).View(), "boom") {
		t.Fatal("error not rendered")
	}
}

func TestNarrowTerminalDoesNotPanic(t *testing.T) {
	m := ready(t)
	next, _ := m.Update(tea.WindowSizeMsg{Width: 20, Height: 6})
	_ = next.(Model).View()
}

type errString string

func (e errString) Error() string { return string(e) }

func TestFilterFooterDoesNotAdvertiseQuit(t *testing.T) {
	m := ready(t)
	next, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'/'}})
	view := next.(Model).View()
	if strings.Contains(view, "quit") || !strings.Contains(view, "apply") {
		t.Fatalf("filter footer wrong:\n%s", view)
	}
}
