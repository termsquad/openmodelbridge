package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCodexProbeBuildBoundary(t *testing.T) {
	for _, bound := range []string{"", "@account", "/home/user", "/tmp/omb.test/home", "/tmp/omb.test/home/.."} {
		if allowCodexProbe(bound) != ((labBuild && bound == "") || (!labBuild && bound == "/tmp/omb.test/home")) {
			t.Fatal("wrong probe target")
		}
	}
}

func TestCodexProbeSingleDispatch(t *testing.T) {
	g, _ := sessionFixture(t)
	g.codexProbe = true
	control := func(a action, expected int) {
		t.Helper()
		w := httptest.NewRecorder()
		b, _ := json.Marshal(a)
		g.control(w, httptest.NewRequest("POST", "/control", strings.NewReader(string(b))))
		if w.Code != expected {
			t.Fatal(a.Op, w.Code)
		}
	}
	control(action{Op: "start", Session: "s", Source: "startup"}, 403)
	control(action{Op: "connect", Slot: commandCode, Key: "fixture"}, 403)
	control(action{Op: "codex-start", Session: "s", Source: "startup", Model: commandID}, 403)
	control(action{Op: "codex-start", Session: "s", Source: "startup", Model: cheaperID}, 200)
	control(action{Op: "codex-start", Session: "second", Source: "startup", Model: cheaperID}, 403)
	control(action{Op: "codex-prepare", Session: "s", Source: "terminal", From: cheaperID, Model: commandID, Requested: commandID}, 403)
	hits := 0
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		hits++
		b, _ := io.ReadAll(r.Body)
		var data obj
		if json.Unmarshal(b, &data) != nil || len(data) != 4 || data["max_tokens"] != float64(64) ||
			data["model"] != "shared" || data["stream"] != true || r.Header.Get("X-CI-Model-Lock") != "1" ||
			string(b) != `{"max_tokens":64,"messages":[{"content":"Reply with exactly OMB_OK","role":"user"}],"model":"shared","stream":true}` {
			t.Fatal("unexpected probe content")
		}
		return &http.Response{StatusCode: 429, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	if codexRequest(g, cheaperID, prompt).Code != 400 || hits != 0 {
		t.Fatal("arbitrary input accepted")
	}
	fields := strings.Replace(prompt, "hello", "Reply with exactly OMB_OK", 1)
	if codexRequest(g, cheaperID, fields).Code != 429 || codexRequest(g, cheaperID, fields).Code != 403 || hits != 1 {
		t.Fatal("failed dispatch retried")
	}
}
