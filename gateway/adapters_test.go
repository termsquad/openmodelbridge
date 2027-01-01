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
		chatToMessages(&out, strings.NewReader(stream), "model", map[string]bool{"read": true}, false)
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

data: {"type":"response.output_item.done","item":{"type":"function_call","id":"i","call_id":"c","name":"read","arguments":"{}","status":"completed"}}

data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","id":"i","call_id":"c","name":"read","arguments":"{}","status":"completed"}]}}

`
	for _, name := range []string{"read", "write"} {
		src := responseReader(strings.NewReader(strings.Replace(stream, `"name":"read","arguments":"{}"`, `"name":"`+name+`","arguments":"{}"`, 1)))
		var out strings.Builder
		chatToMessages(&out, src, "model", map[string]bool{"read": true}, true)
		src.Close()
		if strings.Contains(out.String(), "tool_use") != (name == "read") {
			t.Fatal("incorrect tool delivery")
		}
	}
}

func TestResponsesTokenLimit(t *testing.T) {
	const textDelta = `data: {"type":"response.output_text.delta","delta":"partial"}

`
	const limit = `data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":20,"output_tokens":5,"input_tokens_details":{"cached_tokens":3}}}}

`
	const tool = `data: {"type":"response.output_item.added","item":{"type":"function_call","id":"i","call_id":"c","name":"read","arguments":"{}"}}

`
	for _, slot := range []int{zai, kimi} {
		t.Run(codes[slot], func(t *testing.T) {
			g, _ := sessionFixture(t)
			id := "omb/" + codes[slot] + "/shared"
			if !g.codexStart("s", id) {
				t.Fatal("start")
			}
			for _, tc := range []struct{ name, stream, want string }{
				{"limit", textDelta + "event: response.incomplete\n" + limit, "response.incomplete"},
				{"mismatched-event", textDelta + "event: response.completed\n" + limit, "response.failed"},
				{"reasoning-only", `data: {"type":"response.reasoning_text.delta","delta":"private"}` + "\n\n" + limit, "response.incomplete"},
				{"normal", textDelta + `data: {"type":"response.completed","response":{"status":"completed"}}` + "\n\n", "response.completed"},
				{"truncated", textDelta, "response.failed"},
				{"filter", textDelta + strings.Replace(limit, "max_output_tokens", "content_filter", 1), "response.failed"},
				{"missing-reason", textDelta + strings.Replace(limit, "max_output_tokens", "", 1), "response.failed"},
				{"wrong-status", textDelta + strings.Replace(limit, `"status":"incomplete"`, `"status":"completed"`, 1), "response.failed"},
				{"pending-tool", textDelta + tool + limit, "response.failed"},
				{"closed-tool", textDelta + tool + strings.Replace(tool, ".added", ".done", 1) + limit, "response.failed"},
				{"terminal-tool", textDelta + strings.Replace(limit, `"usage":`, `"output":[{"type":"function_call","status":"incomplete"}],"usage":`, 1), "response.failed"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
						return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(tc.stream))}, nil
					})
					req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{"model":"`+id+`",`+prompt+`,"tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]}`))
					req.Header.Set("Thread-Id", "s")
					req.Header.Set("User-Agent", "fixture-client")
					w := httptest.NewRecorder()
					g.responses(w, req)
					out := w.Body.String()
					if w.Code != 200 || strings.Count(out, "event: "+tc.want+"\n") != 1 || strings.Contains(out, "function_call") || strings.Contains(out, "private") {
						t.Fatal("unexpected stream", out)
					}
					if tc.name == "limit" && !strings.Contains(out, `"delta":"partial"`) {
						t.Fatal("lost partial text", out)
					}
					if tc.want == "response.incomplete" && (!strings.Contains(out, `"reason":"max_output_tokens"`) || !strings.Contains(out, `"cached_tokens":3`) || !strings.Contains(out, `"total_tokens":25`) || strings.Contains(out, "response.failed") || strings.Contains(out, "response.completed")) {
						t.Fatal("missing limit or usage", out)
					}
				})
			}
		})
	}
}

func TestStepFunReasoning(t *testing.T) {
	for _, field := range []string{"reasoning", "reasoning_content"} {
		t.Run(field, func(t *testing.T) {
			g, _ := sessionFixture(t)
			g.Providers[stepfun].Variant = "api"
			id := "omb/step/shared"
			register(t, g, "s", id)
			if !g.codexStart("s", id) {
				t.Fatal("start")
			}
			stream := strings.Replace(chatStream, `"role":"assistant","content":"ok"`, `"role":"assistant","`+field+`":"think","content":"ok"`, 1)
			nonstream := `{"choices":[{"message":{"role":"assistant","` + field + `":"think","content":"ok","tool_calls":[{"id":"call1","type":"function","function":{"name":"read","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`
			g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
				var req obj
				if json.NewDecoder(r.Body).Decode(&req) != nil || r.URL.Path != "/v1/chat/completions" {
					t.Fatal("chat request")
				}
				body, typ := nonstream, "application/json"
				if req["stream"] == true {
					body, typ = stream, "text/event-stream"
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {typ}}, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			for _, mode := range []string{"true", "false"} {
				req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(`{"model":"`+id+`","stream":`+mode+`,"max_tokens":500,"messages":[{"role":"user","content":"hi"}],"tools":[{"name":"read","input_schema":{"type":"object"}}]}`))
				req.Header.Set("X-Claude-Code-Session-Id", "s")
				w := httptest.NewRecorder()
				g.messages(w, req)
				out := w.Body.String()
				if w.Code != 200 || strings.Count(out, `"thinking":"think"`) != 1 || !strings.Contains(out, `"type":"tool_use"`) || !strings.Contains(out, `"text":"ok"`) {
					t.Fatal("reasoning or tool lost", mode, out)
				}
			}
			out := codexRequest(g, id, prompt+`,"tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]`).Body.String()
			if !strings.Contains(out, "response.completed") || !strings.Contains(out, "response.function_call_arguments.delta") || strings.Contains(out, "think") {
				t.Fatal("Codex tool or private reasoning", out)
			}
		})
	}
}

func TestResponsesToolGroup(t *testing.T) {
	const first = `{"type":"function_call","id":"i1","call_id":"c1","name":"read","arguments":"{\"p\":1}","status":"completed"}`
	const second = `{"type":"function_call","id":"i2","call_id":"c2","name":"read","arguments":"{}","status":"completed"}`
	event := func(kind, fields string) string {
		return `data: {"type":"response.` + kind + `",` + fields + " }\n\n"
	}
	add := func(item string) string {
		return event("output_item.added", `"item":`+strings.Replace(item, "completed", "in_progress", 1))
	}
	done := func(item string) string { return event("output_item.done", `"item":`+item) }
	end := func(items string) string {
		return event("completed", `"response":{"status":"completed","output":[`+items+`]}`)
	}
	delta := event("function_call_arguments.delta", `"item_id":"i1","delta":"1}"`)
	argsDone := event("function_call_arguments.done", `"item_id":"i1","arguments":"{\"p\":1}"`)
	start := add(strings.Replace(first, `1}"`, `"`, 1)) + delta
	one := start + argsDone + done(first)
	two := one + add(second) + done(second)
	output := first + "," + second
	indexed := strings.ReplaceAll(one, `"type":"response.`, `"output_index":1,"type":"response.`)
	indexed = strings.ReplaceAll(indexed, `"item_id":"i1"`, `"item_id":"i1","name":"read","call_id":"c1"`)
	limit := event("incomplete", `"response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}`)
	for _, slot := range []int{zai, kimi} {
		t.Run(codes[slot], func(t *testing.T) {
			g, _ := sessionFixture(t)
			id := "omb/" + codes[slot] + "/shared"
			if !g.codexStart("s", id) {
				t.Fatal("start")
			}
			for _, tc := range []struct {
				name, stream string
				want         int
			}{
				{"single", one + end(first), 1},
				{"indexed-after-reasoning", indexed + end(`{"type":"reasoning"},`+first), 1},
				{"wrong-argument-name", start + strings.Replace(argsDone, `"item_id":`, `"name":"write","item_id":`, 1) + done(first) + end(first), 0},
				{"wrong-argument-call", strings.Replace(one, `"item_id":`, `"call_id":"c2","item_id":`, 1) + end(first), 0},
				{"wrong-added-index", strings.Replace(one, `"item":`, `"output_index":1,"item":`, 1) + end(first), 0},
				{"wrong-delta-index", strings.Replace(one, `"delta":`, `"output_index":1,"delta":`, 1) + end(first), 0},
				{"wrong-done-index", strings.Replace(one, `"type":"response.output_item.done"`, `"output_index":1,"type":"response.output_item.done"`, 1) + end(first), 0},
				{"conflicting-index", strings.Replace(indexed, `"output_index":1`, `"output_index":0`, 1) + end(`{"type":"reasoning"},`+first), 0},
				{"wrong-final-index", indexed + end(first), 0},
				{"closed-before-limit", one + limit, 0},
				{"parallel", two + end(`{"type":"reasoning"},`+output), 2},
				{"incomplete-item", one + add(second) + done(strings.Replace(second, "completed", "incomplete", 1)) + end(output), 0},
				{"missing-item-status", one + add(second) + done(strings.Replace(second, `,"status":"completed"`, "", 1)) + end(output), 0},
				{"incomplete-output", two + end(strings.Replace(output, "completed", "incomplete", 1)), 0},
				{"unclosed-item", one + add(second) + end(output), 0},
				{"missing-final-status", two + end(strings.Replace(output, `,"status":"completed"`, "", 1)), 0},
				{"missing-output", one + event("completed", `"response":{"status":"completed"}`), 0},
				{"missing-call", two + end(first), 0},
				{"extra-call", one + end(output), 0},
				{"duplicate-output", two + end(first+","+first), 0},
				{"reordered", two + end(second+","+first), 0},
				{"different-arguments", two + end(strings.Replace(output, "1}", "2}", 1)), 0},
				{"different-name", two + end(strings.Replace(output, "read", "write", 1)), 0},
				{"different-call-id", two + end(strings.Replace(output, "c1", "c3", 1)), 0},
				{"different-item-id", two + end(strings.Replace(output, "i1", "i3", 1)), 0},
				{"duplicate-id-after-close", one + add(first) + done(first) + end(first+","+first), 0},
				{"duplicate-call-id", strings.ReplaceAll(two+end(output), "c2", "c1"), 0},
				{"duplicate-done", one + done(first) + end(first), 0},
				{"duplicate-arguments-done", start + argsDone + argsDone + done(first) + end(first), 0},
				{"delta-after-arguments-done", start + argsDone + delta + done(first) + end(first), 0},
				{"invalid-arguments", strings.ReplaceAll(two+end(output), `"{}"`, `"[]"`), 0},
				{"unknown-tool", strings.ReplaceAll(two+end(output), "read", "write"), 0},
				{"cut-short", two, 0},
			} {
				t.Run(tc.name, func(t *testing.T) {
					g.client.Transport = captureTransport(func(*http.Request) (*http.Response, error) {
						return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(tc.stream))}, nil
					})
					req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{"model":"`+id+`",`+prompt+`,"tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]}`))
					req.Header.Set("Thread-Id", "s")
					req.Header.Set("User-Agent", "fixture-client")
					w := httptest.NewRecorder()
					g.responses(w, req)
					out := w.Body.String()
					if w.Code != 200 || strings.Count(out, "event: response.function_call_arguments.delta") != tc.want ||
						(tc.want == 0 && (!strings.Contains(out, "response.failed") || strings.Contains(out, "function_call") || strings.Contains(out, "response.completed"))) ||
						(tc.want > 0 && (!strings.Contains(out, "response.completed") || strings.Contains(out, "response.failed"))) {
						t.Fatal("unsafe or missing tool delivery", out)
					}
				})
			}
		})
	}
}
