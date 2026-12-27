// Package store holds host persistence (backed by OS Keychain/Keystore via mygo.Secrets)
// and reactive cross-host application state for the TinadecOffice mobile client.
package store

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"github.com/tinadec/office-mobile/internal/auth"
	"github.com/tinadec/office-mobile/internal/peer"
)

// HostRecord stores a paired desktop host descriptor and pinned certificate fingerprint.
type HostRecord struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Fingerprint    string `json:"fingerprint"`
	Role           string `json:"role,omitempty"`
	PolicyRevision string `json:"policy_revision,omitempty"`
	ProtocolMajor  int    `json:"protocol_major,omitempty"`
	ProtocolMinor  int    `json:"protocol_minor,omitempty"`
	RelayAddress   string `json:"relay_address,omitempty"`
	DenvURL        string `json:"denv_url,omitempty"`
	IsDemo         bool   `json:"is_demo,omitempty"`
}

// Address formats Host:Port for dialing.
func (h HostRecord) Address() string {
	return (peer.PairingPayload{Host: h.Host, Port: h.Port}).Address()
}

// SecretStore abstracts platform secret storage so unit tests run in-memory.
type SecretStore interface {
	Get(key string) ([]byte, error)
	Set(key string, value []byte) error
	Delete(key string) error
}

// MyGoSecrets adapts mygo.Secrets (Keychain on iOS, Android Keystore on Android).
type MyGoSecrets struct{}

func (MyGoSecrets) Get(key string) ([]byte, error)        { return mygo.Secrets.Get(key) }
func (MyGoSecrets) Set(key string, value []byte) error    { return mygo.Secrets.Set(key, value) }
func (MyGoSecrets) Delete(key string) error               { return mygo.Secrets.Delete(key) }

// MemorySecrets provides an isolated in-memory secret store for tests and headless demos.
type MemorySecrets struct {
	mu   sync.Mutex
	data map[string][]byte
}

func NewMemorySecrets() *MemorySecrets {
	return &MemorySecrets{data: make(map[string][]byte)}
}

func (m *MemorySecrets) Get(key string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.data[key]
	if !ok {
		return nil, errors.New("secret not found")
	}
	return append([]byte(nil), v...), nil
}

func (m *MemorySecrets) Set(key string, value []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.data[key] = append([]byte(nil), value...)
	return nil
}

func (m *MemorySecrets) Delete(key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.data, key)
	return nil
}

const (
	secretKeyIdentity  = "tinadec.mobile.identity.v1"
	secretKeyHosts     = "tinadec.mobile.hosts.v1"
	secretKeyAccount   = "tinadec.mobile.account.v1"
	secretKeyRelay     = "tinadec.mobile.relay.v1"
	secretKeyWallpaper = "tinadec.mobile.wallpaper.v1"
)

// WallpaperConfig persists the user's optional custom wallpaper image path and scrim opacity.
// Empty Path means clean solid TinadecOffice background (default).
type WallpaperConfig struct {
	Path string  `json:"path"`
	Dim  float32 `json:"dim"` // 0.30..0.85
}

type persistedIdentity struct {
	DeviceID string `json:"device_id"`
	CertPEM  []byte `json:"cert_pem"`
	KeyPEM   []byte `json:"key_pem"`
}

// LoadOrCreateIdentity reads the device mTLS identity from secrets or creates and saves one.
func LoadOrCreateIdentity(sec SecretStore, deviceID, commonName string) (string, *peer.Identity, error) {
	if raw, err := sec.Get(secretKeyIdentity); err == nil && len(raw) > 0 {
		var saved persistedIdentity
		if jerr := json.Unmarshal(raw, &saved); jerr == nil && len(saved.CertPEM) > 0 && len(saved.KeyPEM) > 0 {
			if id, lerr := peer.LoadIdentity(saved.CertPEM, saved.KeyPEM); lerr == nil {
				if saved.DeviceID == "" {
					saved.DeviceID = deviceID
				}
				return saved.DeviceID, id, nil
			}
		}
	}
	id, err := peer.GenerateSelfSignedIdentity(commonName)
	if err != nil {
		return "", nil, err
	}
	raw, err := json.Marshal(persistedIdentity{
		DeviceID: deviceID,
		CertPEM:  id.CertPEM,
		KeyPEM:   id.KeyPEM,
	})
	if err != nil {
		return "", nil, err
	}
	_ = sec.Set(secretKeyIdentity, raw)
	return deviceID, id, nil
}

// LoadHosts reads paired hosts from secret storage.
func LoadHosts(sec SecretStore) []HostRecord {
	raw, err := sec.Get(secretKeyHosts)
	if err != nil || len(raw) == 0 {
		return nil
	}
	var out []HostRecord
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil
	}
	return out
}

// SaveHosts persists paired hosts into secret storage.
func SaveHosts(sec SecretStore, hosts []HostRecord) error {
	raw, err := json.Marshal(hosts)
	if err != nil {
		return err
	}
	return sec.Set(secretKeyHosts, raw)
}

// LoadAccount reads the persisted Lincube / Logto session from encrypted secrets.
func LoadAccount(sec SecretStore) *auth.AccountSession {
	raw, err := sec.Get(secretKeyAccount)
	if err != nil || len(raw) == 0 {
		return nil
	}
	sess, err := auth.UnmarshalSession(raw)
	if err != nil {
		return nil
	}
	return sess
}

// SaveAccount encrypts and stores the Lincube / Logto session, or deletes it when nil.
func SaveAccount(sec SecretStore, sess *auth.AccountSession) error {
	if sess == nil {
		return sec.Delete(secretKeyAccount)
	}
	raw, err := auth.MarshalSession(sess)
	if err != nil {
		return err
	}
	return sec.Set(secretKeyAccount, raw)
}

// LoadRelayPolicy loads the user's L3 relay fallback configuration, defaulting to Official Relay enabled.
func LoadRelayPolicy(sec SecretStore) peer.RelayPolicy {
	raw, err := sec.Get(secretKeyRelay)
	if err != nil || len(raw) == 0 {
		return peer.DefaultRelayPolicy()
	}
	var p peer.RelayPolicy
	if err := json.Unmarshal(raw, &p); err != nil {
		return peer.DefaultRelayPolicy()
	}
	if p.OfficialURL == "" || strings.HasSuffix(strings.TrimRight(p.OfficialURL, "/"), ".tinadec.dev") {
		p.OfficialURL = peer.DefaultOfficialRelayURL
	}
	if p.Mode != "custom" {
		p.Mode = "official"
	}
	return p
}

// SaveRelayPolicy persists the relay configuration.
func SaveRelayPolicy(sec SecretStore, p peer.RelayPolicy) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return sec.Set(secretKeyRelay, raw)
}

// LoadWallpaperConfig loads the user's optional custom wallpaper preference (defaults to none/solid).
func LoadWallpaperConfig(sec SecretStore) WallpaperConfig {
	raw, err := sec.Get(secretKeyWallpaper)
	if err != nil || len(raw) == 0 {
		return WallpaperConfig{Path: "", Dim: 0.58}
	}
	var w WallpaperConfig
	if err := json.Unmarshal(raw, &w); err != nil {
		return WallpaperConfig{Path: "", Dim: 0.58}
	}
	if w.Dim <= 0 || w.Dim > 0.9 {
		w.Dim = 0.58
	}
	return w
}

// SaveWallpaperConfig persists the user's optional custom wallpaper preference.
func SaveWallpaperConfig(sec SecretStore, w WallpaperConfig) error {
	raw, err := json.Marshal(w)
	if err != nil {
		return err
	}
	return sec.Set(secretKeyWallpaper, raw)
}
