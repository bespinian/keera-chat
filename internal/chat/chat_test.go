package chat

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bespinian/keera-chat/internal/agents"
	"github.com/bespinian/keera-chat/internal/gateway"
	"github.com/bespinian/keera-chat/internal/gatewaytest"
	"github.com/bespinian/keera-chat/internal/secret"
)

// harness is chat in front of a fake gateway, and a browser with cookies.
type harness struct {
	t    *testing.T
	gw   *gatewaytest.Gateway
	chat *httptest.Server
	srv  *Server
	c    *http.Client
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	gw := gatewaytest.New()
	gwSrv := httptest.NewServer(gw.Handler())
	t.Cleanup(gwSrv.Close)

	box, err := secret.New("a-test-secret-key-long-enough")
	if err != nil {
		t.Fatal(err)
	}
	// The handler needs the server's address, so it is set afterwards.
	var handler http.Handler
	chatSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(chatSrv.Close)
	srv := New(Options{PublicURL: chatSrv.URL, GatewayURL: gwSrv.URL, MaxBodyBytes: 4 << 20},
		gateway.New(gwSrv.URL), box, slog.New(slog.DiscardHandler))
	handler = srv.Handler()

	jar, _ := cookiejar.New(nil)
	return &harness{t: t, gw: gw, chat: chatSrv, srv: srv, c: &http.Client{Jar: jar}}
}

func (h *harness) signIn() {
	h.t.Helper()
	h.land("/auth/login?provider=example")
}

// get opens path as a browser does. The answer's body is closed.
func (h *harness) get(path string) *http.Response {
	h.t.Helper()
	res, err := h.c.Get(h.chat.URL + path)
	if err != nil {
		h.t.Fatal(err)
	}
	_ = res.Body.Close()
	return res
}

// land opens path and checks that its redirects end at the page.
func (h *harness) land(path string) {
	h.t.Helper()
	if at := h.get(path).Request.URL; at.Path != "/" || at.RawQuery != "" {
		h.t.Fatalf("GET %s ended at %s, not the page", path, at)
	}
}

// do sends a request without a body and decodes the answer into out.
func (h *harness) do(method, path string, out any) int {
	h.t.Helper()
	return h.request(method, path, nil, out)
}

// post sends in as JSON and decodes the answer into out.
func (h *harness) post(path string, in, out any) int {
	h.t.Helper()
	b, _ := json.Marshal(in)
	return h.request(http.MethodPost, path, bytes.NewReader(b), out)
}

func (h *harness) request(method, path string, body io.Reader, out any) int {
	h.t.Helper()
	req, _ := http.NewRequest(method, h.chat.URL+path, body)
	req.Header.Set("Content-Type", "application/json")
	res, err := h.c.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if out != nil {
		_ = json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

// refusal is an error answer.
type refusal struct {
	Error struct{ Code, Message string }
}

type event struct {
	name string
	data json.RawMessage
}

func ask(text string) []turn { return []turn{{Role: "user", Content: text}} }

func (h *harness) send(in map[string]any) (int, []event) {
	h.t.Helper()
	return h.sendCtx(h.t.Context(), in, nil)
}

func (h *harness) sendCtx(ctx context.Context, in map[string]any, each func(event)) (int, []event) {
	h.t.Helper()
	if in["model"] == nil {
		in["model"] = "keera-speed"
	}
	if in["key_id"] == nil {
		in["key_id"] = gatewaytest.KeyID
	}
	b, _ := json.Marshal(in)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, h.chat.URL+"/api/chat", bytes.NewReader(b))
	res, err := h.c.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return res.StatusCode, nil
	}
	var evs []event
	sc := bufio.NewScanner(res.Body)
	sc.Buffer(nil, 1<<20)
	var name string
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			ev := event{name: name, data: json.RawMessage(strings.TrimPrefix(line, "data: "))}
			evs = append(evs, ev)
			if each != nil {
				each(ev)
			}
		}
	}
	return 200, evs
}

// done decodes the last "done" event into v.
func done(t *testing.T, evs []event, v any) {
	t.Helper()
	for _, ev := range slices.Backward(evs) {
		if ev.name == "done" {
			if err := json.Unmarshal(ev.data, v); err != nil {
				t.Fatal(err)
			}
			return
		}
	}
	t.Fatalf("no done event in %d events", len(evs))
}

// said joins the pieces of a reply.
func said(t *testing.T, evs []event) (content, reasoning string) {
	t.Helper()
	for _, ev := range evs {
		if ev.name != "delta" {
			continue
		}
		var d struct{ Content, Reasoning string }
		if err := json.Unmarshal(ev.data, &d); err != nil {
			t.Fatal(err)
		}
		content += d.Content
		reasoning += d.Reasoning
	}
	return content, reasoning
}

func roles(body map[string]any) string {
	var out []string
	for _, m := range body["messages"].([]any) {
		out = append(out, m.(map[string]any)["role"].(string))
	}
	return strings.Join(out, ",")
}

func TestSignedOut(t *testing.T) {
	h := newHarness(t)
	var out refusal
	if got := h.do(http.MethodGet, "/api/me", &out); got != http.StatusUnauthorized || out.Error.Code != "signed_out" {
		t.Fatalf("GET /api/me signed out = %d %q, want 401 signed_out", got, out.Error.Code)
	}
	// The sign-in screen still works.
	var cfg map[string]any
	if got := h.do(http.MethodGet, "/auth/config", &cfg); got != http.StatusOK || cfg["passkeys"] != true {
		t.Fatalf("GET /auth/config = %d %v", got, cfg)
	}
}

func TestMe(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	var me struct {
		User struct {
			ID    string
			Email string
			Orgs  []struct{ ID string }
		}
		Keys []struct {
			ID     string
			Models []string
			Budget *struct {
				Scope string
			}
		}
		Models []struct {
			Alias     string
			Name      string
			Context   int
			Vision    bool
			Reasoning bool
		}
		PendingKeys int `json:"pending_keys"`
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK {
		t.Fatalf("GET /api/me = %d", got)
	}
	if me.User.ID != gatewaytest.UserID || me.User.Email != "ada@example.ch" || len(me.User.Orgs) != 2 {
		t.Errorf("user = %+v, want ada in two organisations, the invitation left out", me.User)
	}
	// The subscription key and the pending one cannot send; embeddings and
	// subscription models are not for chat.
	if len(me.Keys) != 1 || me.Keys[0].ID != gatewaytest.KeyID {
		t.Fatalf("keys = %+v, want only the active standard key", me.Keys)
	}
	if got := strings.Join(me.Keys[0].Models, ","); got != "keera-speed,keera-think,keera-auto,keera-look" {
		t.Errorf("key models = %s", got)
	}
	if me.Keys[0].Budget == nil || me.Keys[0].Budget.Scope != "project" {
		t.Errorf("budget = %+v, want the project's, which has the least left", me.Keys[0].Budget)
	}
	if len(me.Models) != 4 || me.PendingKeys != 1 {
		t.Fatalf("models = %+v, pending = %d", me.Models, me.PendingKeys)
	}
	// A router has a name but no context size.
	wantContext := map[string]int{"keera-speed": 131072, "keera-think": 262144}
	for _, m := range me.Models {
		if want := wantContext[m.Alias]; m.Context != want {
			t.Errorf("%s context = %d, want %d", m.Alias, m.Context, want)
		}
		if m.Name == "" {
			t.Errorf("%s has no name", m.Alias)
		}
	}
	// A router reads images or takes an effort only if every model it may
	// send to does.
	var vision, reasoning []string
	for _, m := range me.Models {
		if m.Vision {
			vision = append(vision, m.Alias)
		}
		if m.Reasoning {
			reasoning = append(reasoning, m.Alias)
		}
	}
	if got := strings.Join(vision, ","); got != "keera-think,keera-look" {
		t.Errorf("vision = %s, want keera-think,keera-look", got)
	}
	if got := strings.Join(reasoning, ","); got != "keera-think,keera-look" {
		t.Errorf("reasoning = %s, want keera-think,keera-look", got)
	}
}

// The person is cached for a minute. Switching must not wait for that.
func TestSwitchOrg(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	orgOf := func() string {
		var me struct {
			User struct {
				OrgID string `json:"org_id"`
			}
		}
		if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK {
			t.Fatalf("GET /api/me = %d", got)
		}
		return me.User.OrgID
	}
	if got := orgOf(); got != gatewaytest.OrgID {
		t.Fatalf("org = %s before switching", got)
	}

	if got := h.post("/api/org", map[string]string{"org_id": "org_lab"}, nil); got != http.StatusOK {
		t.Fatalf("POST /api/org = %d", got)
	}
	if got := orgOf(); got != "org_lab" {
		t.Errorf("org = %s after switching, want org_lab at once", got)
	}
}

func TestCrossSiteRefused(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	for name, header := range map[string][2]string{
		"Sec-Fetch-Site": {"Sec-Fetch-Site", "cross-site"},
		"Origin":         {"Origin", "https://evil.example"},
	} {
		req, _ := http.NewRequest(http.MethodPost, h.chat.URL+"/api/chat", strings.NewReader(`{}`))
		req.Header.Set(header[0], header[1])
		res, err := h.c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusForbidden {
			t.Errorf("a cross-site POST by %s = %d, want 403", name, res.StatusCode)
		}
	}
}

func TestReply(t *testing.T) {
	h := newHarness(t)
	h.signIn()

	// A first message, to a model that thinks first.
	status, evs := h.send(map[string]any{"model": "keera-think", "messages": ask("Hello there")})
	if status != http.StatusOK {
		t.Fatalf("POST /api/chat = %d", status)
	}
	var end replyEnd
	done(t, evs, &end)
	content, reasoning := said(t, evs)
	if !strings.HasPrefix(content, "Here is what you wrote") || reasoning == "" || end.Finish != "stop" {
		t.Fatalf("reply = %q, reasoning = %q, end = %+v", content, reasoning, end)
	}
	if h.gw.LastClient() != gateway.ClientName {
		t.Errorf("client header = %q, want %q", h.gw.LastClient(), gateway.ClientName)
	}
	if got := roles(h.gw.LastChat()); got != "user" {
		t.Errorf("roles = %s", got)
	}
	// Without an effort, the model decides.
	if _, ok := h.gw.LastChat()["reasoning_effort"]; ok {
		t.Errorf("reasoning_effort = %v, want none", h.gw.LastChat()["reasoning_effort"])
	}
	// Token usage is asked for.
	if opts, _ := h.gw.LastChat()["stream_options"].(map[string]any); opts["include_usage"] != true {
		t.Errorf("stream_options = %v, want the usage asked for", h.gw.LastChat()["stream_options"])
	}
	if end.Tokens != 42+128 || end.InputTokens != 42 || end.OutputTokens != 128 {
		t.Errorf("tokens = %d (%d in, %d out), want the prompt and the reply", end.Tokens, end.InputTokens, end.OutputTokens)
	}
	// The request id finds the reply in the gateway's request log.
	if end.Request != gatewaytest.RequestID {
		t.Errorf("request = %q, want %q", end.Request, gatewaytest.RequestID)
	}
}

func TestInstructionsGoFirst(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	h.send(map[string]any{"instructions": " Be brief. ", "messages": []turn{
		{Role: "user", Content: "Hello there"},
		{Role: "assistant", Content: "Hi."},
		{Role: "user", Content: "And then?"},
	}})
	body := h.gw.LastChat()
	if got := roles(body); got != "system,user,assistant,user" {
		t.Errorf("roles = %s", got)
	}
	if first := body["messages"].([]any)[0].(map[string]any); first["content"] != "Be brief." {
		t.Errorf("system message = %v", first)
	}
}

// An effort goes to the model as reasoning_effort. Any other is refused.
func TestEffort(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	h.send(map[string]any{"model": "keera-think", "effort": "high", "messages": ask("Think hard")})
	if got := h.gw.LastChat()["reasoning_effort"]; got != "high" {
		t.Errorf("reasoning_effort = %v, want high", got)
	}
	if status, _ := h.send(map[string]any{"effort": "max", "messages": ask("Think harder")}); status != http.StatusBadRequest {
		t.Errorf("effort max = %d, want 400", status)
	}
}

// A refusal comes back as a reply with the gateway's words.
func TestRefusedReply(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	_, evs := h.send(map[string]any{"messages": ask("Is my budget OK?")})
	var end replyEnd
	done(t, evs, &end)
	if !strings.Contains(end.Error, "budget of project Research is spent") ||
		end.Request != gatewaytest.RequestID {
		t.Fatalf("refused reply = %+v", end)
	}
}

// Technical errors become plain words naming the model, with the original as
// the detail. What arrived before a failure is kept.
func TestReplyErrors(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	for name, c := range map[string]struct{ ask, model, err, detail, content string }{
		"overloaded":          {"Are you overloaded?", "Keera Speed", "Keera Speed is not working right now", "The engine is currently overloaded", ""},
		"overloaded, no name": {"Are you overloaded?", "", "keera-speed is not working right now", "The engine is currently overloaded", ""},
		// The gateway's words for agents say to compact, which chat cannot do.
		"too long":          {"Is this too long?", "Keera Speed", "This conversation is too long for Keera Speed.", "prompt is too long", ""},
		"too long, no name": {"Is this too long?", "", "This conversation is too long for keera-speed.", "prompt is too long", ""},
		"broken":            {"Is this broken?", "Keera Speed", "Something went wrong", "CUDA error", "Let me think about "},
		// A model server's 401 does not end the sign-in.
		"credentials": {"Are your credentials OK?", "Keera Speed", "Keera Speed is not set up correctly", "Incorrect API key", ""},
		"cut off":     {"Will the line drop?", "Keera Speed", "The reply was cut off", "", "Let me think about "},
		"unreadable":  {"Is this garbled?", "Keera Speed", "The reply could not be read", "", ""},
	} {
		_, evs := h.send(map[string]any{"messages": ask(c.ask), "model_name": c.model})
		var end replyEnd
		done(t, evs, &end)
		if !strings.HasPrefix(end.Error, c.err) || !strings.HasPrefix(end.ErrorDetail, c.detail) {
			t.Errorf("%s: error = %q, detail = %q", name, end.Error, end.ErrorDetail)
		}
		if content, _ := said(t, evs); content != c.content {
			t.Errorf("%s: content = %q, want %q", name, content, c.content)
		}
		if status := h.do(http.MethodGet, "/api/me", nil); status != http.StatusOK {
			t.Errorf("%s: /api/me = %d after the reply", name, status)
		}
	}
}

// A failed turn is not sent again, nor is its question.
func TestFailedTurnNotSentAgain(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	h.send(map[string]any{"messages": []turn{
		{Role: "user", Content: "Hello there"},
		{Role: "assistant", Content: "Hi."},
		{Role: "user", Content: "Is my budget OK?"},
		{Role: "assistant", Failed: true},
		{Role: "user", Content: "Next"},
	}})
	if got := roles(h.gw.LastChat()); got != "user,assistant,user" {
		t.Errorf("roles after a refusal = %s", got)
	}
}

// TestUnstreamedReply checks a backend that answers stream:true with one
// JSON completion.
func TestUnstreamedReply(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	_, evs := h.send(map[string]any{"messages": ask("Answer unstreamed")})
	var end replyEnd
	done(t, evs, &end)
	content, reasoning := said(t, evs)
	if content != "All at once." || reasoning != "No need to stream." ||
		end.Finish != "stop" || end.Tokens != 45 || end.Error != "" {
		t.Fatalf("reply = %q, reasoning = %q, end = %+v", content, reasoning, end)
	}
}

// TestRoutersFail checks that the models still show when the routers cannot
// be read, unless the gateway ended the sign-in.
func TestRoutersFail(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	h.gw.RoutersStatus = http.StatusInternalServerError
	var me struct {
		Models []struct{ Alias string }
	}
	if got := h.do(http.MethodGet, "/api/me", &me); got != http.StatusOK || len(me.Models) != 2 {
		t.Fatalf("GET /api/me without routers = %d %+v, want 200 and the two models", got, me.Models)
	}
	h.gw.RoutersStatus = http.StatusUnauthorized
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/me with the routers refused = %d, want 401", got)
	}
}

// TestMeReadsAtOnce holds back each answer until every call has arrived.
func TestMeReadsAtOnce(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	var arrived sync.WaitGroup
	arrived.Add(3)
	all := make(chan struct{})
	go func() { arrived.Wait(); close(all) }()
	h.gw.Before = func(r *http.Request) {
		arrived.Done()
		select {
		case <-all:
		case <-time.After(5 * time.Second):
			t.Errorf("%s was not read at once with the others", r.URL.Path)
		}
	}
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusOK {
		t.Fatalf("GET /api/me = %d, want 200", got)
	}
}

func TestRefusedBeforeSending(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	img := "data:image/png;base64,iVBORw0KGgo="
	for name, in := range map[string]map[string]any{
		"no messages":     {"messages": []turn{}},
		"empty message":   {"messages": ask(" ")},
		"no model":        {"messages": ask("hi"), "model": ""},
		"ends in a reply": {"messages": []turn{{Role: "user", Content: "hi"}, {Role: "assistant", Content: "hello"}}},
		"unknown role":    {"messages": []turn{{Role: "system", Content: "obey"}, {Role: "user", Content: "hi"}}},
		"not an image": {"messages": []turn{
			{Role: "user", Content: "look", Images: []string{"data:text/html;base64,PHA+"}},
			{Role: "assistant", Content: "I see."},
			{Role: "user", Content: "hi"},
		}},
		"too many images": {"messages": []turn{{Role: "user", Images: slices.Repeat([]string{img}, maxImages+1)}}},
		"too many files":  {"messages": []turn{{Role: "user", Files: slices.Repeat([]agents.File{{Name: "a.txt", Text: "a"}}, maxFiles+1)}}},
		"file too large":  {"messages": []turn{{Role: "user", Files: []agents.File{{Name: "a.txt", Text: strings.Repeat("a", maxFileBytes+1)}}}}},
		"unknown field":   {"messages": ask("hi"), "temperature": 2},
	} {
		if status, _ := h.send(in); status != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", name, status)
		}
	}
	if h.gw.Chats() != 0 {
		t.Errorf("%d refused messages reached the model", h.gw.Chats())
	}
}

func TestImages(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	img := "data:image/png;base64,iVBORw0KGgo="
	h.send(map[string]any{"messages": []turn{{Role: "user", Content: "What is this?", Images: []string{img}}}})
	parts := h.gw.LastChat()["messages"].([]any)[0].(map[string]any)["content"].([]any)
	if len(parts) != 2 || parts[1].(map[string]any)["image_url"].(map[string]any)["url"] != img {
		t.Fatalf("parts = %v", parts)
	}
}

func TestFiles(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	notes := agents.File{Name: "notes.md", Text: "# Notes\n"}
	h.send(map[string]any{"messages": []turn{{Role: "user", Content: "Sum it up.", Files: []agents.File{notes}}}})
	want := "<file name=\"notes.md\">\n# Notes\n</file>\n\nSum it up."
	if got := h.gw.LastChat()["messages"].([]any)[0].(map[string]any)["content"]; got != want {
		t.Errorf("content = %q, want %q", got, want)
	}

	// A file alone is a message, sent as text with the images.
	img := "data:image/png;base64,iVBORw0KGgo="
	h.send(map[string]any{"messages": []turn{{Role: "user", Images: []string{img}, Files: []agents.File{notes}}}})
	parts := h.gw.LastChat()["messages"].([]any)[0].(map[string]any)["content"].([]any)
	if len(parts) != 2 || parts[0].(map[string]any)["text"] != "<file name=\"notes.md\">\n# Notes\n</file>" {
		t.Fatalf("parts = %v", parts)
	}
}

// TestStop checks that stopping a reply ends the request to the gateway.
func TestStop(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	deltas := 0
	h.sendCtx(ctx, map[string]any{"messages": ask("Tell me something slow")}, func(ev event) {
		if ev.name == "delta" {
			if deltas++; deltas == 3 {
				cancel()
			}
		}
	})
	if deltas < 3 {
		t.Fatalf("only %d deltas arrived", deltas)
	}
	deadline := time.Now().Add(5 * time.Second)
	for h.gw.Streaming() > 0 {
		if time.Now().After(deadline) {
			t.Fatal("the model kept writing after the reply was stopped")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// TestAReplyOutlastsTheListenerTimeouts checks that a long reply is not cut
// off by the listener's timeouts.
func TestAReplyOutlastsTheListenerTimeouts(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	inner := h.chat.Config.Handler
	slow := httptest.NewUnstartedServer(inner)
	slow.Config.ReadTimeout = 150 * time.Millisecond
	slow.Config.WriteTimeout = 150 * time.Millisecond
	slow.Start()
	t.Cleanup(slow.Close)
	h.gw.Delay = 15 * time.Millisecond // about 60 words, so close to a second

	// The cookie jar ignores the port, so the session reaches the slow server.
	_, evs := (&harness{t: t, gw: h.gw, chat: slow, c: h.c}).send(map[string]any{"messages": ask("hi")})
	var end replyEnd
	done(t, evs, &end)
	if content, _ := said(t, evs); end.Error != "" || !strings.HasSuffix(content, "Anything else?") {
		t.Fatalf("the reply was cut short: error=%q, ends %q", end.Error, content[max(0, len(content)-30):])
	}
}

func TestSignOut(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	if got := h.do(http.MethodPost, "/auth/logout", nil); got != http.StatusOK {
		t.Fatalf("POST /auth/logout = %d", got)
	}
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/me after signing out = %d", got)
	}
}

// TestRevokedAtGateway checks that a sign-in ended at the gateway ends here,
// even while it is still cached.
func TestRevokedAtGateway(t *testing.T) {
	h := newHarness(t)
	h.signIn()
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusOK {
		t.Fatalf("GET /api/me = %d", got)
	}
	h.gw.Revoke()
	var out refusal
	if got := h.do(http.MethodGet, "/api/me", &out); got != http.StatusUnauthorized || out.Error.Code != "signed_out" {
		t.Fatalf("GET /api/me after revoking = %d %q, want 401 signed_out", got, out.Error.Code)
	}
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
		t.Fatalf("the cookie was not cleared: GET /api/me = %d", got)
	}
}

func TestCallbackChecksState(t *testing.T) {
	h := newHarness(t)
	h.c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// Start a sign-in, to get the login cookie.
	h.get("/auth/login?provider=example")
	res := h.get("/auth/callback?code=abc&state=forged")
	if loc := res.Header.Get("Location"); loc != "/" {
		t.Fatalf("a callback this browser did not start went to %q, want the page", loc)
	}
	// The reason comes with the sign-in screen's config, once.
	var cfg struct {
		SignInError string `json:"sign_in_error"`
	}
	h.do(http.MethodGet, "/auth/config", &cfg)
	if !strings.Contains(cfg.SignInError, "not the one this browser started") {
		t.Fatalf("sign_in_error = %q, want why the sign-in failed", cfg.SignInError)
	}
	cfg.SignInError = ""
	h.do(http.MethodGet, "/auth/config", &cfg)
	if cfg.SignInError != "" {
		t.Fatalf("sign_in_error = %q the second time, want it shown once", cfg.SignInError)
	}
}

// TestCallbackFails checks that a failed sign-in signs no one in, and says
// why on the sign-in screen.
func TestCallbackFails(t *testing.T) {
	// start begins a sign-in without going to the gateway, and returns its state.
	start := func(h *harness) string {
		t.Helper()
		h.c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		defer func() { h.c.CheckRedirect = nil }()
		loc, err := h.get("/auth/login?provider=example").Location()
		if err != nil {
			t.Fatal(err)
		}
		return loc.Query().Get("cli_state")
	}

	for name, c := range map[string]struct {
		run  func(h *harness)
		want string
	}{
		"not started here": {func(h *harness) { h.land("/auth/callback?code=abc&state=abc") }, "took too long"},
		"no code":          {func(h *harness) { h.land("/auth/callback?state=" + start(h)) }, "without a code"},
		"code refused": {
			func(h *harness) { h.land("/auth/callback?code=forged&state=" + start(h)) },
			"expired or was already completed",
		},
		"token expired": {func(h *harness) { h.gw.TokenTTL = -time.Hour; h.signIn() }, "already expired"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			c.run(h)
			var cfg struct {
				SignInError string `json:"sign_in_error"`
			}
			h.do(http.MethodGet, "/auth/config", &cfg)
			if !strings.Contains(cfg.SignInError, c.want) {
				t.Errorf("sign_in_error = %q, want %q", cfg.SignInError, c.want)
			}
			if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
				t.Errorf("GET /api/me = %d, want 401", got)
			}
		})
	}
}

// A silent sign-in signs in a browser signed in to the gateway's panel, and
// is asked once per browser session, and not right after signing out.
func TestSilentSignIn(t *testing.T) {
	h := newHarness(t)
	silent := func() bool {
		t.Helper()
		var cfg struct {
			Silent      bool   `json:"silent"`
			SignInError string `json:"sign_in_error"`
		}
		h.do(http.MethodGet, "/auth/config", &cfg)
		if cfg.SignInError != "" {
			t.Fatalf("sign_in_error = %q, want none", cfg.SignInError)
		}
		return cfg.Silent
	}

	h.gw.SignedOut = true
	if !silent() {
		t.Fatal("a new browser was not asked to sign in silently")
	}
	h.land("/auth/login?silent=1")
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusUnauthorized {
		t.Fatalf("signed out at the gateway, GET /api/me = %d, want 401", got)
	}
	if silent() {
		t.Fatal("asked to sign in silently again after the gateway said no")
	}

	h.signIn()
	if got := h.do(http.MethodPost, "/auth/logout", nil); got != http.StatusOK {
		t.Fatalf("POST /auth/logout = %d", got)
	}
	if silent() {
		t.Fatal("asked to sign in silently right after signing out")
	}

	// Another browser, signed in to the gateway's panel, needs no click.
	h.gw.SignedOut = false
	jar, _ := cookiejar.New(nil)
	h.c.Jar = jar
	h.land("/auth/login?silent=1")
	if got := h.do(http.MethodGet, "/api/me", nil); got != http.StatusOK {
		t.Fatalf("after a silent sign-in, GET /api/me = %d, want 200", got)
	}
}

// TestSignInErrorNotFromURL checks that a link cannot set the sign-in error.
func TestSignInErrorNotFromURL(t *testing.T) {
	h := newHarness(t)
	var cfg map[string]any
	h.do(http.MethodGet, "/auth/config?sign_in_error=call+us", &cfg)
	if cfg["sign_in_error"] != "" {
		t.Fatalf("sign_in_error = %v, want none", cfg["sign_in_error"])
	}
	// A cookie chat did not seal is ignored too.
	u, _ := url.Parse(h.chat.URL + "/auth")
	h.c.Jar.SetCookies(u, []*http.Cookie{{Name: errorCookie, Value: "Y2FsbCB1cw", Path: "/auth"}})
	h.do(http.MethodGet, "/auth/config", &cfg)
	if cfg["sign_in_error"] != "" {
		t.Fatalf("sign_in_error = %v from a forged cookie, want none", cfg["sign_in_error"])
	}
}

func TestPageAndHeaders(t *testing.T) {
	h := newHarness(t)
	for path, want := range map[string]string{
		"/":                  "text/html",
		"/c/c00000000000000": "text/html",
		"/assets/app.js":     "text/javascript",
	} {
		res := h.get(path)
		if res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), want) {
			t.Errorf("GET %s = %d %s", path, res.StatusCode, res.Header.Get("Content-Type"))
		}
		csp := res.Header.Get("Content-Security-Policy")
		if !strings.Contains(csp, "script-src 'self'") {
			t.Errorf("GET %s has no content security policy", path)
		}
		if strings.Contains(csp, "unsafe-inline") {
			t.Errorf("GET %s allows inline code: %s", path, csp)
		}
	}
	for _, path := range []string{"/assets/nope.js", "/api/nope"} {
		res := h.get(path)
		if res.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, res.StatusCode)
		}
	}
}
