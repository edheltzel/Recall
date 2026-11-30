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

func TestTabsSwitchAndLoadPanels(t *testing.T) {
	m := loaded()
	out, cmd := m.Update(tea.KeyPressMsg{Code: '2', Text: "2"})
	m = out.(Model)
	if m.tab != tabDecisions || cmd == nil || !m.panels[tabDecisions].loading {
		t.Fatalf("tab %d cmd %v", m.tab, cmd)
	}
	out, _ = m.Update(panelLoadedMsg{tab: tabDecisions, items: []entry{{head: "#1", sub: "s", body: "full body"}}})
	m = out.(Model)
	m = press(m, "enter")
	if m.mode != modeDetail || !m.detail.plain || !strings.Contains(m.render(), "full body") {
		t.Fatalf("mode %v\n%s", m.mode, m.render())
	}
	m = press(m, "q")
	if m.mode != modeList || m.tab != tabDecisions {
		t.Fatalf("mode %v tab %d", m.mode, m.tab)
	}
	out, _ = m.Update(tea.KeyPressMsg{Code: tea.KeyTab})
	if out.(Model).tab != tabLearnings {
		t.Fatalf("tab %d", out.(Model).tab)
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

func TestEmptyListNavigationNeverGoesNegative(t *testing.T) {
	m := New(recall.New("recall"))
	for _, k := range []string{"j", "k", "G", "g", "enter"} {
		m = press(m, k)
		if m.cursor < 0 {
			t.Fatalf("cursor %d after %q", m.cursor, k)
		}
	}
	m2, _ := m.Update(listLoadedMsg{items: []recall.Loa{{ID: ip(1), Title: "a"}}})
	m = press(m2.(Model), "enter")
	if m.mode != modeDetail {
		t.Fatalf("mode %v", m.mode)
	}
}

const longTitle = "a long title for the curated entry written at the end of the week"

func TestWriteConfirmNamesEveryProject(t *testing.T) {
	m := loaded()
	m = press(m, "p")
	m = press(m, "w")
	for _, r := range longTitle {
		m = press(m, string(r))
	}
	m = press(m, "enter")
	for _, w := range []int{40, 80} {
		next, _ := m.Update(tea.WindowSizeMsg{Width: w, Height: 24})
		view := strings.Join(strings.Fields(recall.Sanitize(next.(Model).render())), " ")
		for _, want := range []string{"from every project, to fabric", "Title: " + longTitle, "Filed under: a", "y/enter write"} {
			if !strings.Contains(view, want) {
				t.Fatalf("width %d: confirm hides %q:\n%s", w, want, view)
			}
		}
	}
}

func TestTinyTerminalNeverWritesWithoutTheWarning(t *testing.T) {
	m := loaded()
	m = press(m, "p")
	m = press(m, "w")
	for _, r := range strings.Repeat("long title ", 100) {
		m = press(m, string(r))
	}
	m = press(m, "enter")
	for _, size := range [][2]int{{40, 3}, {8, 24}, {29, 40}, {40, 24}} {
		next, _ := m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		mm := next.(Model)
		view := mm.render()
		if lines := strings.Count(view, "\n") + 1; lines > size[1] {
			t.Fatalf("%dx%d: %d lines overflow", size[0], size[1], lines)
		}
		flat := strings.Join(strings.Fields(recall.Sanitize(view)), " ")
		shown := strings.Contains(flat, "from every project, to fabric") && strings.Contains(flat, "Filed under: a") && strings.Contains(flat, "y/enter write")
		out, cmd := mm.Update(tea.KeyPressMsg{Code: 'y', Text: "y"})
		wrote := out.(Model).mode == modeWriting && cmd != nil
		if wrote != shown {
			t.Fatalf("%dx%d: wrote=%v but warning shown=%v:\n%s", size[0], size[1], wrote, shown, flat)
		}
		if size == [2]int{40, 24} && !wrote {
			t.Fatalf("40x24 should fit the warning with a capped title:\n%s", flat)
		}
	}
}

func TestWriteReportsItsOwnOutcome(t *testing.T) {
	m := loaded()
	next, cmd := m.Update(writeDoneMsg{res: recall.WriteResult{Written: false}})
	m = next.(Model)
	if !strings.Contains(m.status, "Nothing written") || cmd != nil {
		t.Fatalf("status %q", m.status)
	}
	grown := append([]recall.Loa{{ID: ip(9), Title: "from another process"}}, m.all...)
	next, _ = m.Update(listLoadedMsg{items: grown})
	if got := next.(Model).status; !strings.Contains(got, "Nothing written") {
		t.Fatalf("another process's entry was claimed: %q", got)
	}

	next, cmd = m.Update(writeDoneMsg{res: recall.WriteResult{Written: true, ID: ip(12)}})
	if got := next.(Model).status; got != "LoA #12 written" || cmd == nil {
		t.Fatalf("status %q", got)
	}
}

func TestProjectsThatOnlyDifferInControlCharsStayDistinct(t *testing.T) {
	m := New(recall.New("recall"))
	next, _ := m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	next, _ = next.Update(listLoadedMsg{items: []recall.Loa{
		{ID: ip(1), Title: "one", Project: sp("team")},
		{ID: ip(2), Title: "two", Project: sp("team")},
	}})
	m = next.(Model)
	if got := m.projects(); len(got) != 2 {
		t.Fatalf("projects %q", got)
	}
	for m.project != "team" {
		m = press(m, "p")
	}
	if len(m.visible) != 1 || m.visible[0].Title != "two" {
		t.Fatalf("visible %+v", m.visible)
	}
	if view := m.render(); !strings.Contains(view, "[te\\ram]") || strings.Contains(view, "\r") {
		t.Fatalf("project not shown distinctly: %q", view)
	}
}

func TestHostileStoredTextNeverReachesTheTerminal(t *testing.T) {
	evil := "T\x1b]52;c;ZXZpbA==\x07\x1b[2J\rX"
	m := New(recall.New("recall"))
	next, _ := m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	next, _ = next.Update(listLoadedMsg{items: []recall.Loa{
		{ID: ip(1), Title: evil, Project: sp("p" + evil), Body: evil},
		{ID: ip(2), Title: "second"},
	}})
	m = next.(Model)
	check := func(label, view string) {
		t.Helper()
		for _, bad := range []string{"\x1b]52;c;", "\x1b[2J", "\x07", "\r"} {
			if strings.Contains(view, bad) {
				t.Fatalf("%s leaks %q: %q", label, bad, view)
			}
		}
		if !strings.Contains(view, "\n") {
			t.Fatalf("%s lost its line breaks", label)
		}
	}
	check("list", m.render())

	m.status, m.statusIs = "failed "+evil, true
	check("status", m.footer()+"\n")

	next, _ = m.Update(detailLoadedMsg{id: 1, quote: recall.Quote{Loa: recall.Loa{Title: evil, Body: evil + "\nsecond line"}}})
	m = next.(Model)
	m.detail = newDetail(1)
	m.detail.resize(80, 20)
	m.detail.set(recall.Quote{Loa: recall.Loa{Title: evil, Body: evil + "\nsecond line"}, Messages: []recall.Message{{Role: "user", Timestamp: "2026-01-01T00:00:00Z", Content: evil + "\nmsg"}}})
	m.mode = modeDetail
	check("detail extract", m.render())
	if !strings.Contains(m.render(), "second line") {
		t.Fatal("line breaks in the body were lost")
	}
	m.detail.toggle()
	check("detail quote", m.render())
}
