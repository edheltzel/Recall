package ui

import (
	"fmt"
	"strings"

	"charm.land/bubbles/v2/viewport"
	"github.com/edheltzel/Recall/hosts/tui/internal/recall"
)

type detail struct {
	vp      viewport.Model
	quote   recall.Quote
	loaded  bool
	showRaw bool
	err     error
	id      int
	plain   bool
	title   string
}

func newDetail(id int) detail {
	return detail{vp: viewport.New(), id: id}
}

func (d *detail) resize(width, height int) {
	d.vp.SetWidth(width)
	d.vp.SetHeight(height)
	d.refresh()
}

func (d *detail) set(q recall.Quote) {
	d.quote = q
	d.loaded = true
	d.refresh()
}

func (d *detail) toggle() {
	if d.plain {
		return
	}
	d.showRaw = !d.showRaw
	d.refresh()
	d.vp.GotoTop()
}

func (d *detail) refresh() {
	if !d.loaded {
		return
	}
	d.vp.SetContent(wrap(recall.Sanitize(d.content()), d.vp.Width()))
}

func (d *detail) content() string {
	if !d.showRaw {
		return d.quote.Body
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Messages: %d present", d.quote.Present)
	if d.quote.Pruned > 0 {
		fmt.Fprintf(&b, ", %d pruned", d.quote.Pruned)
	}
	b.WriteString("\n\n")
	for _, m := range d.quote.Messages {
		_, clock, _ := strings.Cut(m.Timestamp, "T")
		if len(clock) > 8 {
			clock = clock[:8]
		}
		fmt.Fprintf(&b, "[%s %s]\n%s\n\n", strings.ToUpper(m.Role), clock, m.Content)
	}
	return b.String()
}

func wrap(text string, width int) string {
	if width < 10 {
		return text
	}
	var out []string
	for _, line := range strings.Split(text, "\n") {
		runes := []rune(line)
		for len(runes) > width {
			cut := width
			for i := width; i > width/2; i-- {
				if runes[i-1] == ' ' {
					cut = i
					break
				}
			}
			out = append(out, strings.TrimRight(string(runes[:cut]), " "))
			runes = []rune(strings.TrimLeft(string(runes[cut:]), " "))
		}
		out = append(out, string(runes))
	}
	return strings.Join(out, "\n")
}
