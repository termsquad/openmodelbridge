package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const chatStream = `data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"}}]}

data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call1","type":"function","function":{"name":"read","arguments":"{\"p\":"}}]}}]}

data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}

data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":4}}}

data: [DONE]

`

func TestChatToolsAndUsage(t *testing.T) {
	g, _ := sessionFixture(t)
	id := "omb/omp/" + stencilModel
	g.Providers[stencil].Models = []string{stencilModel}
	register(t, g, "s", id)
	if !g.codexStart("s", id) {
		t.Fatal("codex startup")
	}
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		var body obj
		if json.NewDecoder(r.Body).Decode(&body) != nil || r.URL.Path != "/v1/chat/completions" || body["model"] != stencilModel || body["tools"] == nil || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Fatal("chat request")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(chatStream))}, nil
	})
	w := codexRequest(g, id, prompt+`,"tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]`)
	for _, part := range []string{"response.completed", "response.function_call_arguments.delta", `"input_tokens":12`, `"cached_tokens":4`} {
		if !strings.Contains(w.Body.String(), part) {
			t.Fatal("missing", part)
		}
	}
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(`{"model":"`+id+`","stream":true,"max_tokens":500,"messages":[{"role":"user","content":"hi"}],"tools":[{"name":"read","input_schema":{"type":"object"}}]}`))
	req.Header.Set("X-Claude-Code-Session-Id", "s")
	w = httptest.NewRecorder()
	g.messages(w, req)
	if !strings.Contains(w.Body.String(), "tool_use") || !strings.Contains(w.Body.String(), "message_stop") {
		t.Fatal("claude stream")
	}
}

func TestChatDoesNotReleaseIncompleteTools(t *testing.T) {
	for _, stream := range []string{strings.Split(chatStream, "[DONE]")[0], strings.Replace(chatStream, "call1", "bad id", 1), strings.Replace(chatStream, "1}", "oops", 1)} {
		var out strings.Builder
		chatToMessages(&out, strings.NewReader(stream), "model", map[string]bool{"read": true})
		if strings.Contains(out.String(), "tool_use") || strings.Contains(out.String(), "message_stop") {
			t.Fatal("unsafe tool delivery")
		}
	}
}

func TestCustomURLPolicy(t *testing.T) {
	for _, base := range []string{"http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "https://api.example.org/openai", "http://[::1]:8080/v1"} {
		if !validBase(base) {
			t.Fatal(base)
		}
	}
	for _, base := range []string{"http://api.example.org/v1", "https://10.1.1.1", "https://169.254.169.254", "https://[::ffff:192.168.1.2]", "https://127.0.0.1:19003", "https://a:b@host.example", "https://host.example/a/../b", "https://host.example/v1?key=x", "https://host.example/v1#x", "http://0.0.0.0/v1"} {
		if validBase(base) {
			t.Fatal(base)
		}
	}
}

func TestIncompatibleRequestDoesNotConsumeAdmission(t *testing.T) {
	g, hits := sessionFixture(t)
	id := "omb/kimi/shared"
	register(t, g, "s", id)
	if !g.codexStart("s", id) {
		t.Fatal("start")
	}
	if send(g, "s", id, "") != 400 || codexRequest(g, id, prompt).Code != 400 {
		t.Fatal("accepted missing client identity")
	}
	if *hits != 0 || g.codex["s"].revision != 0 || g.Sessions["s"].Revision != 0 {
		t.Fatal("consumed admission")
	}
}

func TestResponsesToolIdentity(t *testing.T) {
	stream := `data: {"type":"response.output_item.added","item":{"type":"function_call","id":"i","call_id":"c","name":"read","arguments":""}}

data: {"type":"response.function_call_arguments.delta","item_id":"i","delta":"{}"}

data: {"type":"response.output_item.done","item":{"type":"function_call","id":"i","call_id":"c","name":"read","arguments":"{}"}}

data: {"type":"response.completed","response":{"status":"completed"}}

`
	for _, name := range []string{"read", "write"} {
		src := responseReader(strings.NewReader(strings.Replace(stream, `"name":"read","arguments":"{}"`, `"name":"`+name+`","arguments":"{}"`, 1)))
		var out strings.Builder
		chatToMessages(&out, src, "model", map[string]bool{"read": true})
		src.Close()
		if strings.Contains(out.String(), "tool_use") != (name == "read") {
			t.Fatal("incorrect tool delivery")
		}
	}
}
