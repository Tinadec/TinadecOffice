package peer

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
)

// RouteKind aligns with TinadecDenv netbridge ConnectivityLadder + Gateway BlindRelayTransport.
type RouteKind string

const (
	RouteLAN           RouteKind = "lan"
	RouteP2PICE        RouteKind = "p2p_ice"
	RouteTailscale     RouteKind = "tailscale"
	RouteTunnel        RouteKind = "tunnel"
	RouteRelayOfficial  RouteKind = "relay_official"
	RouteRelayCustom    RouteKind = "relay_custom"
	RouteRelayCommunity RouteKind = "relay_community"
)

// DefaultOfficialRelayURL is the default official blind-forwarding relay endpoint (zero-trust TLS ciphertext only).
const DefaultOfficialRelayURL = "relay+https://relay.lincube.top"

// RelayPolicy controls L3 blind-forwarding relay fallback after L1 P2P & L2 private mesh.
type RelayPolicy struct {
	Enabled        bool   `json:"enabled"`
	Mode           string `json:"mode"` // official | custom
	OfficialURL    string `json:"official_url"`
	CustomURL      string `json:"custom_url"`
	PreferP2P      bool   `json:"prefer_p2p"`
	AllowCommunity bool   `json:"allow_community"`
}

// DefaultRelayPolicy enables P2P-first dialing with Official Relay fallback ready out of the box.
func DefaultRelayPolicy() RelayPolicy {
	return RelayPolicy{
		Enabled:     true,
		Mode:        "official",
		OfficialURL: DefaultOfficialRelayURL,
		PreferP2P:   true,
	}
}

// ActiveRelayURL returns the currently configured relay base URL, or "" when disabled.
func (p RelayPolicy) ActiveRelayURL() string {
	if !p.Enabled {
		return ""
	}
	if p.Mode == "custom" {
		return strings.TrimSpace(p.CustomURL)
	}
	if strings.TrimSpace(p.OfficialURL) != "" {
		return strings.TrimSpace(p.OfficialURL)
	}
	return DefaultOfficialRelayURL
}

// EndpointCandidate represents one candidate path on the 3-tier ConnectivityLadder.
type EndpointCandidate struct {
	Kind        RouteKind `json:"kind"`
	Address     string    `json:"address"`
	Fingerprint string    `json:"fingerprint,omitempty"`
	RTTMs       int       `json:"rtt_ms,omitempty"`
	Healthy     bool      `json:"healthy"`
}

// RankCandidates orders reachable candidates strictly by L1 (LAN > P2P ICE) ->
// L2 (Tailscale > Tunnel) -> L3 (Official / Custom Relay when policy.Enabled).
func RankCandidates(in []EndpointCandidate, policy RelayPolicy) []EndpointCandidate {
	out := make([]EndpointCandidate, 0, len(in))
	for _, c := range in {
		if strings.TrimSpace(c.Address) == "" {
			continue
		}
		if (c.Kind == RouteRelayOfficial || c.Kind == RouteRelayCustom || c.Kind == RouteRelayCommunity) && !policy.Enabled {
			continue
		}
		if c.Kind == RouteRelayCommunity && !policy.AllowCommunity {
			continue
		}
		out = append(out, c)
	}
	sort.SliceStable(out, func(i, j int) bool {
		ri := routePriority(out[i].Kind, policy.PreferP2P)
		rj := routePriority(out[j].Kind, policy.PreferP2P)
		if ri != rj {
			return ri < rj
		}
		if out[i].Healthy != out[j].Healthy {
			return out[i].Healthy
		}
		if out[i].RTTMs > 0 && out[j].RTTMs > 0 && out[i].RTTMs != out[j].RTTMs {
			return out[i].RTTMs < out[j].RTTMs
		}
		return false
	})
	return out
}

func routePriority(k RouteKind, preferP2P bool) int {
	switch k {
	case RouteLAN:
		return 1
	case RouteP2PICE:
		if preferP2P {
			return 2
		}
		return 4
	case RouteTailscale:
		return 3
	case RouteTunnel:
		return 4
	case RouteRelayCustom:
		return 5
	case RouteRelayOfficial:
		return 6
	case RouteRelayCommunity:
		return 7
	default:
		return 9
	}
}

// RouteLabel returns a compact bilingual label for UI route badges.
func RouteLabel(k RouteKind, zh bool) string {
	switch k {
	case RouteLAN:
		if zh {
			return "局域网直连"
		}
		return "LAN Direct"
	case RouteP2PICE:
		if zh {
			return "P2P 直连 (ICE)"
		}
		return "P2P Direct"
	case RouteTailscale:
		return "Tailscale"
	case RouteTunnel:
		if zh {
			return "加密隧道"
		}
		return "Tunnel"
	case RouteRelayOfficial:
		if zh {
			return "官方中继 (E2EE)"
		}
		return "Official Relay"
	case RouteRelayCustom:
		if zh {
			return "自定义中继 (E2EE)"
		}
		return "Custom Relay"
	case RouteRelayCommunity:
		if zh {
			return "社区中继 (E2EE)"
		}
		return "Community Relay"
	default:
		if zh {
			return "未知链路"
		}
		return "Unknown"
	}
}

// ParsedRelayEndpoint mirrors TinadecGateway/src/peers/peerTransport.ts parseRelayPeerAddress.
type ParsedRelayEndpoint struct {
	HTTPBaseURL    string
	WSBaseURL      string
	TargetDeviceID string
	RendezvousCode string
}

// ParseRelayAddress parses relay://, relay+https://, relay+wss://, relay:<deviceId>,
// and relay:rendezvous:<code> forms consistently with TinadecGateway BlindRelayTransport.
func ParseRelayAddress(raw, fallbackBase string) (ParsedRelayEndpoint, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ParsedRelayEndpoint{}, NewProtocolError(ErrUnreachable, "relay address is empty")
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "relay:rendezvous:") {
		code := strings.TrimSpace(trimmed[len("relay:rendezvous:"):])
		httpBase, wsBase, err := normalizeRelayBase(fallbackBase)
		if err != nil {
			return ParsedRelayEndpoint{}, err
		}
		return ParsedRelayEndpoint{HTTPBaseURL: httpBase, WSBaseURL: wsBase, RendezvousCode: code}, nil
	}
	if strings.HasPrefix(lower, "relay:") && !strings.HasPrefix(lower, "relay://") {
		target := strings.TrimSpace(trimmed[len("relay:"):])
		httpBase, wsBase, err := normalizeRelayBase(fallbackBase)
		if err != nil {
			return ParsedRelayEndpoint{}, err
		}
		return ParsedRelayEndpoint{HTTPBaseURL: httpBase, WSBaseURL: wsBase, TargetDeviceID: target}, nil
	}

	normalized := trimmed
	switch {
	case strings.HasPrefix(lower, "relay+http://"):
		normalized = "http://" + trimmed[len("relay+http://"):]
	case strings.HasPrefix(lower, "relay+https://"):
		normalized = "https://" + trimmed[len("relay+https://"):]
	case strings.HasPrefix(lower, "relay+ws://"):
		normalized = "http://" + trimmed[len("relay+ws://"):]
	case strings.HasPrefix(lower, "relay+wss://"):
		normalized = "https://" + trimmed[len("relay+wss://"):]
	case strings.HasPrefix(lower, "relay://"):
		rest := trimmed[len("relay://"):]
		hostPart := strings.ToLower(strings.SplitN(rest, "/", 2)[0])
		scheme := "https://"
		if strings.HasPrefix(hostPart, "127.") || strings.HasPrefix(hostPart, "localhost") || strings.HasPrefix(hostPart, "[::1]") {
			scheme = "http://"
		}
		normalized = scheme + rest
	}

	u, err := url.Parse(normalized)
	if err != nil || u.Host == "" {
		return ParsedRelayEndpoint{}, NewProtocolError(ErrUnreachable, fmt.Sprintf("invalid relay URL %q", raw))
	}
	isSecure := u.Scheme == "https" || u.Scheme == "wss"
	httpScheme, wsScheme := "http", "ws"
	if isSecure {
		httpScheme, wsScheme = "https", "wss"
	}

	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	var targetID, rvCode string
	baseSegs := segs
	if len(segs) >= 2 && segs[len(segs)-2] == "rendezvous" {
		rvCode = segs[len(segs)-1]
		baseSegs = segs[:len(segs)-2]
	} else if len(segs) >= 1 && segs[0] != "" {
		targetID = segs[len(segs)-1]
		baseSegs = segs[:len(segs)-1]
	}
	if rvCode == "" {
		rvCode = strings.TrimSpace(u.Query().Get("code"))
	}
	basePath := ""
	if len(baseSegs) > 0 && baseSegs[0] != "" {
		basePath = "/" + strings.Join(baseSegs, "/")
	}
	return ParsedRelayEndpoint{
		HTTPBaseURL:    fmt.Sprintf("%s://%s%s", httpScheme, u.Host, basePath),
		WSBaseURL:      fmt.Sprintf("%s://%s%s", wsScheme, u.Host, basePath),
		TargetDeviceID: targetID,
		RendezvousCode: rvCode,
	}, nil
}

func normalizeRelayBase(raw string) (string, string, error) {
	ep, err := ParseRelayAddress(strings.TrimRight(raw, "/")+"/_base", "")
	if err != nil {
		return "", "", err
	}
	return ep.HTTPBaseURL, ep.WSBaseURL, nil
}

// RelayTicketResponse mirrors POST /v1/links/tickets in BlindRelayTransport.
type RelayTicketResponse struct {
	TicketID string `json:"ticket_id"`
	WSPath   string `json:"ws_path,omitempty"`
}

// RequestRelayTicket calls POST /v1/links/tickets on a stateless blind-forwarding relay.
func RequestRelayTicket(ctx context.Context, httpClient *http.Client, ep ParsedRelayEndpoint) (*RelayTicketResponse, error) {
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	targetID := ep.TargetDeviceID
	if targetID == "" && ep.RendezvousCode != "" {
		body, _ := json.Marshal(map[string]string{
			"action":       "resolve",
			"pairing_code": ep.RendezvousCode,
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, ep.HTTPBaseURL+"/v1/rendezvous", bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := httpClient.Do(req)
		if err != nil {
			return nil, NewProtocolError(ErrUnreachable, err.Error())
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			return nil, NewProtocolError(ErrPairingCodeRejected, fmt.Sprintf("relay rendezvous returned %d", resp.StatusCode))
		}
		var rv struct {
			RelayDeviceID string `json:"relay_device_id"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&rv); err != nil || rv.RelayDeviceID == "" {
			return nil, NewProtocolError(ErrUnreachable, "relay rendezvous returned empty device id")
		}
		targetID = rv.RelayDeviceID
	}

	body, _ := json.Marshal(map[string]string{
		"target_device_id": targetID,
		"alpn":             ALPNHTTP,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ep.HTTPBaseURL+"/v1/links/tickets", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, NewProtocolError(ErrUnreachable, err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, NewProtocolError(ErrDeviceOffline, fmt.Sprintf("relay ticket rejected (%d)", resp.StatusCode))
	}
	var out RelayTicketResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || out.TicketID == "" {
		return nil, NewProtocolError(ErrUnreachable, "relay ticket response missing ticket_id")
	}
	return &out, nil
}
