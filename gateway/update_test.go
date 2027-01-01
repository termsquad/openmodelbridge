package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestLatestCache(t *testing.T) {
	if newer("0.1.0-experimental.9", "0.1.0-experimental.10") {
		t.Fatal("prerelease offered through the stable updater")
	}
	var count atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.URL.Path != "/openmodelbridge/latest" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != "" {
			t.Error("wrong request")
		}
		fmt.Fprint(w, `{"name":"openmodelbridge","version":"0.10.0","dist":{"integrity":"sha512-fixture"}}`)
	}))
	defer server.Close()
	dir := t.TempDir()
	u := &updates{dir: dir, registry: server.URL, current: "0.9.9"}
	var wg sync.WaitGroup
	now := time.Now()
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); u.check(now, false) }()
	}
	wg.Wait()
	u = &updates{dir: dir, registry: server.URL, current: "0.9.9"}
	u.check(now.Add(6*time.Hour-time.Second), false)
	if count.Load() != 1 {
		t.Fatal("cache miss", count.Load())
	}
	u.check(now.Add(6*time.Hour), false)
	if count.Load() != 2 {
		t.Fatal("expiry")
	}
	for _, pair := range [][2]string{
		{"0.9.9", "0.10.0"}, {"1.0.0-rc.11", "1.0.0"},
		{"0.1.0-experimental.9", "0.2.0"}, {"0.1.0-experimental.10", "0.2.0"}, {"0.2.0-beta.1", "0.2.0"},
	} {
		if !newer(pair[0], pair[1]) || newer(pair[1], pair[0]) {
			t.Fatal(pair)
		}
	}
	for _, v := range []string{"1.0", "1.0.0-rc.1", "1.0.0", "01.0.0", "1.0.0+build", "1.2.3\n"} {
		if newer("1.0.0", v) {
			t.Fatal(v)
		}
	}
}

func TestPluginArchivePaths(t *testing.T) {
	for _, path := range []string{".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/register.js", "hooks/new-feature.js"} {
		if !pluginFile.MatchString("package/plugin/" + path) {
			t.Fatal("expected plugin file", path)
		}
	}
	for _, path := range []string{"../gateway", "hooks/../../cli.js", "hooks/extra.sh", "hooks/.js", "hooks/sub/a.js", "settings.json", "hooks/commands.test.ts"} {
		if pluginFile.MatchString("package/plugin/" + path) {
			t.Fatal("unexpected plugin file", path)
		}
	}
}
