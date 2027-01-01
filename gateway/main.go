package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/user"
	"regexp"
	"strconv"

	"time"
)

// Empty builds stay disabled. Only the staged package binds to the OS account.
var pairHome string

// The guest flag is separate from explicit account registration.
var codexHome string

// Account registration is explicit and can be added while Claude is running.
// The per-launch preference must never revoke an already admitted terminal.
func codexInstalled() bool {
	if pairHome != "@account" || codexHome != "" {
		return false
	}
	info, err := os.Lstat("codex.json")
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0077 == 0
}

func allowCodexGuest(bound, target string) bool {
	if labBuild {
		return bound == "" && target == ""
	}
	return bound == target && regexp.MustCompile("^/tmp/omb[.][a-zA-Z0-9]+/home$").MatchString(bound)
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--check-memory" {
		if pairHome != "@account" || !platformReady() || !memoryOnlySwap(os.ReadFile) {
			os.Exit(1)
		}
		return
	}
	inherited := len(os.Args) == 3 && os.Args[2] == "--handoff-v2" && pairHome == "@account"
	guest := len(os.Args) == 3 && os.Args[2] == "--codex-guest" && allowCodexGuest(pairHome, codexHome)
	connecting := len(os.Args) == 4 && (os.Args[2] == "--connect" || os.Args[2] == "--store" || os.Args[2] == "--configure")
	if codexHome != "" && (!allowCodexGuest(pairHome, codexHome) || (!guest && !connecting)) {
		os.Exit(1)
	}
	if !platformReady() || (!inherited && !connecting && !guest && len(os.Args) != 2) || os.Chdir(os.Args[1]) != nil {
		os.Exit(1)
	}
	g := newGateway(".")
	g.codexGuest = guest
	switch {
	case labBuild && pairHome == "":
		interfaces, err := net.Interfaces()
		if err != nil || len(interfaces) != 1 || interfaces[0].Name != "lo" {
			os.Exit(1)
		}
		g.origins = []string{"http://127.0.0.1:19000", "http://127.0.0.1:19001", "http://127.0.0.1:19002/provider", "http://127.0.0.1:19006", "http://127.0.0.1:19007/inference"}
		g.origins = append(g.origins, make([]string, len(codes)-len(g.origins))...)
	case !labBuild && pairHome != "":
		cwd, err := os.Getwd()
		home := pairHome
		if pairHome == "@account" {
			account, lookup := user.Current()
			if lookup != nil || !regexp.MustCompile("^/home/[a-zA-Z0-9._-]+$").MatchString(account.HomeDir) {
				os.Exit(1)
			}
			home = account.HomeDir
			g.vault = keyring
		} else if !regexp.MustCompile("^/tmp/omb[.][a-zA-Z0-9]+/home$").MatchString(home) {
			os.Exit(1)
		}
		if err != nil || !memoryOnlySwap(os.ReadFile) ||
			os.Getenv("HOME") != home || cwd != home+"/.local/share/openmodelbridge" {
			os.Exit(1)
		}
		if pairHome != "@account" && guest {
			clear(g.origins[openDesign:])
		}
		if pairHome != "@account" && !guest {
			g.restrictPair()
		}
	default:
		os.Exit(1)
	}
	if connecting {
		os.Exit(connectTerminal(os.Args[3], os.Args[2] == "--store", os.Args[2] == "--configure"))
	}
	lock := protectProcess(inherited)
	defer lock.Close()
	raw, err := os.ReadFile("state.json")
	if err != nil || json.Unmarshal(raw, &g.state) != nil || g.Sessions == nil {
		os.Exit(1)
	}
	if !g.loadProviders() {
		os.Exit(1)
	}
	pool := x509.NewCertPool()
	var pinned [2][]byte
	for i, file := range []string{"client.crt", "control.crt"} {
		data, err := os.ReadFile(file)
		block, _ := pem.Decode(data)
		if err != nil || block == nil || !pool.AppendCertsFromPEM(data) {
			os.Exit(1)
		}
		pinned[i] = block.Bytes
	}
	handler := func(w http.ResponseWriter, r *http.Request) {
		leaf := r.TLS.PeerCertificates[0].Raw
		if bytes.Equal(leaf, pinned[1]) {
			if r.Method != "POST" || r.URL.Path != "/control" {
				reject(w, 404)
				return
			}
			g.control(w, r)
			return
		}
		if !bytes.Equal(leaf, pinned[0]) || (g.updates != nil && g.updates.standby.Load()) {
			reject(w, 403)
			return
		}
		g.updates.touch()
		if r.URL.Path == "/v1/responses" && (labBuild || guest || codexInstalled()) {
			g.responses(w, r)
			return
		}
		if guest {
			reject(w, 403)
			return
		}
		g.messages(w, r)
	}
	server := http.Server{Addr: "127.0.0.1:19003", Handler: http.HandlerFunc(handler), ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: pool}, ErrorLog: log.New(io.Discard, "", 0)}
	cert, err := tls.LoadX509KeyPair("service.crt", "service.key")
	if err != nil {
		os.Exit(1)
	}
	server.TLSConfig.Certificates = []tls.Certificate{cert}
	var listener net.Listener
	if inherited {
		file := os.NewFile(3, "listener")
		listener, err = net.FileListener(file)
		file.Close()
	} else {
		listener, err = net.Listen("tcp", server.Addr)
	}
	if err != nil {
		os.Exit(1)
	}
	if pairHome == "@account" {
		gate := &gatedListener{TCPListener: listener.(*net.TCPListener)}
		listener = gate
		g.updates = &updates{dir: ".", current: readInstall("dist").Version, registry: npmRegistry, listener: gate, lock: lock}
		if inherited {
			var keys []string
			if json.NewDecoder(os.Stdin).Decode(&keys) != nil || len(keys) != 5 && len(keys) != len(g.keys) {
				os.Exit(1)
			}
			copy(g.keys, keys)
			os.Stdout.Write([]byte{1})
			var commit [1]byte
			if n, _ := os.Stdin.Read(commit[:]); n != 1 || commit[0] != 1 {
				os.Exit(1)
			}
			g.updates.current = readInstall("dist").Version
			g.updates.standby.Store(true)
			go func() {
				if _, err := io.ReadFull(os.Stdin, commit[:]); err != nil || commit[0] != 2 {
					os.Exit(1)
				}
				if _, err := os.Stdout.Write([]byte{2}); err != nil {
					os.Exit(1)
				}
				if _, err := io.ReadFull(os.Stdin, commit[:]); err != nil || commit[0] != 3 {
					os.Exit(1)
				}
				os.Stdin.Close()
				os.Stdout.Close()
				g.updates.standby.Store(false)
			}()
		}
	}
	if server.ServeTLS(listener, "", "") != nil {
		os.Exit(1)
	}
}

type action struct {
	Claude, Conversation      string
	Op, Session, Model, Key   string
	From, Requested, Source   string
	Slot                      int
	Keyring, NoKey, Manual    bool
	Name, Base, Variant, Code string
	Selected                  []string
}

func (s *gateway) control(w http.ResponseWriter, r *http.Request) {
	var a action
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&a) != nil {
		reject(w, 400)
		return
	}
	if s.updates != nil {
		if s.updates.standby.Load() {
			if a.Op != "health" {
				reject(w, http.StatusServiceUnavailable)
				return
			}
			json.NewEncoder(w).Encode(health{os.Getpid(), s.updates.current})
			return
		}
		switch a.Op {
		case "catalog":
			s.updates.touch()
		case "latest", "upgrade":
			s.updateControl(w, r, a)
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i := a.Slot
	if s.codexGuest {
		switch a.Op {
		case "status", "catalog", "connect", "refresh", "disable", "enable", "disconnect",
			"codex-start", "codex-prepare", "codex-selection", "codex-cancel", "codex-leave":
		default:
			reject(w, 403)
			return
		}
	}
	creating := a.Op == "connect" && i == 0 && a.Base != ""
	if i < 0 || i >= len(s.Providers) || s.origins[i] == "" || creating && s.origins[openDesign] == "" ||
		(a.Keyring && (s.vault == nil || a.Op != "connect" || i == native && !creating)) ||
		(a.Code != "" && s.code(i) != a.Code) || (i >= openDesign && a.Op != "status" && a.Op != "catalog" && a.Op != "storage" && a.Code == "" && s.Providers[i].Code != "") {
		reject(w, 400)
		return
	}
	if s.Frozen && a.Op != "grant" && a.Op != "status" && a.Op != "freeze" && a.Op != "cancel" && a.Op != "revoke" && a.Op != "purge" && a.Op != "verify" {
		reject(w, 409)
		return
	}
	switch a.Op {
	case "storage":
		if s.vault == nil || i == native && s.origins[openDesign] == "" {
			reject(w, 400)
			return
		}
		code := s.code(i)
		if i == native {
			code = "custom" + strconv.FormatUint(s.NextRoute+1, 10)
		}
		mode, ok := s.vault("probe", code, "")
		if !ok || (s.Providers[i].Keyring && mode != "keyring") {
			mode = "unavailable"
		}
		json.NewEncoder(w).Encode(mode)
		return
	case "codex-start", "codex-prepare", "codex-selection", "codex-cancel", "codex-leave":
		if (!labBuild && !s.codexGuest && !codexInstalled()) || !s.codexControl(a) {
			reject(w, 403)
			return
		}
		io.WriteString(w, "{}")
		return
	case "speed":
		rec := s.Sessions[a.Session]
		if rec.Model == a.Model {
			json.NewEncoder(w).Encode(rec.last)
		} else {
			json.NewEncoder(w).Encode(speed{})
		}
		return
	case "status":
	case "start":
		if !s.start(a) {
			reject(w, 409)
			return
		}
	case "freeze", "cancel", "grant", "revoke":
		if s.active != 0 || (a.Op == "freeze" && s.updates != nil && s.updates.applying.Load()) {
			reject(w, 409)
			return
		}
		s.grant = ""
		clear(s.pending)
		clear(s.fresh)
		clear(s.codex)
		if a.Op == "grant" {
			v, ok := s.Sessions[a.Session]
			if !s.Frozen || !ok || v.NativeOnly || !validSession.MatchString(a.Session) {
				reject(w, 409)
				return
			}
			v.Verified = false
			v.NativeTurn = false
			s.Sessions[a.Session] = v
			s.grant = a.Session
		} else if a.Op == "freeze" || a.Op == "cancel" {
			s.Frozen = a.Op == "freeze"
		}
	case "verify":
		rec, ok := s.Sessions[a.Session]
		if !s.Frozen || !ok || !rec.NativeTurn || s.active != 0 || s.grant != "" {
			reject(w, 409)
			return
		}
		rec.Verified = true
		s.Sessions[a.Session] = rec
	case "purge":
		for _, rec := range s.Sessions {
			if !rec.NativeOnly && !rec.Verified {
				reject(w, 409)
				return
			}
		}
		if !s.Frozen || s.active != 0 || s.grant != "" {
			reject(w, 409)
			return
		}
		for n := 1; n < len(s.Providers); n++ {
			if s.Providers[n].Keyring {
				if _, ok := s.vault("clear", s.code(n), ""); !ok {
					reject(w, 503)
					return
				}
			}
			s.Providers[n] = provider{}
			if n >= len(codes) {
				s.origins[n] = ""
			}
			s.keys[n] = ""
		}
	case "prepare", "selection":
		if !s.switchModel(a) {
			reject(w, 409)
			return
		}
	case "connect", "refresh", "disable", "disconnect", "enable", "select", "rename":
		if i == 0 && !creating {
			reject(w, 400)
			return
		}
		p := &s.Providers[i]
		switch a.Op {
		case "connect":
			if status := s.connect(a); status != 200 {
				reject(w, status)
				return
			}
		case "select":
			if !s.selectModels(a) {
				reject(w, 400)
				return
			}
		case "rename":
			if i < len(codes) || !validName.MatchString(a.Name) {
				reject(w, 400)
				return
			}
			p.Name = a.Name
		case "disable":
			p.Disabled = true
		case "disconnect":
			if p.Keyring {
				if _, ok := s.vault("clear", s.code(i), ""); !ok {
					reject(w, 503)
					return
				}
			}
			if i >= len(codes) {
				s.origins[i] = ""
				*p = provider{}
			} else if i > fireworks {
				*p = provider{Code: p.Code, Variant: p.Variant}
			} else {
				*p = provider{}
			}
			s.keys[i] = ""
		case "enable", "refresh":
			if a.Op == "enable" {
				p.Disabled = false
			}
			if !s.fetch(i, true) {
				if a.Op == "enable" {
					p.Disabled = true
				}
				s.save()
				reject(w, 503)
				return
			}
		}
	case "catalog":
		for n := 1; n < len(s.Providers); n++ {
			s.fetch(n, false)
		}
	default:
		reject(w, 400)
		return
	}
	if a.Op != "status" && a.Op != "prepare" && a.Op != "start" && !s.save() {
		s.Frozen = true
		reject(w, 500)
		return
	}
	connected := ""
	if a.Op == "connect" {
		if creating {
			i = len(s.Providers) - 1
		}
		connected = s.code(i)
	}
	available := make([]bool, len(s.Providers))
	available[0] = true
	for i := 1; i < len(s.Providers); i++ {
		if p := s.Providers[i]; p.Keyring && !p.Disabled {
			_, available[i] = s.vault("available", s.code(i), "")
		} else {
			available[i] = s.ready(i, s.credential(i))
		}
	}
	json.NewEncoder(w).Encode(struct {
		state
		Available []bool
		PID       int
		Connected string `json:",omitempty"`
	}{s.state, available, os.Getpid(), connected})
}
