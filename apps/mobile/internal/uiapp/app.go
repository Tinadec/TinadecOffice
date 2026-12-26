package uiapp

import (
	"fmt"
	"runtime"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

// RootView renders the full animated 5-tab floating Liquid Glass mobile experience:
//   - Persistent breathing Monet ambient glow canvas
//   - Persistent 5-tab stage with directional spring slide + fade (keeps scroll positions!)
//   - Subtle background depth scale-down when Companion Chat pushes in from the right
//   - Persistent floating Liquid Glass pill bar with a velocity-preserving sliding lens
//   - Animated toast pill and native mobile sheets
func RootView(a *store.AppState) func() {
	return func() {
		ui.Box().Style(s.Width(s.Fill), s.Height(s.Fill), s.Overflow(s.Clip)).Children(func() {
			// 1. Living breathing Monet wallpaper orbs (GPU paint-time keyframes).
			renderAmbientCanvas(a)

			// 2. Persistent 5-tab stage recedes smoothly behind pushed Companion Chat or Settings.
			anyOverlay := func() bool { return a.Chat.Get() != nil || a.SettingsPage.Get() != "" }
			stageScale := ui.Spring(func() float32 {
				if anyOverlay() {
					return 0.94
				}
				return 1.0
			}, springHero.Spring)
			stageX := ui.Spring(func() float32 {
				if anyOverlay() {
					return -28
				}
				return 0
			}, springHero.Spring)
			stageOpacity := ui.AnimateTo(func() float32 {
				if anyOverlay() {
					return 0.45
				}
				return 1.0
			}, animFadeFast)

			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				ui.LivePose(ui.AnimatedPose{X: stageX, Scale: stageScale}),
				ui.LiveOpacity(stageOpacity),
			).PassThrough(anyOverlay).Children(func() {
				renderAnimatedTabLayer(a, store.TabFeed, renderFeedTab)
				renderAnimatedTabLayer(a, store.TabBots, renderBotsTab)
				renderAnimatedTabLayer(a, store.TabAgents, renderAgentsTab)
				renderAnimatedTabLayer(a, store.TabUsage, renderUsageTab)
				renderAnimatedTabLayer(a, store.TabAutomations, renderAutomationsTab)
			})

			// 3. Persistent floating Liquid Glass / Acrylic bottom tab bar (never rebuilt on switch!).
			renderPersistentFloatingTabBar(a)

			// 4. Full-screen Companion Chat pushes smoothly in from the right & slides back on close.
			chatOpen := func() bool { return a.Chat.Get() != nil }
			lastChat := ui.NewSignal[*store.OpenChat](nil)
			ui.Effect(func() {
				if c := a.Chat.Get(); c != nil {
					lastChat.Set(c)
				}
			})
			chatX := ui.Spring(func() float32 {
				if chatOpen() {
					return 0
				}
				return 440
			}, springHero.Spring)
			chatOpacity := ui.AnimateTo(func() float32 {
				if chatOpen() {
					return 1
				}
				return 0
			}, animFadeFast)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				ui.LivePose(ui.AnimatedPose{X: chatX}),
				ui.LiveOpacity(chatOpacity),
				s.Dynamic(func() s.Attr {
					return s.Background(currentPalette(a).Canvas)
				}),
			).PassThrough(func() bool { return !chatOpen() }).Hidden(func() bool {
				return !chatOpen() && chatOpacity.Get() <= 0.01
			}).Children(func() {
				ui.Dynamic(func() {
					chat := lastChat.Get()
					if chat == nil {
						return
					}
					_ = a.Locale.Get()
					renderChatOverlay(a, currentPalette(a), currentMaterial(a), chat)
				})
			})

			// 4b. Full-screen multi-page Settings stack pushes smoothly from the right.
			settingsOpen := func() bool { return a.SettingsPage.Get() != "" }
			lastSettingsPage := ui.NewSignal("root")
			ui.Effect(func() {
				if pg := a.SettingsPage.Get(); pg != "" {
					lastSettingsPage.Set(pg)
				}
			})
			settingsX := ui.Spring(func() float32 {
				if settingsOpen() {
					return 0
				}
				return 440
			}, springHero.Spring)
			settingsOpacity := ui.AnimateTo(func() float32 {
				if settingsOpen() {
					return 1
				}
				return 0
			}, animFadeFast)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				ui.LivePose(ui.AnimatedPose{X: settingsX}),
				ui.LiveOpacity(settingsOpacity),
				s.Dynamic(func() s.Attr {
					return s.Background(currentPalette(a).Canvas)
				}),
			).PassThrough(func() bool { return !settingsOpen() }).Hidden(func() bool {
				return !settingsOpen() && settingsOpacity.Get() <= 0.01
			}).Children(func() {
				ui.Dynamic(func() {
					_ = a.Locale.Get()
					renderSettingsOverlay(a, currentPalette(a), currentMaterial(a), lastSettingsPage.Get())
				})
			})

			// 5. Floating toast pill with smooth rise-in / drop-out animation.
			ui.Dynamic(func() {
				msg := a.Toast.Get()
				if msg == "" {
					return
				}
				pal := currentPalette(a)
				mat := currentMaterial(a)
				pill := ui.Row().Style(
					s.Position(s.Absolute),
					s.Left(16),
					s.Right(16),
					s.Bottom(94),
					s.Padding(10, 14),
					s.Radius(16),
					s.Align(s.Center),
					s.Gap(8),
					s.Enter(s.Y(18), s.Scale(0.95), s.Opacity(0)),
					s.Exit(s.Y(10), s.Opacity(0)),
					ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Opacity: true}),
				)
				applyChromeMaterial(pill, pal, mat, pal.GlassTint, false)
				pill.Children(func() {
					ui.Text(msg).Style(s.FontSize(12), s.TextColor(pal.Text), s.Grow(1), s.MaxLines(2))
					ui.Icon(iconClose).Style(s.Width(14), s.Height(14), s.TextColor(pal.Muted), s.Cursor(s.CursorPointer)).OnClick(func() {
						a.Toast.Set("")
					})
				})
			})

			renderAllSheets(a)
		})
	}
}

func renderAnimatedTabLayer(a *store.AppState, idx int, body func(*store.AppState, MonetPalette, MaterialMode)) {
	isActive := func() bool { return a.ActiveTab.Get() == idx }

	x := ui.Spring(func() float32 {
		cur := a.ActiveTab.Get()
		if cur == idx {
			return 0
		}
		if idx < cur {
			return -42
		}
		return 42
	}, springPage.Spring)
	scale := ui.Spring(func() float32 {
		if isActive() {
			return 1.0
		}
		return 0.965
	}, springPage.Spring)
	opacity := ui.AnimateTo(func() float32 {
		if isActive() {
			return 1.0
		}
		return 0.0
	}, animFadeFast)

	ui.Box().Style(
		s.Position(s.Absolute),
		s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
		ui.LivePose(ui.AnimatedPose{X: x, Scale: scale}),
		ui.LiveOpacity(opacity),
	).PassThrough(func() bool {
		return !isActive()
	}).Hidden(func() bool {
		return !isActive() && opacity.Get() <= 0.01
	}).Children(func() {
		ui.Dynamic(func() {
			_ = a.Locale.Get()
			body(a, currentPalette(a), currentMaterial(a))
		})
	})
}

// Launch syncs the live OS accent color (Windows DWM / macOS / Android Monet) and opens the window.
func Launch(a *store.AppState) {
	if prefs := mygo.Theme.Preferences(); prefs.Accent.A != 0 {
		a.SystemAccent.Set(prefs.Accent)
	}
	if runtime.GOOS == "ios" || runtime.GOOS == "android" {
		launchNativeTabs(a)
		return
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:     "TinadecOffice Mobile Preview",
		Width:     430,
		Height:    900,
		MinWidth:  360,
		MinHeight: 640,
		Content:   ui.View(RootView(a)),
	})
	a.Post = func(fn func()) { win.Update(fn) }
	win.Show()
}

func launchNativeTabs(a *store.AppState) {
	makeTabWindow := func(title string, tabIdx int, body func(*store.AppState, MonetPalette, MaterialMode)) *mygo.Window {
		return mygo.NewWindow(mygo.WindowOptions{
			Title:  title,
			Hidden: true,
			Content: ui.View(func() {
				ui.Box().Style(s.Width(s.Fill), s.Height(s.Fill), s.Overflow(s.Clip)).Children(func() {
					renderAmbientCanvas(a)
					ui.Dynamic(func() {
						pal := currentPalette(a)
						mat := currentMaterial(a)
						if chat := a.Chat.Get(); chat != nil && a.ActiveTab.Get() == tabIdx {
							renderChatOverlay(a, pal, mat, chat)
							return
						}
						body(a, pal, mat)
					})
					renderAllSheets(a)
				})
			}),
		})
	}

	feedWin := makeTabWindow(i18n.T("动态", "Feed"), store.TabFeed, renderFeedTab)
	botsWin := makeTabWindow(i18n.T("伙伴", "Bots"), store.TabBots, renderBotsTab)
	agentsWin := makeTabWindow(i18n.T("会话", "Agents"), store.TabAgents, renderAgentsTab)
	usageWin := makeTabWindow(i18n.T("用量", "Usage"), store.TabUsage, renderUsageTab)
	autoWin := makeTabWindow(i18n.T("自动化", "Automations"), store.TabAutomations, renderAutomationsTab)

	a.Post = func(fn func()) { feedWin.Update(fn) }

	tabs, err := mygo.NewTabs(
		mygo.TabItem{Title: i18n.T("动态", "Feed"), Symbol: "tray.full", Icon: TabIconPNG("feed"), Window: feedWin},
		mygo.TabItem{Title: i18n.T("伙伴", "Bots"), Symbol: "bubble.left.and.bubble.right", Icon: TabIconPNG("bots"), Window: botsWin},
		mygo.TabItem{Title: i18n.T("会话", "Agents"), Symbol: "terminal", Icon: TabIconPNG("agents"), Window: agentsWin},
		mygo.TabItem{Title: i18n.T("用量", "Usage"), Symbol: "gauge", Icon: TabIconPNG("usage"), Window: usageWin},
		mygo.TabItem{Title: i18n.T("自动化", "Automations"), Symbol: "clock", Icon: TabIconPNG("automations"), Window: autoWin},
	)
	if err != nil {
		feedWin.Show()
		return
	}
	tabs.OnSelect(func(idx int) { a.ActiveTab.Set(idx) })
	ui.Effect(func() {
		snap := a.Snapshot.Get()
		if snap.NeedsYouBots > 0 {
			tabs.SetBadge(store.TabBots, fmt.Sprintf("%d", snap.NeedsYouBots))
		} else {
			tabs.SetBadge(store.TabBots, "")
		}
		if snap.NeedsYouAgents > 0 {
			tabs.SetBadge(store.TabAgents, fmt.Sprintf("%d", snap.NeedsYouAgents))
		} else {
			tabs.SetBadge(store.TabAgents, "")
		}
	})
}
