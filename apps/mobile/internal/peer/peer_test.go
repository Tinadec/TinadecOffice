package peer

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEncodeDecodeFrames(t *testing.T) {
	// Pure JSON frame.
	jsonHeader := FrameHeader{Type: "peer.ping", TS: 123456789}
	rawJSON, err := EncodeFrame(jsonHeader, nil)
	if err != nil {
		t.Fatalf("EncodeFrame json: %v", err)
	}
	got, err := ReadFrame(bytes.NewReader(rawJSON))
	if err != nil {
		t.Fatalf("ReadFrame json: %v", err)
	}
	if got.Header.Type != "peer.ping" || got.Header.TS != 123456789 || len(got.Payload) != 0 {
		t.Fatalf("unexpected json frame: %+v", got)
	}

	// Binary envelope frame with 0x00 marker.
	payload := []byte("event: companion.activity\ndata: {\"seq\":1}\n\n")
	rawBin, err := EncodeFrame(FrameHeader{Type: "http.res.chunk", StreamID: "s-1"}, payload)
	if err != nil {
		t.Fatalf("EncodeFrame binary: %v", err)
	}
	if rawBin[4] != 0x00 {
		t.Fatalf("expected binary marker 0x00, got 0x%02x", rawBin[4])
	}
	gotBin, err := ReadFrame(bytes.NewReader(rawBin))
	if err != nil {
		t.Fatalf("ReadFrame binary: %v", err)
	}
	if gotBin.Header.Type != "http.res.chunk" || gotBin.Header.StreamID != "s-1" || !bytes.Equal(gotBin.Payload, payload) {
		t.Fatalf("unexpected binary frame: %+v", gotBin)
	}
}

func TestFingerprintPinning(t *testing.T) {
	fp := strings.Repeat("aB", 32)
	colonFP := "ab:ab:" + fp[4:]
	norm, ok := NormalizeFingerprint(colonFP)
	if !ok || len(norm) != 64 || norm != strings.Repeat("ab", 32) {
		t.Fatalf("NormalizeFingerprint failed: norm=%q ok=%v", norm, ok)
	}
	if err := VerifyPinnedFingerprint(norm, fp, "test"); err != nil {
		t.Fatalf("expected match, got %v", err)
	}
	if err := VerifyPinnedFingerprint(norm, strings.Repeat("cd", 32), "test"); !IsProtocolError(err, ErrFingerprintMismatch) {
		t.Fatalf("expected ErrFingerprintMismatch, got %v", err)
	}
}

func TestParsePairingInput(t *testing.T) {
	fp := strings.Repeat("0f", 32)
	orig := PairingPayload{
		Host:        "192.168.1.42",
		Port:        48735,
		Code:        "998877",
		Fingerprint: fp,
		Name:        "Desk",
		Relay:       DefaultOfficialRelayURL,
		DeviceID:    "desk-01",
		DenvURL:     "https://denv.tinadec.dev",
	}
	uri := orig.FormatURI()
	parsed, err := ParsePairingInput(uri)
	if err != nil {
		t.Fatalf("ParsePairingInput URI failed: %v", err)
	}
	if parsed != orig {
		t.Fatalf("mismatch: got %+v want %+v", parsed, orig)
	}
	jsonIn := `{"host":"10.0.0.5","port":48736,"code":"112233","fingerprint":"` + fp + `","name":"Lab","relay":"relay+https://relay.example.com"}`
	parsedJSON, err := ParsePairingInput(jsonIn)
	if err != nil || parsedJSON.Port != 48736 || parsedJSON.Name != "Lab" || parsedJSON.Relay != "relay+https://relay.example.com" {
		t.Fatalf("ParsePairingInput JSON failed: %+v %v", parsedJSON, err)
	}
	if _, err := ParsePairingInput("tinadec://pair?host=1.2.3.4&code=1&fp=short"); err == nil {
		t.Fatal("expected error for malformed fingerprint")
	}
}

func TestConnectivityLadderAndRelayPolicy(t *testing.T) {
	cands := []EndpointCandidate{
		{Kind: RouteRelayOfficial, Address: DefaultOfficialRelayURL, RTTMs: 42, Healthy: true},
		{Kind: RouteTailscale, Address: "100.64.0.10:48735", RTTMs: 28, Healthy: true},
		{Kind: RouteLAN, Address: "192.168.1.20:48735", RTTMs: 4, Healthy: true},
		{Kind: RouteP2PICE, Address: "203.0.113.5:48735", RTTMs: 18, Healthy: true},
	}

	// Default policy: PreferP2P + RelayEnabled => L1 LAN > L1 P2P ICE > L2 Tailscale > L3 Relay.
	pol := DefaultRelayPolicy()
	ranked := RankCandidates(cands, pol)
	if len(ranked) != 4 || ranked[0].Kind != RouteLAN || ranked[1].Kind != RouteP2PICE || ranked[2].Kind != RouteTailscale || ranked[3].Kind != RouteRelayOfficial {
		t.Fatalf("unexpected P2P-first ladder ranking: %+v", ranked)
	}

	// Relay disabled => L3 candidate stripped out.
	pol.Enabled = false
	noRelay := RankCandidates(cands, pol)
	if len(noRelay) != 3 {
		t.Fatalf("expected 3 candidates without relay, got %d: %+v", len(noRelay), noRelay)
	}
	for _, c := range noRelay {
		if c.Kind == RouteRelayOfficial || c.Kind == RouteRelayCustom {
			t.Fatalf("relay candidate should be stripped when disabled")
		}
	}

	// Custom relay address resolution + ParseRelayAddress.
	pol.Enabled = true
	pol.Mode = "custom"
	pol.CustomURL = "relay+https://relay.custom.local:8443"
	if got := pol.ActiveRelayURL(); got != "relay+https://relay.custom.local:8443" {
		t.Fatalf("ActiveRelayURL = %q", got)
	}
	ep, err := ParseRelayAddress("relay+https://relay.custom.local:8443/dev-99", "")
	if err != nil || ep.HTTPBaseURL != "https://relay.custom.local:8443" || ep.WSBaseURL != "wss://relay.custom.local:8443" || ep.TargetDeviceID != "dev-99" {
		t.Fatalf("ParseRelayAddress full failed: %+v %v", ep, err)
	}
	epDev, err := ParseRelayAddress("relay:dev-123", pol.ActiveRelayURL())
	if err != nil || epDev.TargetDeviceID != "dev-123" || epDev.HTTPBaseURL != "https://relay.custom.local:8443" {
		t.Fatalf("ParseRelayAddress device failed: %+v %v", epDev, err)
	}
	epRV, err := ParseRelayAddress("relay:rendezvous:AB12CD", pol.ActiveRelayURL())
	if err != nil || epRV.RendezvousCode != "AB12CD" {
		t.Fatalf("ParseRelayAddress rendezvous failed: %+v %v", epRV, err)
	}

	// End-to-end rendezvous + blind-relay ticket request against mock relay HTTP server.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/rendezvous":
			_ = json.NewEncoder(w).Encode(map[string]string{"relay_device_id": "relay-dev-01"})
		case "/v1/links/tickets":
			_ = json.NewEncoder(w).Encode(map[string]string{"ticket_id": "tkt-7788", "ws_path": "/v1/links/tkt-7788"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	epMock, err := ParseRelayAddress("relay:rendezvous:654321", srv.URL)
	if err != nil {
		t.Fatalf("ParseRelayAddress mock: %v", err)
	}
	ticket, err := RequestRelayTicket(context.Background(), srv.Client(), epMock)
	if err != nil || ticket.TicketID != "tkt-7788" {
		t.Fatalf("RequestRelayTicket failed: %+v %v", ticket, err)
	}
}

func TestEvaluateCompat(t *testing.T) {
	if v := EvaluateCompat(1, 0); v.Kind != CompatOK {
		t.Fatalf("expected OK, got %+v", v)
	}
	if v := EvaluateCompat(2, 0); v.Kind != CompatUpdateMobile {
		t.Fatalf("expected UpdateMobile, got %+v", v)
	}
	if v := EvaluateCompat(0, 9); v.Kind != CompatUpdateDesktop {
		t.Fatalf("expected UpdateDesktop, got %+v", v)
	}
}
