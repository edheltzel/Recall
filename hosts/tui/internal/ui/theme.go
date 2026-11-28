package ui

import (
	"charm.land/lipgloss/v2"
)

type theme struct {
	title, dim, selected, accent, errText, ok, bar lipgloss.Style
}

func newTheme(dark bool) theme {
	pick := lipgloss.LightDark(dark)
	return theme{
		title:    lipgloss.NewStyle().Bold(true).Foreground(pick(lipgloss.Color("#5b3fd0"), lipgloss.Color("#b9a6ff"))),
		dim:      lipgloss.NewStyle().Foreground(pick(lipgloss.Color("#6b6b76"), lipgloss.Color("#8d8d99"))),
		selected: lipgloss.NewStyle().Bold(true).Foreground(pick(lipgloss.Color("#111111"), lipgloss.Color("#ffffff"))).Background(pick(lipgloss.Color("#e4defc"), lipgloss.Color("#3a3358"))),
		accent:   lipgloss.NewStyle().Foreground(pick(lipgloss.Color("#0b7a75"), lipgloss.Color("#5fd3cb"))),
		errText:  lipgloss.NewStyle().Foreground(pick(lipgloss.Color("#b3261e"), lipgloss.Color("#ff8a80"))),
		ok:       lipgloss.NewStyle().Foreground(pick(lipgloss.Color("#1b7f3b"), lipgloss.Color("#7be495"))),
		bar:      lipgloss.NewStyle().Foreground(pick(lipgloss.Color("#6b6b76"), lipgloss.Color("#8d8d99"))),
	}
}
