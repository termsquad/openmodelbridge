package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestSharedKeyring(t *testing.T) {
	g := newGateway(t.TempDir())
	var stored string
	var locked, failStore, interrupted bool
	vault := func(op string, slot string, value string) (string, bool) {
		if slot != codes[cheaper] {
			t.Fatal("unexpected keyring slot")
		}
		if locked {
			return "", false
		}
		switch op {
		case "probe":
			return "keyring", true
		case "store":
			if failStore {
				return "", false
			}
			stored = value
			if interrupted {
				// A helper may exit unsuccessfully after committing the secret.
				return "", false
			}
		case "available":
			return "", stored != ""
		case "lookup":
			return stored, stored != ""
		case "clear":
			stored = ""
		default:
			t.Fatal("unexpected keyring request")
		}
		return "", true
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") == "secret-invalid" {
			w.WriteHeader(401)
			return
		}
		w.Write([]byte(`{"data":[{"id":"shared","type":"text","supported_endpoints":["/v1/messages"],"features":["tool-use"]}]}`))
	}))
	defer server.Close()
	g.origins[cheaper], g.vault = server.URL, vault
	do := func(a action, want int) {
		t.Helper()
		raw, _ := json.Marshal(a)
		w := httptest.NewRecorder()
		g.control(w, httptest.NewRequest("POST", "/control", bytes.NewReader(raw)))
		if w.Code != want || bytes.Contains(w.Body.Bytes(), []byte("secret-")) {
			t.Fatalf("unexpected %s response, status %d", a.Op, w.Code)
		}
	}
	restart := func() {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(g.dir, "state.json"))
		g = newGateway(g.dir)
		g.origins[cheaper], g.vault = server.URL, vault
		if err != nil || bytes.Contains(raw, []byte("secret-")) || json.Unmarshal(raw, &g.state) != nil {
			t.Fatal("unsafe or missing restart state")
		}
	}
	connect := action{Op: "connect", Slot: cheaper, Keyring: true, Key: "secret-first"}
	do(action{Op: "connect", Keyring: true, Key: "secret-native"}, 400)
	do(connect, 200)
	restart()
	if g.credential(cheaper) != connect.Key || g.keys[cheaper] != "" {
		t.Fatal("persistent credential unavailable after restart")
	}
	do(action{Op: "disable", Slot: cheaper}, 200)
	restart()
	connect.Key = "secret-invalid"
	do(connect, 403)
	connect.Key = "secret-replacement"
	failStore = true
	do(connect, 503)
	restart()
	if !g.Providers[cheaper].Disabled || g.credential(cheaper) != "" || stored != "secret-first" {
		t.Fatal("failed rotation changed the stored connection")
	}
	failStore = false
	do(action{Op: "enable", Slot: cheaper}, 200)
	do(connect, 200)
	locked = true
	do(action{Op: "connect", Slot: cheaper, Key: "secret-temporary"}, 409)
	do(action{Op: "disconnect", Slot: cheaper}, 503)
	restart()
	if g.credential(cheaper) != "" || !g.Providers[cheaper].Keyring {
		t.Fatal("locked keyring must remain linked and unavailable")
	}
	locked = false
	if g.credential(cheaper) != connect.Key {
		t.Fatal("unlock did not restore the rotated credential")
	}
	do(action{Op: "disconnect", Slot: cheaper}, 200)
	restart()
	if stored != "" || g.credential(cheaper) != "" || g.Providers[cheaper].Keyring {
		t.Fatal("disconnect retained a key")
	}
	interrupted = true
	do(connect, 503)
	restart()
	if !g.Providers[cheaper].Keyring || !g.Providers[cheaper].Disabled || g.credential(cheaper) != "" {
		t.Fatal("interrupted store must remain removable and unavailable")
	}
	do(action{Op: "disconnect", Slot: cheaper}, 200)
	restart()
	if stored != "" || g.Providers[cheaper].Keyring {
		t.Fatal("disconnect lost ownership of an unconfirmed key")
	}
	do(connect, 503)
	restart()
	interrupted = false
	g.Frozen, locked = true, true
	do(action{Op: "purge"}, 503)
	locked = false
	do(action{Op: "purge"}, 200)
	if stored != "" {
		t.Fatal("purge left a key behind")
	}
}
