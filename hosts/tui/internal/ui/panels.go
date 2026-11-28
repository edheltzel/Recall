package ui

import (
	"context"
	"fmt"
	"sort"
	"strings"

	tea "charm.land/bubbletea/v2"
	"github.com/edheltzel/Recall/hosts/tui/internal/recall"
)

const (
	tabLoa = iota
	tabDecisions
	tabLearnings
	tabStats
	tabDoctor
	tabCount
)

var tabNames = [tabCount]string{"LoA", "Decisions", "Learnings", "Stats", "Doctor"}
var tabShort = [tabCount]string{"LoA", "Dec", "Lrn", "Sta", "Doc"}

type entry struct {
	head, sub, body string
}

type panel struct {
	items   []entry
	cursor  int
	offset  int
	loaded  bool
	loading bool
	err     error
}

type panelLoadedMsg struct {
	tab   int
	items []entry
	err   error
}

func (m Model) loadPanel(tab int) tea.Cmd {
	client := m.client
	return func() tea.Msg {
		ctx := context.Background()
		var items []entry
		var err error
		switch tab {
		case tabDecisions:
			var rows []recall.Decision
			if rows, err = client.Decisions(ctx, listLimit); err == nil {
				for _, d := range rows {
					head := fmt.Sprintf("#%d %s [%s]", derefInt(d.ID), dateOnly(d.CreatedAt), d.Status)
					if p := recall.Str(d.Project); p != "" {
						head += " " + p
					}
					body := d.Decision
					if r := recall.Str(d.Reasoning); r != "" {
						body += "\n\nReasoning\n" + r
					}
					if a := recall.Str(d.Alternates); a != "" {
						body += "\n\nAlternatives\n" + a
					}
					items = append(items, entry{head: head, sub: oneLine(d.Decision), body: body})
				}
			}
		case tabLearnings:
			var rows []recall.Learning
			if rows, err = client.Learnings(ctx, listLimit); err == nil {
				for _, l := range rows {
					head := fmt.Sprintf("#%d %s", derefInt(l.ID), dateOnly(l.CreatedAt))
					if p := recall.Str(l.Project); p != "" {
						head += " [" + p + "]"
					}
					body := l.Problem
					if s := recall.Str(l.Solution); s != "" {
						body += "\n\nSolution\n" + s
					}
					if p := recall.Str(l.Prevention); p != "" {
						body += "\n\nPrevention\n" + p
					}
					items = append(items, entry{head: head, sub: oneLine(l.Problem), body: body})
				}
			}
		case tabStats:
			var stats map[string]any
			if stats, err = client.Stats(ctx); err == nil {
				keys := make([]string, 0, len(stats))
				for k := range stats {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					v := fmt.Sprint(stats[k])
					if f, ok := stats[k].(float64); ok {
						v = fmt.Sprintf("%.0f", f)
					}
					items = append(items, entry{head: k, sub: v, body: k + ": " + v})
				}
			}
		case tabDoctor:
			var h recall.Health
			if h, err = client.Doctor(ctx); err == nil {
				items = append(items, entry{head: fmt.Sprintf("Health %d/%d checks passed", h.Passing, h.Total), body: "Health score"})
				for _, c := range h.Checks {
					items = append(items, entry{head: "[" + c.Status + "] " + c.Label, sub: oneLine(c.Message), body: c.Label + "\n" + c.Status + "\n\n" + c.Message})
				}
			}
		}
		return panelLoadedMsg{tab: tab, items: items, err: err}
	}
}

func derefInt(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

func dateOnly(p *string) string {
	s := recall.Str(p)
	s, _, _ = strings.Cut(s, "T")
	s, _, _ = strings.Cut(s, " ")
	return s
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func (m *Model) switchTab(tab int) tea.Cmd {
	m.tab = (tab + tabCount) % tabCount
	m.status = ""
	if m.tab == tabLoa {
		return nil
	}
	p := &m.panels[m.tab]
	if p.loaded || p.loading {
		return nil
	}
	p.loading = true
	return m.loadPanel(m.tab)
}

func (m *Model) panelMove(delta int) {
	p := &m.panels[m.tab]
	p.cursor = max(0, min(len(p.items)-1, p.cursor+delta))
	rows := m.rows()
	if p.cursor < p.offset {
		p.offset = p.cursor
	}
	if p.cursor >= p.offset+rows {
		p.offset = p.cursor - rows + 1
	}
	p.offset = max(0, p.offset)
}

func (m Model) tabBar() string {
	names := tabNames
	if m.width < 60 {
		names = tabShort
	}
	var parts []string
	for i, n := range names {
		if i == m.tab {
			parts = append(parts, m.th.title.Render("["+n+"]"))
		} else {
			parts = append(parts, m.th.dim.Render(n))
		}
	}
	return strings.Join(parts, " ")
}

func (m Model) renderPanelRows() string {
	p := m.panels[m.tab]
	if p.loading {
		return m.spin.View() + " loading...\n"
	}
	if p.err != nil {
		return m.th.errText.Render(m.clip("recall: "+firstLine(recall.Sanitize(p.err.Error())))) + "\n"
	}
	if len(p.items) == 0 {
		return m.th.dim.Render("Nothing here yet.") + "\n"
	}
	var b strings.Builder
	end := min(len(p.items), p.offset+m.rows())
	for i := p.offset; i < end; i++ {
		e := p.items[i]
		lines := []string{recall.Sanitize(e.head), "  " + recall.Sanitize(e.sub), ""}
		for j, l := range lines {
			if i == p.cursor {
				b.WriteString(m.th.selected.Width(m.width).MaxWidth(m.width).Render(l) + "\n")
			} else if j == 0 {
				b.WriteString(m.th.accent.Render(m.clip(l)) + "\n")
			} else {
				b.WriteString(m.clip(l) + "\n")
			}
		}
	}
	return b.String()
}
