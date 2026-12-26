package api

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// SSEEvent is one parsed Server-Sent Event frame from /api/v1/companion-events.
type SSEEvent struct {
	ID    string
	Event string
	Data  string
}

// SubscribeCompanionEvents streams /api/v1/companion-events starting after afterSeq
// using both after_seq query param and Last-Event-ID header for resumability.
func (c *Client) SubscribeCompanionEvents(ctx context.Context, afterSeq int64, onEvent func(SSEEvent)) error {
	u, err := url.Parse(c.baseURL + "/api/v1/companion-events")
	if err != nil {
		return err
	}
	if afterSeq > 0 {
		q := u.Query()
		q.Set("after_seq", strconv.FormatInt(afterSeq, 10))
		u.RawQuery = q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	if afterSeq > 0 {
		req.Header.Set("Last-Event-ID", strconv.FormatInt(afterSeq, 10))
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return &HTTPError{StatusCode: resp.StatusCode, Body: string(body)}
	}
	return ParseSSE(resp.Body, onEvent)
}

// ParseSSE parses a text/event-stream body, skipping comment heartbeats.
func ParseSSE(r io.Reader, onEvent func(SSEEvent)) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var cur SSEEvent
	var dataLines []string
	flush := func() {
		if len(dataLines) == 0 && cur.Event == "" {
			cur = SSEEvent{}
			return
		}
		cur.Data = strings.Join(dataLines, "\n")
		if cur.Event == "" {
			cur.Event = "message"
		}
		onEvent(cur)
		cur = SSEEvent{}
		dataLines = nil
	}
	for scanner.Scan() {
		line := strings.TrimRight(scanner.Text(), "\r")
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		field, val, ok := strings.Cut(line, ":")
		if !ok {
			field = line
			val = ""
		} else if strings.HasPrefix(val, " ") {
			val = val[1:]
		}
		switch field {
		case "id":
			cur.ID = val
		case "event":
			cur.Event = val
		case "data":
			dataLines = append(dataLines, val)
		}
	}
	if len(dataLines) > 0 || cur.Event != "" {
		flush()
	}
	return scanner.Err()
}
