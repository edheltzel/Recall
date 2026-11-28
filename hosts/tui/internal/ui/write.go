package ui

import (
	"context"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

const writeTimeout = 10 * time.Minute

type writeStep int

const (
	writeIdle writeStep = iota
	writeInput
	writeConfirm
	writeRunning
	writeDone
)

type writeState struct {
	step   writeStep
	input  textinput.Model
	title  string
	output string
	err    error
	cancel context.CancelFunc
}

type writeFinished struct {
	output string
	err    error
}

func newWriteInput() textinput.Model {
	in := textinput.New()
	in.Placeholder = "What was this session about?"
	in.CharLimit = 120
	in.Prompt = "Title  "
	in.PromptStyle = titleStyle
	in.Focus()
	return in
}

func (m Model) startWrite() Model {
	m.write = writeState{step: writeInput, input: newWriteInput()}
	m.err = nil
	return m
}

func (m Model) runWrite() (Model, tea.Cmd) {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	m.write.cancel = cancel
	m.write.step = writeRunning
	m.loading = true
	client, title, project := m.client, m.write.title, m.opts.Project
	run := func() tea.Msg {
		output, err := client.WriteLoa(ctx, title, project)
		return writeFinished{output: output, err: err}
	}
	return m, tea.Batch(m.spin.Tick, run)
}

func (m Model) handleWriteKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	key := msg.String()
	if key == "ctrl+c" {
		if m.write.cancel != nil {
			m.write.cancel()
		}
		return m, tea.Quit
	}

	switch m.write.step {
	case writeInput:
		switch key {
		case "esc":
			m.write = writeState{}
			return m, nil
		case "enter":
			title := strings.TrimSpace(m.write.input.Value())
			if title == "" {
				return m, nil
			}
			m.write.title, m.write.step = title, writeConfirm
			return m, nil
		}
		var cmd tea.Cmd
		m.write.input, cmd = m.write.input.Update(msg)
		return m, cmd

	case writeConfirm:
		switch key {
		case "y", "enter":
			return m.runWrite()
		case "n", "esc":
			m.write.step = writeInput
		}
		return m, nil

	case writeRunning:
		return m, nil

	case writeDone:
		failed := m.write.err != nil
		m.write = writeState{}
		if failed {
			return m, nil
		}
		m.loading = true
		return m, tea.Batch(m.spin.Tick, m.loadList())
	}
	return m, nil
}

func (m Model) writeView() string {
	var b strings.Builder
	b.WriteString(titleStyle.Render("New curated LoA") + "\n\n")
	switch m.write.step {
	case writeInput:
		b.WriteString(inputBorder.Render(m.write.input.View()) + "\n\n")
		b.WriteString(mutedStyle.Render("Summarises the messages captured since your last LoA."))
	case writeConfirm:
		b.WriteString(labelStyle.Render("Title") + m.write.title + "\n")
		scope := "detected from the current directory"
		if m.opts.Project != "" {
			scope = m.opts.Project
		}
		b.WriteString(labelStyle.Render("Project") + scope + "\n\n")
		b.WriteString(wrap("This runs the Extractor over messages since the last LoA. It can take a minute and calls the configured model.", max(m.w-4, 20)))
	case writeRunning:
		b.WriteString(m.spin.View() + " Running the Extractor, this can take a minute.")
	case writeDone:
		if m.write.err != nil {
			b.WriteString(errorStyle.Render(wrap(m.write.err.Error(), max(m.w-4, 20))))
		} else {
			b.WriteString(goodStyle.Render("Saved.") + "\n\n" + wrap(m.write.output, max(m.w-4, 20)))
		}
	}
	return lipgloss.NewStyle().Padding(1, 2).Render(b.String())
}

func writeFooter(step writeStep) string {
	switch step {
	case writeInput:
		return help("enter", "next", "esc", "cancel")
	case writeConfirm:
		return help("y", "run", "n", "edit title")
	case writeRunning:
		return help("ctrl+c", "cancel and quit")
	}
	return help("any key", "continue")
}
