package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNewProviderContracts(t *testing.T) {
	const chat = `data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}

data: [DONE]

`
	const responses = `data: {"type":"response.output_text.delta","delta":"ok"}

data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":3,"output_tokens":1}}}

`
	for _, tc := range []struct {
		slot                           int
		model, catalog, card, endpoint string
	}{
		{openDesign, "deepseek-v4.1-flash", "https://amr-link.open-design.ai/v1/models", `"object":"model","context_length":1048576`, "https://amr-link.open-design.ai/v1/chat/completions"},
		{openCode, "vendor/shared", "https://opencode.ai/inference/go/v1/models", `"type":"chat","capabilities":{"tools":{"supported":true},"reasoning":{"supported":true,"effort":["high"]}},"limit":{"context":256000,"output":4000}`, "https://opencode.ai/inference/go/anthropic/v1/messages"},
		{stencil, stencilModel, "", "", "https://cloud.stencil.so/v1/chat/completions"},
		{zai, "glm-5.4", "", "", "https://api.z.ai/api/anthropic/v1/messages"},
		{kimi, "k3.2-flash", "", "", "https://api.kimi.ai/coding/v1/messages"},
		{minimax, "MiniMax-M4", "", "", "https://api.minimax.io/anthropic/v1/messages"},
		{mimo, "mimo-v2.6-pro", "https://token-plan-sgp.xiaomimimo.com/v1/models", `"object":"model"`, "https://token-plan-sgp.xiaomimimo.com/anthropic/v1/messages"},
		{alibaba, "qwen3.7-plus", "", "", "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic/v1/messages"},
		{stepfun, "step-5", "", "", "https://api.stepfun.ai/step_plan/v1/messages"},
		{openRouter, "vendor/shared", "https://openrouter.ai/api/v1/models/user", `"supported_parameters":["tools","reasoning"],"context_length":128000`, "https://openrouter.ai/api/v1/messages"},
		{deepseek, "deepseek-flash", "https://api.deepseek.com/models", `"context_window":1000000,"max_output_tokens":4000,"effort":{"supported_levels":["low","high","max"],"default_level":"high"}`, "https://api.deepseek.com/anthropic/v1/messages"},
		{hyper, "shared", "https://hyper.charm.land/v1/models", `"object":"model"`, "https://hyper.charm.land/v1/messages"},
		{wafer, "GLM-5.3", "https://pass.wafer.ai/v1/models", `"wafer":{"context_length":1048576,"max_output_tokens":8000,"capabilities":{"tools":true,"reasoning":true,"messages":{"supported":true,"streaming":true,"tools":true,"tool_streaming":true},"reasoning_effort":{"efforts":["low","high","max"],"default":"max"}}}`, "https://pass.wafer.ai/v1/messages"},
	} {
		t.Run(codes[tc.slot], func(t *testing.T) {
			g := newGateway(t.TempDir())
			key := "fixture-key"
			switch tc.slot {
			case stencil:
				key = "sk-omp-fixture"
			case mimo:
				key = "tp-fixture"
			case alibaba:
				key = "sk-sp-fixture"
			}
			posts, gets := 0, 0
			g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
				if tc.slot == hyper || tc.slot == openDesign && strings.HasSuffix(r.URL.Path, "/messages") {
					if r.Header.Get("X-Api-Key") != key || r.Header.Get("Authorization") != "" {
						t.Fatal("wrong API key")
					}
				} else if r.Header.Get("Authorization") != "Bearer "+key || r.Header.Get("X-Api-Key") != "" {
					t.Fatal("wrong bearer")
				}
				body := textStream
				typ := "text/event-stream"
				if r.Method == "GET" {
					gets++
					if r.URL.String() != tc.catalog {
						t.Fatal("wrong catalog", r.URL)
					}
					body = `{"data":[{"id":"` + tc.model + `",` + tc.card + `},{"id":"ineligible","tools":false}]}`
					typ = "application/json"
				} else {
					posts++
					var request obj
					if json.NewDecoder(r.Body).Decode(&request) != nil || request["model"] != tc.model || request["provider"] != nil || request["metadata"] != nil {
						t.Fatal("invalid provider request")
					}
					url := tc.endpoint
					if (tc.slot == zai || tc.slot == kimi) && posts == 2 {
						url = "https://api.z.ai/api/v1/responses"
						if tc.slot == kimi {
							url = "https://api.kimi.ai/coding/v1/responses"
						}
						body = responses
						if request["input"] == nil || request["store"] != false {
							t.Fatal("Responses payload")
						}
					}
					if r.URL.String() != url {
						t.Fatal("request URL", r.URL)
					}
					if strings.HasSuffix(url, "/chat/completions") {
						body = chat
					}
					if tc.slot == kimi && !strings.HasPrefix(r.UserAgent(), "fixture-client") {
						t.Fatal("agent identity")
					}
					if tc.slot == deepseek || tc.slot == wafer || tc.slot == openCode {
						if request["output_config"] == nil || request["max_tokens"].(float64) > float64(g.Providers[tc.slot].Details[tc.model].Output) {
							t.Fatal("effort or limits")
						}
					}
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {typ}}, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			if status := g.connect(action{Slot: tc.slot, Key: key, Selected: []string{tc.model}}); status != 200 {
				t.Fatal(status)
			}
			if posts != 0 || gets != 0 && tc.catalog == "" || gets != 1 && tc.catalog != "" {
				t.Fatal("discovery")
			}
			id := "omb/" + g.code(tc.slot) + "/" + tc.model
			register(t, g, "s", id)
			if !g.codexStart("s", id) {
				t.Fatal("Codex admission")
			}
			for _, codex := range []bool{false, true} {
				path := "/v1/messages"
				body := `{"model":"` + id + `","stream":true,"max_tokens":9000,"messages":[{"role":"user","content":"hi"}],"thinking":{"type":"adaptive"},"output_config":{"effort":"high"},"metadata":{"user_id":"private"}}`
				if codex {
					path = "/v1/responses"
					body = `{"model":"` + id + `",` + prompt + `,"reasoning":{"effort":"high"}}`
				}
				req := httptest.NewRequest("POST", path, strings.NewReader(body))
				req.Header.Set("X-Claude-Code-Session-Id", "s")
				req.Header.Set("Thread-Id", "s")
				req.Header.Set("User-Agent", "fixture-client")
				w := httptest.NewRecorder()
				if codex {
					g.responses(w, req)
				} else {
					g.messages(w, req)
				}
				if w.Code != 200 || codex && !strings.Contains(w.Body.String(), "response.completed") || !codex && !strings.Contains(w.Body.String(), "message_stop") {
					t.Fatal("stream", w.Code, w.Body.String())
				}
			}
			if posts != 2 {
				t.Fatal("request count")
			}
		})
	}
}

func TestCustomEditAndRestart(t *testing.T) {
	g := newGateway(t.TempDir())
	a := action{Name: "Office", Base: "http://127.0.0.1:1234/v1", NoKey: true, Manual: true, Selected: []string{"vendor/shared"}}
	if g.connect(a) != 200 {
		t.Fatal("connect")
	}
	slot := len(codes)
	id := "omb/custom1/vendor/shared"
	register(t, g, "s", id)
	if !g.codexStart("s", id) || !g.save() {
		t.Fatal("admission")
	}
	raw, _ := json.Marshal(g.state)
	h := newGateway(t.TempDir())
	if json.Unmarshal(raw, &h.state) != nil || !h.loadProviders() || !h.ready(slot, "") || h.origins[slot] != a.Base {
		t.Fatal("restart")
	}
	a.Slot, a.Code, a.Name = slot, "custom1", "Renamed"
	if g.connect(a) != 200 || g.code(slot) != "custom1" {
		t.Fatal("rename")
	}
	a.Base = "http://localhost:11434/v1"
	if g.connect(a) != 200 || g.code(slot) != "custom2" {
		t.Fatal("route unchanged")
	}
	if send(g, "s", id, "") != 403 || send(g, "s", "omb/custom2/vendor/shared", "") != 403 || codexRequest(g, id, prompt).Code != 403 {
		t.Fatal("old session dispatched")
	}
	for _, op := range []string{"prepare", "selection"} {
		if switchEvent(g, op, "picker", id, "omb/custom2/vendor/shared") != 200 {
			t.Fatal("explicit switch")
		}
	}
}

func TestLegacyStateAndNewCatalogSelection(t *testing.T) {
	g := newGateway(t.TempDir())
	if json.Unmarshal([]byte(`{"Providers":[{},{"Models":["legacy"]},{},{},{}],"Sessions":{}}`), &g.state) != nil || !g.loadProviders() || len(g.Providers) != 18 {
		t.Fatal("old state")
	}
	if slot, _ := g.route("omb/ci/legacy"); slot != cheaper {
		t.Fatal("lost legacy provider")
	}
	if g.connect(action{Slot: kimi, Key: "synthetic"}) != 200 || len(g.Providers[kimi].Models) != 0 {
		t.Fatal("exposed unconfirmed plans")
	}
	if g.selectModels(action{Slot: kimi, Selected: []string{"unlisted"}}) || !g.selectModels(action{Slot: kimi, Selected: []string{"k3"}}) || len(g.Providers[kimi].Models) != 1 {
		t.Fatal("selection")
	}
	if g.connect(action{Slot: kimi, Variant: "china", Key: "synthetic-other"}) != 200 || g.origins[kimi] != "https://api.kimi.com/coding" || g.code(kimi) == "kimi" || len(g.Providers[kimi].Models) != 0 {
		t.Fatal("region binding")
	}
	if g.connect(action{Slot: kimi, Key: "synthetic-third"}) != 200 || g.origins[kimi] != "https://api.kimi.ai/coding" || g.code(kimi) == "kimi" {
		t.Fatal("international binding")
	}
}
