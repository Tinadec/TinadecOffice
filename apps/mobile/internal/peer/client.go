package peer

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// DialOptions configures an mTLS connection to a paired TinadecOffice desktop host
// over either direct LAN/Tailscale TCP or a v2 zero-trust blind-forwarding WSS relay.
type DialOptions struct {
	Address                   string
	RelayTicket               string // Signed Ed25519 v2 link ticket when Address is relay+https://...
	Identity                  *Identity
	LocalDeviceID             string
	LocalDeviceName           string
	PairingMode               PairingMode
	PairingCode               string
	ExpectedRemoteFingerprint string
	DialTimeout               time.Duration
	HandshakeTimeout          time.Duration
	OnDisconnect              func(err error)
}

// Client is a multiplexed tinadec-peer-http/1 session over a single pinned mTLS connection.
// It implements http.RoundTripper so standard net/http clients (including SSE streams) run transparently.
type Client struct {
	conn      *tls.Conn
	handshake *HandshakeResult

	writeMu sync.Mutex
	mu      sync.Mutex
	streams map[string]*httpStream
	nextID  atomic.Uint64
	closed  atomic.Bool
	closeCh chan struct{}
	lastErr error

	onDisconnect func(err error)
}

type httpStream struct {
	headCh   chan FrameHeader
	headOnce sync.Once
	bodyPR   *io.PipeReader
	bodyPW   *io.PipeWriter
	done     atomic.Bool
}

// Probe performs a read-only mTLS probe handshake to fetch the remote host's identity and fingerprint.
func Probe(ctx context.Context, addr string, identity *Identity, localDeviceID, localDeviceName string) (*HandshakeResult, error) {
	if identity == nil {
		return nil, NewProtocolError(ErrEncryptionUnavailable, "local device identity is required")
	}
	dialer := &net.Dialer{Timeout: 8 * time.Second}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, NewProtocolError(ErrUnreachable, err.Error())
	}
	tlsConn := tls.Client(rawConn, &tls.Config{
		Certificates:       []tls.Certificate{identity.Certificate},
		InsecureSkipVerify: true, // Pinning is verified strictly by SHA-256 DER digest in PerformClientHandshake.
		NextProtos:         []string{ALPNHTTP},
		MinVersion:         tls.VersionTLS13,
	})
	defer tlsConn.Close()
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return nil, NewProtocolError(ErrHandshakeFailed, err.Error())
	}
	return PerformClientHandshake(tlsConn, ClientHandshakeOptions{
		LocalDeviceID:   localDeviceID,
		LocalDeviceName: localDeviceName,
		PairingMode:     PairingProbe,
		Timeout:         8 * time.Second,
	})
}

// Dial connects to addr over mTLS, verifies the pinned SHA-256 DER certificate,
// completes the 4-step handshake, and starts steady-state frame multiplexing.
func Dial(ctx context.Context, opts DialOptions) (*Client, error) {
	if opts.Identity == nil {
		return nil, NewProtocolError(ErrEncryptionUnavailable, "local device identity is required")
	}
	if opts.DialTimeout <= 0 {
		opts.DialTimeout = 10 * time.Second
	}
	if opts.HandshakeTimeout <= 0 {
		opts.HandshakeTimeout = 10 * time.Second
	}
	var rawConn net.Conn
	var err error
	if IsRelayAddress(opts.Address) {
		httpBase, _, normErr := NormalizeRelayHTTPBase(opts.Address)
		if normErr != nil {
			return nil, NewProtocolError(ErrUnsupportedTransport, normErr.Error())
		}
		rawConn, _, err = DialRelayV2(ctx, httpBase, opts.RelayTicket, "initiator", opts.DialTimeout)
		if err != nil {
			return nil, err
		}
	} else {
		dialer := &net.Dialer{Timeout: opts.DialTimeout}
		rawConn, err = dialer.DialContext(ctx, "tcp", opts.Address)
		if err != nil {
			return nil, NewProtocolError(ErrUnreachable, err.Error())
		}
	}
	tlsConn := tls.Client(rawConn, &tls.Config{
		Certificates:       []tls.Certificate{opts.Identity.Certificate},
		InsecureSkipVerify: true, // Strict constant-time SHA-256 DER pinning is enforced immediately below.
		NextProtos:         []string{ALPNHTTP},
		MinVersion:         tls.VersionTLS13,
	})
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		_ = tlsConn.Close()
		return nil, NewProtocolError(ErrHandshakeFailed, err.Error())
	}
	if negotiated := tlsConn.ConnectionState().NegotiatedProtocol; negotiated != "" && negotiated != ALPNHTTP {
		_ = tlsConn.Close()
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("unexpected ALPN protocol %q", negotiated))
	}

	res, err := PerformClientHandshake(tlsConn, ClientHandshakeOptions{
		LocalDeviceID:             opts.LocalDeviceID,
		LocalDeviceName:           opts.LocalDeviceName,
		PairingMode:               opts.PairingMode,
		PairingCode:               opts.PairingCode,
		ExpectedRemoteFingerprint: opts.ExpectedRemoteFingerprint,
		Timeout:                   opts.HandshakeTimeout,
	})
	if err != nil {
		_ = tlsConn.Close()
		return nil, err
	}

	c := &Client{
		conn:         tlsConn,
		handshake:    res,
		streams:      make(map[string]*httpStream),
		closeCh:      make(chan struct{}),
		onDisconnect: opts.OnDisconnect,
	}
	go c.readLoop()
	go c.heartbeatLoop()
	return c, nil
}

// Handshake returns the verified remote host metadata from the completed handshake.
func (c *Client) Handshake() *HandshakeResult {
	return c.handshake
}

// IsClosed reports whether the tunnel connection has terminated.
func (c *Client) IsClosed() bool {
	return c.closed.Load()
}

// Close closes the underlying mTLS connection and fails all pending streams.
func (c *Client) Close() error {
	c.shutdown(NewProtocolError(ErrDeviceOffline, "peer connection closed"))
	return nil
}

func (c *Client) shutdown(err error) {
	if !c.closed.CompareAndSwap(false, true) {
		return
	}
	if err == nil {
		err = NewProtocolError(ErrDeviceOffline, "peer connection closed")
	}
	c.mu.Lock()
	c.lastErr = err
	pending := c.streams
	c.streams = make(map[string]*httpStream)
	c.mu.Unlock()

	close(c.closeCh)
	_ = c.conn.Close()

	for _, st := range pending {
		st.fail(err)
	}
	if c.onDisconnect != nil {
		c.onDisconnect(err)
	}
}

func (c *Client) sendFrame(header FrameHeader, payload []byte) error {
	if c.closed.Load() {
		return NewProtocolError(ErrDeviceOffline, "peer connection is closed")
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return WriteFrame(c.conn, header, payload)
}

func (c *Client) heartbeatLoop() {
	ticker := time.NewTicker(HeartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-c.closeCh:
			return
		case <-ticker.C:
			if err := c.sendFrame(FrameHeader{Type: "peer.ping", TS: time.Now().UnixMilli()}, nil); err != nil {
				c.shutdown(err)
				return
			}
		}
	}
}

func (c *Client) readLoop() {
	for {
		frame, err := ReadFrame(c.conn)
		if err != nil {
			c.shutdown(err)
			return
		}
		h := frame.Header
		switch h.Type {
		case "peer.ping":
			_ = c.sendFrame(FrameHeader{Type: "peer.pong", TS: h.TS}, nil)
		case "peer.pong":
			// Keepalive acknowledged.
		case "peer.disconnect":
			code := h.Code
			if code == "" {
				code = ErrDeviceOffline
			}
			c.shutdown(NewProtocolError(code, h.Reason))
			return
		case "http.res.head":
			if st := c.lookupStream(h.StreamID); st != nil {
				st.deliverHead(h)
			}
		case "http.res.chunk":
			if st := c.lookupStream(h.StreamID); st != nil && len(frame.Payload) > 0 {
				if _, werr := st.bodyPW.Write(frame.Payload); werr != nil {
					c.removeStream(h.StreamID)
				}
			}
		case "http.res.end":
			st := c.popStream(h.StreamID)
			if st != nil {
				if h.Error != nil {
					code := h.Error.Code
					if code == "" {
						code = ErrUnreachable
					}
					st.fail(NewProtocolError(code, h.Error.Message))
				} else {
					st.deliverHead(FrameHeader{Status: http.StatusOK})
					_ = st.bodyPW.Close()
				}
			}
		}
	}
}

func (c *Client) lookupStream(id string) *httpStream {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.streams[id]
}

func (c *Client) popStream(id string) *httpStream {
	c.mu.Lock()
	defer c.mu.Unlock()
	st := c.streams[id]
	delete(c.streams, id)
	return st
}

func (c *Client) removeStream(id string) {
	c.mu.Lock()
	delete(c.streams, id)
	c.mu.Unlock()
}

func (st *httpStream) deliverHead(h FrameHeader) {
	st.headOnce.Do(func() {
		st.headCh <- h
		close(st.headCh)
	})
}

func (st *httpStream) fail(err error) {
	st.done.Store(true)
	st.headOnce.Do(func() {
		close(st.headCh)
	})
	_ = st.bodyPW.CloseWithError(err)
}

// RoundTrip sends an HTTP request over the multiplexed mTLS tunnel and streams the response back.
func (c *Client) RoundTrip(req *http.Request) (*http.Response, error) {
	if c.closed.Load() {
		c.mu.Lock()
		err := c.lastErr
		c.mu.Unlock()
		if err == nil {
			err = NewProtocolError(ErrDeviceOffline, "peer connection is closed")
		}
		return nil, err
	}

	streamID := "s-" + strconv.FormatUint(c.nextID.Add(1), 10)
	pr, pw := io.Pipe()
	st := &httpStream{
		headCh: make(chan FrameHeader, 1),
		bodyPR: pr,
		bodyPW: pw,
	}

	c.mu.Lock()
	if c.closed.Load() {
		err := c.lastErr
		c.mu.Unlock()
		return nil, err
	}
	c.streams[streamID] = st
	c.mu.Unlock()

	headers := make(map[string]string, len(req.Header))
	for k, vals := range req.Header {
		if len(vals) == 0 {
			continue
		}
		lower := strings.ToLower(k)
		if lower == "host" || lower == "connection" || lower == "content-length" || lower == "transfer-encoding" {
			continue
		}
		headers[lower] = strings.Join(vals, ", ")
	}

	hasBody := req.Body != nil && req.Method != http.MethodGet && req.Method != http.MethodHead
	var bufferedBody []byte
	if hasBody {
		defer req.Body.Close()
		var err error
		bufferedBody, err = io.ReadAll(io.LimitReader(req.Body, MaxFrameBytes))
		if err != nil {
			c.removeStream(streamID)
			return nil, err
		}
		if len(bufferedBody) == 0 {
			hasBody = false
		}
	}

	path := req.URL.EscapedPath()
	if path == "" {
		path = "/"
	}
	query := req.URL.RawQuery

	if err := c.sendFrame(FrameHeader{
		Type:     "http.req",
		StreamID: streamID,
		Method:   req.Method,
		Path:     path,
		Query:    query,
		Headers:  headers,
		HasBody:  hasBody,
	}, nil); err != nil {
		c.removeStream(streamID)
		return nil, err
	}

	if hasBody {
		for off := 0; off < len(bufferedBody); off += MaxReqChunkBytes {
			end := off + MaxReqChunkBytes
			if end > len(bufferedBody) {
				end = len(bufferedBody)
			}
			if err := c.sendFrame(FrameHeader{
				Type:     "http.req.chunk",
				StreamID: streamID,
			}, bufferedBody[off:end]); err != nil {
				c.removeStream(streamID)
				return nil, err
			}
		}
	}
	if err := c.sendFrame(FrameHeader{
		Type:     "http.req.end",
		StreamID: streamID,
	}, nil); err != nil {
		c.removeStream(streamID)
		return nil, err
	}

	select {
	case <-req.Context().Done():
		c.removeStream(streamID)
		_ = c.sendFrame(FrameHeader{Type: "http.req.abort", StreamID: streamID, Reason: "context_canceled"}, nil)
		_ = pw.CloseWithError(req.Context().Err())
		return nil, req.Context().Err()
	case head, ok := <-st.headCh:
		if !ok {
			c.mu.Lock()
			err := c.lastErr
			c.mu.Unlock()
			if err == nil {
				err = errors.New("stream ended before response head")
			}
			return nil, err
		}
		respHeaders := make(http.Header, len(head.Headers))
		for k, v := range head.Headers {
			respHeaders.Set(k, v)
		}
		status := head.Status
		if status == 0 {
			status = http.StatusOK
		}
		body := io.ReadCloser(&abortOnCloseBody{
			ReadCloser: pr,
			onClose: func() {
				if c.lookupStream(streamID) != nil {
					c.removeStream(streamID)
					_ = c.sendFrame(FrameHeader{Type: "http.req.abort", StreamID: streamID, Reason: "body_closed"}, nil)
				}
			},
		})
		return &http.Response{
			StatusCode: status,
			Status:     fmt.Sprintf("%d %s", status, http.StatusText(status)),
			Header:     respHeaders,
			Body:       body,
			Request:    req,
			Proto:      "HTTP/1.1",
			ProtoMajor: 1,
			ProtoMinor: 1,
		}, nil
	}
}

type abortOnCloseBody struct {
	io.ReadCloser
	once    sync.Once
	onClose func()
}

func (a *abortOnCloseBody) Close() error {
	err := a.ReadCloser.Close()
	a.once.Do(func() {
		if a.onClose != nil {
			a.onClose()
		}
	})
	return err
}

// HTTPClient returns an *http.Client routed through this mTLS peer connection.
func (c *Client) HTTPClient() *http.Client {
	return &http.Client{Transport: c}
}

// Unused helper guard for callers encoding empty bodies.
var _ = bytes.NewReader
