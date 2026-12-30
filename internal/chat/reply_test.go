package chat

import (
	"encoding/json"
	"os"
	"slices"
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

// TestLimits checks the limits against the file limits.test.js reads too, so
// the page and the server agree.
func TestLimits(t *testing.T) {
	raw, err := os.ReadFile("testdata/limits.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct {
		ImageTypes   []string `json:"image_types"`
		MaxImages    int      `json:"max_images"`
		MaxFiles     int      `json:"max_files"`
		MaxFileBytes int      `json:"max_file_bytes"`
	}
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	var prefixes []string
	for _, typ := range want.ImageTypes {
		prefixes = append(prefixes, "data:"+typ+";base64,")
	}
	if !slices.Equal(imagePrefixes, prefixes) {
		t.Errorf("imagePrefixes = %q, want %q", imagePrefixes, prefixes)
	}
	if maxImages != want.MaxImages || maxFiles != want.MaxFiles || maxFileBytes != want.MaxFileBytes {
		t.Errorf("maxImages, maxFiles, maxFileBytes = %d, %d, %d; want %d, %d, %d",
			maxImages, maxFiles, maxFileBytes, want.MaxImages, want.MaxFiles, want.MaxFileBytes)
	}
}
