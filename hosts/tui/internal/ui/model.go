package ui

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/list"
	"github.com/charmbracelet/bubbles/spinner"
	"github.com/charmbracelet/bubbles/textinput"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"

	"github.com/edheltzel/recall/hosts/tui/internal/recall"
)

type screen int

const (
	listScreen screen = iota
	detailScreen
)

type listLoaded struct {
	entries []recall.Entry
	err     error
}

type showLoaded struct {
	show recall.Show
	err  error
}

type quoteLoaded struct {
	id    int
	quote recall.Quote
	err   error
}

type Options struct {
	Limit   int
	Project string
}

type Model struct {
	client  *recall.Client
	opts    Options
	list    list.Model
	vp      viewport.Model
	spin    spinner.Model
	screen  screen
	loading bool
	err     error
	w, h    int

	write     writeState
	show      *recall.Show
	quote     *recall.Quote
	showQuote bool
}

func New(client *recall.Client, opts Options) Model {
	sp := spinner.New()
	sp.Spinner = spinner.Dot
	sp.Style = titleStyle
	return Model{client: client, opts: opts, list: newList(), spin: sp, loading: true}
}

func (m Model) Init() tea.Cmd {
	return tea.Batch(m.spin.Tick, m.loadList())
}

func (m Model) loadList() tea.Cmd {
	client, opts := m.client, m.opts
	return func() tea.Msg {
		entries, err := client.ListLoa(opts.Limit, opts.Project)
		return listLoaded{entries: entries, err: err}
	}
}

func (m Model) loadShow(id int) tea.Cmd {
	client := m.client
	return func() tea.Msg {
		show, err := client.ShowLoa(id)
		return showLoaded{show: show, err: err}
	}
}

func (m Model) loadQuote(id int) tea.Cmd {
	client := m.client
	return func() tea.Msg {
		quote, err := client.QuoteLoa(id)
		return quoteLoaded{id: id, quote: quote, err: err}
	}
}

func (m *Model) resize() {
	bodyH := max(m.h-4, 3)
	m.list.SetSize(m.w, bodyH)
	m.vp.Width = m.w
	m.vp.Height = bodyH
	m.refreshDetail()
}

func (m *Model) refreshDetail() {
	width := max(m.w-2, 20)
	switch {
	case m.showQuote && m.quote != nil:
		m.vp.SetContent(renderQuote(*m.quote, width))
	case m.show != nil:
		m.vp.SetContent(renderShow(*m.show, width))
	}
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.w, m.h = msg.Width, msg.Height
		m.resize()
		return m, nil

	case spinner.TickMsg:
		if !m.loading {
			return m, nil
		}
		var cmd tea.Cmd
		m.spin, cmd = m.spin.Update(msg)
		return m, cmd

	case listLoaded:
		m.loading = false
		m.err = msg.err
		if msg.err == nil {
			m.list.SetItems(entriesToItems(msg.entries))
		}
		return m, nil

	case showLoaded:
		m.loading = false
		m.err = msg.err
		if msg.err == nil {
			m.show, m.quote, m.showQuote = &msg.show, nil, false
			m.screen = detailScreen
			m.vp = viewport.New(m.w, max(m.h-4, 3))
			m.refreshDetail()
			m.vp.GotoTop()
		}
		return m, nil

	case quoteLoaded:
		m.loading = false
		m.err = msg.err
		if msg.err == nil && m.show != nil && m.show.ID == msg.id {
			m.quote, m.showQuote = &msg.quote, true
			m.refreshDetail()
			m.vp.GotoTop()
		}
		return m, nil

	case writeFinished:
		m.loading = false
		m.write.step, m.write.output, m.write.err = writeDone, msg.output, msg.err
		return m, nil

	case tea.KeyMsg:
		if m.write.step != writeIdle {
			return m.handleWriteKey(msg)
		}
		return m.handleKey(msg)
	}

	return m.passThrough(msg)
}

func (m Model) passThrough(msg tea.Msg) (tea.Model, tea.Cmd) {
	var cmd tea.Cmd
	if m.screen == detailScreen {
		m.vp, cmd = m.vp.Update(msg)
	} else {
		m.list, cmd = m.list.Update(msg)
	}
	return m, cmd
}

func (m Model) handleKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	key := msg.String()
	if key == "ctrl+c" {
		return m, tea.Quit
	}

	if m.screen == listScreen {
		if m.list.FilterState() == list.Filtering {
			return m.passThrough(msg)
		}
		switch key {
		case "q":
			return m, tea.Quit
		case "n":
			return m.startWrite(), textinput.Blink
		case "r":
			m.loading, m.err = true, nil
			return m, tea.Batch(m.spin.Tick, m.loadList())
		case "enter":
			if it, ok := m.list.SelectedItem().(item); ok {
				m.loading, m.err = true, nil
				return m, tea.Batch(m.spin.Tick, m.loadShow(it.entry.ID))
			}
			return m, nil
		}
		return m.passThrough(msg)
	}

	switch key {
	case "q":
		return m, tea.Quit
	case "esc", "backspace", "h", "left":
		m.screen, m.err = listScreen, nil
		return m, nil
	case "tab":
		if m.show == nil {
			return m, nil
		}
		if m.showQuote {
			m.showQuote = false
			m.refreshDetail()
			m.vp.GotoTop()
			return m, nil
		}
		if m.quote != nil {
			m.showQuote = true
			m.refreshDetail()
			m.vp.GotoTop()
			return m, nil
		}
		m.loading, m.err = true, nil
		return m, tea.Batch(m.spin.Tick, m.loadQuote(m.show.ID))
	}
	return m.passThrough(msg)
}

func (m Model) View() string {
	if m.w == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(m.header() + "\n")
	switch {
	case m.write.step != writeIdle:
		b.WriteString(m.writeView())
	case m.screen == detailScreen:
		b.WriteString(m.vp.View())
	default:
		b.WriteString(m.list.View())
	}
	b.WriteString("\n" + m.status() + "\n" + m.footer())
	return b.String()
}

func (m Model) header() string {
	if m.screen == detailScreen && m.show != nil {
		view := "extract"
		if m.showQuote {
			view = "source messages"
		}
		return titleStyle.Render(fmt.Sprintf("LoA #%d", m.show.ID)) + mutedStyle.Render("  "+view)
	}
	scope := "all projects"
	if m.opts.Project != "" {
		scope = m.opts.Project
	}
	return titleStyle.Render("recall") + mutedStyle.Render("  "+scope)
}

func (m Model) status() string {
	switch {
	case m.write.step != writeIdle:
		return ""
	case m.err != nil:
		return errorStyle.Render(m.err.Error())
	case m.loading:
		return m.spin.View() + mutedStyle.Render(" loading")
	case m.screen == listScreen && len(m.list.Items()) == 0:
		return mutedStyle.Render("No LoA entries yet. Run `recall loa write \"title\"` after a session.")
	}
	return ""
}

func (m Model) footer() string {
	if m.write.step != writeIdle {
		return writeFooter(m.write.step)
	}
	if m.screen == detailScreen {
		return help("esc", "back", "tab", "extract/source", "j/k", "scroll", "q", "quit")
	}
	if m.list.FilterState() == list.Filtering {
		return help("enter", "apply", "esc", "clear")
	}
	return help("enter", "open", "n", "new", "/", "filter", "r", "reload", "q", "quit")
}
