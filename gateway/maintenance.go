package main

import (
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"time"
)

// No listener or signing authority is available in this mode. Only a
// local invocation holding the gateway lock may inspect public metadata,
// disable a route or run the existing update validator.
func (s *gateway) maintenance(recovery bool) bool {
	if recovery {
		if readInstall("dist").Version != "0.2.0" {
			return false
		}
	} else if child("check").Run() == nil {
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 4097))
	if err != nil || len(raw) > 4096 {
		return false
	}
	var a action
	if json.Unmarshal(raw, &a) != nil || a.Key != "" || a.Ticket != nil {
		return false
	}
	if recovery && a.Op != "latest" && a.Op != "upgrade" {
		return false
	}
	switch a.Op {
	case "status", "catalog", "disable", "storage", "latest", "upgrade":
	default:
		return false
	}
	if a.Op == "storage" {
		return json.NewEncoder(os.Stdout).Encode("unavailable") == nil
	}
	if a.Op == "status" || a.Op == "catalog" {
		return json.NewEncoder(os.Stdout).Encode(struct {
			state
			Available         []bool
			ProtectionBlocked bool
		}{s.state, make([]bool, len(s.Providers)), true}) == nil
	}
	if a.Op == "disable" {
		if a.Slot <= 0 || a.Slot >= len(s.Providers) || s.Frozen || a.Code != "" && a.Code != s.code(a.Slot) {
			return false
		}
		s.Providers[a.Slot].Disabled = true
		return s.save()
	}
	if pairHome != "@account" {
		return false
	}
	s.updates = &updates{dir: ".", current: readInstall("dist").Version, registry: npmRegistry, recovery: recovery}
	r := httptest.NewRequest("POST", "/control", strings.NewReader(string(raw)))
	w := httptest.NewRecorder()
	if a.Op == "upgrade" {
		pkg, err := s.updates.check(time.Now(), true)
		if err != nil || pkg.Version != a.Model {
			return false
		}
		return json.NewEncoder(os.Stdout).Encode(updateResult{Problem: s.applyUpdate(r.Context(), a.Model, a.Claude)}) == nil
	}
	s.updateControl(w, r, a)
	_, err = os.Stdout.Write(w.Body.Bytes())
	return err == nil
}
