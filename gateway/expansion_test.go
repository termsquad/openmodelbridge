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
	if !g.codexStart("s", id) {
		t.Fatal("codex startup")
	}
	for range 2 {
		if send(g, "s", id, "") != 200 || codexRequest(g, id, prompt).Code != 200 {
			t.Fatal("inference")
		}
	}
	register(t, g, "other", id)
	if send(g, "other", id, "") != 200 || strings.Join(sessions, ",") != "claude-s,codex-s,claude-s,codex-s,claude-other" {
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
