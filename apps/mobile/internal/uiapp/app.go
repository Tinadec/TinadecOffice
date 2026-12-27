package uiapp

import (
	"fmt"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/store"
)

// RootView renders the unified animated 5-tab mobile experience identically across
// Android, iOS, and Desktop preview:
//   - Clean TinadecOffice solid canvas (or optional user-selected wallpaper)
//   - Persistent 5-tab stage with directional spring slide + fade (keeps scroll positions!)
//   - Persistent floating Liquid Glass / Acrylic / Solid capsule bottom bar
//   - Full-screen right-slide overlays for Companion Chat, interactive Agent Session Chat, and 8-page Settings
//   - Native Android Back gesture (ui.KeyBack) support across sheets and overlays
func RootView(a *store.AppState) func() {
	return func() {
		// Keep MyGo's native ui.Theme & mobile system status/navigation bar icon colors
		// strictly synced with DarkTheme & Monet palette so Liquid Glass uses true optical
		// curves and status bar icons (clock/battery in the notch) always have crisp contrast.
		ctx := ui.Current()
		ui.Effect(func() {
			pal := currentPalette(a)
			var th ui.Theme
			if pal.Dark {
				th = *ui.DarkTheme()
			} else {
				th = *ui.LightTheme()
			}
			th.Dark = pal.Dark
			th.Background = pal.Canvas
			th.Surface = pal.CardSolid
			th.Text = pal.Text
			th.TextMuted = pal.Muted
			th.Border = pal.Border
			th.Accent = pal.Primary
			ctx.SetTheme(&th)
			if pal.Dark {
				mygo.SystemBars.SetStyle(mygo.BarStyleLight)
			} else {
				mygo.SystemBars.SetStyle(mygo.BarStyleDark)
			}
		})

		ui.Shortcut(0, ui.KeyBack, func() {
			switch {
			case a.PairSheetOpen.Peek():
				a.PairSheetOpen.Set(false)
			case a.NewBotSheetOpen.Peek():
				a.NewBotSheetOpen.Set(false)
			case a.NewGroupSheetOpen.Peek():
				a.NewGroupSheetOpen.Set(false)
			case a.NewSessionSheetOpen.Peek():
				a.NewSessionSheetOpen.Set(false)
			case a.TopicsSheetOpen.Peek():
				a.TopicsSheetOpen.Set(false)
			case a.BotInfoSheetOpen.Peek():
				a.BotInfoSheetOpen.Set(false)
			case a.SessionSheetOpen.Peek():
				a.SessionSheetOpen.Set(false)
			case a.SettingsPage.Peek() == "root":
				a.CloseSettings()
			case a.SettingsPage.Peek() != "":
				a.OpenSettings("root")
			case a.SessionChat.Peek() != nil:
				a.CloseSessionChat()
			case a.Chat.Peek() != nil:
				a.CloseChat()
			case a.ActiveTab.Peek() != store.TabFeed:
				a.ActiveTab.Set(store.TabFeed)
			}
		})

		// Full-bleed edge-to-edge root container (direct Position Absolute child of engine root)
		// so canvas, custom wallpaper, overlays, and scrolling lists extend seamlessly behind the
		// notch / Dynamic Island / punch-hole cutout and bottom gesture bar with ZERO letterbox bars.
		safe := ctx.SafeArea()
		ui.Box().Style(
			s.Position(s.Absolute),
			s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
			s.Overflow(s.Clip),
			s.Dynamic(func() s.Attr {
				return s.Background(currentPalette(a).Canvas)
			}),
		).Children(func() {
			// 1. Clean solid canvas or user-chosen wallpaper.
			renderAmbientCanvas(a)

			// 2. Persistent 5-tab stage recedes smoothly behind pushed overlays.
			anyOverlay := func() bool {
				return a.Chat.Get() != nil || a.SessionChat.Get() != nil || a.SettingsPage.Get() != ""
			}
			stageScale := ui.Spring(func() float32 {
				if anyOverlay() {
					return 0.95
				}
				return 1.0
			}, springHero.Spring)
			stageX := ui.Spring(func() float32 {
				if anyOverlay() {
					return -24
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

			// 2b. Clean top status-bar / notch fade so scrolling cards glide smoothly under the
			// cutout & status clock while preserving pure pal.Canvas color inside the notch.
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0),
				s.Dynamic(func() s.Attr {
					top := safe.Get().Top
					if top <= 0 || anyOverlay() {
						return s.Height(0)
					}
					pal := currentPalette(a)
					topCol := pal.Canvas
					if a.WallpaperImage.Get() != nil {
						topCol = s.RGBA(pal.Canvas.R, pal.Canvas.G, pal.Canvas.B, 0.55)
					}
					return s.Of(
						s.Height(top+8),
						ui.GradientFill(ui.LinearGradient{
							From:  topCol,
							To:    s.RGBA(pal.Canvas.R, pal.Canvas.G, pal.Canvas.B, 0),
							Angle: 180,
							Start: 0.65,
							End:   1.0,
						}),
					)
				}),
			).PassThrough(true)

			// 3. Persistent floating Liquid Glass / Acrylic / Solid bottom tab bar.
			renderPersistentFloatingTabBar(a)

			// 4a. Full-screen Companion Chat overlay.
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
				return 640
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
					return s.Background(currentPalette(a).ChatCanvas)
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

			// 4b. Full-screen interactive Workspace Agent Session Chat overlay.
			sessOpen := func() bool { return a.SessionChat.Get() != nil }
			lastSess := ui.NewSignal[*store.OpenSessionChat](nil)
			ui.Effect(func() {
				if sc := a.SessionChat.Get(); sc != nil {
					lastSess.Set(sc)
				}
			})
			sessX := ui.Spring(func() float32 {
				if sessOpen() {
					return 0
				}
				return 640
			}, springHero.Spring)
			sessOpacity := ui.AnimateTo(func() float32 {
				if sessOpen() {
					return 1
				}
				return 0
			}, animFadeFast)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				ui.LivePose(ui.AnimatedPose{X: sessX}),
				ui.LiveOpacity(sessOpacity),
				s.Dynamic(func() s.Attr {
					return s.Background(currentPalette(a).ChatCanvas)
				}),
			).PassThrough(func() bool { return !sessOpen() }).Hidden(func() bool {
				return !sessOpen() && sessOpacity.Get() <= 0.01
			}).Children(func() {
				ui.Dynamic(func() {
					sc := lastSess.Get()
					if sc == nil {
						return
					}
					_ = a.Locale.Get()
					renderSessionChatOverlay(a, currentPalette(a), currentMaterial(a), sc)
				})
			})

			// 4c. Full-screen multi-page Settings stack.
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
				return 640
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

			// 5. Floating toast pill.
			ui.Dynamic(func() {
				msg := a.Toast.Get()
				if msg == "" {
					return
				}
				pal := currentPalette(a)
				mat := currentMaterial(a)
				pill := ui.Row().Style(
					s.Position(s.Absolute),
					s.Dynamic(func() s.Attr {
						in := safe.Get()
						return s.Of(
							s.Left(16+in.Left),
							s.Right(16+in.Right),
							s.Bottom(84+in.Bottom),
						)
					}),
					s.Padding(11, 14),
					s.Radius(14),
					s.Align(s.Center),
					s.Gap(8),
					s.Enter(s.Y(16), s.Scale(0.96), s.Opacity(0)),
					s.Exit(s.Y(10), s.Opacity(0)),
					ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Opacity: true}),
				)
				applyChromeMaterial(pill, pal, mat, pal.GlassTint, false)
				pill.Children(func() {
					ui.Text(msg).Style(s.FontSize(13), s.TextColor(pal.Text), s.Grow(1), s.MaxLines(2))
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
			return -36
		}
		return 36
	}, springPage.Spring)
	scale := ui.Spring(func() float32 {
		if isActive() {
			return 1.0
		}
		return 0.975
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

// Launch syncs the live OS accent color and opens the unified animated RootView window
// identically on Android, iOS, and desktop preview.
func Launch(a *store.AppState) {
	if prefs := mygo.Theme.Preferences(); prefs.Accent.A != 0 {
		a.SystemAccent.Set(prefs.Accent)
	}
	var win *mygo.Window
	win = mygo.NewWindow(mygo.WindowOptions{
		Title:           "TinadecOffice",
		Width:           430,
		Height:          900,
		MinWidth:        360,
		MinHeight:       640,
		BackgroundColor: "#0A0A0A",
		Content: ui.View(func() {
			ui.Effect(func() {
				pal := currentPalette(a)
				if win != nil {
					_ = win.SetBackgroundColor(fmt.Sprintf("#%02X%02X%02X", pal.Canvas.R, pal.Canvas.G, pal.Canvas.B))
				}
			})
			RootView(a)()
		}),
	})
	a.Post = func(fn func()) { win.Update(fn) }
	win.Show()
}
