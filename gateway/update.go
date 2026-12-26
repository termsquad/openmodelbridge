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
type updates struct {
	listener               *net.TCPListener
	lock                   *os.File
	dir, registry, current string
	mu                     sync.Mutex
	offer                  release
	timer                  *time.Timer
	checking, applying     atomic.Bool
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
	raw, err := registryGet(ctx, u.registry+"/openccmodels/latest", 1<<20)
	valid := err == nil && json.Unmarshal(raw, &latest) == nil && latest.Name == "openccmodels" &&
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

var distFile = regexp.MustCompile("^package/dist/([a-zA-Z0-9_-]+[.]js|gateway|package[.]json)$")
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
	if manifest.Name != "openccmodels" || manifest.Version != pkg.Version || len(manifest.OS) != 1 || manifest.OS[0] != "linux" ||
		len(manifest.CPU) != 1 || manifest.CPU[0] != "x64" || manifest.Repository.URL != "git+https://github.com/termsquad/openccmodels.git" {
		return bad
	}
	old := filepath.Join(dir, "dist")
	expected := readInstall(old)
	if expected.Protocol != "1" || !newer(expected.Version, pkg.Version) {
		return bad
	}
	expected.Version = pkg.Version
	// Older control clients cannot authorize a change of the Claude pin.
	if claude != "" {
		if !regexp.MustCompile(`^(0|[1-9][0-9]*)([.](0|[1-9][0-9]*)){2}$`).MatchString(claude) {
			return bad
		}
		expected.Claude = claude
	}
	candidate := readInstall(next)
	// The installed validator checks the new digest against the extracted
	// files and runs Claude's plugin checks before the runtime can be swapped.
	expected.Plugin = candidate.Plugin
	if candidate != expected || candidate.Plugin == "" {
		return bad
	}
	for _, name := range []string{"launch.js", "occ.js"} {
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
			os.Exit(0)
		}
	}
	json.NewEncoder(w).Encode(answer)
}

func (s *gateway) applyUpdate(ctx context.Context, version, claude string) string {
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
	lock.Close()
	url := u.registry + "/openccmodels/-/openccmodels-" + version + ".tgz"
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
		import { preparePlugin } from './dist/plugin.js'
		preparePlugin(resolve('candidate'), JSON.parse(readFileSync('install.json')).original)
		process.stdout.write(supported)`
	pin, err := exec.CommandContext(ctx, node, "--input-type=module", "--eval", probe).Output()
	if err != nil || string(pin) != readInstall("candidate").Claude {
		return "invalid"
	}
	lock, err = exclusive(u.dir)
	if err != nil {
		return "busy"
	}
	defer lock.Close()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active != 0 || s.Frozen {
		return "busy"
	}
	if !u.handoff(ctx, s.keys, version, node) {
		return "rollback"
	}
	return ""
}

// The existing process owns the listener, lock and RAM keys until the new
// executable validates its state and TLS configuration. No secret crosses HTTP.
func (u *updates) handoff(ctx context.Context, keys [3]string, version, node string) bool {
	if exec.CommandContext(ctx, node, "candidate/cli.js", "--help").Run() != nil ||
		exec.CommandContext(ctx, node, "--check", "candidate/occ.js").Run() != nil ||
		exec.CommandContext(ctx, node, "--check", "candidate/launch.js").Run() != nil {
		return false
	}
	socket, err := u.listener.File()
	if err != nil {
		return false
	}
	defer socket.Close()
	cwd, err := os.Getwd()
	if err != nil {
		return false
	}
	cmd := exec.Command("./candidate/gateway", cwd, "--handoff")
	cmd.ExtraFiles = []*os.File{socket, u.lock}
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
	committed := false
	defer func() {
		if !committed {
			cmd.Process.Kill()
			cmd.Wait()
		}
	}()
	ready := make(chan bool, 1)
	go func() {
		var response [1]byte
		if json.NewEncoder(input).Encode(keys) != nil {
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
	if ctx.Err() != nil || exchange("dist", "candidate") != nil {
		return false
	}
	// Exercise the permanent path after exchange, while the old process
	// still owns the listener and new launches are excluded.
	reported, err := exec.CommandContext(ctx, node, "dist/cli.js", "--version").Output()
	if err == nil && strings.TrimSpace(string(reported)) == version && ctx.Err() == nil {
		_, err = input.Write([]byte{1})
		committed = err == nil
	}
	if !committed {
		if exchange("dist", "candidate") != nil {
			// Leave both directories intact if the filesystem itself has failed.
			os.Exit(1)
		}
	}
	return committed
}
