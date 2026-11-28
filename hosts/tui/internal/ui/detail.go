package ui

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"

	"github.com/edheltzel/recall/hosts/tui/internal/recall"
)

func wrap(text string, width int) string {
	if width < 20 {
		width = 20
	}
	return lipgloss.NewStyle().Width(width).Render(text)
}

func renderShow(s recall.Show, width int) string {
	var b strings.Builder
	field := func(label, value string) {
		b.WriteString(labelStyle.Render(label) + value + "\n")
	}
	field("ID", fmt.Sprintf("#%d", s.ID))
	field("Title", s.Title)
	if s.CreatedAt != nil {
		field("Created", *s.CreatedAt)
	}
	if s.Project != nil {
		field("Project", *s.Project)
	}
	field("Messages", fmt.Sprintf("%d", s.MessageCount))
	if s.ParentLoaID != nil {
		field("Continues", fmt.Sprintf("#%d", *s.ParentLoaID))
	}
	if s.Tags != nil && *s.Tags != "" {
		field("Tags", *s.Tags)
	}
	b.WriteString("\n" + headerRule.Render(strings.Repeat("─", max(width, 20))) + "\n\n")
	b.WriteString(wrap(s.FabricExtract, width))
	return b.String()
}

func renderQuote(q recall.Quote, width int) string {
	var b strings.Builder
	count := fmt.Sprintf("%d messages", q.Present)
	if q.Pruned > 0 {
		count = fmt.Sprintf("%d of %d messages present (%d pruned by age)", q.Present, q.Expected, q.Pruned)
	}
	b.WriteString(mutedStyle.Render(count) + "\n\n")
	if len(q.Messages) == 0 {
		b.WriteString(mutedStyle.Render("No source messages left; the extract holds the summary."))
		return b.String()
	}
	for _, m := range q.Messages {
		when := ""
		if len(m.Timestamp) >= 19 {
			when = " " + m.Timestamp[11:19]
		}
		b.WriteString(roleStyle.Render(strings.ToUpper(m.Role)) + mutedStyle.Render(when) + "\n")
		b.WriteString(wrap(m.Content, width) + "\n\n")
	}
	return b.String()
}
