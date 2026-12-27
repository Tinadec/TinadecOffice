package uiapp

import (
	"math"
	"sync"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

// Custom Apple iOS 26-inspired optical Liquid Glass GPU shader compiled via MyGo's ui/shader
// (runs natively on Metal/iOS, OpenGL ES/Android, Direct3D 11/Windows, Vulkan/Linux, and CPU).
//
// Optical features that distinguish true Liquid Glass from plain blur/acrylic:
//   1. Super-elliptical (x^4) convex bezel thickness with Snell's law (IOR 1.50) backdrop refraction
//   2. Prismatic RGB chromatic dispersion (separate R/G/B refraction offsets along curved edges)
//   3. 360° dual-lobe 45° diagonal studio Fresnel specular rim (no dead black rounded capsule ends)
//   4. Silky upper-meniscus dome sheen + subtle vibrancy/luminance glass transfer curve
//   5. Unified single-pass sliding active Liquid Droplet Lens with contact shadow, stronger
//      lens magnification, glossy top crescent highlight, elastic velocity stretch, and press glow.

var (
	liquidGlassShaderOnce sync.Once
	liquidGlassShaderVal  *shader.Shader
)

func liquidGlassShader() *shader.Shader {
	liquidGlassShaderOnce.Do(func() {
		liquidGlassShaderVal = shader.MustCompile(liquidGlassSource)
	})
	return liquidGlassShaderVal
}

const liquidGlassSource = `package main

var Dark float
var Tint vec4
var HasLens float
var LensRect vec4
var LensTint vec4
var PressPos vec2
var PressGlow float

func sdCapsule(p vec2, r vec4) float {
	h := r.zw * 0.5
	rad := min(h.x, h.y)
	q := abs(p - r.xy - h) - (h - vec2(rad, rad))
	return length(max(q, vec2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - rad
}

func capsuleNormal(p vec2, r vec4) vec2 {
	e := max(0.75 / pixelScale(), 0.35)
	gx := sdCapsule(p+vec2(e, 0.0), r) - sdCapsule(p-vec2(e, 0.0), r)
	gy := sdCapsule(p+vec2(0.0, e), r) - sdCapsule(p-vec2(0.0, e), r)
	l := length(vec2(gx, gy))
	if l < 0.00001 {
		return vec2(0.0, -1.0)
	}
	return vec2(gx, gy) / l
}

// snellProfile computes Apple's x^4 squircle bezel refraction magnitude for depth t inside bezel.
func snellProfile(t float, bezel float) float {
	if bezel <= 0.0 || t >= bezel {
		return 0.0
	}
	u := 1.0 - max(t, 0.0)/bezel
	u2 := u * u
	v := max(1.0-u2*u2, 0.0001)
	a := sqrt(v * sqrt(v))
	b := u2 * u
	n := sqrt(a*a + b*b)
	si := b / n
	co := a / n
	st := si / 1.50
	ct := sqrt(max(1.0-st*st, 0.0001))
	return (si*ct - co*st) / (co*ct + si*st) / 1.118034
}

func toneGlass(c vec3, dark float) vec3 {
	l := 0.2126*c.r + 0.7152*c.g + 0.0722*c.b
	if dark > 0.5 {
		// Clear obsidian crystal glass: low milky floor so backdrop shapes stay crisp and
		// visibly bend through the curved lens with heightened chromatic vibrancy.
		t := 0.045 + 0.62*(1.0-pow(max(1.0-l, 0.0), 1.65))
		return clamp(vec3(t, t, t)+(c-vec3(l, l, l))*1.38, vec3(0.0, 0.0, 0.0), vec3(1.0, 1.0, 1.0))
	}
	// Clear optical quartz glass: preserves crisp refracted shapes & color through the lens.
	t := 0.48 + 0.52*(1.0-pow(max(1.0-l, 0.0), 1.10))
	return clamp(vec3(t, t, t)+(c-vec3(l, l, l))*1.18, vec3(0.0, 0.0, 0.0), vec3(1.0, 1.0, 1.0))
}

func sampleChromatic(pos vec2, dir vec2, pull float, disp float) vec3 {
	qR := pos - dir*(pull*(1.0-disp))
	qG := pos - dir*pull
	qB := pos - dir*(pull*(1.0+disp))
	r := backdropSample(qR).r
	g := backdropSample(qG).g
	b := backdropSample(qB).b
	return vec3(r, g, b)
}

func Fragment(dst vec4, pos vec2) vec4 {
	sz := rectSize()
	outerRect := vec4(0.0, 0.0, sz.x, sz.y)
	d := sdCapsule(pos, outerRect)
	aa := clamp(0.5-d*pixelScale(), 0.0, 1.0)
	if aa <= 0.0 {
		return vec4(0.0, 0.0, 0.0, 0.0)
	}

	t := max(-d, 0.0)
	n := capsuleNormal(pos, outerRect)
	bezel := min(24.0, min(sz.x, sz.y)*0.48)
	refract := 22.0 * snellProfile(t, bezel)
	// Subtle convex optical magnification pulls refracted background inward cleanly.
	centerPull := (pos - sz*0.5) * 0.032
	c := sampleChromatic(pos-centerPull, n, refract, 0.18)
	c = toneGlass(c, Dark)

	// Optional subtle Monet hue tint on the outer capsule.
	if Tint.a > 0.0 {
		c = mix(c, Tint.rgb, Tint.a)
	}

	// Whisper-thin upper glass reflection (restrained iOS 26 clarity, never milky plastic).
	vNorm := clamp(pos.y/max(sz.y, 1.0), 0.0, 1.0)
	domeSheen := pow(max(1.0-vNorm*2.1, 0.0), 2.6)
	if Dark > 0.5 {
		c = c + vec3(0.032, 0.035, 0.042)*domeSheen
	} else {
		c = c + vec3(0.11, 0.115, 0.125)*domeSheen
	}

	// Razor-thin 45° dual-lobe studio Fresnel specular rim (crisp glass cut, never thick chrome).
	lightDir := normalize(vec2(-0.55, -0.84))
	lPrimary := pow(max(dot(n, lightDir), 0.0), 2.4)
	lBounce := pow(max(dot(n, -lightDir), 0.0), 3.0)
	rimSharp := exp(-pow(t/0.90, 2.0))
	rimSubtle := exp(-pow(t/2.8, 2.0))
	if Dark > 0.5 {
		specCol := vec3(0.94, 0.96, 1.0)
		rimStrength := 0.09 + 0.36*lPrimary + 0.18*lBounce
		c = c + specCol*rimSharp*rimStrength
		c = c + vec3(0.70, 0.78, 0.92)*rimSubtle*(0.025+0.055*lPrimary+0.025*lBounce)
	} else {
		specCol := vec3(1.0, 1.0, 1.0)
		rimStrength := 0.22 + 0.55*lPrimary + 0.25*lBounce
		c = mix(c, specCol, clamp(rimSharp*rimStrength, 0.0, 0.85))
		c = c + specCol*rimSubtle*(0.04+0.07*lPrimary)
		// Ultra-fine optical edge shadow so clear glass stays crisply defined on #F5F5F5.
		edgeCut := smoothstep(1.15, 0.0, t)
		c = mix(c, c*vec3(0.84, 0.85, 0.88), edgeCut*0.36*(1.0-lPrimary*0.75))
	}

	// Unified sliding Liquid Droplet active lens inside the outer bar!
	if HasLens > 0.5 && LensRect.z > 2.0 && LensRect.w > 2.0 {
		// Soft contact shadow directly under the floating crystal droplet.
		shadowRect := vec4(LensRect.x, LensRect.y+1.4, LensRect.z, LensRect.w)
		ds := sdCapsule(pos, shadowRect)
		if ds > 0.0 && ds < 5.0 {
			sh := exp(-pow(ds/2.4, 2.0))
			if Dark > 0.5 {
				c = c * (1.0 - 0.28*sh)
			} else {
				c = c * (1.0 - 0.09*sh)
			}
		}

		dl := sdCapsule(pos, LensRect)
		la := clamp(0.5-dl*pixelScale(), 0.0, 1.0)
		if la > 0.0 {
			tl := max(-dl, 0.0)
			nl := capsuleNormal(pos, LensRect)
			lBezel := min(18.0, min(LensRect.z, LensRect.w)*0.48)
			lRefract := 20.0 * snellProfile(tl, lBezel)
			lCenter := LensRect.xy + LensRect.zw*0.5
			lMag := (pos - lCenter) * 0.085
			lc := sampleChromatic(pos-lMag, nl, lRefract, 0.26)
			lc = toneGlass(lc, Dark)

			// Clean crystalline droplet lift (transparent liquid, NOT solid silver!).
			if Dark > 0.5 {
				lc = lc*1.08 + vec3(0.065, 0.070, 0.080)
			} else {
				lc = mix(lc, vec3(0.87, 0.89, 0.93), 0.22)
			}
			if LensTint.a > 0.0 {
				lc = mix(lc, LensTint.rgb, LensTint.a)
			}

			// Delicate curved top meniscus glint inside the droplet.
			lv := clamp((pos.y-LensRect.y)/max(LensRect.w, 1.0), 0.0, 1.0)
			lGloss := pow(max(1.0-lv*2.3, 0.0), 2.5)
			if Dark > 0.5 {
				lc = lc + vec3(0.065, 0.072, 0.085)*lGloss
			} else {
				lc = lc + vec3(0.14, 0.145, 0.16)*lGloss
			}

			// Crisp razor-thin 45° Fresnel specular edge around the liquid droplet.
			llPrimary := pow(max(dot(nl, lightDir), 0.0), 2.1)
			llBounce := pow(max(dot(nl, -lightDir), 0.0), 2.6)
			lRimSharp := exp(-pow(tl/0.95, 2.0))
			lRimSubtle := exp(-pow(tl/2.8, 2.0))
			if Dark > 0.5 {
				lc = lc + vec3(0.96, 0.98, 1.0)*lRimSharp*(0.14+0.42*llPrimary+0.20*llBounce)
				lc = lc + vec3(0.74, 0.82, 0.96)*lRimSubtle*(0.03+0.07*llPrimary+0.03*llBounce)
			} else {
				lc = mix(lc, vec3(1.0, 1.0, 1.0), clamp(lRimSharp*(0.38+0.50*llPrimary), 0.0, 0.90))
				lc = lc + vec3(1.0, 1.0, 1.0)*lRimSubtle*(0.05+0.08*llPrimary)
				lOuter := smoothstep(1.2, 0.0, tl)
				lc = mix(lc, lc*vec3(0.80, 0.82, 0.86), lOuter*0.36*(1.0-llPrimary*0.7))
			}

			c = mix(c, lc, la)
		}
	}

	// Interactive radial specular touch light bloom when finger/pointer presses the glass.
	if PressGlow > 0.005 {
		dist := length(pos - PressPos)
		rad := min(sz.y*1.5, 110.0)
		g := exp(-pow(dist/(rad*0.55), 2.0)) * PressGlow
		if Dark > 0.5 {
			c = c + vec3(0.88, 0.93, 1.0)*g*0.18
		} else {
			c = c + vec3(1.0, 1.0, 1.0)*g*0.24
		}
	}

	c = clamp(c, vec3(0.0, 0.0, 0.0), vec3(1.0, 1.0, 1.0))
	return vec4(c*aa, aa)
}
`

// liquidGlassMaterial paints either a standalone Liquid Glass capsule (HasLens=false, e.g. Chat
// composer & Toast) or the unified Liquid Glass Floating Tab Bar with its live spring-animated
// sliding droplet lens and elastic velocity stretch (HasLens=true).
type liquidGlassMaterial struct {
	dark     bool
	tint     s.Color
	hasLens  bool
	lensRect func() (x, y, w, h float32)
	lensTint s.Color
	pressAt  ui.Point
	glow     float32
	lastTick time.Time
	lastX    float32
	hasLastX bool
	stretch  float32
}

func (m *liquidGlassMaterial) AttachMaterial(el ui.Element) ui.Material {
	cp := *m
	return &cp
}

func (m *liquidGlassMaterial) UpdateMaterial(_ ui.Element, next ui.Material) bool {
	nm, ok := next.(*liquidGlassMaterial)
	if !ok || nm == nil {
		return false
	}
	m.dark = nm.dark
	m.tint = nm.tint
	m.hasLens = nm.hasLens
	m.lensRect = nm.lensRect
	m.lensTint = nm.lensTint
	return true
}

func (m *liquidGlassMaterial) PaintMaterial(p *ui.Painter, box ui.Rect, radii [4]float32) {
	if box.W <= 0 || box.H <= 0 {
		return
	}
	if p.Preferences().ReduceTransparency {
		bg := s.RGBA(28, 28, 30, 0.96)
		if !m.dark {
			bg = s.RGBA(255, 255, 255, 0.96)
		}
		p.FillRadii(box, radii, bg)
		return
	}

	now := p.Now()
	dt := float32(0.016)
	if !m.lastTick.IsZero() {
		if d := float32(now.Sub(m.lastTick).Seconds()); d > 0.001 && d < 0.1 {
			dt = d
		}
	}
	m.lastTick = now

	// Smooth press glow fade-in / fade-out.
	pressed := p.Pressed()
	if at, ok := p.PressedAt(); ok && pressed {
		m.pressAt = at
	}
	targetGlow := float32(0)
	if pressed {
		targetGlow = 1
	}
	k := float32(1 - math.Exp(float64(-dt*10)))
	m.glow += (targetGlow - m.glow) * k
	if math.Abs(float64(m.glow-targetGlow)) > 0.01 {
		p.RepaintNext()
	} else {
		m.glow = targetGlow
	}

	var lx, ly, lw, lh float32
	hasLens := float32(0)
	if m.hasLens && m.lensRect != nil {
		lx, ly, lw, lh = m.lensRect()
		hasLens = 1
		// Elastic liquid droplet stretch proportional to horizontal glide velocity!
		if m.hasLastX {
			vel := float32(math.Abs(float64(lx-m.lastX))) / max(dt, 0.008)
			targetStretch := min(vel/1400.0, 1.0)
			sk := float32(1 - math.Exp(float64(-dt*14)))
			m.stretch += (targetStretch - m.stretch) * sk
			if m.stretch > 0.01 {
				p.RepaintNext()
			} else {
				m.stretch = 0
			}
		}
		m.lastX = lx
		m.hasLastX = true
		extraW := m.stretch * 11.0
		shrinkH := m.stretch * 2.2
		lx -= extraW * 0.5
		lw += extraW
		ly += shrinkH * 0.5
		lh -= shrinkH
	}

	darkF := float32(0)
	blur := float32(4.6)
	if m.dark {
		darkF = 1
		blur = 4.2
	}

	liquidGlassShader().Draw(p, box, shader.Options{
		BackdropBlur: blur,
		Uniforms: map[string]any{
			"Dark":      darkF,
			"Tint":      m.tint,
			"HasLens":   hasLens,
			"LensRect":  []float32{lx, ly, lw, lh},
			"LensTint":  m.lensTint,
			"PressPos":  []float32{m.pressAt.X, m.pressAt.Y},
			"PressGlow": m.glow,
		},
	})
}
