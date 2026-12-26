package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProviderErrors(t *testing.T) {
	for _, tc := range []struct {
		upstream, status                int
		delay, hint, retry, after, kind string
	}{
		{401, 401, "10", "true", "false", "", "authentication_error"},
		{403, 403, "", "", "false", "", "permission_error"},
		{429, 429, "17", "", "true", "17", "rate_limit_error"},
		{429, 429, "private-fixture", "", "false", "", "rate_limit_error"},
		{429, 429, "10", "false", "false", "", "rate_limit_error"},
		{503, 503, "9", "", "true", "9", "api_error"},
		{500, 500, "", "false", "false", "", "api_error"},
		{529, 529, "", "", "true", "", "overloaded_error"},
		{302, 502, "20", "true", "false", "", "api_error"},
	} {
		t.Run(fmt.Sprint(tc.upstream), func(t *testing.T) {
			g := newGateway(t.TempDir())
			g.Providers[1].Models = []string{"shared"}
			g.keys[1] = "fixture"
			register(t, g, "s", cheaperID)
			hits := 0
			g.client.Transport = captureTransport(func(req *http.Request) (*http.Response, error) {
				hits++
				if req.URL.Host != "api.cheaperinference.com" {
					t.Fatal("wrong destination")
				}
				h := http.Header{}
				h.Set("X-Should-Retry", tc.hint)
				h.Set("Retry-After", tc.delay)
				h.Set("Set-Cookie", "private-fixture")
				return &http.Response{StatusCode: tc.upstream, Header: h,
					Body: io.NopCloser(strings.NewReader("private-fixture"))}, nil
			})
			r := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(`{"model":"`+cheaperID+`"}`))
			r.Header.Set("X-Claude-Code-Session-Id", "s")
			w := httptest.NewRecorder()
			g.messages(w, r)
			var body struct {
				Error struct{ Type, Message string }
			}
			if hits != 1 || w.Code != tc.status || w.Header().Get("X-Should-Retry") != tc.retry ||
				w.Header().Get("Retry-After") != tc.after || strings.Contains(fmt.Sprint(w.Header())+w.Body.String(), "private-fixture") ||
				json.Unmarshal(w.Body.Bytes(), &body) != nil || body.Error.Type != tc.kind || !strings.Contains(body.Error.Message, "CheaperInference") {
				t.Fatalf("unexpected mapping for %d: status %d, hits %d", tc.upstream, w.Code, hits)
			}
		})
	}
}
