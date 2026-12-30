package chat

import (
	"cmp"
	"context"
	"net/http"
	"strconv"

	"github.com/bespinian/keera-chat/internal/agents"
)

// agentsBase is where chat reaches Keera Agents for the caller, or "" when
// the gateway has none connected.
func (s *Server) agentsBase(c *caller) string {
	if c.me.AgentsURL == "" {
		return ""
	}
	return cmp.Or(s.opts.AgentsInternalURL, c.me.AgentsURL)
}

// withAgents passes next the caller's Keera Agents address, or answers 404
// when the gateway has none connected.
func (s *Server) withAgents(next func(http.ResponseWriter, *http.Request, *caller, string)) handler {
	return func(w http.ResponseWriter, r *http.Request, c *caller) {
		base := s.agentsBase(c)
		if base == "" {
			writeError(w, http.StatusNotFound, "no_agents", "Keera Agents is not connected to this Keera Gateway.")
			return
		}
		next(w, r, c, base)
	}
}

// offeredAgents lists the caller's agents for /api/me. A failure leaves them
// out, so chat with models still works.
func (s *Server) offeredAgents(ctx context.Context, path string, c *caller) []agents.Agent {
	call, cancel := context.WithTimeout(ctx, s.agentsWait)
	defer cancel()
	var list []agents.Agent
	if base := s.agentsBase(c); base != "" {
		var err error
		if list, err = s.agents.Agents(call, base, c.token); err != nil {
			// Not when another call's failure ended this one.
			if ctx.Err() == nil {
				s.log.Warn("reading the agents failed", "path", path, "error", err)
			}
			list = nil
		}
	}
	// An empty list, not null, for the page.
	if list == nil {
		list = []agents.Agent{}
	}
	return list
}

// taskView is a task as the page follows it.
type taskView struct {
	ID     string `json:"id"`
	State  string `json:"state"`
	Done   bool   `json:"done"`
	Result string `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
	// Steps are the tools the agent used since After, in its own short
	// words, such as "shell: go test ./...".
	Steps []string `json:"steps"`
	// After is the cursor for the next read.
	After int64 `json:"after"`
}

func taskOut(t agents.Task, events []agents.Event, after int64) taskView {
	out := taskView{
		ID: t.ID, State: t.State, Done: t.Done(), Result: t.Result, Error: t.Error,
		Steps: []string{}, After: after,
	}
	for _, e := range events {
		if e.Kind == "tool_call" && e.Text != "" {
			out.Steps = append(out.Steps, e.Text)
		}
		out.After = max(out.After, e.ID)
	}
	return out
}

// tellAgent sends a message to an agent and returns its task at once. The
// page then follows it with agentTask, so a reply survives a reload.
func (s *Server) tellAgent(w http.ResponseWriter, r *http.Request, c *caller, base string) {
	var in agents.Message
	if !s.readJSON(w, r, &in) {
		return
	}
	if msg := checkMessage(in.Text, in.Images, in.Files); msg != "" {
		writeError(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	t, err := s.agents.Send(r.Context(), base, c.token, r.PathValue("id"), in)
	if err != nil {
		s.agentsFailed(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, taskOut(t, nil, 0))
}

func (s *Server) agentTask(w http.ResponseWriter, r *http.Request, c *caller, base string) {
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	t, events, err := s.agents.Events(r.Context(), base, c.token, r.PathValue("id"), after)
	if err != nil {
		s.agentsFailed(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, taskOut(t, events, after))
}

func (s *Server) cancelAgentTask(w http.ResponseWriter, r *http.Request, c *caller, base string) {
	t, err := s.agents.Cancel(r.Context(), base, c.token, r.PathValue("id"))
	if err != nil {
		s.agentsFailed(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, taskOut(t, nil, 0))
}
