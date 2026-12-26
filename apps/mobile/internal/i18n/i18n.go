// Package i18n provides lightweight zh-CN / en UI strings for the mobile app.
package i18n

import "sync/atomic"

// Locale identifies an active display language.
type Locale string

const (
	ZhCN Locale = "zh-CN"
	En   Locale = "en"
)

var activeLocale atomic.Value

func init() {
	activeLocale.Store(ZhCN)
}

// Current returns the active locale.
func Current() Locale {
	if v, ok := activeLocale.Load().(Locale); ok && v != "" {
		return v
	}
	return ZhCN
}

// SetLocale switches the active display locale.
func SetLocale(l Locale) {
	if l != En {
		l = ZhCN
	}
	activeLocale.Store(l)
}

// T picks the string matching the active locale.
func T(zh, en string) string {
	if Current() == En {
		return en
	}
	return zh
}
