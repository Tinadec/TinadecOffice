package store

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tinadec/office-mobile/internal/auth"
	"github.com/tinadec/office-mobile/internal/peer"
)

func TestRefreshAccountNodesAndAutoRelayTicketResign(t *testing.T) {
	var ticketCalls atomic.Int32
	var openCalls atomic.Int32

	var relaySrv *httptest.Server
	relaySrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v2/links/open" {
			n := openCalls.Add(1)
			authHdr := r.Header.Get("Authorization")
			// First ticket simulates expiry/rejection -> must trigger one re-sign!
			if n == 1 && strings.Contains(authHdr, "tkt_expired") {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"ticket_expired"}`))
				return
			}
			// Second ticket is accepted and returns a link_id (WS upgrade skipped -> returns 503 after confirming ticket!).
			if strings.Contains(authHdr, "tkt_fresh") {
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(map[string]string{"link_id": "lnk_ok"})
				return
			}
			w.WriteHeader(http.StatusForbidden)
			return
		}
		// Reject WebSocket upgrade quickly with 503 so test stops cleanly after verifying ticket retry.
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer relaySrv.Close()

	ctrlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer tok_real_1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v1/network/devices":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"user_id": "usr_1",
				"devices": []map[string]any{
					{
						"node_id":      "dev_desktop_1",
						"display_name": "Studio-PC",
						"fingerprint":  "deadbeef",
						"space_name":   "Main",
						"denv_url":     "",
						"online":       true,
						"candidates": []map[string]any{
							{"kind": "relay_official", "address": "relay+" + relaySrv.URL + "/dev_desktop_1", "healthy": true, "rtt_ms": 20},
						},
					},
				},
				"relay_nodes": []map[string]any{
					{"node_id": "node_us_cap", "scope": "official", "endpoint_url": relaySrv.URL},
				},
			})
		case "/api/v1/network/relay-ticket":
			n := ticketCalls.Add(1)
			tkt := "tkt_expired"
			if n >= 2 {
				tkt = "tkt_fresh"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ticket":       tkt,
				"node_id":      "node_us_cap",
				"endpoint_url": relaySrv.URL,
				"scope":        "official",
				"proto":        "tls_mtls",
				"expires_at":   time.Now().Add(5 * time.Minute).Unix(),
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ctrlSrv.Close()

	app := NewAppState(NewMemorySecrets())
	defer app.Close()
	app.DenvControlURL = ctrlSrv.URL
	app.Account.Set(&auth.AccountSession{
		Subject:     "usr_1",
		Nickname:    "Tester",
		AccessToken: "tok_real_1",
		ServerURL:   ctrlSrv.URL,
		SignedInAt:  time.Now(),
		IsDemo:      false,
	})

	if err := app.RefreshAccountNodes(context.Background()); err != nil {
		t.Fatalf("RefreshAccountNodes failed: %v", err)
	}
	nodes := app.AccountNodes.Peek()
	if len(nodes) != 1 || nodes[0].NodeID != "dev_desktop_1" {
		t.Fatalf("unexpected discovered nodes: %+v", nodes)
	}

	// Attempt dial via relay: must mint ticket #1 (rejected), automatically re-sign ticket #2 (accepted at /v2/links/open!).
	err := app.pairWithPayload(peer.PairingPayload{
		DeviceID:    "dev_desktop_1",
		Name:        "Studio-PC",
		Relay:       "relay+" + relaySrv.URL + "/dev_desktop_1",
		DenvURL:     ctrlSrv.URL,
		Fingerprint: "deadbeef",
	}, nil)
	if err == nil {
		t.Fatalf("expected WS upgrade 503 after ticket retry")
	}
	if ticketCalls.Load() != 2 {
		t.Fatalf("expected 2 ticket mint calls (initial + 1 expiry re-sign), got %d", ticketCalls.Load())
	}
	if openCalls.Load() != 2 {
		t.Fatalf("expected 2 relay /v2/links/open calls, got %d", openCalls.Load())
	}
	if !strings.Contains(err.Error(), "503") {
		t.Fatalf("expected retry to advance past ticket check to WS upgrade (503), got: %v", err)
	}
}
