package chat

import (
	"context"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/bespinian/keera-chat/internal/agents"
	"github.com/bespinian/keera-chat/internal/gateway"
)

type orgOut struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type userOut struct {
	// ID and OrgID keep each person's conversations apart in a shared browser.
	ID      string   `json:"id"`
	Email   string   `json:"email"`
	Name    string   `json:"name"`
	Role    string   `json:"role"`
	OrgID   string   `json:"org_id"`
	OrgName string   `json:"org_name"`
	Orgs    []orgOut `json:"orgs"`
}

// modelOut is a model the person may chat with.
type modelOut struct {
	Alias       string `json:"alias"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	// Router picks a model per message.
	Router bool `json:"router,omitempty"`
	// Context is the model's context size in tokens. Routers have none.
	Context int `json:"context,omitempty"`
	// Vision says it reads images. A router does if every model it may send
	// to does. Without it, PDFs are sent as text and images not at all.
	Vision bool `json:"vision,omitempty"`
	// Reasoning says it takes a reasoning effort. A router does if every
	// model it may send to does.
	Reasoning bool `json:"reasoning,omitempty"`
}

// keyOut is a key chat can send with. It never holds the secret.
type keyOut struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Project string   `json:"project,omitempty"`
	Models  []string `json:"models"`
	Budget  *budget  `json:"budget,omitempty"`
}

// budget is the limit closest to running out, so a person sees it coming.
type budget struct {
	Scope        string    `json:"scope"`
	Name         string    `json:"name,omitempty"`
	BudgetMicros int64     `json:"budget_micros"`
	SpendMicros  int64     `json:"spend_micros"`
	Period       string    `json:"period,omitempty"`
	ResetsAt     time.Time `json:"resets_at,omitzero"`
}

// me returns the person, their keys and the models they may use.
func (s *Server) me(w http.ResponseWriter, r *http.Request, c *caller) {
	o, err := s.offers(r, c)
	if err != nil {
		s.gatewayFailed(w, r, err)
		return
	}
	targets := chatTargets(o.models, o.routers)
	keys, pending, inactive := usableKeys(o.keys, targets)
	// Only the models some key can reach, in the gateway's order.
	usable := []modelOut{}
	for _, m := range targets {
		if slices.ContainsFunc(keys, func(k keyOut) bool { return slices.Contains(k.Models, m.Alias) }) {
			usable = append(usable, m)
		}
	}

	user := userOut{
		ID: c.me.UserID, Email: c.me.Email, Name: c.me.Name, Role: c.me.Role,
		OrgID: c.me.OrgID, OrgName: c.me.OrgName, Orgs: []orgOut{},
	}
	for _, o := range c.me.Orgs {
		// An invitation is accepted in the gateway, not here.
		if !o.Invited {
			user.Orgs = append(user.Orgs, orgOut{ID: o.ID, Name: o.Name})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"user":          user,
		"gateway_url":   s.opts.GatewayURL,
		"keys":          keys,
		"models":        usable,
		"pending_keys":  pending,
		"inactive_keys": inactive,
		"agents":        o.agents,
		// Where the panel shows an agent's work in full.
		"agents_url": c.me.AgentsURL,
	})
}

// offered is what a person may use, as its services list it.
type offered struct {
	keys    []gateway.Key
	models  []gateway.Model
	routers []gateway.Router
	agents  []agents.Agent
}

// offers reads all of it at once, so the page waits only for the slowest
// call. The first failure that matters ends the others.
func (s *Server) offers(r *http.Request, c *caller) (offered, error) {
	ctx, fail := context.WithCancelCause(r.Context())
	defer fail(nil)
	var o offered
	var wg sync.WaitGroup
	wg.Go(func() {
		access, err := s.gw.Access(ctx, c.token)
		if err != nil {
			fail(err)
		}
		o.keys = access.Keys
	})
	wg.Go(func() {
		var err error
		if o.models, err = s.gw.Models(ctx, c.token, c.me.OrgID); err != nil {
			fail(err)
		}
	})
	wg.Go(func() {
		var err error
		o.routers, err = s.gw.Routers(ctx, c.token, c.me.OrgID)
		switch {
		case gateway.IsUnauthorized(err):
			fail(err)
		case err != nil && ctx.Err() == nil:
			// The models still work without them.
			s.log.Warn("reading the routers failed", "path", r.URL.Path, "error", err)
		}
	})
	wg.Go(func() { o.agents = s.offeredAgents(ctx, r.URL.Path, c) })
	wg.Wait()
	return o, context.Cause(ctx)
}

// chatTargets lists enabled chat models, then routers. Subscription models
// are left out: only Claude Code can use them.
func chatTargets(models []gateway.Model, routers []gateway.Router) []modelOut {
	out := []modelOut{}
	vision, reasoning := map[string]bool{}, map[string]bool{}
	for _, m := range models {
		vision[m.Alias] = m.Can(gateway.Vision)
		// Unlike vision, unknown means no: a backend may refuse the field.
		reasoning[m.Alias] = slices.Contains(m.Capabilities, gateway.Reasoning)
		if m.Enabled && m.Kind == "chat" && !m.Subscription {
			out = append(out, modelOut{
				Alias: m.Alias, Name: m.DisplayName,
				Description: m.Description, Context: m.MaxContext,
				Vision: vision[m.Alias], Reasoning: reasoning[m.Alias],
			})
		}
	}
	for _, rt := range routers {
		reaches := rt.Reaches()
		every := func(can map[string]bool) bool {
			return len(reaches) > 0 && !slices.ContainsFunc(reaches, func(a string) bool { return !can[a] })
		}
		out = append(out, modelOut{
			Alias: rt.Alias, Name: rt.DisplayName,
			Description: rt.Description, Router: true,
			Vision: every(vision), Reasoning: every(reasoning),
		})
	}
	return out
}

// usableKeys returns the active keys with their models, and counts the
// pending and inactive ones. Subscription keys only work from Claude Code.
func usableKeys(all []gateway.Key, targets []modelOut) (keys []keyOut, pending, inactive int) {
	keys = []keyOut{}
	for _, k := range all {
		if k.Kind == "subscription" {
			continue
		}
		switch k.State {
		case "active":
		case "pending":
			pending++
			continue
		default:
			inactive++
			continue
		}
		out := keyOut{
			ID: k.ID, Name: k.Name, Project: k.ProjectName, Models: []string{},
			Budget: tightest(k.Scopes),
		}
		if out.Name == "" {
			out.Name = k.Prefix
		}
		for _, m := range targets {
			if slices.Contains(k.AllowedModels, m.Alias) {
				out.Models = append(out.Models, m.Alias)
			}
		}
		keys = append(keys, out)
	}
	return keys, pending, inactive
}

// tightest is the budget with the least left, as a share of its size.
func tightest(scopes []gateway.Scope) *budget {
	var best *budget
	var bestLeft float64
	for _, sc := range scopes {
		for _, b := range sc.Budgets {
			if b.BudgetMicros <= 0 {
				continue
			}
			left := 1 - float64(b.SpendMicros)/float64(b.BudgetMicros)
			if best == nil || left < bestLeft {
				bestLeft = left
				best = &budget{
					Scope: sc.Type, Name: sc.Name, BudgetMicros: b.BudgetMicros,
					SpendMicros: b.SpendMicros, Period: b.Period, ResetsAt: b.ResetsAt,
				}
			}
		}
	}
	return best
}

func (s *Server) switchOrg(w http.ResponseWriter, r *http.Request, c *caller) {
	var in struct {
		OrgID string `json:"org_id"`
	}
	if !s.readJSON(w, r, &in) {
		return
	}
	if err := s.gw.SwitchOrg(r.Context(), c.token, in.OrgID); err != nil {
		s.gatewayFailed(w, r, err)
		return
	}
	s.forget(c.token)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
