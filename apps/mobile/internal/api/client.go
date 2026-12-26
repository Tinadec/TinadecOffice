package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// HTTPError represents a non-2xx response from TinadecCore or Gateway.
type HTTPError struct {
	StatusCode int
	Body       string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("http %d: %s", e.StatusCode, strings.TrimSpace(e.Body))
}

// Client wraps typed TinadecOffice REST calls over any *http.Client
// (either a peer mTLS RoundTripper or a direct loopback/test client).
type Client struct {
	baseURL string
	http    *http.Client
}

// NewClient constructs a Client rooted at baseURL (e.g. "http://peer.local").
func NewClient(baseURL string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		http:    httpClient,
	}
}

func (c *Client) doJSON(ctx context.Context, method, path string, headers map[string]string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return &HTTPError{StatusCode: resp.StatusCode, Body: string(raw)}
	}
	if out == nil || resp.StatusCode == http.StatusNoContent {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func (c *Client) ListCompanions(ctx context.Context) ([]CompanionSummary, error) {
	var out []CompanionSummary
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions", nil, nil, &out)
	return out, err
}

func (c *Client) GetCompanion(ctx context.Context, id string) (CompanionDetail, error) {
	var out CompanionDetail
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(id), nil, nil, &out)
	return out, err
}

func (c *Client) CreateCompanion(ctx context.Context, name, tagline, role string) (CompanionDetail, error) {
	var out CompanionDetail
	payload := map[string]any{
		"name":    name,
		"tagline": tagline,
		"role":    role,
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companions", nil, payload, &out)
	return out, err
}

func (c *Client) ListCompanionConversations(ctx context.Context) ([]CompanionConversation, error) {
	var out []CompanionConversation
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companion-conversations", nil, nil, &out)
	return out, err
}

func (c *Client) EnsurePrivateConversation(ctx context.Context, companionID string) (CompanionConversation, error) {
	var out CompanionConversation
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companions/"+url.PathEscape(companionID)+"/conversations", nil, map[string]any{"kind": "private"}, &out)
	return out, err
}

func (c *Client) CreateGroupConversation(ctx context.Context, title string, memberIDs []string) (CompanionConversation, error) {
	if len(memberIDs) == 0 {
		return CompanionConversation{}, fmt.Errorf("group requires at least one companion")
	}
	var out CompanionConversation
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companions/"+url.PathEscape(memberIDs[0])+"/conversations", nil, map[string]any{
		"kind":       "group",
		"title":      title,
		"member_ids": memberIDs,
	}, &out)
	return out, err
}

func (c *Client) ListMessages(ctx context.Context, conversationID string, afterSeq int64) ([]CompanionMessage, error) {
	path := "/api/v1/companion-conversations/" + url.PathEscape(conversationID) + "/messages"
	if afterSeq > 0 {
		path += "?after_seq=" + strconv.FormatInt(afterSeq, 10)
	}
	var out []CompanionMessage
	err := c.doJSON(ctx, http.MethodGet, path, nil, nil, &out)
	return out, err
}

func (c *Client) SendMessage(ctx context.Context, conversationID, body, idempotencyKey string) (CompanionSendMessageResult, error) {
	var out CompanionSendMessageResult
	headers := map[string]string{}
	if idempotencyKey != "" {
		headers["Idempotency-Key"] = idempotencyKey
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companion-conversations/"+url.PathEscape(conversationID)+"/messages", headers, map[string]any{
		"body": body,
	}, &out)
	return out, err
}

func (c *Client) ListTopics(ctx context.Context, conversationID string) ([]CompanionConversation, error) {
	var out []CompanionConversation
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companion-conversations/"+url.PathEscape(conversationID)+"/topics", nil, nil, &out)
	return out, err
}

func (c *Client) StartTopic(ctx context.Context, conversationID, title, body, idempotencyKey string) (CompanionConversation, error) {
	var res struct {
		Topic CompanionConversation `json:"topic"`
	}
	headers := map[string]string{}
	if idempotencyKey != "" {
		headers["Idempotency-Key"] = idempotencyKey
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companion-conversations/"+url.PathEscape(conversationID)+"/topics", headers, map[string]any{
		"title": title,
		"body":  body,
	}, &res)
	return res.Topic, err
}

func (c *Client) ToggleConversationPause(ctx context.Context, conversationID string, paused bool) (CompanionConversation, error) {
	var out CompanionConversation
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companion-conversations/"+url.PathEscape(conversationID)+"/pause", nil, map[string]any{
		"paused": paused,
	}, &out)
	return out, err
}

func (c *Client) Emote(ctx context.Context, companionID, gesture string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/companions/"+url.PathEscape(companionID)+"/emote", nil, map[string]any{
		"gesture": gesture,
	}, nil)
}

func (c *Client) ListActivity(ctx context.Context) ([]CompanionActivity, error) {
	var out []CompanionActivity
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/activity", nil, nil, &out)
	return out, err
}

func (c *Client) ListMandates(ctx context.Context, companionID string) ([]CompanionMandate, error) {
	var out []CompanionMandate
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/mandates", nil, nil, &out)
	return out, err
}

func (c *Client) DecideMandate(ctx context.Context, companionID, mandateID, decision string, revision int) (CompanionMandate, error) {
	var out CompanionMandate
	err := c.doJSON(ctx, http.MethodPost,
		"/api/v1/companions/"+url.PathEscape(companionID)+"/mandates/"+url.PathEscape(mandateID)+"/decision",
		map[string]string{"If-Match": strconv.Itoa(revision)},
		map[string]any{"decision": decision},
		&out,
	)
	return out, err
}

func (c *Client) ListRecruitments(ctx context.Context) ([]CompanionRecruitment, error) {
	var out []CompanionRecruitment
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companion-recruitments", nil, nil, &out)
	return out, err
}

func (c *Client) DecideRecruitment(ctx context.Context, recruitmentID, decision string, revision int) (CompanionRecruitment, error) {
	var out CompanionRecruitment
	err := c.doJSON(ctx, http.MethodPost,
		"/api/v1/companion-recruitments/"+url.PathEscape(recruitmentID)+"/decision",
		map[string]string{"If-Match": strconv.Itoa(revision)},
		map[string]any{"decision": decision},
		&out,
	)
	return out, err
}

func (c *Client) ListMemories(ctx context.Context, companionID string) ([]CompanionMemory, error) {
	var out []CompanionMemory
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/memories", nil, nil, &out)
	return out, err
}

func (c *Client) ListSkills(ctx context.Context, companionID string) ([]CompanionSkill, error) {
	var out []CompanionSkill
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/skills", nil, nil, &out)
	return out, err
}

func (c *Client) ListSchedules(ctx context.Context, companionID string) ([]CompanionSchedule, error) {
	var out []CompanionSchedule
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/schedules", nil, nil, &out)
	return out, err
}

func (c *Client) SetScheduleEnabled(ctx context.Context, companionID, scheduleID string, enabled bool) (CompanionSchedule, error) {
	var out CompanionSchedule
	err := c.doJSON(ctx, http.MethodPatch,
		"/api/v1/companions/"+url.PathEscape(companionID)+"/schedules/"+url.PathEscape(scheduleID),
		nil,
		map[string]any{"enabled": enabled},
		&out,
	)
	return out, err
}

func (c *Client) TriggerSchedule(ctx context.Context, companionID, scheduleID string) error {
	return c.doJSON(ctx, http.MethodPost,
		"/api/v1/companions/"+url.PathEscape(companionID)+"/schedules/"+url.PathEscape(scheduleID)+"/trigger",
		nil, map[string]any{}, nil,
	)
}

func (c *Client) ListPlans(ctx context.Context, companionID string) ([]CompanionPlan, error) {
	var out []CompanionPlan
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/plans", nil, nil, &out)
	return out, err
}

func (c *Client) ListTodos(ctx context.Context, companionID string) ([]CompanionTodo, error) {
	var out []CompanionTodo
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companions/"+url.PathEscape(companionID)+"/todos", nil, nil, &out)
	return out, err
}

func (c *Client) ListProjects(ctx context.Context) ([]ProjectSummary, error) {
	var out []ProjectSummary
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/projects", nil, nil, &out)
	return out, err
}

func (c *Client) ListSessions(ctx context.Context) ([]AgentSession, error) {
	var out []AgentSession
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/sessions", nil, nil, &out)
	return out, err
}

func (c *Client) CreateSession(ctx context.Context, projectID, title string) (AgentSession, error) {
	body := map[string]any{}
	if projectID != "" {
		body["project_id"] = projectID
	}
	if title != "" {
		body["title"] = title
	}
	var out AgentSession
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/sessions", nil, body, &out)
	return out, err
}

func (c *Client) ListSessionMessages(ctx context.Context, sessionID string) ([]SessionMessage, error) {
	var out []SessionMessage
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/sessions/"+url.PathEscape(sessionID)+"/messages", nil, nil, &out)
	return out, err
}

func (c *Client) PostSessionMessage(ctx context.Context, sessionID, content, clientRequestID string) (SessionMessage, error) {
	headers := map[string]string{}
	if clientRequestID != "" {
		headers["x-tinadec-client-request-id"] = clientRequestID
	}
	var out SessionMessage
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/sessions/"+url.PathEscape(sessionID)+"/messages", headers, map[string]any{
		"content":           content,
		"client_request_id": clientRequestID,
	}, &out)
	return out, err
}

func (c *Client) ListSessionApprovals(ctx context.Context, sessionID string) ([]SessionApproval, error) {
	var out []SessionApproval
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/approvals?session_id="+url.QueryEscape(sessionID), nil, nil, &out)
	return out, err
}

func (c *Client) DecideApproval(ctx context.Context, approvalID, decision string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/approvals/"+url.PathEscape(approvalID)+"/decision", nil, map[string]any{
		"decision": decision,
	}, nil)
}

func (c *Client) ListUsage(ctx context.Context) ([]UsageWindow, error) {
	var out []UsageWindow
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/usage/windows", nil, nil, &out)
	return out, err
}
