package recall

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"reflect"
	"strconv"
	"strings"
	"time"
)

type Loa struct {
	ID         *int    `json:"id"`
	Title      string  `json:"title"`
	Project    *string `json:"project" sanitize:"-"`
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
	Bin           string
	Timeout       time.Duration
	WriteTimeout  time.Duration
	DoctorTimeout time.Duration
}

func New(bin string) *Client {
	return &Client{Bin: bin, Timeout: 20 * time.Second, WriteTimeout: 5 * time.Minute, DoctorTimeout: 90 * time.Second}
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
		msg := strings.TrimSpace(Sanitize(stderr.String()))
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
	sanitizeValue(reflect.ValueOf(out))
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

type WriteResult struct {
	Written bool    `json:"written"`
	ID      *int    `json:"id"`
	Project *string `json:"project" sanitize:"-"`
	Count   int     `json:"message_count"`
}

func (c *Client) Write(ctx context.Context, title, project, tags string) (WriteResult, error) {
	args := []string{"loa", "write", title}
	if project != "" {
		args = append(args, "--project", project)
	}
	if tags != "" {
		args = append(args, "--tags", tags)
	}
	args = append(args, "--json")
	var out WriteResult
	data, err := c.run(ctx, c.WriteTimeout, args...)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return out, fmt.Errorf("recall loa write: unexpected output: %w", err)
	}
	return out, nil
}

type Decision struct {
	ID         *int    `json:"id"`
	CreatedAt  *string `json:"created_at"`
	Project    *string `json:"project"`
	Category   *string `json:"category"`
	Status     string  `json:"status"`
	Confidence *string `json:"confidence"`
	Decision   string  `json:"decision"`
	Reasoning  *string `json:"reasoning"`
	Alternates *string `json:"alternatives"`
}

type Learning struct {
	ID         *int    `json:"id"`
	CreatedAt  *string `json:"created_at"`
	Project    *string `json:"project"`
	Category   *string `json:"category"`
	Confidence *string `json:"confidence"`
	Tags       *string `json:"tags"`
	Problem    string  `json:"problem"`
	Solution   *string `json:"solution"`
	Prevention *string `json:"prevention"`
}

type Check struct {
	Label   string `json:"label"`
	Status  string `json:"status"`
	Message string `json:"message"`
}

type Health struct {
	Checks  []Check `json:"checks"`
	Passing int     `json:"passing"`
	Total   int     `json:"total"`
}

func (c *Client) Decisions(ctx context.Context, limit int) ([]Decision, error) {
	var out []Decision
	err := c.json(ctx, &out, "recent", "decisions", "--json", "--limit", strconv.Itoa(limit))
	return out, err
}

func (c *Client) Learnings(ctx context.Context, limit int) ([]Learning, error) {
	var out []Learning
	err := c.json(ctx, &out, "recent", "learnings", "--json", "--limit", strconv.Itoa(limit))
	return out, err
}

func (c *Client) Stats(ctx context.Context) (map[string]any, error) {
	var out map[string]any
	err := c.json(ctx, &out, "stats", "--json")
	return out, err
}

func (c *Client) Doctor(ctx context.Context) (Health, error) {
	data, err := c.run(ctx, c.DoctorTimeout, "doctor", "--json")
	if err != nil {
		return Health{}, err
	}
	var out Health
	if err := json.Unmarshal(data, &out); err != nil {
		return Health{}, fmt.Errorf("recall doctor: unexpected output: %w", err)
	}
	return out, nil
}

func Str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (c *Client) Check(ctx context.Context) error {
	_, err := c.List(ctx, 1)
	return err
}
