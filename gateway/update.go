package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/mod/semver"
	"golang.org/x/sys/unix"
)

const npmRegistry = "https://registry.npmjs.org"
const interval = 6 * time.Hour
const maxArchive = 16 << 20

type release struct {
	Name, Version string
	Dist          struct{ Integrity, Tarball string }
}
type installation struct {
	Version, Protocol, Plugin, Claude, Node, Platform string
}
type updateNotice struct {
	Checked         int64
	Current, Latest string
}

// Pause accepts without closing the socket or the authenticated upgrade
// connection. No two gateways may admit work on the same state file.
type gatedListener struct {
	*net.TCPListener
	gate sync.RWMutex
}

func (l *gatedListener) Accept() (net.Conn, error) {
	for {
		l.gate.RLock()
		c, err := l.TCPListener.Accept()
		l.gate.RUnlock()
		if !errors.Is(err, os.ErrDeadlineExceeded) {
			return c, err
		}
	}
}

func (l *gatedListener) pause() bool {
	if l.SetDeadline(time.Now()) != nil {
		return false
	}
	l.gate.Lock()
	if l.SetDeadline(time.Time{}) != nil {
		l.gate.Unlock()
		return false
	}
	return true
}

type health struct {
	PID     int
	Version string
}

type updates struct {
	recovery                    bool
	agent                       *agent
	listener                    *gatedListener
	lock                        *os.File
	dir, registry, current      string
	mu                          sync.Mutex
	offer                       release
	timer                       *time.Timer
	checking, applying, standby atomic.Bool
}

func newer(current, latest string) bool {
	v := "v" + latest
	return semver.IsValid("v"+current) && semver.IsValid(v) && strings.Count(latest, ".") >= 2 &&
		semver.Prerelease(v) == "" && semver.Canonical(v) == v && semver.Compare(v, "v"+current) > 0
}

// Never inherit client headers, proxies, cookies or redirects from inference.
func registryGet(ctx context.Context, url string, limit int64) ([]byte, error) {
	c := http.Client{Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errors.New("registry unavailable")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("registry response too large")
	}
	return data, err
}

func (u *updates) touch() {
	if u == nil || !u.checking.CompareAndSwap(false, true) {
		return
	}
	go func() { defer u.checking.Store(false); u.check(time.Now(), false) }()
}

func (u *updates) check(now time.Time, force bool) (release, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	var cache updateNotice
	path := filepath.Join(u.dir, "updates.json")
	raw, _ := os.ReadFile(path)
	json.Unmarshal(raw, &cache)
	remaining := time.Unix(cache.Checked, 0).Add(interval).Sub(now)
	if !force && remaining > 0 && remaining <= interval {
		u.schedule(remaining)
		return u.offer, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var latest release
	raw, err := registryGet(ctx, u.registry+"/openmodelbridge/latest", 1<<20)
	valid := err == nil && json.Unmarshal(raw, &latest) == nil && latest.Name == "openmodelbridge" &&
		semver.IsValid("v"+latest.Version) && semver.Canonical("v"+latest.Version) == "v"+latest.Version && semver.Prerelease("v"+latest.Version) == ""
	u.offer = release{}
	cache = updateNotice{Checked: now.Unix(), Current: u.current}
	if valid {
		u.offer = latest
		if newer(u.current, latest.Version) {
			cache.Latest = latest.Version
		}
	}
	// Failures also consume this interval. A manual check always bypasses the cache.
	data, _ := json.Marshal(cache)
	if os.WriteFile(path+".tmp", data, 0600) == nil {
		os.Rename(path+".tmp", path)
	}
	u.schedule(interval)
	if !valid {
		return release{}, errors.New("registry unavailable")
	}
	return latest, nil
}

func (u *updates) schedule(delay time.Duration) {
	if u.timer != nil {
		u.timer.Stop()
	}
	u.timer = time.AfterFunc(delay, func() {
		lock, err := exclusive(u.dir)
		if err == nil {
			lock.Close()
			return
		}
		u.touch()
	})
}

var distFile = regexp.MustCompile("^package/dist/([a-zA-Z0-9_-]+[.]js|gateway|protected|package[.]json)$")
var codexFile = regexp.MustCompile("^package/dist/(codex-guest[.](mjs|py)|ws/(LICENSE|package[.]json|index[.]js|lib/[a-zA-Z0-9_-]+[.]js))$")
var pluginFile = regexp.MustCompile(`^package/plugin/([.]claude-plugin/plugin[.]json|hooks/(hooks[.]json|[A-Za-z0-9_-]+[.]js))$`)

func readInstall(dir string) installation {
	var m installation
	data, _ := os.ReadFile(filepath.Join(dir, "package.json"))
	if json.Unmarshal(data, &m) != nil {
		return installation{}
	}
	return m
}

// Stage only regular runtime files. Never unpack paths or run package scripts.
func stage(dir string, pkg release, data []byte, claude string) error {
	bad := errors.New("invalid or incompatible package")
	hash := sha512.Sum512(data)
	if pkg.Dist.Integrity != "sha512-"+base64.StdEncoding.EncodeToString(hash[:]) {
		return bad
	}
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return bad
	}
	defer gz.Close()
	stream := tar.NewReader(io.LimitReader(gz, 48<<20))
	next := filepath.Join(dir, "candidate")
	if os.RemoveAll(next) != nil || os.Mkdir(next, 0700) != nil {
		return bad
	}
	var manifest struct {
		Name, Version string
		OS, CPU       []string
		Repository    struct{ URL string }
	}
	for {
		h, err := stream.Next()
		if err == io.EOF {
			break
		}
		if err != nil || h.Typeflag != tar.TypeReg || h.Size > maxArchive {
			return bad
		}
		if h.Name == "package/package.json" {
			if h.Size > 65536 || json.NewDecoder(stream).Decode(&manifest) != nil {
				return bad
			}
			continue
		}
		var name string
		switch {
		case pluginFile.MatchString(h.Name):
			name = strings.TrimPrefix(h.Name, "package/")
			if h.Size > 1<<20 || os.MkdirAll(filepath.Dir(filepath.Join(next, name)), 0700) != nil {
				return bad
			}
		case strings.HasPrefix(h.Name, "package/plugin/"):
			return bad
		case codexFile.MatchString(h.Name):
			name = strings.TrimPrefix(h.Name, "package/dist/")
			if h.Size > 1<<20 || os.MkdirAll(filepath.Dir(filepath.Join(next, name)), 0700) != nil {
				return bad
			}
		case distFile.MatchString(h.Name):
			name = filepath.Base(h.Name)
		default:
			continue
		}
		out, err := os.OpenFile(filepath.Join(next, name), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0700)
		if err != nil {
			return bad
		}
		_, err = io.Copy(out, stream)
		if out.Close() != nil || err != nil {
			return bad
		}
	}
	if manifest.Name != "openmodelbridge" || manifest.Version != pkg.Version || len(manifest.OS) != 1 || manifest.OS[0] != "linux" ||
		len(manifest.CPU) != 1 || manifest.CPU[0] != "x64" || manifest.Repository.URL != "git+https://github.com/termsquad/openmodelbridge.git" {
		return bad
	}
	old := filepath.Join(dir, "dist")
	expected := readInstall(old)
	if expected.Protocol != "2" || !newer(expected.Version, pkg.Version) {
		return bad
	}
	expected.Version = pkg.Version
	expected.Claude = claude
	candidate := readInstall(next)
	// The installed validator checks the new digest against the extracted
	// files and runs Claude's plugin checks before the runtime can be swapped.
	expected.Plugin = candidate.Plugin
	if _, err := os.Stat(filepath.Join(next, "protected")); err != nil {
		return bad
	}
	if _, err := os.Stat(filepath.Join(next, "claude-transport.js")); err != nil {
		return bad
	}
	if _, err := os.Stat(filepath.Join(next, "migrate-transport.js")); err != nil {
		return bad
	}
	if candidate != expected || candidate.Plugin == "" {
		return bad
	}
	for _, name := range []string{"launch.js", "omb.js", "codex-launch.js"} {
		src, err := os.ReadFile(filepath.Join(old, name))
		head, _, ok := bytes.Cut(src, []byte("\n"))
		file := filepath.Join(next, name)
		js, e := os.ReadFile(file)
		if err != nil || e != nil || !ok || !bytes.HasPrefix(head, []byte("#!/")) || !bytes.HasPrefix(js, []byte("#!/usr/bin/env node\n")) {
			return bad
		}
		if os.WriteFile(file, bytes.Replace(js, []byte("#!/usr/bin/env node"), head, 1), 0700) != nil {
			return bad
		}
	}
	return nil
}

type updateResult struct{ Current, Latest, Problem string }

func (s *gateway) updateControl(w http.ResponseWriter, r *http.Request, a action) {
	u := s.updates
	answer := updateResult{Current: u.current}
	if a.Op == "latest" {
		pkg, err := u.check(time.Now(), true)
		if err != nil {
			answer.Problem = "offline"
		} else if newer(u.current, pkg.Version) {
			answer.Latest = pkg.Version
		}
	} else if !u.applying.CompareAndSwap(false, true) {
		answer.Problem = "busy"
	} else {
		defer u.applying.Store(false)
		answer.Problem = s.applyUpdate(r.Context(), a.Model, a.Claude)
		if answer.Problem == "" {
			// Flush the authenticated response before retiring the old server.
			w.Header().Set("Content-Length", "2")
			w.Write([]byte("{}"))
			http.NewResponseController(w).Flush()
			// The native worker receives a parent-death signal. Wait for
			// the queued response to cross TLS before exiting the gateway.
			if conn, ok := r.Context().Value(connContextKey{}).(*securedConn); ok {
				conn.Close()
				select {
				case <-conn.done:
				case <-time.After(4 * time.Second):
				}
			}
			os.Exit(0)
		}
	}
	json.NewEncoder(w).Encode(answer)
}

func (s *gateway) applyUpdate(ctx context.Context, version, claude string) string {
	if !regexp.MustCompile(`^(0|[1-9][0-9]*)([.](0|[1-9][0-9]*)){2}$`).MatchString(claude) {
		return "invalid"
	}
	u := s.updates
	u.mu.Lock()
	pkg := u.offer
	u.mu.Unlock()
	if !newer(u.current, version) || version != pkg.Version {
		return "changed"
	}
	lock, err := exclusive(u.dir)
	if err != nil {
		return "busy"
	}
	s.mu.Lock()
	frozen := s.Frozen
	s.mu.Unlock()
	lock.Close()
	if frozen {
		return "busy"
	}
	url := u.registry + "/openmodelbridge/-/openmodelbridge-" + version + ".tgz"
	if pkg.Dist.Tarball != url {
		return "invalid"
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	data, err := registryGet(ctx, url, maxArchive)
	if err != nil {
		return "download"
	}
	defer os.RemoveAll("candidate")
	if stage(u.dir, pkg, data, claude) != nil {
		return "invalid"
	}
	// Check the launcher policy itself before transferring any RAM keys.
	js, err := os.ReadFile("candidate/launch.js")
	if err != nil {
		return "invalid"
	}
	head, _, _ := strings.Cut(string(js), "\n")
	node := strings.TrimPrefix(head, "#!")
	const probe = `
		import { readFileSync } from 'node:fs'
		import { resolve } from 'node:path'
		import { supported } from './candidate/compatibility.js'
		import './candidate/launch.js'
		import './candidate/omb.js'
		import './candidate/retire.js'
		import './candidate/codex-launch.js'
		import './candidate/codex-session.js'
		import './candidate/codex-controls.js'
		import './candidate/ws/index.js'
		for (const ext of ['py', 'mjs']) {
			if (!readFileSync('candidate/codex-guest.' + ext).length) throw Error()
		}
		import { preparePlugin } from './dist/plugin.js'
		const { original } = JSON.parse(readFileSync('install.json'))
		if (original) preparePlugin(resolve('candidate'), original)
		process.stdout.write(supported)`
	// Keep the set of registered clients fixed from plugin binding through
	// activation. A concurrent Claude addition changes the required hooks.
	lock, err = exclusive(u.dir)
	if err != nil {
		return "busy"
	}
	defer lock.Close()
	pin, err := exec.CommandContext(ctx, node, "--input-type=module", "--eval", probe).Output()
	if err != nil || string(pin) != readInstall("candidate").Claude {
		return "invalid"
	}
	s.mu.Lock()
	if s.active != 0 || s.Frozen {
		s.mu.Unlock()
		return "busy"
	}
	// Older v2 gateways only understand five slots. Never let one truncate
	// an expanded state or take ownership of credentials it cannot restore.
	var schema struct{ Providers int }
	raw, err := os.ReadFile("candidate/package.json")
	if err != nil || json.Unmarshal(raw, &schema) != nil {
		s.mu.Unlock()
		return "invalid"
	}
	keys := s.keys
	if schema.Providers < len(codes) {
		if len(keys) > len(codes) || s.NextRoute != 0 {
			s.mu.Unlock()
			return "invalid"
		}
		for i := openDesign; i < len(codes); i++ {
			if s.Providers[i].Keyring || len(s.Providers[i].Models) > 0 || keys[i] != "" || s.Providers[i].Variant != "" {
				s.mu.Unlock()
				return "invalid"
			}
		}
		if len(keys) < 5 {
			s.mu.Unlock()
			return "invalid"
		}
	}
	if !u.handoff(ctx, version, node) {
		s.mu.Unlock()
		return "rollback"
	}
	// Keep queued requests on existing connections fenced until updateControl
	// flushes the response and exits. Only the child can mutate state now.
	return ""
}

// The existing process owns the listener, lock and RAM keys until the new
// executable validates its state and TLS configuration. No secret crosses HTTP.
func (u *updates) handoff(ctx context.Context, version, node string) bool {
	renewal := node == ""
	if !renewal && exec.CommandContext(ctx, node, "candidate/cli.js", "--help").Run() != nil {
		return false
	}
	if u.agent == nil {
		// Exclusive maintenance with no live credentials or listener.
		if ctx.Err() != nil || exchange("dist", "candidate") != nil {
			return false
		}
		reported, err := exec.CommandContext(ctx, node, "dist/cli.js", "--version").Output()
		if err == nil && strings.TrimSpace(string(reported)) == version {
			return true
		}
		if exchange("dist", "candidate") != nil {
			os.Exit(1)
		}
		return false
	}
	// Passing an ExtraFile through exec can clear O_NONBLOCK on the
	// shared socket even if exec fails. Stop Accept before duplicating it.
	if ctx.Err() != nil || !u.listener.pause() {
		return false
	}
	committed := false
	defer func() {
		if !committed {
			u.listener.gate.Unlock()
		}
	}()
	socket, err := u.listener.File()
	if err != nil {
		return false
	}
	defer socket.Close()
	defer func() {
		if !committed && restoreSocket(socket) != nil {
			// A blocking accept cannot safely be paused for a later upgrade.
			os.Exit(1)
		}
	}()
	cwd, err := os.Getwd()
	if err != nil {
		return false
	}
	sender, receiver, err := pair(unix.SOCK_SEQPACKET)
	if err != nil {
		return false
	}
	defer sender.Close()
	defer receiver.Close()
	cmd := exec.Command("./candidate/gateway", cwd, "--handoff-v3")
	if renewal {
		cmd = exec.Command("./dist/gateway", cwd, "--renew")
	}
	cmd.ExtraFiles = []*os.File{socket, u.lock, receiver}
	input, err := cmd.StdinPipe()
	if err != nil {
		return false
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return false
	}
	defer output.Close()
	if cmd.Start() != nil {
		return false
	}
	receiver.Close()
	swapped := false
	defer func() {
		if !committed {
			cmd.Process.Kill()
			cmd.Wait()
			if swapped && (!activate(u.agent.root) || !renewal && exchange("dist", "candidate") != nil) {
				// Never delete a possible rollback copy on filesystem failure.
				os.Exit(1)
			}
		}
	}()
	ready := make(chan bool, 1)
	go func() {
		var response [1]byte
		var request [1]byte
		if _, err := io.ReadFull(output, request[:]); err != nil || request[0] != 1 {
			ready <- false
			return
		}
		if _, ok := u.agent.call([]byte("T"), sender); !ok {
			ready <- false
			return
		}
		n, _ := output.Read(response[:])
		ready <- n == 1 && response[0] == 1
	}()
	select {
	case ok := <-ready:
		if !ok {
			return false
		}
	case <-ctx.Done():
		return false
	case <-time.After(5 * time.Second):
		return false
	}
	if ctx.Err() != nil || !renewal && exchange("dist", "candidate") != nil {
		return false
	}
	swapped = true
	// Exercise the permanent path after exchange, while the old process
	// still owns the listener and new launches are excluded.
	if !renewal {
		reported, err := exec.CommandContext(ctx, node, "dist/cli.js", "--version").Output()
		if err != nil || strings.TrimSpace(string(reported)) != version || ctx.Err() != nil {
			return false
		}
	}
	if _, err = input.Write([]byte{1}); err != nil {
		return false
	}
	probe, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var live health
	if !localControl(probe, action{Op: "health"}, &live) || live.PID != cmd.Process.Pid || live.Version != version || probe.Err() != nil {
		return false
	}
	if _, err = input.Write([]byte{2}); err != nil {
		return false
	}
	go func() {
		var ack [1]byte
		_, err := io.ReadFull(output, ack[:])
		ready <- err == nil && ack[0] == 2
	}()
	select {
	case ok := <-ready:
		if ok && ctx.Err() == nil {
			_, err = input.Write([]byte{3})
			committed = err == nil
		}
	case <-probe.Done():
	}
	if committed {
		os.RemoveAll(u.agent.root)
	}
	return committed
}

// Renew only while idle. The same handoff validates the replacement and
// transfers the unlock state before the old generation is retired.
func (s *gateway) renew() {
	u := s.updates
	if !u.applying.CompareAndSwap(false, true) {
		time.AfterFunc(time.Hour, s.renew)
		return
	}
	defer u.applying.Store(false)
	lock, err := exclusive(u.dir)
	if err == nil {
		defer lock.Close()
		s.mu.Lock()
		defer s.mu.Unlock()
		if !s.Frozen && s.active == 0 && !u.standby.Load() {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if u.handoff(ctx, u.current, "") {
				os.Exit(0)
			}
		}
	}
	time.AfterFunc(time.Hour, s.renew)
}
