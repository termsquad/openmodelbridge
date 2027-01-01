package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const prompt = `"stream":true,"input":[{"type":"message","role":"developer","content":[{"type":"input_text","text":"policy"}]},{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}]`

func codexRequest(g *gateway, id, fields string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{"model":"`+id+`",`+fields+`}`))
	r.Header.Set("Thread-Id", "s")
	w := httptest.NewRecorder()
	g.responses(w, r)
	return w
}

func TestCodexPatchHistory(t *testing.T) {
	call := `{"type":"custom_tool_call","name":"apply_patch","call_id":"c","input":"patch"}`
	result := `{"type":"custom_tool_call_output","call_id":"c","output":"ok"}`
	var codeMode responseRequest
	execCall := strings.Replace(call, "apply_patch", "exec", 1)
	if err := json.Unmarshal([]byte("{"+prompt[:len(prompt)-1]+","+execCall+","+result+"]}"), &codeMode); err != nil {
		t.Fatal(err)
	}
	if body, names := codeMode.messages(); body == nil || len(names) != 0 {
		t.Fatal("Code Mode history must stay historical")
	}
	for _, pair := range []string{
		call + "," + result,
		call + "," + strings.Replace(result, "custom_tool_call", "function_call", 1),
		strings.Replace(call, "apply_patch", "other", 1) + "," + result,
		call + "," + result + "," + result,
	} {
		var req responseRequest
		if err := json.Unmarshal([]byte("{"+prompt[:len(prompt)-1]+","+pair+"]}"), &req); err != nil {
			t.Fatal(err)
		}
		body, names := req.messages()
		if pair == call+","+result {
			data, _ := json.Marshal(body)
			if len(names) != 0 || !strings.Contains(string(data), `"input":{"input":"patch"}`) ||
				!strings.Contains(string(data), `"tool_use_id":"c"`) {
				t.Fatal("patch history changed the available tools or lost the result")
			}
		} else if body != nil {
			t.Fatal("unmatched or unknown patch accepted")
		}
	}
}

func TestCodexAdmission(t *testing.T) {
	g, hits := sessionFixture(t)
	register(t, g, "s", cheaperID)
	if codexRequest(g, cheaperID, prompt).Code != 403 {
		t.Fatal("Claude enrollment authorized Codex")
	}
	if !g.codexStart("s", cheaperID) || g.codexStart("s", commandID) {
		t.Fatal("duplicate startup")
	}
	if codexRequest(g, commandID, prompt).Code != 403 {
		t.Fatal("unconfirmed switch")
	}
	for _, extra := range []string{`"previous_response_id":"private"`, `"provider":{}`, `"store":true`} {
		if codexRequest(g, cheaperID, prompt+","+extra).Code != 400 {
			t.Fatal("private or conflicting override")
		}
	}
	for _, input := range []string{
		`{"type":"reasoning","encrypted_content":"opaque"}`,
		`{"type":"function_call_output","call_id":"x","output":"orphan"}`,
		`{"type":"item_reference","id":"other"}`,
		`{"type":"message","role":"user","status":"incomplete","content":[{"type":"input_text","text":"unfinished"}]}`,
	} {
		if codexRequest(g, cheaperID, prompt[:len(prompt)-1]+","+input+"]").Code != 400 {
			t.Fatal("unsafe history")
		}
	}
	g.Providers[cheaper].Disabled = true
	if codexRequest(g, cheaperID, prompt).Code != 403 || *hits != 0 {
		t.Fatal("blocked request dispatched")
	}
}

func TestCodexAndClaudeShareProvider(t *testing.T) {
	g, _ := sessionFixture(t)
	g.keys[commandCode] = ""
	key := "shared-key"
	var sessions []string
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer "+key || r.Header.Get("X-Api-Key") != "" {
			t.Fatal("wrong provider credential")
		}
		mime := "application/json"
		body := `{"data":[{"id":"shared","supported_endpoints":["/messages"]}]}`
		if r.Method == "POST" {
			id := r.Header.Get("CommandCode-Session-Id")
			sessions = append(sessions, id)
			body = "{}"
			if id == "codex-s" {
				mime, body = "text/event-stream", textStream
			}
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {mime}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	control := func(op, value string) {
		t.Helper()
		b, _ := json.Marshal(action{Op: op, Slot: commandCode, Key: value})
		w := httptest.NewRecorder()
		g.control(w, httptest.NewRequest("POST", "/control", strings.NewReader(string(b))))
		if w.Code != 200 || strings.Contains(w.Body.String(), key) {
			t.Fatal(op, w.Code)
		}
	}
	both := func(status int) {
		t.Helper()
		if send(g, "s", commandID, "") != status || codexRequest(g, commandID, prompt).Code != status {
			t.Fatal("expected shared provider status", status)
		}
	}
	control("connect", key)
	register(t, g, "s", commandID)
	if !g.codexStart("s", commandID) {
		t.Fatal("Codex registration failed")
	}
	both(200)
	control("disable", "")
	both(403)
	control("enable", "")
	both(200)
	key = "rotated-key"
	control("connect", key)
	both(200)
	control("disconnect", "")
	both(403)
	if g.keys[commandCode] != "" || strings.Join(sessions, ",") != "s,codex-s,s,codex-s,s,codex-s" {
		t.Fatal("unexpected session affinity, inference count or retained key")
	}
}

func TestCodexProviders(t *testing.T) {
	for slot := 1; slot <= fireworks; slot++ {
		g, _ := sessionFixture(t)
		id := "omb/" + codes[slot] + "/shared"
		if !g.codexStart("s", id) {
			t.Fatal("start")
		}
		g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
			var b struct {
				Model, System string
				Messages      []json.RawMessage
				Provider      map[string]bool
			}
			if r.URL.Path != "/v1/messages" || json.NewDecoder(r.Body).Decode(&b) != nil || b.Model != "shared" || b.System != "policy" || len(b.Messages) != 1 {
				t.Fatal("request translation")
			}
			if fallback, set := b.Provider["allow_fallbacks"]; fallback || set != (slot == routerPlus) {
				t.Fatal("unexpected fallback")
			}
			if (r.Header.Get("X-CI-Model-Lock") == "1") != (slot == cheaper) || (r.Header.Get("CommandCode-Session-Id") != "") != (slot == commandCode) {
				t.Fatal("provider headers")
			}
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(textStream))}, nil
		})
		w := codexRequest(g, id, prompt)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "response.output_text.delta") || !strings.Contains(w.Body.String(), "response.completed") {
			t.Fatal("incomplete stream", w.Code)
		}
	}
}

const textStream = `data: {"type":"message_start","message":{"usage":{"input_tokens":3}}}

data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}

data: {"type":"content_block_stop","index":0}

data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}

data: {"type":"message_stop"}

`

func TestCodexCacheUsage(t *testing.T) {
	stream := strings.Replace(textStream, `"input_tokens":3`, `"input_tokens":3,"cache_read_input_tokens":5,"cache_creation_input_tokens":2`, 1)
	w := httptest.NewRecorder()
	respondSSE(w, strings.NewReader(stream), nil)
	for _, field := range []string{`"input_tokens":10`, `"cached_tokens":5`, `"total_tokens":11`} {
		if !strings.Contains(w.Body.String(), field) {
			t.Fatal("missing usage field", field)
		}
	}
}

func TestCodexStreamFailureReasons(t *testing.T) {
	for _, trial := range []struct{ stream, reason string }{
		{strings.Replace(textStream, `"type":"text"`, `"type":"private-block"`, 1), "Unsupported content block"},
		{strings.Replace(textStream, `"type":"text"`, `"type":"tool_use","id":"c","name":"private-tool"`, 1), "Invalid tool call"},
		{strings.Replace(textStream, "end_turn", "private-stop", 1), "Unexpected stop reason"},
		{strings.Split(textStream, "data: {\"type\":\"message_stop\"}")[0], "Incomplete provider stream"},
		{"event: error\ndata: {\"type\":\"error\",\"error\":{\"message\":\"private-error\"}}\n\n", "Provider reported a stream error"},
		{"data: {\"type\":\"error\",\"message\":\"private-error\"}\n\n", "Malformed provider event"},
		{"data: private-json\n\n", "Malformed provider event"},
	} {
		w := httptest.NewRecorder()
		respondSSE(w, strings.NewReader(trial.stream), nil)
		body := w.Body.String()
		if !strings.Contains(body, trial.reason) || !strings.Contains(body, "response.failed") ||
			strings.Contains(body, "private-") || strings.Contains(body, "response.completed") {
			t.Errorf("missing or unsafe failure message for %s", trial.reason)
		}
	}
}

func TestCodexToolRoundTrip(t *testing.T) {
	var input responseRequest
	raw := `{"tools":[{"type":"function","name":"exec_command","parameters":{"type":"object"}}],` + prompt[:len(prompt)-1] +
		`,{"type":"function_call","call_id":"c","name":"exec_command","arguments":"{}"},{"type":"function_call_output","call_id":"c","output":"ok"}]}`
	if json.Unmarshal([]byte(raw), &input) != nil {
		t.Fatal("fixture")
	}
	out, tools := input.messages()
	if out == nil || len(out["messages"].([]obj)) != 3 {
		t.Fatal("tool history")
	}
	stream := strings.NewReplacer(`"type":"text","text":""`, `"type":"tool_use","id":"c","name":"exec_command","input":{}`, `"type":"text_delta","text":"ok"`, `"type":"input_json_delta","partial_json":"{}"`, "end_turn", "tool_use").Replace(textStream)
	start := strings.Index(stream, `data: {"type":"content_block_start"`)
	end := strings.Index(stream, `data: {"type":"message_delta"`)
	duplicate := stream[:end] + strings.ReplaceAll(stream[start:end], `"index":0`, `"index":1`) + stream[end:]
	reused := httptest.NewRecorder()
	respondSSE(reused, strings.NewReader(stream), tools, input.Input...)
	if body := reused.Body.String(); !strings.Contains(body, "response.completed") ||
		strings.Contains(body, `"call_id":"c"`) || !strings.Contains(body, `"call_id":"call_`) {
		t.Fatal("an earlier call ID was reused in the new response")
	}
	for _, s := range []string{stream, strings.Split(stream, "data: {\"type\":\"message_stop\"}")[0], strings.Replace(stream, "exec_command", "unknown", 1), duplicate, strings.Replace(stream, "tool_use\"}", "max_tokens\"}", 1)} {
		w := httptest.NewRecorder()
		respondSSE(w, strings.NewReader(s), tools)
		raw := w.Body.String()
		if s != stream && strings.Contains(raw, "response.output_item.done") {
			t.Fatal("delivered a tool before validating the full stream")
		}
		if strings.Contains(raw, "response.completed") != (s == stream) || strings.Contains(raw, "response.failed") == (s == stream) ||
			(s == stream && !strings.Contains(raw, "response.function_call_arguments.delta")) {
			t.Fatal("bad tool stream")
		}
	}
}

func TestCodexInterleavedCalls(t *testing.T) {
	var input responseRequest
	if json.Unmarshal([]byte("{"+prompt+"}"), &input) != nil {
		t.Fatal("fixture")
	}
	input.Tools = []responseTool{{Type: "function", Name: "test", Parameters: json.RawMessage("{}")}}
	call := func(id string) responseItem {
		return responseItem{Type: "function_call", Name: "test", Arguments: "{}", Call: id}
	}
	result := func(id string) responseItem {
		return responseItem{Type: "function_call_output", Call: id, Output: &id}
	}
	input.Input = append(input.Input, call("a"), call("b"), result("a"), call("c"), result("b"), result("c"))
	if out, _ := input.messages(); out != nil {
		t.Fatal("opened another tool group before all results arrived")
	}
}

func TestCodexResumedDeveloperInstructions(t *testing.T) {
	raw := `{` + prompt[:len(prompt)-1] + `,
		{"type":"message","role":"assistant","content":[{"type":"output_text","text":"prior"}]},
		{"type":"message","role":"developer","content":[{"type":"input_text","text":"updated"}]},
		{"type":"message","role":"user","content":[{"type":"input_text","text":"next"}]}]}`
	var input responseRequest
	if json.Unmarshal([]byte(raw), &input) != nil {
		t.Fatal("fixture")
	}
	out, _ := input.messages()
	if out["system"] != "policy\n\nupdated" || len(out["messages"].([]obj)) != 3 {
		t.Fatal("lost instructions or visible history on resume")
	}
}

func TestCodexSwitch(t *testing.T) {
	g, _ := sessionFixture(t)
	g.codexStart("s", cheaperID)
	a := action{Op: "codex-prepare", Source: "terminal", Session: "s", From: cheaperID, Model: commandID, Requested: commandID}
	if !g.codexControl(a) {
		t.Fatal("prepare")
	}
	a.Op = "codex-selection"
	a.Source = "resume"
	if g.codexControl(a) {
		t.Fatal("resume authorized")
	}
	a.Source = "terminal"
	if g.codexControl(a) {
		t.Fatal("replayed grant")
	}
	a.Op = "codex-prepare"
	if !g.codexControl(a) {
		t.Fatal("prepare")
	}
	a.Op = "codex-selection"
	if !g.codexControl(a) || codexRequest(g, cheaperID, prompt).Code != 403 {
		t.Fatal("switch")
	}
}

func TestCodexLeave(t *testing.T) {
	g, hits := sessionFixture(t)
	if !g.codexStart("s", cheaperID) {
		t.Fatal("startup")
	}
	leave := action{Op: "codex-leave", Session: "s", From: commandID, Source: "terminal"}
	if g.codexControl(leave) {
		t.Fatal("wrong model")
	}
	leave.From = cheaperID
	g.codex["s"].busy = true
	if g.codexControl(leave) {
		t.Fatal("active thread")
	}
	g.codex["s"].busy = false
	if !g.codexControl(leave) || g.codexControl(leave) || g.codexStart("s", commandID) ||
		codexRequest(g, cheaperID, prompt).Code != 403 || *hits != 0 {
		t.Fatal("previous thread still authorized after handoff")
	}
}

func TestCodexCancel(t *testing.T) {
	g, _ := sessionFixture(t)
	g.codexStart("s", cheaperID)
	change := action{Op: "codex-prepare", Source: "terminal", Session: "s", From: cheaperID, Model: commandID, Requested: commandID}
	if !g.codexControl(change) {
		t.Fatal("prepare")
	}
	change.Op = "codex-cancel"
	if !g.codexControl(change) || g.codexControl(change) {
		t.Fatal("cancellation must consume one matching proposal")
	}
	change.Op = "codex-selection"
	if g.codexControl(change) || g.codex["s"].model != cheaperID || codexRequest(g, commandID, prompt).Code != 403 {
		t.Fatal("revived canceled model")
	}
	change.Op = "codex-prepare"
	if !g.codexControl(change) {
		t.Fatal("second prepare")
	}
	g.codex["s"].pending.until = time.Now().Add(-time.Second)
	g.Providers[commandCode].Disabled = true
	change.Op = "codex-cancel"
	if !g.codexControl(change) || g.codex["s"].model != cheaperID {
		t.Fatal("unable to clear expired proposal for unavailable destination")
	}
}

func TestCodexNativeRoundTrip(t *testing.T) {
	g, _ := sessionFixture(t)
	const model = "gpt-5.4"
	if g.codexStart("other", nativeID) || g.codexStart("unknown", "gpt-unknown") {
		t.Fatal("foreign model admitted")
	}
	if !labBuild {
		if g.codexStart("s", model) {
			t.Fatal("mock available outside lab")
		}
		return
	}
	if !g.codexStart("s", model) {
		t.Fatal("lab startup")
	}
	hits := 0
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		hits++
		if r.URL.String() != "http://127.0.0.1:19010/v1/responses" || r.Header.Get("Authorization") != "Bearer synthetic-only" ||
			r.Header.Get("X-Api-Key") != "" || r.Header.Get("Thread-Id") != "" {
			t.Fatal("unexpected native destination or headers")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader("data: {}\n\n"))}, nil
	})
	request := func(id string, auth ...string) int {
		r := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{"model":"`+id+`",`+prompt+`}`))
		r.Header.Set("Thread-Id", "s")
		for _, value := range auth {
			r.Header.Add("Authorization", value)
		}
		w := httptest.NewRecorder()
		g.responses(w, r)
		return w.Code
	}
	confirm := func(from, to string) {
		for _, op := range []string{"codex-prepare", "codex-selection"} {
			if !g.codexControl(action{Op: op, Source: "terminal", Session: "s", From: from, Model: to, Requested: to}) {
				t.Fatal("switch failed")
			}
		}
	}
	const auth = "Bearer synthetic-only"
	if request(model) != 400 || request(model, "Bearer other") != 400 || request(model, auth, auth) != 400 ||
		request(model, auth) != 200 || request(cheaperID) != 403 {
		t.Fatal("native admission")
	}
	confirm(model, cheaperID)
	if request(model, auth) != 403 || request(cheaperID, auth) != 400 {
		t.Fatal("native credential or old route accepted")
	}
	confirm(cheaperID, model)
	if request(cheaperID) != 403 || request(model, auth) != 200 || hits != 2 {
		t.Fatal("return retained old authorization")
	}
}
