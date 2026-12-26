package peer

import (
	"crypto/tls"
	"fmt"
	"time"
)

// PairingMode identifies the handshake mode sent in peer.hello.
type PairingMode string

const (
	PairingProbe PairingMode = "probe"
	PairingCode  PairingMode = "code"
	PairingGrant PairingMode = "grant"
)

// ClientHandshakeOptions configures the 4-step controller handshake.
type ClientHandshakeOptions struct {
	LocalDeviceID             string
	LocalDeviceName           string
	PairingMode               PairingMode
	PairingCode               string
	ExpectedRemoteFingerprint string
	Capabilities              []string
	Timeout                   time.Duration
}

// HandshakeResult describes the verified remote host after peer.ready (or probe ack).
type HandshakeResult struct {
	Mode              PairingMode
	RemoteDeviceID    string
	RemoteDeviceName  string
	RemoteFingerprint string
	ProtocolMajor     int
	ProtocolMinor     int
	Capabilities      []string
	PolicyRevision    string
	Role              string
}

func sendRejectBestEffort(conn *tls.Conn, code ErrorCode, msg string) {
	_ = WriteFrame(conn, FrameHeader{
		Type: "peer.hello-reject",
		Code: code,
		Msg:  msg,
	}, nil)
}

// PerformClientHandshake executes peer.hello -> peer.hello-ack -> peer.hello-confirm -> peer.ready
// over an established mTLS connection with strict SHA-256 DER certificate pinning.
func PerformClientHandshake(conn *tls.Conn, opts ClientHandshakeOptions) (*HandshakeResult, error) {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	if err := conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		return nil, err
	}
	defer func() { _ = conn.SetDeadline(time.Time{}) }()

	actualFP, err := ExtractPeerFingerprint(conn)
	if err != nil {
		return nil, err
	}

	var normExpected string
	if opts.ExpectedRemoteFingerprint != "" {
		if err := VerifyPinnedFingerprint(actualFP, opts.ExpectedRemoteFingerprint, "remote peer server certificate"); err != nil {
			sendRejectBestEffort(conn, ErrFingerprintMismatch, err.Error())
			return nil, err
		}
		normExpected, _ = NormalizeFingerprint(opts.ExpectedRemoteFingerprint)
	} else if opts.PairingMode != PairingProbe {
		err := NewProtocolError(ErrFingerprintMismatch, "pinned remote certificate fingerprint is required for code/grant handshakes")
		sendRejectBestEffort(conn, ErrFingerprintMismatch, err.Error())
		return nil, err
	}

	caps := opts.Capabilities
	if len(caps) == 0 {
		caps = DefaultCapabilities
	}

	hello := FrameHeader{
		Type:                      "peer.hello",
		ProtocolMajor:             ProtocolMajor,
		ProtocolMinor:             ProtocolMinor,
		DeviceID:                  opts.LocalDeviceID,
		DeviceName:                opts.LocalDeviceName,
		PairingMode:               string(opts.PairingMode),
		PairingCode:               opts.PairingCode,
		Capabilities:              caps,
		ExpectedRemoteFingerprint: normExpected,
	}
	if err := WriteFrame(conn, hello, nil); err != nil {
		return nil, NewProtocolError(ErrHandshakeFailed, err.Error())
	}

	step2, err := ReadFrame(conn)
	if err != nil {
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("read peer.hello-ack failed: %v", err))
	}
	if step2.Header.Type == "peer.hello-reject" {
		code := step2.Header.Code
		if code == "" {
			code = ErrHandshakeFailed
		}
		msg := step2.Header.Msg
		if msg == "" {
			msg = "remote peer rejected handshake"
		}
		return nil, NewProtocolError(code, msg)
	}
	if step2.Header.Type != "peer.hello-ack" {
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("expected peer.hello-ack, got %s", step2.Header.Type))
	}

	ack := step2.Header
	if ack.ProtocolMajor != ProtocolMajor {
		err := NewProtocolError(
			ErrProtocolMajorMismatch,
			fmt.Sprintf("incompatible peer protocol major version: local=%d remote=%d", ProtocolMajor, ack.ProtocolMajor),
		)
		sendRejectBestEffort(conn, ErrProtocolMajorMismatch, err.Error())
		return nil, err
	}
	if ack.CertificateFingerprint != "" {
		if err := VerifyPinnedFingerprint(actualFP, ack.CertificateFingerprint, "remote hello-ack certificate"); err != nil {
			sendRejectBestEffort(conn, ErrFingerprintMismatch, err.Error())
			return nil, err
		}
	}
	negotiated := IntersectCapabilities(ack.Capabilities)
	if opts.PairingMode == PairingProbe {
		return &HandshakeResult{
			Mode:              PairingProbe,
			RemoteDeviceID:    ack.DeviceID,
			RemoteDeviceName:  ack.DeviceName,
			RemoteFingerprint: actualFP,
			ProtocolMajor:     ack.ProtocolMajor,
			ProtocolMinor:     ack.ProtocolMinor,
			Capabilities:      negotiated,
		}, nil
	}

	confirm := FrameHeader{
		Type:                       "peer.hello-confirm",
		DeviceID:                   opts.LocalDeviceID,
		ConfirmedRemoteFingerprint: actualFP,
	}
	if err := WriteFrame(conn, confirm, nil); err != nil {
		return nil, NewProtocolError(ErrHandshakeFailed, err.Error())
	}

	step4, err := ReadFrame(conn)
	if err != nil {
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("read peer.ready failed: %v", err))
	}
	if step4.Header.Type == "peer.hello-reject" {
		code := step4.Header.Code
		if code == "" {
			code = ErrHandshakeFailed
		}
		return nil, NewProtocolError(code, step4.Header.Msg)
	}
	if step4.Header.Type != "peer.ready" {
		return nil, NewProtocolError(ErrHandshakeFailed, fmt.Sprintf("expected peer.ready, got %s", step4.Header.Type))
	}

	policyRev := step4.Header.PolicyRevision
	if policyRev == "" {
		policyRev = ack.PolicyRevision
	}
	if policyRev == "" {
		policyRev = "1"
	}
	return &HandshakeResult{
		Mode:              opts.PairingMode,
		RemoteDeviceID:    ack.DeviceID,
		RemoteDeviceName:  ack.DeviceName,
		RemoteFingerprint: actualFP,
		ProtocolMajor:     ack.ProtocolMajor,
		ProtocolMinor:     ack.ProtocolMinor,
		Capabilities:      negotiated,
		PolicyRevision:    policyRev,
		Role:              step4.Header.Role,
	}, nil
}
