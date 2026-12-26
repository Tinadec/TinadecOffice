package uiapp

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/plugins/glass"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func initials(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "?"
	}
	r, _ := utf8.DecodeRuneInString(trimmed)
	return strings.ToUpper(string(r))
}

func sectionHeading(pal MonetPalette, title string, count int, aside string, onAside func()) {
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(16, 16, 6, 16),
		s.Gap(8),
	).Children(func() {
		ui.Text(strings.ToUpper(title)).Style(
			s.FontSize(11),
			s.FontWeight(s.Semibold),
			s.TextColor(pal.Muted),
		)
		if count > 0 {
			ui.Text(fmt.Sprintf("%d", count)).Style(
				s.FontSize(11),
				s.FontWeight(s.Weight(500)),
				s.TextColor(pal.Subtle),
			)
		}
		ui.Spacer()
		if aside != "" && onAside != nil {
			ui.Text(aside).Style(
				s.FontSize(12),
				s.FontWeight(s.Weight(500)),
				s.TextColor(pal.Muted),
				s.Cursor(s.CursorPointer),
				s.Hover(s.TextColor(pal.Text)),
				s.Pressed(s.Scale(0.96)),
				ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Colors: true}),
			).Role(ui.RoleButton).Focusable().OnClick(onAside)
		}
	})
}

func cardGroup(pal MonetPalette, mat MaterialMode, index int, children func()) {
	el := ui.Column().Style(
		s.Margin(0, 14),
		s.BorderWidth(1),
		s.BorderColor(pal.Border),
		s.Radius(12),
		s.Overflow(s.Clip),
		cardEnterTransition(index),
	)
	if mat == MaterialSolid {
		el.Style(s.Background(pal.CardSolid))
	} else {
		el.Style(s.Background(pal.Card))
	}
	el.Children(children)
}

func rowDivider(pal MonetPalette) {
	ui.Box().Style(
		s.Height(1),
		s.Margin(0, 14, 0, 64),
		s.Background(pal.Border),
	)
}

// avatarBadge renders a clean monochrome initial badge (used for accounts or companions without an avatar image).
func avatarBadge(pal MonetPalette, name, activity string, size float32, offline bool) {
	avatarBadgeWithImage(pal, nil, name, activity, size, offline)
}

// avatarBadgeWithImage renders the companion's synced desktop avatar image (`ui.Image`) when available,
// falling back cleanly to a calm TinadecOffice monochrome monogram only when no image exists.
func avatarBadgeWithImage(pal MonetPalette, img ui.ImageSource, name, activity string, size float32, offline bool) {
	dotSize := float32(11)
	op := float32(1)
	if offline {
		op = 0.45
	}
	radius := size * 0.28
	ui.Box().Style(
		s.Width(size),
		s.Height(size),
		s.NoShrink(true),
		s.Opacity(op),
	).Children(func() {
		ui.Box().Style(
			s.Width(size),
			s.Height(size),
			s.Radius(radius),
			s.Background(pal.Raised),
			s.BorderWidth(1),
			s.BorderColor(pal.Border),
			s.Align(s.Center),
			s.Justify(s.Center),
			s.Overflow(s.Clip),
		).Children(func() {
			if img != nil {
				src := img
				ui.Image(func() ui.ImageSource { return src }).Fit(ui.Cover).Style(s.Width(size), s.Height(size))
			} else {
				ui.Text(initials(name)).Style(
					s.FontSize(size*0.38),
					s.FontWeight(s.Semibold),
					s.TextColor(pal.Text),
				)
			}
		})
		if activity != "" {
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Right(-2),
				s.Bottom(-2),
			).Children(func() {
				renderLiveStatusDot(pal, activity, offline, dotSize)
			})
		}
	})
}

func faceStack(pal MonetPalette, names []string, size float32) {
	faceStackWithImages(pal, nil, names, size)
}

func faceStackWithImages(pal MonetPalette, imgs []ui.ImageSource, names []string, size float32) {
	if len(names) == 0 {
		avatarBadge(pal, "G", "", size, false)
		return
	}
	mini := size * 0.62
	ui.Box().Style(s.Width(size), s.Height(size), s.NoShrink(true)).Children(func() {
		for i, n := range names {
			if i >= 2 {
				break
			}
			var img ui.ImageSource
			if i < len(imgs) {
				img = imgs[i]
			}
			offset := float32(i) * (size - mini)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(offset),
				s.Top(offset),
				s.Width(mini),
				s.Height(mini),
				s.Radius(mini*0.30),
				s.Background(pal.Raised),
				s.BorderWidth(1.5),
				s.BorderColor(pal.CardSolid),
				s.Align(s.Center),
				s.Justify(s.Center),
				s.Overflow(s.Clip),
			).Children(func() {
				if img != nil {
					src := img
					ui.Image(func() ui.ImageSource { return src }).Fit(ui.Cover).Style(s.Width(mini), s.Height(mini))
				} else {
					ui.Text(initials(n)).Style(s.FontSize(11), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
				}
			})
		}
	})
}

func statusDotColor(pal MonetPalette, activity string, offline bool) s.Color {
	if offline {
		return pal.Subtle
	}
	switch activity {
	case "thinking", "running":
		return pal.Success
	case "waiting_approval", "paused":
		return pal.Warning
	case "failed":
		return pal.Danger
	default:
		return pal.Subtle
	}
}

func countPill(n int, bg, fg s.Color) {
	if n <= 0 {
		return
	}
	ui.Box().Style(
		s.MinWidth(18),
		s.Height(18),
		s.Padding(0, 5),
		s.Radius(9),
		s.Background(bg),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.NoShrink(true),
		s.Enter(s.Scale(0.75), s.Opacity(0)),
		s.Exit(s.Scale(0.75), s.Opacity(0)),
		ui.Animate(&ui.Transition{Animation: springTabPill, Pose: true, Opacity: true}),
	).Children(func() {
		ui.Text(fmt.Sprintf("%d", n)).Style(s.FontSize(10), s.FontWeight(s.Bold), s.TextColor(fg))
	})
}

func tagChip(pal MonetPalette, label string, active bool, onClick func()) {
	bg := pal.CardSolid
	fg := pal.Muted
	bd := pal.Border
	if active {
		bg = pal.PrimarySoft
		fg = pal.Text
		bd = pal.PrimaryBorder
	}
	ui.Box().Style(
		s.Padding(5, 11),
		s.Radius(8),
		s.Background(bg),
		s.BorderWidth(1),
		s.BorderColor(bd),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		interactiveSurface(1.02, 0.96),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick).Children(func() {
		ui.Text(label).Style(s.FontSize(12), s.FontWeight(s.Weight(500)), s.TextColor(fg))
	})
}

func applyChromeMaterial(el ui.Element, pal MonetPalette, mat MaterialMode, tint s.Color, interactive bool) {
	switch mat {
	case MaterialLiquidGlass:
		el.Material(glass.Glass{
			Style:       glass.Regular,
			Tint:        tint,
			Interactive: interactive,
			Clarity:     0.32,
		})
		el.Style(s.BorderWidth(1), s.BorderColor(pal.Border))
	case MaterialAcrylic:
		el.Material(glass.Blur{Radius: 16})
		el.Style(
			s.Background(pal.AcrylicTint),
			s.BorderWidth(1),
			s.BorderColor(pal.Border),
		)
	default:
		el.Style(
			s.Background(pal.TabBarSolidBg),
			s.BorderWidth(1),
			s.BorderColor(pal.Border),
		)
	}
}

func iconPillButton(pal MonetPalette, mat MaterialMode, svg *ui.SVG, label string, primary bool, onClick func()) {
	el := ui.Box().Style(
		s.Width(34),
		s.Height(34),
		s.Radius(9),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		interactiveSurface(1.04, 0.93),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick)
	fg := pal.Text
	if primary {
		el.Style(s.Background(pal.Primary))
		fg = pal.OnPrimary
	} else {
		el.Style(s.Background(pal.CardSolid), s.BorderWidth(1), s.BorderColor(pal.Border))
	}
	el.Children(func() {
		ui.Icon(svg).Style(s.Width(16), s.Height(16), s.TextColor(fg))
	})
}

func actionButton(pal MonetPalette, label string, svg *ui.SVG, primary, danger bool, onClick func()) {
	bg := pal.Raised
	fg := pal.Text
	border := pal.Border
	if primary {
		bg = pal.Primary
		fg = pal.OnPrimary
		border = pal.Primary
	} else if danger {
		bg = s.RGBA(pal.Danger.R, pal.Danger.G, pal.Danger.B, 0.10)
		fg = pal.Danger
		border = s.RGBA(pal.Danger.R, pal.Danger.G, pal.Danger.B, 0.35)
	}
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.Padding(7, 12),
		s.Gap(6),
		s.Radius(8),
		s.Background(bg),
		s.BorderWidth(1),
		s.BorderColor(border),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		interactiveSurface(1.02, 0.96),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick).Children(func() {
		if svg != nil {
			ui.Icon(svg).Style(s.Width(14), s.Height(14), s.TextColor(fg))
		}
		ui.Text(label).Style(s.FontSize(13), s.FontWeight(s.Weight(500)), s.TextColor(fg))
	})
}

func emptyState(pal MonetPalette, mat MaterialMode, svg *ui.SVG, title, message, cta string, onCTA func()) {
	el := ui.Column().Style(
		s.Margin(16, 14),
		s.Padding(24, 18),
		s.Gap(10),
		s.BorderWidth(1),
		s.BorderColor(pal.Border),
		s.Radius(12),
		s.Align(s.Center),
		cardEnterTransition(0),
	)
	if mat == MaterialSolid {
		el.Style(s.Background(pal.CardSolid))
	} else {
		el.Style(s.Background(pal.Card))
	}
	el.Children(func() {
		if svg != nil {
			ui.Box().Style(
				s.Width(42),
				s.Height(42),
				s.Radius(10),
				s.Background(pal.Raised),
				s.BorderWidth(1),
				s.BorderColor(pal.Border),
				s.Align(s.Center),
				s.Justify(s.Center),
			).Children(func() {
				ui.Icon(svg).Style(s.Width(20), s.Height(20), s.TextColor(pal.Text))
			})
		}
		ui.Text(title).Style(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
		ui.Text(message).Style(s.FontSize(13), s.TextColor(pal.Muted))
		if cta != "" && onCTA != nil {
			ui.Box().Style(s.Height(4))
			actionButton(pal, cta, iconQR, true, false, onCTA)
		}
	})
}

func pageHeader(pal MonetPalette, title string, trailing func()) {
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(16, 16, 10, 16),
		s.Gap(8),
	).Children(func() {
		ui.Text(title).Style(
			s.FontSize(24),
			s.FontWeight(s.Bold),
			s.TextColor(pal.Text),
			s.Grow(1),
		)
		if trailing != nil {
			trailing()
		}
	})
}
