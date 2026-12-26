package uiapp

import (
	"image/color"
	"math"

	s "github.com/egoist/mygo/style"
)

// MaterialMode selects the floating chrome rendering material.
type MaterialMode string

const (
	// MaterialLiquidGlass uses MyGo's GPU shader Liquid Glass (refraction + frosted lens + lit rim).
	MaterialLiquidGlass MaterialMode = "glass"
	// MaterialAcrylic uses a translucent Gaussian backdrop blur with a clean neutral veil.
	MaterialAcrylic MaterialMode = "acrylic"
	// MaterialSolid draws crisp opaque surfaces (high-contrast / Reduce Transparency fallback).
	MaterialSolid MaterialMode = "solid"
)

// MonetPreset is a selectable palette preset (TinadecOffice Monochrome by default, plus Warm Ink & Monet accents).
type MonetPreset struct {
	ID    string
	Label string
	Hex   string // empty = follow OS system accent
}

// MonetPresets mirrors TinadecOffice Desktop's minimalist monochrome-first palette options
// alongside optional restrained Monet accent colors.
var MonetPresets = []MonetPreset{
	{ID: "neutral", Label: "极简中性", Hex: "#18181B"},
	{ID: "warm", Label: "暖纸墨", Hex: "#C96442"},
	{ID: "system", Label: "跟随系统", Hex: ""},
	{ID: "sky", Label: "晴空蓝", Hex: "#2F80ED"},
	{ID: "teal", Label: "青瓷绿", Hex: "#14B8A6"},
	{ID: "amber", Label: "晨光琥珀", Hex: "#D97706"},
}

// DefaultSeedHex is used when the OS provides no accent color for "system" mode.
const DefaultSeedHex = "#2F80ED"

// MonetPalette holds Orca-grade layered surface elevation, whisper hairlines, and crisp typography tokens.
type MonetPalette struct {
	PresetID         string
	Dark             bool
	Seed             s.Color
	Canvas           s.Color // Page ground (#0A0A0A dark / #F5F5F5 light)
	ChatCanvas       s.Color // Dedicated chat ground (#111113 dark / #FFFFFF light)
	Card             s.Color // Translucent card when wallpaper active
	CardSolid        s.Color // Grouped list card surface (#171717 dark / #FFFFFF light)
	Raised           s.Color // Inset/control surface (#262626 dark / #EFEFEF light)
	ComposerBg       s.Color // Floating chat composer (#1F1F1F dark / #FFFFFF light)
	AnswerCardBg     s.Color // Inline approval/decision card
	AnswerCardBorder s.Color
	Border           s.Color // Whisper hairline separator (7-8% alpha)
	BorderHighlight  s.Color // Glass rim highlight
	Text             s.Color
	Muted            s.Color
	Subtle           s.Color
	Primary          s.Color
	PrimarySoft      s.Color
	PrimaryBorder    s.Color
	OnPrimary        s.Color
	AccentBlue       s.Color // Quiet link / action blue (#3276F2)
	Secondary        s.Color
	Success          s.Color
	Warning          s.Color
	NeedsYou         s.Color // Warm orange attention highlight (#F97316)
	NeedsYouSoft     s.Color
	CountBadge       s.Color // HIG red pill (#E12D33)
	Danger           s.Color
	UserBubble       s.Color
	BotBubble        s.Color
	GlassTint        s.Color
	AcrylicTint      s.Color
	ActivePillTint   s.Color
	TabBarSolidBg    s.Color
	TabInactiveIcon  s.Color
}

// GenerateOfficePalette builds the TinadecOffice + Orca layered palette for presetID,
// keeping backgrounds clean neutral zinc (or warm paper) with subtle surface elevation instead of loud borders.
func GenerateOfficePalette(presetID string, sysAccent color.NRGBA, dark bool) MonetPalette {
	switch presetID {
	case "", "neutral":
		return buildZincMonochromePalette(dark)
	case "warm":
		return buildWarmInkPalette(dark)
	default:
		seed := ResolvePresetSeed(presetID, sysAccent)
		pal := GenerateMonetPalette(seed, dark)
		pal.PresetID = presetID
		return pal
	}
}

func buildZincMonochromePalette(dark bool) MonetPalette {
	if dark {
		return MonetPalette{
			PresetID:         "neutral",
			Dark:             true,
			Seed:             s.Hex("#FAFAFA"),
			Canvas:           s.Hex("#0A0A0A"),
			ChatCanvas:       s.Hex("#111113"),
			Card:             s.RGBA(23, 23, 23, 0.88),
			CardSolid:        s.Hex("#171717"),
			Raised:           s.Hex("#262626"),
			ComposerBg:       s.Hex("#1F1F1F"),
			AnswerCardBg:     s.Hex("#242426"),
			AnswerCardBorder: s.RGBA(255, 255, 255, 0.16),
			Border:           s.RGBA(255, 255, 255, 0.08),
			BorderHighlight:  s.RGBA(255, 255, 255, 0.13),
			Text:             s.Hex("#FAFAFA"),
			Muted:            s.Hex("#ACACAC"),
			Subtle:           s.Hex("#828282"),
			Primary:          s.Hex("#FAFAFA"),
			PrimarySoft:      s.RGBA(250, 250, 250, 0.10),
			PrimaryBorder:    s.RGBA(250, 250, 250, 0.18),
			OnPrimary:        s.Hex("#0A0A0A"),
			AccentBlue:       s.Hex("#3276F2"),
			Secondary:        s.Hex("#ACACAC"),
			Success:          s.Hex("#10B981"),
			Warning:          s.Hex("#EAB308"),
			NeedsYou:         s.Hex("#F97316"),
			NeedsYouSoft:     s.RGBA(249, 115, 22, 0.14),
			CountBadge:       s.Hex("#E12D33"),
			Danger:           s.Hex("#FF6568"),
			UserBubble:       s.Hex("#262626"),
			BotBubble:        s.Hex("#171717"),
			GlassTint:        s.RGBA(22, 22, 24, 0.62),
			AcrylicTint:      s.RGBA(20, 20, 22, 0.86),
			ActivePillTint:   s.RGBA(250, 250, 250, 0.13),
			TabBarSolidBg:    s.RGBA(23, 23, 23, 0.97),
			TabInactiveIcon:  s.Hex("#8A8A8E"),
		}
	}
	return MonetPalette{
		PresetID:         "neutral",
		Dark:             false,
		Seed:             s.Hex("#18181B"),
		Canvas:           s.Hex("#F5F5F5"),
		ChatCanvas:       s.Hex("#FFFFFF"),
		Card:             s.RGBA(255, 255, 255, 0.90),
		CardSolid:        s.Hex("#FFFFFF"),
		Raised:           s.Hex("#EFEFEF"),
		ComposerBg:       s.Hex("#FFFFFF"),
		AnswerCardBg:     s.Hex("#FFFFFF"),
		AnswerCardBorder: s.RGBA(10, 10, 10, 0.14),
		Border:           s.RGBA(10, 10, 10, 0.08),
		BorderHighlight:  s.RGBA(10, 10, 10, 0.12),
		Text:             s.Hex("#0A0A0A"),
		Muted:            s.Hex("#52525B"),
		Subtle:           s.Hex("#737373"),
		Primary:          s.Hex("#18181B"),
		PrimarySoft:      s.RGBA(24, 24, 27, 0.07),
		PrimaryBorder:    s.RGBA(24, 24, 27, 0.16),
		OnPrimary:        s.Hex("#FFFFFF"),
		AccentBlue:       s.Hex("#2563EB"),
		Secondary:        s.Hex("#52525B"),
		Success:          s.Hex("#16A34A"),
		Warning:          s.Hex("#CA8A04"),
		NeedsYou:         s.Hex("#EA580C"),
		NeedsYouSoft:     s.RGBA(234, 88, 12, 0.10),
		CountBadge:       s.Hex("#DC2626"),
		Danger:           s.Hex("#DC2626"),
		UserBubble:       s.Hex("#18181B"),
		BotBubble:        s.Hex("#F5F5F5"),
		GlassTint:        s.RGBA(255, 255, 255, 0.68),
		AcrylicTint:      s.RGBA(255, 255, 255, 0.88),
		ActivePillTint:   s.RGBA(24, 24, 27, 0.08),
		TabBarSolidBg:    s.RGBA(255, 255, 255, 0.98),
		TabInactiveIcon:  s.Hex("#737373"),
	}
}

func buildWarmInkPalette(dark bool) MonetPalette {
	base := buildZincMonochromePalette(dark)
	base.PresetID = "warm"
	if dark {
		base.Seed = s.Hex("#D97757")
		base.Canvas = s.Hex("#141413")
		base.ChatCanvas = s.Hex("#171614")
		base.Card = s.RGBA(30, 29, 27, 0.88)
		base.CardSolid = s.Hex("#1E1D1B")
		base.Raised = s.Hex("#2A2926")
		base.ComposerBg = s.Hex("#242320")
		base.Text = s.Hex("#F5F2EB")
		base.Muted = s.Hex("#B3ADA2")
		base.Subtle = s.Hex("#857F75")
		base.Primary = s.Hex("#D97757")
		base.PrimarySoft = s.RGBA(217, 119, 87, 0.14)
		base.PrimaryBorder = s.RGBA(217, 119, 87, 0.32)
		base.OnPrimary = s.Hex("#141413")
		base.UserBubble = s.Hex("#2E2A26")
		base.ActivePillTint = s.RGBA(217, 119, 87, 0.18)
		base.TabBarSolidBg = s.RGBA(30, 29, 27, 0.97)
		return base
	}
	base.Seed = s.Hex("#C96442")
	base.Canvas = s.Hex("#F5F3EE")
	base.ChatCanvas = s.Hex("#FAF9F6")
	base.Card = s.RGBA(255, 255, 255, 0.90)
	base.CardSolid = s.Hex("#FFFFFF")
	base.Raised = s.Hex("#ECE9E1")
	base.ComposerBg = s.Hex("#FFFFFF")
	base.Text = s.Hex("#1A1918")
	base.Muted = s.Hex("#5F5B54")
	base.Subtle = s.Hex("#878177")
	base.Primary = s.Hex("#C96442")
	base.PrimarySoft = s.RGBA(201, 100, 66, 0.10)
	base.PrimaryBorder = s.RGBA(201, 100, 66, 0.28)
	base.OnPrimary = s.Hex("#FFFFFF")
	base.UserBubble = s.Hex("#C96442")
	base.ActivePillTint = s.RGBA(201, 100, 66, 0.14)
	return base
}

// GenerateMonetPalette derives restrained OKLCH accent tokens on top of clean TinadecOffice
// neutral zinc surfaces — never washing backgrounds in murky color tints.
func GenerateMonetPalette(seed color.NRGBA, dark bool) MonetPalette {
	if seed.A == 0 {
		sc := s.Hex(DefaultSeedHex)
		seed = color.NRGBA{R: sc.R, G: sc.G, B: sc.B, A: 255}
	}
	_, c0, h0 := rgbToOKLCH(seed.R, seed.G, seed.B)
	if c0 < 0.025 {
		return buildZincMonochromePalette(dark)
	}
	base := buildZincMonochromePalette(dark)
	accentC := clamp(c0, 0.10, 0.17)
	secH := math.Mod(h0+36, 360)
	base.Seed = s.RGB(seed.R, seed.G, seed.B)

	if dark {
		primary := oklchToColor(0.73, accentC, h0, 1.0)
		base.Primary = primary
		base.PrimarySoft = oklchToColor(0.70, accentC, h0, 0.14)
		base.PrimaryBorder = oklchToColor(0.70, accentC, h0, 0.34)
		base.OnPrimary = s.Hex("#0A0A0A")
		base.Secondary = oklchToColor(0.72, clamp(accentC*0.8, 0.07, 0.13), secH, 1.0)
		base.UserBubble = oklchToColor(0.46, accentC*0.85, h0, 1.0)
		base.ActivePillTint = oklchToColor(0.72, accentC, h0, 0.18)
		return base
	}

	primary := oklchToColor(0.50, accentC, h0, 1.0)
	base.Primary = primary
	base.PrimarySoft = oklchToColor(0.52, accentC, h0, 0.10)
	base.PrimaryBorder = oklchToColor(0.52, accentC, h0, 0.28)
	base.OnPrimary = s.RGB(255, 255, 255)
	base.Secondary = oklchToColor(0.54, clamp(accentC*0.8, 0.07, 0.13), secH, 1.0)
	base.UserBubble = primary
	base.ActivePillTint = oklchToColor(0.54, accentC, h0, 0.14)
	return base
}

// ResolvePresetSeed returns the seed NRGBA for presetID, using sysAccent when presetID is "system".
func ResolvePresetSeed(presetID string, sysAccent color.NRGBA) color.NRGBA {
	for _, p := range MonetPresets {
		if p.ID == presetID && p.Hex != "" {
			c := s.Hex(p.Hex)
			return color.NRGBA{R: c.R, G: c.G, B: c.B, A: 255}
		}
	}
	if sysAccent.A != 0 {
		return sysAccent
	}
	c := s.Hex(DefaultSeedHex)
	return color.NRGBA{R: c.R, G: c.G, B: c.B, A: 255}
}

func clamp(v, lo, hi float64) float64 {
	if math.IsNaN(v) {
		return lo
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func srgbToLinear(c uint8) float64 {
	x := float64(c) / 255.0
	if x <= 0.04045 {
		return x / 12.92
	}
	return math.Pow((x+0.055)/1.055, 2.4)
}

func linearToSRGB(x float64) uint8 {
	x = clamp(x, 0, 1)
	var v float64
	if x <= 0.0031308 {
		v = 12.92 * x
	} else {
		v = 1.055*math.Pow(x, 1.0/2.4) - 0.055
	}
	return uint8(math.Round(clamp(v*255.0, 0, 255)))
}

func rgbToOKLCH(r, g, b uint8) (L, C, H float64) {
	lr, lg, lb := srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)
	l := 0.4122214708*lr + 0.5363325363*lg + 0.0514459929*lb
	m := 0.2119034982*lr + 0.6806995451*lg + 0.1073969566*lb
	sc := 0.0883024619*lr + 0.2817188376*lg + 0.6299787005*lb

	l_ := math.Cbrt(l)
	m_ := math.Cbrt(m)
	s_ := math.Cbrt(sc)

	L = 0.2104542553*l_ + 0.7936177850*m_ - 0.0040720468*s_
	a := 1.9779984951*l_ - 2.4285922050*m_ + 0.4505937099*s_
	bb := 0.0259040371*l_ + 0.7827717662*m_ - 0.8086757660*s_

	C = math.Hypot(a, bb)
	H = math.Atan2(bb, a) * (180.0 / math.Pi)
	if H < 0 {
		H += 360.0
	}
	return L, C, H
}

func oklchToColor(L, C, H, alpha float64) s.Color {
	rad := H * (math.Pi / 180.0)
	a := C * math.Cos(rad)
	b := C * math.Sin(rad)

	l_ := L + 0.3963377774*a + 0.2158037573*b
	m_ := L - 0.1055613458*a - 0.0638541728*b
	s_ := L - 0.0894841775*a - 1.2914855480*b

	l := l_ * l_ * l_
	m := m_ * m_ * m_
	sc := s_ * s_ * s_

	lr := +4.0767416621*l - 3.3077115913*m + 0.2309699292*sc
	lg := -1.2684380046*l + 2.6097574011*m - 0.3413193965*sc
	lb := -0.0041960863*l - 0.7034186147*m + 1.7076147010*sc

	return s.RGBA(linearToSRGB(lr), linearToSRGB(lg), linearToSRGB(lb), float32(clamp(alpha, 0, 1)))
}
