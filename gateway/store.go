package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

const maxStore = 4 << 20

func privateFile(path string) error {
	dir := filepath.Dir(path)
	parent, err := os.Lstat(dir)
	if err != nil || !parent.IsDir() || parent.Mode().Perm()&0077 != 0 ||
		parent.Sys().(*syscall.Stat_t).Uid != uint32(os.Getuid()) {
		return errors.New("unsafe credential directory")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	stat := info.Sys().(*syscall.Stat_t)
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || stat.Nlink != 1 ||
		stat.Uid != uint32(os.Getuid()) || info.Size() > maxStore {
		return errors.New("unsafe credential file")
	}
	return nil
}

func readPrivate(path string) ([]byte, error) {
	if err := privateFile(path); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxStore+1))
	if len(data) > maxStore {
		return nil, errors.New("oversized credential file")
	}
	return data, err
}

func writePrivate(path string, data []byte) bool {
	if err := privateFile(path); len(data) > maxStore || err != nil && !os.IsNotExist(err) {
		return false
	}
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".credentials-")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if f.Close() != nil || err != nil || os.Rename(f.Name(), path) != nil {
		return false
	}
	parent, err := os.Open(dir)
	if err != nil {
		return false
	}
	defer parent.Close()
	return parent.Sync() == nil
}
