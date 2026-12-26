// Package uiapp implements TinadecOffice's Orca-aligned 5-tab mobile UI using MyGo.
package uiapp

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
)

// TabIconPNG renders a crisp 72x72 alpha-template PNG icon for iOS/Android bottom tabs.
func TabIconPNG(kind string) []byte {
	const size = 72
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	drawPixel := func(x, y int, a float64) {
		if x < 0 || y < 0 || x >= size || y >= size || a <= 0 {
			return
		}
		if a > 1 {
			a = 1
		}
		cur := img.NRGBAAt(x, y)
		na := uint8(math.Max(float64(cur.A), a*255))
		img.SetNRGBA(x, y, color.NRGBA{R: 255, G: 255, B: 255, A: na})
	}
	drawCircle := func(cx, cy, r, thickness float64, fill bool) {
		for y := 0; y < size; y++ {
			for x := 0; x < size; x++ {
				d := math.Hypot(float64(x)-cx, float64(y)-cy)
				if fill {
					if d <= r {
						drawPixel(x, y, math.Min(1, r-d+0.8))
					}
				} else if math.Abs(d-r) <= thickness {
					drawPixel(x, y, 1)
				}
			}
		}
	}
	drawRoundRect := func(x0, y0, x1, y1, rad, thick float64) {
		for y := int(y0 - thick - 1); y <= int(y1+thick+1); y++ {
			for x := int(x0 - thick - 1); x <= int(x1+thick+1); x++ {
				px := math.Max(x0+rad, math.Min(float64(x), x1-rad))
				py := math.Max(y0+rad, math.Min(float64(y), y1-rad))
				d := math.Hypot(float64(x)-px, float64(y)-py) - rad
				if math.Abs(d) <= thick {
					drawPixel(x, y, 1)
				}
			}
		}
	}
	drawLine := func(x0, y0, x1, y1, thick float64) {
		dx, dy := x1-x0, y1-y0
		length := math.Hypot(dx, dy)
		steps := int(length*2) + 1
		for i := 0; i <= steps; i++ {
			t := float64(i) / float64(steps)
			drawCircle(x0+dx*t, y0+dy*t, thick, 0, true)
		}
	}

	switch kind {
	case "feed":
		drawRoundRect(14, 14, 58, 58, 12, 2.6)
		drawLine(25, 29, 47, 29, 2.4)
		drawLine(25, 42, 42, 42, 2.4)
	case "bots":
		drawRoundRect(16, 22, 56, 52, 12, 2.6)
		drawLine(36, 12, 36, 22, 2.4)
		drawCircle(28, 37, 3.2, 0, true)
		drawCircle(44, 37, 3.2, 0, true)
		drawCircle(36, 11, 3.2, 0, true)
	case "agents":
		drawRoundRect(12, 16, 60, 56, 10, 2.6)
		drawLine(23, 30, 32, 37, 2.6)
		drawLine(32, 37, 23, 44, 2.6)
		drawLine(37, 45, 49, 45, 2.4)
	case "usage":
		drawCircle(36, 38, 22, 2.6, false)
		drawLine(36, 38, 49, 25, 2.8)
		drawCircle(36, 38, 3.6, 0, true)
	case "automations":
		drawCircle(36, 36, 22, 2.6, false)
		drawLine(36, 21, 36, 36, 2.6)
		drawLine(36, 36, 46, 43, 2.6)
	}

	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}
