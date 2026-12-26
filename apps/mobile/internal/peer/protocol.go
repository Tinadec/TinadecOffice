// Package peer implements TinadecOffice's tinadec-peer-http/1 mTLS wire protocol,
// DER SHA-256 certificate pinning, 4-step handshake, and HTTP/SSE stream multiplexer.
package peer

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"
)

const (
	ProtocolMajor = 1
	ProtocolMinor = 0

	ALPNHTTP      = "tinadec-peer-http/1"
	ALPNDevServer = "tinadec-peer-devserver/1"

	DefaultListenPort = 48735
	MaxListenPort     = 48755

	MaxFrameBytes          = 32 * 1024 * 1024
	MaxOutboundQueueFrames = 256
	MaxReqChunkBytes       = 1024 * 1024

	HeartbeatInterval = 15 * time.Second
	HeartbeatTimeout  = 45 * time.Second

	binaryEnvelopeMarker = byte(0x00)
)

// DefaultCapabilities lists capabilities advertised by this mobile controller.
var DefaultCapabilities = []string{"proxy_v1"}

// ErrorCode mirrors TinadecGateway/src/peers/peerProtocol.ts PEER_ERROR_CODES.
type ErrorCode string

const (
	ErrUnreachable          ErrorCode = "unreachable"
	ErrInboundDisabled      ErrorCode = "inbound_disabled"
	ErrPairingCodeRejected  ErrorCode = "pairing_code_rejected"
	ErrPairingCodeExpired   ErrorCode = "pairing_code_expired"
	ErrFingerprintMismatch  ErrorCode = "fingerprint_mismatch"
	ErrUnauthorized         ErrorCode = "unauthorized"
	ErrProtocolMajorMismatch ErrorCode = "protocol_major_mismatch"
	ErrEncryptionUnavailable ErrorCode = "encryption_unavailable"
	ErrHandshakeFailed      ErrorCode = "handshake_failed"
	ErrTimeout              ErrorCode = "timeout"
	ErrPolicyDenied         ErrorCode = "policy_denied"
	ErrDeviceOffline        ErrorCode = "device_offline"
	ErrSubmissionUncertain  ErrorCode = "submission_uncertain"
	ErrUnsupportedTransport ErrorCode = "unsupported_transport"
)

// ProtocolError carries a stable peer protocol error code and human-readable message.
type ProtocolError struct {
	Code    ErrorCode
	Message string
	Status  int
}

func (e *ProtocolError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return fmt.Sprintf("%s: %s", e.Code, e.Message)
	}
	return string(e.Code)
}

// NewProtocolError constructs a ProtocolError with the canonical HTTP status mapping.
func NewProtocolError(code ErrorCode, msg string) *ProtocolError {
	return &ProtocolError{Code: code, Message: msg, Status: ErrorHTTPStatus(code)}
}

// ErrorHTTPStatus mirrors peerErrorHttpStatus in TinadecGateway/src/peers/peerProtocol.ts.
func ErrorHTTPStatus(code ErrorCode) int {
	switch code {
	case ErrInboundDisabled, ErrPairingCodeRejected, ErrPairingCodeExpired, ErrFingerprintMismatch, ErrPolicyDenied:
		return 403
	case ErrUnauthorized:
		return 401
	case ErrUnsupportedTransport:
		return 400
	case ErrProtocolMajorMismatch:
		return 409
	case ErrEncryptionUnavailable, ErrDeviceOffline:
		return 503
	case ErrTimeout, ErrSubmissionUncertain:
		return 504
	default:
		return 502
	}
}

// FrameHeader represents the JSON envelope of any tinadec-peer-http/1 control or data frame.
type FrameHeader struct {
	Type string `json:"type"`

	// Handshake fields
	ProtocolMajor              int      `json:"protocolMajor,omitempty"`
	ProtocolMinor              int      `json:"protocolMinor,omitempty"`
	DeviceID                   string   `json:"deviceId,omitempty"`
	DeviceName                 string   `json:"deviceName,omitempty"`
	PairingMode                string   `json:"pairingMode,omitempty"`
	PairingCode                string   `json:"pairingCode,omitempty"`
	Capabilities               []string `json:"capabilities,omitempty"`
	ExpectedRemoteFingerprint  string   `json:"expectedRemoteFingerprint,omitempty"`
	CertificateFingerprint     string   `json:"certificateFingerprint,omitempty"`
	ConfirmedRemoteFingerprint string   `json:"confirmedRemoteFingerprint,omitempty"`
	PolicyRevision             string   `json:"policyRevision,omitempty"`
	Role                       string   `json:"role,omitempty"`
	ProbeOnly                  bool     `json:"probeOnly,omitempty"`

	// Heartbeat / disconnect / error fields
	TS     int64     `json:"ts,omitempty"`
	Code   ErrorCode `json:"code,omitempty"`
	Reason string    `json:"reason,omitempty"`
	Msg    string    `json:"message,omitempty"`

	// HTTP stream fields
	StreamID string            `json:"streamId,omitempty"`
	Method   string            `json:"method,omitempty"`
	Path     string            `json:"path,omitempty"`
	Query    string            `json:"query,omitempty"`
	Headers  map[string]string `json:"headers,omitempty"`
	HasBody  bool              `json:"hasBody,omitempty"`
	Status   int               `json:"status,omitempty"`
	Error    *FrameError       `json:"error,omitempty"`
}

// FrameError is embedded in http.res.end frames when an upstream failure occurs.
type FrameError struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
}

// DecodedFrame pairs a parsed header with optional raw binary payload bytes.
type DecodedFrame struct {
	Header  FrameHeader
	Payload []byte
}

// EncodeFrame serializes a peer frame using a 4-byte big-endian length prefix.
// Pure JSON: [uint32BE len][json]
// Binary:    [uint32BE len][0x00][uint32BE metaLen][json][payload]
func EncodeFrame(header FrameHeader, payload []byte) ([]byte, error) {
	if header.Type == "" {
		return nil, NewProtocolError(ErrHandshakeFailed, "frame header missing type")
	}
	meta, err := json.Marshal(header)
	if err != nil {
		return nil, err
	}
	if len(payload) == 0 {
		if len(meta) == 0 || len(meta) > MaxFrameBytes {
			return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("peer JSON frame size %d exceeds limit", len(meta)))
		}
		out := make([]byte, 4+len(meta))
		binary.BigEndian.PutUint32(out[:4], uint32(len(meta)))
		copy(out[4:], meta)
		return out, nil
	}
	bodyLen := 1 + 4 + len(meta) + len(payload)
	if bodyLen > MaxFrameBytes {
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("peer binary frame size %d exceeds limit", bodyLen))
	}
	out := make([]byte, 4+bodyLen)
	binary.BigEndian.PutUint32(out[:4], uint32(bodyLen))
	out[4] = binaryEnvelopeMarker
	binary.BigEndian.PutUint32(out[5:9], uint32(len(meta)))
	copy(out[9:9+len(meta)], meta)
	copy(out[9+len(meta):], payload)
	return out, nil
}

// ReadFrame reads and decodes a single length-prefixed frame from r.
func ReadFrame(r io.Reader) (DecodedFrame, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
		return DecodedFrame{}, err
	}
	frameLen := binary.BigEndian.Uint32(lenBuf[:])
	if frameLen == 0 || frameLen > MaxFrameBytes {
		return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("invalid incoming frame length %d", frameLen))
	}
	body := make([]byte, frameLen)
	if _, err := io.ReadFull(r, body); err != nil {
		return DecodedFrame{}, err
	}
	return DecodeFramePayload(body)
}

// DecodeFramePayload decodes one frame body (without the 4-byte length prefix).
func DecodeFramePayload(body []byte) (DecodedFrame, error) {
	if len(body) == 0 || len(body) > MaxFrameBytes {
		return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "invalid peer frame body length")
	}
	if body[0] == binaryEnvelopeMarker {
		if len(body) < 5 {
			return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "truncated binary peer frame envelope")
		}
		metaLen := binary.BigEndian.Uint32(body[1:5])
		if metaLen == 0 || uint64(5)+uint64(metaLen) > uint64(len(body)) {
			return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "invalid binary frame metadata length")
		}
		var header FrameHeader
		if err := json.Unmarshal(body[5:5+metaLen], &header); err != nil {
			return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "malformed JSON metadata in binary peer frame")
		}
		if header.Type == "" {
			return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "binary peer frame missing type")
		}
		payload := append([]byte(nil), body[5+metaLen:]...)
		return DecodedFrame{Header: header, Payload: payload}, nil
	}
	var header FrameHeader
	if err := json.Unmarshal(body, &header); err != nil {
		return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "malformed JSON in peer frame")
	}
	if header.Type == "" {
		return DecodedFrame{}, NewProtocolError(ErrHandshakeFailed, "peer frame missing type")
	}
	return DecodedFrame{Header: header}, nil
}

// WriteFrame encodes and writes one frame completely to w.
func WriteFrame(w io.Writer, header FrameHeader, payload []byte) error {
	raw, err := EncodeFrame(header, payload)
	if err != nil {
		return err
	}
	for len(raw) > 0 {
		n, err := w.Write(raw)
		if err != nil {
			return err
		}
		raw = raw[n:]
	}
	return nil
}

// IntersectCapabilities returns capabilities supported by both sides.
func IntersectCapabilities(remote []string) []string {
	supported := make(map[string]struct{}, len(DefaultCapabilities))
	for _, c := range DefaultCapabilities {
		supported[c] = struct{}{}
	}
	out := make([]string, 0, len(remote))
	seen := make(map[string]struct{})
	for _, c := range remote {
		if _, ok := supported[c]; !ok {
			continue
		}
		if _, dup := seen[c]; dup {
			continue
		}
		seen[c] = struct{}{}
		out = append(out, c)
	}
	return out
}

// IsProtocolError checks whether err wraps a ProtocolError with code.
func IsProtocolError(err error, code ErrorCode) bool {
	var pe *ProtocolError
	return errors.As(err, &pe) && pe.Code == code
}
