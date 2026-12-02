package ui

import (
	"testing"

	tea "charm.land/bubbletea/v2"
)

func TestReviewNarrowConfirmationCannotWrite(t *testing.T) {
	m := loaded()
	m.mode = modeWriteConfirm
	m.title.SetValue("Probe")
	next, _ := m.Update(tea.WindowSizeMsg{Width: 24, Height: 24})
	m = next.(Model)
	out, cmd := m.Update(tea.KeyPressMsg{Code: 'y', Text: "y"})
	if out.(Model).mode != modeWriting || cmd == nil {
		t.Fatal("full 24x24 confirmation rejected")
	}
	for _, size := range [][2]int{{8, 40}, {24, 3}} {
		sized, _ := m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		blocked := sized.(Model)
		out, cmd = blocked.Update(tea.KeyPressMsg{Code: 'y', Text: "y"})
		if out.(Model).mode == modeWriting || cmd != nil {
			t.Fatalf("%dx%d queued a write", size[0], size[1])
		}
	}
}
