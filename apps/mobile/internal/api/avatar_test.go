package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"
)

func makeTinyPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	img.Set(0, 0, color.RGBA{R: 32, G: 128, B: 220, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func TestResolveAvatarSource(t *testing.T) {
	cases := []struct {
		in       string
		wantKind AvatarSourceKind
		wantPath string
	}{
		{"", AvatarKindNone, ""},
		{"img:550e8400-e29b-41d4-a716-446655440000", AvatarKindPeerPath, "/api/v1/companion-avatars/images/550e8400-e29b-41d4-a716-446655440000"},
		{"avatar:img:tina-1", AvatarKindPeerPath, "/api/v1/companion-avatars/images/tina-1"},
		{"/api/v1/companion-avatars/images/abc", AvatarKindPeerPath, "/api/v1/companion-avatars/images/abc"},
		{"data:image/png;base64,AAAA", AvatarKindDataURI, ""},
		{"https://cdn.example.com/a.png", AvatarKindHTTPURL, ""},
		{"vector:circle:zinc", AvatarKindPreset, ""},
		{"panda", AvatarKindPetOrModel, ""},
	}
	for _, tc := range cases {
		got := ResolveAvatarSource(tc.in)
		if got.Kind != tc.wantKind || got.PeerPath != tc.wantPath {
			t.Fatalf("ResolveAvatarSource(%q) = %+v, want kind=%q path=%q", tc.in, got, tc.wantKind, tc.wantPath)
		}
	}
}

func TestFetchCompanionAvatarBytesPeerAndDataURI(t *testing.T) {
	wantPNG := makeTinyPNG(t)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/companion-avatars/images/tina-01" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(wantPNG)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, srv.Client())

	// 1. Peer `img:<id>` resolves and fetches over the authenticated desktop tunnel.
	got, ct, err := cli.FetchCompanionAvatarBytes(context.Background(), "img:tina-01")
	if err != nil {
		t.Fatalf("FetchCompanionAvatarBytes img:: %v", err)
	}
	if ct != "image/png" || !bytes.Equal(got, wantPNG) {
		t.Fatalf("unexpected peer avatar bytes/ct: ct=%q len=%d", ct, len(got))
	}

	// 2. Direct `data:image/png;base64,...` decodes locally without network call.
	dataURI := "data:image/png;base64," + base64.StdEncoding.EncodeToString(wantPNG)
	gotData, ctData, err := cli.FetchCompanionAvatarBytes(context.Background(), dataURI)
	if err != nil {
		t.Fatalf("FetchCompanionAvatarBytes data URI: %v", err)
	}
	if ctData != "image/png" || !bytes.Equal(gotData, wantPNG) {
		t.Fatalf("unexpected data URI bytes/ct: ct=%q len=%d", ctData, len(gotData))
	}
}
