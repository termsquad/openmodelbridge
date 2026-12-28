package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

// The lab controller enrolls threads from thread/start and confirms switches.
// No transcript or credential is stored here. Restart invalidates all grants.
// These records must never satisfy admission for the Claude Messages endpoint.
type codexThread struct {
	model      string
	revision   uint64
	startUntil time.Time
	pending    proposal
	busy       bool
}

func codexMockModel(id string) bool {
	return labBuild && id == "gpt-5.4"
}

// Slot zero here is a loopback Responses fixture. Never resolve it through
// the Claude origin, credentials or model allowlist.
func (s *gateway) codexRoute(id string) (int, string, string) {
	if codexMockModel(id) {
		return 0, id, ""
	}
	slot, model := s.route(id)
	if slot > 0 {
		if key := s.credential(slot); key != "" {
			return slot, model, key
		}
	}
	return -1, "", ""
}

func (s *gateway) codexStart(id, model string) bool {
	slot, _, _ := s.codexRoute(model)
	if s.codexProbe && (slot != cheaper || len(s.codex) != 0) {
		return false
	}
	if !validSession.MatchString(id) || slot < 0 || s.codex[id] != nil || s.Frozen {
		return false
	}
	if s.codex == nil {
		s.codex = make(map[string]*codexThread)
	}
	s.codex[id] = &codexThread{model: model, startUntil: time.Now().Add(30 * time.Minute)}
	return true
}

// Called with the gateway lock held, only on the mTLS control plane.
func (s *gateway) codexControl(a action) bool {
	if a.Op == "codex-start" {
		return a.Source == "startup" && s.codexStart(a.Session, a.Model)
	}
	t := s.codex[a.Session]
	if t == nil || t.model == "" {
		return false
	}
	if a.Op == "codex-leave" {
		if t.busy || a.Source != "terminal" || a.From != t.model || a.Model != "" || a.Requested != "" {
			return false
		}
		// Keep the ID reserved so a stale client cannot restart the parent.
		*t = codexThread{}
		return true
	}
	p := t.pending
	t.pending = proposal{}
	if a.Op == "codex-cancel" {
		// Revocation remains possible after expiration or catalog changes.
		return p.to != "" && a.Source == "terminal" && a.From == t.model && p.from == t.model &&
			p.to == a.Model && a.Requested == a.Model && p.revision == t.revision
	}
	slot, _, _ := s.codexRoute(a.Model)
	now := time.Now()
	if s.Frozen || t.busy || slot < 0 ||
		a.Source != "terminal" || a.From != t.model || a.Model == t.model ||
		a.Requested != a.Model || (t.revision == 0 && !now.Before(t.startUntil)) {
		return false
	}
	if a.Op == "codex-prepare" {
		t.pending = proposal{from: t.model, to: a.Model, revision: t.revision, until: now.Add(30 * time.Second)}
		return true
	}
	if a.Op != "codex-selection" || !now.Before(p.until) || p.from != t.model || p.to != a.Model || p.revision != t.revision {
		return false
	}
	t.model = a.Model
	t.revision++
	return true
}

// A private connectivity check never sends Codex instructions, environment
// context, tools, or history. Build a fixed text request from scratch.
const probeText = "Reply with exactly OMB_OK"

func probePayload(input responseRequest) obj {
	if len(input.Input) == 0 {
		return nil
	}
	last := input.Input[len(input.Input)-1]
	if last.Type != "message" || last.Role != "user" || len(last.Content) != 1 ||
		last.Content[0].Type != "input_text" || last.Content[0].Text != probeText {
		return nil
	}
	return obj{"stream": true, "max_tokens": 64, "messages": []obj{{"role": "user", "content": probeText}}}
}

func (s *gateway) responses(w http.ResponseWriter, r *http.Request) {
	thread := r.Header.Get("Thread-Id")
	if r.Method != "POST" || r.URL.Path != "/v1/responses" || r.URL.RawQuery != "" ||
		len(r.Header.Values("Thread-Id")) != 1 || !validSession.MatchString(thread) ||
		len(r.Header.Values("X-Api-Key")) != 0 ||
		r.Header.Get("Content-Encoding") != "" {
		reject(w, 400)
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<20))
	var input responseRequest
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err != nil || dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF {
		reject(w, 400)
		return
	}
	auth := r.Header.Values("Authorization")
	native := codexMockModel(input.Model)
	if (native && (len(auth) != 1 || auth[0] != "Bearer synthetic-only")) || (!native && len(auth) != 0) {
		reject(w, 400)
		return
	}
	payload, tools := input.messages()
	if s.codexProbe && payload != nil {
		payload, tools = probePayload(input), nil
	}
	if payload == nil {
		reject(w, 400)
		return
	}
	s.mu.Lock()
	slot, model, key := s.codexRoute(input.Model)
	t := s.codex[thread]
	if s.Frozen || slot < 0 || t == nil || t.model != input.Model || t.busy ||
		(s.codexProbe && (slot != cheaper || t.revision != 0)) ||
		(t.revision == 0 && !time.Now().Before(t.startUntil)) {
		s.mu.Unlock()
		reject(w, 403)
		return
	}
	t.busy = true
	t.revision++
	t.pending = proposal{}
	s.active++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		t.busy = false
		s.active--
		s.mu.Unlock()
	}()

	if native {
		s.mockCodexResponse(w, r, b)
		return
	}
	payload["model"] = model
	if slot == routerPlus {
		payload["provider"] = obj{"allow_fallbacks": false}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		reject(w, 400)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", s.origins[slot]+"/v1/messages", bytes.NewReader(body))
	if err != nil {
		reject(w, 500)
		return
	}
	externalHeaders(req, slot, key, "codex-"+thread, false)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Anthropic-Version", "2023-06-01")
	res, err := s.client.Do(req)
	if err != nil {
		reject(w, 502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		providerError(w, slot, res.StatusCode, res.Header)
		return
	}
	if strings.Split(res.Header.Get("Content-Type"), ";")[0] != "text/event-stream" {
		reject(w, 502)
		return
	}
	respondSSE(w, res.Body, tools)
}

func (s *gateway) mockCodexResponse(w http.ResponseWriter, r *http.Request, body []byte) {
	req, err := http.NewRequestWithContext(r.Context(), "POST", "http://127.0.0.1:19010/v1/responses", bytes.NewReader(body))
	if err != nil {
		reject(w, 500)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", r.Header.Get("Authorization"))
	res, err := s.client.Do(req)
	if err != nil {
		reject(w, 502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" {
		reject(w, 502)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	_, _ = io.Copy(w, res.Body)
}
