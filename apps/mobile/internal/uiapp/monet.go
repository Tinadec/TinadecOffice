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

// MonetPalette holds clean TinadecOffice surface/line tokens plus restrained accent tokens.
type MonetPalette struct {
	PresetID        string
	Dark            bool
	Seed            s.Color
	Canvas          s.Color
	Card            s.Color
	CardSolid       s.Color
	Raised          s.Color
	Border          s.Color
	BorderHighlight s.Color
	Text            s.Color
	Muted           s.Color
	Subtle          s.Color
	Primary         s.Color
	PrimarySoft     s.Color
	PrimaryBorder   s.Color
	OnPrimary       s.Color
	Secondary       s.Color
	Success         s.Color
	Warning         s.Color
	Danger          s.Color
	UserBubble      s.Color
	BotBubble       s.Color
	GlassTint       s.Color
	AcrylicTint     s.Color
	ActivePillTint  s.Color
	TabBarSolidBg   s.Color
	TabInactiveIcon s.Color
}

// GenerateOfficePalette builds the exact TinadecOffice minimalist palette for presetID,
// keeping backgrounds pure clean zinc (or warm paper) with crisp 1px hairlines instead of
// washing surfaces in chromatic tints.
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
			PresetID:        "neutral",
			Dark:            true,
			Seed:            s.Hex("#FAFAFA"),
			Canvas:          s.Hex("#09090B"),
			Card:            s.RGBA(17, 17, 19, 0.86),
			CardSolid:       s.Hex("#111113"),
			Raised:          s.Hex("#18181B"),
			Border:          s.Hex("#27272A"),
			BorderHighlight: s.RGBA(255, 255, 255, 0.12),
			Text:            s.Hex("#FAFAFA"),
			Muted:           s.Hex("#A1A1AA"),
			Subtle:          s.Hex("#71717A"),
			Primary:         s.Hex("#FAFAFA"),
			PrimarySoft:     s.RGBA(250, 250, 250, 0.10),
			PrimaryBorder:   s.RGBA(250, 250, 250, 0.22),
			OnPrimary:       s.Hex("#09090B"),
			Secondary:       s.Hex("#A1A1AA"),
			Success:         s.Hex("#3FB950"),
			Warning:         s.Hex("#D29922"),
			Danger:          s.Hex("#F85149"),
			UserBubble:      s.Hex("#27272A"),
			BotBubble:       s.Hex("#111113"),
			GlassTint:       s.RGBA(20, 20, 23, 0.56),
			AcrylicTint:     s.RGBA(17, 17, 19, 0.82),
			ActivePillTint:  s.RGBA(250, 250, 250, 0.14),
			TabBarSolidBg:   s.RGBA(17, 17, 19, 0.96),
			TabInactiveIcon: s.Hex("#71717A"),
		}
	}
	return MonetPalette{
		PresetID:        "neutral",
		Dark:            false,
		Seed:            s.Hex("#18181B"),
		Canvas:          s.Hex("#FFFFFF"),
		Card:            s.RGBA(250, 250, 250, 0.88),
		CardSolid:       s.Hex("#FAFAFA"),
		Raised:          s.Hex("#F4F4F5"),
		Border:          s.Hex("#E4E4E7"),
		BorderHighlight: s.RGBA(24, 24, 27, 0.10),
		Text:            s.Hex("#09090B"),
		Muted:           s.Hex("#52525B"),
		Subtle:          s.Hex("#71717A"),
		Primary:         s.Hex("#18181B"),
		PrimarySoft:     s.RGBA(24, 24, 27, 0.08),
		PrimaryBorder:   s.RGBA(24, 24, 27, 0.18),
		OnPrimary:       s.Hex("#FFFFFF"),
		Secondary:       s.Hex("#52525B"),
		Success:         s.Hex("#1A7F37"),
		Warning:         s.Hex("#9A6700"),
		Danger:          s.Hex("#CF222E"),
		UserBubble:      s.Hex("#18181B"),
		BotBubble:       s.Hex("#FAFAFA"),
		GlassTint:       s.RGBA(255, 255, 255, 0.62),
		AcrylicTint:     s.RGBA(250, 250, 250, 0.86),
		ActivePillTint:  s.RGBA(24, 24, 27, 0.10),
		TabBarSolidBg:   s.RGBA(255, 255, 255, 0.97),
		TabInactiveIcon: s.Hex("#71717A"),
	}
}

func buildWarmInkPalette(dark bool) MonetPalette {
	if dark {
		return MonetPalette{
			PresetID:        "warm",
			Dark:            true,
			Seed:            s.Hex("#D97757"),
			Canvas:          s.Hex("#141413"),
			Card:            s.RGBA(28, 27, 25, 0.86),
			CardSolid:       s.Hex("#1C1B19"),
			Raised:          s.Hex("#262522"),
			Border:          s.Hex("#302E2A"),
			BorderHighlight: s.RGBA(245, 242, 235, 0.12),
			Text:            s.Hex("#F5F2EB"),
			Muted:           s.Hex("#B3ADA2"),
			Subtle:          s.Hex("#827C72"),
			Primary:         s.Hex("#D97757"),
			PrimarySoft:     s.RGBA(217, 119, 87, 0.14),
			PrimaryBorder:   s.RGBA(217, 119, 87, 0.34),
			OnPrimary:       s.Hex("#141413"),
			Secondary:       s.Hex("#B3ADA2"),
			Success:         s.Hex("#3FB950"),
			Warning:         s.Hex("#D29922"),
			Danger:          s.Hex("#F85149"),
			UserBubble:      s.Hex("#D97757"),
			BotBubble:       s.Hex("#1C1B19"),
			GlassTint:       s.RGBA(28, 27, 25, 0.58),
			AcrylicTint:     s.RGBA(28, 27, 25, 0.84),
			ActivePillTint:  s.RGBA(217, 119, 87, 0.18),
			TabBarSolidBg:   s.RGBA(28, 27, 25, 0.96),
			TabInactiveIcon: s.Hex("#827C72"),
		}
	}
	return MonetPalette{
		PresetID:        "warm",
		Dark:            false,
		Seed:            s.Hex("#C96442"),
		Canvas:          s.Hex("#FAF9F6"),
		Card:            s.RGBA(255, 255, 255, 0.88),
		CardSolid:       s.Hex("#FFFFFF"),
		Raised:          s.Hex("#F2F0EA"),
		Border:          s.Hex("#E5E1D8"),
		BorderHighlight: s.RGBA(20, 20, 19, 0.10),
		Text:            s.Hex("#1A1918"),
		Muted:           s.Hex("#5F5B54"),
		Subtle:          s.Hex("#878177"),
		Primary:         s.Hex("#C96442"),
		PrimarySoft:     s.RGBA(201, 100, 66, 0.10),
		PrimaryBorder:   s.RGBA(201, 100, 66, 0.28),
		OnPrimary:       s.Hex("#FFFFFF"),
		Secondary:       s.Hex("#5F5B54"),
		Success:         s.Hex("#1A7F37"),
		Warning:         s.Hex("#9A6700"),
		Danger:          s.Hex("#CF222E"),
		UserBubble:      s.Hex("#C96442"),
		BotBubble:       s.Hex("#FFFFFF"),
		GlassTint:       s.RGBA(250, 249, 246, 0.64),
		AcrylicTint:     s.RGBA(250, 249, 246, 0.86),
		ActivePillTint:  s.RGBA(201, 100, 66, 0.14),
		TabBarSolidBg:   s.RGBA(255, 255, 255, 0.97),
		TabInactiveIcon: s.Hex("#878177"),
	}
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
		base.OnPrimary = s.Hex("#09090B")
		base.Secondary = oklchToColor(0.72, clamp(accentC*0.8, 0.07, 0.13), secH, 1.0)
		base.UserBubble = oklchToColor(0.50, accentC, h0, 1.0)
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
