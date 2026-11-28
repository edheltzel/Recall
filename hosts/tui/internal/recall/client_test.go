package recall

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fake(t *testing.T, script string) *Client {
	t.Helper()
	path := filepath.Join(t.TempDir(), "recall")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	c := New(path)
	c.Timeout = 2 * time.Second
	return c
}

func TestListParsesContract(t *testing.T) {
	c := fake(t, `echo '[{"id":7,"title":"T","project":"demo","parent_loa_id":null,"message_count":3,"message_range_start":1,"message_range_end":3,"tags":null,"created_at":"2026-01-02T03:04:05Z","body":"b"}]'`)
	items, err := c.List(context.Background(), 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].IDValue() != 7 || items[0].ProjectName() != "demo" || items[0].Date() != "2026-01-02" {
		t.Fatalf("unexpected: %+v", items)
	}
}

func TestDateHandlesSqliteTimestamp(t *testing.T) {
	ts := "2026-11-28 21:21:10"
	if got := (Loa{CreatedAt: &ts}).Date(); got != "2026-11-28" {
		t.Fatalf("got %q", got)
	}
}

func TestQuoteParses(t *testing.T) {
	c := fake(t, `echo '{"id":1,"title":"T","project":null,"parent_loa_id":null,"message_count":1,"message_range_start":1,"message_range_end":1,"tags":null,"created_at":null,"body":"b","messages_present":1,"messages_pruned":0,"messages":[{"id":1,"role":"user","timestamp":"x","content":"hi"}]}'`)
	q, err := c.Quote(context.Background(), 1)
	if err != nil || len(q.Messages) != 1 || q.Messages[0].Content != "hi" || q.Present != 1 {
		t.Fatalf("unexpected: %+v %v", q, err)
	}
}

func TestErrorUsesStderr(t *testing.T) {
	c := fake(t, `echo "LoA #9 not found" >&2; exit 1`)
	_, err := c.Quote(context.Background(), 9)
	if err == nil || !strings.Contains(err.Error(), "LoA #9 not found") {
		t.Fatalf("got %v", err)
	}
}

func TestBadJSONIsContractError(t *testing.T) {
	c := fake(t, `echo "Recent 1 LoA entries:"`)
	if err := c.Check(context.Background()); err == nil {
		t.Fatal("expected error")
	}
}

func TestTimeout(t *testing.T) {
	c := fake(t, `sleep 5`)
	c.Timeout = 100 * time.Millisecond
	if _, err := c.List(context.Background(), 1); err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("got %v", err)
	}
}

func TestWriteArgs(t *testing.T) {
	c := fake(t, `echo "$@"`)
	out, err := c.Write(context.Background(), "My title", "demo", "a,b")
	if err != nil || out != "loa write My title --project demo --tags a,b" {
		t.Fatalf("got %q %v", out, err)
	}
}
