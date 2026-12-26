package uiapp

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/store"
)

func currentPalette(a *store.AppState) MonetPalette {
	return GenerateOfficePalette(a.MonetSeed.Get(), a.SystemAccent.Get(), a.DarkTheme.Get())
}

func currentMaterial(a *store.AppState) MaterialMode {
	switch MaterialMode(a.MaterialMode.Get()) {
	case MaterialAcrylic:
		return MaterialAcrylic
	case MaterialSolid:
		return MaterialSolid
	default:
		return MaterialLiquidGlass
	}
}

// renderAmbientCanvas renders TinadecOffice's clean solid canvas by default (zero gaudy orbs),
// or a full-bleed user-selected wallpaper with a readability scrim when configured in Settings.
func renderAmbientCanvas(a *store.AppState) {
	// 1. Pure solid architectural base canvas (smoothly transitions between light/dark/warm).
	ui.Box().Style(
		s.Position(s.Absolute),
		s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
		s.Dynamic(func() s.Attr {
			return s.Background(currentPalette(a).Canvas)
		}),
		ui.Animate(&ui.Transition{Animation: animColorMorph, Colors: true}),
	).PassThrough(true)

	// 2. Optional user-selected wallpaper + clean contrast scrim (completely absent by default).
	ui.Dynamic(func() {
		img := a.WallpaperImage.Get()
		if img == nil {
			return
		}
		pal := currentPalette(a)
		dim := a.WallpaperDim.Get()
		if dim <= 0 {
			dim = 0.58
		}
		ui.Box().Style(
			s.Position(s.Absolute),
			s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
			s.Overflow(s.Clip),
		).PassThrough(true).Children(func() {
			src := img
			ui.Image(func() ui.ImageSource { return src }).Fit(ui.Cover).Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				s.Width(s.Fill), s.Height(s.Fill),
			)
			scrim := s.RGBA(pal.Canvas.R, pal.Canvas.G, pal.Canvas.B, dim)
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Left(0), s.Top(0), s.Right(0), s.Bottom(0),
				s.Background(scrim),
			)
		})
	})
}
