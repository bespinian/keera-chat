// Package gatewaytest is a fake Keera Gateway for tests: one person in two
// organisations, a few keys, and scripted models.
//
// It checks the PKCE verifier, bearer token and key id, and records the
// client name.
package gatewaytest

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	UserID = "user_ada"
	OrgID  = "org_example"
	KeyID  = "key_laptop"
	// RequestID is the id every chat request is answered with.
	RequestID = "req_test"
)

type Gateway struct {
	// Delay is the pause between streamed words.
	Delay time.Duration
	// SignedOut makes a silent sign-in come back with login_required, as for
	// a browser not signed in to the gateway's panel.
	SignedOut bool
	// TokenTTL is how long a sign-in lasts. Zero means 30 days.
	TokenTTL time.Duration
	// RoutersStatus, if set, refuses the routers with this status.
	RoutersStatus int
	// Before, if set, runs before each signed-in request is answered.
	Before func(*http.Request)

	mu         sync.Mutex
	codes      map[string]string // one-time code → PKCE challenge
	tokens     map[string]bool
	orgID      string
	lastChat   map[string]any
	lastClient string
	chats      int
	streaming  int
	agentsURL  string
}

func New() *Gateway {
	return &Gateway{codes: map[string]string{}, tokens: map[string]bool{}, orgID: OrgID}
}

// LastChat is the body of the last chat request.
func (g *Gateway) LastChat() map[string]any {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.lastChat
}

// LastClient is the X-Keera-Client header of the last chat request.
func (g *Gateway) LastClient() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.lastClient
}

// Chats counts the chat requests that reached the model.
func (g *Gateway) Chats() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.chats
}

// Streaming counts replies still being written, to check that stopping works.
func (g *Gateway) Streaming() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.streaming
}

// ConnectAgents names Keera Agents' address, as a gateway with
// KEERA_AGENTS_URL does.
func (g *Gateway) ConnectAgents(url string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.agentsURL = url
}

// Revoke ends every sign-in.
func (g *Gateway) Revoke() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.tokens = map[string]bool{}
}

func (g *Gateway) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /control/auth/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"sso":       true,
			"providers": []map[string]any{{"name": "example", "label": "Example ID"}},
			"passkeys":  true,
		})
	})
	mux.HandleFunc("GET /control/auth/login", g.login)
	mux.HandleFunc("POST /control/auth/cli/token", g.redeem)
	mux.HandleFunc("POST /control/auth/logout", g.authed(func(w http.ResponseWriter, r *http.Request) {
		g.mu.Lock()
		delete(g.tokens, bearer(r))
		g.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{})
	}))
	mux.HandleFunc("GET /control/v1/me", g.authed(g.me))
	mux.HandleFunc("POST /control/v1/me/org", g.authed(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			OrgID string `json:"org_id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		g.mu.Lock()
		g.orgID = in.OrgID
		g.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}))
	mux.HandleFunc("GET /control/v1/access", g.authed(g.access))
	mux.HandleFunc("GET /control/v1/models", g.authed(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"data": []map[string]any{
			{
				"alias": "keera-speed", "kind": "chat", "enabled": true, "display_name": "Keera Speed",
				"description": "Quick answers for everyday questions", "max_context_tokens": 131072,
				"capabilities": []string{"tools"},
			},
			{
				"alias": "keera-think", "kind": "chat", "enabled": true, "display_name": "Keera Think",
				"description": "Thinks first, for harder questions", "max_context_tokens": 262144,
				"capabilities": []string{"reasoning", "tools", "vision"},
			},
			{"alias": "keera-embed", "kind": "embedding", "enabled": true},
			{"alias": "claude-plan", "kind": "chat", "enabled": true, "subscription": true},
		}})
	}))
	mux.HandleFunc("GET /control/v1/routers", g.authed(func(w http.ResponseWriter, r *http.Request) {
		switch g.RoutersStatus {
		case 0:
		case http.StatusUnauthorized:
			writeError(w, g.RoutersStatus, "unauthenticated", "sign in, or send the operator key")
			return
		default:
			writeError(w, g.RoutersStatus, "internal", "the routers could not be read")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": []map[string]any{
			{
				"alias": "keera-auto", "display_name": "Keera Auto",
				"description": "Picks Speed or Think for each message",
				"start": map[string]any{
					"kind": "route", "destinations": []string{"keera-speed", "keera-think"},
				},
			},
			{
				"alias": "keera-look", "display_name": "Keera Look",
				"description": "Think, within a monthly budget",
				"start": map[string]any{
					"kind": "budget", "budget_micros": 1000000,
					"next": map[string]any{"kind": "model", "ref": "keera-think"},
				},
			},
		}})
	}))
	mux.HandleFunc("POST /control/v1/playground/chat", g.authed(g.chat))
	return mux
}

// login skips the identity provider and redirects straight back with a code.
func (g *Gateway) login(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	back, err := url.Parse(q.Get("cli_redirect"))
	if err != nil || back.Host == "" || q.Get("cli_challenge") == "" || q.Get("cli_state") == "" {
		http.Error(w, "a sign-in needs cli_redirect, cli_challenge and cli_state", http.StatusBadRequest)
		return
	}
	if q.Get("silent") == "1" && g.SignedOut {
		back.RawQuery = url.Values{"error": {"login_required"}, "state": {q.Get("cli_state")}}.Encode()
		http.Redirect(w, r, back.String(), http.StatusFound)
		return
	}
	code := rand.Text()
	g.mu.Lock()
	g.codes[code] = q.Get("cli_challenge")
	g.mu.Unlock()
	back.RawQuery = url.Values{"code": {code}, "state": {q.Get("cli_state")}}.Encode()
	http.Redirect(w, r, back.String(), http.StatusFound)
}

func (g *Gateway) redeem(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code     string `json:"code"`
		Verifier string `json:"verifier"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	g.mu.Lock()
	defer g.mu.Unlock()
	challenge, ok := g.codes[in.Code]
	delete(g.codes, in.Code)
	sum := sha256.Sum256([]byte(in.Verifier))
	if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
		writeError(w, http.StatusUnauthorized, "invalid_code", "this sign-in has expired or was already completed")
		return
	}
	token := "keera_cli_" + rand.Text()
	g.tokens[token] = true
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "expires_at": time.Now().Add(cmp.Or(g.TokenTTL, 30*24*time.Hour))})
}

func (g *Gateway) authed(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if g.Before != nil {
			g.Before(r)
		}
		g.mu.Lock()
		ok := g.tokens[bearer(r)]
		g.mu.Unlock()
		if !ok {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "sign in, or send the operator key")
			return
		}
		next(w, r)
	}
}

func (g *Gateway) me(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	org, agentsURL := g.orgID, g.agentsURL
	g.mu.Unlock()
	names := map[string]string{OrgID: "Example AG", "org_lab": "Example Lab"}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id": UserID, "email": "ada@example.ch",
		"name": "Ada Lovelace", "role": "member", "org_id": org, "org_name": names[org],
		"agents_url": agentsURL,
		"orgs": []map[string]any{
			{"org_id": OrgID, "org_name": "Example AG", "role": "member"},
			{"org_id": "org_lab", "org_name": "Example Lab", "role": "member"},
			{"org_id": "org_other", "org_name": "Invited Corp", "role": "member", "invited": true},
		},
	})
}

func (g *Gateway) access(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	resets := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	writeJSON(w, http.StatusOK, map[string]any{"keys": []map[string]any{
		{
			"id": KeyID, "org_id": OrgID, "name": "Laptop", "prefix": "kg_ab12", "kind": "standard",
			"state": "active", "project_name": "Research",
			"allowed_models": []string{"keera-speed", "keera-think", "keera-auto", "keera-look", "keera-embed"},
			"scopes": []map[string]any{
				{"type": "org", "name": "Example AG", "budgets": []map[string]any{{
					"budget_micros": 1_000_000_000, "spend_micros": 120_000_000,
					"period": "month", "resets_at": resets,
				}}},
				{"type": "project", "name": "Research", "budgets": []map[string]any{{
					"budget_micros": 50_000_000, "spend_micros": 12_340_000,
					"period": "month", "resets_at": resets,
				}}},
			},
		},
		{"id": "key_pending", "org_id": OrgID, "name": "Phone", "kind": "standard", "state": "pending"},
		{"id": "key_sub", "org_id": OrgID, "name": "Claude", "kind": "subscription", "state": "active"},
	}})
}

// chat replies based on the last message:
//
//   - "budget": refused for a spent budget
//   - "too long": refused for exceeding the context
//   - "overloaded": a vLLM error, passed on
//   - "credentials": a model server 401, in OpenAI's words
//   - "broken": fails mid-reply
//   - "slow": streams for a long time, to be stopped
//   - "drop": the connection drops mid-reply
//   - "unstreamed": one JSON completion, as from a backend that ignores
//     stream:true
//   - "garbled": JSON that cannot be read
//   - anything else: a formatted reply quoting the message. keera-think
//     thinks first. Usage comes last when requested.
func (g *Gateway) chat(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Request-Id", RequestID)
	if r.URL.Query().Get("key_id") != KeyID {
		writeError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	g.mu.Lock()
	g.lastChat, g.lastClient = body, r.Header.Get("X-Keera-Client")
	g.mu.Unlock()

	model, _ := body["model"].(string)
	last := lastText(body)
	lower := strings.ToLower(last)
	switch {
	case model != "keera-speed" && model != "keera-think" && model != "keera-auto":
		writeError(w, http.StatusForbidden, "model_not_allowed", "this key may not use "+model)
		return
	case strings.Contains(lower, "budget"):
		writeError(w, http.StatusTooManyRequests, "budget_exceeded",
			"the monthly budget of project Research is spent; it starts again on 1 November")
		return
	case strings.Contains(lower, "too long"):
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": map[string]any{
			"message": "prompt is too long: 140000 tokens > 131072 maximum. That is the least this " +
				"request can be, and '" + model + "' holds no more; compact the conversation or start a new one",
			"type": "invalid_request_error", "code": "context_length_exceeded",
		}})
		return
	case strings.Contains(lower, "overloaded"):
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": map[string]any{
			"message": "The engine is currently overloaded, please try again later.",
			"type":    "ServiceUnavailableError", "code": 503,
		}})
		return
	case strings.Contains(lower, "credentials"):
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": map[string]any{
			"message": "Incorrect API key provided: sk-proj-****abcd.",
			"type":    "invalid_request_error", "code": "invalid_api_key",
		}})
		return
	}
	g.mu.Lock()
	g.chats++
	g.streaming++
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		g.streaming--
		g.mu.Unlock()
	}()

	if strings.Contains(lower, "unstreamed") {
		writeJSON(w, http.StatusOK, map[string]any{
			"choices": []map[string]any{{
				"index": 0, "finish_reason": "stop",
				"message": map[string]any{
					"role": "assistant", "content": "All at once.", "reasoning_content": "No need to stream.",
				},
			}},
			"usage": map[string]int{"prompt_tokens": 42, "completion_tokens": 3},
		})
		return
	}
	if strings.Contains(lower, "garbled") {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, `{"choices": [`)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	flush := func() { _ = http.NewResponseController(w).Flush() }
	send := func(delta map[string]any, finish any) bool {
		chunk := map[string]any{"choices": []map[string]any{{"index": 0, "delta": delta, "finish_reason": finish}}}
		b, _ := json.Marshal(chunk)
		if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
			return false
		}
		flush()
		if g.Delay > 0 {
			select {
			case <-time.After(g.Delay):
			case <-r.Context().Done():
				return false
			}
		}
		return r.Context().Err() == nil
	}

	words := func(field, text string) bool {
		for _, word := range strings.SplitAfter(text, " ") {
			if !send(map[string]any{field: word}, nil) {
				return false
			}
		}
		return true
	}

	if strings.Contains(lower, "broken") {
		if words("content", "Let me think about ") {
			b, _ := json.Marshal(map[string]any{"error": map[string]any{
				"message": "CUDA error: an illegal memory access was encountered", "code": 500,
			}})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
		}
		return
	}
	if strings.Contains(lower, "drop") {
		if words("content", "Let me think about ") {
			panic(http.ErrAbortHandler)
		}
		return
	}
	if strings.Contains(lower, "slow") {
		for range 100000 {
			if !send(map[string]any{"content": "and on "}, nil) {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		return
	}
	if model == "keera-think" && !words("reasoning", "The person asked: "+oneLine(last)+
		". A short answer with an example should do. ") {
		return
	}
	if !words("content", reply(last)) {
		return
	}
	send(map[string]any{}, "stop")
	if opts, _ := body["stream_options"].(map[string]any); opts["include_usage"] == true {
		b, _ := json.Marshal(map[string]any{
			"choices": []any{},
			"usage":   map[string]int{"prompt_tokens": 42 * len(body["messages"].([]any)), "completion_tokens": 128},
		})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	}
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	flush()
}

func reply(last string) string {
	return "Here is what you wrote, back to you:\n\n> " + oneLine(last) + "\n\n" +
		"## A few things worth knowing\n\n" +
		"1. **Replies stream** as the model writes them.\n" +
		"2. Inline `code` and [links](https://keera.ch) work.\n" +
		"3. Lists can nest:\n   - like this\n   - and this\n\n" +
		"| Model | Good for |\n|---|---|\n| Keera Speed | everyday questions |\n| Keera Think | harder problems |\n\n" +
		"```go\nfunc hello() string {\n\treturn \"Grüezi\"\n}\n```\n\n" +
		"Anything else?"
}

func lastText(body map[string]any) string {
	msgs, _ := body["messages"].([]any)
	if len(msgs) == 0 {
		return ""
	}
	m, _ := msgs[len(msgs)-1].(map[string]any)
	switch c := m["content"].(type) {
	case string:
		return c
	case []any:
		for _, p := range c {
			if part, _ := p.(map[string]any); part["type"] == "text" {
				s, _ := part["text"].(string)
				return s
			}
		}
		return "(an image)"
	}
	return ""
}

func oneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 120 {
		s = s[:120] + "…"
	}
	return s
}

func bearer(r *http.Request) string {
	return strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg, "type": "error"}})
}
