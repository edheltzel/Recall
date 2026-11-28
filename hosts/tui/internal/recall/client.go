package recall

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

const readTimeout = 15 * time.Second

type Entry struct {
	ID           int     `json:"id"`
	Title        string  `json:"title"`
	Project      *string `json:"project"`
	CreatedAt    *string `json:"created_at"`
	ParentLoaID  *int    `json:"parent_loa_id"`
	MessageCount int     `json:"message_count"`
	RangeStart   *int    `json:"message_range_start"`
	RangeEnd     *int    `json:"message_range_end"`
	Tags         *string `json:"tags"`
}

type Show struct {
	Entry
	FabricExtract string `json:"fabric_extract"`
}

type Message struct {
	ID        *int   `json:"id"`
	Role      string `json:"role"`
	Timestamp string `json:"timestamp"`
	Content   string `json:"content"`
}

type Quote struct {
	ID       int       `json:"id"`
	Title    string    `json:"title"`
	Expected int       `json:"expected"`
	Present  int       `json:"present"`
	Pruned   int       `json:"pruned"`
	Messages []Message `json:"messages"`
}

type Client struct {
	Bin string
}

func Locate(explicit string) (*Client, error) {
	candidates := []string{explicit, os.Getenv("RECALL_BIN"), "recall"}
	for _, name := range candidates {
		if name == "" {
			continue
		}
		path, err := exec.LookPath(name)
		if err == nil {
			return &Client{Bin: path}, nil
		}
	}
	return nil, errors.New("recall CLI not found on PATH (set RECALL_BIN or pass --recall)")
}

func (c *Client) run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, c.Bin, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, fmt.Errorf("recall %s: %w", strings.Join(args, " "), ctx.Err())
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, fmt.Errorf("recall %s: %s", strings.Join(args, " "), msg)
	}
	return stdout.Bytes(), nil
}

func (c *Client) json(args []string, out any) error {
	ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
	defer cancel()
	raw, err := c.run(ctx, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("recall %s: unexpected output (is recall up to date? needs --json support): %w", strings.Join(args, " "), err)
	}
	return nil
}

func (c *Client) ListLoa(limit int, project string) ([]Entry, error) {
	args := []string{"loa", "list", "--json", "-l", strconv.Itoa(limit)}
	if project != "" {
		args = append(args, "-p", project)
	}
	entries := []Entry{}
	err := c.json(args, &entries)
	return entries, err
}

func (c *Client) ShowLoa(id int) (Show, error) {
	var out Show
	err := c.json([]string{"loa", "show", strconv.Itoa(id), "--json"}, &out)
	return out, err
}

func (c *Client) QuoteLoa(id int) (Quote, error) {
	var out Quote
	err := c.json([]string{"loa", "quote", strconv.Itoa(id), "--json"}, &out)
	return out, err
}

func (c *Client) WriteLoa(ctx context.Context, title, project string) (string, error) {
	args := []string{"loa", "write", title}
	if project != "" {
		args = append(args, "-p", project)
	}
	raw, err := c.run(ctx, args...)
	return strings.TrimSpace(string(raw)), err
}

func (c *Client) Version() error {
	_, err := c.ListLoa(1, "")
	return err
}
