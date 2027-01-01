package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Only a request addressed to the native HTTPS origin may carry a
// subscription header. The offline executable uses loopback fixtures.
func nativeHeaders(out, in *http.Request) bool {
	if out.URL.Scheme == "http" && out.URL.Hostname() == "127.0.0.1" {
		if in.Header.Get("X-Api-Key") == "mock-native" {
			out.Header.Set("X-Api-Key", "mock-native")
			return true
		}
		if in.Header.Get("Authorization") == "Bearer mock-native" {
			out.Header.Set("Authorization", "Bearer mock-native")
			out.Header.Set("Anthropic-Beta", in.Header.Get("Anthropic-Beta"))
			return true
		}
		return false
	}
	if out.URL.Scheme != "https" || out.URL.Host != "api.anthropic.com" || out.URL.User != nil ||
		len(in.Header.Values("X-Api-Key")) != 0 || len(in.Header.Values("Authorization")) != 1 ||
		len(in.Header.Values("Anthropic-Version")) != 1 || in.Header.Get("Anthropic-Version") != "2023-06-01" {
		return false
	}
	bearer, ok := strings.CutPrefix(in.Header.Get("Authorization"), "Bearer ")
	if !ok || bearer == "" || strings.ContainsAny(bearer, " ,\t\r\n") {
		return false
	}
	oauth := false
	for _, line := range in.Header.Values("Anthropic-Beta") {
		for _, feature := range strings.Split(line, ",") {
			if strings.HasPrefix(strings.TrimSpace(feature), "oauth-") {
				oauth = true
			}
		}
	}
	if !oauth {
		return false
	}
	for _, name := range []string{"Authorization", "Anthropic-Beta", "Anthropic-Version"} {
		out.Header[name] = in.Header.Values(name)
	}
	if in.URL.RawQuery == "beta=true" {
		out.URL.RawQuery = "beta=true"
	}
	return true
}

func reject(w http.ResponseWriter, status int) {
	if status >= 400 && status < 500 {
		w.Header().Set("X-Should-Retry", "false")
	}
	http.Error(w, "OpenModelBridge blocked this request", status)
}

// Use only fixed descriptions. Upstream text and headers can echo private input.
func providerError(w http.ResponseWriter, slot, status int, headers http.Header) {
	names := [...]string{"Anthropic", "CheaperInference", "Command Code", "RouterPlus", "Fireworks Nexus", "OpenDesign", "OpenCode Go", "OMP Pass", "Z.AI", "Kimi Code", "MiniMax", "Xiaomi MiMo", "Alibaba Cloud", "StepFun", "OpenRouter", "DeepSeek", "Charm Hyper", "Wafer Serverless"}
	name := "Custom Provider"
	if slot < len(names) {
		name = names[slot]
	}
	kind, detail := "api_error", "Provider unavailable."
	retry := false
	switch status {
	case 400, 404, 413, 422:
		kind, detail = "invalid_request_error", "The provider rejected the request."
	case 401:
		kind, detail = "authentication_error", "Check the selected provider's credentials."
	case 402:
		kind, detail = "billing_error", "Check the account balance."
	case 403:
		kind, detail = "permission_error", "Access denied. Check model and plan permissions."
	case 429:
		kind, detail = "rate_limit_error", "Rate or usage limit reached."
		retry = headers.Get("X-Should-Retry") == "true"
	case 529:
		kind, detail, retry = "overloaded_error", "The provider is overloaded.", true
	case 408, 500, 502, 503, 504:
		retry = true
	default:
		status, detail = 502, "Unexpected provider response."
	}
	// The gateway never replays requests. A 429 can indicate a hard spend cap.
	if headers.Get("X-Should-Retry") == "false" {
		retry = false
	} else if retry || status == 429 {
		delay := headers.Get("Retry-After")
		if seconds, err := strconv.ParseUint(delay, 10, 32); err == nil {
			w.Header().Set("Retry-After", strconv.FormatUint(seconds, 10))
			retry = true
		} else if date, err := http.ParseTime(delay); err == nil && date.After(time.Now()) {
			w.Header().Set("Retry-After", date.UTC().Format(http.TimeFormat))
			retry = true
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Should-Retry", strconv.FormatBool(retry))
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"type": "error", "error": map[string]string{
		"type": kind, "message": fmt.Sprintf("%s HTTP %d. %s", name, status, detail),
	}})
}

// Adapt only the request copy. An ordinary user message closes the previous
// turn. A tool result alone continues it, so its thinking must stay intact.
func claudeHistory(raw json.RawMessage) (json.RawMessage, string) {
	if len(raw) == 0 {
		return raw, ""
	}
	const invalid = "OpenModelBridge cannot safely adapt this conversation for Claude. Nothing was sent. Use the previous provider or start a new Claude session."
	var turns []json.RawMessage
	if json.Unmarshal(raw, &turns) != nil {
		return nil, invalid
	}
	completed, changed := false, false
	for i := len(turns) - 1; i >= 0; i-- {
		var turn map[string]json.RawMessage
		if json.Unmarshal(turns[i], &turn) != nil {
			return nil, invalid
		}
		content := turn["content"]
		if len(content) == 0 {
			continue
		}
		if string(turn["role"]) == `"user"` && !completed {
			if content[0] == '"' {
				completed = true
				continue
			}
			var parts []struct{ Type string }
			if json.Unmarshal(content, &parts) != nil {
				return nil, invalid
			}
			for _, part := range parts {
				if part.Type == "tool_result" {
					completed = false
					break
				}
				if part.Type == "text" {
					completed = true
				}
			}
			continue
		}
		if string(turn["role"]) != `"assistant"` || content[0] == '"' {
			continue
		}
		var blocks []json.RawMessage
		if json.Unmarshal(content, &blocks) != nil {
			return nil, invalid
		}
		kept := blocks[:0]
		for _, block := range blocks {
			var meta struct{ Type, Signature string }
			if json.Unmarshal(block, &meta) != nil {
				return nil, invalid
			}
			if meta.Type == "thinking" && strings.TrimSpace(meta.Signature) == "" {
				if !completed {
					return nil, invalid
				}
				continue
			}
			kept = append(kept, block)
		}
		if len(kept) != len(blocks) {
			if len(kept) == 0 {
				return nil, invalid
			}
			turn["content"], _ = json.Marshal(kept)
			turns[i], _ = json.Marshal(turn)
			changed = true
		}
	}
	if changed {
		raw, _ = json.Marshal(turns)
	}
	return raw, ""
}

func (s *gateway) messages(w http.ResponseWriter, r *http.Request) {
	count := r.URL.Path == "/v1/messages/count_tokens"
	if r.Method != "POST" || (!count && r.URL.Path != "/v1/messages") {
		reject(w, 404)
		return
	}
	var input io.Reader = http.MaxBytesReader(w, r.Body, 32<<20)
	switch r.Header.Get("Content-Encoding") {
	case "gzip":
		gz, err := gzip.NewReader(input)
		if err != nil {
			reject(w, 400)
			return
		}
		defer gz.Close()
		input = gz
	case "":
	default:
		reject(w, 415)
		return
	}
	b, err := io.ReadAll(io.LimitReader(input, (32<<20)+1))
	var body map[string]json.RawMessage
	var id string
	if err != nil || len(b) > 32<<20 || json.Unmarshal(b, &body) != nil || json.Unmarshal(body["model"], &id) != nil {
		reject(w, 400)
		return
	}
	session := r.Header.Get("X-Claude-Code-Session-Id")
	if len(r.Header.Values("X-Claude-Code-Session-Id")) != 1 || !validSession.MatchString(session) {
		reject(w, 400)
		return
	}
	s.mu.Lock()
	slot, model := s.route(id)
	binding, known := s.binding(session)
	allowed := known && slot >= 0 && !(count && (slot == commandCode || slot == fireworks || slot >= openDesign && slot != wafer)) && (!s.Frozen || (slot == 0 && s.grant == session && id == "claude-sonnet-4-6"))
	key := ""
	var endpoint string
	var api protocol
	var caps capability
	if slot >= 0 {
		endpoint, api, caps = s.endpoint(slot, model, false)
		if count {
			endpoint += "/count_tokens"
		}
	}
	if allowed && slot > 0 {
		key = s.credential(slot)
		allowed = s.ready(slot, key)
	}
	if allowed && !s.Frozen && binding.Model != "" {
		previous, _ := s.route(binding.Model)
		allowed = previous == slot
	}
	var payload []byte
	var names map[string]bool
	if allowed && slot >= openDesign {
		if slot == openRouter {
			for _, field := range []string{"provider", "models", "route", "fallbacks", "plugins", "preset"} {
				if _, ok := body[field]; ok {
					s.mu.Unlock()
					reject(w, 400)
					return
				}
			}
		}

		body["model"], _ = json.Marshal(model)
		payload, err = json.Marshal(body)
		if err == nil {
			payload, names = adapt(slot, api, caps, payload, nil)
		}
		if payload == nil || slot == kimi && !validAgent(r) {
			s.mu.Unlock()
			w.Header().Set("X-Should-Retry", "false")
			http.Error(w, "OpenModelBridge cannot send this request to the selected provider. Check the model, reasoning settings and conversation history.", 400)
			return
		}
	}
	if allowed && !s.Frozen {
		if count {
			allowed = binding.Model != ""
		} else {
			allowed = s.admit(session, id, slot)
		}
	}
	if !allowed {
		s.mu.Unlock()
		reject(w, 403)
		return
	}
	migrating := s.Frozen && !count
	if migrating {
		s.grant = ""
	}
	mixed := slot == 0 && !binding.NativeOnly
	revision := s.Sessions[session].Revision
	s.active++
	s.mu.Unlock()
	var sample speed
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.active--
		// Background requests can overlap a turn. Publish on completion only,
		// and never carry a late result across a model change.
		rec, ok := s.Sessions[session]
		if ok && sample.TPS > 0 && rec.Revision == revision && rec.Model == id {
			rec.last = sample
			s.Sessions[session] = rec
		}
	}()
	if mixed {
		history, reason := claudeHistory(body["messages"])
		if reason != "" {
			w.Header().Set("X-Should-Retry", "false")
			http.Error(w, reason, http.StatusBadRequest)
			return
		}
		if history != nil {
			body["messages"] = history
		}
	}
	if slot == routerPlus && !count {
		// Limit RouterPlus to its first eligible route for the selected ID.
		if _, override := body["provider"]; override {
			reject(w, 400)
			return
		}
		body["provider"] = json.RawMessage(`{"allow_fallbacks":false}`)
	}
	if slot < openDesign {
		body["model"], _ = json.Marshal(model)
		payload, err = json.Marshal(body)
		if err != nil {
			reject(w, 400)
			return
		}
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", endpoint, bytes.NewReader(payload))
	if err != nil {
		reject(w, 500)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if api == messagesAPI {
		req.Header.Set("Anthropic-Version", "2023-06-01")
	}
	if slot == 0 {
		if !nativeHeaders(req, r) {
			reject(w, 401)
			return
		}
	} else {
		affinity := session
		if slot == openCode {
			affinity = "claude-" + session
		}
		externalHeaders(req, slot, key, affinity, count)
		if slot == kimi && !copyAgent(req, r) {
			reject(w, 403)
			return
		}
	}
	res, err := s.request(slot, req)
	if err != nil {
		providerError(w, slot, http.StatusBadGateway, nil)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		providerError(w, slot, res.StatusCode, res.Header)
		return
	}
	typ := strings.Split(res.Header.Get("Content-Type"), ";")[0]
	if typ != "text/event-stream" && typ != "application/json" {
		providerError(w, slot, res.StatusCode, nil)
		return
	}
	if api == chatAPI {
		if !chatResponse(w, res, model, names) {
			return
		}
		defer res.Body.Close()
	}
	w.Header().Set("Content-Type", typ)
	buf := make([]byte, 8192)
	meter := streamMeter{migration: migrating}
	measure := !count && typ == "text/event-stream"
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			now := time.Now()
			if _, e := w.Write(buf[:n]); e != nil {
				return
			}
			w.(http.Flusher).Flush()
			if measure {
				meter.read(buf[:n], now)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			panic(http.ErrAbortHandler)
		}
	}
	if measure && !migrating && r.Context().Err() == nil {
		sample = meter.result()
	}
	if migrating && meter.stopped && !meter.invalid && r.Context().Err() == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.Frozen {
			v := s.Sessions[session]
			v.NativeTurn = true
			s.Sessions[session] = v
			s.grant = ""
			if !s.save() {
				v.NativeTurn = false
				s.Sessions[session] = v
			}
		}
	}
}

func externalHeaders(req *http.Request, slot int, key, session string, count bool) {
	auth(req, slot, key)
	if slot == cheaper && !count {
		req.Header.Set("X-CI-Model-Lock", "1")
	}
	if slot == commandCode {
		req.Header.Set("CommandCode-Session-Id", session)
	}
	if slot == openCode {
		req.Header.Set("User-Agent", "OpenModelBridge/1.0")
		req.Header.Set("x-opencode-session", session)
	}
}
