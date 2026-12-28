package uiapp

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func hasText(tester *ui.Tester, needle string) bool {
	return slices.ContainsFunc(tester.Texts(), func(s string) bool {
		return strings.Contains(s, needle)
	})
}

func TestFiveTabsAndCompanionFlow(t *testing.T) {
	i18n.SetLocale(i18n.ZhCN)
	state := store.NewAppState(store.NewMemorySecrets())
	defer state.Close()

	// Marshal all background signal updates onto this test goroutine (matching MyGo's single UI thread).
	uiQueue := make(chan func(), 256)
	state.Post = func(fn func()) {
		select {
		case uiQueue <- fn:
		default:
		}
	}
	drainUI := func() {
		for {
			select {
			case fn := <-uiQueue:
				fn()
			default:
				return
			}
		}
	}

	// Start real in-process mock mTLS host so all 5 tabs show live data.
	if err := state.StartDemoHost(); err != nil {
		t.Fatalf("StartDemoHost: %v", err)
	}
	drainUI()

	tester := ui.NewTester(RootView(state), 430, 900)
	defer tester.Close()
	tester.Frame()

	// Verify all 5 floating bottom navigation labels are present.
	for _, label := range []string{"动态", "伙伴", "会话", "用量", "自动化"} {
		if !hasText(tester, label) {
			t.Fatalf("missing bottom tab %q in %v", label, tester.Texts())
		}
	}
	// Feed promotes Tina & pending approval above computers (clean minimalist home, no cluttered demo chips).
	if !hasText(tester, "Tina") || !hasText(tester, "待你审批") {
		t.Fatalf("Feed missing companion/approval content: %v", tester.Texts())
	}

	// Verify seeded companions carry TinadecOffice built-in vector presets (`vector:<shape>:<ink>`).
	snap0 := state.Snapshot.Peek()
	if len(snap0.BotRows) < 3 || snap0.BotRows[0].Avatar != "vector:whale:indigo" {
		t.Fatalf("expected built-in TinadecOffice vector avatar on Tina, got %+v", snap0.BotRows)
	}
	tester.Frame()

	// Switch materials and light/dark mode live without panic.
	state.MaterialMode.Set(string(MaterialAcrylic))
	tester.Frame()
	state.DarkTheme.Set(false)
	tester.Frame()
	state.MonetSeed.Set("teal")
	tester.Frame()
	state.DarkTheme.Set(true)
	state.MaterialMode.Set(string(MaterialLiquidGlass))
	tester.Frame()

	// Switch across all remaining tabs, advancing through animated mid-flight & settled frames.
	for _, tc := range []struct {
		tab    int
		expect string
	}{
		{store.TabBots, "移动端攻坚群"},
		{store.TabAgents, "peerPolicyGuard"},
		{store.TabUsage, "Claude"},
		{store.TabAutomations, "每日晨间伙伴简报"},
	} {
		state.ActiveTab.Set(tc.tab)
		tester.Advance(64 * time.Millisecond)  // mid-spring slide/fade frame
		tester.Advance(450 * time.Millisecond) // settled frame
		if !hasText(tester, tc.expect) {
			t.Fatalf("tab %d missing expected text %q; got %v", tc.tab, tc.expect, tester.Texts())
		}
	}

	// Open companion chat overlay (slides in from right) and close it cleanly.
	snap := state.Snapshot.Peek()
	if len(snap.BotRows) == 0 {
		t.Fatal("expected seeded bot rows")
	}
	if err := state.OpenBotRow(snap.BotRows[0]); err != nil {
		t.Fatalf("OpenBotRow: %v", err)
	}
	drainUI()
	tester.Advance(80 * time.Millisecond)
	tester.Advance(500 * time.Millisecond)
	if !hasText(tester, "Tina") {
		t.Fatalf("chat overlay missing title: %v", tester.Texts())
	}
	state.CloseChat()
	drainUI()
	tester.Advance(500 * time.Millisecond)

	// Open interactive workspace Agent session chat directly (without going through a companion),
	// approve pending tool call, send a live message, and create a brand-new session.
	if len(snap.AgentRows) == 0 {
		t.Fatal("expected seeded agent session rows")
	}
	if err := state.OpenAgentRow(snap.AgentRows[0]); err != nil {
		t.Fatalf("OpenAgentRow: %v", err)
	}
	drainUI()
	tester.Advance(500 * time.Millisecond)
	if !hasText(tester, "peerPolicyGuard") || !hasText(tester, "等待批准操作") {
		t.Fatalf("session chat overlay missing transcript or approval card: %v", tester.Texts())
	}
	if err := state.SendSessionMessage("请补充 companion_mode 的边界单测"); err != nil {
		t.Fatalf("SendSessionMessage: %v", err)
	}
	drainUI()
	tester.Frame()
	if !hasText(tester, "请补充 companion_mode 的边界单测") {
		t.Fatalf("session chat missing sent user message: %v", tester.Texts())
	}
	if aprs := state.SessionApprovals.Peek(); len(aprs) > 0 {
		if err := state.DecideSessionApproval(aprs[0].ID, "approved"); err != nil {
			t.Fatalf("DecideSessionApproval: %v", err)
		}
		drainUI()
		tester.Frame()
		if len(state.SessionApprovals.Peek()) != 0 {
			t.Fatalf("expected pending approvals cleared after decision, got %d", len(state.SessionApprovals.Peek()))
		}
	}
	state.CloseSessionChat()
	drainUI()
	tester.Advance(500 * time.Millisecond)

	// Verify creating a brand-new workspace session from mobile works end-to-end.
	if err := state.CreateWorkspaceSession("proj-tinadec", "移动端新建测试会话", "帮我检查 mobile 测试覆盖率"); err != nil {
		t.Fatalf("CreateWorkspaceSession: %v", err)
	}
	drainUI()
	if state.SessionChat.Peek() == nil || state.SessionChat.Peek().Title != "移动端新建测试会话" {
		t.Fatalf("CreateWorkspaceSession did not open new session: %+v", state.SessionChat.Peek())
	}
	state.CloseSessionChat()
	drainUI()
	tester.Advance(500 * time.Millisecond)

	// Verify Usage tab renders real /api/v1/model-invocations breakdown and Used/Remaining toggle.
	state.ActiveTab.Set(store.TabUsage)
	tester.Advance(450 * time.Millisecond)
	if !hasText(tester, "claude-sonnet-4") || !hasText(tester, "未上报 token") {
		t.Fatalf("Usage tab missing model invocation breakdown: %v", tester.Texts())
	}
	state.UsageDisplay.Set("remaining")
	tester.Frame()
	if !hasText(tester, "剩余") {
		t.Fatalf("Usage tab did not reflect remaining display mode: %v", tester.Texts())
	}

	// Verify Orca-grade multi-page animated Settings navigation.
	for _, tc := range []struct {
		page   string
		expect string
	}{
		{"root", "Lincube"},
		{"account", "Denv"},
		{"network", "官方中继"},
		{"appearance", "选择壁纸图片"},
		{"notifications", "伙伴授权与招募审批"},
		{"chat", "触感反馈"},
		{"security", "本机 mTLS"},
		{"diagnostics", "连接与握手日志"},
		{"about", "tinadec-peer-http/1"},
	} {
		state.OpenSettings(tc.page)
		drainUI()
		tester.Advance(450 * time.Millisecond)
		if !hasText(tester, tc.expect) {
			t.Fatalf("settings page %q missing expected text %q; got %v", tc.page, tc.expect, tester.Texts())
		}
	}
	state.CloseSettings()
	drainUI()
	tester.Advance(450 * time.Millisecond)

	// Verify user-selectable wallpaper loads, renders with scrim, and resets cleanly to solid canvas.
	wpImg := image.NewRGBA(image.Rect(0, 0, 16, 16))
	wpImg.Set(0, 0, color.RGBA{R: 40, G: 80, B: 120, A: 255})
	var wpBuf bytes.Buffer
	_ = png.Encode(&wpBuf, wpImg)
	wpFile := filepath.Join(t.TempDir(), "desk-wallpaper.png")
	if err := os.WriteFile(wpFile, wpBuf.Bytes(), 0o600); err != nil {
		t.Fatalf("WriteFile wallpaper: %v", err)
	}
	if err := state.SetWallpaperFile(wpFile); err != nil {
		t.Fatalf("SetWallpaperFile: %v", err)
	}
	drainUI()
	state.OpenSettings("appearance")
	drainUI()
	tester.Advance(450 * time.Millisecond)
	if !hasText(tester, "desk-wallpaper.png") || !hasText(tester, "恢复纯色背景") {
		t.Fatalf("Appearance page missing active wallpaper controls: %v", tester.Texts())
	}
	state.ClearWallpaper()
	drainUI()
	tester.Frame()
	if state.WallpaperImage.Peek() != nil {
		t.Fatal("expected nil wallpaper image after ClearWallpaper")
	}
	state.CloseSettings()
	drainUI()
	tester.Advance(450 * time.Millisecond)

	// Verify Android system Back gesture pops Settings subpage -> root -> closed cleanly.
	state.OpenSettings("network")
	drainUI()
	tester.Advance(450 * time.Millisecond)
	tester.Key(0, ui.KeyBack)
	drainUI()
	if state.SettingsPage.Peek() != "root" {
		t.Fatalf("expected KeyBack to pop network -> root, got %q", state.SettingsPage.Peek())
	}
	tester.Key(0, ui.KeyBack)
	drainUI()
	if state.SettingsPage.Peek() != "" {
		t.Fatalf("expected second KeyBack to close Settings, got %q", state.SettingsPage.Peek())
	}
	tester.Advance(450 * time.Millisecond)

	// Verify 2-step pairing fingerprint confirmation flow.
	fp := strings.Repeat("1a", 32)
	if err := state.PreparePairingInput("tinadec://pair?host=192.168.1.9&port=48735&code=654321&fp=" + fp + "&name=OfficePC&relay=relay%2Bhttps%3A%2F%2Frelay.lincube.top"); err != nil {
		t.Fatalf("PreparePairingInput: %v", err)
	}
	drainUI()
	if state.PairConfirm.Peek() == nil || state.PairConfirm.Peek().Name != "OfficePC" {
		t.Fatalf("expected staged PairConfirm payload, got %+v", state.PairConfirm.Peek())
	}
}

func TestMonetPaletteEngine(t *testing.T) {
	// Default Office monochrome palette uses pure neutral Orca/Office surfaces (no muddy color tint).
	darkZinc := GenerateOfficePalette("neutral", color.NRGBA{}, true)
	if darkZinc.Canvas.R != 0x0A || darkZinc.Canvas.G != 0x0A || darkZinc.Canvas.B != 0x0A {
		t.Fatalf("expected #0A0A0A dark Office canvas, got %+v", darkZinc.Canvas)
	}
	lightZinc := GenerateOfficePalette("neutral", color.NRGBA{}, false)
	if lightZinc.Canvas.R != 0xF5 || lightZinc.Canvas.G != 0xF5 || lightZinc.Canvas.B != 0xF5 {
		t.Fatalf("expected #F5F5F5 light Office grouped canvas, got %+v", lightZinc.Canvas)
	}
	// Empty OS accent falls back to non-purple default blue (#2F80ED) in system mode.
	fallback := ResolvePresetSeed("system", color.NRGBA{})
	if fallback.R != 0x2F || fallback.G != 0x80 || fallback.B != 0xED {
		t.Fatalf("unexpected fallback seed: %+v", fallback)
	}
	sky := GenerateMonetPalette(ResolvePresetSeed("sky", color.NRGBA{}), true)
	teal := GenerateMonetPalette(ResolvePresetSeed("teal", color.NRGBA{}), true)
	if sky.Primary == teal.Primary {
		t.Fatalf("expected distinct Monet accent primaries for sky and teal seeds")
	}
	if sky.Canvas != darkZinc.Canvas {
		t.Fatalf("chromatic accents must preserve clean neutral Office canvas")
	}
	light := GenerateMonetPalette(ResolvePresetSeed("amber", color.NRGBA{}), false)
	if light.Dark || light.Text.R > 40 {
		t.Fatalf("expected dark ink on light Office surface, got %+v", light.Text)
	}
}

func TestCompanionVectorCatalogMatchesDesktop(t *testing.T) {
	if len(companionCharacters) != 20 {
		t.Fatalf("expected 20 TinadecOffice built-in vector characters, got %d", len(companionCharacters))
	}
	if len(companionInks) != 13 {
		t.Fatalf("expected 13 TinadecOffice curated inks, got %d", len(companionInks))
	}
	look := ResolveCompanionVectorLook("vector:whale:aurora", "cmp-tina", "Tina")
	if look.Shape != "whale" || look.Color != "aurora" {
		t.Fatalf("unexpected parsed vector look: %+v", look)
	}
	// Every built-in character and ink (including aurora gradient + whale belly paint + masks) must compile cleanly.
	for _, ch := range companionCharacters {
		for _, dark := range []bool{false, true} {
			svg := companionVectorSVG(ch.ID, "indigo", dark)
			if svg == nil || svg == iconBots {
				t.Fatalf("failed to compile vector SVG for character %q dark=%v", ch.ID, dark)
			}
		}
	}
	if svg := companionVectorSVG("whale", "aurora", true); svg == nil || svg == iconBots {
		t.Fatal("failed to compile aurora gradient whale vector SVG")
	}
}

func TestNotchAndSafeAreaEdgeToEdge(t *testing.T) {
	i18n.SetLocale(i18n.ZhCN)
	state := store.NewAppState(store.NewMemorySecrets())
	defer state.Close()

	uiQueue := make(chan func(), 256)
	state.Post = func(fn func()) {
		select {
		case uiQueue <- fn:
		default:
		}
	}
	drainUI := func() {
		for {
			select {
			case fn := <-uiQueue:
				fn()
			default:
				return
			}
		}
	}
	if err := state.StartDemoHost(); err != nil {
		t.Fatalf("StartDemoHost: %v", err)
	}
	drainUI()

	tester := ui.NewTester(RootView(state), 430, 900)
	defer tester.Close()
	// Simulate modern notched / Dynamic Island / punch-hole phone: Top=54dp, Bottom=34dp.
	tester.SetInsets(54, 0, 34, 0)
	tester.Frame()

	// 1. Settings button in Feed header MUST start completely below the 54dp top notch!
	setBtn, ok := tester.Find("设置")
	if !ok {
		t.Fatal("missing Settings button")
	}
	if setBtn.Y < 54 {
		t.Fatalf("Feed header button clipped into top notch: Y=%v (want >= 54)", setBtn.Y)
	}

	// 2. Floating tab bar MUST sit completely above the 34dp bottom gesture/home indicator!
	feedTab, ok := tester.Find("动态")
	if !ok {
		t.Fatal("missing Feed tab")
	}
	if feedTab.Y+feedTab.H > 900-34 {
		t.Fatalf("Floating tab bar overlaps bottom home indicator: bottom=%v (want <= %v)", feedTab.Y+feedTab.H, 900-34)
	}

	// 3. Light mode notch & bottom gesture areas MUST bleed #F5F5F5 edge-to-edge (ZERO black letterbox bars!).
	//    Advance past animColorMorph (280ms Oklab canvas transition) so both the unanimated top notch
	//    scrim and the animated bottom canvas settle before sampling.
	state.DarkTheme.Set(false)
	tester.Advance(500 * time.Millisecond)
	imgLight := tester.Image()
	topPx := imgLight.RGBAAt(215, 10)
	botPx := imgLight.RGBAAt(215, 890)
	botCanvasPx := imgLight.RGBAAt(10, 890)
	if topPx.R < 230 || topPx.G < 230 || topPx.B < 230 {
		t.Fatalf("Light mode top notch pixel is dark/letterboxed: %+v (expected ~#F5F5F5)", topPx)
	}
	if botPx.R < 230 || botPx.G < 230 || botPx.B < 230 {
		t.Fatalf("Light mode bottom gesture pixel is dark/letterboxed: %+v (expected ~#F5F5F5)", botPx)
	}
	if botCanvasPx.R < 230 || botCanvasPx.G < 230 || botCanvasPx.B < 230 {
		t.Fatalf("Light mode bottom canvas corner pixel is dark/letterboxed: %+v (expected ~#F5F5F5)", botCanvasPx)
	}

	// 4. Open interactive Agent Session Chat: Back button MUST clear the 54dp notch, and when soft
	//    keyboard rises (Bottom=320dp), the Send button MUST lift above the keyboard!
	snap := state.Snapshot.Peek()
	if err := state.OpenAgentRow(snap.AgentRows[0]); err != nil {
		t.Fatalf("OpenAgentRow: %v", err)
	}
	drainUI()
	tester.Advance(500 * time.Millisecond)
	backBtn, ok := tester.Find("返回")
	if !ok || backBtn.Y < 54 {
		t.Fatalf("Session Chat back button clipped into top notch: ok=%v box=%+v", ok, backBtn)
	}
	tester.SetInsets(54, 0, 320, 0) // mobile soft keyboard open
	tester.Frame()
	sendBtn, ok := tester.Find("发送")
	if !ok || sendBtn.Y+sendBtn.H > 900-320 {
		t.Fatalf("Session Chat composer covered by soft keyboard: ok=%v bottom=%v (want <= 580)", ok, sendBtn.Y+sendBtn.H)
	}

	// Optional visual audit dump when NOTCH_AUDIT_DIR is set.
	if outDir := os.Getenv("NOTCH_AUDIT_DIR"); outDir != "" {
		save := func(name string) {
			var buf bytes.Buffer
			_ = png.Encode(&buf, tester.Image())
			_ = os.WriteFile(filepath.Join(outDir, name), buf.Bytes(), 0o600)
		}
		tester.SetInsets(54, 0, 34, 0)
		tester.Frame()
		save("notch_session_light.png")
		state.CloseSessionChat()
		drainUI()
		tester.Advance(500 * time.Millisecond)
		save("notch_feed_light.png")
		state.DarkTheme.Set(true)
		tester.Advance(500 * time.Millisecond)
		save("notch_feed_dark.png")
	}
}
