package ui

import (
	"errors"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
)

func press(m Model, msg tea.KeyMsg) (Model, tea.Cmd) {
	next, cmd := m.Update(msg)
	return next.(Model), cmd
}

func typeText(m Model, text string) Model {
	for _, r := range text {
		m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{r}})
	}
	return m
}

func TestWriteFlowConfirmsBeforeRunning(t *testing.T) {
	m := ready(t)
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'n'}})
	if m.write.step != writeInput || !strings.Contains(m.View(), "New curated LoA") {
		t.Fatalf("form not shown:\n%s", m.View())
	}

	m, _ = press(m, tea.KeyMsg{Type: tea.KeyEnter})
	if m.write.step != writeInput {
		t.Fatal("empty title must not advance")
	}

	m = typeText(m, "Fix auth bug")
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyEnter})
	if m.write.step != writeConfirm || !strings.Contains(m.View(), "Fix auth bug") || !strings.Contains(m.View(), "Extractor") {
		t.Fatalf("confirm not shown:\n%s", m.View())
	}

	m, cmd := press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'y'}})
	if m.write.step != writeRunning || cmd == nil {
		t.Fatal("y should start the run")
	}
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'x'}})
	if m.write.step != writeRunning {
		t.Fatal("keys must be ignored while running")
	}

	next, _ := m.Update(writeFinished{output: "LoA #9 saved"})
	m = next.(Model)
	if m.write.step != writeDone || !strings.Contains(m.View(), "LoA #9 saved") {
		t.Fatalf("result not shown:\n%s", m.View())
	}
	m, cmd = press(m, tea.KeyMsg{Type: tea.KeyEnter})
	if m.write.step != writeIdle || cmd == nil {
		t.Fatal("dismissing a success should reload the list")
	}
}

func TestWriteEscapeCancelsAndFailureStays(t *testing.T) {
	m := ready(t)
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'n'}})
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyEsc})
	if m.write.step != writeIdle {
		t.Fatal("esc should close the form")
	}

	m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'n'}})
	m = typeText(m, "T")
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyEnter})
	m, _ = press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'y'}})
	next, _ := m.Update(writeFinished{err: errors.New("Extractor failed")})
	m = next.(Model)
	if !strings.Contains(m.View(), "Extractor failed") {
		t.Fatalf("failure not shown:\n%s", m.View())
	}
	m, cmd := press(m, tea.KeyMsg{Type: tea.KeyEnter})
	if m.write.step != writeIdle || cmd != nil {
		t.Fatal("dismissing a failure must not reload")
	}
}
