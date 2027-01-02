package main

import (
	"os"
	"path/filepath"
	"testing"
)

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
