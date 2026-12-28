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
	connecting := len(os.Args) == 4 && (os.Args[2] == "--connect" || os.Args[2] == "--store")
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
		g.origins = [len(codes)]string{"http://127.0.0.1:19000", "http://127.0.0.1:19001", "http://127.0.0.1:19002/provider", "http://127.0.0.1:19006", "http://127.0.0.1:19007/inference"}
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
		if pairHome != "@account" && !guest {
			g.restrictPair()
		}
	default:
		os.Exit(1)
	}
	if connecting {
		os.Exit(connectTerminal(os.Args[3], os.Args[2] == "--store"))
	}
	lock := protectProcess(inherited)
	defer lock.Close()
	raw, err := os.ReadFile("state.json")
	if err != nil || json.Unmarshal(raw, &g.state) != nil || g.Sessions == nil {
		os.Exit(1)
	}
	for i, p := range g.Providers {
		if (p.Keyring && (i == native || g.vault == nil)) || (g.origins[i] == "" && len(p.Models) > 0) {
			os.Exit(1)
		}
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
			if json.NewDecoder(os.Stdin).Decode(&g.keys) != nil {
				os.Exit(1)
			}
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
	Claude                  string
	Op, Session, Model, Key string
	From, Requested, Source string
	Slot                    int
	Keyring                 bool
}

func (s *gateway) control(w http.ResponseWriter, r *http.Request) {
	var a action
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&a) != nil {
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
	if i < 0 || i >= len(codes) || s.origins[i] == "" || (a.Keyring && (s.vault == nil || a.Op != "connect" || i == native)) {
		reject(w, 400)
		return
	}
	if s.Frozen && a.Op != "grant" && a.Op != "status" && a.Op != "freeze" && a.Op != "cancel" && a.Op != "revoke" && a.Op != "purge" && a.Op != "verify" {
		reject(w, 409)
		return
	}
	switch a.Op {
	case "storage":
		if i == native || s.vault == nil {
			reject(w, 400)
			return
		}
		mode, ok := s.vault("probe", i, "")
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
		for n := 1; n < len(codes); n++ {
			if s.Providers[n].Keyring {
				if _, ok := s.vault("clear", n, ""); !ok {
					reject(w, 503)
					return
				}
			}
			s.Providers[n] = provider{}
			s.keys[n] = ""
		}
	case "prepare", "selection":
		if !s.switchModel(a) {
			reject(w, 409)
			return
		}
	case "connect", "refresh", "disable", "disconnect", "enable":
		if i == 0 {
			reject(w, 400)
			return
		}
		p := &s.Providers[i]
		switch a.Op {
		case "connect":
			if len(a.Key) > 4096 || !validKey.MatchString(a.Key) {
				reject(w, 400)
				return
			}
			if p.Keyring && !a.Keyring {
				reject(w, 409)
				return
			}
			rows := s.catalog(i, a.Key)
			if rows == nil {
				reject(w, 403)
				return
			}
			if a.Keyring {
				if !s.storeCredential(i, a.Key) {
					reject(w, 503)
					return
				}
				s.keys[i] = ""
			} else {
				s.keys[i] = a.Key
			}
			now := time.Now()
			*p = provider{Keyring: a.Keyring, Updated: now, Attempt: now, Models: rows}
		case "disable":
			p.Disabled = true
		case "disconnect":
			if p.Keyring {
				if _, ok := s.vault("clear", i, ""); !ok {
					reject(w, 503)
					return
				}
			}
			*p = provider{}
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
		for n := 1; n < len(codes); n++ {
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
	available := [len(codes)]bool{true}
	for i := 1; i < len(codes); i++ {
		if p := s.Providers[i]; p.Keyring && !p.Disabled {
			_, available[i] = s.vault("available", i, "")
		} else {
			available[i] = s.credential(i) != ""
		}
	}
	json.NewEncoder(w).Encode(struct {
		state
		Available [len(codes)]bool
		PID       int
	}{s.state, available, os.Getpid()})
}
