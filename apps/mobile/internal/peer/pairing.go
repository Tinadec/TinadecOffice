package peer

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// PairingPayload represents the parsed QR code or pasted pairing payload from desktop.
// Supports LAN host:port alongside optional Relay fallback URI and Denv node metadata.
type PairingPayload struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Code        string `json:"code"`
	Fingerprint string `json:"fingerprint"`
	Name        string `json:"name,omitempty"`
	Relay       string `json:"relay,omitempty"`
	DeviceID    string `json:"device_id,omitempty"`
	DenvURL     string `json:"denv,omitempty"`
}

// Address returns host:port formatted for net/tls dialing, or the Relay URI when Host is empty.
func (p PairingPayload) Address() string {
	if strings.TrimSpace(p.Host) == "" && strings.TrimSpace(p.Relay) != "" {
		return strings.TrimSpace(p.Relay)
	}
	return net.JoinHostPort(p.Host, strconv.Itoa(p.Port))
}

// ParsePairingInput accepts either:
//   - a tinadec://pair?host=...&port=...&code=...&fp=...&name=...&relay=...&id=... URI
//   - a JSON object {"host":"...","port":48735,"code":"...","fingerprint":"...","relay":"..."}
func ParsePairingInput(raw string) (PairingPayload, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return PairingPayload{}, errors.New("pairing payload is empty")
	}

	var p PairingPayload
	if strings.HasPrefix(s, "{") {
		if err := json.Unmarshal([]byte(s), &p); err != nil {
			return PairingPayload{}, fmt.Errorf("invalid pairing JSON: %w", err)
		}
	} else if strings.HasPrefix(strings.ToLower(s), "tinadec://") {
		u, err := url.Parse(s)
		if err != nil {
			return PairingPayload{}, fmt.Errorf("invalid pairing URI: %w", err)
		}
		q := u.Query()
		p.Host = strings.TrimSpace(q.Get("host"))
		if p.Host == "" {
			p.Host = u.Hostname()
		}
		portStr := strings.TrimSpace(q.Get("port"))
		if portStr == "" {
			portStr = u.Port()
		}
		if portStr != "" {
			port, err := strconv.Atoi(portStr)
			if err != nil {
				return PairingPayload{}, fmt.Errorf("invalid pairing port: %w", err)
			}
			p.Port = port
		}
		p.Code = strings.TrimSpace(q.Get("code"))
		p.Fingerprint = strings.TrimSpace(q.Get("fp"))
		if p.Fingerprint == "" {
			p.Fingerprint = strings.TrimSpace(q.Get("fingerprint"))
		}
		p.Name = strings.TrimSpace(q.Get("name"))
		p.Relay = strings.TrimSpace(q.Get("relay"))
		p.DeviceID = strings.TrimSpace(q.Get("id"))
		p.DenvURL = strings.TrimSpace(q.Get("denv"))
	} else {
		return PairingPayload{}, errors.New("expected tinadec://pair URI or JSON pairing code")
	}

	if p.Host == "" && p.Relay == "" {
		return PairingPayload{}, errors.New("pairing host or relay address is required")
	}
	if p.Host != "" {
		if p.Port == 0 {
			p.Port = DefaultListenPort
		}
		if p.Port < 1 || p.Port > 65535 {
			return PairingPayload{}, fmt.Errorf("pairing port %d out of range", p.Port)
		}
	}
	if p.Code == "" {
		return PairingPayload{}, errors.New("pairing code is required")
	}
	fp, ok := NormalizeFingerprint(p.Fingerprint)
	if !ok {
		return PairingPayload{}, errors.New("pairing certificate fingerprint must be 64 hex chars")
	}
	p.Fingerprint = fp
	return p, nil
}

// FormatURI encodes a PairingPayload into a canonical tinadec://pair URI.
func (p PairingPayload) FormatURI() string {
	u := url.URL{
		Scheme: "tinadec",
		Host:   "pair",
	}
	q := u.Query()
	if p.Host != "" {
		q.Set("host", p.Host)
		q.Set("port", strconv.Itoa(p.Port))
	}
	q.Set("code", p.Code)
	q.Set("fp", p.Fingerprint)
	if p.Name != "" {
		q.Set("name", p.Name)
	}
	if p.Relay != "" {
		q.Set("relay", p.Relay)
	}
	if p.DeviceID != "" {
		q.Set("id", p.DeviceID)
	}
	if p.DenvURL != "" {
		q.Set("denv", p.DenvURL)
	}
	u.RawQuery = q.Encode()
	return u.String()
}
