// Package auth manages Lincube / Logto OIDC account sign-in and Denv account-based node discovery.
package auth

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tinadec/office-mobile/internal/peer"
)

// DefaultOfficialAuthURL is the Lincube / Tinadec official account hub URL.
const DefaultOfficialAuthURL = "https://auth.lincube.top"

// DefaultOfficialDenvURL is the canonical TinadecDenv Official Cloud control-plane URL.
const DefaultOfficialDenvURL = "https://denv.lincube.top"

// DefaultMobileLogtoClientID is the Logto Native OAuth 2.1 PKCE public client ID for TinadecOffice Mobile.
const DefaultMobileLogtoClientID = "m7k9x2p4v8n3q6w1r5t0z"

// DefaultLogtoAPIResource is the canonical Denv API resource indicator shared across Desktop, Mobile, and Web.
const DefaultLogtoAPIResource = "https://denv.lincube.top/api"

// AccountSession holds the authenticated Lincube / Logto user identity.
// Persisted encrypted inside mygo.Secrets (Keychain / Android Keystore) — never plaintext.
type AccountSession struct {
	Subject     string    `json:"sub"`
	Nickname    string    `json:"nickname"`
	Email       string    `json:"email,omitempty"`
	AvatarURL   string    `json:"avatar_url,omitempty"`
	ServerURL   string    `json:"server_url"`
	AccessToken string    `json:"access_token,omitempty"`
	SignedInAt  time.Time `json:"signed_in_at"`
	IsDemo      bool      `json:"is_demo,omitempty"`
}

// DiscoveredNode represents a TinadecOffice desktop node published under the signed-in
// Lincube account via TinadecDenv network discovery.
type DiscoveredNode struct {
	NodeID      string                   `json:"node_id"`
	DisplayName string                   `json:"display_name"`
	Fingerprint string                   `json:"fingerprint"`
	SpaceName   string                   `json:"space_name"`
	DenvURL     string                   `json:"denv_url"`
	Online      bool                     `json:"online"`
	PairingCode string                   `json:"pairing_code,omitempty"`
	Candidates  []peer.EndpointCandidate `json:"candidates"`
}

// BuildAuthorizeURL creates the system-browser OIDC begin URL returning to tinadec://auth/callback.
func BuildAuthorizeURL(serverURL, state string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(serverURL), "/")
	if base == "" {
		base = DefaultOfficialAuthURL
	}
	u, err := url.Parse(base + "/auth/begin")
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("mode", "mobile")
	q.Set("redirect_uri", "tinadec://auth/callback")
	if state != "" {
		q.Set("state", state)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// ParseCallbackURL parses tinadec://auth/callback?token=...&sub=...&nickname=...&email=...
func ParseCallbackURL(raw string) (*AccountSession, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(u.Scheme, "tinadec") || !strings.EqualFold(u.Host, "auth") {
		return nil, errors.New("not a tinadec://auth callback")
	}
	q := u.Query()
	sub := strings.TrimSpace(q.Get("sub"))
	token := strings.TrimSpace(q.Get("token"))
	if sub == "" && token == "" {
		return nil, errors.New("missing subject or token in auth callback")
	}
	nick := strings.TrimSpace(q.Get("nickname"))
	if nick == "" {
		nick = "Tinadec User"
	}
	return &AccountSession{
		Subject:     sub,
		Nickname:    nick,
		Email:       strings.TrimSpace(q.Get("email")),
		AvatarURL:   strings.TrimSpace(q.Get("avatar_url")),
		ServerURL:   strings.TrimSpace(q.Get("server")),
		AccessToken: token,
		SignedInAt:  time.Now(),
	}, nil
}

// MarshalSession encodes an AccountSession for encrypted secret storage.
func MarshalSession(s *AccountSession) ([]byte, error) {
	if s == nil {
		return nil, nil
	}
	return json.Marshal(s)
}

// UnmarshalSession decodes a stored AccountSession.
func UnmarshalSession(raw []byte) (*AccountSession, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var s AccountSession
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	if s.Subject == "" && s.Nickname == "" {
		return nil, errors.New("incomplete session")
	}
	return &s, nil
}

// PKCEChallenge holds a generated OAuth 2.1 PKCE verifier/challenge pair.
type PKCEChallenge struct {
	Verifier  string
	Challenge string
}

// GeneratePKCE creates a 32-byte random S256 PKCE verifier/challenge pair.
func GeneratePKCE() PKCEChallenge {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	verifier := base64.RawURLEncoding.EncodeToString(b)
	sum := sha256.Sum256([]byte(verifier))
	return PKCEChallenge{
		Verifier:  verifier,
		Challenge: base64.RawURLEncoding.EncodeToString(sum[:]),
	}
}

// BuildLogtoPKCEAuthorizeURL constructs the standard Lincube Logto Native OIDC PKCE authorize URL.
func BuildLogtoPKCEAuthorizeURL(issuerURL, clientID, state, codeChallenge string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(issuerURL), "/")
	if base == "" {
		base = DefaultOfficialAuthURL
	}
	if strings.TrimSpace(clientID) == "" {
		clientID = DefaultMobileLogtoClientID
	}
	u, err := url.Parse(base + "/oidc/auth")
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("client_id", clientID)
	q.Set("redirect_uri", "tinadec://auth/callback")
	q.Set("response_type", "code")
	q.Set("scope", "openid profile email offline_access")
	q.Set("resource", DefaultLogtoAPIResource)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "S256")
	q.Set("prompt", "consent")
	if state != "" {
		q.Set("state", state)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// UnifiedRelayNode represents a ranked healthy relay node returned by denv-official.
type UnifiedRelayNode struct {
	NodeID           string `json:"node_id"`
	Scope            string `json:"scope"`
	TransportBackend string `json:"transport_backend"`
	EndpointURL      string `json:"endpoint_url"`
	Region           string `json:"region"`
	ReputationScore  int    `json:"reputation_score"`
}

// UnifiedNetworkDirectoryResponse is returned by GET /api/v1/network/devices.
type UnifiedNetworkDirectoryResponse struct {
	UserID     string             `json:"user_id"`
	Devices    []DiscoveredNode   `json:"devices"`
	RelayNodes []UnifiedRelayNode `json:"relay_nodes"`
}

// FetchUnifiedDevices queries denv-official for devices & ranked relay nodes bound to the signed-in Lincube account.
func FetchUnifiedDevices(ctx context.Context, denvBaseURL, accessToken string, allowCommunity bool) (*UnifiedNetworkDirectoryResponse, error) {
	base := strings.TrimRight(strings.TrimSpace(denvBaseURL), "/")
	if base == "" {
		base = DefaultOfficialDenvURL
	}
	endpoint := base + "/api/v1/network/devices"
	if allowCommunity {
		endpoint += "?allow_community=true"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(accessToken))
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unified devices fetch failed (%d)", resp.StatusCode)
	}
	var out UnifiedNetworkDirectoryResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

// RelayTicketResponse is returned by POST /api/v1/network/relay-ticket.
type RelayTicketResponse struct {
	Ticket      string `json:"ticket"`
	NodeID      string `json:"node_id"`
	EndpointURL string `json:"endpoint_url"`
	Scope       string `json:"scope"`
	Proto       string `json:"proto"`
	ExpiresAt   int64  `json:"expires_at"`
}

// RequestRelayTicket mints a short-lived Ed25519 v2 relay link ticket from denv-official.
func RequestRelayTicket(ctx context.Context, denvBaseURL, accessToken, srcDeviceID, dstDeviceID, preferredNodeID string, allowCommunity bool) (*RelayTicketResponse, error) {
	base := strings.TrimRight(strings.TrimSpace(denvBaseURL), "/")
	if base == "" {
		base = DefaultOfficialDenvURL
	}
	body, _ := json.Marshal(map[string]any{
		"purpose":         "link",
		"node_id":         strings.TrimSpace(preferredNodeID),
		"src_device_id":   strings.TrimSpace(srcDeviceID),
		"dst_device_id":   strings.TrimSpace(dstDeviceID),
		"proto":           "tls_mtls",
		"allow_community": allowCommunity,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/v1/network/relay-ticket", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(accessToken))
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("relay ticket request failed (%d)", resp.StatusCode)
	}
	var out RelayTicketResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}
