package mock

import (
	"bytes"
	"context"
	"image/png"
	"strings"
	"testing"
	"time"

	"github.com/tinadec/office-mobile/internal/api"
	"github.com/tinadec/office-mobile/internal/peer"
)

func TestMockPeerMTLSAndCompanionFlow(t *testing.T) {
	srv, err := NewServer("654321")
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	addr, err := srv.StartTLS("127.0.0.1:0")
	if err != nil {
		t.Fatalf("StartTLS: %v", err)
	}
	defer srv.Close()

	id, err := peer.GenerateSelfSignedIdentity("test-mobile")
	if err != nil {
		t.Fatalf("GenerateSelfSignedIdentity: %v", err)
	}
	payload := srv.PairingPayload()

	// 1. Wrong fingerprint must fail with ErrFingerprintMismatch.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := peer.Dial(ctx, peer.DialOptions{
		Address: addr, Identity: id, LocalDeviceID: "m1", LocalDeviceName: "Test Phone",
		PairingMode: peer.PairingCode, PairingCode: "654321", ExpectedRemoteFingerprint: strings.Repeat("aa", 32),
	}); !peer.IsProtocolError(err, peer.ErrFingerprintMismatch) {
		t.Fatalf("expected ErrFingerprintMismatch, got %v", err)
	}

	// 2. Wrong pairing code must fail with ErrPairingCodeRejected.
	if _, err := peer.Dial(ctx, peer.DialOptions{
		Address: addr, Identity: id, LocalDeviceID: "m1", LocalDeviceName: "Test Phone",
		PairingMode: peer.PairingCode, PairingCode: "000000", ExpectedRemoteFingerprint: payload.Fingerprint,
	}); !peer.IsProtocolError(err, peer.ErrPairingCodeRejected) {
		t.Fatalf("expected ErrPairingCodeRejected, got %v", err)
	}

	// 3. Valid handshake -> full REST + SSE companion round-trip over mTLS.
	client, err := peer.Dial(ctx, peer.DialOptions{
		Address: addr, Identity: id, LocalDeviceID: "m1", LocalDeviceName: "Test Phone",
		PairingMode: peer.PairingCode, PairingCode: "654321", ExpectedRemoteFingerprint: payload.Fingerprint,
	})
	if err != nil {
		t.Fatalf("Dial valid: %v", err)
	}
	defer client.Close()

	apiClient := api.NewClient("http://peer.local", client.HTTPClient())
	companions, err := apiClient.ListCompanions(ctx)
	if err != nil || len(companions) < 3 {
		t.Fatalf("ListCompanions: len=%d err=%v", len(companions), err)
	}
	// Verify built-in TinadecOffice vector preset avatar is present AND custom img:<id> syncs over mTLS.
	if companions[0].Avatar == nil || *companions[0].Avatar != "vector:whale:indigo" {
		t.Fatalf("expected seeded built-in vector avatar for Tina, got %v", companions[0].Avatar)
	}
	avBytes, avCT, err := apiClient.FetchCompanionAvatarBytes(ctx, "img:tina-avatar")
	if err != nil || !strings.HasPrefix(avCT, "image/png") {
		t.Fatalf("FetchCompanionAvatarBytes over mTLS failed: ct=%q err=%v", avCT, err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(avBytes))
	if err != nil || cfg.Width != 128 || cfg.Height != 128 {
		t.Fatalf("decoded synced avatar unexpected: %+v err=%v", cfg, err)
	}

	// Send message & verify deterministic reply landed.
	if _, err := apiClient.SendMessage(ctx, "cv-tina", "你好 Tina", "idem-1"); err != nil {
		t.Fatalf("SendMessage: %v", err)
	}
	msgs, err := apiClient.ListMessages(ctx, "cv-tina", 0)
	if err != nil || len(msgs) < 4 {
		t.Fatalf("ListMessages: len=%d err=%v", len(msgs), err)
	}

	// Approve pending mandate.
	mandates, err := apiClient.ListMandates(ctx, "cmp-tina")
	if err != nil || len(mandates) == 0 {
		t.Fatalf("ListMandates: %+v %v", mandates, err)
	}
	decided, err := apiClient.DecideMandate(ctx, "cmp-tina", mandates[0].ID, "approved", mandates[0].Revision)
	if err != nil || decided.Status != "approved" {
		t.Fatalf("DecideMandate: %+v %v", decided, err)
	}

	// Interactive workspace Agent session chat + approvals + create session over mTLS.
	sessMsgs, err := apiClient.ListSessionMessages(ctx, "sess-1")
	if err != nil || len(sessMsgs) < 2 {
		t.Fatalf("ListSessionMessages: len=%d err=%v", len(sessMsgs), err)
	}
	if _, err := apiClient.PostSessionMessage(ctx, "sess-1", "运行全部测试", "req-sess-1"); err != nil {
		t.Fatalf("PostSessionMessage: %v", err)
	}
	sessMsgs2, err := apiClient.ListSessionMessages(ctx, "sess-1")
	if err != nil || len(sessMsgs2) < len(sessMsgs)+2 {
		t.Fatalf("expected user + assistant reply in sess-1, got %d -> %d", len(sessMsgs), len(sessMsgs2))
	}
	aprs, err := apiClient.ListSessionApprovals(ctx, "sess-1")
	if err != nil || len(aprs) == 0 {
		t.Fatalf("ListSessionApprovals: len=%d err=%v", len(aprs), err)
	}
	if err := apiClient.DecideApproval(ctx, aprs[0].ID, "approved"); err != nil {
		t.Fatalf("DecideApproval: %v", err)
	}
	createdSess, err := apiClient.CreateSession(ctx, "proj-tinadec", "新工作区任务")
	if err != nil || createdSess.ID == "" {
		t.Fatalf("CreateSession: %+v err=%v", createdSess, err)
	}

	// Resumable SSE after_seq=0 receives backlog events.
	sseCtx, sseCancel := context.WithCancel(ctx)
	gotEvt := make(chan api.SSEEvent, 1)
	go func() {
		_ = apiClient.SubscribeCompanionEvents(sseCtx, 0, func(e api.SSEEvent) {
			select {
			case gotEvt <- e:
				sseCancel()
			default:
			}
		})
	}()
	select {
	case evt := <-gotEvt:
		if evt.Event != "companion.activity" || evt.ID == "" {
			t.Fatalf("unexpected SSE event: %+v", evt)
		}
	case <-time.After(3 * time.Second):
		sseCancel()
		t.Fatal("timed out waiting for SSE event over mTLS tunnel")
	}
}
