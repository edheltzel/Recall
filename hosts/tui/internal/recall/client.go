package recall

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

type Loa struct {
	ID         *int    `json:"id"`
	Title      string  `json:"title"`
	Project    *string `json:"project"`
	ParentID   *int    `json:"parent_loa_id"`
	Count      int     `json:"message_count"`
	RangeStart *int    `json:"message_range_start"`
	RangeEnd   *int    `json:"message_range_end"`
	Tags       *string `json:"tags"`
	CreatedAt  *string `json:"created_at"`
	Body       string  `json:"body"`
}

type Message struct {
	ID        *int   `json:"id"`
	Role      string `json:"role"`
	Timestamp string `json:"timestamp"`
	Content   string `json:"content"`
}

type Quote struct {
	Loa
	Present  int       `json:"messages_present"`
	Pruned   int       `json:"messages_pruned"`
	Messages []Message `json:"messages"`
}

func (l Loa) IDValue() int {
	if l.ID == nil {
		return 0
	}
	return *l.ID
}

func (l Loa) ProjectName() string {
	if l.Project == nil {
		return ""
	}
	return *l.Project
}

func (l Loa) Date() string {
	if l.CreatedAt == nil {
		return ""
	}
	date, _, _ := strings.Cut(*l.CreatedAt, "T")
	date, _, _ = strings.Cut(date, " ")
	return date
}

type Client struct {
	Bin          string
	Timeout      time.Duration
	WriteTimeout time.Duration
}

func New(bin string) *Client {
	return &Client{Bin: bin, Timeout: 20 * time.Second, WriteTimeout: 5 * time.Minute}
}

func (c *Client) run(ctx context.Context, timeout time.Duration, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Bin, args...)
	cmd.WaitDelay = 500 * time.Millisecond
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, fmt.Errorf("recall %s timed out after %s", args[0], timeout)
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, errors.New(msg)
	}
	return stdout.Bytes(), nil
}

func (c *Client) json(ctx context.Context, out any, args ...string) error {
	data, err := c.run(ctx, c.Timeout, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("recall %s: unexpected output: %w", args[0], err)
	}
	return nil
}

func (c *Client) List(ctx context.Context, limit int) ([]Loa, error) {
	var out []Loa
	err := c.json(ctx, &out, "loa", "list", "--json", "--limit", strconv.Itoa(limit))
	return out, err
}

func (c *Client) Quote(ctx context.Context, id int) (Quote, error) {
	var out Quote
	err := c.json(ctx, &out, "loa", "quote", strconv.Itoa(id), "--json")
	return out, err
}

func (c *Client) Write(ctx context.Context, title, project, tags string) (string, error) {
	args := []string{"loa", "write", title}
	if project != "" {
		args = append(args, "--project", project)
	}
	if tags != "" {
		args = append(args, "--tags", tags)
	}
	out, err := c.run(ctx, c.WriteTimeout, args...)
	return strings.TrimSpace(string(out)), err
}

func (c *Client) Check(ctx context.Context) error {
	_, err := c.List(ctx, 1)
	return err
}
