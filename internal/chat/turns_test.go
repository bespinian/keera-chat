package chat

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestWire(t *testing.T) {
	user := func(s string) turn { return turn{Role: "user", Content: s} }
	ok := func(s string) turn { return turn{Role: "assistant", Content: s} }
	failed := turn{Role: "assistant", Content: "half a reply", Failed: true}
	empty := turn{Role: "assistant"}

	for name, tc := range map[string]struct {
		msgs []turn
		want string
	}{
		"first":              {[]turn{user("a")}, "user:a"},
		"answered":           {[]turn{user("a"), ok("b"), user("c")}, "user:a assistant:b user:c"},
		"refused turn":       {[]turn{user("a"), failed, user("c")}, "user:c"},
		"stopped with none":  {[]turn{user("a"), empty, user("c")}, "user:c"},
		"unanswered message": {[]turn{user("a"), user("c")}, "user:c"},
	} {
		var got []string
		for _, m := range wire("", tc.msgs) {
			got = append(got, m.Role+":"+m.Content.(string))
		}
		if strings.Join(got, " ") != tc.want {
			t.Errorf("%s: %v, want %s", name, got, tc.want)
		}
	}

	if w := wire("Be brief.", []turn{user("a")}); len(w) != 2 || w[0].Role != "system" {
		t.Errorf("instructions: %+v", w)
	}
}

// The page has its own splitThink, tested with the same cases in
// internal/webui/jstest/reply.test.js.
func TestSplitThink(t *testing.T) {
	raw, err := os.ReadFile("testdata/splitthink.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ In, Answer, Thought string }
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, tc := range cases {
		answer, thought := splitThink(tc.In)
		if answer != tc.Answer || thought != tc.Thought {
			t.Errorf("splitThink(%q) = %q, %q; want %q, %q", tc.In, answer, thought, tc.Answer, tc.Thought)
		}
	}
}
