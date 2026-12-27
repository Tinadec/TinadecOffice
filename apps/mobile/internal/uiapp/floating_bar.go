package uiapp

import (
	"fmt"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/glass"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

type floatingTabMeta struct {
	Index  int
	Label  func() string
	Icon   *ui.SVG
	Badge  func(store.Snapshot) int
}

var floatingTabs = []floatingTabMeta{
	{Index: store.TabFeed, Label: func() string { return i18n.T("动态", "Feed") }, Icon: iconFeed, Badge: func(store.Snapshot) int { return 0 }},
	{Index: store.TabBots, Label: func() string { return i18n.T("伙伴", "Bots") }, Icon: iconBots, Badge: func(sn store.Snapshot) int { return sn.NeedsYouBots }},
	{Index: store.TabAgents, Label: func() string { return i18n.T("会话", "Agents") }, Icon: iconAgents, Badge: func(sn store.Snapshot) int { return sn.NeedsYouAgents }},
	{Index: store.TabUsage, Label: func() string { return i18n.T("用量", "Usage") }, Icon: iconUsage, Badge: func(store.Snapshot) int { return 0 }},
	{Index: store.TabAutomations, Label: func() string { return i18n.T("自动化", "Auto") }, Icon: iconAutomations, Badge: func(store.Snapshot) int { return 0 }},
}

// renderPersistentFloatingTabBar stays mounted across all tab switches and animates:
//   - a single sliding Liquid Glass / Monet active indicator pill via physics ui.Spring
//   - smooth icon scale pop on selection
//   - elastic badge pop-in/out
//   - smooth downward retract when the full-screen companion chat slides in
func renderPersistentFloatingTabBar(a *store.AppState) {
	const barH = float32(60)
	const barPadX = float32(5)
	const barPadY = float32(5)
	const gap = float32(2)

	// Subtle progressive blur behind the floating bar in Liquid Glass mode so scrolling cards
	// and colorful companion avatars stay clearly visible and bend through the glass bezel
	// instead of being washed out to flat solid canvas before reaching the lens.
	safe := ui.Current().SafeArea()
	ui.Box().Style(
		s.Position(s.Absolute),
		s.Left(0), s.Right(0), s.Bottom(0),
		s.Dynamic(func() s.Attr {
			return s.Height(76 + safe.Get().Bottom)
		}),
	).PassThrough(true).MaterialFunc(func() ui.Material {
		pal := currentPalette(a)
		mat := currentMaterial(a)
		switch mat {
		case MaterialLiquidGlass:
			return glass.Blur{
				Radius: 4,
				Mask: &ui.LinearGradient{
					From:  s.Transparent,
					To:    s.RGB(0, 0, 0),
					Angle: 180,
					Start: 0.15,
					End:   1.0,
				},
			}
		case MaterialAcrylic:
			return glass.ScrollEdge{
				Bottom:     true,
				Hard:       true,
				Background: pal.Canvas,
			}
		default:
			return nil
		}
	})

	// Hide/retract bar smoothly downward when chat/session/Settings overlay is pushed or mobile soft keyboard is visible.
	barHidden := func() bool {
		return a.Chat.Get() != nil || a.SessionChat.Get() != nil || a.SettingsPage.Get() != "" || safe.Get().Bottom > 120
	}
	barY := ui.Spring(func() float32 {
		if barHidden() {
			return 118
		}
		return 0
	}, springHero.Spring)
	barOpacity := ui.AnimateTo(func() float32 {
		if barHidden() {
			return 0
		}
		return 1
	}, animFadeFast)

	// Track live bar width so the sliding pill lands exactly behind each tab at any screen width.
	barWidth := ui.NewSignal(float32(402))
	pillX := ui.Spring(func() float32 {
		totalW := barWidth.Get() - barPadX*2
		if totalW <= 0 {
			totalW = 390
		}
		n := float32(len(floatingTabs))
		cellW := (totalW - gap*(n-1)) / n
		return float32(a.ActiveTab.Get()) * (cellW + gap)
	}, springTabPill.Spring)

	// Active indicator stretches subtly mid-flight for fluid Apple/Liquid Glass feel.
	pillScale := ui.Spring(func() float32 {
		_ = a.ActiveTab.Get()
		return 1.0
	}, springTabPill.Spring)

	bar := ui.Row().Style(
		s.Position(s.Absolute),
		s.Height(barH),
		s.Radius(barH/2),
		s.Padding(barPadY, barPadX),
		s.Gap(gap),
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Dynamic(func() s.Attr {
			in := safe.Get()
			bottomOff := float32(14)
			if in.Bottom > 0 && in.Bottom <= 120 {
				// Float cleanly above the iOS Home Indicator / Android gesture bar without wasting height.
				bottomOff = in.Bottom + 6
			}
			pos := s.Of(
				s.Left(14+in.Left),
				s.Right(14+in.Right),
				s.Bottom(bottomOff),
			)
			pal := currentPalette(a)
			mat := currentMaterial(a)
			if mat == MaterialLiquidGlass {
				// Pure Liquid Glass: NO manual Background and NO flat BorderWidth so the GPU
				// shader's curved optical bezel refraction and physical specular rim shine cleanly!
				shadowAlpha := float32(0.32)
				if !pal.Dark {
					shadowAlpha = 0.14
				}
				return s.Of(pos, s.Shadow(s.BoxShadow{Y: 8, Blur: 26, Color: s.RGBA(0, 0, 0, shadowAlpha)}))
			}
			if mat == MaterialAcrylic {
				return s.Of(
					pos,
					s.Background(pal.AcrylicTint),
					s.BorderWidth(1),
					s.BorderColor(pal.Border),
					s.Shadow(s.BoxShadow{Y: 6, Blur: 20, Color: s.RGBA(0, 0, 0, 0.18)}),
				)
			}
			return s.Of(
				pos,
				s.Background(pal.TabBarSolidBg),
				s.BorderWidth(1),
				s.BorderColor(pal.Border),
				s.Shadow(s.BoxShadow{Y: 6, Blur: 20, Color: s.RGBA(0, 0, 0, 0.20)}),
			)
		}),
		ui.LivePose(ui.AnimatedPose{Y: barY}),
		ui.LiveOpacity(barOpacity),
	).Role(ui.RoleTabList).PassThrough(barHidden)

	bar.MaterialFunc(func() ui.Material {
		pal := currentPalette(a)
		mat := currentMaterial(a)
		switch mat {
		case MaterialLiquidGlass:
			// True Apple macOS/iOS 26 Liquid Glass: untinted crystal glass in neutral mode,
			// or a whisper 10% Monet hue tint when a chromatic preset is chosen.
			var tint s.Color
			if pal.PresetID != "" && pal.PresetID != "neutral" {
				tint = s.RGBA(pal.Primary.R, pal.Primary.G, pal.Primary.B, 0.10)
			}
			return glass.Glass{
				Style:       glass.Regular,
				Tint:        tint,
				Interactive: true,
			}
		case MaterialAcrylic:
			return glass.Blur{Radius: 18}
		default:
			return nil
		}
	})

	sz := bar.Size()
	ui.Effect(func() {
		if w := sz.Get().Width; w > 40 && w != barWidth.Peek() {
			barWidth.Set(w)
		}
	})

	bar.Children(func() {
		// ONE single sliding Liquid Glass optical lens gliding between tabs!
		// In Liquid Glass mode it uses glass.Glass{Style: glass.Clear} with zero manual border
		// so it refracts the outer bar and casts its own luminous curved specular rim.
		ui.Box().Style(
			s.Position(s.Absolute),
			s.Left(barPadX),
			s.Top(barPadY),
			s.Height(barH-barPadY*2),
			s.Radius((barH-barPadY*2)/2),
			s.Dynamic(func() s.Attr {
				pal := currentPalette(a)
				mat := currentMaterial(a)
				totalW := barWidth.Get() - barPadX*2
				if totalW <= 0 {
					totalW = 390
				}
				n := float32(len(floatingTabs))
				cellW := (totalW - gap*(n-1)) / n
				if mat == MaterialLiquidGlass {
					return s.Width(cellW)
				}
				if pal.Dark {
					return s.Of(
						s.Width(cellW),
						s.Background(s.RGBA(255, 255, 255, 0.11)),
						s.BorderWidth(1),
						s.BorderColor(s.RGBA(255, 255, 255, 0.08)),
					)
				}
				return s.Of(
					s.Width(cellW),
					s.Background(s.RGBA(10, 10, 10, 0.07)),
					s.BorderWidth(1),
					s.BorderColor(s.RGBA(10, 10, 10, 0.05)),
				)
			}),
			ui.LivePose(ui.AnimatedPose{X: pillX, Scale: pillScale}),
		).PassThrough(true).MaterialFunc(func() ui.Material {
			if currentMaterial(a) != MaterialLiquidGlass {
				return nil
			}
			pal := currentPalette(a)
			var lensTint s.Color
			if pal.PresetID != "" && pal.PresetID != "neutral" {
				lensTint = s.RGBA(pal.Primary.R, pal.Primary.G, pal.Primary.B, 0.18)
			} else if pal.Dark {
				lensTint = s.RGBA(255, 255, 255, 0.10)
			} else {
				// Subtle pearl-smoke glass tint in Light mode so the active lens reads cleanly
				// over bright white iOS 26 Liquid Glass while preserving curved refraction & rim.
				lensTint = s.RGBA(15, 23, 42, 0.065)
			}
			return glass.Glass{
				Style:       glass.Clear,
				Tint:        lensTint,
				Interactive: true,
			}
		})

		// The 5 persistent tab destinations sitting cleanly over the sliding lens.
		for _, it := range floatingTabs {
			it := it
			isSelected := func() bool { return a.ActiveTab.Get() == it.Index }
			iconScale := ui.Spring(func() float32 {
				if isSelected() {
					return 1.12
				}
				return 1.0
			}, springTabPill.Spring)
			iconLiftY := ui.Spring(func() float32 {
				if isSelected() {
					return -1.5
				}
				return 0
			}, springTabPill.Spring)

			tabEl := ui.Column().Style(
				s.Grow(1),
				s.Height(barH-barPadY*2),
				s.Radius((barH-barPadY*2)/2),
				s.Align(s.Center),
				s.Justify(s.Center),
				s.Gap(3),
				s.Cursor(s.CursorPointer),
				s.Pressed(s.Scale(0.92)),
				ui.Animate(&ui.Transition{Animation: springPress, Pose: true}),
			).Role(ui.RoleTab).Label(it.Label()).Focusable().OnClick(func() {
				mygo.Haptics.Light()
				a.ActiveTab.Set(it.Index)
			})

			tabEl.Children(func() {
				ui.Box().Style(
					s.Width(24), s.Height(22),
					s.Align(s.Center), s.Justify(s.Center),
					ui.LivePose(ui.AnimatedPose{Y: iconLiftY, Scale: iconScale}),
				).Children(func() {
					ui.Icon(it.Icon).Style(
						s.Width(20), s.Height(20),
						s.Dynamic(func() s.Attr {
							pal := currentPalette(a)
							if isSelected() {
								return s.TextColor(pal.Primary)
							}
							return s.TextColor(pal.TabInactiveIcon)
						}),
						ui.Animate(&ui.Transition{Animation: animColorMorph, Colors: true}),
					)
					ui.Dynamic(func() {
						badge := it.Badge(a.Snapshot.Get())
						if badge <= 0 {
							return
						}
						pal := currentPalette(a)
						ui.Box().Style(
							s.Position(s.Absolute),
							s.Right(-8),
							s.Top(-4),
							s.MinWidth(16),
							s.Height(16),
							s.Padding(0, 4),
							s.Radius(8),
							s.Background(pal.CountBadge),
							s.Align(s.Center),
							s.Justify(s.Center),
							s.Enter(s.Scale(0.5), s.Opacity(0)),
							s.Exit(s.Scale(0.5), s.Opacity(0)),
							ui.Animate(&ui.Transition{Animation: springTabPill, Pose: true, Opacity: true}),
						).Children(func() {
							ui.Text(fmt.Sprintf("%d", badge)).Style(
								s.FontSize(10),
								s.FontWeight(s.Bold),
								s.TextColor(s.RGB(255, 255, 255)),
							)
						})
					})
				})
				ui.Text(func() string {
					_ = a.Locale.Get()
					return it.Label()
				}).Style(
					s.FontSize(10),
					s.MaxLines(1),
					s.Dynamic(func() s.Attr {
						pal := currentPalette(a)
						if isSelected() {
							return s.Of(s.FontWeight(s.Semibold), s.TextColor(pal.Primary))
						}
						return s.Of(s.FontWeight(s.Weight(500)), s.TextColor(pal.TabInactiveIcon))
					}),
					ui.Animate(&ui.Transition{Animation: animColorMorph, Colors: true}),
				)
			})
		}
	})
}
