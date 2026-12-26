package uiapp

import (
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Motion tokens aligned with Orca Mobile's EASE_OUT and critically damped springs,
// adapted for MyGo's native paint-time animation engine.
var (
	easeOutStrong = ui.CubicBezier(0.23, 1, 0.32, 1)

	// Floating bottom tab pill: crisp elastic glide preserving velocity on rapid taps.
	springTabPill = ui.Animation{Spring: ui.SpringOptions{Duration: 340 * time.Millisecond, Bounce: 0.22}}

	// Tab stage directional switch: critically damped, zero wobble.
	springPage = ui.Animation{Spring: ui.SpringOptions{Duration: 360 * time.Millisecond, Bounce: 0.0}}

	// Companion chat overlay push/pop (iOS/UIKit feel).
	springHero = ui.Animation{Spring: ui.SpringOptions{Duration: 420 * time.Millisecond, Bounce: 0.06}}

	// Tactile button/chip/card press & hover response.
	springPress = ui.Animation{Spring: ui.SpringOptions{Duration: 220 * time.Millisecond, Bounce: 0.16}}

	// Usage quota bar fill & chip color transitions.
	springBar = ui.Animation{Spring: ui.SpringOptions{Duration: 620 * time.Millisecond, Bounce: 0.06}}

	// Smooth Monet color/theme morph.
	animColorMorph = ui.Animation{Duration: 280 * time.Millisecond, Ease: easeOutStrong, Oklab: true, NonMotion: true}

	// Quick opacity crossfades (toast, badges, overlays).
	animFadeFast = ui.Animation{Duration: 200 * time.Millisecond, Ease: easeOutStrong, NonMotion: true}
)

// cardEnterTransition returns a staggered entrance transition for cards/sections.
func cardEnterTransition(index int) s.Attr {
	delay := time.Duration(index) * 38 * time.Millisecond
	if delay > 260*time.Millisecond {
		delay = 260 * time.Millisecond
	}
	return s.Of(
		s.Enter(s.Y(18), s.Scale(0.97), s.Opacity(0)),
		s.Exit(s.Y(-10), s.Opacity(0)),
		ui.Animate(&ui.Transition{
			Animation: ui.Animation{
				Spring: ui.SpringOptions{Duration: 380 * time.Millisecond, Bounce: 0.04},
				Delay:  delay,
			},
			Pose:    true,
			Opacity: true,
			Colors:  true,
		}),
	)
}

// messageEnterTransition animates chat bubbles rising cleanly into the thread.
func messageEnterTransition(fromUser bool) s.Attr {
	xOff := float32(-14)
	if fromUser {
		xOff = 14
	}
	return s.Of(
		s.Enter(s.X(xOff), s.Y(12), s.Scale(0.96), s.Opacity(0)),
		ui.Animate(&ui.Transition{
			Animation: springHero,
			Pose:      true,
			Opacity:   true,
			Colors:    true,
		}),
	)
}

// interactiveSurface gives cards/buttons Orca-style crisp press squash and smooth hover lift.
func interactiveSurface(hoverScale, pressScale float32) s.Attr {
	return s.Of(
		s.Hover(s.Scale(hoverScale)),
		s.Pressed(s.Scale(pressScale)),
		ui.Animate(&ui.Transition{
			Animation: springPress,
			Pose:      true,
			Colors:    true,
			Radius:    true,
		}),
	)
}

// rowPressTransition gives list rows a subtle tinted hover and smooth 0.985 press settle.
func rowPressTransition(pal MonetPalette) s.Attr {
	return s.Of(
		s.Hover(s.Background(s.RGBA(pal.Text.R, pal.Text.G, pal.Text.B, 0.055))),
		s.Pressed(s.Background(s.RGBA(pal.Primary.R, pal.Primary.G, pal.Primary.B, 0.12)), s.Scale(0.985)),
		ui.Animate(&ui.Transition{
			Animation: ui.Animation{Duration: 180 * time.Millisecond, Ease: easeOutStrong},
			Colors:    true,
			Pose:      true,
		}),
	)
}

// renderLiveStatusDot renders a crisp status dot with a breathing sonar pulse ring
// when a companion or agent is actively thinking, running, or waiting for approval.
func renderLiveStatusDot(pal MonetPalette, activity string, offline bool, size float32) {
	col := statusDotColor(pal, activity, offline)
	active := !offline && (activity == "thinking" || activity == "running" || activity == "waiting_approval")

	ui.Box().Style(
		s.Width(size),
		s.Height(size),
		s.Align(s.Center),
		s.Justify(s.Center),
	).Children(func() {
		if active {
			ringScale := ui.Keyframes([]ui.Keyframe{
				{At: 0, Value: 1.0},
				{At: 1400 * time.Millisecond, Value: 2.05, Ease: easeOutStrong},
				{At: 1800 * time.Millisecond, Value: 2.05},
			}, ui.KeyframeOptions{Repeat: ui.RepeatForever})
			ringAlpha := ui.Keyframes([]ui.Keyframe{
				{At: 0, Value: 0.55},
				{At: 1400 * time.Millisecond, Value: 0.0, Ease: easeOutStrong},
				{At: 1800 * time.Millisecond, Value: 0.0},
			}, ui.KeyframeOptions{Repeat: ui.RepeatForever, NonMotion: true})
			ui.Box().Style(
				s.Position(s.Absolute),
				s.Width(size),
				s.Height(size),
				s.Radius(size/2),
				s.Background(col),
				ui.LivePose(ui.AnimatedPose{Scale: ringScale}),
				ui.LiveOpacity(ringAlpha),
			)
		}
		ui.Box().Style(
			s.Width(size),
			s.Height(size),
			s.Radius(size/2),
			s.BorderWidth(2),
			s.BorderColor(pal.CardSolid),
			s.Background(col),
		)
	})
}

// renderAnimatedProgressBar animates a provider quota meter smoothly from 0 to pct%.
func renderAnimatedProgressBar(pal MonetPalette, pct float64, barColor s.Color) {
	target := float32(pct)
	animPct := ui.NewAnimated(0, springBar)
	animPct.Set(target)

	ui.Box().Style(
		s.Width(s.Fill),
		s.Height(8),
		s.Radius(4),
		s.Background(pal.Raised),
		s.Overflow(s.Clip),
	).Children(func() {
		ui.Box().Style(
			s.Dynamic(func() s.Attr {
				return s.Width(s.Percent(animPct.Get()))
			}),
			s.Height(s.Fill),
			s.Radius(4),
			s.Background(barColor),
		)
	})
}
