package auth

import (
	"strings"
	"testing"
)

func TestAuthorizeAndCallbackURL(t *testing.T) {
	u, err := BuildAuthorizeURL("https://account.tinadec.dev/", "mob-dev-01")
	if err != nil {
		t.Fatalf("BuildAuthorizeURL: %v", err)
	}
	if !strings.HasPrefix(u, "https://account.tinadec.dev/auth/begin?") || !strings.Contains(u, "state=mob-dev-01") || !strings.Contains(u, "redirect_uri=tinadec") {
		t.Fatalf("unexpected authorize URL: %q", u)
	}

	sess, err := ParseCallbackURL("tinadec://auth/callback?token=tok_123&sub=u-9&nickname=Lin&email=lin%40tinadec.dev&server=https%3A%2F%2Faccount.tinadec.dev")
	if err != nil {
		t.Fatalf("ParseCallbackURL: %v", err)
	}
	if sess.AccessToken != "tok_123" || sess.Subject != "u-9" || sess.Nickname != "Lin" || sess.Email != "lin@tinadec.dev" {
		t.Fatalf("unexpected session: %+v", sess)
	}

	raw, err := MarshalSession(sess)
	if err != nil {
		t.Fatalf("MarshalSession: %v", err)
	}
	roundTrip, err := UnmarshalSession(raw)
	if err != nil || roundTrip == nil || roundTrip.AccessToken != "tok_123" || roundTrip.Subject != "u-9" {
		t.Fatalf("UnmarshalSession mismatch: %+v %v", roundTrip, err)
	}

	if _, err := ParseCallbackURL("tinadec://auth/callback?error=access_denied"); err == nil {
		t.Fatal("expected error for missing subject/token callback")
	}
}
