package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// These indices are also the on-disk provider order and the update handoff order.
const (
	native = iota
	cheaper
	commandCode
	routerPlus
	fireworks
)

var codes = [...]string{"native", "ci", "cc", "rp", "fw"}
var validID = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,180}$")
var validSession = regexp.MustCompile("^[A-Za-z0-9-]{1,128}$")
var validKey = regexp.MustCompile("^[!-~]+$")

type provider struct {
	Models   []string
	Updated  time.Time
	Attempt  time.Time
	Keyring  bool
	Stale    bool
	Disabled bool
}
type record struct {
	last       speed
	Model      string
	NativeOnly bool `json:",omitempty"`
	Revision   uint64
	NativeTurn bool
	Verified   bool
}
type state struct {
	Providers [len(codes)]provider
	Sessions  map[string]record
	Frozen    bool
}
type gateway struct {
	state
	updates *updates
	mu      sync.Mutex
	dir     string
	origins [len(codes)]string
	keys    [len(codes)]string
	vault   func(string, int, string) (string, bool)
	client  http.Client
	pending map[string]proposal
	fresh   map[string]startup
	grant   string
	active  int
	codex   map[string]*codexThread

	codexGuest bool
}

func newGateway(dir string) *gateway {
	return &gateway{dir: dir, pending: make(map[string]proposal), fresh: make(map[string]startup), state: state{Sessions: map[string]record{}},
		origins: [len(codes)]string{"https://api.anthropic.com", "https://api.cheaperinference.com", "https://api.commandcode.ai/provider", "https://api.routerplus.com", "https://api.fireworks.ai/inference"},
		client: http.Client{Timeout: 10 * time.Minute, Transport: &http.Transport{MaxIdleConnsPerHost: 12, IdleConnTimeout: 60 * time.Second},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

// No third destination is available during two-provider validation.
func (s *gateway) restrictPair() {
	clear(s.origins[commandCode:])
}
func (s *gateway) save() bool {
	b, err := json.Marshal(s.state)
	if err != nil {
		return false
	}
	f, err := os.CreateTemp(s.dir, ".state-")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	syncErr := f.Sync()
	closeErr := f.Close()
	if err != nil || syncErr != nil || closeErr != nil || os.Rename(f.Name(), filepath.Join(s.dir, "state.json")) != nil {
		return false
	}
	d, err := os.Open(s.dir)
	if err != nil {
		return false
	}
	defer d.Close()
	return d.Sync() == nil
}
func (s *gateway) route(id string) (int, string) {
	if id == "claude-sonnet-5-6" || id == "claude-sonnet-4-6" || id == "claude-opus-4-6" || id == "claude-haiku-4-5-20251001" {
		return 0, id
	}
	for i := 1; i < len(codes); i++ {
		if s.origins[i] == "" {
			continue
		}
		for _, m := range s.Providers[i].Models {
			if "omb/"+codes[i]+"/"+m == id {
				return i, m
			}
		}
	}
	return -1, ""
}

// Record ownership before writing outside state.json. After an interrupted
// store, disconnect and uninstall can still find the item without routing it.
func (s *gateway) storeCredential(i int, key string) bool {
	mode, ok := s.vault("probe", i, "")
	if !ok || mode != "keyring" {
		return false
	}
	p := &s.Providers[i]
	old := *p
	p.Keyring, p.Disabled = true, true
	if !s.save() {
		*p = old
		return false
	}
	// Once the helper starts, even a nonzero exit can follow a committed
	// write. Keep the disabled reference until success or explicit removal.
	s.keys[i] = ""
	_, ok = s.vault("store", i, key)
	return ok
}

func (s *gateway) credential(i int) string {
	p := s.Providers[i]
	if s.origins[i] == "" || p.Disabled {
		return ""
	}
	if p.Keyring {
		v, ok := s.vault("lookup", i, "")
		if !ok || len(v) > 4096 || !validKey.MatchString(v) {
			return ""
		}
		return v
	}
	return s.keys[i]
}
func auth(req *http.Request, i int, key string) {
	if i == cheaper || i == routerPlus {
		req.Header.Set("X-Api-Key", key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
}

func (s *gateway) refresh(i int, manual bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fetch(i, manual)
}
func (s *gateway) fetch(i int, manual bool) bool {
	p := &s.Providers[i]
	if !manual && time.Since(p.Updated) >= 0 && time.Since(p.Updated) < 24*time.Hour {
		return true
	}
	if !manual && p.Stale && time.Since(p.Attempt) < 24*time.Hour {
		return false
	}
	key := s.credential(i)
	if key == "" {
		return false
	}
	p.Stale = true
	p.Attempt = time.Now()
	rows := s.catalog(i, key)
	if rows == nil {
		return false
	}
	p.Models = rows
	p.Updated = time.Now()
	p.Stale = false
	return s.save()
}
