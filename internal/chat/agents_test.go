package chat

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bespinian/keera-chat/internal/agents"
)

// fakeAgents is Keera Agents with one agent, which answers every message
// after one step.
type fakeAgents struct {
	mu        sync.Mutex
	tokens    []string
	sent      map[string]any
	cancelled bool
}

func (f *fakeAgents) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tokens = append(f.tokens, r.Header.Get("Authorization"))
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer keera_cli_") {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "unauthenticated", "message": "sign in"}})
		return
	}
	reply := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/chat/agents":
		reply(map[string]any{"data": []map[string]any{{"id": "agt_scout", "name": "Scout", "state": "running", "vision": true}}})
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/chat/agents/agt_scout/messages":
		f.sent = nil
		_ = json.NewDecoder(r.Body).Decode(&f.sent)
		w.WriteHeader(http.StatusCreated)
		reply(map[string]string{"id": "task_1", "state": "queued"})
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/chat/agents/agt_garbled/messages":
		_, _ = w.Write([]byte("not json"))
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/chat/agents/agt_gone/messages":
		w.WriteHeader(http.StatusNotFound)
		reply(map[string]any{"error": map[string]string{"code": "not_found", "message": "there is no such agent"}})
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/tasks/task_1/events":
		if r.URL.Query().Get("after") == "0" {
			reply(map[string]any{
				"task": map[string]string{"id": "task_1", "state": "running"},
				"events": []map[string]any{
					{"id": 3, "kind": "tool_call", "text": "shell: go test ./..."},
					{"id": 4, "kind": "tool_result", "text": "ok"},
				},
			})
			return
		}
		reply(map[string]any{
			"task":   map[string]string{"id": "task_1", "state": "succeeded", "result": "All tests pass."},
			"events": []map[string]any{{"id": 5, "kind": "message", "text": "All tests pass."}},
		})
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/tasks/task_1/cancel":
		f.cancelled = true
		reply(map[string]string{"id": "task_1", "state": "cancelled", "error": "cancelled by ada@example.ch"})
	default:
		http.Error(w, "unexpected "+r.Method+" "+r.URL.String(), http.StatusTeapot)
	}
}

func TestAgents(t *testing.T) {
	h := newHarness(t)
	fake := &fakeAgents{}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	h.gw.ConnectAgents(srv.URL)
	h.signIn()

	var me struct {
		Agents []struct {
			ID, Name string
			Vision   bool
		}
		AgentsURL string `json:"agents_url"`
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || len(me.Agents) != 1 || me.Agents[0].Name != "Scout" ||
		!me.Agents[0].Vision || me.AgentsURL != srv.URL {
		t.Fatalf("GET /api/me = %d, agents %+v at %q", got, me.Agents, me.AgentsURL)
	}

	var task taskView
	if got := h.post("/api/agents/agt_scout/messages",
		map[string]string{"conversation": "c0123", "text": "Run the tests"}, &task); got != http.StatusOK || task.ID != "task_1" ||
		task.Done {
		t.Fatalf("send = %d %+v", got, task)
	}
	fake.mu.Lock()
	sent, token := fake.sent, fake.tokens[len(fake.tokens)-1]
	fake.mu.Unlock()
	// Keera Agents gets the person's own sign-in, and only the new message.
	if sent["conversation"] != "c0123" || sent["text"] != "Run the tests" || sent["images"] != nil ||
		!strings.HasPrefix(token, "Bearer keera_cli_") {
		t.Fatalf("Keera Agents got %v with %q", sent, token)
	}

	// Attachments go on as the page sends them; ones a model would refuse
	// stop here.
	img := "data:image/png;base64,iVBORw0KGgo="
	if got := h.post("/api/agents/agt_scout/messages", map[string]any{
		"conversation": "c0123", "images": []string{img},
		"files": []map[string]string{{"name": "report.pdf", "text": "[Page 1]\nRevenue grew."}},
	}, &task); got != http.StatusOK {
		t.Fatalf("send with attachments = %d", got)
	}
	fake.mu.Lock()
	sent = fake.sent
	fake.mu.Unlock()
	if raw, _ := json.Marshal(sent); !strings.Contains(string(raw), `"images":["`+img+`"]`) ||
		!strings.Contains(string(raw), `"files":[{"name":"report.pdf","text":"[Page 1]\nRevenue grew."}]`) {
		t.Fatalf("Keera Agents got %s", raw)
	}
	var bad struct {
		Error struct{ Code, Message string }
	}
	if got := h.post("/api/agents/agt_scout/messages", map[string]any{
		"conversation": "c0123", "images": []string{"data:image/svg+xml;base64,PHN2Zz4="},
	}, &bad); got != http.StatusBadRequest || !strings.Contains(bad.Error.Message, "PNG, JPEG") {
		t.Fatalf("an SVG = %d %+v", got, bad)
	}

	if got := h.do(http.MethodGet, "/api/agents/tasks/task_1?after=0", &task); got != http.StatusOK || task.Done ||
		len(task.Steps) != 1 || task.Steps[0] != "shell: go test ./..." || task.After != 4 {
		t.Fatalf("first read = %d %+v", got, task)
	}
	if got := h.do(http.MethodGet, "/api/agents/tasks/task_1?after=4", &task); got != http.StatusOK || !task.Done ||
		task.Result != "All tests pass." || len(task.Steps) != 0 || task.After != 5 {
		t.Fatalf("second read = %d %+v", got, task)
	}
	if got := h.post("/api/agents/tasks/task_1/cancel", nil, &task); got != http.StatusOK || task.State != "cancelled" {
		t.Fatalf("cancel = %d %+v", got, task)
	}

	// Keera Agents' refusal is passed on in its words.
	var refused struct {
		Error struct{ Code, Message string }
	}
	if got := h.post("/api/agents/agt_gone/messages", map[string]string{"conversation": "c1", "text": "hi"},
		&refused); got != http.StatusNotFound || refused.Error.Message != "there is no such agent" {
		t.Fatalf("an unknown agent = %d %+v", got, refused)
	}

	// An unreadable answer is Keera Agents' failure, not the gateway's.
	if got := h.post("/api/agents/agt_garbled/messages", map[string]string{"conversation": "c1", "text": "hi"},
		&refused); got != http.StatusBadGateway || refused.Error.Code != "agents" ||
		refused.Error.Message != agents.NoAnswer {
		t.Fatalf("an unreadable answer = %d %+v", got, refused)
	}

	// An empty message stops here, as for a model.
	fake.mu.Lock()
	calls := len(fake.tokens)
	fake.mu.Unlock()
	if got := h.post("/api/agents/agt_scout/messages", map[string]string{"conversation": "c1", "text": "  "},
		&refused); got != http.StatusBadRequest || refused.Error.Message != writeFirst {
		t.Fatalf("an empty message = %d %+v", got, refused)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.tokens) != calls {
		t.Error("an empty message reached Keera Agents")
	}
}

func TestNoAgentsConnected(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	var me struct {
		Agents []any
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || me.Agents == nil || len(me.Agents) != 0 {
		t.Fatalf("GET /api/me = %d, agents %v; want an empty list", got, me.Agents)
	}
	var refused struct {
		Error struct{ Code string }
	}
	if got := h.post("/api/agents/agt_scout/messages", map[string]string{"conversation": "c1", "text": "hi"},
		&refused); got != http.StatusNotFound || refused.Error.Code != "no_agents" {
		t.Fatalf("send without Keera Agents = %d %+v", got, refused)
	}
}

// Keera Agents rejecting the sign-in leaves the person signed in to chat,
// with the models usable.
func TestAgentsRejectSignIn(t *testing.T) {
	h := newHarness(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "unauthenticated", "message": "sign in"}})
	}))
	t.Cleanup(srv.Close)
	h.gw.ConnectAgents(srv.URL)
	h.signIn()
	var me struct {
		Agents []any
		Models []any
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || len(me.Agents) != 0 || len(me.Models) == 0 {
		t.Fatalf("GET /api/me = %d, agents %v, models %v", got, me.Agents, me.Models)
	}
	var refused struct {
		Error struct{ Code string }
	}
	if got := h.do(http.MethodGet, "/api/agents/tasks/task_1?after=0", &refused); got != http.StatusUnauthorized ||
		refused.Error.Code != "agents_rejected" {
		t.Fatalf("a task = %d %+v", got, refused)
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK {
		t.Fatalf("GET /api/me after the refusal = %d, want still signed in", got)
	}
}

// An unreachable Keera Agents leaves the models usable.
func TestAgentsUnreachable(t *testing.T) {
	h := newHarness(t)
	h.gw.ConnectAgents("http://127.0.0.1:1")
	h.signIn()
	var me struct {
		Agents []any
		Models []any
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || len(me.Agents) != 0 || len(me.Models) == 0 {
		t.Fatalf("GET /api/me = %d, agents %v, models %v", got, me.Agents, me.Models)
	}
}

// A Keera Agents that never answers holds the page back only for a moment,
// and not at all when the gateway refuses.
func TestAgentsHang(t *testing.T) {
	h := newHarness(t)
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	t.Cleanup(srv.Close)
	h.gw.ConnectAgents(srv.URL)
	h.signIn()

	h.srv.agentsWait = 50 * time.Millisecond
	var me struct {
		Agents []any
		Models []any
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || me.Agents == nil || len(me.Agents) != 0 ||
		len(me.Models) == 0 {
		t.Fatalf("GET /api/me = %d, agents %v, models %v", got, me.Agents, me.Models)
	}

	h.srv.agentsWait = time.Minute
	h.gw.Revoke()
	start := time.Now()
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/me with the sign-in revoked = %d, want 401", got)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Errorf("the refusal took %s, waiting for the agents", took)
	}
}
