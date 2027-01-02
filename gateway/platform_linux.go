package main

import (
	"bytes"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

func exclusive(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, "sessions.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	if _, err = os.Lstat(filepath.Join(dir, "adding.json")); !os.IsNotExist(err) {
		f.Close()
		return nil, unix.EBUSY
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
