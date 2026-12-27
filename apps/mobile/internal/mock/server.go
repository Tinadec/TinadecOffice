// Package mock implements a standalone in-memory TinadecOffice peer server speaking the
// real tinadec-peer-http/1 mTLS wire protocol, modeled after Orca Mobile's mock-server.
package mock

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/tinadec/office-mobile/internal/api"
	"github.com/tinadec/office-mobile/internal/peer"
)

func strPtr(s string) *string { return &s }

func int64Ptr(v int64) *int64 { return &v }

// Server serves both direct HTTP (for fast UI/unit tests) and real mTLS tinadec-peer-http/1 tunnels.
type Server struct {
	mu           sync.Mutex
	deviceID     string
	deviceName   string
	pairingCode  string
	identity     *peer.Identity
	listener     net.Listener
	seq          int64
	activitySeq  int64
	idCounter    int64
	companions   []api.CompanionDetail
	convs        []api.CompanionConversation
	messages     map[string][]api.CompanionMessage
	mandates     []api.CompanionMandate
	recruitments []api.CompanionRecruitment
	memories     map[string][]api.CompanionMemory
	skills       map[string][]api.CompanionSkill
	schedules    map[string][]api.CompanionSchedule
	plans        map[string][]api.CompanionPlan
	todos        map[string][]api.CompanionTodo
	activity     []api.CompanionActivity
	projects     []api.ProjectSummary
	sessions     []api.AgentSession
	sessMessages map[string][]api.SessionMessage
	approvals    []api.SessionApproval
	usage        []api.UsageWindow
	invocations  []api.ModelInvocation
	avatarImages map[string][]byte
	subscribers  map[chan api.SSEEvent]struct{}
}

// NewServer constructs a seeded mock TinadecOffice host.
func NewServer(pairingCode string) (*Server, error) {
	if pairingCode == "" {
		pairingCode = "123456"
	}
	id, err := peer.GenerateSelfSignedIdentity("tinadec-mock-desktop")
	if err != nil {
		return nil, err
	}
	now := time.Now()
	t5m := now.Add(-5 * time.Minute)
	t12m := now.Add(-12 * time.Minute)
	t1h := now.Add(-1 * time.Hour)
	t2h := now.Add(2 * time.Hour)
	tNext := now.Add(18 * time.Hour)

	s := &Server{
		deviceID:    "desktop-mock-01",
		deviceName:  "Studio-PC",
		pairingCode: pairingCode,
		identity:    id,
		messages:    make(map[string][]api.CompanionMessage),
		memories:    make(map[string][]api.CompanionMemory),
		skills:      make(map[string][]api.CompanionSkill),
		schedules:   make(map[string][]api.CompanionSchedule),
		plans:        make(map[string][]api.CompanionPlan),
		todos:        make(map[string][]api.CompanionTodo),
		sessMessages: make(map[string][]api.SessionMessage),
		avatarImages: map[string][]byte{
			"tina-avatar": renderMinimalAvatarPNG(color.RGBA{30, 41, 59, 255}, color.RGBA{226, 232, 240, 255}, color.RGBA{56, 189, 248, 255}, 0),
			"mika-avatar": renderMinimalAvatarPNG(color.RGBA{24, 39, 34, 255}, color.RGBA{209, 250, 229, 255}, color.RGBA{52, 211, 153, 255}, 1),
			"sora-avatar": renderMinimalAvatarPNG(color.RGBA{39, 33, 28, 255}, color.RGBA{254, 243, 199, 255}, color.RGBA{245, 158, 11, 255}, 2),
		},
		subscribers: make(map[chan api.SSEEvent]struct{}),
	}

	s.companions = []api.CompanionDetail{
		{
			CompanionSummary: api.CompanionSummary{
				ID: "cmp-tina", Name: "Tina",
				Tagline:         strPtr("主伙伴 · 架构与日常推进"),
				Avatar:          strPtr("vector:whale:indigo"),
				Status:          "active",
				Role:            "autonomous",
				RecruitmentMode: "require_approval",
				ModelPurpose:    "companion",
				Model:           strPtr("claude-sonnet"),
				AutonomyEnabled: true,
				Revision:        3,
				MemoryCount:     2,
				SkillCount:      2,
				ConnectionCount: 2,
				LastActivityAt:  &t5m,
				CurrentActivity: "thinking",
			},
			PersonaDocument: strPtr("冷静务实的工程伙伴，主动把控进度与风险，遇到高影响动作会先征求授权。"),
			Autonomy:        api.CompanionAutonomy{Enabled: true, IntervalMinutes: 15, DailyActionBudget: 24},
		},
		{
			CompanionSummary: api.CompanionSummary{
				ID: "cmp-mika", Name: "Mika",
				Tagline:         strPtr("代码审查与测试守门"),
				Avatar:          strPtr("vector:kitty:emerald"),
				Status:          "active",
				Role:            "autonomous",
				RecruitmentMode: "auto_notify",
				ModelPurpose:    "review",
				Model:           strPtr("gemini-pro"),
				AutonomyEnabled: true,
				Revision:        2,
				MemoryCount:     1,
				SkillCount:      1,
				ConnectionCount: 1,
				LastActivityAt:  &t12m,
				CurrentActivity: "idle",
			},
			PersonaDocument: strPtr("专注发现回归风险与边界遗漏。"),
			Autonomy:        api.CompanionAutonomy{Enabled: true, IntervalMinutes: 30, DailyActionBudget: 16},
		},
		{
			CompanionSummary: api.CompanionSummary{
				ID: "cmp-sora", Name: "Sora",
				Tagline:         strPtr("夜间巡检与发布摘要"),
				Avatar:          strPtr("vector:moon:amber"),
				Status:          "paused",
				Role:            "autonomous",
				RecruitmentMode: "disabled",
				ModelPurpose:    "summary",
				Model:           strPtr("gpt-5-mini"),
				AutonomyEnabled: true,
				AutonomyPaused:  true,
				Revision:        1,
				MemoryCount:     1,
				SkillCount:      1,
				ConnectionCount: 0,
				LastActivityAt:  &t1h,
				CurrentActivity: "paused",
			},
			PersonaDocument: strPtr("整理构建日志、变更说明和每日晨报。"),
			Autonomy:        api.CompanionAutonomy{Enabled: true, Paused: true, IntervalMinutes: 60, DailyActionBudget: 8},
		},
	}

	s.convs = []api.CompanionConversation{
		{
			ID: "cv-tina", Kind: "private", Origin: "user", CanOpen: true,
			Title: strPtr("Tina"), TurnBudget: 8, CreatedAt: t1h,
			LastMessageAt: &t5m, LastMessagePreview: strPtr("Gateway 权限矩阵已经补好，要继续做手机端吗？"),
			MessageCount: 2,
			Members: []api.CompanionMember{
				{MemberKind: "user", DisplayName: "你", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr("cmp-tina"), DisplayName: "Tina", Status: "active"},
			},
		},
		{
			ID: "cv-mika", Kind: "private", Origin: "user", CanOpen: true,
			Title: strPtr("Mika"), TurnBudget: 8, CreatedAt: t1h,
			LastMessageAt: &t12m, LastMessagePreview: strPtr("peerPolicyGuard 边界测试全绿。"),
			MessageCount: 1,
			Members: []api.CompanionMember{
				{MemberKind: "user", DisplayName: "你", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr("cmp-mika"), DisplayName: "Mika", Status: "active"},
			},
		},
		{
			ID: "cv-group-launch", Kind: "group", Origin: "companion", CanOpen: true,
			Title: strPtr("移动端攻坚群"), TurnBudget: 12, CreatedAt: t1h,
			LastMessageAt: &t5m, LastMessagePreview: strPtr("Mika：5 个底部 Tab 和 Orca 对齐后信息密度很稳。"),
			MessageCount: 2, ReplyCount: 1,
			ParticipantCompanions: []api.CompanionTopicParticipant{
				{CompanionID: "cmp-tina", Name: "Tina"},
				{CompanionID: "cmp-mika", Name: "Mika"},
			},
			Members: []api.CompanionMember{
				{MemberKind: "user", DisplayName: "你", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr("cmp-tina"), DisplayName: "Tina", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr("cmp-mika"), DisplayName: "Mika", Status: "active"},
			},
		},
		{
			ID: "cv-topic-acl", Kind: "topic", Origin: "user", CanOpen: true,
			Title: strPtr("Topic：companion_mode 边界"), ParentConversationID: strPtr("cv-tina"),
			RootMessageID: strPtr("msg-tina-1"), TurnBudget: 6, CreatedAt: t12m,
			LastMessageAt: &t12m, LastMessagePreview: strPtr("selected 模式下混合群聊默认拒绝。"),
			MessageCount: 1, ReplyCount: 1,
			Members: []api.CompanionMember{
				{MemberKind: "user", DisplayName: "你", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr("cmp-tina"), DisplayName: "Tina", Status: "active"},
			},
		},
	}

	s.seq = 6
	s.messages["cv-tina"] = []api.CompanionMessage{
		{
			ID: "msg-tina-1", ConversationID: "cv-tina", Seq: 1, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-tina"), AuthorName: "Tina",
			Body: "我已经核对完 **PeerPolicyGuard**：\n\n- `companion_mode: none` 直接拦截\n- `selected` 会校验成员、列表和 SSE 流\n- 全局设置与 Cubism SDK 变更仅限 `owner`",
			CreatedAt: t12m, TopicID: strPtr("cv-topic-acl"), TopicTitle: strPtr("Topic：companion_mode 边界"), ReplyCount: 1,
		},
		{
			ID: "msg-tina-2", ConversationID: "cv-tina", Seq: 2, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-tina"), AuthorName: "Tina",
			Body: "Gateway 权限矩阵已经补好，要继续做手机端吗？另外我发起了一条 **新建协作群** 授权申请，批准后我会拉 Mika 一起同步。",
			CreatedAt: t5m,
		},
	}
	s.messages["cv-mika"] = []api.CompanionMessage{
		{
			ID: "msg-mika-1", ConversationID: "cv-mika", Seq: 3, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-mika"), AuthorName: "Mika",
			Body: "peerPolicyGuard 边界测试全绿（8/8 pass）。建议移动端也加一层协议版本门禁。", CreatedAt: t12m,
		},
	}
	s.messages["cv-group-launch"] = []api.CompanionMessage{
		{
			ID: "msg-grp-1", ConversationID: "cv-group-launch", Seq: 4, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-tina"), AuthorName: "Tina",
			Body: "先保留 5 个底部 Tab：`动态 / 伙伴 / 会话 / 用量 / 自动化`。", CreatedAt: t12m,
		},
		{
			ID: "msg-grp-2", ConversationID: "cv-group-launch", Seq: 5, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-mika"), AuthorName: "Mika",
			Body: "5 个底部 Tab 和 Orca 对齐后信息密度很稳。", CreatedAt: t5m,
		},
	}
	s.messages["cv-topic-acl"] = []api.CompanionMessage{
		{
			ID: "msg-topic-1", ConversationID: "cv-topic-acl", Seq: 6, AuthorKind: "companion",
			AuthorCompanionID: strPtr("cmp-tina"), AuthorName: "Tina",
			Body: "selected 模式下混合群聊默认拒绝，避免未授权伙伴的消息混入。", CreatedAt: t12m,
		},
	}

	s.mandates = []api.CompanionMandate{
		{
			ID: "mnd-1", CompanionID: "cmp-tina", Action: "create_group", Status: "proposed",
			Summary: strPtr("允许 Tina 在移动端任务完成时自动拉群同步"), Revision: 1, CreatedAt: t5m,
		},
	}
	s.recruitments = []api.CompanionRecruitment{
		{
			ID: "rec-1", ProposerID: "cmp-tina", Name: "UI-QA",
			Rationale: strPtr("负责回归检查手机端安全区、暗色对比度和手势返回。"),
			Status: "proposed", Revision: 1, CreatedAt: t12m,
		},
	}
	s.memories["cmp-tina"] = []api.CompanionMemory{
		{ID: "mem-1", CompanionID: "cmp-tina", Content: "手机客户端直接放在 TinadecOffice/apps/mobile，不单独建仓。", SourceKind: "user", IndexStatus: "indexed", Revision: 1, UpdatedAt: t5m},
		{ID: "mem-2", CompanionID: "cmp-tina", Content: "底部导航先保留与 Orca 对齐的 5 个 Tab。", SourceKind: "user", IndexStatus: "indexed", Revision: 1, UpdatedAt: t5m},
	}
	s.skills["cmp-tina"] = []api.CompanionSkill{
		{ID: "sk-1", CompanionID: "cmp-tina", Name: "peer-protocol-audit", SourceKind: "pack", Enabled: true, Revision: 1},
		{ID: "sk-2", CompanionID: "cmp-tina", Name: "mobile-ui-review", SourceKind: "manual", Enabled: true, Revision: 1},
	}
	s.schedules["cmp-tina"] = []api.CompanionSchedule{
		{ID: "sch-1", CompanionID: "cmp-tina", Title: "每日晨间伙伴简报", Prompt: "汇总昨晚完成的会话与待审批事项。", CronExpression: strPtr("0 9 * * *"), NextRunAt: &tNext, LastRunAt: &t1h, Enabled: true, Status: "active", Revision: 1},
		{ID: "sch-2", CompanionID: "cmp-tina", Title: "Peer 安全策略巡检", Prompt: "检查已配对设备的 companion_mode 和角色权限。", CronExpression: strPtr("0 */6 * * *"), NextRunAt: &t2h, Enabled: true, Status: "active", Revision: 1},
	}
	s.schedules["cmp-sora"] = []api.CompanionSchedule{
		{ID: "sch-3", CompanionID: "cmp-sora", Title: "夜间构建摘要", Prompt: "整理 CI 失败与性能回退摘要。", CronExpression: strPtr("0 23 * * *"), Enabled: false, Status: "paused", Revision: 1},
	}
	s.plans["cmp-tina"] = []api.CompanionPlan{
		{ID: "pl-1", CompanionID: "cmp-tina", Title: "Tinadec 移动端 P0–P1", Summary: strPtr("完成 mTLS 封装、5 Tab 原生界面与伙伴审批闭环"), Status: "active", Revision: 1},
	}
	s.todos["cmp-tina"] = []api.CompanionTodo{
		{ID: "td-1", CompanionID: "cmp-tina", Title: "补齐 Gateway companion_mode 校验", Priority: "high", Status: "done", Revision: 1},
		{ID: "td-2", CompanionID: "cmp-tina", Title: "接入 Android 真机扫码配对", Priority: "medium", Status: "pending", Revision: 1},
	}
	s.activitySeq = 2
	s.activity = []api.CompanionActivity{
		{ID: "act-2", Seq: 2, Kind: "mandate.proposed", CompanionID: strPtr("cmp-tina"), CompanionName: strPtr("Tina"), Summary: strPtr("申请授权：自动拉群同步移动端进展"), CreatedAt: t5m},
		{ID: "act-1", Seq: 1, Kind: "recruitment.proposed", CompanionID: strPtr("cmp-tina"), CompanionName: strPtr("Tina"), Summary: strPtr("提议招募新伙伴 UI-QA 负责回归检查"), CreatedAt: t12m},
	}
	s.projects = []api.ProjectSummary{
		{ID: "proj-office", Name: "TinadecOffice", Icon: "code", Color: "blue"},
		{ID: "proj-release", Name: "发布与文档", Icon: "book", Color: "teal"},
	}
	s.sessions = []api.AgentSession{
		{ID: "sess-1", Title: "实现 peerPolicyGuard companion ACL", ProjectID: strPtr("proj-office"), ProjectName: "TinadecOffice", Status: "waiting_approval", PendingApproval: strPtr("确认执行 bun test 回归校验"), Model: "claude-sonnet", LastMessage: "已补齐 companion_mode 与 SSE 过滤", UpdatedAt: &t5m},
		{ID: "sess-2", Title: "搭好 apps/mobile 5 Tab 骨架", ProjectID: strPtr("proj-office"), ProjectName: "TinadecOffice", Status: "running", Model: "gemini-pro", LastMessage: "正在组装 Feed / Bots / Agents / Usage / Automations", UpdatedAt: &t5m},
		{ID: "sess-3", Title: "整理 Desktop v0.6.4 发布说明", ProjectID: strPtr("proj-release"), ProjectName: "发布与文档", Status: "completed", Model: "gpt-5-mini", LastMessage: "已完成中英文版本日志", UpdatedAt: &t1h},
	}
	s.sessMessages["sess-1"] = []api.SessionMessage{
		{ID: "sm-1", SessionID: "sess-1", Role: "user", Content: "请检查 TinadecGateway 的 companion_mode 权限拦截，确保移动端可以正常读取伙伴头像和 SSE。", CreatedAt: t12m},
		{ID: "sm-2", SessionID: "sess-1", Role: "assistant", Model: "claude-sonnet", Content: "已完成审查并补齐 `peerPolicyGuard.ts`：\n\n- `companion_mode: none` 严格拦截全部伙伴路由与头像同步\n- `selected` 放行白名单伙伴及 `/api/v1/companion-avatars/images/*`\n- 新增 3 条回归断言，需要你批准执行 `bun test` 完成验证。", CreatedAt: t5m},
	}
	s.sessMessages["sess-2"] = []api.SessionMessage{
		{ID: "sm-3", SessionID: "sess-2", Role: "user", Content: "把手机端的会话页面改成支持直接发消息对话，不用绕道伙伴。", CreatedAt: t12m},
		{ID: "sm-4", SessionID: "sess-2", Role: "assistant", Model: "gemini-pro", Content: "正在对接 `/api/v1/sessions/:id/messages` 与 `/api/v1/approvals/:id/decision`，接入完成后你点进任意会话就能直接收发消息与审批。", CreatedAt: t5m},
	}
	s.sessMessages["sess-3"] = []api.SessionMessage{
		{ID: "sm-5", SessionID: "sess-3", Role: "user", Content: "整理一下 v0.6.4 的中英文发布日志。", CreatedAt: t1h},
		{ID: "sm-6", SessionID: "sess-3", Role: "assistant", Model: "gpt-5-mini", Content: "已完成中英文版本日志，包含桌面端二维码配对、中继切换和手机端跟随发版说明。", CreatedAt: t1h},
	}
	s.approvals = []api.SessionApproval{
		{
			ID:        "apr-1",
			SessionID: "sess-1",
			ToolName:  "run_command",
			Summary:   "确认执行 bun test 回归校验",
			Command:   "bun test ./tests/peers/peerPolicy.test.ts",
			Status:    "pending",
			CreatedAt: t5m,
		},
	}
	s.usage = []api.UsageWindow{
		{Provider: "Claude", Label: "5 小时窗口", UsedTokens: 142000, LimitTokens: 300000, PercentUsed: 47, ResetSummary: "2 小时后重置", ActiveSession: 2},
		{Provider: "Gemini", Label: "今日配额", UsedTokens: 89000, LimitTokens: 500000, PercentUsed: 18, ResetSummary: "明天 00:00 重置", ActiveSession: 1},
		{Provider: "OpenAI", Label: "月度预算", UsedTokens: 310000, LimitTokens: 1000000, PercentUsed: 31, ResetSummary: "5 天后重置", ActiveSession: 0},
	}
	s.invocations = []api.ModelInvocation{
		{ID: "inv-1", Model: strPtr("claude-sonnet-4"), ProviderInstanceID: "prov-anthropic", ProviderName: "Anthropic", InputTokens: int64Ptr(42000), OutputTokens: int64Ptr(16500), TotalTokens: int64Ptr(58500), CreatedAt: &t5m},
		{ID: "inv-2", Model: strPtr("claude-sonnet-4"), ProviderInstanceID: "prov-anthropic", ProviderName: "Anthropic", InputTokens: int64Ptr(28000), OutputTokens: int64Ptr(11200), TotalTokens: int64Ptr(39200), CreatedAt: &t12m},
		{ID: "inv-3", Model: strPtr("gemini-2.5-pro"), ProviderInstanceID: "prov-google", ProviderName: "Google AI", InputTokens: int64Ptr(54000), OutputTokens: int64Ptr(18000), TotalTokens: int64Ptr(72000), CreatedAt: &t5m},
		{ID: "inv-4", Model: strPtr("gpt-5-mini"), ProviderInstanceID: "prov-openai", ProviderName: "OpenAI", InputTokens: int64Ptr(19000), OutputTokens: int64Ptr(6400), TotalTokens: int64Ptr(25400), CreatedAt: &t1h},
		{ID: "inv-5", Model: strPtr("local-cli-agent"), ProviderInstanceID: "prov-cli", ProviderName: "Local CLI", InputTokens: nil, OutputTokens: nil, TotalTokens: nil, CreatedAt: &t1h},
	}
	return s, nil
}

// PairingPayload returns the canonical pairing descriptor for connecting to this mock host.
func (s *Server) PairingPayload() peer.PairingPayload {
	addr := s.Address()
	host, portStr, err := net.SplitHostPort(addr)
	port := peer.DefaultListenPort
	if err == nil {
		if p, perr := strconv.Atoi(portStr); perr == nil {
			port = p
		}
	}
	return peer.PairingPayload{
		Host:        host,
		Port:        port,
		Code:        s.pairingCode,
		Fingerprint: s.identity.Fingerprint,
		Name:        s.deviceName,
	}
}

// Address returns the bound mTLS listener address, if started.
func (s *Server) Address() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener == nil {
		return ""
	}
	return s.listener.Addr().String()
}

// StartTLS listens on addr (e.g. "127.0.0.1:0") using tinadec-peer-http/1 mTLS framing.
func (s *Server) StartTLS(addr string) (string, error) {
	ln, err := tls.Listen("tcp", addr, &tls.Config{
		Certificates: []tls.Certificate{s.identity.Certificate},
		ClientAuth:   tls.RequestClientCert,
		NextProtos:   []string{peer.ALPNHTTP},
		MinVersion:   tls.VersionTLS13,
	})
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	s.listener = ln
	s.mu.Unlock()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serveConn(conn.(*tls.Conn))
		}
	}()
	return ln.Addr().String(), nil
}

// Close shuts down the mTLS listener if running.
func (s *Server) Close() error {
	s.mu.Lock()
	ln := s.listener
	s.listener = nil
	s.mu.Unlock()
	if ln != nil {
		return ln.Close()
	}
	return nil
}

func (s *Server) serveConn(conn *tls.Conn) {
	defer conn.Close()
	if err := conn.Handshake(); err != nil {
		return
	}
	step1, err := peer.ReadFrame(conn)
	if err != nil || step1.Header.Type != "peer.hello" {
		return
	}
	hello := step1.Header
	if hello.ProtocolMajor != peer.ProtocolMajor {
		_ = peer.WriteFrame(conn, peer.FrameHeader{
			Type: "peer.hello-reject", Code: peer.ErrProtocolMajorMismatch, Msg: "protocol major mismatch",
		}, nil)
		return
	}
	if hello.PairingMode == string(peer.PairingCode) && hello.PairingCode != s.pairingCode {
		_ = peer.WriteFrame(conn, peer.FrameHeader{
			Type: "peer.hello-reject", Code: peer.ErrPairingCodeRejected, Msg: "invalid pairing code",
		}, nil)
		return
	}
	if err := peer.WriteFrame(conn, peer.FrameHeader{
		Type:                   "peer.hello-ack",
		ProtocolMajor:          peer.ProtocolMajor,
		ProtocolMinor:          peer.ProtocolMinor,
		DeviceID:               s.deviceID,
		DeviceName:             s.deviceName,
		CertificateFingerprint: s.identity.Fingerprint,
		PolicyRevision:         "mock-rev-1",
		Capabilities:           peer.DefaultCapabilities,
		ProbeOnly:              hello.PairingMode == string(peer.PairingProbe),
	}, nil); err != nil {
		return
	}
	if hello.PairingMode == string(peer.PairingProbe) {
		return
	}
	step3, err := peer.ReadFrame(conn)
	if err != nil || step3.Header.Type != "peer.hello-confirm" {
		return
	}
	if err := peer.VerifyPinnedFingerprint(s.identity.Fingerprint, step3.Header.ConfirmedRemoteFingerprint, "confirm"); err != nil {
		_ = peer.WriteFrame(conn, peer.FrameHeader{Type: "peer.hello-reject", Code: peer.ErrFingerprintMismatch, Msg: err.Error()}, nil)
		return
	}
	if err := peer.WriteFrame(conn, peer.FrameHeader{
		Type:           "peer.ready",
		PolicyRevision: "mock-rev-1",
		Role:           "owner",
	}, nil); err != nil {
		return
	}

	var writeMu sync.Mutex
	write := func(h peer.FrameHeader, p []byte) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		return peer.WriteFrame(conn, h, p)
	}
	type pendingReq struct {
		head peer.FrameHeader
		body bytes.Buffer
	}
	pending := make(map[string]*pendingReq)
	activeCancels := make(map[string]context.CancelFunc)
	var cancelMu sync.Mutex
	defer func() {
		cancelMu.Lock()
		for _, cancel := range activeCancels {
			cancel()
		}
		activeCancels = nil
		cancelMu.Unlock()
	}()
	handler := s.Handler()
	for {
		frame, err := peer.ReadFrame(conn)
		if err != nil {
			return
		}
		h := frame.Header
		switch h.Type {
		case "peer.ping":
			_ = write(peer.FrameHeader{Type: "peer.pong", TS: h.TS}, nil)
		case "http.req":
			pending[h.StreamID] = &pendingReq{head: h}
		case "http.req.chunk":
			if req, ok := pending[h.StreamID]; ok {
				req.body.Write(frame.Payload)
			}
		case "http.req.end":
			req, ok := pending[h.StreamID]
			if !ok {
				continue
			}
			delete(pending, h.StreamID)
			reqCtx, reqCancel := context.WithCancel(context.Background())
			cancelMu.Lock()
			activeCancels[req.head.StreamID] = reqCancel
			cancelMu.Unlock()
			go func(r *pendingReq, ctx context.Context, cancel context.CancelFunc) {
				defer func() {
					cancel()
					cancelMu.Lock()
					delete(activeCancels, r.head.StreamID)
					cancelMu.Unlock()
				}()
				s.dispatchHTTPFrame(ctx, handler, r.head, r.body.Bytes(), write)
			}(req, reqCtx, reqCancel)
		case "http.req.abort":
			delete(pending, h.StreamID)
			cancelMu.Lock()
			if cancel, ok := activeCancels[h.StreamID]; ok {
				cancel()
				delete(activeCancels, h.StreamID)
			}
			cancelMu.Unlock()
		}
	}
}

func (s *Server) dispatchHTTPFrame(ctx context.Context, handler http.Handler, head peer.FrameHeader, body []byte, write func(peer.FrameHeader, []byte) error) {
	target := head.Path
	if head.Query != "" {
		target += "?" + head.Query
	}
	req, err := http.NewRequestWithContext(ctx, head.Method, target, bytes.NewReader(body))
	if err != nil {
		_ = write(peer.FrameHeader{Type: "http.res.end", StreamID: head.StreamID, Error: &peer.FrameError{Code: peer.ErrHandshakeFailed, Message: err.Error()}}, nil)
		return
	}
	for k, v := range head.Headers {
		req.Header.Set(k, v)
	}
	rw := &frameResponseWriter{streamID: head.StreamID, write: write, headers: make(http.Header)}
	handler.ServeHTTP(rw, req)
	rw.finish()
}

type frameResponseWriter struct {
	streamID string
	write    func(peer.FrameHeader, []byte) error
	headers  http.Header
	wroteHdr bool
}

func (w *frameResponseWriter) Header() http.Header { return w.headers }

func (w *frameResponseWriter) WriteHeader(code int) {
	if w.wroteHdr {
		return
	}
	w.wroteHdr = true
	flat := make(map[string]string, len(w.headers))
	for k, vals := range w.headers {
		if len(vals) > 0 {
			flat[strings.ToLower(k)] = strings.Join(vals, ", ")
		}
	}
	_ = w.write(peer.FrameHeader{Type: "http.res.head", StreamID: w.streamID, Status: code, Headers: flat}, nil)
}

func (w *frameResponseWriter) Write(p []byte) (int, error) {
	if !w.wroteHdr {
		w.WriteHeader(http.StatusOK)
	}
	if err := w.write(peer.FrameHeader{Type: "http.res.chunk", StreamID: w.streamID}, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (w *frameResponseWriter) Flush() {}

func (w *frameResponseWriter) finish() {
	if !w.wroteHdr {
		w.WriteHeader(http.StatusOK)
	}
	_ = w.write(peer.FrameHeader{Type: "http.res.end", StreamID: w.streamID}, nil)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// Handler returns the HTTP handler serving TinadecOffice companion/session/usage endpoints.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/companion-avatars", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, []api.CompanionAvatarMeta{})
	})
	mux.HandleFunc("GET /api/v1/companion-avatars/images/{imageId}", func(w http.ResponseWriter, r *http.Request) {
		imgID := r.PathValue("imageId")
		s.mu.Lock()
		raw, ok := s.avatarImages[imgID]
		s.mu.Unlock()
		if !ok || len(raw) == 0 {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "avatar image not found"})
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	})
	mux.HandleFunc("POST /api/v1/companion-avatars/images", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			FileName      string `json:"file_name"`
			ContentType   string `json:"content_type"`
			ContentBase64 string `json:"content_base64"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
			return
		}
		raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in.ContentBase64))
		if err != nil || len(raw) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid base64"})
			return
		}
		s.mu.Lock()
		s.idCounter++
		imgID := fmt.Sprintf("img-%d", s.idCounter)
		s.avatarImages[imgID] = raw
		s.mu.Unlock()
		ct := in.ContentType
		if ct == "" {
			ct = "image/png"
		}
		writeJSON(w, http.StatusCreated, api.CompanionAvatarImage{
			ID:          imgID,
			FileName:    in.FileName,
			ContentType: ct,
			SizeBytes:   int64(len(raw)),
			URL:         "/api/v1/companion-avatars/images/" + imgID,
			AvatarValue: "img:" + imgID,
			CreatedAt:   time.Now().UTC().Format(time.RFC3339),
		})
	})
	mux.HandleFunc("GET /api/v1/companions", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := make([]api.CompanionSummary, 0, len(s.companions))
		for _, c := range s.companions {
			out = append(out, c.CompanionSummary)
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/companions", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Name    string `json:"name"`
			Tagline string `json:"tagline"`
			Role    string `json:"role"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		name := strings.TrimSpace(in.Name)
		if name == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name required"})
			return
		}
		s.mu.Lock()
		s.idCounter++
		now := time.Now()
		id := fmt.Sprintf("cmp-%d", s.idCounter)
		role := in.Role
		if role == "" {
			role = "autonomous"
		}
		detail := api.CompanionDetail{
			CompanionSummary: api.CompanionSummary{
				ID: id, Name: name, Tagline: strPtr(in.Tagline), Status: "active", Role: role,
				RecruitmentMode: "require_approval", ModelPurpose: "companion", Model: strPtr("claude-sonnet"),
				AutonomyEnabled: true, Revision: 1, LastActivityAt: &now, CurrentActivity: "idle",
			},
			Autonomy: api.CompanionAutonomy{Enabled: true, IntervalMinutes: 30, DailyActionBudget: 12},
		}
		s.companions = append([]api.CompanionDetail{detail}, s.companions...)
		s.mu.Unlock()
		writeJSON(w, http.StatusCreated, detail)
	})
	mux.HandleFunc("GET /api/v1/companions/activity", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.CompanionActivity(nil), s.activity...))
	})
	mux.HandleFunc("GET /api/v1/companions/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, c := range s.companions {
			if c.ID == id {
				writeJSON(w, http.StatusOK, c)
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	})
	mux.HandleFunc("POST /api/v1/companions/{id}/conversations", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var in struct {
			Kind      string   `json:"kind"`
			Title     string   `json:"title"`
			MemberIDs []string `json:"member_ids"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		if in.Kind == "group" {
			s.idCounter++
			now := time.Now()
			cid := fmt.Sprintf("cv-grp-%d", s.idCounter)
			members := []api.CompanionMember{{MemberKind: "user", DisplayName: "你", Status: "active"}}
			parts := make([]api.CompanionTopicParticipant, 0, len(in.MemberIDs))
			for _, mid := range in.MemberIDs {
				name := mid
				for _, c := range s.companions {
					if c.ID == mid {
						name = c.Name
					}
				}
				members = append(members, api.CompanionMember{MemberKind: "companion", CompanionID: strPtr(mid), DisplayName: name, Status: "active"})
				parts = append(parts, api.CompanionTopicParticipant{CompanionID: mid, Name: name})
			}
			title := strings.TrimSpace(in.Title)
			if title == "" {
				title = "新建伙伴群"
			}
			conv := api.CompanionConversation{
				ID: cid, Kind: "group", Origin: "user", CanOpen: true, Title: strPtr(title),
				TurnBudget: 12, CreatedAt: now, LastMessageAt: &now, LastMessagePreview: strPtr("群聊已创建"),
				ParticipantCompanions: parts, Members: members,
			}
			s.convs = append([]api.CompanionConversation{conv}, s.convs...)
			writeJSON(w, http.StatusOK, conv)
			return
		}
		for _, cv := range s.convs {
			if cv.Kind == "private" {
				for _, m := range cv.Members {
					if m.CompanionID != nil && *m.CompanionID == id {
						writeJSON(w, http.StatusOK, cv)
						return
					}
				}
			}
		}
		now := time.Now()
		name := id
		for _, c := range s.companions {
			if c.ID == id {
				name = c.Name
			}
		}
		conv := api.CompanionConversation{
			ID: "cv-" + id, Kind: "private", Origin: "user", CanOpen: true, Title: strPtr(name),
			TurnBudget: 8, CreatedAt: now, LastMessageAt: &now,
			Members: []api.CompanionMember{
				{MemberKind: "user", DisplayName: "你", Status: "active"},
				{MemberKind: "companion", CompanionID: strPtr(id), DisplayName: name, Status: "active"},
			},
		}
		s.convs = append([]api.CompanionConversation{conv}, s.convs...)
		writeJSON(w, http.StatusOK, conv)
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/mandates", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		s.mu.Lock()
		defer s.mu.Unlock()
		var out []api.CompanionMandate
		for _, m := range s.mandates {
			if m.CompanionID == id {
				out = append(out, m)
			}
		}
		if out == nil {
			out = []api.CompanionMandate{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/companions/{id}/mandates/{mid}/decision", func(w http.ResponseWriter, r *http.Request) {
		mid := r.PathValue("mid")
		var in struct {
			Decision string `json:"decision"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		for i := range s.mandates {
			if s.mandates[i].ID == mid {
				if in.Decision == "approved" {
					s.mandates[i].Status = "approved"
				} else {
					s.mandates[i].Status = "denied"
				}
				s.mandates[i].Revision++
				writeJSON(w, http.StatusOK, s.mandates[i])
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "mandate not found"})
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/memories", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := s.memories[r.PathValue("id")]
		if out == nil {
			out = []api.CompanionMemory{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/skills", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := s.skills[r.PathValue("id")]
		if out == nil {
			out = []api.CompanionSkill{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/schedules", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := s.schedules[r.PathValue("id")]
		if out == nil {
			out = []api.CompanionSchedule{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("PATCH /api/v1/companions/{id}/schedules/{sid}", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		sid := r.PathValue("sid")
		var in struct {
			Enabled bool `json:"enabled"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		list := s.schedules[cid]
		for i := range list {
			if list[i].ID == sid {
				list[i].Enabled = in.Enabled
				if in.Enabled {
					list[i].Status = "active"
				} else {
					list[i].Status = "paused"
				}
				list[i].Revision++
				writeJSON(w, http.StatusOK, list[i])
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "schedule not found"})
	})
	mux.HandleFunc("POST /api/v1/companions/{id}/schedules/{sid}/trigger", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		sid := r.PathValue("sid")
		s.mu.Lock()
		now := time.Now()
		for i := range s.schedules[cid] {
			if s.schedules[cid][i].ID == sid {
				s.schedules[cid][i].LastRunAt = &now
			}
		}
		s.activitySeq++
		s.activity = append([]api.CompanionActivity{{
			ID: fmt.Sprintf("act-%d", s.activitySeq), Seq: s.activitySeq,
			Kind: "schedule.triggered", CompanionID: strPtr(cid),
			Summary: strPtr("已手动触发定时任务"), CreatedAt: now,
		}}, s.activity...)
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/plans", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := s.plans[r.PathValue("id")]
		if out == nil {
			out = []api.CompanionPlan{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/v1/companions/{id}/todos", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		out := s.todos[r.PathValue("id")]
		if out == nil {
			out = []api.CompanionTodo{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/companions/{id}/emote", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		s.mu.Lock()
		s.activitySeq++
		now := time.Now()
		s.activity = append([]api.CompanionActivity{{
			ID: fmt.Sprintf("act-%d", s.activitySeq), Seq: s.activitySeq,
			Kind: "companion.emote", CompanionID: strPtr(cid),
			Summary: strPtr("轻触了伙伴"), CreatedAt: now,
		}}, s.activity...)
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /api/v1/companion-recruitments", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.CompanionRecruitment(nil), s.recruitments...))
	})
	mux.HandleFunc("POST /api/v1/companion-recruitments/{rid}/decision", func(w http.ResponseWriter, r *http.Request) {
		rid := r.PathValue("rid")
		var in struct {
			Decision string `json:"decision"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		for i := range s.recruitments {
			if s.recruitments[i].ID == rid {
				if in.Decision == "approved" {
					s.recruitments[i].Status = "approved"
				} else {
					s.recruitments[i].Status = "denied"
				}
				s.recruitments[i].Revision++
				writeJSON(w, http.StatusOK, s.recruitments[i])
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "recruitment not found"})
	})
	mux.HandleFunc("GET /api/v1/companion-conversations", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.CompanionConversation(nil), s.convs...))
	})
	mux.HandleFunc("GET /api/v1/companion-conversations/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
		s.mu.Lock()
		defer s.mu.Unlock()
		var out []api.CompanionMessage
		for _, m := range s.messages[cid] {
			if m.Seq > afterSeq {
				out = append(out, m)
			}
		}
		if out == nil {
			out = []api.CompanionMessage{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/companion-conversations/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		var in struct {
			Body string `json:"body"`
		}
		bodyBytes, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(bodyBytes, &in)
		text := strings.TrimSpace(in.Body)
		if text == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty message"})
			return
		}
		s.mu.Lock()
		s.seq++
		now := time.Now()
		userMsg := api.CompanionMessage{
			ID: fmt.Sprintf("msg-%d", s.seq), ConversationID: cid, Seq: s.seq,
			AuthorKind: "user", AuthorName: "你", Body: text, CreatedAt: now,
		}
		s.messages[cid] = append(s.messages[cid], userMsg)
		replyAuthor := "Tina"
		replyAuthorID := "cmp-tina"
		for i := range s.convs {
			if s.convs[i].ID == cid {
				s.convs[i].MessageCount++
				s.convs[i].LastMessageAt = &now
				s.convs[i].LastMessagePreview = strPtr(text)
				for _, m := range s.convs[i].Members {
					if m.MemberKind == "companion" && m.CompanionID != nil {
						replyAuthor = m.DisplayName
						replyAuthorID = *m.CompanionID
						break
					}
				}
				break
			}
		}
		// Generate deterministic companion reply for mock testing.
		s.seq++
		replyMsg := api.CompanionMessage{
			ID: fmt.Sprintf("msg-%d", s.seq), ConversationID: cid, Seq: s.seq,
			AuthorKind: "companion", AuthorCompanionID: strPtr(replyAuthorID), AuthorName: replyAuthor,
			Body: fmt.Sprintf("收到：「%s」。我已记录并同步到当前上下文。", text), CreatedAt: now.Add(200 * time.Millisecond),
		}
		s.messages[cid] = append(s.messages[cid], replyMsg)
		s.activitySeq++
		evt := api.CompanionActivity{
			ID: fmt.Sprintf("act-%d", s.activitySeq), Seq: s.activitySeq,
			Kind: "companion.message", CompanionID: strPtr(replyAuthorID), CompanionName: strPtr(replyAuthor),
			ConversationID: strPtr(cid), Summary: strPtr(replyMsg.Body), CreatedAt: now,
		}
		s.activity = append([]api.CompanionActivity{evt}, s.activity...)
		s.broadcast(api.SSEEvent{ID: strconv.FormatInt(evt.Seq, 10), Event: "companion.activity", Data: mustJSON(evt)})
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, api.CompanionSendMessageResult{Message: userMsg})
	})
	mux.HandleFunc("GET /api/v1/companion-conversations/{id}/topics", func(w http.ResponseWriter, r *http.Request) {
		pid := r.PathValue("id")
		s.mu.Lock()
		defer s.mu.Unlock()
		var out []api.CompanionConversation
		for _, cv := range s.convs {
			if cv.Kind == "topic" && cv.ParentConversationID != nil && *cv.ParentConversationID == pid {
				out = append(out, cv)
			}
		}
		if out == nil {
			out = []api.CompanionConversation{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/companion-conversations/{id}/topics", func(w http.ResponseWriter, r *http.Request) {
		pid := r.PathValue("id")
		var in struct {
			Title string `json:"title"`
			Body  string `json:"body"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		title := strings.TrimSpace(in.Title)
		if title == "" {
			title = "新话题"
		}
		s.mu.Lock()
		s.idCounter++
		now := time.Now()
		tid := fmt.Sprintf("cv-topic-%d", s.idCounter)
		topic := api.CompanionConversation{
			ID: tid, Kind: "topic", Origin: "user", CanOpen: true,
			Title: strPtr(title), ParentConversationID: strPtr(pid),
			TurnBudget: 6, CreatedAt: now, LastMessageAt: &now,
			LastMessagePreview: strPtr(in.Body), MessageCount: 1,
		}
		s.convs = append([]api.CompanionConversation{topic}, s.convs...)
		if strings.TrimSpace(in.Body) != "" {
			s.seq++
			s.messages[tid] = []api.CompanionMessage{{
				ID: fmt.Sprintf("msg-%d", s.seq), ConversationID: tid, Seq: s.seq,
				AuthorKind: "user", AuthorName: "你", Body: in.Body, CreatedAt: now,
			}}
		}
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"topic": topic})
	})
	mux.HandleFunc("POST /api/v1/companion-conversations/{id}/pause", func(w http.ResponseWriter, r *http.Request) {
		cid := r.PathValue("id")
		var in struct {
			Paused bool `json:"paused"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		for i := range s.convs {
			if s.convs[i].ID == cid {
				s.convs[i].AutonomyPaused = in.Paused
				writeJSON(w, http.StatusOK, s.convs[i])
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "conversation not found"})
	})
	mux.HandleFunc("GET /api/v1/companion-events", func(w http.ResponseWriter, r *http.Request) {
		afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
		if afterSeq == 0 {
			afterSeq, _ = strconv.ParseInt(r.Header.Get("Last-Event-ID"), 10, 64)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flusher, _ := w.(http.Flusher)

		ch := make(chan api.SSEEvent, 16)
		s.mu.Lock()
		for i := len(s.activity) - 1; i >= 0; i-- {
			act := s.activity[i]
			if act.Seq > afterSeq {
				_, _ = fmt.Fprintf(w, "id: %d\nevent: companion.activity\ndata: %s\n\n", act.Seq, mustJSON(act))
			}
		}
		s.subscribers[ch] = struct{}{}
		s.mu.Unlock()
		if flusher != nil {
			flusher.Flush()
		}
		defer func() {
			s.mu.Lock()
			delete(s.subscribers, ch)
			s.mu.Unlock()
		}()
		for {
			select {
			case <-r.Context().Done():
				return
			case evt := <-ch:
				_, _ = fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", evt.ID, evt.Event, evt.Data)
				if flusher != nil {
					flusher.Flush()
				}
			}
		}
	})
	mux.HandleFunc("GET /api/v1/projects", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.ProjectSummary(nil), s.projects...))
	})
	mux.HandleFunc("GET /api/v1/sessions", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.AgentSession(nil), s.sessions...))
	})
	mux.HandleFunc("POST /api/v1/sessions", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ProjectID string `json:"project_id"`
			Title     string `json:"title"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		s.idCounter++
		now := time.Now()
		id := fmt.Sprintf("sess-%d", s.idCounter)
		title := strings.TrimSpace(in.Title)
		if title == "" {
			title = "新会话"
		}
		projName := "TinadecOffice"
		var projID *string
		for _, p := range s.projects {
			if p.ID == in.ProjectID {
				projName = p.Name
				pid := p.ID
				projID = &pid
				break
			}
		}
		if projID == nil && len(s.projects) > 0 {
			pid := s.projects[0].ID
			projID = &pid
			projName = s.projects[0].Name
		}
		sess := api.AgentSession{
			ID:          id,
			Title:       title,
			ProjectID:   projID,
			ProjectName: projName,
			Status:      "idle",
			Model:       "claude-sonnet",
			UpdatedAt:   &now,
		}
		s.sessions = append([]api.AgentSession{sess}, s.sessions...)
		s.mu.Unlock()
		writeJSON(w, http.StatusCreated, sess)
	})
	mux.HandleFunc("GET /api/v1/sessions/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		sid := r.PathValue("id")
		s.mu.Lock()
		defer s.mu.Unlock()
		out := append([]api.SessionMessage(nil), s.sessMessages[sid]...)
		if out == nil {
			out = []api.SessionMessage{}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/sessions/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		sid := r.PathValue("id")
		var in struct {
			Content string `json:"content"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		body := strings.TrimSpace(in.Content)
		if body == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "content required"})
			return
		}
		s.mu.Lock()
		s.idCounter++
		now := time.Now()
		userMsg := api.SessionMessage{
			ID:        fmt.Sprintf("sm-live-%d", s.idCounter),
			SessionID: sid,
			Role:      "user",
			Content:   body,
			CreatedAt: now,
		}
		s.idCounter++
		replyMsg := api.SessionMessage{
			ID:        fmt.Sprintf("sm-live-%d", s.idCounter),
			SessionID: sid,
			Role:      "assistant",
			Model:     "claude-sonnet",
			Content:   fmt.Sprintf("已收到指令：「%s」\n\n正在工作区中直接执行并同步最新结果。", body),
			CreatedAt: now.Add(250 * time.Millisecond),
		}
		s.sessMessages[sid] = append(s.sessMessages[sid], userMsg, replyMsg)
		for i := range s.sessions {
			if s.sessions[i].ID == sid {
				s.sessions[i].LastMessage = replyMsg.Content
				s.sessions[i].Status = "running"
				t := now
				s.sessions[i].UpdatedAt = &t
			}
		}
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, userMsg)
	})
	mux.HandleFunc("GET /api/v1/approvals", func(w http.ResponseWriter, r *http.Request) {
		sid := r.URL.Query().Get("session_id")
		s.mu.Lock()
		defer s.mu.Unlock()
		out := make([]api.SessionApproval, 0)
		for _, a := range s.approvals {
			if a.Status != "pending" {
				continue
			}
			if sid == "" || a.SessionID == sid {
				out = append(out, a)
			}
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/v1/approvals/{id}/decision", func(w http.ResponseWriter, r *http.Request) {
		aid := r.PathValue("id")
		var in struct {
			Decision string `json:"decision"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.mu.Lock()
		defer s.mu.Unlock()
		for i := range s.approvals {
			if s.approvals[i].ID == aid {
				s.approvals[i].Status = in.Decision
				sid := s.approvals[i].SessionID
				for j := range s.sessions {
					if s.sessions[j].ID == sid {
						s.sessions[j].PendingApproval = nil
						if in.Decision == "approved" {
							s.sessions[j].Status = "running"
						} else {
							s.sessions[j].Status = "idle"
						}
					}
				}
				writeJSON(w, http.StatusOK, map[string]any{"approval": s.approvals[i]})
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "approval not found"})
	})
	mux.HandleFunc("GET /api/v1/usage/windows", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, append([]api.UsageWindow(nil), s.usage...))
	})
	mux.HandleFunc("GET /api/v1/model-invocations", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		writeJSON(w, http.StatusOK, api.ModelInvocationPage{
			Items: append([]api.ModelInvocation(nil), s.invocations...),
		})
	})
	return mux
}

func (s *Server) broadcast(evt api.SSEEvent) {
	for ch := range s.subscribers {
		select {
		case ch <- evt:
		default:
		}
	}
}

func mustJSON(v any) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}

// renderMinimalAvatarPNG synthesizes a clean, modern 128x128 minimalist portrait PNG
// so --demo mode exercises the real desktop->Gateway->mobile binary avatar sync pipeline.
func renderMinimalAvatarPNG(bg, fg, accent color.RGBA, variant int) []byte {
	const sz = 128
	img := image.NewRGBA(image.Rect(0, 0, sz, sz))
	cx, cy := float64(sz)/2, float64(sz)/2
	for y := 0; y < sz; y++ {
		for x := 0; x < sz; x++ {
			dx, dy := float64(x)-cx, float64(y)-cy
			dist := math.Hypot(dx, dy)
			// Subtle diagonal tonal gradient across clean matte background.
			t := float64(x+y) / float64(sz*2)
			col := blendRGBA(bg, accent, t*0.22)

			// Crisp inner ring
			if dist >= 54 && dist <= 57 {
				col = blendRGBA(col, accent, 0.45)
			}

			// Minimalist stylized companion silhouette (head + shoulders + subtle visor/eye dots)
			headDist := math.Hypot(dx, float64(y)-48)
			bodyDist := math.Hypot(dx/1.22, float64(y)-112)
			if headDist <= 22 || bodyDist <= 42 {
				col = fg
			}
			// Subtle accent eyes / emblem differentiating each companion cleanly
			switch variant % 3 {
			case 0: // Tina: calm eyes
				if math.Hypot(dx+7, float64(y)-47) <= 2.6 || math.Hypot(dx-7, float64(y)-47) <= 2.6 {
					col = bg
				}
				if dist >= 50 && dist <= 52 && dy < -20 {
					col = accent
				}
			case 1: // Mika: crisp twin visor accent
				if math.Abs(float64(y)-46) <= 2.5 && math.Abs(dx) <= 11 {
					col = accent
				}
			default: // Sora: calm crescent accent
				if math.Hypot(dx+6.5, float64(y)-48) <= 2.4 || math.Hypot(dx-6.5, float64(y)-48) <= 2.4 {
					col = bg
				}
				if math.Hypot(dx, float64(y)-84) <= 5.5 {
					col = accent
				}
			}
			img.SetRGBA(x, y, col)
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func blendRGBA(a, b color.RGBA, t float64) color.RGBA {
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	lerp := func(u, v uint8) uint8 {
		return uint8(math.Round(float64(u)*(1-t) + float64(v)*t))
	}
	return color.RGBA{R: lerp(a.R, b.R), G: lerp(a.G, b.G), B: lerp(a.B, b.B), A: 255}
}
