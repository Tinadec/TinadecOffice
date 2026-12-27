package uiapp

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"

	"github.com/egoist/mygo/ui"
)

// Built-in TinadecOffice Companion vector character catalog, ported directly from
// apps/desktop/src/components/companion/avatarCatalog.ts and CompanionAvatar.vue
// so Mobile and Desktop render the exact same 20 character silhouettes, 13 theme inks,
// and FNV-1a deterministic defaults.

type companionCharPaint struct {
	D       string
	Fill    string
	Opacity float64
}

type companionCharEye struct {
	CX, CY, W, H, Tilt float64
}

type companionCharDef struct {
	ID     string
	Label  string
	Body   string
	Paints []companionCharPaint
	Eyes   []companionCharEye
}

type companionInkDef struct {
	ID           string
	Label        string
	Light        string
	Dark         string
	Gradient     [][2]string // [offset, hex]
	AutoEligible bool
}

var companionCharacters = []companionCharDef{
	{
		ID:    "whale",
		Label: "Whale",
		Body:  "M65.3 20.9l5.1 .1 4.8 .9 4.8 1.7 4.3 2.3 3.8 3.1 3 3.4 2.3 3.8 1.6 4.3 .9 4.3 0 4.8-.8 4.8-1.4 4.3-2.3 4.3-3.2 4.3-3.4 3.3-4.3 3.1-7.2 3.5-7.6 1.7-7.2 .1-9.6-1.6-3.3-1-2.9-1.7-8.8-8.9-6-4.7-3.3-.5-7.7 1.1-4.8-.1-4.7-1.2-1.9-1.2-1-1-.5-1.5 .4-1.4 1.1-1.3 1.9-1.3 4.7-1.5 7.7-.6 1.1-.5 .7-1 0-1.4-2.8-7.2-1.2-5.3-.1-4.3 .4-1.4 .9-1.2 1.9-.2 2 1 2.2 2.3 2.2 3.4 3.2 7.6 1.9 9.7 .5-.1 1.1-7.2 1.8-4.8 3.2-5.2 3.9-4.3 4.9-3.9 5.6-2.9 5.8-1.9z",
		Paints: []companionCharPaint{
			{
				D:       "M93.3 55.8l1-.3 .1 1.2-2.4 5.3-3.4 4.8-3.8 3.8-4.8 3.4-5.7 2.8-4.8 1.5-4.8 .4 20.1-17.4 5.2-3.7z",
				Fill:    "#ffffff",
				Opacity: 0.92,
			},
		},
		Eyes: []companionCharEye{{72.5, 48.4, 9.3, 23, -15.8}, {85.6, 43.4, 7, 22.9, -21.2}},
	},
	{
		ID:    "star",
		Label: "Star",
		Body:  "M40.1 4.4l1.5-.4 1.9 .1 5.2 1.1 1.9 .9 13.2 14.9 17.1-.8 5.2 1.1 1.8 .9 1.7 1.6 .7 2.4-.4 1.9-9.7 23.6 5.6 23.7 .1 1.9-.6 1.4-2.1 1.8-2.3 .5-19.9-1.8-16.6 15.5-1.9 1-1.9 .3-7-1.5-2.6-2.1-.9-2.4-2.8-24.1-16-13.6-1.1-1.5-.5-1.9 .4-1.9 1.2-1.5 18.9-13.6 7.1-24.6 1-1.7z",
		Eyes:  []companionCharEye{{53.9, 53.4, 7.2, 18.8, -10}, {65.1, 49.2, 7.2, 18.8, -10}},
	},
	{
		ID:    "moon",
		Label: "Moon",
		Body:  "M44.4 4.3l8-.1 11.7 2.5 6.6 2.6 5.6 3.8 5.6 5.7 4.4 7.1 3.1 7.9 1.5 8.5 .1 9.4-1.6 9.4-3.2 8.9-4.9 8.4-5.9 6.8-7 5.4-7.5 3.6-8 1.7-7.5-.2-10.7-2.3-5.8-2.1-5-3-5.3-4.7-4.7-6.1-3.4-7.1-1.6-6.1 .3-4.2 .5-.9 .9-.4 7.5 1.7 6.1 5.3 1.5 0 2.8-1.1 2.5-1.8 2.3-2.3 2.2-3.1 2.7-6.3 .9-7-.9-6.6-1.3-3.1-1.6-2.5-1.8-1.9-1.3-.7-2.8 .9-6.1 3.1-1.9 .4-7-1.6-.7-1.2 .1-1.9 1.1-3.7 2.2-3.8 3.9-4.8 4.3-4.1 4.6-3.2 4.7-2.5 4.7-1.7z",
		Eyes:  []companionCharEye{{61.3, 54.8, 6.9, 18.1, -10}, {72.4, 50.7, 6.9, 18.1, -10}},
	},
	{
		ID:    "cloud",
		Label: "Cloud",
		Body:  "M43.6 11.6l6.7 .1 6.6 1.9 5.3 3.4 7.7 7.9 11.3 2.5 3.6 1.6 3.6 2.5 4.1 4.7 2.6 5.7 .9 6.6-1.1 6.5-1.5 3.6-1.9 2.9-4.9 5.3-17 11.4-6.8 3.5-8.9 2.8-9.5 1.3-13.1 2.5-6.5 .2-5.9-1.1-4.2-1.8-3.6-2.6-2.7-3-2.2-3.6-1.5-4.2-.7-4.1 .2-4.2 1-4.1 1.5-3.6 2.4-3.6 8.6-8.8 1.8-2.5 1.3-2.9 2.5-10.7 1.7-3.6 2.2-3.2 3.5-3.6 3.9-2.7 4.5-1.9z",
		Eyes:  []companionCharEye{{55.7, 62.2, 8.5, 20.1, -10.7}, {74.4, 55.5, 6.8, 20, -11.5}},
	},
	{
		ID:    "spark",
		Label: "Spark",
		Body:  "M32.9 4.3l2.9-.2 2.3 1 21.5 19.1 1.5-.7 2.4-2.3 1.9-1.1 2.3-.1 2.1 1.2 1.2 1.7 3.1 7.6 8.4 13.9 2.6 6.5 1.2 6.2-.2 7-1.6 7-3.1 6.4-4.4 5.8-5.3 4.8-6.3 3.9-6.4 2.4-7 1.4-7 .1-6.9-1.2-6.4-2.4-5.8-3.7-5-4.8-3.7-5.5-2.4-6.1-.9-4-.3-4.1 .3-4.6 .8-4.1 2.5-7 6-11 1.8-4.1 .9-3.4 3.4-21.5 1.2-2.5z",
		Eyes:  []companionCharEye{{60.7, 67.1, 8.3, 19.7, -11.2}, {76.9, 61, 6.2, 19.6, -12.1}},
	},
	{
		ID:    "bear",
		Label: "Bear",
		Body:  "M63.8 4.5l5.2-.4 4.9 1.4 3.9 2.8 2.9 4.4 1 3.2 .1 3.9-.5 2.7-1.7 4.4-.2 2.1 .9 2.2 3.8 4.4 2.6 3.8 1.9 3.9 1.3 3.8 1 4.4 .3 4.9-.3 4.9-1.1 4.9-2.8 7.1-4.3 6.7-5.7 5.9-6.9 4.7-7.6 3.3-7.7 1.8-8.2 .2-7.6-1.3-7.1-2.7-6.6-4.3-5.4-5.5-3.6-6.1-2.5-7.1-.8-7.1 .6-7.1 2.1-7.1-3.5-3.3-2.3-3.8-1.1-4.3 .5-5 1.3-3.2 2.5-3.3 2.9-2.2 3.8-1.5 4.4-.4 3.9 .8 3.8 2 3.2 3.3 7.1-2.9 8.2-2 1.1-.7 .9-1.3 1.3-6.1 2.2-4 3.3-3.1z",
		Eyes:  []companionCharEye{{62.1, 63.9, 9, 21.4, -11.5}, {80.4, 57, 6.7, 21.3, -13.3}},
	},
	{
		ID:    "puppy",
		Label: "Puppy",
		Body:  "M48.2 13.7l4.1 0 4.3 .5 7.7 2.3 3.8-2.2 3.9-.5 3.2 .8 2.8 1.7 2.2 2.7 15 26.4 .8 4.4-.3 2.2-.9 2.2-2.6 3.1-3.8 1.9-3.8 .2-3.9-1.3-3.8 6.5-4.9 5.5-5.5 4.2-6.6 3.2-4.4 1.3-4.3 .8-5 .2-4.3-.4-4.4-1-4.4-1.6-3.8-2-3.9-2.8-.4 .8-1.4 7.1-1.2 2.2-1.9 2-2.7 1.6-2.8 .6-2.7-.1-2.7-.9-2.3-1.5-1.8-2.2-1.2-2.8-.3-2.7 5.5-34.5 1.1-3.2 1.3-1.7 1.8-1.7 4.1-1.6 5.4-7.7 3.4-3.3 3.8-2.8 4.3-2.4 4.4-1.8 4.4-1.1z",
		Eyes:  []companionCharEye{{58, 51.9, 8.8, 20.6, -11.1}, {74.8, 45.6, 6.3, 20.5, -12.6}},
	},
	{
		ID:    "kitty",
		Label: "Kitty",
		Body:  "M62.4 4.2l1.6-.1 1.5 1.2 7.4 21.3 3.7 6.4 6.2 7.4 3.1 5.9 1.5 4.8 .7 5.3-.2 5.4-1.1 5.3-3 7.4-4.4 6.4-5.3 5.4-6.9 4.6-7.5 3.1-8 1.7-8 .2-7.4-1.4-4.3-1.5-3.7-1.8-3.8-2.5-3.1-2.7-2.7-3-2.5-3.7-1.9-3.7-1.4-4.3-.9-5.3 .1-5.8 1.4-7 1.6-4.2 2-3.8 .8-3.2 .2-20.2 1.1-1.4 1.1-.3 1.1 .3 12.2 9.7 5.9-2.5 8-2.1 3.2-1.8 2.3-2.4 8.3-16z",
		Eyes:  []companionCharEye{{59.6, 65.1, 9.4, 22.6, -11.9}, {77.5, 58.4, 7, 22.5, -14}},
	},
	{
		ID:    "bunny",
		Label: "Bunny",
		Body:  "M49.3 4.4l1.5-.4 2 1.2 1.6 2.7 1.2 3.4 1.6 8.9 .2 6-.2 6.4 .6 3 2.4 2.5 5.4 3 3.4 2.4 5.1 5.5 2.4 3.9 1.7 4 1.1 4.4 .4 4.5-.5 5.9-1.6 5.5-2.8 5.4-3.6 4.5-4.6 3.8-4.9 2.7-5.5 1.7-5.9 .7-6-.5-5.4-1.7-4.9-2.5-4.7-3.7-3.8-4.5-2.7-4.9-1.8-5.5-.7-5.9 .6-6.5 1.9-5.9 3.1-5.4 4.6-5.5-.4-2-3.4-8.4-1.8-6.9-.6-6.9 .3-3 .6-2 1.3-1.4 2-.1 2.5 1.5 2.1 2.5 4 6.9 2.1 5.5 1.7 5.9 1.5 2.1 1.8-1.6 .7-2-.4-12.4 1-8.9 1.6-4.9z",
		Eyes:  []companionCharEye{{59.2, 69.2, 8.2, 19.3, -12}, {72.9, 64, 5.6, 19.1, -15.4}},
	},
	{
		ID:    "octopus",
		Label: "Octopus",
		Body:  "M41.9 4.2l4.4-.2 4.5 .3 8 2 4 1.7 3.5 2.1 3.4 2.7 2.8 3 2.4 3.3 1.9 3.4 1.5 4 .8 4 .3 4-.3 4.5-.9 4-1.4 4 1.4 1.5 9.8 5.7 1.7 1.5 1.2 1.6 .9 2.3 .4 2.3-.2 2.3-.8 2.3-1.6 2.2-2.2 1.8-2.9 1.1-2.3 .1-2.2-.3-6.6-3.2 2.7 6.2 .2 4-.6 2.3-1.4 2.3-1.8 1.7-1.7 1-4 .8-4-.9-2.8-2-2.3-3.6-.3 .7 .2 5.7-1.6 3.8-1.7 1.8-2 1.3-2.6 .8-2.3 .1-3.4-.9-3-2.3-1.7-2.8-1.3-5.2-.3-.6-.6 .1-3.1 7.9-2 2.9-1.7 1.3-2.3 1-2.3 .4-2.3-.2-2.4-.8-2.4-1.7-1.7-2.3-.9-2.3-.3-2.3 .3-2.2 4.8-13.8 .4-3.4-1.2-3.4-6.9-7.9-3.4-6.4-1.2-4-.6-4 0-4 .5-4.5 1.6-5.2 2.5-5.1 3.2-4.6 4.3-4.3 5-3.7 5.3-2.7 5.7-1.9z",
		Eyes:  []companionCharEye{{53.6, 44.1, 8.6, 19.9, -10}, {71.1, 37.5, 6.1, 19.9, -10}},
	},
	{
		ID:    "sprout",
		Label: "Sprout",
		Body:  "M63.2 4.1l3 .2 1.2 .8 .7 1.1 .3 1.6-.2 2.1-1.6 4.2-3.6 5-4.7 4.4-4.8 3-5.4 1.7-.3 1.1 .4 2.6 .6 .5 4.7-.1 4.3 .5 6.3 1.7 6.3 3.2 5.7 4.9 4.4 6.1 2.6 6.8 .8 7.4-1.1 7.4-2.4 6.3-3.7 5.7-4.8 5-5.7 4-6.3 2.8-6.9 1.6-6.8 .2-6.8-1-4.8-1.6-4.7-2.5-4.1-3.2-3.5-3.7-2.7-4.2-2-4.7-1.1-4.7-.4-5.3 .6-4.7 1.2-4.8 2.1-4.7 2.8-4.2 3.4-3.9 4.2-3.5 4.8-2.9 5.4-2.3 0-1.6-.2-.4-3.1 1.6-3.7 .7-3.7-.2-3.7-.9-3.1-1.5-2.6-2.1-1.4-2.4 0-2.1 .9-1.6 1.5-1.2 2.6-1 2.7-.4 5.7 .5 6.3 2.6 .3-3.1 1.3-1.9 2.1-.7 2.6 .9 4-5.7 4.4-4.5 5.1-3.3z",
		Eyes:  []companionCharEye{{59.4, 69.3, 8.7, 20.6, -11.1}, {75.5, 63.2, 6.3, 20.6, -12.6}},
	},
	{
		ID:    "bloom",
		Label: "Blossom",
		Body:  "M45 4.1l3-.1 2.9 .4 2.9 .9 2.8 1.5 2.4 1.9 2.1 2.3 3 5.3 4-1.3 4.6-.4 4.6 .9 4 2 3.7 3.3 2.7 4 1.5 4.6 .4 4.6-.7 4.6-1.9 4.6-2.2 3.3-4.1 3.6-.5 1.1 3.1 4.1 1.6 2.8 1.2 3.5 .6 3.4-.1 4.1-.8 3.4-1.4 3.5-1.9 2.9-2.3 2.5-2.8 2-3 1.5-2.8 .9-3.5 .3-2.8-.2-6.4-2-2.8 4.9-4.1 3.9-5.1 2.5-5.8 .8-4-.6-4-1.7-3.5-2.6-2.5-3.1-2.3-4.6-.9-4.6 .3-5.1 1.4-4.6-6.3-2.6-2.7-2-2.2-2.3-1.8-2.9-1.2-2.9-.8-3.4-.2-3.5 .4-3.4 1.1-3.5 1.8-3.4 2.2-2.9 2.8-2.4 2.9-1.7 3.4-1.2 4.1-.5 .3-.5-.9-5.2 .3-4.6 1.3-4.6 2.4-4.1 2.6-2.8 3.1-2.3 3.5-1.5z",
		Eyes:  []companionCharEye{{54.2, 55.2, 8, 18.1, -10}, {69.4, 49.5, 5.1, 18.1, -10}},
	},
	{
		ID:    "acorn",
		Label: "Acorn",
		Body:  "M47.6 4l2.1 .6 1.3 1.5 .4 1.5-.4 5.2 .3 .3 8.8-.1 7.7 1 7.3 2.1 5.7 2.9 3.6 2.9 2.6 3 1.8 3.4 .9 3.7 0 4.1-1 3.6-1.7 2.2-3.9 3 2.9 8.3 .9 8.3-.9 8.3-2.7 7.7-4.2 6.8-2.9 3.1-3.2 2.6-6.7 3.8-3.7 1.2-4.1 .8-7.2 0-7.3-1.7-7-3.6-5.9-5.1-4.8-6.3-3.3-7.3-1.8-7.7-.1-8.3-4.5-1.5-2.6-1.7-2.6-4.1-1.1-4.1 0-4.2 1.2-4.1 2.2-4.1 2.8-3.7 5.2-4.6 6.3-3.8 7.2-3.2 8.3-2.3 .9-8.3 1.2-1.4z",
		Eyes:  []companionCharEye{{63.6, 63.3, 9.6, 22.7, -11.9}, {79.5, 57.3, 6.5, 22.5, -15.5}},
	},
	{
		ID:    "squircle",
		Label: "Squircle",
		Body:  "M54.5 4.2l3.9-.2 3.7 .3 11.6 2.7 3.1 1.6 2.8 1.9 2.6 2.7 2.2 3.1 2.4 4.8 1.9 5.8 3.7 19.4 .8 11.1-.4 4.7-1 4.7-1.3 3.5-1.8 3.4-4.8 5.8-6.4 4.7-8 4-14.2 5.3-9.5 2.2-7.4 .1-10.5-2.2-5.3-2.5-4.3-3.7-3.3-4.8-2.7-6.3-2.4-9.5-2.8-17.9-.2-7.8 1.3-7.9 2.2-5.3 2.8-4.2 4.1-4.2 4.3-3.1 6.3-3.4 11.6-4.6 7.9-2.7z",
		Eyes:  []companionCharEye{{52.6, 52.4, 8.4, 22.1, -10}, {67.3, 46.9, 8.4, 22.1, -10}},
	},
	{
		ID:    "gumdrop",
		Label: "Gumdrop",
		Body:  "M38.7 4.5l4.4-.5 4.6 .8 4.1 1.9 3.7 3.2 23.2 36.6 2.3 5 1.4 5.1 .7 6.4-.7 6.4-1.8 6.1-3.1 5.7-4.1 5.1-5.2 4.2-5.8 3.1-6 1.8-6.4 .6-6.4-.6-6-1.8-5.9-3.1-5.1-4.2-4.1-5.1-3-5.4-1.9-6.4-.7-6 .5-5.9 9-41.6 2-4.1 2.6-3.2 3.4-2.5z",
		Eyes:  []companionCharEye{{52.1, 40.3, 9.7, 22.9, -15.2}, {64.8, 35.6, 6.3, 23, -27}},
	},
	{
		ID:    "peanut",
		Label: "Peanut",
		Body:  "M43.5 4l6.6 .7 5.8 2.2 5.4 3.8 4.1 4.7 2 3.8 1.4 4.3 1.3 11.9 1 4.3 1.6 3.8 5.8 10.5 1.4 3.8 .8 4.3 .1 6.2-1 5.7-2.1 5.5-3.2 4.9-4.1 4.3-4.8 3.4-5.6 2.4-5.7 1.3-6.1 .1-5.8-1.1-5.7-2.2-4.7-3.1-4.3-4.1-3.3-4.8-2.5-5.7-1.2-5.7-.1-6.7 1.7-9 .4-4.3-.5-4.7-2.5-9.6-.6-3.8 .2-5.2 1.2-5.2 1.5-3.4 2.2-3.3 2.5-2.9 2.8-2.3 3.4-2.1 3.4-1.4 3.8-.9z",
		Eyes:  []companionCharEye{{50.9, 31.5, 8.7, 20.5, -11.9}, {64.2, 26.5, 5.7, 20.3, -16.3}},
	},
	{
		ID:    "saucer",
		Label: "Saucer",
		Body:  "M45 22.7l6.7 .1 6.7 1.9 4.3 2.5 3.5 3.1 2.8 3.5 2.5 4.5 6.8 .9 5.6 1.2 4.5 1.6 3.5 2.1 2.8 2.8 1.3 3.5-.5 3.5-2 3.5-2.6 2.8-3.5 2.8-4.5 2.8-5.1 2.6-12 4.4-13.6 3.1-13.6 1.5-12.6-.3-5.5-.7-5-1.2-4.1-1.6-3.5-2-2.8-3.1-1.1-3 .5-3.5 2-3.6 2.7-3 3.7-2.9 10.3-5.6 .7-5.1 1.5-4.5 2.6-4.5 3.1-3.5 3-2.4 3.5-2 3.5-1.4z",
		Eyes:  []companionCharEye{{53.6, 45, 7.8, 18.4, -14.5}, {66.2, 40.3, 5, 18.3, -25.1}},
	},
	{
		ID:    "beacon",
		Label: "Beacon",
		Body:  "M40 4.1l2.7 0 2.5 .9 2 1.7 1.1 2.1 .5 2-.2 2.1-2.1 4.1-.4 1.6 1.5 7.7 9-3.1 4.1-.2 18.5 4 3.1 1.6 2.4 2.3 1.3 2.1 .9 2.6 5.8 33.4-.4 3.1-1.3 3.1-2 2.5-2.6 1.9-41.7 15.7-4.1 .7-19.6-4-3.5-1.9-2.5-2.5-1.2-2.1-.8-2.6-5.7-32.9 .4-3.1 1-2.7 1.7-2.5 2.4-1.9 28.4-10.9-1.5-9.3-.7-1-3.5-3.3-.9-1.9-.4-2 .5-2.6 1.1-2.1 1.7-1.5z",
		Eyes:  []companionCharEye{{55.5, 65.3, 8.4, 22.1, -10}, {74.2, 58.3, 8.4, 22.1, -10}},
	},
	{
		ID:    "pebbles",
		Label: "Pebbles",
		Body:  "M47.3 4.5l2.7-.4 2.7 .1 13.7 3 4.3 2.1 3.3 3.4 1.3 2.2 1 2.8 2 12-.5 4.3-3.1 7.7 .2 .5 8.4 1.9 2.7 1 3.3 2.1 2.7 2.8 2.4 4.3 1.4 6.5 .1 4.4-.8 3.8-1.3 2.7-2 2.8-2.4 2.2-2.7 1.6-45.5 17-3.3 .6-3.2-.2-19.2-4.2-4.9-2.8-3.4-3.8-1.9-4.4-1.3-7.7 .2-3.2 .8-2.8 1.3-2.7 2-2.7 3.2-2.8 7.9-3.8 2.5-2.2-.4-1.6-5.4-6.1-1.8-3.8-2.3-12.5 .2-3.3 .7-2.7 2.6-4.4 2.2-2 2.2-1.4z",
		Eyes:  []companionCharEye{{51.2, 34.1, 6.9, 18.1, -10}, {66.4, 28.4, 6.9, 18.1, -10}},
	},
	{
		ID:    "plus",
		Label: "Plus",
		Body:  "M44.6 4.3l3.3-.1 11.9 2.5 2.5 1.3 1.3 1.4 .7 1.6 2.1 11.4 4.1-1.2 2.1 0 12.3 2.6 2.8 1.6 1.2 1.5 .7 1.5 3.8 21.6-.5 3.1-1 1.5-1.3 1.3-17 6.6 3.4 20.4-.4 2.5-1.2 2.1-2.3 1.6-19 6.9-2-.2-11.9-2.5-2.5-1.3-1.3-1.4-.7-1.6-2.1-11.4-4.1 1.2-2.1 0-12.3-2.6-2.8-1.6-1.2-1.5-.7-1.5-3.8-21.6 .5-3.1 1-1.5 1.3-1.3 17-6.6-3.4-20.4 .2-2 1.1-2.2 2.6-2z",
		Eyes:  []companionCharEye{{54.5, 53.1, 6.1, 15.9, -10}, {64.5, 49.4, 6.1, 15.9, -10}},
	},
}

var companionCharByID = func() map[string]companionCharDef {
	m := make(map[string]companionCharDef, len(companionCharacters))
	for _, c := range companionCharacters {
		m[c.ID] = c
	}
	return m
}()

var companionCharAliases = map[string]string{
	"dolphin":  "whale",
	"seahorse": "whale",
	"starfish": "star",
	"puffer":   "cloud",
	"crab":     "octopus",
	"jelly":    "octopus",
	"wave":     "octopus",
	"turtle":   "acorn",
	"cushion":  "squircle",
	"hex":      "bloom",
	"zed":      "bear",
}

var defaultCompanionCharIDs = []string{
	"star", "moon", "cloud", "octopus", "spark",
	"bear", "puppy", "sprout", "bloom", "squircle",
	"gumdrop", "peanut", "bunny", "kitty", "acorn",
}

var companionInks = []companionInkDef{
	{ID: "indigo", Label: "Indigo", Light: "#4D6BFE", Dark: "#6A84FF", AutoEligible: true},
	{ID: "cobalt", Label: "Cobalt", Light: "#2563EB", Dark: "#3B82F6", AutoEligible: true},
	{ID: "cyan", Label: "Cyan", Light: "#06B6D4", Dark: "#22D3EE", AutoEligible: true},
	{ID: "emerald", Label: "Emerald", Light: "#10B981", Dark: "#34D399", AutoEligible: true},
	{ID: "amber", Label: "Amber", Light: "#FFB020", Dark: "#F59E0B", AutoEligible: true},
	{ID: "tangerine", Label: "Tangerine", Light: "#FF6B1A", Dark: "#FF8A2E", AutoEligible: true},
	{ID: "coral", Label: "Coral", Light: "#FF3E51", Dark: "#FF5A7A", AutoEligible: true},
	{ID: "rose", Label: "Rose", Light: "#F43F85", Dark: "#FB7185", AutoEligible: true},
	{ID: "violet", Label: "Violet", Light: "#8B5CF6", Dark: "#A78BFA", AutoEligible: true},
	{ID: "brown", Label: "Bronze", Light: "#9A6B44", Dark: "#B6885E", AutoEligible: false},
	{ID: "slate", Label: "Slate", Light: "#64748B", Dark: "#94A3B8", AutoEligible: false},
	{ID: "ink", Label: "Monochrome", Light: "#141416", Dark: "#F1F2F4", AutoEligible: false},
	{
		ID:    "aurora",
		Label: "Aurora",
		Light: "#00B8D4",
		Dark:  "#2EE6E0",
		Gradient: [][2]string{
			{"0", "#A4FFB0"},
			{"0.42", "#00F0E4"},
			{"1", "#2E9EF7"},
		},
		AutoEligible: false,
	},
}

var companionInkByID = func() map[string]companionInkDef {
	m := make(map[string]companionInkDef, len(companionInks))
	for _, ink := range companionInks {
		m[ink.ID] = ink
	}
	return m
}()

var defaultCompanionInkIDs = func() []string {
	out := make([]string, 0, len(companionInks))
	for _, ink := range companionInks {
		if ink.AutoEligible {
			out = append(out, ink.ID)
		}
	}
	return out
}()

var companionInkAliases = map[string]string{
	"deepseek": "indigo",
	"blue":     "cobalt",
	"sky":      "cyan",
	"green":    "emerald",
	"yellow":   "amber",
	"orange":   "tangerine",
	"red":      "coral",
	"magenta":  "rose",
	"gray":     "slate",
	"graphite": "slate",
	"black":    "ink",
	"charcoal": "ink",
}

var hexInkRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func resolveCompanionCharID(raw string) string {
	k := strings.ToLower(strings.TrimSpace(raw))
	if k == "" {
		return ""
	}
	if _, ok := companionCharByID[k]; ok {
		return k
	}
	return companionCharAliases[k]
}

func resolveCompanionInkID(raw string) string {
	k := strings.ToLower(strings.TrimSpace(raw))
	if k == "" {
		return ""
	}
	if _, ok := companionInkByID[k]; ok {
		return k
	}
	return companionInkAliases[k]
}

// fnv1a32 matches Desktop avatarCatalog.ts fnv1a32 (UTF-16 code unit loop).
func fnv1a32(text string) uint32 {
	var value uint32 = 2166136261
	for _, r := range text {
		value = (value ^ uint32(r)) * 16777619
	}
	return value
}

// DefaultCompanionCharacterForSeed mirrors Desktop's murmur3-mixed deterministic shape hash.
func DefaultCompanionCharacterForSeed(seed string) string {
	trimmed := strings.TrimSpace(seed)
	if trimmed == "" {
		return "gumdrop"
	}
	v := fnv1a32(trimmed)
	v = (v ^ (v >> 16)) * 73244475
	v = (v ^ (v >> 13)) * 3266489909
	idx := (v ^ (v >> 16)) % uint32(len(defaultCompanionCharIDs))
	return defaultCompanionCharIDs[idx]
}

// DefaultCompanionInkForSeed mirrors Desktop's mulberry32 deterministic ink hash.
func DefaultCompanionInkForSeed(seed string) string {
	trimmed := strings.TrimSpace(seed)
	if trimmed == "" {
		return "indigo"
	}
	t := fnv1a32(trimmed) + 1831565813
	n := (t ^ (t >> 15)) * (1 | t)
	n = (n + (n^(n>>7))*(61|n)) ^ n
	u := float64(n^(n>>14)) / 4294967296.0
	idx := int(math.Floor(u * float64(len(defaultCompanionInkIDs))))
	if idx < 0 || idx >= len(defaultCompanionInkIDs) {
		return "indigo"
	}
	return defaultCompanionInkIDs[idx]
}

// VectorAvatarLook holds a resolved built-in TinadecOffice vector character & ink.
type VectorAvatarLook struct {
	Shape string
	Color string
}

// ResolveCompanionVectorLook parses `vector:<shape>:<color>` or computes the deterministic
// TinadecOffice default look from companionID / name so Mobile matches Desktop 1:1.
func ResolveCompanionVectorLook(avatar, companionID, name string) VectorAvatarLook {
	seed := strings.TrimSpace(companionID)
	if seed == "" {
		seed = strings.TrimSpace(name)
	}
	fallback := VectorAvatarLook{
		Shape: DefaultCompanionCharacterForSeed(seed),
		Color: DefaultCompanionInkForSeed(seed),
	}
	trimmed := strings.TrimSpace(avatar)
	if strings.HasPrefix(strings.ToLower(trimmed), "vector:") {
		rest := trimmed[len("vector:"):]
		parts := strings.SplitN(rest, ":", 2)
		if shape := resolveCompanionCharID(parts[0]); shape != "" {
			col := "indigo"
			if len(parts) > 1 {
				rawCol := strings.TrimSpace(parts[1])
				if hexInkRe.MatchString(rawCol) {
					col = strings.ToLower(rawCol)
				} else if resolved := resolveCompanionInkID(rawCol); resolved != "" {
					col = resolved
				}
			}
			return VectorAvatarLook{Shape: shape, Color: col}
		}
	}
	return fallback
}

var (
	vectorSVGCacheMu sync.RWMutex
	vectorSVGCache   = make(map[string]*ui.SVG)
)

// companionVectorSVG builds and memoizes the exact multi-layer SVG rendered by Desktop's
// CompanionAvatar.vue (including gradient fills, whale belly paint, and eye-cutout SVG mask).
func companionVectorSVG(shape, ink string, dark bool) *ui.SVG {
	key := fmt.Sprintf("%s|%s|%t", shape, ink, dark)
	vectorSVGCacheMu.RLock()
	if cached, ok := vectorSVGCache[key]; ok {
		vectorSVGCacheMu.RUnlock()
		return cached
	}
	vectorSVGCacheMu.RUnlock()

	def, ok := companionCharByID[shape]
	if !ok {
		def = companionCharByID["gumdrop"]
	}

	var gradXML string
	fillAttr := "#4D6BFE"
	if hexInkRe.MatchString(ink) {
		fillAttr = ink
	} else {
		inkDef, found := companionInkByID[ink]
		if !found {
			inkDef = companionInkByID["indigo"]
		}
		if len(inkDef.Gradient) > 0 {
			var stops strings.Builder
			for _, st := range inkDef.Gradient {
				fmt.Fprintf(&stops, `<stop offset="%s" stop-color="%s"/>`, st[0], st[1])
			}
			gradXML = fmt.Sprintf(`<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="18" y1="10" x2="78" y2="92">%s</linearGradient>`, stops.String())
			fillAttr = "url(#g)"
		} else if dark {
			fillAttr = inkDef.Dark
		} else {
			fillAttr = inkDef.Light
		}
	}

	var eyesXML strings.Builder
	for _, eye := range def.Eyes {
		fmt.Fprintf(&eyesXML,
			`<g transform="translate(%.2f %.2f) rotate(%.2f)"><rect x="%.2f" y="%.2f" width="%.2f" height="%.2f" rx="%.2f"/></g>`,
			eye.CX, eye.CY, eye.Tilt, -eye.W/2, -eye.H/2, eye.W, eye.H, eye.W/2,
		)
	}

	var paintsXML strings.Builder
	for _, pt := range def.Paints {
		fmt.Fprintf(&paintsXML, `<path d="%s" fill="%s" fill-opacity="%.2f"/>`, pt.D, pt.Fill, pt.Opacity)
	}

	raw := fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">`+
			`<defs>%s<mask id="m" maskUnits="userSpaceOnUse" x="-100" y="-100" width="300" height="300">`+
			`<rect x="-100" y="-100" width="300" height="300" fill="#ffffff"/>`+
			`<g fill="#000000">%s</g></mask></defs>`+
			`<g mask="url(#m)" fill-rule="evenodd"><path d="%s" fill="%s"/>%s</g></svg>`,
		gradXML, eyesXML.String(), def.Body, fillAttr, paintsXML.String(),
	)

	parsed, err := ui.ParseSVG([]byte(raw))
	if err != nil {
		return iconBots
	}
	vectorSVGCacheMu.Lock()
	vectorSVGCache[key] = parsed
	vectorSVGCacheMu.Unlock()
	return parsed
}
