package chat

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"time"

	"github.com/bespinian/keera-chat/internal/gateway"
)

// Sign-in uses the gateway's `keera login` flow, with chat in place of the
// terminal. The browser goes to the gateway with a PKCE challenge and a
// state, and comes back to /auth/callback with a one-time code. Chat redeems
// the code for a gateway token.
//
// The token lives in a sealed, HttpOnly cookie. Neither the browser nor the
// page's scripts can read it.

const (
	sessionCookie = "keera_chat"
	signInCookie  = "keera_chat_login"
	// errorCookie holds why a sign-in failed, until the screen shows it.
	errorCookie = "keera_chat_error"
	// askedCookie says the gateway was already asked this browser session
	// whether the browser is signed in there, or that the person signed out
	// here. Without it, the sign-in screen asks first, and is skipped for a
	// browser signed in to the gateway's panel.
	askedCookie = "keera_chat_asked"

	// signInTTL matches the gateway's. People leave consent screens open.
	signInTTL = 15 * time.Minute
	errorTTL  = time.Minute

	// callbackPath must be on KEERA_CHAT_URL or a loopback address, or the
	// gateway refuses it.
	callbackPath = "/auth/callback"
)

type session struct {
	Token   string `json:"t"`
	Expires int64  `json:"x"`
}

// signInState is the sign-in cookie, held while the person is at the
// gateway.
type signInState struct {
	State    string `json:"s"`
	Verifier string `json:"v"`
	Expires  int64  `json:"x"`
}

// authConfig tells the sign-in screen how the gateway offers signing in.
func (s *Server) authConfig(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.gw.AuthConfig(r.Context())
	if err != nil {
		s.gatewayFailed(w, r, err)
		return
	}
	providers := []gateway.Provider{}
	if cfg.SSO {
		providers = append(providers, cfg.Providers...)
	}
	// Shown once. Cleared only after the gateway answered, so it is not lost.
	var signInError string
	if s.readSealed(r, errorCookie, &signInError) {
		s.clearCookie(w, errorCookie, "/auth")
	}
	_, err = r.Cookie(askedCookie)
	notAsked := err != nil
	writeJSON(w, http.StatusOK, map[string]any{
		"providers":     providers,
		"passkeys":      cfg.Passkeys,
		"sign_in_error": signInError,
		"silent":        notAsked && signInError == "" && (len(providers) > 0 || cfg.Passkeys),
	})
}

// signIn sends the browser to the gateway to sign in.
func (s *Server) signIn(w http.ResponseWriter, r *http.Request) {
	p := signInState{
		State: randomVerifier(), Verifier: randomVerifier(),
		Expires: time.Now().Add(signInTTL).Unix(),
	}
	if err := s.setSealed(w, signInCookie, "/auth", p, signInTTL); err != nil {
		s.failed(w, r, err)
		return
	}
	q := url.Values{
		"cli_redirect":  {s.opts.PublicURL + callbackPath},
		"cli_challenge": {challenge(p.Verifier)},
		"cli_state":     {p.State},
	}
	// silent=1 only asks the gateway whether this browser is signed in there.
	// It is asked once per browser session, so a no is not asked again.
	// Otherwise the gateway does not guess between providers.
	if r.URL.Query().Get("silent") == "1" {
		http.SetCookie(w, s.cookie(askedCookie, "1", "/auth", 0))
		q.Set("silent", "1")
	} else if provider := r.URL.Query().Get("provider"); provider != "" {
		q.Set("provider", provider)
	}
	http.Redirect(w, r, s.opts.GatewayURL+gateway.ControlPrefix+"/auth/login?"+q.Encode(), http.StatusFound)
}

// callback redeems the one-time code the gateway sent back.
func (s *Server) callback(w http.ResponseWriter, r *http.Request) {
	var p signInState
	ok := s.readSealed(r, signInCookie, &p)
	s.clearCookie(w, signInCookie, "/auth")
	q := r.URL.Query()
	switch {
	case !ok || time.Now().Unix() > p.Expires:
		s.failSignIn(w, r, "This sign-in took too long, or was started in another browser. Try again.")
		return
	// The state stops a link from signing someone in as somebody else.
	case subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(p.State)) != 1:
		s.failSignIn(w, r, "This sign-in was not the one this browser started. Try again.")
		return
	// Asked silently and not signed in at the gateway: no error, the screen
	// shows the ways to sign in.
	case q.Get("error") == "login_required":
		http.Redirect(w, r, "/", http.StatusFound)
		return
	case q.Get("code") == "":
		s.failSignIn(w, r, "The sign-in came back without a code. Try again.")
		return
	}

	tok, err := s.gw.Redeem(r.Context(), q.Get("code"), p.Verifier, "Keera Chat")
	if err != nil {
		s.failSignIn(w, r, err.Error())
		return
	}
	// Checks the token and caches the person for the first /api/me.
	if _, err := s.whoIs(r, tok.Token); err != nil {
		s.failSignIn(w, r, err.Error())
		return
	}
	ttl := time.Until(tok.ExpiresAt)
	if ttl <= 0 {
		s.failSignIn(w, r, "The gateway issued a sign-in that has already expired. Try again.")
		return
	}
	if err := s.setSealed(w, sessionCookie, "/", session{
		Token:   tok.Token,
		Expires: tok.ExpiresAt.Unix(),
	}, ttl); err != nil {
		s.failed(w, r, err)
		return
	}
	// Once this sign-in ends, the gateway may be asked again.
	s.clearCookie(w, askedCookie, "/auth")
	http.Redirect(w, r, "/", http.StatusFound)
}

// signOut ends the sign-in at the gateway too, so a copied cookie is useless.
func (s *Server) signOut(w http.ResponseWriter, r *http.Request) {
	if sess, ok := s.readSession(r); ok {
		s.forget(sess.Token)
		if err := s.gw.Logout(r.Context(), sess.Token); err != nil && !gateway.IsUnauthorized(err) {
			s.log.Warn("the gateway did not confirm a sign-out", "path", r.URL.Path, "error", err)
		}
	}
	s.clearSession(w)
	// The browser may still be signed in to the gateway's panel. Without
	// this, the sign-in screen would sign the person straight back in.
	http.SetCookie(w, s.cookie(askedCookie, "1", "/auth", 0))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// failSignIn puts the reason in a sealed cookie, not the URL. Otherwise a
// link could show anyone's words on the sign-in screen.
func (s *Server) failSignIn(w http.ResponseWriter, r *http.Request, msg string) {
	if err := s.setSealed(w, errorCookie, "/auth", msg, errorTTL); err != nil {
		s.failed(w, r, err)
		return
	}
	http.Redirect(w, r, "/", http.StatusFound)
}

// ------------------------------------------------------------ cookies

func (s *Server) readSession(r *http.Request) (session, bool) {
	var sess session
	if !s.readSealed(r, sessionCookie, &sess) || sess.Token == "" ||
		time.Now().Unix() > sess.Expires {
		return session{}, false
	}
	return sess, true
}

func (s *Server) clearSession(w http.ResponseWriter) { s.clearCookie(w, sessionCookie, "/") }

// setSealed seals v under the cookie's name, so one cookie's value cannot
// pass as another's.
func (s *Server) setSealed(w http.ResponseWriter, name, path string, v any, ttl time.Duration) error {
	plain, err := json.Marshal(v)
	if err != nil {
		return err
	}
	http.SetCookie(w, s.cookie(name, base64.RawURLEncoding.EncodeToString(
		s.box.Seal("cookie:"+name, plain)), path, int(ttl.Seconds())))
	return nil
}

func (s *Server) readSealed(r *http.Request, name string, v any) bool {
	c, err := r.Cookie(name)
	if err != nil || c.Value == "" {
		return false
	}
	sealed, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil {
		return false
	}
	plain, err := s.box.Open("cookie:"+name, sealed)
	if err != nil {
		return false
	}
	return json.Unmarshal(plain, v) == nil
}

func (s *Server) clearCookie(w http.ResponseWriter, name, path string) {
	http.SetCookie(w, s.cookie(name, "", path, -1))
}

// cookie is HttpOnly and Lax: sent on the gateway's redirect back, but not
// with another site's POST.
func (s *Server) cookie(name, value, path string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name: name, Value: value, Path: path, MaxAge: maxAge,
		HttpOnly: true, Secure: s.opts.SecureCookies, SameSite: http.SameSiteLaxMode,
	}
}

// ------------------------------------------------------------ secrets

// randomVerifier has the shape of a PKCE verifier. It also serves as the
// state.
func randomVerifier() string {
	var b [32]byte
	_, _ = rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// tokenKey hashes a token, so the token itself is not kept as a map key.
func tokenKey(token string) string {
	sum := sha256.Sum256([]byte(token))
	return string(sum[:])
}
