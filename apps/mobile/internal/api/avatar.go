package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxAvatarBytes = 8 << 20 // 8 MiB safety cap for synced companion avatars

// CompanionAvatarMeta mirrors CompanionAvatar (Live2D / managed avatar) in desktop companionApi.ts.
type CompanionAvatarMeta struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Kind           string  `json:"kind"`
	SourcePath     string  `json:"source_path"`
	EntryModelJSON *string `json:"entry_model_json,omitempty"`
	CreatedAt      string  `json:"created_at"`
}

// CompanionAvatarImage mirrors CompanionAvatarImage returned by POST /api/v1/companion-avatars/images.
type CompanionAvatarImage struct {
	ID          string `json:"id"`
	FileName    string `json:"file_name"`
	ContentType string `json:"content_type"`
	SizeBytes   int64  `json:"size_bytes"`
	URL         string `json:"url"`
	AvatarValue string `json:"avatar_value"`
	CreatedAt   string `json:"created_at"`
}

// AvatarSourceKind classifies a companion's stored `avatar` string identically to
// apps/desktop/src/pets/avatarKind.ts.
type AvatarSourceKind string

const (
	AvatarKindNone       AvatarSourceKind = "none"
	AvatarKindPeerPath   AvatarSourceKind = "peer_path"   // img:<id> or /api/v1/companion-avatars/images/<id>
	AvatarKindDataURI    AvatarSourceKind = "data_uri"    // data:image/...
	AvatarKindHTTPURL    AvatarSourceKind = "http_url"    // http(s)://...
	AvatarKindPreset     AvatarSourceKind = "preset"      // vector:... or preset:...
	AvatarKindPetOrModel AvatarSourceKind = "pet_or_l2d"  // pet slug or live2d model id
)

// AvatarSourceSpec describes how mobile should load or render a companion's `avatar` value.
type AvatarSourceSpec struct {
	Kind     AvatarSourceKind
	PeerPath string // e.g. /api/v1/companion-avatars/images/<id>
	Raw      string
}

// ResolveAvatarSource resolves desktop companion `avatar` values (`img:<id>`, `/api/v1/companion-avatars/images/<id>`,
// `avatar:...`, `data:image/...`, `http(s)://...`, `vector:...`, `preset:...`) into a concrete fetch/render plan.
func ResolveAvatarSource(raw string) AvatarSourceSpec {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return AvatarSourceSpec{Kind: AvatarKindNone}
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "avatar:") {
		trimmed = strings.TrimSpace(trimmed[len("avatar:"):])
	}
	if trimmed == "" {
		return AvatarSourceSpec{Kind: AvatarKindNone}
	}
	lower := strings.ToLower(trimmed)

	switch {
	case strings.HasPrefix(lower, "img:"):
		id := strings.TrimSpace(trimmed[len("img:"):])
		if id == "" {
			return AvatarSourceSpec{Kind: AvatarKindNone}
		}
		return AvatarSourceSpec{
			Kind:     AvatarKindPeerPath,
			PeerPath: "/api/v1/companion-avatars/images/" + url.PathEscape(id),
			Raw:      trimmed,
		}
	case strings.HasPrefix(lower, "/api/v1/companion-avatars/images/"),
		strings.HasPrefix(lower, "/api/v1/companion-avatars/"),
		strings.HasPrefix(lower, "/api/"):
		return AvatarSourceSpec{
			Kind:     AvatarKindPeerPath,
			PeerPath: trimmed,
			Raw:      trimmed,
		}
	case strings.HasPrefix(lower, "data:image/"):
		return AvatarSourceSpec{
			Kind: AvatarKindDataURI,
			Raw:  trimmed,
		}
	case strings.HasPrefix(lower, "http://"), strings.HasPrefix(lower, "https://"):
		return AvatarSourceSpec{
			Kind: AvatarKindHTTPURL,
			Raw:  trimmed,
		}
	case strings.HasPrefix(lower, "vector:"), strings.HasPrefix(lower, "preset:"):
		return AvatarSourceSpec{
			Kind: AvatarKindPreset,
			Raw:  trimmed,
		}
	default:
		return AvatarSourceSpec{
			Kind: AvatarKindPetOrModel,
			Raw:  trimmed,
		}
	}
}

// ListCompanionAvatars lists managed companion avatars registered on the paired desktop host.
func (c *Client) ListCompanionAvatars(ctx context.Context) ([]CompanionAvatarMeta, error) {
	var out []CompanionAvatarMeta
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/companion-avatars", nil, nil, &out)
	return out, err
}

// UploadCompanionAvatarImage uploads a new companion avatar image to the paired desktop host
// (`POST /api/v1/companion-avatars/images`), returning its canonical `avatar_value` (`img:<id>`).
func (c *Client) UploadCompanionAvatarImage(ctx context.Context, fileName, contentType string, data []byte) (CompanionAvatarImage, error) {
	if len(data) == 0 {
		return CompanionAvatarImage{}, fmt.Errorf("avatar image data is empty")
	}
	payload := map[string]string{
		"file_name":      fileName,
		"content_type":   contentType,
		"content_base64": base64.StdEncoding.EncodeToString(data),
	}
	var out CompanionAvatarImage
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/companion-avatars/images", payload, nil, &out)
	return out, err
}

// FetchCompanionAvatarBytes downloads or decodes the binary image bytes for a companion's `avatar` value.
// For `img:<id>` and `/api/v1/companion-avatars/images/<id>`, bytes are streamed directly over the
// authenticated mTLS `tinadec-peer-http/1` tunnel to the paired desktop Gateway.
func (c *Client) FetchCompanionAvatarBytes(ctx context.Context, rawAvatar string) ([]byte, string, error) {
	spec := ResolveAvatarSource(rawAvatar)
	switch spec.Kind {
	case AvatarKindPeerPath:
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+spec.PeerPath, nil)
		if err != nil {
			return nil, "", err
		}
		req.Header.Set("Accept", "image/*")
		resp, err := c.http.Do(req)
		if err != nil {
			return nil, "", err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
			return nil, "", &HTTPError{StatusCode: resp.StatusCode, Body: string(body)}
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAvatarBytes+1))
		if err != nil {
			return nil, "", err
		}
		if len(raw) > maxAvatarBytes {
			return nil, "", fmt.Errorf("avatar image exceeds %d byte limit", maxAvatarBytes)
		}
		return raw, resp.Header.Get("Content-Type"), nil

	case AvatarKindDataURI:
		return decodeImageDataURI(spec.Raw)

	case AvatarKindHTTPURL:
		cli := &http.Client{Timeout: 10 * time.Second}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, spec.Raw, nil)
		if err != nil {
			return nil, "", err
		}
		req.Header.Set("Accept", "image/*")
		resp, err := cli.Do(req)
		if err != nil {
			return nil, "", err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			return nil, "", &HTTPError{StatusCode: resp.StatusCode}
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAvatarBytes+1))
		if err != nil {
			return nil, "", err
		}
		if len(raw) > maxAvatarBytes {
			return nil, "", fmt.Errorf("avatar image exceeds %d byte limit", maxAvatarBytes)
		}
		return raw, resp.Header.Get("Content-Type"), nil

	default:
		return nil, "", fmt.Errorf("avatar %q is not an image source (kind=%s)", rawAvatar, spec.Kind)
	}
}

func decodeImageDataURI(uri string) ([]byte, string, error) {
	comma := strings.IndexByte(uri, ',')
	if comma < 0 {
		return nil, "", fmt.Errorf("malformed data URI")
	}
	meta := uri[len("data:"):comma]
	payload := uri[comma+1:]
	contentType := "image/png"
	isBase64 := false
	for i, part := range strings.Split(meta, ";") {
		p := strings.TrimSpace(part)
		if i == 0 && p != "" {
			contentType = p
		}
		if strings.EqualFold(p, "base64") {
			isBase64 = true
		}
	}
	if isBase64 {
		clean := strings.TrimSpace(payload)
		if b, err := base64.StdEncoding.DecodeString(clean); err == nil {
			return b, contentType, nil
		}
		b, err := base64.RawStdEncoding.DecodeString(clean)
		return b, contentType, err
	}
	decoded, err := url.PathUnescape(payload)
	if err != nil {
		return nil, "", err
	}
	return bytes.TrimSpace([]byte(decoded)), contentType, nil
}

// CompanionAvatarAssetPath builds the Gateway path for a Live2D/managed avatar asset.
func CompanionAvatarAssetPath(avatarID, relativePath string) string {
	parts := strings.Split(relativePath, "/")
	encoded := make([]string, 0, len(parts))
	for _, p := range parts {
		if p != "" {
			encoded = append(encoded, url.PathEscape(p))
		}
	}
	return fmt.Sprintf("/api/v1/companion-avatars/%s/assets/%s", url.PathEscape(avatarID), strings.Join(encoded, "/"))
}

// keep json import used for structured responses if extended
var _ = json.Marshal
