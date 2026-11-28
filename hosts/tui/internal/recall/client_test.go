package recall

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fakeRecall(t *testing.T, body string) *Client {
	t.Helper()
	path := filepath.Join(t.TempDir(), "recall")
	script := "#!/bin/sh\n" + body + "\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return &Client{Bin: path}
}

func TestListLoaParsesContract(t *testing.T) {
	c := fakeRecall(t, `echo '[{"id":7,"title":"T","project":null,"created_at":"2026-01-02T00:00:00Z","parent_loa_id":3,"message_count":4,"message_range_start":1,"message_range_end":4,"tags":null}]'`)
	entries, err := c.ListLoa(10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].ID != 7 || entries[0].Project != nil || *entries[0].ParentLoaID != 3 {
		t.Fatalf("unexpected entries: %+v", entries)
	}
}

func TestListLoaPassesProjectAndLimit(t *testing.T) {
	c := fakeRecall(t, `case "$*" in "loa list --json -l 5 -p demo") echo '[]';; *) echo "bad args: $*" >&2; exit 1;; esac`)
	if _, err := c.ListLoa(5, "demo"); err != nil {
		t.Fatal(err)
	}
}

func TestShowAndQuote(t *testing.T) {
	c := fakeRecall(t, `case "$2" in show) echo '{"id":1,"title":"T","message_count":2,"fabric_extract":"body"}';; quote) echo '{"id":1,"title":"T","expected":2,"present":1,"pruned":1,"messages":[{"id":null,"role":"user","timestamp":"2026-01-01T10:00:00Z","content":"hi"}]}';; esac`)
	show, err := c.ShowLoa(1)
	if err != nil || show.FabricExtract != "body" {
		t.Fatalf("show: %+v %v", show, err)
	}
	quote, err := c.QuoteLoa(1)
	if err != nil || quote.Pruned != 1 || quote.Messages[0].ID != nil {
		t.Fatalf("quote: %+v %v", quote, err)
	}
}

func TestErrorsCarryStderr(t *testing.T) {
	c := fakeRecall(t, `echo "LoA #9 not found" >&2; exit 1`)
	_, err := c.ShowLoa(9)
	if err == nil || !strings.Contains(err.Error(), "LoA #9 not found") {
		t.Fatalf("want stderr in error, got %v", err)
	}
}

func TestOldRecallWithoutJSONIsExplained(t *testing.T) {
	c := fakeRecall(t, `echo "Recent 1 LoA entries:"`)
	err := c.Version()
	if err == nil || !strings.Contains(err.Error(), "needs --json") {
		t.Fatalf("want upgrade hint, got %v", err)
	}
}
