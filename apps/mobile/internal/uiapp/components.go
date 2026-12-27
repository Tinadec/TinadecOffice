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

// sectionHeading matches Orca Mobile's prominent 17pt section header for home/content pages.
func sectionHeading(pal MonetPalette, title string, count int, aside string, onAside func()) {
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(20, 16, 8, 16),
		s.Gap(6),
	).Children(func() {
		ui.Text(title).Style(
			s.FontSize(17),
			s.FontWeight(s.Semibold),
			s.TextColor(pal.Text),
		)
		if count > 0 {
			ui.Text(fmt.Sprintf("%d", count)).Style(
				s.FontSize(14),
				s.FontWeight(s.Weight(500)),
				s.TextColor(pal.Subtle),
			)
		}
		ui.Spacer()
		if aside != "" && onAside != nil {
			ui.Text(aside).Style(
				s.FontSize(14),
				s.FontWeight(s.Weight(500)),
				s.TextColor(pal.Muted),
				s.Cursor(s.CursorPointer),
				s.Hover(s.TextColor(pal.Text)),
				s.Pressed(s.Opacity(0.65)),
				ui.Animate(&ui.Transition{Animation: springPress, Opacity: true, Colors: true}),
			).Role(ui.RoleButton).Focusable().OnClick(onAside)
		}
	})
}

// quietSectionHeading matches Orca Mobile's 13pt muted group header for Settings pages.
func quietSectionHeading(pal MonetPalette, title string, count int) {
	quietSectionHeadingWithAction(pal, title, count, "", nil)
}

func quietSectionHeadingWithAction(pal MonetPalette, title string, count int, aside string, onAside func()) {
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Padding(18, 20, 6, 20),
		s.Gap(6),
	).Children(func() {
		ui.Text(title).Style(
			s.FontSize(13),
			s.FontWeight(s.Weight(500)),
			s.TextColor(pal.Muted),
		)
		if count > 0 {
			ui.Text(fmt.Sprintf("%d", count)).Style(
				s.FontSize(12),
				s.TextColor(pal.Subtle),
			)
		}
		ui.Spacer()
		if aside != "" && onAside != nil {
			ui.Text(aside).Style(
				s.FontSize(13),
				s.FontWeight(s.Weight(500)),
				s.TextColor(pal.AccentBlue),
				s.Cursor(s.CursorPointer),
				s.Pressed(s.Opacity(0.65)),
				ui.Animate(&ui.Transition{Animation: springPress, Opacity: true}),
			).Role(ui.RoleButton).Label(aside).Focusable().OnClick(onAside)
		} else if aside != "" {
			ui.Text(aside).Style(s.FontSize(12), s.TextColor(pal.Subtle))
		}
	})
}

// cardGroup matches Orca's ListGroup: 16px rounded surface with pure elevation contrast and whisper border.
func cardGroup(pal MonetPalette, mat MaterialMode, index int, children func()) {
	el := ui.Column().Style(
		s.Margin(0, 16),
		s.Radius(16),
		s.Overflow(s.Clip),
		cardEnterTransition(index),
	)
	if mat == MaterialSolid {
		el.Style(s.Background(pal.CardSolid))
	} else {
		el.Style(s.Background(pal.Card))
	}
	if !pal.Dark {
		el.Style(s.BorderWidth(1), s.BorderColor(pal.Border))
	}
	el.Children(children)
}

func rowDivider(pal MonetPalette) {
	ui.Box().Style(
		s.Height(1),
		s.Margin(0, 0, 0, 72),
		s.Background(pal.Border),
	)
}

func insetDivider(pal MonetPalette, left float32) {
	ui.Box().Style(
		s.Height(1),
		s.Margin(0, 0, 0, left),
		s.Background(pal.Border),
	)
}

// avatarBadge renders a clean circular monochrome initial badge (used for human user accounts).
func avatarBadge(pal MonetPalette, name, activity string, size float32, offline bool) {
	avatarBadgeWithImage(pal, nil, name, activity, size, offline)
}

// companionAvatar renders a Companion Bot using Desktop TinadecOffice's exact priority:
//  1. Synced custom uploaded image (`img:<id>` / URL / data-URL fetched over mTLS)
//  2. Built-in TinadecOffice vector character silhouette (`vector:<shape>:<color>` or
//     deterministic FNV-1a default hashed from companionID/name — never ugly initial letters).
func companionAvatar(pal MonetPalette, img ui.ImageSource, avatar, companionID, name, activity string, size float32, offline bool) {
	dotSize := float32(11)
	op := float32(1)
	if offline {
		op = 0.45
	}
	radius := size / 2
	ui.Box().Style(
		s.Width(size),
		s.Height(size),
		s.NoShrink(true),
		s.Opacity(op),
	).Children(func() {
		stageBg := pal.Raised
		if pal.Dark {
			stageBg = s.Hex("#1E1E22")
		} else {
			stageBg = s.Hex("#F3F3F5")
		}
		ui.Box().Style(
			s.Width(size),
			s.Height(size),
			s.Radius(radius),
			s.Background(stageBg),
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
				look := ResolveCompanionVectorLook(avatar, companionID, name)
				svg := companionVectorSVG(look.Shape, look.Color, pal.Dark)
				inner := size * 0.74
				ui.Image(svg).Fit(ui.Contain).Style(s.Width(inner), s.Height(inner))
			}
		})
		if activity != "" {
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Right(0),
				s.Bottom(0),
			).Children(func() {
				renderLiveStatusDot(pal, activity, offline, dotSize)
			})
		}
	})
}

// avatarBadgeWithImage renders a circular photo or calm monochrome monogram (user account avatar).
func avatarBadgeWithImage(pal MonetPalette, img ui.ImageSource, name, activity string, size float32, offline bool) {
	dotSize := float32(11)
	op := float32(1)
	if offline {
		op = 0.45
	}
	radius := size / 2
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
				s.Right(0),
				s.Bottom(0),
			).Children(func() {
				renderLiveStatusDot(pal, activity, offline, dotSize)
			})
		}
	})
}

func companionFaceStack(pal MonetPalette, imgs []ui.ImageSource, avatars, names []string, size float32) {
	if len(names) == 0 {
		companionAvatar(pal, nil, "vector:star:indigo", "", "Group", "", size, false)
		return
	}
	mini := size * 0.64
	stageBg := s.Hex("#F3F3F5")
	if pal.Dark {
		stageBg = s.Hex("#1E1E22")
	}
	ui.Box().Style(s.Width(size), s.Height(size), s.NoShrink(true)).Children(func() {
		for i, n := range names {
			if i >= 2 {
				break
			}
			var img ui.ImageSource
			if i < len(imgs) {
				img = imgs[i]
			}
			av := ""
			if i < len(avatars) {
				av = avatars[i]
			}
			offset := float32(i) * (size - mini)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(offset),
				s.Top(offset),
				s.Width(mini),
				s.Height(mini),
				s.Radius(mini/2),
				s.Background(stageBg),
				s.BorderWidth(2),
				s.BorderColor(pal.CardSolid),
				s.Align(s.Center),
				s.Justify(s.Center),
				s.Overflow(s.Clip),
			).Children(func() {
				if img != nil {
					src := img
					ui.Image(func() ui.ImageSource { return src }).Fit(ui.Cover).Style(s.Width(mini), s.Height(mini))
				} else {
					look := ResolveCompanionVectorLook(av, "", n)
					svg := companionVectorSVG(look.Shape, look.Color, pal.Dark)
					inner := mini * 0.76
					ui.Image(svg).Fit(ui.Contain).Style(s.Width(inner), s.Height(inner))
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
	case "waiting_approval":
		return pal.NeedsYou
	case "paused":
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
		s.MinWidth(20),
		s.Height(20),
		s.Padding(0, 6),
		s.Radius(10),
		s.Background(bg),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.NoShrink(true),
		s.Enter(s.Scale(0.75), s.Opacity(0)),
		s.Exit(s.Scale(0.75), s.Opacity(0)),
		ui.Animate(&ui.Transition{Animation: springTabPill, Pose: true, Opacity: true}),
	).Children(func() {
		ui.Text(fmt.Sprintf("%d", n)).Style(s.FontSize(11), s.FontWeight(s.Semibold), s.TextColor(fg))
	})
}

func tagChip(pal MonetPalette, label string, active bool, onClick func()) {
	bg := pal.CardSolid
	fg := pal.Muted
	if active {
		bg = pal.Primary
		fg = pal.OnPrimary
	}
	el := ui.Box().Style(
		s.Padding(6, 13),
		s.Radius(999),
		s.Background(bg),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		interactiveSurface(1.02, 0.96),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick)
	if !active {
		el.Style(s.BorderWidth(1), s.BorderColor(pal.Border))
	}
	el.Children(func() {
		ui.Text(label).Style(s.FontSize(13), s.FontWeight(s.Weight(500)), s.TextColor(fg))
	})
}

func applyChromeMaterial(el ui.Element, pal MonetPalette, mat MaterialMode, tint s.Color, interactive bool) {
	switch mat {
	case MaterialLiquidGlass:
		// Pure Apple Liquid Glass: untinted unless chromatic accent is explicitly passed,
		// with no flat manual BorderWidth painting over the shader's physical specular rim.
		var glassTint s.Color
		if pal.PresetID != "" && pal.PresetID != "neutral" && tint.A > 0 {
			glassTint = s.RGBA(pal.Primary.R, pal.Primary.G, pal.Primary.B, 0.10)
		}
		el.Material(glass.Glass{
			Style:       glass.Regular,
			Tint:        glassTint,
			Interactive: interactive,
		})
		shadowA := float32(0.28)
		if !pal.Dark {
			shadowA = 0.12
		}
		el.Style(s.Shadow(s.BoxShadow{Y: 6, Blur: 22, Color: s.RGBA(0, 0, 0, shadowA)}))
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

// iconPillButton matches Orca's borderless NavBarButton: clean circular tap area with crisp icon,
// no heavy square border cluttering the top header.
func iconPillButton(pal MonetPalette, mat MaterialMode, svg *ui.SVG, label string, primary bool, onClick func()) {
	el := ui.Box().Style(
		s.Width(38),
		s.Height(38),
		s.Radius(19),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		s.Hover(s.Background(s.RGBA(pal.Text.R, pal.Text.G, pal.Text.B, 0.08))),
		s.Pressed(s.Opacity(0.65), s.Scale(0.93)),
		ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Opacity: true, Colors: true}),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick)
	fg := pal.Text
	if primary {
		el.Style(s.Background(pal.Primary))
		fg = pal.OnPrimary
	}
	el.Children(func() {
		ui.Icon(svg).Style(s.Width(20), s.Height(20), s.TextColor(fg))
	})
}

func actionButton(pal MonetPalette, label string, svg *ui.SVG, primary, danger bool, onClick func()) {
	bg := pal.Raised
	fg := pal.Text
	if primary {
		bg = pal.Primary
		fg = pal.OnPrimary
	} else if danger {
		bg = s.RGBA(pal.Danger.R, pal.Danger.G, pal.Danger.B, 0.14)
		fg = pal.Danger
	}
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Justify(s.Center),
		s.Padding(8, 14),
		s.Gap(6),
		s.Radius(10),
		s.Background(bg),
		s.Cursor(s.CursorPointer),
		s.NoShrink(true),
		s.Pressed(s.Opacity(0.72), s.Scale(0.97)),
		ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Opacity: true}),
	).Role(ui.RoleButton).Label(label).Focusable().OnClick(onClick).Children(func() {
		if svg != nil {
			ui.Icon(svg).Style(s.Width(14), s.Height(14), s.TextColor(fg))
		}
		ui.Text(label).Style(s.FontSize(14), s.FontWeight(s.Semibold), s.TextColor(fg))
	})
}

// orcaSwitch renders a crisp iOS/Orca-style spring toggle switch matched to the active palette
// (never falling back to default Material purple).
func orcaSwitch(pal MonetPalette, sig *ui.Signal[bool], label string) {
	thumbX := ui.Spring(func() float32 {
		if sig.Get() {
			return 21
		}
		return 3
	}, springTabPill.Spring)
	onTrack := pal.Success
	if pal.PresetID != "" && pal.PresetID != "neutral" {
		onTrack = pal.Primary
	}
	offTrack := s.Hex("#323236")
	if !pal.Dark {
		offTrack = s.Hex("#D4D4D8")
	}
	ui.Box().Style(
		s.Width(46),
		s.Height(28),
		s.Radius(14),
		s.NoShrink(true),
		s.Cursor(s.CursorPointer),
		s.Dynamic(func() s.Attr {
			if sig.Get() {
				return s.Background(onTrack)
			}
			return s.Background(offTrack)
		}),
		ui.Animate(&ui.Transition{Animation: animColorMorph, Colors: true}),
	).Role(ui.RoleSwitch).Label(label).Focusable().OnClick(func() {
		sig.Set(!sig.Peek())
	}).Children(func() {
		ui.Box().Style(
			s.Position(s.Absolute),
			s.Top(3),
			s.Left(0),
			s.Width(22),
			s.Height(22),
			s.Radius(11),
			s.Background(s.RGB(255, 255, 255)),
			s.Shadow(s.BoxShadow{Y: 1, Blur: 3, Color: s.RGBA(0, 0, 0, 0.25)}),
			ui.LivePose(ui.AnimatedPose{X: thumbX}),
		)
	})
}

func emptyState(pal MonetPalette, mat MaterialMode, svg *ui.SVG, title, message, cta string, onCTA func()) {
	el := ui.Column().Style(
		s.Margin(24, 16),
		s.Padding(28, 20),
		s.Gap(10),
		s.Radius(16),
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
				s.Width(48),
				s.Height(48),
				s.Radius(24),
				s.Background(pal.Raised),
				s.Align(s.Center),
				s.Justify(s.Center),
			).Children(func() {
				ui.Icon(svg).Style(s.Width(22), s.Height(22), s.TextColor(pal.Muted))
			})
		}
		ui.Text(title).Style(s.FontSize(18), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
		ui.Text(message).Style(s.FontSize(14), s.TextColor(pal.Muted))
		if cta != "" && onCTA != nil {
			ui.Box().Style(s.Height(6))
			actionButton(pal, cta, iconQR, true, false, onCTA)
		}
	})
}

// pageHeader matches Orca's MobileHomeTabHeader: crisp 52px single-row bar with 23pt Semibold title,
// automatically clearing the top notch / Dynamic Island / punch-hole cutout and side safe areas.
func pageHeader(pal MonetPalette, title string, trailing func()) {
	safe := ui.Current().SafeArea()
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Align(s.Center),
		s.Width(s.Fill),
		s.Dynamic(func() s.Attr {
			in := safe.Get()
			topPad := in.Top + 6
			if in.Top > 0 {
				topPad = in.Top + 8
			}
			return s.Of(
				s.MinHeight(52+in.Top),
				s.Padding(topPad, 12+in.Right, 6, 16+in.Left),
			)
		}),
		s.Gap(4),
	).Children(func() {
		ui.Text(title).Style(
			s.FontSize(23),
			s.FontWeight(s.Semibold),
			s.TextColor(pal.Text),
			s.Grow(1),
		)
		if trailing != nil {
			trailing()
		}
	})
}
