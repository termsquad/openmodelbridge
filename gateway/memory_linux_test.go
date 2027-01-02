package main

import (
	"os"
	"os/exec"
	"syscall"
	"testing"
)

func TestCredentialReaderMemoryPolicy(t *testing.T) {
	if os.Getenv("OMB_MEMORY_TEST_CHILD") == "1" {
		protectMemory()
		var limit syscall.Rlimit
		dumpable, _, err := syscall.Syscall(syscall.SYS_PRCTL, syscall.PR_GET_DUMPABLE, 0, 0)
		if err != 0 || dumpable != 0 || syscall.Getrlimit(syscall.RLIMIT_CORE, &limit) != nil || limit.Max != 0 || limit.Cur != 0 {
			t.Fatal("credential reader could dump memory")
		}
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestCredentialReaderMemoryPolicy$")
	cmd.Env = append(os.Environ(), "OMB_MEMORY_TEST_CHILD=1")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestLegacyKeyringStaysPending(t *testing.T) {
	g := newGateway(t.TempDir())
	g.Providers[cheaper].Keyring = true
	g.vault = func(op, code, key string) (string, bool) {
		t.Fatal("attempted to access a pending legacy credential")
		return "", false
	}
	g.agent = &agent{}
	if g.credential(cheaper) != "" {
		t.Fatal("legacy item became available")
	}
	if g.connectLocked(action{Slot: cheaper, Keyring: true, terminal: os.Stdin}) != 409 {
		t.Fatal("replacement would orphan the existing keyring entry")
	}
	if !g.Providers[cheaper].Keyring || g.Providers[cheaper].Sealed {
		t.Fatal("changed the legacy reference")
	}
}
