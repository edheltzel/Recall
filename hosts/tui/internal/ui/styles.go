package ui

import "github.com/charmbracelet/lipgloss"

var (
	accent = lipgloss.AdaptiveColor{Light: "#5B3FD4", Dark: "#A78BFA"}
	muted  = lipgloss.AdaptiveColor{Light: "#6B6B76", Dark: "#8B8B98"}
	danger = lipgloss.AdaptiveColor{Light: "#B42318", Dark: "#F97066"}
	good   = lipgloss.AdaptiveColor{Light: "#067647", Dark: "#47CD89"}

	titleStyle  = lipgloss.NewStyle().Bold(true).Foreground(accent)
	mutedStyle  = lipgloss.NewStyle().Foreground(muted)
	errorStyle  = lipgloss.NewStyle().Foreground(danger)
	goodStyle   = lipgloss.NewStyle().Foreground(good)
	labelStyle  = lipgloss.NewStyle().Foreground(muted).Width(10)
	roleStyle   = lipgloss.NewStyle().Bold(true).Foreground(accent)
	headerRule  = lipgloss.NewStyle().Foreground(muted)
	inputBorder = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(accent).Padding(0, 1)
)

func help(pairs ...string) string {
	out := ""
	for i := 0; i+1 < len(pairs); i += 2 {
		if out != "" {
			out += mutedStyle.Render("  ·  ")
		}
		out += lipgloss.NewStyle().Bold(true).Render(pairs[i]) + " " + mutedStyle.Render(pairs[i+1])
	}
	return out
}
