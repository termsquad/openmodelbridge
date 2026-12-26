package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// A zram device may still write pages to a backing disk. Require explicit
// evidence for every active device and refuse missing or ambiguous sysfs data.
func memoryOnlySwap(read func(string) ([]byte, error)) bool {
	raw, err := read("/proc/swaps")
	rows := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if err != nil || strings.Join(strings.Fields(rows[0]), " ") != "Filename Type Size Used Priority" {
		return false
	}
	for _, row := range rows[1:] {
		f := strings.Fields(row)
		if len(f) != 5 || f[1] != "partition" || !regexp.MustCompile(`^/dev/zram[0-9]+$`).MatchString(f[0]) {
			return false
		}
		backing, err := read("/sys/block/" + filepath.Base(f[0]) + "/backing_dev")
		if err != nil || strings.TrimSpace(string(backing)) != "none" {
			return false
		}
	}
	return true
}

func exclusive(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, "sessions.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func exchange(a, b string) error {
	return unix.Renameat2(unix.AT_FDCWD, a, unix.AT_FDCWD, b, unix.RENAME_EXCHANGE)
}

func restoreSocket(file *os.File) error {
	return unix.SetNonblock(int(file.Fd()), true)
}

func platformReady() bool {
	if os.Getuid() == 0 {
		return false
	}
	release, err := os.ReadFile("/proc/sys/kernel/osrelease")
	return err == nil && !bytes.Contains(bytes.ToLower(release), []byte("microsoft"))
}
func protectMemory() {
	if syscall.Setrlimit(syscall.RLIMIT_CORE, &syscall.Rlimit{}) != nil {
		os.Exit(1)
	}
	if _, _, e := syscall.Syscall(syscall.SYS_PRCTL, syscall.PR_SET_DUMPABLE, 0, 0); e != 0 {
		os.Exit(1)
	}
}
func protectProcess(inherited bool) *os.File {
	protectMemory()
	if inherited {
		unix.CloseOnExec(4)
		return os.NewFile(4, "gateway.lock")
	}
	lock, err := os.OpenFile("gateway.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil || syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		os.Exit(1)
	}
	return lock
}

// Never pass provider keys in process arguments or return them in management responses.
func keyring(action string, i int, key string) (string, bool) {
	if labBuild || pairHome != "" {
		return "", false
	}
	args := []string{action}
	if action == "store" {
		args = append(args, "--label=OpenModelBridge "+codes[i])
	}
	args = append(args, "application", "openmodelbridge", "provider", codes[i])
	cmd := exec.Command("/usr/bin/secret-tool", args...)
	if action == "store" {
		cmd.Stdin = strings.NewReader(key)
	}
	b, err := cmd.Output()
	return strings.TrimSuffix(string(b), "\n"), err == nil
}

// Read only after disabling core dumps, including on hosts with a pipe handler.
// A separate terminal descriptor avoids inheriting Node's nonblocking stdin.
func hiddenInput() ([]byte, bool) {
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return nil, false
	}
	defer tty.Close()
	fd := int(tty.Fd())
	original, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return nil, false
	}
	mode := *original
	mode.Lflag &^= unix.ECHO | unix.ECHONL | unix.ICANON | unix.ISIG | unix.IEXTEN
	mode.Cc[unix.VMIN] = 1
	mode.Cc[unix.VTIME] = 0
	if unix.IoctlSetTermios(fd, unix.TCSETSF, &mode) != nil {
		return nil, false
	}
	defer func() {
		unix.IoctlSetTermios(fd, unix.TCSETSF, original)
		tty.WriteString("\n")
	}()
	if _, err := tty.WriteString("API key (hidden): "); err != nil {
		return nil, false
	}
	key := make([]byte, 0, 4096)
	var b [1]byte
	for {
		if n, err := tty.Read(b[:]); err != nil || n != 1 {
			return nil, false
		}
		switch b[0] {
		case '\r', '\n':
			return key, true
		case 8, 127:
			if n := len(key); n > 0 {
				key[n-1] = 0
				key = key[:n-1]
			}
		default:
			if b[0] < 33 || b[0] > 126 || len(key) >= cap(key) {
				return nil, false
			}
			key = append(key, b[0])
		}
	}
}
