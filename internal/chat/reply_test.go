package chat

import (
	"strings"
	"testing"
)

func TestReadEvents(t *testing.T) {
	stream := "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n" +
		": a comment\n\n" +
		"data: not json\n\n" +
		"data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"r\"},\"finish_reason\":\"stop\"}]}\r\n\r\n" +
		"data: [DONE]\n\n" +
		"data: {\"choices\":[{\"delta\":{\"content\":\"after done\"}}]}\n\n"
	var got []chunk
	if err := readEvents(strings.NewReader(stream), func(c chunk) bool {
		got = append(got, c)
		return true
	}); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Choices[0].Delta.Content != "Hi" ||
		got[1].Choices[0].Delta.ReasoningContent != "r" || got[1].Choices[0].Finish != "stop" {
		t.Fatalf("chunks = %+v", got)
	}
}

// TestFinish checks that thinking in the content joins the reasoning field.
func TestFinish(t *testing.T) {
	for _, c := range []struct{ content, reasoning, answer, thought string }{
		{"The answer", "", "The answer", ""},
		{"The answer", "hmm", "The answer", "hmm"},
		{"<think>hmm</think>The answer", "", "The answer", "hmm"},
		{"<think>and so</think>The answer", "hmm", "The answer", "hmm\n\nand so"},
	} {
		answer, thought := finish(c.content, c.reasoning)
		if answer != c.answer || thought != c.thought {
			t.Errorf("finish(%q, %q) = %q, %q; want %q, %q",
				c.content, c.reasoning, answer, thought, c.answer, c.thought)
		}
	}
}
