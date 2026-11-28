package ui

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/list"

	"github.com/edheltzel/recall/hosts/tui/internal/recall"
)

type item struct{ entry recall.Entry }

func (i item) Title() string {
	return fmt.Sprintf("#%d  %s", i.entry.ID, i.entry.Title)
}

func (i item) Description() string {
	parts := []string{}
	if i.entry.CreatedAt != nil && len(*i.entry.CreatedAt) >= 10 {
		parts = append(parts, (*i.entry.CreatedAt)[:10])
	}
	if i.entry.Project != nil && *i.entry.Project != "" {
		parts = append(parts, *i.entry.Project)
	}
	parts = append(parts, fmt.Sprintf("%d messages", i.entry.MessageCount))
	if i.entry.ParentLoaID != nil {
		parts = append(parts, fmt.Sprintf("continues #%d", *i.entry.ParentLoaID))
	}
	return strings.Join(parts, "  ·  ")
}

func (i item) FilterValue() string {
	project := ""
	if i.entry.Project != nil {
		project = *i.entry.Project
	}
	return i.entry.Title + " " + project
}

func newList() list.Model {
	delegate := list.NewDefaultDelegate()
	delegate.Styles.SelectedTitle = delegate.Styles.SelectedTitle.Foreground(accent).BorderLeftForeground(accent)
	delegate.Styles.SelectedDesc = delegate.Styles.SelectedDesc.Foreground(muted).BorderLeftForeground(accent)
	l := list.New(nil, delegate, 0, 0)
	l.Title = "Library of Alexandria"
	l.Styles.Title = titleStyle.Padding(0)
	l.SetShowHelp(false)
	l.SetShowStatusBar(true)
	l.SetStatusBarItemName("entry", "entries")
	l.DisableQuitKeybindings()
	return l
}

func entriesToItems(entries []recall.Entry) []list.Item {
	items := make([]list.Item, len(entries))
	for i, e := range entries {
		items[i] = item{entry: e}
	}
	return items
}
