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
