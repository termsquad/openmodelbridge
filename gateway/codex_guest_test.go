package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCodexGuestBuildBoundary(t *testing.T) {
	for _, bound := range []string{"", "@account", "/home/user", "/tmp/omb.test/home", "/tmp/omb.test/home/.."} {
		for _, target := range []string{"", "/tmp/omb.test/home", "@account"} {
			want := (labBuild && bound == "" && target == "") || (!labBuild && bound == "/tmp/omb.test/home" && target == bound)
			if allowCodexGuest(bound, target) != want {
				t.Fatal("wrong guest target")
			}
		}
	}
}

func TestCodexGuestControl(t *testing.T) {
	g, _ := sessionFixture(t)
	g.codexGuest = true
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
	control(action{Op: "codex-start", Session: "s", Source: "startup", Model: "gpt-5.4"}, 403)
	control(action{Op: "codex-start", Session: "s", Source: "startup", Model: cheaperID}, 200)
	control(action{Op: "codex-start", Session: "s", Source: "startup", Model: commandID}, 403)
	control(action{Op: "disable", Slot: cheaper}, 200)
	if codexRequest(g, cheaperID, prompt).Code != 403 {
		t.Fatal("disabled route still available")
	}
}
