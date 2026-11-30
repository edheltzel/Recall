package ui

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"charm.land/bubbles/v2/spinner"
	"charm.land/bubbles/v2/textinput"
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/edheltzel/Recall/hosts/tui/internal/recall"
)

const listLimit = 200

type mode int

const (
	modeList mode = iota
	modeFilter
	modeDetail
	modeWriteTitle
	modeWriteConfirm
	modeWriting
)

type listLoadedMsg struct {
	items []recall.Loa
	err   error
}

type detailLoadedMsg struct {
	id    int
	quote recall.Quote
	err   error
}

type writeDoneMsg struct {
	res recall.WriteResult
	err error
}

type Model struct {
	client  *recall.Client
	th      theme
	width   int
	height  int
	mode    mode
	spin    spinner.Model
	loading bool

	all      []recall.Loa
	visible  []recall.Loa
	cursor   int
	offset   int
	project  string
	filter   textinput.Model
	title    textinput.Model
	status   string
	statusIs bool
	err      error

	detail detail
	tab    int
	panels [tabCount]panel
}

func New(client *recall.Client) Model {
	f := textinput.New()
	f.Prompt = "/ "
	f.Placeholder = "filter title, project, tags"
	t := textinput.New()
	t.Prompt = "Title: "
	t.Placeholder = "Curated LoA title"
	return Model{
		client:  client,
		th:      newTheme(true),
		spin:    spinner.New(spinner.WithSpinner(spinner.Dot)),
		loading: true,
		filter:  f,
		title:   t,
		width:   80,
		height:  24,
	}
}

func (m Model) Init() tea.Cmd {
	return tea.Batch(tea.RequestBackgroundColor, m.spin.Tick, m.loadList())
}

func (m Model) loadList() tea.Cmd {
	client := m.client
	return func() tea.Msg {
		items, err := client.List(context.Background(), listLimit)
		return listLoadedMsg{items: items, err: err}
	}
}

func (m Model) loadDetail(id int) tea.Cmd {
	client := m.client
	return func() tea.Msg {
		q, err := client.Quote(context.Background(), id)
		return detailLoadedMsg{id: id, quote: q, err: err}
	}
}

func (m Model) write(title, project string) tea.Cmd {
	client := m.client
	return func() tea.Msg {
		res, err := client.Write(context.Background(), title, project, "")
		return writeDoneMsg{res: res, err: err}
	}
}

func (m *Model) applyFilter() {
	needle := strings.ToLower(strings.TrimSpace(m.filter.Value()))
	m.visible = m.visible[:0]
	for _, l := range m.all {
		if m.project != "" && l.ProjectName() != m.project {
			continue
		}
		if needle != "" {
			hay := strings.ToLower(l.Title + " " + l.ProjectName())
			if l.Tags != nil {
				hay += " " + strings.ToLower(*l.Tags)
			}
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		m.visible = append(m.visible, l)
	}
	if m.cursor >= len(m.visible) {
		m.cursor = max(0, len(m.visible)-1)
	}
	m.clampOffset()
}

func (m *Model) projects() []string {
	seen := map[string]bool{}
	var out []string
	for _, l := range m.all {
		if p := l.ProjectName(); p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

func (m *Model) cycleProject() {
	options := append([]string{""}, m.projects()...)
	next := 0
	for i, p := range options {
		if p == m.project {
			next = (i + 1) % len(options)
			break
		}
	}
	m.project = options[next]
	m.cursor = 0
	m.applyFilter()
}

func (m Model) rows() int {
	return max(1, (m.height-4)/3)
}

func (m Model) boundCursor(c int) int {
	return max(0, min(len(m.visible)-1, c))
}

func (m *Model) clampOffset() {
	rows := m.rows()
	if m.cursor < m.offset {
		m.offset = m.cursor
	}
	if m.cursor >= m.offset+rows {
		m.offset = m.cursor - rows + 1
	}
	m.offset = max(0, m.offset)
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.BackgroundColorMsg:
		m.th = newTheme(msg.IsDark())
		return m, nil
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		m.filter.SetWidth(max(10, msg.Width-4))
		m.title.SetWidth(max(10, msg.Width-10))
		m.detail.resize(msg.Width, max(1, msg.Height-3))
		m.clampOffset()
		return m, nil
	case spinner.TickMsg:
		var cmd tea.Cmd
		m.spin, cmd = m.spin.Update(msg)
		return m, cmd
	case listLoadedMsg:
		m.loading = false
		m.err = msg.err
		if msg.err == nil {
			m.all = msg.items
			m.applyFilter()
		}
		return m, nil
	case panelLoadedMsg:
		p := &m.panels[msg.tab]
		p.loading, p.loaded, p.err = false, msg.err == nil, msg.err
		if msg.err == nil {
			p.items = msg.items
			p.cursor, p.offset = 0, 0
		}
		return m, nil
	case detailLoadedMsg:
		if msg.id != m.detail.id {
			return m, nil
		}
		if msg.err != nil {
			m.detail.err = msg.err
			return m, nil
		}
		m.detail.set(msg.quote)
		return m, nil
	case writeDoneMsg:
		m.mode = modeList
		if msg.err != nil {
			m.status, m.statusIs = "write failed: "+firstLine(recall.Sanitize(msg.err.Error())), true
			return m, nil
		}
		if !msg.res.Written || msg.res.ID == nil {
			m.status, m.statusIs = "Nothing written: no new messages since the last LoA", false
			return m, nil
		}
		m.status, m.statusIs = fmt.Sprintf("LoA #%d written", *msg.res.ID), false
		m.loading = true
		return m, m.loadList()
	case tea.KeyPressMsg:
		return m.updateKey(msg)
	}
	return m, nil
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return line
}

func (m Model) updateKey(msg tea.KeyPressMsg) (tea.Model, tea.Cmd) {
	key := msg.String()
	if key == "ctrl+c" {
		return m, tea.Quit
	}
	switch m.mode {
	case modeFilter:
		switch key {
		case "enter":
			m.mode = modeList
			m.filter.Blur()
			return m, nil
		case "esc":
			m.mode = modeList
			m.filter.SetValue("")
			m.filter.Blur()
			m.applyFilter()
			return m, nil
		}
		var cmd tea.Cmd
		m.filter, cmd = m.filter.Update(msg)
		m.cursor = 0
		m.applyFilter()
		return m, cmd
	case modeDetail:
		switch key {
		case "esc", "q", "backspace":
			m.mode = modeList
			return m, nil
		case "r", "tab":
			m.detail.toggle()
			return m, nil
		}
		var cmd tea.Cmd
		m.detail.vp, cmd = m.detail.vp.Update(msg)
		return m, cmd
	case modeWriteTitle:
		switch key {
		case "esc":
			m.mode = modeList
			m.title.Blur()
			return m, nil
		case "enter":
			if strings.TrimSpace(m.title.Value()) == "" {
				return m, nil
			}
			m.mode = modeWriteConfirm
			m.title.Blur()
			return m, nil
		}
		var cmd tea.Cmd
		m.title, cmd = m.title.Update(msg)
		return m, cmd
	case modeWriteConfirm:
		switch key {
		case "y", "enter":
			if !m.confirmFits() {
				m.mode = modeList
				return m, nil
			}
			m.mode = modeWriting
			m.status = ""
			return m, m.write(strings.TrimSpace(m.title.Value()), m.project)
		default:
			m.mode = modeList
			return m, nil
		}
	case modeWriting:
		return m, nil
	}

	m.status = ""
	switch key {
	case "tab":
		return m, m.switchTab(m.tab + 1)
	case "shift+tab":
		return m, m.switchTab(m.tab - 1)
	case "1", "2", "3", "4", "5":
		return m, m.switchTab(int(key[0] - '1'))
	}
	if m.tab != tabLoa {
		return m.updatePanelKey(key)
	}
	switch key {
	case "q", "esc":
		return m, tea.Quit
	case "j", "down":
		m.cursor = m.boundCursor(m.cursor + 1)
	case "k", "up":
		m.cursor = max(0, m.cursor-1)
	case "g", "home":
		m.cursor = 0
	case "G", "end":
		m.cursor = max(0, len(m.visible)-1)
	case "pgdown", "ctrl+d":
		m.cursor = m.boundCursor(m.cursor + m.rows())
	case "pgup", "ctrl+u":
		m.cursor = max(0, m.cursor-m.rows())
	case "/":
		m.mode = modeFilter
		return m, m.filter.Focus()
	case "p":
		m.cycleProject()
	case "R":
		m.loading = true
		return m, m.loadList()
	case "w":
		m.title.SetValue("")
		m.mode = modeWriteTitle
		return m, m.title.Focus()
	case "enter", "l":
		if len(m.visible) == 0 {
			return m, nil
		}
		if m.cursor < 0 || m.cursor >= len(m.visible) {
			return m, nil
		}
		id := m.visible[m.cursor].IDValue()
		m.detail = newDetail(id)
		m.detail.resize(m.width, max(1, m.height-3))
		m.mode = modeDetail
		return m, m.loadDetail(id)
	}
	m.clampOffset()
	return m, nil
}

func (m Model) updatePanelKey(key string) (tea.Model, tea.Cmd) {
	p := &m.panels[m.tab]
	switch key {
	case "q", "esc":
		return m, tea.Quit
	case "j", "down":
		m.panelMove(1)
	case "k", "up":
		m.panelMove(-1)
	case "g", "home":
		m.panelMove(-len(p.items))
	case "G", "end":
		m.panelMove(len(p.items))
	case "pgdown", "ctrl+d":
		m.panelMove(m.rows())
	case "pgup", "ctrl+u":
		m.panelMove(-m.rows())
	case "R":
		p.loading, p.loaded = true, false
		return m, m.loadPanel(m.tab)
	case "enter", "l":
		if len(p.items) == 0 {
			return m, nil
		}
		e := p.items[p.cursor]
		m.detail = newDetail(0)
		m.detail.plain = true
		m.detail.title = e.head
		m.detail.resize(m.width, max(1, m.height-3))
		m.detail.set(recall.Quote{Loa: recall.Loa{Body: e.body}})
		m.mode = modeDetail
	}
	return m, nil
}

func (m Model) View() tea.View {
	v := tea.NewView(m.render())
	v.AltScreen = true
	return v
}

func (m Model) render() string {
	var b strings.Builder
	switch m.mode {
	case modeDetail:
		b.WriteString(m.renderDetail())
	case modeWriteConfirm:
		b.WriteString(m.renderConfirm())
	default:
		b.WriteString(m.renderList())
	}
	return b.String()
}

func (m Model) clip(s string) string {
	return lipgloss.NewStyle().MaxWidth(m.width).Render(s)
}

func (m Model) renderList() string {
	var b strings.Builder
	b.WriteString(m.clip(m.tabBar()) + "\n")
	if m.tab != tabLoa {
		b.WriteString(m.th.dim.Render(m.clip(fmt.Sprintf("%d items", len(m.panels[m.tab].items)))) + "\n")
	} else if m.mode == modeFilter || m.filter.Value() != "" {
		b.WriteString(m.clip(m.filter.View()) + "\n")
	} else {
		head := fmt.Sprintf("%d/%d", len(m.visible), len(m.all))
		if m.project != "" {
			head += " [" + recall.Visible(m.project) + "]"
		}
		b.WriteString(m.th.dim.Render(m.clip(head)) + "\n")
	}

	body := m.renderRows()
	if m.tab != tabLoa {
		body = m.renderPanelRows()
	}
	b.WriteString(body)
	used := strings.Count(body, "\n")
	for i := used; i < m.height-3; i++ {
		b.WriteString("\n")
	}
	b.WriteString(m.clip(m.footer()))
	return b.String()
}

func (m Model) renderRows() string {
	if m.loading {
		return m.spin.View() + " loading...\n"
	}
	if m.err != nil {
		return m.th.errText.Render(m.clip("recall: "+firstLine(recall.Sanitize(m.err.Error())))) + "\n"
	}
	if len(m.visible) == 0 {
		return m.th.dim.Render("No LoA entries match.") + "\n"
	}
	var b strings.Builder
	end := min(len(m.visible), m.offset+m.rows())
	for i := m.offset; i < end; i++ {
		l := m.visible[i]
		line1 := fmt.Sprintf("#%d %s", l.IDValue(), l.Date())
		if p := l.ProjectName(); p != "" {
			line1 += " [" + recall.Visible(p) + "]"
		}
		line2 := "  " + recall.Sanitize(l.Title)
		line3 := fmt.Sprintf("  %d messages", l.Count)
		if i == m.cursor {
			b.WriteString(m.th.selected.Width(m.width).MaxWidth(m.width).Render(line1) + "\n")
			b.WriteString(m.th.selected.Width(m.width).MaxWidth(m.width).Render(line2) + "\n")
			b.WriteString(m.th.selected.Width(m.width).MaxWidth(m.width).Render(line3) + "\n")
		} else {
			b.WriteString(m.th.accent.Render(m.clip(line1)) + "\n")
			b.WriteString(m.clip(line2) + "\n")
			b.WriteString(m.th.dim.Render(m.clip(line3)) + "\n")
		}
	}
	return b.String()
}

func (m Model) footer() string {
	switch m.mode {
	case modeWriteTitle:
		return m.title.View() + m.th.dim.Render("  enter confirm  esc cancel")
	case modeWriting:
		return m.spin.View() + " writing LoA via fabric..."
	case modeFilter:
		return m.th.dim.Render("enter apply  esc clear")
	}
	if m.status != "" {
		if m.statusIs {
			return m.th.errText.Render(recall.Sanitize(m.status))
		}
		return m.th.ok.Render(recall.Sanitize(m.status))
	}
	if m.tab != tabLoa {
		return m.th.bar.Render("tab switch  j/k move  enter open  R reload  q quit")
	}
	return m.th.bar.Render("tab switch  j/k move  enter open  / filter  p project  w write  q quit")
}

const confirmTitleMax = 120

func (m Model) confirmLines() []string {
	filed := "the project detected from the current directory"
	if m.project != "" {
		filed = recall.Visible(m.project)
	}
	title := []rune(recall.Sanitize(strings.TrimSpace(m.title.Value())))
	if len(title) > confirmTitleMax {
		title = append(title[:confirmTitleMax-3], []rune("...")...)
	}
	wrap := lipgloss.NewStyle().Width(max(1, m.width))
	return []string{
		m.th.errText.Render(wrap.Render("Sends ALL messages since the last LoA, from every project, to fabric.")),
		wrap.Render("Filed under: " + filed),
		wrap.Render("Title: " + string(title)),
		m.th.bar.Render(wrap.Render("y/enter write   any other key cancels")),
	}
}

const confirmMinWidth = 30

func (m Model) confirmFits() bool {
	view := strings.Join(m.confirmLines(), "\n")
	return m.width >= confirmMinWidth && lipgloss.Width(view) <= m.width && lipgloss.Height(view) <= m.height
}

func (m Model) renderConfirm() string {
	if !m.confirmFits() {
		return lipgloss.NewStyle().Width(max(1, m.width)).MaxHeight(max(1, m.height)).Render("Terminal too small to show the write warning. Enlarge it, or press any key to cancel.")
	}
	return strings.Join(m.confirmLines(), "\n")
}

func (m Model) renderDetail() string {
	d := m.detail
	var b strings.Builder
	title := fmt.Sprintf("LoA #%d", d.id)
	if d.loaded {
		title += " " + d.quote.Title
	}
	if d.plain {
		title = d.title
	}
	b.WriteString(m.clip(m.th.title.Render(recall.Sanitize(title))) + "\n")
	view := "extract"
	if d.showRaw {
		view = "raw quote"
	}
	if d.plain {
		view = "detail"
	}
	b.WriteString(m.th.dim.Render(m.clip(view)) + "\n")
	switch {
	case d.err != nil:
		b.WriteString(m.th.errText.Render(m.clip("recall: "+firstLine(recall.Sanitize(d.err.Error())))) + "\n")
	case !d.loaded:
		b.WriteString(m.spin.View() + " loading...\n")
	default:
		b.WriteString(d.vp.View() + "\n")
	}
	b.WriteString(m.clip(m.th.bar.Render("j/k scroll  r toggle extract/quote  esc back")))
	return b.String()
}
