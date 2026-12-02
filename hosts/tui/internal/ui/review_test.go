package ui

import (
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"testing"
)

func TestReviewNarrowConfirmationCannotWrite(t *testing.T) {
	m := loaded()
	m.mode = modeWriteConfirm
	m.title.SetValue("Probe")
	next, _ := m.Update(tea.WindowSizeMsg{Width: 8, Height: 40})
	m = next.(Model)
	out, cmd := m.Update(tea.KeyPressMsg{Code: 'y', Text: "y"})
	if out.(Model).mode == modeWriting && cmd != nil && lipgloss.Width(m.render()) > m.width {
		t.Fatal("writer runs while warning is wider than the terminal")
	}
}
