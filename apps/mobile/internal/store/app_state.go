package store

import (
	"context"
	"fmt"
	"image/color"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/api"
	"github.com/tinadec/office-mobile/internal/auth"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/mock"
	"github.com/tinadec/office-mobile/internal/peer"
)

// TabIndex enumerates the 5 Orca-aligned bottom navigation tabs.
const (
	TabFeed = iota
	TabBots
	TabAgents
	TabUsage
	TabAutomations
)

// ConnLogEntry records one diagnostic line for mTLS / P2P / Relay / Account events.
type ConnLogEntry struct {
	At      time.Time
	Level   string // info | ok | warn | error
	Host    string
	Message string
}

// HostState tracks runtime connectivity and data for one paired desktop host.
type HostState struct {
	Record       HostRecord
	Status       string // connected | connecting | disconnected | blocked | error
	ActiveRoute  peer.RouteKind
	RTTMs        int
	LastError    string
	Compat       peer.CompatVerdict
	Companions   []api.CompanionSummary
	Convs        []api.CompanionConversation
	Mandates     []api.CompanionMandate
	Recruits     []api.CompanionRecruitment
	Schedules    []api.CompanionSchedule
	Activity     []api.CompanionActivity
	Projects     []api.ProjectSummary
	Sessions     []api.AgentSession
	Usage        []api.UsageWindow
	UsageSummary api.ModelUsageSummary
	LastSeq      int64
}

// BotRow is one unified cross-host item in Feed/Bots (either a companion or a group).
type BotRow struct {
	Key            string
	HostID         string
	HostName       string
	Kind           string // bot | group
	CompanionID    string
	ConversationID string
	Title          string
	Subtitle       string
	Avatar         string
	Activity       string // idle | thinking | paused
	NeedsYou       int
	MemberNames    []string
	MemberAvatars  []string
	LastAt         time.Time
	Offline        bool
}

// AgentRow flattens a workspace session with its owning host and project icon/color metadata.
type AgentRow struct {
	HostID       string
	HostName     string
	ProjectIcon  string
	ProjectColor string
	Session      api.AgentSession
}

// ScheduleRow flattens a companion schedule with owner metadata.
type ScheduleRow struct {
	HostID        string
	HostName      string
	CompanionID   string
	CompanionName string
	Schedule      api.CompanionSchedule
}

// OpenChat identifies the currently opened companion/group/topic conversation.
type OpenChat struct {
	HostID         string
	HostName       string
	CompanionID    string // empty for pure group chat unless anchored
	ConversationID string
	Title          string
	Avatar         string
	Kind           string // private | group | topic
	ParentConvID   string
	Paused         bool
}

// OpenSessionChat identifies the currently opened interactive workspace Agent session.
type OpenSessionChat struct {
	HostID       string
	HostName     string
	SessionID    string
	Title        string
	ProjectID    string
	ProjectName  string
	ProjectIcon  string
	ProjectColor string
	Model        string
	Status       string
}

// Snapshot is an immutable UI projection refreshed whenever host state changes.
type Snapshot struct {
	Hosts            []HostRecord
	HostStates       map[string]*HostState
	BotRows          []BotRow
	AgentRows        []AgentRow
	ScheduleRows     []ScheduleRow
	RecentActivity   []api.CompanionActivity
	PendingRecruits  []api.CompanionRecruitment
	PendingMandates  []api.CompanionMandate
	NeedsYouBots     int
	NeedsYouAgents   int
	ConnectedHosts   int
	BlockedHost      *HostState
}

type hostRuntime struct {
	peerClient *peer.Client
	apiClient  *api.Client
	cancelSSE  context.CancelFunc
	demoServer *mock.Server
}

// AppState coordinates paired hosts, peer tunnels, SSE subscriptions, and UI signals.
type AppState struct {
	Secrets  SecretStore
	DeviceID string
	Identity *peer.Identity

	// Post marshals background updates onto the UI thread. Defaults to direct call in tests.
	Post func(func())
	// DenvControlURL overrides the default official control-plane URL (used by tests or custom deployments).
	DenvControlURL string

	// Top-level navigation & chrome signals.
	ActiveTab    *ui.Signal[int]
	Snapshot     *ui.Signal[Snapshot]
	Refreshing   *ui.Signal[bool]
	Toast        *ui.Signal[string]
	DarkTheme    *ui.Signal[bool]
	Locale       *ui.Signal[string]
	BiometricOn  *ui.Signal[bool]
	MonetSeed    *ui.Signal[string]      // "neutral" | "warm" | "system" | preset id
	SystemAccent *ui.Signal[color.NRGBA] // live OS accent (Windows DWM / macOS / Android Monet)
	MaterialMode *ui.Signal[string]      // "solid" | "acrylic" | "glass"

	// Optional user-selected wallpaper (empty Path = pure solid Office canvas).
	WallpaperPath  *ui.Signal[string]
	WallpaperDim   *ui.Signal[float32]
	WallpaperImage *ui.Signal[ui.ImageSource]

	// Synced companion avatar images cached per (hostID + "|" + avatarValue).
	AvatarImages *ui.Signal[map[string]ui.ImageSource]

	// Multi-page Settings route ("" = closed, "root" = menu, or subpage id).
	SettingsPage *ui.Signal[string]

	// Lincube / Logto Account & Denv node discovery.
	Account       *ui.Signal[*auth.AccountSession]
	AccountServer *ui.Signal[string]
	AccountNodes  *ui.Signal[[]auth.DiscoveredNode]
	AccountBusy   *ui.Signal[bool]

	// Connectivity Ladder & Relay Policy (L1 P2P -> L2 Mesh -> L3 Official/Custom Relay).
	RelayEnabled     *ui.Signal[bool]
	RelayMode        *ui.Signal[string] // "official" | "custom"
	OfficialRelayURL *ui.Signal[string]
	CustomRelayURL   *ui.Signal[string]
	PreferP2P        *ui.Signal[bool]

	// Preferences (Appearance, Chat, Notifications).
	UsageDisplay            *ui.Signal[string] // "used" | "remaining"
	ChatFontSize            *ui.Signal[int]    // 13 | 14 | 16
	HapticsEnabled          *ui.Signal[bool]
	NotifyCompanionApproval *ui.Signal[bool]
	NotifyCompanionMessage  *ui.Signal[bool]
	NotifyAgentApproval     *ui.Signal[bool]

	// Connection diagnostics log & Pairing confirmation state.
	ConnLogs    *ui.Signal[[]ConnLogEntry]
	PairConfirm *ui.Signal[*peer.PairingPayload]

	// Sheets & modal flags.
	PairSheetOpen     *ui.Signal[bool]
	SettingsSheetOpen *ui.Signal[bool]
	NewBotSheetOpen   *ui.Signal[bool]
	NewGroupSheetOpen *ui.Signal[bool]
	BotInfoSheetOpen  *ui.Signal[bool]
	TopicsSheetOpen   *ui.Signal[bool]
	SessionSheetOpen  *ui.Signal[bool]

	// Search & filter state.
	BotsQuery   *ui.Signal[string]
	BotsFilter  *ui.Signal[string] // all | bots | groups | needs_you
	AgentsQuery *ui.Signal[string]
	AgentsHost  *ui.Signal[string] // "" = all hosts
	UsageHost   *ui.Signal[string]
	AutoHost    *ui.Signal[string]

	// Active chat view signals.
	Chat          *ui.Signal[*OpenChat]
	ChatMessages  *ui.Signal[[]api.CompanionMessage]
	ChatTopics    *ui.Signal[[]api.CompanionConversation]
	ChatMandates  *ui.Signal[[]api.CompanionMandate]
	ChatRecruits  *ui.Signal[[]api.CompanionRecruitment]
	ChatDraft     *ui.Signal[string]
	ChatSending   *ui.Signal[bool]
	ChatMemories  *ui.Signal[[]api.CompanionMemory]
	ChatSkills    *ui.Signal[[]api.CompanionSkill]
	ChatPlans     *ui.Signal[[]api.CompanionPlan]
	ChatTodos     *ui.Signal[[]api.CompanionTodo]
	ChatSchedules *ui.Signal[[]api.CompanionSchedule]
	TopicTitle    *ui.Signal[string]
	TopicBody     *ui.Signal[string]

	// Active workspace Agent session interactive chat signals.
	SelectedAgent       *ui.Signal[*AgentRow]
	SessionChat         *ui.Signal[*OpenSessionChat]
	SessionMessages     *ui.Signal[[]api.SessionMessage]
	SessionApprovals    *ui.Signal[[]api.SessionApproval]
	SessionDraft        *ui.Signal[string]
	SessionSending      *ui.Signal[bool]
	NewSessionSheetOpen *ui.Signal[bool]
	NewSessionTitle     *ui.Signal[string]
	NewSessionProject   *ui.Signal[string]
	NewSessionPrompt    *ui.Signal[string]

	// Forms.
	PairInput    *ui.Signal[string]
	PairError    *ui.Signal[string]
	PairBusy     *ui.Signal[bool]
	NewBotName   *ui.Signal[string]
	NewBotTag    *ui.Signal[string]
	NewGroupName *ui.Signal[string]
	NewGroupPick *ui.Set[string]

	// Internal synchronized host registry.
	mu            sync.Mutex
	hosts         []HostRecord
	states        map[string]*HostState
	runtimes      map[string]*hostRuntime
	avatarCache   map[string]ui.ImageSource
	avatarPending map[string]bool
	seqGen        atomic.Uint64
}

// NewAppState creates an initialized AppState with persisted hosts loaded from sec.
func NewAppState(sec SecretStore) *AppState {
	if sec == nil {
		sec = NewMemorySecrets()
	}
	deviceID, identity, err := LoadOrCreateIdentity(sec, "mobile-"+strconv.FormatInt(time.Now().UnixNano(), 36), "TinadecOffice Mobile")
	if err != nil {
		deviceID = "mobile-ephemeral"
	}
	saved := LoadHosts(sec)
	savedAcc := LoadAccount(sec)
	relayPol := LoadRelayPolicy(sec)
	wallCfg := LoadWallpaperConfig(sec)
	states := make(map[string]*HostState, len(saved))
	for _, h := range saved {
		states[h.ID] = &HostState{Record: h, Status: "disconnected", Compat: peer.EvaluateCompat(max(1, h.ProtocolMajor), h.ProtocolMinor)}
	}
	a := &AppState{
		Secrets:                 sec,
		DeviceID:                deviceID,
		Identity:                identity,
		Post:                    func(fn func()) { fn() },
		ActiveTab:               ui.NewSignal(TabFeed),
		Snapshot:                ui.NewSignalFunc(Snapshot{}, func(_, _ Snapshot) bool { return false }),
		Refreshing:              ui.NewSignal(false),
		Toast:                   ui.NewSignal(""),
		DarkTheme:               ui.NewSignal(true),
		Locale:                  ui.NewSignal(string(i18n.Current())),
		BiometricOn:             ui.NewSignal(false),
		MonetSeed:               ui.NewSignal("neutral"),
		SystemAccent:            ui.NewSignal(color.NRGBA{}),
		MaterialMode:            ui.NewSignal("glass"),
		WallpaperPath:           ui.NewSignal(wallCfg.Path),
		WallpaperDim:            ui.NewSignal(wallCfg.Dim),
		WallpaperImage:          ui.NewSignalFunc[ui.ImageSource](nil, func(_, _ ui.ImageSource) bool { return false }),
		AvatarImages:            ui.NewSignalFunc(map[string]ui.ImageSource{}, func(_, _ map[string]ui.ImageSource) bool { return false }),
		SettingsPage:            ui.NewSignal(""),
		Account:                 ui.NewSignal(savedAcc),
		AccountServer:           ui.NewSignal(auth.DefaultOfficialAuthURL),
		AccountNodes:            ui.NewSignalFunc[[]auth.DiscoveredNode](nil, func(_, _ []auth.DiscoveredNode) bool { return false }),
		AccountBusy:             ui.NewSignal(false),
		RelayEnabled:            ui.NewSignal(relayPol.Enabled),
		RelayMode:               ui.NewSignal(relayPol.Mode),
		OfficialRelayURL:        ui.NewSignal(relayPol.OfficialURL),
		CustomRelayURL:          ui.NewSignal(relayPol.CustomURL),
		PreferP2P:               ui.NewSignal(relayPol.PreferP2P),
		UsageDisplay:            ui.NewSignal("used"),
		ChatFontSize:            ui.NewSignal(14),
		HapticsEnabled:          ui.NewSignal(true),
		NotifyCompanionApproval: ui.NewSignal(true),
		NotifyCompanionMessage:  ui.NewSignal(true),
		NotifyAgentApproval:     ui.NewSignal(true),
		ConnLogs:                ui.NewSignalFunc[[]ConnLogEntry](nil, func(_, _ []ConnLogEntry) bool { return false }),
		PairConfirm:             ui.NewSignal[*peer.PairingPayload](nil),
		PairSheetOpen:     ui.NewSignal(false),
		SettingsSheetOpen: ui.NewSignal(false),
		NewBotSheetOpen:   ui.NewSignal(false),
		NewGroupSheetOpen: ui.NewSignal(false),
		BotInfoSheetOpen:  ui.NewSignal(false),
		TopicsSheetOpen:   ui.NewSignal(false),
		SessionSheetOpen:  ui.NewSignal(false),
		BotsQuery:         ui.NewSignal(""),
		BotsFilter:        ui.NewSignal("all"),
		AgentsQuery:       ui.NewSignal(""),
		AgentsHost:        ui.NewSignal(""),
		UsageHost:         ui.NewSignal(""),
		AutoHost:          ui.NewSignal(""),
		Chat:              ui.NewSignal[*OpenChat](nil),
		ChatMessages:      ui.NewSignalFunc[[]api.CompanionMessage](nil, func(_, _ []api.CompanionMessage) bool { return false }),
		ChatTopics:        ui.NewSignalFunc[[]api.CompanionConversation](nil, func(_, _ []api.CompanionConversation) bool { return false }),
		ChatMandates:      ui.NewSignalFunc[[]api.CompanionMandate](nil, func(_, _ []api.CompanionMandate) bool { return false }),
		ChatRecruits:      ui.NewSignalFunc[[]api.CompanionRecruitment](nil, func(_, _ []api.CompanionRecruitment) bool { return false }),
		ChatDraft:         ui.NewSignal(""),
		ChatSending:       ui.NewSignal(false),
		ChatMemories:      ui.NewSignalFunc[[]api.CompanionMemory](nil, func(_, _ []api.CompanionMemory) bool { return false }),
		ChatSkills:        ui.NewSignalFunc[[]api.CompanionSkill](nil, func(_, _ []api.CompanionSkill) bool { return false }),
		ChatPlans:         ui.NewSignalFunc[[]api.CompanionPlan](nil, func(_, _ []api.CompanionPlan) bool { return false }),
		ChatTodos:         ui.NewSignalFunc[[]api.CompanionTodo](nil, func(_, _ []api.CompanionTodo) bool { return false }),
		ChatSchedules:     ui.NewSignalFunc[[]api.CompanionSchedule](nil, func(_, _ []api.CompanionSchedule) bool { return false }),
		TopicTitle:        ui.NewSignal(""),
		TopicBody:         ui.NewSignal(""),
		SelectedAgent:       ui.NewSignal[*AgentRow](nil),
		SessionChat:         ui.NewSignal[*OpenSessionChat](nil),
		SessionMessages:     ui.NewSignalFunc[[]api.SessionMessage](nil, func(_, _ []api.SessionMessage) bool { return false }),
		SessionApprovals:    ui.NewSignalFunc[[]api.SessionApproval](nil, func(_, _ []api.SessionApproval) bool { return false }),
		SessionDraft:        ui.NewSignal(""),
		SessionSending:      ui.NewSignal(false),
		NewSessionSheetOpen: ui.NewSignal(false),
		NewSessionTitle:     ui.NewSignal(""),
		NewSessionProject:   ui.NewSignal(""),
		NewSessionPrompt:    ui.NewSignal(""),
		PairInput:         ui.NewSignal(""),
		PairError:         ui.NewSignal(""),
		PairBusy:          ui.NewSignal(false),
		NewBotName:        ui.NewSignal(""),
		NewBotTag:         ui.NewSignal(""),
		NewGroupName:      ui.NewSignal(""),
		NewGroupPick:      ui.NewSet[string](),
		hosts:             saved,
		states:            states,
		runtimes:          make(map[string]*hostRuntime),
		avatarCache:       make(map[string]ui.ImageSource),
		avatarPending:     make(map[string]bool),
	}
	if wallCfg.Path != "" {
		_ = a.SetWallpaperFile(wallCfg.Path)
	}
	a.publishSnapshot()
	return a
}

// StartDemoHost boots an in-process mock mTLS TinadecOffice peer server and connects to it
// through the real tinadec-peer-http/1 handshake and pinned RoundTripper.
func (a *AppState) StartDemoHost() error {
	srv, err := mock.NewServer("demo-pair")
	if err != nil {
		return err
	}
	if _, err := srv.StartTLS("127.0.0.1:0"); err != nil {
		return err
	}
	payload := srv.PairingPayload()
	payload.Name = "Studio-PC (演示)"
	payload.Relay = peer.DefaultOfficialRelayURL + "/desktop-mock-01"
	payload.DeviceID = "desktop-mock-01"
	// Seed a signed-in demo Lincube account & Denv discovered node so Account + P2P/Relay UX works out of the box.
	a.SignInDemoAccount(payload)
	return a.pairWithPayload(payload, srv)
}

// SignInDemoAccount attaches an in-memory Lincube account and discovered Denv node for local previews.
func (a *AppState) SignInDemoAccount(demoPayload peer.PairingPayload) {
	sess := &auth.AccountSession{
		Subject:    "usr_demo_lincube",
		Nickname:   "Lincube",
		Email:      "dev@tinadec.dev",
		ServerURL:  auth.DefaultOfficialAuthURL,
		SignedInAt: time.Now(),
		IsDemo:     true,
	}
	nodes := []auth.DiscoveredNode{
		{
			NodeID:      "desktop-mock-01",
			DisplayName: demoPayload.Name,
			Fingerprint: demoPayload.Fingerprint,
			SpaceName:   "Tinadec Personal Space",
			DenvURL:     "https://denv.lincube.top",
			Online:      true,
			PairingCode: demoPayload.Code,
			Candidates: []peer.EndpointCandidate{
				{Kind: peer.RouteLAN, Address: demoPayload.Address(), Fingerprint: demoPayload.Fingerprint, RTTMs: 3, Healthy: true},
				{Kind: peer.RouteP2PICE, Address: "ice://studio-pc.denv.p2p", Fingerprint: demoPayload.Fingerprint, RTTMs: 22, Healthy: true},
				{Kind: peer.RouteRelayOfficial, Address: demoPayload.Relay, Fingerprint: demoPayload.Fingerprint, RTTMs: 48, Healthy: true},
			},
		},
	}
	a.post(func() {
		a.Account.Set(sess)
		a.AccountNodes.Set(nodes)
	})
	a.appendLog("ok", "Lincube", "Signed into demo Lincube account · 1 Denv node discovered")
}

// OpenSettings navigates to the multi-page Settings root or a specific subpage.
func (a *AppState) OpenSettings(page string) {
	if page == "" {
		page = "root"
	}
	a.post(func() { a.SettingsPage.Set(page) })
}

// CloseSettings closes the Settings stack.
func (a *AppState) CloseSettings() {
	a.post(func() { a.SettingsPage.Set("") })
}

// RelayPolicySnapshot returns the current L3 relay fallback policy.
func (a *AppState) RelayPolicySnapshot() peer.RelayPolicy {
	return peer.RelayPolicy{
		Enabled:     a.RelayEnabled.Peek(),
		Mode:        a.RelayMode.Peek(),
		OfficialURL: a.OfficialRelayURL.Peek(),
		CustomURL:   a.CustomRelayURL.Peek(),
		PreferP2P:   a.PreferP2P.Peek(),
	}
}

// SaveCurrentRelayPolicy persists the current relay settings to secrets.
func (a *AppState) SaveCurrentRelayPolicy() {
	pol := a.RelayPolicySnapshot()
	_ = SaveRelayPolicy(a.Secrets, pol)
	a.appendLog("info", "NetBridge", fmt.Sprintf("Relay policy updated: enabled=%v mode=%s preferP2P=%v", pol.Enabled, pol.Mode, pol.PreferP2P))
}

// HandleOpenURL handles tinadec://auth/callback?... and tinadec://pair?... deep links.
func (a *AppState) HandleOpenURL(raw string) {
	// HandleOpenURL handles tinadec://auth/callback?... and tinadec://pair?... deep links.
	if sess, err := auth.ParseCallbackURL(raw); err == nil {
		_ = SaveAccount(a.Secrets, sess)
		a.post(func() { a.Account.Set(sess) })
		a.appendLog("ok", "Lincube", "OIDC login completed for "+sess.Nickname)
		a.showToast(i18n.T("已登录账号：", "Signed in as ") + sess.Nickname)
		if !sess.IsDemo && strings.TrimSpace(sess.AccessToken) != "" {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
				defer cancel()
				_ = a.RefreshAccountNodes(ctx)
			}()
		}
		return
	}
	if payload, err := peer.ParsePairingInput(raw); err == nil {
		a.post(func() {
			a.PairConfirm.Set(&payload)
			a.PairSheetOpen.Set(true)
		})
		a.appendLog("info", "Pairing", "Received tinadec://pair deep link for "+payload.Host)
	}
}

// SignOutAccount clears the stored Lincube session without dropping LAN-paired hosts.
func (a *AppState) SignOutAccount() {
	_ = SaveAccount(a.Secrets, nil)
	a.post(func() {
		a.Account.Set(nil)
		a.AccountNodes.Set(nil)
	})
	a.appendLog("info", "Lincube", "Signed out of Lincube account")
	a.showToast(i18n.T("已退出登录（已配对的局域网设备保留）", "Signed out (LAN paired hosts kept)"))
}

// PreparePairingInput parses input and stages the fingerprint verification confirmation step.
func (a *AppState) PreparePairingInput(raw string) error {
	payload, err := peer.ParsePairingInput(raw)
	if err != nil {
		a.post(func() { a.PairError.Set(err.Error()) })
		a.appendLog("warn", "Pairing", "Invalid pairing payload: "+err.Error())
		return err
	}
	a.post(func() {
		a.PairError.Set("")
		a.PairConfirm.Set(&payload)
	})
	return nil
}

// ConfirmAndPair executes mTLS pairing after the user verifies the host fingerprint.
func (a *AppState) ConfirmAndPair() error {
	staged := a.PairConfirm.Peek()
	if staged == nil {
		return nil
	}
	a.post(func() {
		a.PairBusy.Set(true)
		a.PairError.Set("")
	})
	defer func() { a.post(func() { a.PairBusy.Set(false) }) }()
	if err := a.pairWithPayload(*staged, nil); err != nil {
		a.post(func() { a.PairError.Set(err.Error()) })
		a.appendLog("error", staged.Host, "Pairing failed: "+err.Error())
		return err
	}
	a.post(func() {
		a.PairConfirm.Set(nil)
		a.PairInput.Set("")
		a.PairSheetOpen.Set(false)
		a.showToast(i18n.T("配对成功，正在同步伙伴…", "Paired — syncing companions…"))
	})
	return nil
}

// ClearStaleCredentials removes disconnected hosts whose credentials failed.
func (a *AppState) ClearStaleCredentials() {
	a.mu.Lock()
	var keep []HostRecord
	removed := 0
	for _, h := range a.hosts {
		st := a.states[h.ID]
		if st != nil && st.Status == "connected" {
			keep = append(keep, h)
		} else {
			delete(a.states, h.ID)
			removed++
		}
	}
	a.hosts = keep
	hostsCopy := slices.Clone(a.hosts)
	a.mu.Unlock()
	_ = SaveHosts(a.Secrets, hostsCopy)
	a.publishSnapshot()
	a.appendLog("info", "Diagnostics", fmt.Sprintf("Cleared %d stale/offline host entries", removed))
	a.showToast(i18n.T("已清理离线/失效凭据", "Cleared stale credentials"))
}

func (a *AppState) appendLog(level, host, msg string) {
	entry := ConnLogEntry{At: time.Now(), Level: level, Host: host, Message: msg}
	a.post(func() {
		cur := a.ConnLogs.Peek()
		next := make([]ConnLogEntry, 0, min(len(cur)+1, 80))
		next = append(next, entry)
		for i := 0; i < len(cur) && len(next) < 80; i++ {
			next = append(next, cur[i])
		}
		a.ConnLogs.Set(next)
	})
}

// PairFromInput parses a tinadec://pair URI or JSON string and completes mTLS pairing.
func (a *AppState) PairFromInput(raw string) error {
	payload, err := peer.ParsePairingInput(raw)
	if err != nil {
		a.post(func() { a.PairError.Set(err.Error()) })
		return err
	}
	a.post(func() {
		a.PairBusy.Set(true)
		a.PairError.Set("")
	})
	defer func() { a.post(func() { a.PairBusy.Set(false) }) }()
	if err := a.pairWithPayload(payload, nil); err != nil {
		a.post(func() { a.PairError.Set(err.Error()) })
		return err
	}
	a.post(func() {
		a.PairInput.Set("")
		a.PairSheetOpen.Set(false)
		a.showToast(i18n.T("配对成功，正在同步伙伴…", "Paired — syncing companions…"))
	})
	return nil
}

// RefreshAccountNodes queries denv-official for devices & relay nodes under the signed-in Lincube account.
func (a *AppState) RefreshAccountNodes(ctx context.Context) error {
	acc := a.Account.Peek()
	if acc == nil || acc.IsDemo || strings.TrimSpace(acc.AccessToken) == "" {
		return nil
	}
	a.post(func() { a.AccountBusy.Set(true) })
	defer func() { a.post(func() { a.AccountBusy.Set(false) }) }()

	denvBase := a.resolveDenvControlURL("")
	allowCommunity := a.RelayEnabled.Peek() && a.RelayMode.Peek() == "official"
	dir, err := auth.FetchUnifiedDevices(ctx, denvBase, acc.AccessToken, allowCommunity)
	if err != nil {
		a.appendLog("warn", "DenvNet", "Failed to fetch unified devices: "+err.Error())
		return err
	}
	a.post(func() { a.AccountNodes.Set(dir.Devices) })
	a.appendLog("ok", "DenvNet", fmt.Sprintf("Synced %d devices and %d relay nodes", len(dir.Devices), len(dir.RelayNodes)))
	return nil
}

// ConnectDiscoveredNode tries ranked candidates (LAN/Mesh first, then Relay v2 with automatic ticket minting).
func (a *AppState) ConnectDiscoveredNode(node auth.DiscoveredNode) error {
	pol := a.RelayPolicySnapshot()
	ranked := peer.RankCandidates(node.Candidates, pol)
	if len(ranked) == 0 {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "no reachable endpoint candidate for "+node.DisplayName)
	}
	var lastErr error
	for _, cand := range ranked {
		payload := peer.PairingPayload{
			DeviceID:    node.NodeID,
			Name:        node.DisplayName,
			Fingerprint: node.Fingerprint,
			Code:        node.PairingCode,
			DenvURL:     node.DenvURL,
		}
		if peer.IsRelayAddress(cand.Address) {
			payload.Relay = cand.Address
		} else if host, portStr, err := splitHostPortSafe(cand.Address); err == nil {
			payload.Host = host
			if p, err := strconv.Atoi(portStr); err == nil {
				payload.Port = p
			}
		} else {
			payload.Host = cand.Address
		}
		if err := a.pairWithPayload(payload, nil); err == nil {
			return nil
		} else {
			lastErr = err
		}
	}
	return lastErr
}

func (a *AppState) resolveDenvControlURL(override string) string {
	if s := strings.TrimSpace(override); s != "" {
		return strings.TrimRight(s, "/")
	}
	if s := strings.TrimSpace(a.DenvControlURL); s != "" {
		return strings.TrimRight(s, "/")
	}
	return auth.DefaultOfficialDenvURL
}

func splitHostPortSafe(addr string) (string, string, error) {
	trimmed := strings.TrimSpace(addr)
	if idx := strings.LastIndex(trimmed, ":"); idx > 0 && !strings.Contains(trimmed[idx+1:], "]") {
		return trimmed[:idx], trimmed[idx+1:], nil
	}
	return "", "", fmt.Errorf("missing port in %q", addr)
}

func (a *AppState) dialWithAutoRelayTicket(ctx context.Context, payload peer.PairingPayload) (*peer.Client, error) {
	addr := payload.Address()
	baseOpts := peer.DialOptions{
		Address:                   addr,
		Identity:                  a.Identity,
		LocalDeviceID:             a.DeviceID,
		LocalDeviceName:           "Tinadec Mobile",
		PairingMode:               peer.PairingCode,
		PairingCode:               payload.Code,
		ExpectedRemoteFingerprint: payload.Fingerprint,
		OnDisconnect: func(err error) {
			a.markHostDisconnected(addr, err)
		},
	}

	if !peer.IsRelayAddress(addr) {
		return peer.Dial(ctx, baseOpts)
	}

	acc := a.Account.Peek()
	if acc == nil || acc.IsDemo || strings.TrimSpace(acc.AccessToken) == "" {
		return peer.Dial(ctx, baseOpts)
	}

	denvBase := a.resolveDenvControlURL(payload.DenvURL)
	_, dstFromAddr, _ := peer.NormalizeRelayHTTPBase(addr)
	dstDeviceID := strings.TrimSpace(payload.DeviceID)
	if dstDeviceID == "" {
		dstDeviceID = dstFromAddr
	}
	allowCommunity := a.RelayMode.Peek() == "official"

	for attempt := 0; attempt < 2; attempt++ {
		tkt, err := auth.RequestRelayTicket(ctx, denvBase, acc.AccessToken, a.DeviceID, dstDeviceID, "", allowCommunity)
		if err != nil {
			a.appendLog("warn", "RelayV2", fmt.Sprintf("Ticket mint failed (attempt %d): %s", attempt+1, err.Error()))
			return nil, peer.NewProtocolError(peer.ErrUnauthorized, "relay_ticket_rejected: "+err.Error())
		}
		opts := baseOpts
		opts.RelayTicket = tkt.Ticket
		if strings.TrimSpace(tkt.EndpointURL) != "" {
			opts.Address = "relay+" + strings.TrimRight(tkt.EndpointURL, "/") + "/" + dstDeviceID
		}
		client, dialErr := peer.Dial(ctx, opts)
		if dialErr == nil {
			if attempt > 0 {
				a.appendLog("ok", "RelayV2", "Re-signed expired relay ticket and reconnected")
			}
			return client, nil
		}
		var pErr *peer.ProtocolError
		if attempt == 0 && strings.Contains(dialErr.Error(), "relay_ticket_rejected") || (attempt == 0 && errorsAsProtocolCode(dialErr, &pErr, peer.ErrUnauthorized)) {
			a.appendLog("info", "RelayV2", "Relay ticket rejected/expired; re-signing once…")
			continue
		}
		return nil, dialErr
	}
	return nil, peer.NewProtocolError(peer.ErrUnauthorized, "relay_ticket_rejected")
}

func errorsAsProtocolCode(err error, target **peer.ProtocolError, code peer.ErrorCode) bool {
	if err == nil {
		return false
	}
	if pe, ok := err.(*peer.ProtocolError); ok {
		*target = pe
		return pe.Code == code
	}
	return false
}

func (a *AppState) pairWithPayload(payload peer.PairingPayload, demoSrv *mock.Server) error {
	if a.Identity == nil {
		return peer.NewProtocolError(peer.ErrEncryptionUnavailable, "device identity unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	startDial := time.Now()
	client, err := a.dialWithAutoRelayTicket(ctx, payload)
	if err != nil {
		if demoSrv != nil {
			_ = demoSrv.Close()
		}
		a.appendLog("error", payload.Address(), "mTLS dial failed: "+err.Error())
		return err
	}
	rttMs := int(time.Since(startDial).Milliseconds())
	if rttMs < 1 {
		rttMs = 1
	}
	hs := client.Handshake()
	hostID := hs.RemoteDeviceID
	if hostID == "" {
		hostID = "host-" + strconv.FormatUint(a.seqGen.Add(1), 10)
	}
	name := payload.Name
	if name == "" {
		name = hs.RemoteDeviceName
	}
	if name == "" {
		name = payload.Host
	}
	rec := HostRecord{
		ID:             hostID,
		Name:           name,
		Host:           payload.Host,
		Port:           payload.Port,
		Fingerprint:    hs.RemoteFingerprint,
		Role:           hs.Role,
		PolicyRevision: hs.PolicyRevision,
		ProtocolMajor:  hs.ProtocolMajor,
		ProtocolMinor:  hs.ProtocolMinor,
		RelayAddress:   payload.Relay,
		DenvURL:        payload.DenvURL,
		IsDemo:         demoSrv != nil,
	}
	compat := peer.EvaluateCompat(hs.ProtocolMajor, hs.ProtocolMinor)
	apiClient := api.NewClient("http://peer.local", client.HTTPClient())
	routeKind := peer.RouteLAN
	if payload.Host == "" && payload.Relay != "" {
		routeKind = peer.RouteRelayOfficial
		if a.RelayMode.Peek() == "custom" {
			routeKind = peer.RouteRelayCustom
		}
	}
	a.appendLog("ok", name, fmt.Sprintf("Connected via %s (%dms) · proto v%d.%d · role=%s", routeKind, rttMs, hs.ProtocolMajor, hs.ProtocolMinor, hs.Role))

	a.mu.Lock()
	// Replace existing record with same ID or append.
	idx := -1
	for i, existing := range a.hosts {
		if existing.ID == rec.ID {
			idx = i
			break
		}
	}
	if idx >= 0 {
		a.hosts[idx] = rec
	} else {
		a.hosts = append(a.hosts, rec)
	}
	var oldRuntime *hostRuntime
	if old, ok := a.runtimes[rec.ID]; ok {
		oldRuntime = old
	}
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	a.runtimes[rec.ID] = &hostRuntime{
		peerClient: client,
		apiClient:  apiClient,
		cancelSSE:  cancelSSE,
		demoServer: demoSrv,
	}
	status := "connected"
	if compat.Kind != peer.CompatOK {
		status = "blocked"
	}
	a.states[rec.ID] = &HostState{
		Record:      rec,
		Status:      status,
		ActiveRoute: routeKind,
		RTTMs:       rttMs,
		Compat:      compat,
	}
	hostsCopy := slices.Clone(a.hosts)
	a.mu.Unlock()

	if oldRuntime != nil {
		a.stopRuntime(oldRuntime)
	}
	if !rec.IsDemo {
		_ = SaveHosts(a.Secrets, hostsCopy)
	}
	a.publishSnapshot()
	if compat.Kind == peer.CompatOK {
		a.RefreshHost(rec.ID)
		go a.streamEventsLoop(sseCtx, rec.ID, apiClient)
	}
	return nil
}

func (a *AppState) stopRuntime(rt *hostRuntime) {
	if rt == nil {
		return
	}
	if rt.cancelSSE != nil {
		rt.cancelSSE()
	}
	if rt.peerClient != nil {
		_ = rt.peerClient.Close()
	}
	if rt.demoServer != nil {
		_ = rt.demoServer.Close()
	}
}

func (a *AppState) markHostDisconnected(addr string, err error) {
	a.mu.Lock()
	for _, st := range a.states {
		if st.Record.Address() == addr {
			st.Status = "disconnected"
			if err != nil {
				st.LastError = err.Error()
			}
		}
	}
	a.mu.Unlock()
	a.publishSnapshot()
}

// RemoveHost disconnects and removes a paired host.
func (a *AppState) RemoveHost(hostID string) {
	a.mu.Lock()
	rt := a.runtimes[hostID]
	delete(a.runtimes, hostID)
	delete(a.states, hostID)
	next := make([]HostRecord, 0, len(a.hosts))
	for _, h := range a.hosts {
		if h.ID != hostID {
			next = append(next, h)
		}
	}
	a.hosts = next
	hostsCopy := slices.Clone(a.hosts)
	a.mu.Unlock()
	a.stopRuntime(rt)
	_ = SaveHosts(a.Secrets, hostsCopy)
	a.publishSnapshot()
}

// Close shuts down all peer tunnels and in-process mock servers cleanly.
func (a *AppState) Close() {
	a.mu.Lock()
	toStop := make([]*hostRuntime, 0, len(a.runtimes))
	for id, rt := range a.runtimes {
		toStop = append(toStop, rt)
		delete(a.runtimes, id)
	}
	a.mu.Unlock()
	for _, rt := range toStop {
		a.stopRuntime(rt)
	}
}

// RefreshAll reloads data from every connected host.
func (a *AppState) RefreshAll() {
	a.post(func() { a.Refreshing.Set(true) })
	defer func() { a.post(func() { a.Refreshing.Set(false) }) }()
	a.mu.Lock()
	ids := make([]string, 0, len(a.runtimes))
	for id := range a.runtimes {
		ids = append(ids, id)
	}
	a.mu.Unlock()
	for _, id := range ids {
		a.RefreshHost(id)
	}
}

// RefreshHost fetches companions, conversations, mandates, recruitments, schedules, activity, sessions, and usage.
func (a *AppState) RefreshHost(hostID string) {
	client := a.apiFor(hostID)
	if client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	companions, _ := client.ListCompanions(ctx)
	convs, _ := client.ListCompanionConversations(ctx)
	recruits, _ := client.ListRecruitments(ctx)
	activity, _ := client.ListActivity(ctx)
	projects, _ := client.ListProjects(ctx)
	sessions, _ := client.ListSessions(ctx)
	usage, _ := client.ListUsage(ctx)
	var usageSummary api.ModelUsageSummary
	if invPage, err := client.ListModelInvocations(ctx, 200); err == nil {
		usageSummary = api.SummarizeModelInvocations(invPage.Items, invPage.NextCursor != nil && *invPage.NextCursor != "")
	}

	var mandates []api.CompanionMandate
	var schedules []api.CompanionSchedule
	for _, c := range companions {
		if ms, err := client.ListMandates(ctx, c.ID); err == nil {
			mandates = append(mandates, ms...)
		}
		if ss, err := client.ListSchedules(ctx, c.ID); err == nil {
			schedules = append(schedules, ss...)
		}
	}

	var maxSeq int64
	for _, act := range activity {
		if act.Seq > maxSeq {
			maxSeq = act.Seq
		}
	}

	a.mu.Lock()
	if st, ok := a.states[hostID]; ok {
		st.Companions = companions
		st.Convs = convs
		st.Mandates = mandates
		st.Recruits = recruits
		st.Schedules = schedules
		st.Activity = activity
		st.Projects = projects
		st.Sessions = sessions
		st.Usage = usage
		st.UsageSummary = usageSummary
		if maxSeq > st.LastSeq {
			st.LastSeq = maxSeq
		}
		st.Status = "connected"
		st.LastError = ""
	}
	a.mu.Unlock()
	a.publishSnapshot()
	a.syncHostAvatars(hostID, client, companions)
}

// AvatarCacheKey returns the stable cache lookup key for a synced companion avatar.
func AvatarCacheKey(hostID, avatarVal string) string {
	return hostID + "|" + strings.TrimSpace(avatarVal)
}

// AvatarImageFor returns the decoded GPU ImageSource for a companion avatar if already synced.
func (a *AppState) AvatarImageFor(hostID, avatarVal string) ui.ImageSource {
	if strings.TrimSpace(avatarVal) == "" {
		return nil
	}
	imgs := a.AvatarImages.Get()
	return imgs[AvatarCacheKey(hostID, avatarVal)]
}

func (a *AppState) syncHostAvatars(hostID string, client *api.Client, companions []api.CompanionSummary) {
	if client == nil || len(companions) == 0 {
		return
	}
	var toFetch []string
	a.mu.Lock()
	for _, c := range companions {
		av := strings.TrimSpace(api.StringOr(c.Avatar, ""))
		if av == "" {
			continue
		}
		spec := api.ResolveAvatarSource(av)
		if spec.Kind != api.AvatarKindPeerPath && spec.Kind != api.AvatarKindDataURI && spec.Kind != api.AvatarKindHTTPURL {
			continue
		}
		key := AvatarCacheKey(hostID, av)
		if _, ok := a.avatarCache[key]; ok || a.avatarPending[key] {
			continue
		}
		a.avatarPending[key] = true
		toFetch = append(toFetch, av)
	}
	a.mu.Unlock()

	if len(toFetch) == 0 {
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		changed := false
		for _, av := range toFetch {
			key := AvatarCacheKey(hostID, av)
			raw, _, err := client.FetchCompanionAvatarBytes(ctx, av)
			if err == nil && len(raw) > 0 {
				if img, derr := ui.DecodeImage(raw); derr == nil && img != nil {
					a.mu.Lock()
					a.avatarCache[key] = img
					delete(a.avatarPending, key)
					a.mu.Unlock()
					changed = true
					continue
				}
			}
			a.mu.Lock()
			delete(a.avatarPending, key)
			a.mu.Unlock()
		}
		if changed {
			a.mu.Lock()
			snapMap := make(map[string]ui.ImageSource, len(a.avatarCache))
			for k, v := range a.avatarCache {
				snapMap[k] = v
			}
			a.mu.Unlock()
			a.post(func() { a.AvatarImages.Set(snapMap) })
		}
	}()
}

// SetWallpaperFile loads a user-chosen image from disk, scales it to fit cleanly, and persists the path.
func (a *AppState) SetWallpaperFile(path string) error {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		a.ClearWallpaper()
		return nil
	}
	raw, err := os.ReadFile(trimmed)
	if err != nil {
		return err
	}
	bmp, err := ui.DecodeBitmapScaled(raw, 1440)
	if err != nil {
		return err
	}
	dim := a.WallpaperDim.Peek()
	if dim <= 0 {
		dim = 0.58
	}
	_ = SaveWallpaperConfig(a.Secrets, WallpaperConfig{Path: trimmed, Dim: dim})
	a.post(func() {
		a.WallpaperPath.Set(trimmed)
		a.WallpaperImage.Set(bmp)
	})
	return nil
}

// SetWallpaperDim adjusts the readability scrim opacity over a user-selected wallpaper.
func (a *AppState) SetWallpaperDim(dim float32) {
	if dim < 0.25 {
		dim = 0.25
	}
	if dim > 0.85 {
		dim = 0.85
	}
	_ = SaveWallpaperConfig(a.Secrets, WallpaperConfig{Path: a.WallpaperPath.Peek(), Dim: dim})
	a.post(func() { a.WallpaperDim.Set(dim) })
}

// ClearWallpaper resets the background to TinadecOffice's clean solid canvas.
func (a *AppState) ClearWallpaper() {
	_ = SaveWallpaperConfig(a.Secrets, WallpaperConfig{Path: "", Dim: a.WallpaperDim.Peek()})
	a.post(func() {
		a.WallpaperPath.Set("")
		a.WallpaperImage.Set(nil)
	})
}

func (a *AppState) streamEventsLoop(ctx context.Context, hostID string, client *api.Client) {
	for ctx.Err() == nil {
		a.mu.Lock()
		st := a.states[hostID]
		var after int64
		if st != nil {
			after = st.LastSeq
		}
		a.mu.Unlock()
		err := client.SubscribeCompanionEvents(ctx, after, func(evt api.SSEEvent) {
			if idSeq, perr := strconv.ParseInt(evt.ID, 10, 64); perr == nil && idSeq > 0 {
				a.mu.Lock()
				if cur := a.states[hostID]; cur != nil && idSeq > cur.LastSeq {
					cur.LastSeq = idSeq
				}
				a.mu.Unlock()
			}
			a.RefreshHost(hostID)
			a.mu.Lock()
			open := a.Chat.Peek()
			a.mu.Unlock()
			if open != nil && open.HostID == hostID {
				a.ReloadOpenChat()
			}
		})
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			time.Sleep(2 * time.Second)
		}
	}
}

func (a *AppState) apiFor(hostID string) *api.Client {
	a.mu.Lock()
	defer a.mu.Unlock()
	if rt, ok := a.runtimes[hostID]; ok {
		return rt.apiClient
	}
	return nil
}

// OpenBotRow opens the conversation associated with a Feed/Bots row and loads messages, topics, and approvals.
func (a *AppState) OpenBotRow(row BotRow) error {
	client := a.apiFor(row.HostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	convID := row.ConversationID
	if convID == "" && row.CompanionID != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		cv, err := client.EnsurePrivateConversation(ctx, row.CompanionID)
		if err != nil {
			return err
		}
		convID = cv.ID
	}
	chat := &OpenChat{
		HostID:         row.HostID,
		HostName:       row.HostName,
		CompanionID:    row.CompanionID,
		ConversationID: convID,
		Title:          row.Title,
		Avatar:         row.Avatar,
		Kind:           row.Kind,
	}
	a.post(func() { a.Chat.Set(chat) })
	a.reloadChat(chat)
	return nil
}

// OpenTopic switches the chat view into a context-isolated child topic.
func (a *AppState) OpenTopic(topic api.CompanionConversation) {
	cur := a.Chat.Peek()
	if cur == nil {
		return
	}
	parent := cur.ConversationID
	if topic.ParentConversationID != nil && *topic.ParentConversationID != "" {
		parent = *topic.ParentConversationID
	}
	next := &OpenChat{
		HostID:         cur.HostID,
		HostName:       cur.HostName,
		CompanionID:    cur.CompanionID,
		ConversationID: topic.ID,
		Title:          api.StringOr(topic.Title, i18n.T("话题", "Topic")),
		Kind:           "topic",
		ParentConvID:   parent,
		Paused:         topic.AutonomyPaused,
	}
	a.post(func() {
		a.TopicsSheetOpen.Set(false)
		a.Chat.Set(next)
	})
	a.reloadChat(next)
}

// CloseChat clears the active chat view.
func (a *AppState) CloseChat() {
	a.post(func() {
		a.Chat.Set(nil)
		a.ChatMessages.Set(nil)
		a.ChatTopics.Set(nil)
	})
}

// OpenAgentRow opens a full-screen interactive workspace Agent session chat.
func (a *AppState) OpenAgentRow(row AgentRow) error {
	if a.apiFor(row.HostID) == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	pid := ""
	if row.Session.ProjectID != nil {
		pid = *row.Session.ProjectID
	}
	chat := &OpenSessionChat{
		HostID:       row.HostID,
		HostName:     row.HostName,
		SessionID:    row.Session.ID,
		Title:        row.Session.Title,
		ProjectID:    pid,
		ProjectName:  row.Session.ProjectName,
		ProjectIcon:  row.ProjectIcon,
		ProjectColor: row.ProjectColor,
		Model:        row.Session.Model,
		Status:       row.Session.Status,
	}
	a.post(func() {
		a.SessionChat.Set(chat)
		a.SessionMessages.Set(nil)
		a.SessionApprovals.Set(nil)
	})
	a.reloadSession(chat)
	return nil
}

// CloseSessionChat closes the active workspace Agent session chat overlay.
func (a *AppState) CloseSessionChat() {
	a.post(func() {
		a.SessionChat.Set(nil)
		a.SessionMessages.Set(nil)
		a.SessionApprovals.Set(nil)
	})
}

// ReloadOpenSession fetches transcript messages and pending tool approvals for the open session.
func (a *AppState) ReloadOpenSession() {
	a.reloadSession(a.SessionChat.Peek())
}

func (a *AppState) reloadSession(cur *OpenSessionChat) {
	if cur == nil {
		return
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	msgs, _ := client.ListSessionMessages(ctx, cur.SessionID)
	rawApprovals, _ := client.ListSessionApprovals(ctx, cur.SessionID)
	pendingApprovals := make([]api.SessionApproval, 0, len(rawApprovals))
	for _, apr := range rawApprovals {
		if apr.Status == "" || apr.Status == "pending" {
			pendingApprovals = append(pendingApprovals, apr)
		}
	}
	a.post(func() {
		a.SessionMessages.Set(msgs)
		a.SessionApprovals.Set(pendingApprovals)
	})
}

// SendSessionMessage posts a user message directly to the open workspace Agent session.
func (a *AppState) SendSessionMessage(text string) error {
	cur := a.SessionChat.Peek()
	body := strings.TrimSpace(text)
	if cur == nil || body == "" {
		return nil
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	a.post(func() {
		a.SessionSending.Set(true)
		a.SessionDraft.Set("")
	})
	defer func() { a.post(func() { a.SessionSending.Set(false) }) }()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	reqID := fmt.Sprintf("mob-sess-%d", a.seqGen.Add(1))
	if _, err := client.PostSessionMessage(ctx, cur.SessionID, body, reqID); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.ReloadOpenSession()
	a.RefreshHost(cur.HostID)
	return nil
}

// DecideSessionApproval approves or rejects a pending tool approval directly inside the session chat.
func (a *AppState) DecideSessionApproval(approvalID, decision string) error {
	cur := a.SessionChat.Peek()
	if cur == nil {
		return nil
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := client.DecideApproval(ctx, approvalID, decision); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.ReloadOpenSession()
	a.RefreshHost(cur.HostID)
	if decision == "approved" {
		a.showToast(i18n.T("已批准执行", "Approved"))
	} else {
		a.showToast(i18n.T("已拒绝操作", "Rejected"))
	}
	return nil
}

// CreateWorkspaceSession creates a new Agent session in a project and opens it immediately.
func (a *AppState) CreateWorkspaceSession(projectID, title, openingPrompt string) error {
	hostID := a.firstConnectedHostID()
	if hostID == "" {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "no connected host")
	}
	client := a.apiFor(hostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sess, err := client.CreateSession(ctx, projectID, strings.TrimSpace(title))
	if err != nil {
		a.showToast(err.Error())
		return err
	}
	if prompt := strings.TrimSpace(openingPrompt); prompt != "" {
		_, _ = client.PostSessionMessage(ctx, sess.ID, prompt, fmt.Sprintf("mob-sess-%d", a.seqGen.Add(1)))
	}
	a.RefreshHost(hostID)
	a.post(func() {
		a.NewSessionSheetOpen.Set(false)
		a.NewSessionTitle.Set("")
		a.NewSessionPrompt.Set("")
	})
	hostName := hostID
	pIcon, pColor := "folder", "default"
	a.mu.Lock()
	if st := a.states[hostID]; st != nil {
		hostName = st.Record.Name
		for _, p := range st.Projects {
			if (sess.ProjectID != nil && p.ID == *sess.ProjectID) || p.Name == sess.ProjectName {
				if p.Icon != "" {
					pIcon = p.Icon
				}
				if p.Color != "" {
					pColor = p.Color
				}
				break
			}
		}
	}
	a.mu.Unlock()
	return a.OpenAgentRow(AgentRow{
		HostID:       hostID,
		HostName:     hostName,
		ProjectIcon:  pIcon,
		ProjectColor: pColor,
		Session:      sess,
	})
}

// ReloadOpenChat refreshes messages, topics, mandates, recruitments, and companion profile info.
func (a *AppState) ReloadOpenChat() {
	a.reloadChat(a.Chat.Peek())
}

func (a *AppState) reloadChat(cur *OpenChat) {
	if cur == nil {
		return
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	msgs, _ := client.ListMessages(ctx, cur.ConversationID, 0)
	parentID := cur.ConversationID
	if cur.Kind == "topic" && cur.ParentConvID != "" {
		parentID = cur.ParentConvID
	}
	topics, _ := client.ListTopics(ctx, parentID)
	recruits, _ := client.ListRecruitments(ctx)
	var mandates []api.CompanionMandate
	var memories []api.CompanionMemory
	var skills []api.CompanionSkill
	var plans []api.CompanionPlan
	var todos []api.CompanionTodo
	var schedules []api.CompanionSchedule
	if cur.CompanionID != "" {
		mandates, _ = client.ListMandates(ctx, cur.CompanionID)
		memories, _ = client.ListMemories(ctx, cur.CompanionID)
		skills, _ = client.ListSkills(ctx, cur.CompanionID)
		plans, _ = client.ListPlans(ctx, cur.CompanionID)
		todos, _ = client.ListTodos(ctx, cur.CompanionID)
		schedules, _ = client.ListSchedules(ctx, cur.CompanionID)
	}
	a.post(func() {
		a.ChatMessages.Set(msgs)
		a.ChatTopics.Set(topics)
		a.ChatMandates.Set(mandates)
		a.ChatRecruits.Set(recruits)
		a.ChatMemories.Set(memories)
		a.ChatSkills.Set(skills)
		a.ChatPlans.Set(plans)
		a.ChatTodos.Set(todos)
		a.ChatSchedules.Set(schedules)
	})
}

// SendChatMessage posts a user message to the active conversation with an idempotency key.
func (a *AppState) SendChatMessage(body string) error {
	cur := a.Chat.Peek()
	text := strings.TrimSpace(body)
	if cur == nil || text == "" {
		return nil
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	a.post(func() { a.ChatSending.Set(true) })
	defer func() { a.post(func() { a.ChatSending.Set(false) }) }()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	idemKey := fmt.Sprintf("mob-%d", a.seqGen.Add(1))
	if _, err := client.SendMessage(ctx, cur.ConversationID, text, idemKey); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.post(func() { a.ChatDraft.Set("") })
	a.ReloadOpenChat()
	a.RefreshHost(cur.HostID)
	return nil
}

// StartNewTopic creates a context-isolated topic under the active conversation and opens it.
func (a *AppState) StartNewTopic(title, body string) error {
	cur := a.Chat.Peek()
	if cur == nil {
		return nil
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "host not connected")
	}
	parentID := cur.ConversationID
	if cur.Kind == "topic" && cur.ParentConvID != "" {
		parentID = cur.ParentConvID
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	topic, err := client.StartTopic(ctx, parentID, strings.TrimSpace(title), strings.TrimSpace(body), fmt.Sprintf("topic-%d", a.seqGen.Add(1)))
	if err != nil {
		a.showToast(err.Error())
		return err
	}
	a.post(func() {
		a.TopicTitle.Set("")
		a.TopicBody.Set("")
	})
	a.OpenTopic(topic)
	return nil
}

// DecideMandate approves or denies a pending standing authorization.
func (a *AppState) DecideMandate(hostID, companionID, mandateID, decision string, revision int) error {
	client := a.apiFor(hostID)
	if client == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := client.DecideMandate(ctx, companionID, mandateID, decision, revision); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.RefreshHost(hostID)
	a.ReloadOpenChat()
	a.showToast(i18n.T("授权决策已同步", "Mandate decision saved"))
	return nil
}

// DecideRecruitment approves or denies a companion recruitment proposal.
func (a *AppState) DecideRecruitment(hostID, recruitmentID, decision string, revision int) error {
	client := a.apiFor(hostID)
	if client == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := client.DecideRecruitment(ctx, recruitmentID, decision, revision); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.RefreshHost(hostID)
	a.ReloadOpenChat()
	a.showToast(i18n.T("招募决策已同步", "Recruitment decision saved"))
	return nil
}

// CreateCompanion adds a new autonomous companion on the first connected host.
func (a *AppState) CreateCompanion(name, tagline string) error {
	hostID := a.firstConnectedHostID()
	if hostID == "" {
		return peer.NewProtocolError(peer.ErrDeviceOffline, "no connected host")
	}
	client := a.apiFor(hostID)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := client.CreateCompanion(ctx, strings.TrimSpace(name), strings.TrimSpace(tagline), "autonomous"); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.post(func() {
		a.NewBotName.Set("")
		a.NewBotTag.Set("")
		a.NewBotSheetOpen.Set(false)
	})
	a.RefreshHost(hostID)
	return nil
}

// CreateGroup creates a multi-companion group conversation on the first connected host.
func (a *AppState) CreateGroup(title string, memberIDs []string) error {
	hostID := a.firstConnectedHostID()
	if hostID == "" || len(memberIDs) == 0 {
		return nil
	}
	client := a.apiFor(hostID)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := client.CreateGroupConversation(ctx, strings.TrimSpace(title), memberIDs); err != nil {
		a.showToast(err.Error())
		return err
	}
	a.post(func() {
		a.NewGroupName.Set("")
		a.NewGroupPick.Clear()
		a.NewGroupSheetOpen.Set(false)
	})
	a.RefreshHost(hostID)
	return nil
}

// ToggleSchedule pauses or resumes a companion schedule.
func (a *AppState) ToggleSchedule(row ScheduleRow, enabled bool) {
	client := a.apiFor(row.HostID)
	if client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := client.SetScheduleEnabled(ctx, row.CompanionID, row.Schedule.ID, enabled); err == nil {
		a.RefreshHost(row.HostID)
	}
}

// TriggerSchedule runs a companion schedule immediately.
func (a *AppState) TriggerSchedule(row ScheduleRow) {
	client := a.apiFor(row.HostID)
	if client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := client.TriggerSchedule(ctx, row.CompanionID, row.Schedule.ID); err == nil {
		a.RefreshHost(row.HostID)
		a.showToast(i18n.T("已触发：", "Triggered: ") + row.Schedule.Title)
	}
}

// EmoteCompanion sends a tactile gesture event to a companion.
func (a *AppState) EmoteCompanion(hostID, companionID, gesture string) {
	client := a.apiFor(hostID)
	if client == nil || companionID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = client.Emote(ctx, companionID, gesture)
	a.showToast(i18n.T("已向伙伴发送互动", "Sent gesture to companion"))
}

// ToggleChatPause toggles autonomy pause for the active conversation.
func (a *AppState) ToggleChatPause() {
	cur := a.Chat.Peek()
	if cur == nil {
		return
	}
	client := a.apiFor(cur.HostID)
	if client == nil {
		return
	}
	nextPaused := !cur.Paused
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := client.ToggleConversationPause(ctx, cur.ConversationID, nextPaused); err == nil {
		updated := *cur
		updated.Paused = nextPaused
		a.post(func() { a.Chat.Set(&updated) })
		a.RefreshHost(cur.HostID)
	}
}

func (a *AppState) firstConnectedHostID() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, h := range a.hosts {
		if st := a.states[h.ID]; st != nil && st.Status == "connected" {
			return h.ID
		}
	}
	return ""
}

func (a *AppState) showToast(msg string) {
	a.post(func() { a.Toast.Set(msg) })
}

func (a *AppState) post(fn func()) {
	if a.Post != nil {
		a.Post(fn)
	} else {
		fn()
	}
}

func (a *AppState) publishSnapshot() {
	a.mu.Lock()
	snap := Snapshot{
		Hosts:      slices.Clone(a.hosts),
		HostStates: make(map[string]*HostState, len(a.states)),
	}
	for _, h := range a.hosts {
		src := a.states[h.ID]
		if src == nil {
			continue
		}
		cp := *src
		snap.HostStates[h.ID] = &cp
		if cp.Status == "connected" {
			snap.ConnectedHosts++
		}
		if cp.Status == "blocked" && snap.BlockedHost == nil {
			blocked := cp
			snap.BlockedHost = &blocked
		}

		// Map private conversation per companion and pending attention counts.
		privConv := make(map[string]api.CompanionConversation)
		for _, cv := range cp.Convs {
			if cv.Kind == "private" {
				for _, m := range cv.Members {
					if m.MemberKind == "companion" && m.CompanionID != nil {
						privConv[*m.CompanionID] = cv
					}
				}
			}
		}
		pendingByBot := make(map[string]int)
		for _, m := range cp.Mandates {
			if m.Status == "proposed" {
				pendingByBot[m.CompanionID]++
				snap.PendingMandates = append(snap.PendingMandates, m)
			}
		}
		for _, r := range cp.Recruits {
			if r.Status == "proposed" {
				pendingByBot[r.ProposerID]++
				snap.PendingRecruits = append(snap.PendingRecruits, r)
			}
		}

		botNames := make(map[string]string, len(cp.Companions))
		botAvatars := make(map[string]string, len(cp.Companions))
		for _, c := range cp.Companions {
			botNames[c.ID] = c.Name
			av := strings.TrimSpace(api.StringOr(c.Avatar, ""))
			botAvatars[c.ID] = av
			cv := privConv[c.ID]
			subtitle := api.StringOr(cv.LastMessagePreview, api.StringOr(c.Tagline, i18n.T("空闲待命", "Idle")))
			var lastAt time.Time
			if cv.LastMessageAt != nil {
				lastAt = *cv.LastMessageAt
			} else if c.LastActivityAt != nil {
				lastAt = *c.LastActivityAt
			}
			needs := pendingByBot[c.ID]
			snap.NeedsYouBots += needs
			snap.BotRows = append(snap.BotRows, BotRow{
				Key:            h.ID + ":bot:" + c.ID,
				HostID:         h.ID,
				HostName:       h.Name,
				Kind:           "bot",
				CompanionID:    c.ID,
				ConversationID: cv.ID,
				Title:          c.Name,
				Subtitle:       subtitle,
				Avatar:         av,
				Activity:       c.CurrentActivity,
				NeedsYou:       needs,
				LastAt:         lastAt,
				Offline:        cp.Status != "connected",
			})
		}

		for _, cv := range cp.Convs {
			if cv.Kind != "group" {
				continue
			}
			var names []string
			var avatars []string
			for _, m := range cv.Members {
				if m.MemberKind == "companion" {
					names = append(names, m.DisplayName)
					if m.CompanionID != nil {
						avatars = append(avatars, botAvatars[*m.CompanionID])
					} else {
						avatars = append(avatars, "")
					}
				}
			}
			var lastAt time.Time
			if cv.LastMessageAt != nil {
				lastAt = *cv.LastMessageAt
			}
			snap.BotRows = append(snap.BotRows, BotRow{
				Key:            h.ID + ":grp:" + cv.ID,
				HostID:         h.ID,
				HostName:       h.Name,
				Kind:           "group",
				ConversationID: cv.ID,
				Title:          api.StringOr(cv.Title, i18n.T("伙伴群聊", "Companion Group")),
				Subtitle:       api.StringOr(cv.LastMessagePreview, strings.Join(names, "、")),
				Activity:       "idle",
				MemberNames:    names,
				MemberAvatars:  avatars,
				LastAt:         lastAt,
				Offline:        cp.Status != "connected",
			})
		}

		projByID := make(map[string]api.ProjectSummary, len(cp.Projects))
		projByName := make(map[string]api.ProjectSummary, len(cp.Projects))
		for _, p := range cp.Projects {
			if p.ID != "" {
				projByID[p.ID] = p
			}
			if p.Name != "" {
				projByName[strings.ToLower(strings.TrimSpace(p.Name))] = p
			}
		}
		for _, s := range cp.Sessions {
			if s.Status == "waiting_approval" {
				snap.NeedsYouAgents++
			}
			pIcon, pColor := "folder", "default"
			if s.ProjectID != nil {
				if p, ok := projByID[*s.ProjectID]; ok {
					if p.Icon != "" {
						pIcon = p.Icon
					}
					if p.Color != "" {
						pColor = p.Color
					}
				}
			} else if p, ok := projByName[strings.ToLower(strings.TrimSpace(s.ProjectName))]; ok {
				if p.Icon != "" {
					pIcon = p.Icon
				}
				if p.Color != "" {
					pColor = p.Color
				}
			}
			snap.AgentRows = append(snap.AgentRows, AgentRow{
				HostID:       h.ID,
				HostName:     h.Name,
				ProjectIcon:  pIcon,
				ProjectColor: pColor,
				Session:      s,
			})
		}
		for _, sch := range cp.Schedules {
			snap.ScheduleRows = append(snap.ScheduleRows, ScheduleRow{
				HostID:        h.ID,
				HostName:      h.Name,
				CompanionID:   sch.CompanionID,
				CompanionName: botNames[sch.CompanionID],
				Schedule:      sch,
			})
		}
		snap.RecentActivity = append(snap.RecentActivity, cp.Activity...)
	}
	a.mu.Unlock()

	// Needs-you first, then most recently active (mirrors Orca MobileHomeBots ordering).
	sort.SliceStable(snap.BotRows, func(i, j int) bool {
		if snap.BotRows[i].NeedsYou != snap.BotRows[j].NeedsYou {
			return snap.BotRows[i].NeedsYou > snap.BotRows[j].NeedsYou
		}
		return snap.BotRows[i].LastAt.After(snap.BotRows[j].LastAt)
	})
	sort.SliceStable(snap.AgentRows, func(i, j int) bool {
		wi := agentStatusRank(snap.AgentRows[i].Session.Status)
		wj := agentStatusRank(snap.AgentRows[j].Session.Status)
		return wi < wj
	})
	sort.SliceStable(snap.RecentActivity, func(i, j int) bool {
		return snap.RecentActivity[i].CreatedAt.After(snap.RecentActivity[j].CreatedAt)
	})

	a.post(func() { a.Snapshot.Set(snap) })
}

func agentStatusRank(status string) int {
	switch status {
	case "waiting_approval":
		return 0
	case "running":
		return 1
	case "failed":
		return 2
	case "idle":
		return 3
	default:
		return 4
	}
}

// Unused helper guard for http references in tests.
var _ = http.StatusOK
