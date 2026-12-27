// Package auth manages Lincube / Logto OIDC account sign-in and Denv account-based node discovery.
package auth

import (
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/tinadec/office-mobile/internal/peer"
)

// DefaultOfficialAuthURL is the Lincube / Tinadec official account hub URL.
const DefaultOfficialAuthURL = "https://auth.lincube.top"

// DefaultOfficialDenvURL is the canonical TinadecDenv Official Cloud control-plane URL.
const DefaultOfficialDenvURL = "https://denv.lincube.top"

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
		return nil, errors.New("empty session")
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
