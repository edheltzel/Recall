package recall

import (
	"context"
	"strings"
	"testing"
)

func TestSanitizeRemovesControlSequencesKeepsText(t *testing.T) {
	cases := map[string]string{
		"a\x1b]52;c;ZXZpbA==\x07b":           "ab",
		"a\x1b]0;title\x1b\\b":               "ab",
		"a\x1b[2Jb\x1b[31mred\x1b[0m":        "abred",
		"a\x1b[?1049hb":                      "ab",
		"x\rline\ny\ttab":                    "xline\ny\ttab",
		"a\x1bPdcs data\x1b\\b":              "ab",
		"a\x1b(Bb\x1bcc":                     "abc",
		"bell\x07 del\x7f nul\x00":           "bell del nul",
		"a\u009b2Jb\u009d52;c;x\u0007c":      "abc",
		"unterminated \x1b]52;c;aaaa":        "unterminated ",
		"plain unicode \u00e9 \U0001F600 ok": "plain unicode \u00e9 \U0001F600 ok",
	}
	for in, want := range cases {
		if got := Sanitize(in); got != want {
			t.Errorf("Sanitize(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestClientSanitizesDecodedTextButNotIdentity(t *testing.T) {
	c := fake(t, "cat <<'EOF'\n"+`[{"id":1,"title":"T\u001b]52;c;ZXZpbA==\u0007\u001b[2J\rX","project":"p\u001b[31m","message_count":1,"body":"b\u001b]0;x\u0007"}]`+"\nEOF\n")
	items, err := c.List(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if items[0].Title != "TX" || items[0].ProjectName() != "p\x1b[31m" || items[0].Body != "b" {
		t.Fatalf("not sanitized: %+v", items[0])
	}
}

func TestVisibleKeepsDistinctNamesDistinct(t *testing.T) {
	cr, slash := Visible("te\ram"), Visible("te\\ram")
	if cr == slash || strings.ContainsAny(cr, "\r\x1b") {
		t.Fatalf("cr %q slash %q", cr, slash)
	}
	if Visible("plain") != "plain" {
		t.Fatal("plain names must be shown as is")
	}
}

func TestClientSanitizesStderr(t *testing.T) {
	c := fake(t, `printf 'bad \033]52;c;eA==\007thing\r\n' >&2; exit 1`)
	_, err := c.Quote(context.Background(), 1)
	if err == nil || strings.ContainsAny(err.Error(), "\x1b\x07\r") {
		t.Fatalf("error not sanitized: %q", err)
	}
}
