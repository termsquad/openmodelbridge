package main

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

type capability struct {
	Context, Output int      `json:",omitempty"`
	Efforts         []string `json:",omitempty"`
	Default         string   `json:",omitempty"`
}

var validName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,62}$`)
var customCode = regexp.MustCompile(`^custom[1-9][0-9]*$`)

func validCredentialCode(code string) bool {
	if customCode.MatchString(code) {
		return true
	}
	prefix, suffix, has := strings.Cut(code, "-")
	i := slices.Index(codes[:], prefix)
	return i > 0 && (!has || i > fireworks && customCode.MatchString("custom"+suffix))
}

func (s *gateway) code(i int) string {
	if s.Providers[i].Code != "" {
		return s.Providers[i].Code
	}
	if i >= len(codes) {
		return ""
	}
	return codes[i]
}

func (s *gateway) ready(i int, key string) bool {
	return s.origins[i] != "" && !s.Providers[i].Disabled && (key != "" || s.Providers[i].NoKey)
}

// Only the account build accepts user-configured origins. The lab and pair
// builds keep their original allowlist even when loading persisted state.
func (s *gateway) configure(i int, p provider) (string, bool) {
	if i >= len(codes) {
		if !validName.MatchString(p.Name) || !validBase(p.Base) || p.Variant != "" {
			return "", false
		}
		return p.Base, true
	}
	if p.Base != "" || p.Name != "" || p.NoKey || p.Manual && i != openDesign && i != stepfun {
		return "", false
	}
	if p.Variant == "" || p.Variant == "international" || i == mimo && p.Variant == "singapore" {
		if s.origins[i] == "" {
			return "", false
		}
		if s.Providers[i].Variant != "" {
			return s.defaults[i], true
		}
		return s.origins[i], true
	}
	switch i {
	case zai:
		if p.Variant == "china" {
			return "https://open.bigmodel.cn", true
		}
	case kimi:
		if p.Variant == "china" {
			return "https://api.kimi.com/coding", true
		}
	case minimax:
		if p.Variant == "china" {
			return "https://api.minimax.cn/anthropic", true
		}
	case mimo:
		if p.Variant == "china" {
			return "https://token-plan-cn.xiaomimimo.com/anthropic", true
		}
		if p.Variant == "europe" {
			return "https://token-plan-ams.xiaomimimo.com/anthropic", true
		}
	case alibaba:
		if p.Variant == "china" {
			return "https://coding.dashscope.aliyuncs.com/apps/anthropic", true
		}
	case stepfun:
		switch p.Variant {
		case "api":
			return "https://api.stepfun.ai", true
		case "china":
			return "https://api.stepfun.com/step_plan", true
		case "china-api":
			return "https://api.stepfun.com", true
		}
	}
	return "", false
}

func (s *gateway) loadProviders() bool {
	if len(s.Providers) > 0 && len(s.Providers) < 5 {
		return false
	}
	for len(s.Providers) < len(codes) {
		s.Providers = append(s.Providers, provider{})
	}
	seen := map[string]bool{}
	for i, p := range s.Providers {
		if i >= len(codes) {
			s.origins = append(s.origins, "")
			s.keys = append(s.keys, "")
			if p.Code == "" {
				if p.Keyring || p.NoKey || len(p.Models) != 0 || p.Base != "" {
					return false
				}
				continue
			}
			if !customCode.MatchString(p.Code) || p.NoKey && p.Keyring {
				return false
			}
		} else if p.Code != "" && (!validCredentialCode(p.Code) || i <= fireworks || !strings.HasPrefix(p.Code, codes[i]+"-")) {
			return false
		}
		if p.Keyring && (i == native || s.vault == nil) {
			return false
		}
		if i >= openDesign && s.origins[openDesign] == "" && (p.Code != "" || len(p.Models) > 0 || p.Keyring) {
			return false
		}
		// The former default was PAYG. Keep its credential reference for
		// removal, but require a new connection before using a subscription.
		if i == mimo && p.Variant == "" && (p.Keyring || !p.Updated.IsZero() || len(p.Models) > 0) {
			p.Disabled = true
			p.Models, p.Catalog, p.Selected, p.Details = nil, nil, nil, nil
			s.Providers[i] = p
		}
		if seen[s.code(i)] {
			return false
		}
		seen[s.code(i)] = true
		if i >= openDesign && s.origins[openDesign] != "" {
			origin, ok := s.configure(i, p)
			if !ok {
				return false
			}
			s.origins[i] = origin
		}
		if s.origins[i] == "" && len(p.Models) > 0 {
			return false
		}
	}
	return true
}

func (s *gateway) nextCode(i int) string {
	s.NextRoute++
	if i >= len(codes) {
		return fmt.Sprintf("custom%d", s.NextRoute)
	}
	return fmt.Sprintf("%s-%d", codes[i], s.NextRoute)
}

func (p *provider) publish(rows []string) {
	p.Catalog = nil
	p.Models = rows
	if !p.Confirm {
		return
	}
	p.Catalog = rows
	p.Models = []string{}
	for _, id := range rows {
		if slices.Contains(p.Selected, id) {
			p.Models = append(p.Models, id)
		}
	}
	p.Selected = slices.Clone(p.Models)
}

func validSelection(ids []string, catalog []string) bool {
	for _, id := range ids {
		if !validID.MatchString(id) || catalog != nil && !slices.Contains(catalog, id) {
			return false
		}
	}
	return true
}

func (s *gateway) selectModels(a action) bool {
	p := &s.Providers[a.Slot]
	manual := p.Manual && a.Slot != stepfun
	if !p.Confirm || !validSelection(a.Selected, nil) || !manual && (p.Catalog == nil || !validSelection(a.Selected, p.Catalog)) {
		return false
	}
	delete(s.queries, a.Slot)
	p.Selected = a.Selected
	if manual {
		p.publish(a.Selected)
	} else {
		p.publish(p.Catalog)
	}
	return true
}

func (s *gateway) connectLocked(a action) int {
	i := a.Slot
	creating := i == 0 && a.Base != ""
	if creating {
		i = len(s.Providers)
	}
	protected := s.agent != nil && !a.NoKey
	if i == 0 || protected && a.terminal == nil || len(a.Key) > 4096 || a.Key != "" && !validKey.MatchString(a.Key) || !protected && a.Key == "" && (i < len(codes) || !a.NoKey) || a.NoKey && (a.Key != "" || a.Keyring) {
		return 400
	}
	var old provider
	if !creating {
		old = s.Providers[i]
	}
	// A replacement must never orphan or overwrite a pending plaintext
	// keyring item. Only an explicit disconnect may forget that entry.
	if s.agent != nil && old.Keyring && !old.Sealed {
		return 409
	}
	p := provider{Base: a.Base, Name: a.Name, Variant: a.Variant, NoKey: a.NoKey, Manual: a.Manual, Keyring: a.Keyring, Code: old.Code, Selected: a.Selected}
	if i >= len(codes) && !creating && old.Code == "" {
		return 400
	}
	if p.Variant == "international" {
		p.Variant = ""
	}
	if i == mimo && p.Variant == "" {
		p.Variant = "singapore"
	}
	if !creating && i >= len(codes) && p.Base == "" {
		p.Base, p.Name, p.Manual = old.Base, old.Name, old.Manual
	}
	if !protected && (i == alibaba && !strings.HasPrefix(a.Key, "sk-sp-") || i == mimo && !strings.HasPrefix(a.Key, "tp-") && !strings.HasPrefix(a.Key, "ttp-") || i == stencil && !strings.HasPrefix(a.Key, "sk-omp-")) {
		return 400
	}
	if !validSelection(p.Selected, nil) || i <= fireworks && (p.Variant != "" || a.Selected != nil) || i >= openDesign && i < len(codes) && s.origins[openDesign] == "" {
		return 400
	}
	origin, ok := s.configure(i, p)
	if !ok {
		return 400
	}
	changed := !creating && (p.Base != old.Base || p.Variant != old.Variant)
	if old.Keyring && !a.Keyring && !changed && !a.NoKey {
		return 409
	}
	if !changed && a.Selected == nil {
		p.Selected = old.Selected
		if i == openDesign || i == stepfun {
			p.Manual = old.Manual
		}
	}
	if !changed {
		p.Updated = old.Updated
	}
	var sealed sealedKey
	if protected {
		if !s.unlock(a.terminal, true) {
			return 403
		}
		code := p.Code
		if creating || changed {
			code = s.nextCode(i)
			p.Code = code
		} else {
			code = s.code(i)
		}
		sealed.Binding = s.keyBinding(i, code, origin)
		cmd := append([]byte("K"), sealed.Binding...)
		var status byte
		sealed.Cipher, status = s.agent.exchange(append(cmd, 0), a.terminal)
		if status == '2' {
			return 204
		}
		if status != '1' {
			return 403
		}
		a.Key = sealed.reference()
		p.Sealed = true
		p.Keyring = s.Storage == "keyring"
	}
	rows, current := s.query(i, a.Key, &p, origin)
	if !current {
		return 409
	}
	if rows == nil || p.Confirm && (!p.Manual || i == stepfun) && a.Selected != nil && !validSelection(p.Selected, rows) {
		return 403
	}
	if creating {
		i = len(s.Providers)
	}
	if (creating || changed) && !protected {
		p.Code = s.nextCode(i)
	}
	p.publish(rows)
	p.Updated = time.Now()
	p.Attempt = p.Updated
	if creating {
		s.Providers = append(s.Providers, provider{})
		s.keys = append(s.keys, "")
		s.origins = append(s.origins, "")
	}
	if old.Sealed && (changed || a.NoKey) {
		if !s.removeSealed(s.code(i)) {
			return 503
		}
	} else if old.Keyring && (changed || a.NoKey) {
		if _, ok := s.vault("clear", s.code(i), ""); !ok {
			return 503
		}
	}
	if changed {
		clear(s.pending)
		for _, thread := range s.codex {
			thread.pending = proposal{}
		}
	}
	s.origins[i] = origin
	s.keys[i] = ""
	if protected {
		p.Disabled = true
		s.Providers[i] = p
		store, err := s.loadStore()
		if err != nil {
			return 503
		}
		store.Items[s.code(i)] = sealed.Cipher
		if !s.save() || !s.writeStore(store) {
			return 503
		}
		p.Disabled = false
	} else if a.Keyring {
		// Persist the disabled owner before a helper can commit the secret.
		p.Disabled = true
		s.Providers[i] = p
		if !s.storeCredential(i, a.Key) {
			return 503
		}
		p.Disabled = false
	} else {
		s.keys[i] = a.Key
	}
	s.Providers[i] = p
	return 200
}

func messagePath(slot int, path string) string {
	switch slot {
	case openCode:
		return "/anthropic" + path
	case zai:
		return "/api/anthropic" + path
	}
	return path
}
