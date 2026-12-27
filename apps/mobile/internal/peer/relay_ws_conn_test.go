package peer

import (
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNormalizeRelayHTTPBase(t *testing.T) {
	base, dev, err := NormalizeRelayHTTPBase("relay+https://relay.lincube.top/dev_office_1")
	if err != nil {
		t.Fatalf("NormalizeRelayHTTPBase: %v", err)
	}
	if base != "https://relay.lincube.top" || dev != "dev_office_1" {
		t.Fatalf("unexpected result: base=%q dev=%q", base, dev)
	}
	if !IsRelayAddress("relay+https://relay.lincube.top") || IsRelayAddress("192.168.1.5:48735") {
		t.Fatal("IsRelayAddress mismatch")
	}
}

func TestMobileWsNetConnRoundTripRFC6455(t *testing.T) {
	// Minimal RFC 6455 echo server using stdlib Hijacker (zero extra deps)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Sec-WebSocket-Key")
		h := sha1.New()
		_, _ = h.Write([]byte(key + wsGUID))
		accept := base64.StdEncoding.EncodeToString(h.Sum(nil))
		hj, ok := w.(http.Hijacker)
		if !ok {
			t.Error("hijack unsupported")
			return
		}
		conn, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n")
		_ = rw.Flush()

		// Read one masked client binary frame and echo back unmasked binary frame
		var hdr [2]byte
		if _, err := io.ReadFull(rw, hdr[:]); err != nil {
			return
		}
		length := int(hdr[1] & 0x7F)
		var mask [4]byte
		if _, err := io.ReadFull(rw, mask[:]); err != nil {
			return
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(rw, payload); err != nil {
			return
		}
		for i := range payload {
			payload[i] ^= mask[i&3]
		}
		// Send unmasked echo frame
		out := append([]byte{0x82, byte(len(payload))}, payload...)
		_, _ = conn.Write(out)
		_ = binary.BigEndian
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := DialRelayLinkWS(ctx, srv.URL, "lnk_1", "initiator", "v2.test.sig", 5*time.Second)
	if err != nil {
		t.Fatalf("DialRelayLinkWS: %v", err)
	}
	defer c.Close()

	msg := []byte("hello-zero-trust-ws-net-conn")
	if _, err := c.Write(msg); err != nil {
		t.Fatalf("Write: %v", err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(c, buf); err != nil {
		t.Fatalf("ReadFull: %v", err)
	}
	if string(buf) != string(msg) {
		t.Fatalf("echo mismatch: %q != %q", string(buf), string(msg))
	}
	_ = net.ErrClosed
	_ = strings.TrimSpace
	_ = rand.Reader
	_ = hex.EncodeToString
}
