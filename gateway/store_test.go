package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"golang.org/x/sys/unix"
)

func TestFirstStoreWriteFailure(t *testing.T) {
	g := newGateway(t.TempDir())
	var saved string
	var available, commit, fail = true, false, true
	var creates, unlocks atomic.Int32
	g.vault = func(op, code, value string) (string, bool) {
		if !available {
			return "memory", op == "probe"
		}
		switch op {
		case "probe":
			return "keyring", true
		case "absent":
			return "", saved == ""
		case "lookup":
			return saved, saved != ""
		case "store":
			if commit {
				saved = value
			}
			return "", !fail
		default:
			t.Fatal("unexpected keyring operation")
			return "", false
		}
	}
	local, peer, err := pair(unix.SOCK_SEQPACKET)
	if err != nil {
		t.Fatal(err)
	}
	defer local.Close()
	defer peer.Close()
	g.agent = &agent{pipe: local}
	go func() {
		buf := make([]byte, 128)
		for {
			n, err := peer.Read(buf)
			if err != nil || n == 0 {
				return
			}
			switch buf[0] {
			case 'R':
				peer.Write([]byte("0"))
			case 'C':
				creates.Add(1)
				peer.Write(append([]byte("1"), make([]byte, 77)...))
			case 'U':
				unlocks.Add(1)
				peer.Write([]byte("1"))
			case 'F':
				peer.Write([]byte("1"))
			}
		}
	}()
	if g.unlock(os.Stdin, true) {
		t.Fatal("accepted failed initial store")
	}
	data, err := os.ReadFile(filepath.Join(g.dir, "state.json"))
	if err != nil || json.Unmarshal(data, &g.state) != nil {
		t.Fatal("cannot read persisted selection")
	}
	if !g.StoragePending || g.Storage != "keyring" {
		t.Fatal("lost the selected backend")
	}
	if _, err := g.loadStore(); err != nil {
		t.Fatal("first write failure left an unreadable store")
	}
	available = false
	if g.unlock(os.Stdin, true) || g.storage() != "unavailable" {
		t.Fatal("silently switched to a file during the outage")
	}
	available, commit = true, true
	if g.unlock(os.Stdin, true) || saved == "" {
		t.Fatal("accepted a failed helper after commit")
	}
	fail = false
	if !g.unlock(os.Stdin, true) || g.StoragePending || creates.Load() != 2 || unlocks.Load() != 1 {
		t.Fatal("retry must unlock the committed envelope without replacing it")
	}
	saved = ""
	if _, err := g.loadStore(); err == nil {
		t.Fatal("accepted missing established store")
	}
}

func TestPendingFileRecovery(t *testing.T) {
	g := newGateway(t.TempDir())
	if err := os.Chmod(g.dir, 0700); err != nil {
		t.Fatal(err)
	}
	g.Storage, g.StoragePending = "file", true
	if store, err := g.loadStore(); err != nil || len(store.Wrapped) != 0 {
		t.Fatal("missing initial file cannot be retried")
	}
	if !writePrivate(g.storeFile(), []byte("damaged")) {
		t.Fatal("fixture")
	}
	if _, err := g.loadStore(); err == nil {
		t.Fatal("damaged file accepted as a fresh store")
	}
	if err := os.Remove(g.storeFile()); err != nil {
		t.Fatal(err)
	}
	g.Providers[cheaper].Sealed = true
	if _, err := g.loadStore(); err == nil {
		t.Fatal("missing encrypted provider key would be overwritten")
	}
}

func TestEncryptedFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "credentials.enc")
	cipher := []byte("fixture ciphertext")
	if !writePrivate(path, cipher) {
		t.Fatal("cannot create encrypted file")
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("unsafe permissions")
	}
	if data, err := readPrivate(path); err != nil || string(data) != string(cipher) {
		t.Fatal("cannot reopen")
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := readPrivate(path); err == nil || writePrivate(path, nil) {
		t.Fatal("accepted permissive file")
	}
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".old", path); err != nil {
		t.Fatal(err)
	}
	if _, err := readPrivate(path); err == nil || writePrivate(path, nil) {
		t.Fatal("accepted symlink")
	}
}

func TestStorageSelection(t *testing.T) {
	g := newGateway(t.TempDir())
	mode := "memory"
	g.vault = func(op, code, key string) (string, bool) {
		if op != "probe" {
			t.Fatal("storage selection accessed a credential")
		}
		return mode, mode != ""
	}
	if g.storage() != "file" {
		t.Fatal("headless account cannot use the encrypted file")
	}
	g.Providers[cheaper].Keyring = true
	if g.storage() != "unavailable" {
		t.Fatal("switched a legacy keyring to file storage")
	}
	mode = "keyring"
	if g.storage() != "keyring" {
		t.Fatal("available keyring was ignored")
	}
	g.Storage = "keyring"
	for _, mode = range []string{"memory", ""} {
		if g.storage() != "unavailable" {
			t.Fatal("lost the keyring assignment during an outage")
		}
	}
	g.Storage = "file"
	mode = "keyring"
	if g.storage() != "file" {
		t.Fatal("changed the original file assignment")
	}
}
