package peer

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// IsRelayAddress reports whether addr uses a Tinadec blind-forwarding relay scheme.
func IsRelayAddress(addr string) bool {
	s := strings.ToLower(strings.TrimSpace(addr))
	return strings.HasPrefix(s, "relay://") ||
		strings.HasPrefix(s, "relay+https://") ||
		strings.HasPrefix(s, "relay+http://") ||
		strings.HasPrefix(s, "relay+wss://") ||
		strings.HasPrefix(s, "relay+ws://")
}

// NormalizeRelayHTTPBase converts relay+https://host/path or relay://host/path to an https:// (or http://) base URL.
func NormalizeRelayHTTPBase(raw string) (httpBase string, targetDeviceID string, err error) {
	trimmed := strings.TrimSpace(raw)
	lower := strings.ToLower(trimmed)
	var normalized string
	switch {
	case strings.HasPrefix(lower, "relay+https://"):
		normalized = "https://" + trimmed[len("relay+https://"):]
	case strings.HasPrefix(lower, "relay+http://"):
		normalized = "http://" + trimmed[len("relay+http://"):]
	case strings.HasPrefix(lower, "relay+wss://"):
		normalized = "https://" + trimmed[len("relay+wss://"):]
	case strings.HasPrefix(lower, "relay+ws://"):
		normalized = "http://" + trimmed[len("relay+ws://"):]
	case strings.HasPrefix(lower, "relay://"):
		rest := trimmed[len("relay://"):]
		if strings.HasPrefix(rest, "127.0.0.1") || strings.HasPrefix(rest, "localhost") || strings.HasPrefix(rest, "[::1]") {
			normalized = "http://" + rest
		} else {
			normalized = "https://" + rest
		}
	case strings.HasPrefix(lower, "https://"), strings.HasPrefix(lower, "http://"):
		normalized = trimmed
	default:
		return "", "", fmt.Errorf("unsupported relay address %q", raw)
	}
	u, err := url.Parse(normalized)
	if err != nil || u.Host == "" {
		return "", "", fmt.Errorf("invalid relay URL %q", raw)
	}
	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(segs) > 0 && segs[len(segs)-1] != "" {
		targetDeviceID, _ = url.PathUnescape(segs[len(segs)-1])
		u.Path = "/" + strings.Join(segs[:len(segs)-1], "/")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/"), targetDeviceID, nil
}

// DialRelayV2 opens a denv-relayd v2 blind-forwarding link using a control-plane signed
// Ed25519 link ticket and returns a binary WebSocket net.Conn ready for TLS 1.3 mTLS upgrade.
func DialRelayV2(ctx context.Context, relayHTTPBase, linkTicket, role string, timeout time.Duration) (net.Conn, string, error) {
	if strings.TrimSpace(linkTicket) == "" {
		return nil, "", NewProtocolError(ErrUnauthorized, "relay_ticket_rejected: v2 link ticket is required")
	}
	if role == "" {
		role = "initiator"
	}
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	base := strings.TrimRight(strings.TrimSpace(relayHTTPBase), "/")
	httpClient := &http.Client{Timeout: timeout}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v2/links/open", bytes.NewReader([]byte(`{}`)))
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Authorization", "Bearer "+linkTicket)
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, "", NewProtocolError(ErrUnreachable, err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, "", NewProtocolError(ErrUnauthorized, fmt.Sprintf("relay_ticket_rejected (%d)", resp.StatusCode))
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, "", NewProtocolError(ErrPolicyDenied, "relay_concurrency_limit exceeded")
	}
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, "", NewProtocolError(ErrUnreachable, fmt.Sprintf("relay open failed (%d): %s", resp.StatusCode, strings.TrimSpace(string(body))))
	}
	var openOut struct {
		LinkID string `json:"link_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&openOut); err != nil || strings.TrimSpace(openOut.LinkID) == "" {
		return nil, "", NewProtocolError(ErrUnreachable, "relay open returned empty link_id")
	}

	wsConn, err := DialRelayLinkWS(ctx, base, openOut.LinkID, role, linkTicket, timeout)
	if err != nil {
		return nil, "", err
	}
	return wsConn, openOut.LinkID, nil
}

// DialRelayLinkWS dials WS /v2/links/{linkId}?role=...&ticket=... and returns a binary net.Conn.
func DialRelayLinkWS(ctx context.Context, relayHTTPBase, linkID, role, ticket string, timeout time.Duration) (net.Conn, error) {
	base := strings.TrimRight(strings.TrimSpace(relayHTTPBase), "/")
	u, err := url.Parse(base + "/v2/links/" + url.PathEscape(linkID))
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("role", role)
	q.Set("ticket", ticket)
	u.RawQuery = q.Encode()
	return dialRFC6455BinaryConn(ctx, u, timeout)
}

// wsNetConn adapts an RFC 6455 client binary WebSocket connection to net.Conn so Go's
// standard crypto/tls.Client can perform end-to-end TLS 1.3 mTLS directly over blind relays.
type wsNetConn struct {
	raw     net.Conn
	br      *bufio.Reader
	writeMu sync.Mutex
	readMu  sync.Mutex
	readBuf []byte
	closed  bool
}

func dialRFC6455BinaryConn(ctx context.Context, u *url.URL, timeout time.Duration) (net.Conn, error) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	useTLS := strings.EqualFold(u.Scheme, "https") || strings.EqualFold(u.Scheme, "wss")
	host := u.Host
	if !strings.Contains(host, ":") {
		if useTLS {
			host += ":443"
		} else {
			host += ":80"
		}
	}
	dialer := &net.Dialer{Timeout: timeout}
	var raw net.Conn
	var err error
	if useTLS {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config: &tls.Config{
				ServerName: u.Hostname(),
				MinVersion: tls.VersionTLS12,
			},
		}
		raw, err = tlsDialer.DialContext(ctx, "tcp", host)
	} else {
		raw, err = dialer.DialContext(ctx, "tcp", host)
	}
	if err != nil {
		return nil, NewProtocolError(ErrUnreachable, err.Error())
	}

	keyBytes := make([]byte, 16)
	_, _ = rand.Read(keyBytes)
	secKey := base64.StdEncoding.EncodeToString(keyBytes)

	path := u.RequestURI()
	reqStr := fmt.Sprintf("GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n",
		path, u.Host, secKey)
	_ = raw.SetDeadline(time.Now().Add(timeout))
	if _, err := io.WriteString(raw, reqStr); err != nil {
		_ = raw.Close()
		return nil, NewProtocolError(ErrUnreachable, err.Error())
	}

	br := bufio.NewReaderSize(raw, 64*1024)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		_ = raw.Close()
		return nil, NewProtocolError(ErrUnreachable, err.Error())
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		_ = raw.Close()
		return nil, NewProtocolError(ErrUnreachable, fmt.Sprintf("websocket upgrade rejected (%d)", resp.StatusCode))
	}
	h := sha1.New()
	_, _ = h.Write([]byte(secKey + wsGUID))
	expectedAccept := base64.StdEncoding.EncodeToString(h.Sum(nil))
	if strings.TrimSpace(resp.Header.Get("Sec-WebSocket-Accept")) != expectedAccept {
		_ = raw.Close()
		return nil, NewProtocolError(ErrHandshakeFailed, "invalid Sec-WebSocket-Accept")
	}
	_ = raw.SetDeadline(time.Time{})

	return &wsNetConn{raw: raw, br: br}, nil
}

func (c *wsNetConn) Read(p []byte) (int, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()

	for len(c.readBuf) == 0 {
		opcode, payload, err := c.readFrameLocked()
		if err != nil {
			return 0, err
		}
		switch opcode {
		case 0x02, 0x01, 0x00: // binary / text / continuation
			c.readBuf = payload
		case 0x09: // Ping -> reply Pong
			_ = c.writeFrame(0x0A, payload)
		case 0x0A: // Pong -> ignore
		case 0x08: // Close
			_ = c.writeFrame(0x08, nil)
			_ = c.raw.Close()
			return 0, io.EOF
		default:
			return 0, io.EOF
		}
	}
	n := copy(p, c.readBuf)
	c.readBuf = c.readBuf[n:]
	return n, nil
}

func (c *wsNetConn) readFrameLocked() (byte, []byte, error) {
	var assembled []byte
	var firstOpcode byte
	for {
		var hdr [2]byte
		if _, err := io.ReadFull(c.br, hdr[:]); err != nil {
			return 0, nil, err
		}
		fin := (hdr[0] & 0x80) != 0
		op := hdr[0] & 0x0F
		masked := (hdr[1] & 0x80) != 0
		length := uint64(hdr[1] & 0x7F)
		switch length {
		case 126:
			var ext [2]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return 0, nil, err
			}
			length = uint64(binary.BigEndian.Uint16(ext[:]))
		case 127:
			var ext [8]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return 0, nil, err
			}
			length = binary.BigEndian.Uint64(ext[:])
		}
		if length > 36*1024*1024 {
			return 0, nil, errors.New("ws frame exceeds max size")
		}
		var maskKey [4]byte
		if masked {
			if _, err := io.ReadFull(c.br, maskKey[:]); err != nil {
				return 0, nil, err
			}
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return 0, nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= maskKey[i&3]
			}
		}
		// Control frames (ping/pong/close) are never fragmented
		if op >= 0x08 {
			return op, payload, nil
		}
		if firstOpcode == 0 {
			firstOpcode = op
		}
		if len(assembled) == 0 {
			assembled = payload
		} else {
			assembled = append(assembled, payload...)
		}
		if fin {
			return firstOpcode, assembled, nil
		}
	}
}

func (c *wsNetConn) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if err := c.writeFrame(0x02, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (c *wsNetConn) writeFrame(opcode byte, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return net.ErrClosed
	}

	var hdr [14]byte
	hdr[0] = 0x80 | (opcode & 0x0F)
	n := len(payload)
	idx := 2
	switch {
	case n < 126:
		hdr[1] = 0x80 | byte(n)
	case n < 65536:
		hdr[1] = 0x80 | 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		idx = 4
	default:
		hdr[1] = 0x80 | 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		idx = 10
	}
	var mask [4]byte
	_, _ = rand.Read(mask[:])
	copy(hdr[idx:idx+4], mask[:])
	idx += 4

	masked := make([]byte, n)
	for i := 0; i < n; i++ {
		masked[i] = payload[i] ^ mask[i&3]
	}

	if _, err := c.raw.Write(hdr[:idx]); err != nil {
		return err
	}
	if n > 0 {
		if _, err := c.raw.Write(masked); err != nil {
			return err
		}
	}
	return nil
}

func (c *wsNetConn) Close() error {
	c.writeMu.Lock()
	wasClosed := c.closed
	c.closed = true
	c.writeMu.Unlock()
	if !wasClosed {
		_ = c.raw.Close()
	}
	return nil
}

func (c *wsNetConn) LocalAddr() net.Addr                { return c.raw.LocalAddr() }
func (c *wsNetConn) RemoteAddr() net.Addr               { return c.raw.RemoteAddr() }
func (c *wsNetConn) SetDeadline(t time.Time) error      { return c.raw.SetDeadline(t) }
func (c *wsNetConn) SetReadDeadline(t time.Time) error  { return c.raw.SetReadDeadline(t) }
func (c *wsNetConn) SetWriteDeadline(t time.Time) error { return c.raw.SetWriteDeadline(t) }
