package ui

import (
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/edheltzel/Recall/hosts/tui/internal/recall"
)

func sp(s string) *string { return &s }
func ip(i int) *int       { return &i }

func loaded() Model {
	m := New(recall.New("recall"))
	m2, _ := m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	m2, _ = m2.Update(listLoadedMsg{items: []recall.Loa{
		{ID: ip(1), Title: "alpha", Project: sp("a")},
		{ID: ip(2), Title: "beta", Project: sp("b")},
		{ID: ip(3), Title: "gamma", Project: sp("a")},
	}})
	return m2.(Model)
}

func press(m Model, s string) Model {
	var msg tea.Msg
	switch s {
	case "enter":
		msg = tea.KeyPressMsg{Code: tea.KeyEnter}
	default:
		r := []rune(s)
		msg = tea.KeyPressMsg{Code: r[0], Text: s}
	}
	out, _ := m.Update(msg)
	return out.(Model)
}

func TestProjectFacetCycles(t *testing.T) {
	m := loaded()
	if len(m.visible) != 3 {
		t.Fatalf("visible %d", len(m.visible))
	}
	m = press(m, "p")
	if m.project != "a" || len(m.visible) != 2 {
		t.Fatalf("project %q visible %d", m.project, len(m.visible))
	}
	m = press(m, "p")
	m = press(m, "p")
	if m.project != "" || len(m.visible) != 3 {
		t.Fatalf("project %q visible %d", m.project, len(m.visible))
	}
}

func TestCursorBounds(t *testing.T) {
	m := loaded()
	for i := 0; i < 10; i++ {
		m = press(m, "j")
	}
	if m.cursor != 2 {
		t.Fatalf("cursor %d", m.cursor)
	}
	m = press(m, "g")
	if m.cursor != 0 {
		t.Fatalf("cursor %d", m.cursor)
	}
}

func TestWriteRequiresConfirm(t *testing.T) {
	m := loaded()
	m = press(m, "w")
	if m.mode != modeWriteTitle {
		t.Fatalf("mode %v", m.mode)
	}
	for _, r := range "hello" {
		m = press(m, string(r))
	}
	m = press(m, "enter")
	if m.mode != modeWriteConfirm {
		t.Fatalf("mode %v", m.mode)
	}
	m = press(m, "n")
	if m.mode != modeList {
		t.Fatalf("mode %v", m.mode)
	}
}

func TestViewFitsNarrowTerminal(t *testing.T) {
	m := loaded()
	out, _ := m.Update(tea.WindowSizeMsg{Width: 40, Height: 12})
	view := out.(Model).render()
	lines := strings.Split(view, "\n")
	if len(lines) > 12 {
		t.Fatalf("%d lines in 12 rows", len(lines))
	}
}
