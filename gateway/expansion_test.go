package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGoSessionAndOpenRouterPreferences(t *testing.T) {
	g, _ := sessionFixture(t)
	g.origins[openCode] = g.defaults[openCode]
	g.origins[openRouter] = g.defaults[openRouter]
	var sessions []string
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		var body obj
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["provider"] != nil || body["fallbacks"] != nil {
			t.Fatal("routing override")
		}
		if r.URL.Path == "/inference/go/anthropic/v1/messages" {
			if !strings.HasPrefix(r.UserAgent(), "OpenModelBridge/") {
				t.Fatal("user agent")
			}
			sessions = append(sessions, r.Header.Get("x-opencode-session"))
		} else if r.URL.Path != "/api/v1/messages" || r.Header.Get("x-opencode-session") != "" {
			t.Fatal("wrong route")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(textStream))}, nil
	})
	id := "omb/oc/shared"
	register(t, g, "s", id)
	if !g.codexControl(action{Op: "codex-start", Source: "startup", Session: "s", Conversation: "primary", Model: id}) {
		t.Fatal("codex startup")
	}
	for range 2 {
		if send(g, "s", id, "") != 200 || codexRequest(g, id, prompt).Code != 200 {
			t.Fatal("inference")
		}
	}
	register(t, g, "other", id)
	if send(g, "other", id, "") != 200 || strings.Join(sessions, ",") != "claude-s,codex-primary,claude-s,codex-primary,claude-other" {
		t.Fatal(sessions)
	}
	register(t, g, "router", "omb/or/shared")
	if send(g, "router", "omb/or/shared", "") != 200 {
		t.Fatal("openrouter")
	}
}

func TestCustomRoutesAreIndependent(t *testing.T) {
	g := newGateway(t.TempDir())
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" {
			t.Fatal("management caused inference")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[{"id":"shared"}]}`))}, nil
	})
	control := func(a obj) int {
		b, _ := json.Marshal(a)
		w := httptest.NewRecorder()
		g.control(w, httptest.NewRequest("POST", "/control", strings.NewReader(string(b))))
		if strings.Contains(w.Body.String(), "fixture-key") {
			t.Fatal("key leaked")
		}
		return w.Code
	}
	for _, url := range []string{"http://127.0.0.1:1234/v1", "http://127.0.0.1:11434/v1"} {
		if control(obj{"Op": "connect", "Name": "Local", "Base": url, "Selected": []string{"shared"}, "Key": "fixture-key"}) != 200 {
			t.Fatal("custom connect")
		}
	}
	a, _ := g.route("omb/custom1/shared")
	b, _ := g.route("omb/custom2/shared")
	if a < 1 || b < 1 || a == b {
		t.Fatal("route collision")
	}
	if control(obj{"Op": "disconnect", "Slot": a, "Code": "custom1"}) != 200 || g.credential(b) != "fixture-key" {
		t.Fatal("disconnect")
	}
	if slot, _ := g.route("omb/custom1/shared"); slot >= 0 {
		t.Fatal("removed route")
	}
}

func TestUnavailableDiscoveryAndRefresh(t *testing.T) {
	g := newGateway(t.TempDir())
	status := 404
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"data":[{"id":"shared"}]}`))}, nil
	})
	cfg := action{Name: "Local", Base: "http://localhost:1234/v1", NoKey: true}
	if g.connect(cfg) != 200 || !g.Providers[len(codes)].Manual {
		t.Fatal("manual discovery")
	}
	status = 200
	cfg.Base = "http://localhost:1235/v1"
	cfg.Selected = []string{"shared"}
	if g.connect(cfg) != 200 {
		t.Fatal("discovery")
	}
	slot := len(codes) + 1
	status = 404
	if g.refresh(slot, true) || !g.Providers[slot].Confirm || g.Providers[slot].Manual || len(g.Providers[slot].Models) != 1 {
		t.Fatal("lost selection")
	}
	status = 200
	if !g.refresh(slot, true) {
		t.Fatal("refresh")
	}
}

func TestCatalogRevocationRequiresNewSelection(t *testing.T) {
	g := newGateway(t.TempDir())
	body := `{"data":[{"id":"shared"}]}`
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if g.connect(action{Slot: hyper, Key: "synthetic", Selected: []string{"shared"}}) != 200 {
		t.Fatal("connect")
	}
	body = `{"data":[]}`
	if !g.refresh(hyper, true) || len(g.Providers[hyper].Models) != 0 {
		t.Fatal("missing revocation")
	}
	body = `{"data":[{"id":"shared"}]}`
	if !g.refresh(hyper, true) || len(g.Providers[hyper].Models) != 0 {
		t.Fatal("automatic reactivation")
	}
}

func TestRegionalAccess(t *testing.T) {
	for _, tc := range []struct {
		slot            int
		variant, origin string
	}{
		{zai, "china", "https://open.bigmodel.cn"},
		{kimi, "china", "https://api.kimi.com/coding"},
		{minimax, "china", "https://api.minimax.cn/anthropic"},
		{mimo, "china", "https://token-plan-cn.xiaomimimo.com/anthropic"},
		{alibaba, "china", "https://coding.dashscope.aliyuncs.com/apps/anthropic"},
		{stepfun, "api", "https://api.stepfun.ai"},
		{stepfun, "china", "https://api.stepfun.com/step_plan"},
		{stepfun, "china-api", "https://api.stepfun.com"},
	} {
		g := newGateway(t.TempDir())
		origin, ok := g.configure(tc.slot, provider{Variant: tc.variant})
		if !ok || origin != tc.origin {
			t.Fatal(tc.slot, tc.variant)
		}
		if _, ok := g.configure(tc.slot, provider{Variant: "https://other.invalid"}); ok {
			t.Fatal("arbitrary regional endpoint")
		}
	}
	g := newGateway(t.TempDir())
	for _, i := range []int{alibaba, mimo, stencil} {
		if g.connect(action{Slot: i, Key: "sk-standard"}) != 400 {
			t.Fatal("wrong plan key", i)
		}
	}
}

func TestCustomLocalChat(t *testing.T) {
	for _, kind := range []string{"Ollama", "LM Studio", "llama.cpp", "vLLM", "LiteLLM", "Bifrost"} {
		t.Run(kind, func(t *testing.T) {
			g := newGateway(t.TempDir())
			prefix := "/v1"
			if kind == "Bifrost" {
				prefix = "/openai/v1"
			}
			key := ""
			if kind == "LiteLLM" || kind == "Bifrost" {
				key = "fixture-local"
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if key == "" && r.Header.Get("Authorization") != "" || key != "" && r.Header.Get("Authorization") != "Bearer "+key {
					t.Error("wrong credential")
				}
				if r.Method == "GET" {
					if r.URL.Path != prefix+"/models" {
						t.Error("wrong catalog")
					}
					io.WriteString(w, `{"data":[{"id":"vendor/shared"}]}`)
					return
				}
				var body obj
				if r.URL.Path != prefix+"/chat/completions" || json.NewDecoder(r.Body).Decode(&body) != nil || body["model"] != "vendor/shared" {
					t.Error("wrong model")
				}
				if body["stream"] == true {
					w.Header().Set("Content-Type", "text/event-stream")
					io.WriteString(w, `data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}

data: [DONE]

`)
				} else {
					w.Header().Set("Content-Type", "application/json")
					io.WriteString(w, `{"id":"msg","choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}`)
				}
			}))
			defer server.Close()
			if g.connect(action{Name: "Local", Base: server.URL + prefix, Key: key, NoKey: key == "", Selected: []string{"vendor/shared"}}) != 200 {
				t.Fatal("connect")
			}
			id := "omb/custom1/vendor/shared"
			register(t, g, "s", id)
			if !g.codexStart("s", id) || !strings.Contains(codexRequest(g, id, prompt).Body.String(), "response.completed") {
				t.Fatal("Codex")
			}
			req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(`{"model":"`+id+`","max_tokens":24,"messages":[{"role":"user","content":"hi"}]}`))
			req.Header.Set("X-Claude-Code-Session-Id", "s")
			w := httptest.NewRecorder()
			g.messages(w, req)
			if w.Code != 200 || !strings.Contains(w.Body.String(), `"text":"ok"`) {
				t.Fatal("Claude")
			}
		})
	}
}

func TestGoConversationSurvivesCompanionReplacement(t *testing.T) {
	g, _ := sessionFixture(t)
	var observed []string
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		observed = append(observed, r.Header.Get("x-opencode-session"))
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(textStream))}, nil
	})
	id := "omb/oc/shared"
	for _, thread := range []string{"s", "other"} {
		a := action{Op: "codex-start", Source: "startup", Session: thread, Conversation: "primary", Model: id}
		if !g.codexControl(a) {
			t.Fatal("admission")
		}
		req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{"model":"`+id+`",`+prompt+`}`))
		req.Header.Set("Thread-Id", thread)
		w := httptest.NewRecorder()
		g.responses(w, req)
		if w.Code != 200 || !g.codexControl(action{Op: "codex-leave", Session: thread, From: id, Source: "terminal"}) {
			t.Fatal("replacement")
		}
	}
	if strings.Join(observed, ",") != "codex-primary,codex-primary" {
		t.Fatal(observed)
	}
}
