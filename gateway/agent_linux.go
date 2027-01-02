package main

import (
	"context"
	"crypto/rand"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const helper = "./dist/protected"

var errProtection = errors.New("protected transport unavailable")

type agent struct {
	mu        sync.Mutex
	pipe      *os.File
	terminals sync.Map
	root      string
	done      chan struct{}
	workers   chan struct{}
}

func pair(kind int) (*os.File, *os.File, error) {
	fds, err := unix.Socketpair(unix.AF_UNIX, kind|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	return os.NewFile(uintptr(fds[0]), "local"), os.NewFile(uintptr(fds[1]), "protected"), nil
}

func child(role string, args ...string) *exec.Cmd {
	cmd := exec.Command(helper, append([]string{role}, args...)...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LANG=C"}
	return cmd
}

func startAgent(candidate bool) (*agent, error) {
	local, remote, err := pair(unix.SOCK_SEQPACKET)
	if err != nil {
		return nil, err
	}
	defer remote.Close()
	cmd := child("broker")
	if candidate {
		cmd.Path = "./candidate/protected"
	}
	cmd.ExtraFiles = []*os.File{remote}
	if err = cmd.Start(); err != nil {
		local.Close()
		return nil, err
	}
	a := &agent{pipe: local, done: make(chan struct{}), workers: make(chan struct{}, 32)}
	go func() { cmd.Wait(); close(a.done) }()
	var ready [1]byte
	if n, err := local.Read(ready[:]); err != nil || n != 1 || ready[0] != '1' {
		a.close()
		return nil, errProtection
	}
	return a, nil
}

func (a *agent) close() {
	a.pipe.Close()
	<-a.done
}

// Only metadata, encrypted envelopes and public certificates cross this
// channel. Plaintext is sent directly between protected processes.
func (a *agent) call(msg []byte, fd *os.File) ([]byte, bool) {
	result, status := a.exchange(msg, fd)
	return result, status == '1'
}

func (a *agent) exchange(msg []byte, fd *os.File) ([]byte, byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var rights []byte
	if fd != nil {
		rights = unix.UnixRights(int(fd.Fd()))
	}
	if unix.Sendmsg(int(a.pipe.Fd()), msg, rights, nil, unix.MSG_NOSIGNAL) != nil {
		return nil, 0
	}
	result := make([]byte, 16384)
	n, err := a.pipe.Read(result)
	if err != nil || n == 0 {
		return nil, 0
	}
	return result[1:n], result[0]
}

func (a *agent) prepare() bool {
	dir, err := os.MkdirTemp(".", ".transport-")
	if err != nil {
		return false
	}
	a.root = filepath.Base(dir)
	for _, role := range []struct {
		code byte
		name string
	}{{'s', "service"}, {'c', "control"}, {'i', "client"}} {
		cert, ok := a.call([]byte{'P', role.code}, nil)
		if !ok || !writePrivate(filepath.Join(a.root, role.name+".crt"), cert) {
			return false
		}
	}
	return true
}

func activate(root string) bool {
	if filepath.Base(root) != root || !strings.HasPrefix(root, ".transport-") {
		return false
	}
	tmp := ".transport-link-" + strconv.Itoa(os.Getpid())
	if os.Symlink(root, tmp) != nil {
		return false
	}
	defer os.Remove(tmp)
	return os.Rename(tmp, "identity") == nil
}

func listenPrivate(name, network string) (*net.UnixListener, error) {
	if info, err := os.Lstat(name); err == nil {
		if info.Mode()&os.ModeSocket == 0 || info.Mode().Perm() != 0600 || os.Remove(name) != nil {
			return nil, errProtection
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	l, err := net.ListenUnix(network, &net.UnixAddr{Name: name, Net: network})
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(name, 0600); err != nil {
		l.Close()
		return nil, err
	}
	return l, nil
}

// The bootstrap accepts the installed native client, not arbitrary
// same-UID peers. The client locks memory before it asks for its role.
func (a *agent) bootstrap(conn *net.UnixConn, role byte) {
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(4 * time.Second))
	raw, err := conn.SyscallConn()
	if err != nil {
		return
	}
	var peer *unix.Ucred
	if raw.Control(func(fd uintptr) {
		peer, _ = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}) != nil || peer == nil || peer.Uid != uint32(os.Getuid()) || peer.Pid <= 0 {
		return
	}
	exe, err := os.Stat(filepath.Join("/proc", strconv.Itoa(int(peer.Pid)), "exe"))
	installed, e := os.Stat(helper)
	if err != nil || e != nil || !os.SameFile(exe, installed) {
		return
	}
	command, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(int(peer.Pid)), "cmdline"))
	if err != nil {
		return
	}
	mode := strings.Split(string(command), "\x00")
	if len(mode) != 3 || mode[2] != "" ||
		role == 'i' && mode[1] != "client" && mode[1] != "claude" ||
		role == 'c' && mode[1] != "terminal" && mode[1] != "control" {
		return
	}
	if _, err := conn.Write([]byte("1")); err != nil {
		return
	}
	var data [32]byte
	oob := make([]byte, unix.CmsgSpace(4))
	n, size, flags, _, err := conn.ReadMsgUnix(data[:], oob)
	if err != nil || flags&(unix.MSG_TRUNC|unix.MSG_CTRUNC) != 0 {
		return
	}
	if size != 0 {
		messages, err := unix.ParseSocketControlMessage(oob[:size])
		if err != nil || len(messages) != 1 {
			return
		}
		fds, err := unix.ParseUnixRights(&messages[0])
		if err != nil || len(fds) != 1 {
			return
		}
		tty := os.NewFile(uintptr(fds[0]), "terminal")
		if role != 'c' || mode[1] != "terminal" || n != len(data) {
			tty.Close()
			return
		}
		ticket := string(data[:])
		if _, loaded := a.terminals.LoadOrStore(ticket, tty); loaded {
			tty.Close()
			return
		}
		time.AfterFunc(30*time.Second, func() {
			if f, ok := a.terminals.LoadAndDelete(ticket); ok {
				f.(*os.File).Close()
			}
		})
	} else if n != 1 || data[0] != '1' && !(role == 'i' && mode[1] == "claude" && data[0] == '2') {
		return
	}
	fd, err := conn.File()
	if err != nil {
		return
	}
	defer fd.Close()
	if _, ok := a.call([]byte{'I', role}, fd); ok && role == 'i' && data[0] == '2' {
		a.call([]byte{'I', 's'}, fd)
	}
}

func (a *agent) startBootstrap() error {
	for _, item := range []struct {
		name string
		role byte
	}{{"control.identity", 'c'}, {"client.identity", 'i'}} {
		l, err := listenPrivate(filepath.Join(a.root, item.name), "unixpacket")
		if err != nil {
			return err
		}
		go func(role byte) {
			defer l.Close()
			for {
				conn, err := l.AcceptUnix()
				if err != nil {
					return
				}
				go a.bootstrap(conn, role)
			}
		}(item.role)
	}
	return nil
}

type securedConn struct {
	net.Conn
	agent *os.File
	admin bool
	done  chan struct{}
}

func (s *securedConn) Close() error {
	// Closing the plaintext half drains already queued response bytes. A
	// kill here races the final TLS write and truncates successful replies.
	err := s.Conn.Close()
	s.agent.Close()
	return err
}

func (a *agent) transport(cmd *exec.Cmd, remote *os.File, admin bool) (*securedConn, error) {
	select {
	case a.workers <- struct{}{}:
	default:
		return nil, errProtection
	}
	started := false
	defer func() {
		if !started {
			<-a.workers
		}
	}()
	channel, child, err := pair(unix.SOCK_SEQPACKET)
	if err != nil {
		return nil, err
	}
	defer child.Close()
	local, plain, err := pair(unix.SOCK_STREAM)
	if err != nil {
		channel.Close()
		return nil, err
	}
	defer plain.Close()
	conn, err := net.FileConn(local)
	local.Close()
	if err != nil {
		channel.Close()
		return nil, err
	}
	cmd.ExtraFiles = []*os.File{remote, child, plain}
	if err = cmd.Start(); err != nil {
		channel.Close()
		conn.Close()
		return nil, err
	}
	started = true
	done := make(chan struct{})
	go func() {
		cmd.Wait()
		<-a.workers
		close(done)
	}()
	return &securedConn{Conn: conn, agent: channel, admin: admin, done: done}, nil
}

type securedListener struct {
	net.Listener
	agent *agent
	admin bool
}

func (l *securedListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		remote, err := c.(interface{ File() (*os.File, error) }).File()
		c.Close()
		if err != nil {
			continue
		}
		name := "serve"
		if l.admin {
			name = "admin"
		}
		conn, err := l.agent.transport(child(name), remote, l.admin)
		remote.Close()
		if err != nil {
			continue
		}
		if _, ok := l.agent.call([]byte{'I', 's'}, conn.agent); ok {
			return conn, nil
		}
		conn.Close()
	}
}

type connContextKey struct{}

func (s *gateway) protectedRequest(slot int, r *http.Request) (*http.Response, error) {
	var header byte
	if r.Header.Get("X-Api-Key") != "" {
		header = 'X'
	}
	if r.Header.Get("Authorization") != "" {
		header = 'B'
	}
	r.Header.Del("X-Api-Key")
	r.Header.Del("Authorization")
	if slot == 0 && r.URL.Host != "api.anthropic.com" && r.URL.Hostname() != "127.0.0.1" {
		return nil, errProtection
	}
	dial := (&net.Dialer{Timeout: 8 * time.Second}).DialContext
	if slot >= len(codes) {
		dial = customDial
	}
	address := r.URL.Host
	if r.URL.Port() == "" {
		port := "443"
		if r.URL.Scheme == "http" {
			port = "80"
		}
		address = net.JoinHostPort(r.URL.Hostname(), port)
	}
	remote, err := dial(r.Context(), "tcp", address)
	if err != nil {
		return nil, errProtection
	}
	defer remote.Close()
	fd, err := remote.(*net.TCPConn).File()
	if err != nil {
		return nil, errProtection
	}
	defer fd.Close()
	role := "upstream"
	if r.URL.Scheme == "http" {
		if !remote.RemoteAddr().(*net.TCPAddr).IP.IsLoopback() {
			return nil, errProtection
		}
		role = "fixture"
	}
	conn, err := s.agent.transport(child(role, r.URL.Hostname()), fd, false)
	if err != nil {
		return nil, errProtection
	}
	if slot == 0 {
		source, ok := r.Context().Value(connContextKey{}).(*securedConn)
		if !ok || source.admin || unix.Sendmsg(int(source.agent.Fd()), []byte("N"), unix.UnixRights(int(conn.agent.Fd())), nil, 0) != nil {
			conn.Close()
			return nil, errProtection
		}
	} else if header != 0 {
		key, ok := r.Context().Value(credentialContextKey{}).(sealedKey)
		_, rest, bound := strings.Cut(key.Binding, ":")
		_, origin, route := strings.Cut(rest, ":")
		target, parse := url.Parse(origin)
		if !ok || !bound || !route || parse != nil || target.Scheme != r.URL.Scheme ||
			target.Host != r.URL.Host || !s.agent.release(key, header, conn.agent) {
			conn.Close()
			return nil, errProtection
		}
	} else if _, err := conn.agent.Write([]byte("0")); err != nil {
		conn.Close()
		return nil, errProtection
	}
	// The native worker owns TLS. No HTTP connection is reused or retried.
	request := r.Clone(r.Context())
	request.URL.Scheme = "http"
	request.Close = true
	request.GetBody = nil
	tr := &http.Transport{DisableKeepAlives: true, DisableCompression: true,
		DialContext: func(context.Context, string, string) (net.Conn, error) { return conn, nil }}
	result, err := tr.RoundTrip(request)
	if err != nil {
		conn.Close()
		return nil, errProtection
	}
	return result, nil
}

// The management client can pass a terminal descriptor, never its input,
// through the bootstrap. The ticket is consumed once over mTLS.
func controlConnection(a *action) (net.Conn, error) {
	local, remote, err := pair(unix.SOCK_STREAM)
	if err != nil {
		return nil, err
	}
	defer remote.Close()
	defer local.Close()
	cmd := child("control")
	cmd.ExtraFiles = []*os.File{remote}
	if a.Op == "unlock" || a.Op == "connect" && !a.NoKey {
		tty, err := os.OpenFile("/dev/tty", os.O_RDWR|unix.O_NOCTTY, 0)
		if err != nil {
			return nil, err
		}
		defer tty.Close()
		ticket := make([]byte, 32)
		if _, err = rand.Read(ticket); err != nil {
			return nil, err
		}
		a.Ticket = ticket
		reader, writer, err := os.Pipe()
		if err != nil {
			return nil, err
		}
		defer reader.Close()
		_, err = writer.Write(ticket)
		writer.Close()
		if err != nil {
			return nil, err
		}
		cmd = child("terminal")
		cmd.ExtraFiles = []*os.File{remote, tty, reader}
	}
	conn, err := net.FileConn(local)
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		conn.Close()
		return nil, err
	}
	go cmd.Wait()
	return conn, nil
}
