package peer

// CompatVerdict mirrors Orca mobile's protocol compatibility gate so mobile clients
// lag-safe across app store reviews can show a clear update screen instead of failing silently.
type CompatKind string

const (
	CompatOK             CompatKind = "ok"
	CompatUpdateMobile   CompatKind = "update_mobile"
	CompatUpdateDesktop  CompatKind = "update_desktop"
)

// CompatVerdict summarizes whether a remote desktop host is compatible with this client.
type CompatVerdict struct {
	Kind           CompatKind
	DesktopMajor   int
	DesktopMinor   int
	ClientMajor    int
	ClientMinor    int
	BlockingReason string
}

// MinCompatibleDesktopMajor is the oldest host protocol major this mobile build speaks.
const MinCompatibleDesktopMajor = 1

// EvaluateCompat checks protocol major/minor compatibility between mobile and desktop.
func EvaluateCompat(desktopMajor, desktopMinor int) CompatVerdict {
	v := CompatVerdict{
		Kind:         CompatOK,
		DesktopMajor: desktopMajor,
		DesktopMinor: desktopMinor,
		ClientMajor:  ProtocolMajor,
		ClientMinor:  ProtocolMinor,
	}
	if desktopMajor < MinCompatibleDesktopMajor {
		v.Kind = CompatUpdateDesktop
		v.BlockingReason = "Desktop TinadecOffice protocol is too old for this mobile client."
		return v
	}
	if desktopMajor > ProtocolMajor {
		v.Kind = CompatUpdateMobile
		v.BlockingReason = "This mobile app is too old for your desktop TinadecOffice protocol."
		return v
	}
	return v
}
