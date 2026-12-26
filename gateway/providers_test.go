package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProviderCatalogAndMessages(t *testing.T) {
	for _, tc := range []struct {
		slot                                int
		code, catalog, messages, page, want string
	}{
		{2, "cc", "https://api.commandcode.ai/provider/v1/models", "https://api.commandcode.ai/provider/v1/messages",
			`{"data":[{"id":"shared","supported_endpoints":["/messages"]},{"id":"chat","supported_endpoints":["/chat/completions"]},{"id":"blocked","tools":false,"supported_endpoints":["/messages"]}]}`, "shared"},
		{3, "rp", "https://api.routerplus.com/v1/models", "https://api.routerplus.com/v1/messages",
			`{"data":[{"type":"model","id":"shared"},{"type":"model","id":"vendor/a"},{"type":"model","id":"vendor/a"},{"type":"model","id":"bad id"}]}`, "shared,vendor/a"},
		{4, "fw", "https://api.fireworks.ai/v1/serverless/models?use_cases=coding", "https://api.fireworks.ai/inference/v1/messages",
			`{"data":[{"kind":"router","usage_identifier":"accounts/fireworks/routers/auto"},{"name":"accounts/fireworks/models/shared","aliases":["shared-latest"],"supports_tools":true},{"id":"blocked","supports_tools":false}],"next_page_token":"x&y"}`, "auto,accounts/fireworks/models/shared,shared-latest,more"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			g := newGateway(t.TempDir())
			key := "test-" + tc.code
			gets, posts := 0, 0
			g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
				bearer, api := "Bearer "+key, ""
				if tc.code == "rp" {
					bearer, api = "", key
				}
				if r.Header.Get("Authorization") != bearer || r.Header.Get("X-Api-Key") != api || r.Header.Get("Anthropic-Beta") != "" || r.Header.Get("X-CI-Model-Lock") != "" {
					t.Fatal("cross-provider headers")
				}
				out := "{}"
				if r.Method == "GET" {
					gets++
					if gets == 1 {
						if r.URL.String() != tc.catalog || (tc.code == "rp" && r.Header.Get("Anthropic-Version") != "2023-06-01") {
							t.Fatal("catalog contract")
						}
						out = tc.page
					} else {
						if tc.code != "fw" || gets != 2 || r.URL.Query().Get("pageToken") != "x&y" || r.URL.Query().Get("use_cases") != "coding" {
							t.Fatal("invalid page")
						}
						out = `{"data":[{"id":"more"},{"id":"auto"}]}`
					}
				} else {
					var b struct {
						Model    string
						Provider map[string]bool
					}
					if r.URL.String() != tc.messages || json.NewDecoder(r.Body).Decode(&b) != nil || b.Model != strings.Split(tc.want, ",")[0] {
						t.Fatal("wrong model or endpoint")
					}
					if fallback, set := b.Provider["allow_fallbacks"]; fallback || set != (tc.code == "rp") {
						t.Fatal("unexpected fallback policy")
					}
					session := ""
					if tc.code == "cc" {
						session = "s"
					}
					if r.Header.Get("CommandCode-Session-Id") != session {
						t.Fatal("wrong affinity")
					}
					posts++
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(out))}, nil
			})
			control := func(op string) {
				b, _ := json.Marshal(action{Op: op, Slot: tc.slot, Key: key})
				w := httptest.NewRecorder()
				g.control(w, httptest.NewRequest("POST", "/control", strings.NewReader(string(b))))
				if w.Code != 200 || strings.Contains(w.Body.String(), key) {
					t.Fatal(op, w.Code)
				}
			}
			control("connect")
			if strings.Join(g.Providers[tc.slot].Models, ",") != tc.want {
				t.Fatal(g.Providers[tc.slot].Models)
			}
			id := "omb/" + tc.code + "/" + g.Providers[tc.slot].Models[0]
			register(t, g, "s", id)
			for range 2 {
				if send(g, "s", id, "") != 200 {
					t.Fatal("request denied")
				}
			}
			control("disconnect")
			if send(g, "s", id, "") != 403 || posts != 2 {
				t.Fatal("fallback after disconnect")
			}
		})
	}
}

func TestCatalogPageFailureKeepsPreviousModels(t *testing.T) {
	g := newGateway(t.TempDir())
	g.keys[fireworks] = "synthetic"
	g.Providers[fireworks].Models = []string{"existing"}
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		res := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[{"name":"new"}],"nextPageToken":"continue"}`))}
		if r.URL.Query().Get("pageToken") != "" {
			res.StatusCode = 403
		}
		return res, nil
	})
	if g.refresh(fireworks, true) || !g.Providers[fireworks].Stale || strings.Join(g.Providers[fireworks].Models, ",") != "existing" {
		t.Fatal("published partial catalog")
	}
}

func TestNexusAutoWhenCatalogOmitsRouter(t *testing.T) {
	g := newGateway(t.TempDir())
	g.keys[fireworks] = "synthetic"
	g.client.Transport = captureTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[{"name":"from-api"}]}`))}, nil
	})
	if !g.refresh(fireworks, true) || strings.Join(g.Providers[fireworks].Models, ",") != "auto,from-api" {
		t.Fatal("Nexus Auto should be selectable even when the API only lists models")
	}
}

func TestAuthoritativeEmptyCatalog(t *testing.T) {
	g := newGateway(t.TempDir())
	g.keys[cheaper] = "fixture"
	g.Providers[cheaper].Models = []string{"retired"}
	body := "{}"
	g.client.Transport = captureTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if g.refresh(cheaper, true) || len(g.Providers[cheaper].Models) != 1 {
		t.Fatal("malformed catalog replaced cache")
	}
	body = `{"data":[]}`
	if !g.refresh(cheaper, true) || len(g.Providers[cheaper].Models) != 0 || g.Providers[cheaper].Stale {
		t.Fatal("retained retired models")
	}
}
