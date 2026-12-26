package peer

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"math/big"
	"strings"
	"time"
)

// Identity holds the mobile device's self-signed mTLS certificate and private key.
type Identity struct {
	CertPEM     []byte
	KeyPEM      []byte
	Fingerprint string
	Certificate tls.Certificate
}

// GenerateSelfSignedIdentity creates a fresh Ed25519 self-signed X.509 certificate
// suitable for mTLS peer identity. Callers persist CertPEM/KeyPEM in OS Secrets.
func GenerateSelfSignedIdentity(commonName string) (*Identity, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serial, err := rand.Int(rand.Reader, serialLimit)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	tmpl := x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName: commonName,
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(10 * 365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, pub, priv)
	if err != nil {
		return nil, err
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8})
	return LoadIdentity(certPEM, keyPEM)
}

// LoadIdentity parses persisted PEM cert/key bytes and computes the SHA-256 DER fingerprint.
func LoadIdentity(certPEM, keyPEM []byte) (*Identity, error) {
	tlsCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, err
	}
	if len(tlsCert.Certificate) == 0 {
		return nil, NewProtocolError(ErrEncryptionUnavailable, "identity certificate chain is empty")
	}
	return &Identity{
		CertPEM:     append([]byte(nil), certPEM...),
		KeyPEM:      append([]byte(nil), keyPEM...),
		Fingerprint: ComputeDERSHA256(tlsCert.Certificate[0]),
		Certificate: tlsCert,
	}, nil
}

// ComputeDERSHA256 returns the lowercase 64-char hex SHA-256 digest of raw X.509 DER bytes.
func ComputeDERSHA256(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

// NormalizeFingerprint strips colons, dashes, and whitespace and validates 64 hex chars.
func NormalizeFingerprint(raw string) (string, bool) {
	cleaned := strings.NewReplacer(":", "", "-", "", " ", "", "\t", "", "\n", "", "\r", "").Replace(strings.TrimSpace(raw))
	cleaned = strings.ToLower(cleaned)
	if len(cleaned) != 64 {
		return "", false
	}
	if _, err := hex.DecodeString(cleaned); err != nil {
		return "", false
	}
	return cleaned, true
}

// VerifyPinnedFingerprint compares actual and expected SHA-256 DER fingerprints in constant time.
func VerifyPinnedFingerprint(actual, expected, context string) error {
	actNorm, okAct := NormalizeFingerprint(actual)
	expNorm, okExp := NormalizeFingerprint(expected)
	if !okAct || !okExp {
		return NewProtocolError(ErrFingerprintMismatch, context+" fingerprint is missing or malformed")
	}
	actBytes, _ := hex.DecodeString(actNorm)
	expBytes, _ := hex.DecodeString(expNorm)
	if len(actBytes) != len(expBytes) || subtle.ConstantTimeCompare(actBytes, expBytes) != 1 {
		return NewProtocolError(
			ErrFingerprintMismatch,
			context+" SHA-256 fingerprint ("+actNorm[:12]+"...) does not match pinned ("+expNorm[:12]+"...)",
		)
	}
	return nil
}

// ExtractPeerFingerprint returns the SHA-256 DER fingerprint of the active TLS peer leaf cert.
func ExtractPeerFingerprint(conn *tls.Conn) (string, error) {
	state := conn.ConnectionState()
	if len(state.PeerCertificates) == 0 || len(state.PeerCertificates[0].Raw) == 0 {
		return "", NewProtocolError(ErrEncryptionUnavailable, "remote TLS peer did not present an X.509 certificate")
	}
	return ComputeDERSHA256(state.PeerCertificates[0].Raw), nil
}
