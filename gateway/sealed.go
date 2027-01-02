package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type credentialContextKey struct{}

type sealedKey struct {
	Binding string
	Cipher  []byte
}

type credentials struct {
	Wrapped []byte
	Items   map[string][]byte
}

const envelope = "omb1:"
const storePath = "credentials.enc"

func (s *gateway) keyBinding(slot int, code, origin string) string {
	return fmt.Sprintf("%s:%s:%s", codes[min(slot, len(codes)-1)], code, origin)
}

func (s *gateway) storage() string {
	if s.Storage == "file" {
		return "file"
	}
	if s.vault != nil {
		mode, ok := s.vault("probe", "ci", "")
		if !ok {
			return "unavailable"
		}
		if mode == "keyring" {
			return mode
		}
	}
	if s.Storage == "keyring" {
		return "unavailable"
	}
	for _, p := range s.Providers {
		if p.Keyring {
			return "unavailable"
		}
	}
	return "file"
}

func (s *gateway) loadStore() (credentials, error) {
	var store credentials
	var data string
	if s.Storage == "keyring" {
		if s.storage() != "keyring" {
			return store, errProtection
		}
		var ok bool
		data, ok = s.vault("lookup", "vault", "")
		if !ok {
			if s.StoragePending {
				if _, absent := s.vault("absent", "vault", ""); absent {
					return s.emptyStore()
				}
			}
			return store, errProtection
		}
	} else if s.Storage == "file" {
		bytes, err := readPrivate(s.storeFile())
		if err != nil {
			if s.StoragePending && os.IsNotExist(err) {
				return s.emptyStore()
			}
			return store, err
		}
		data = string(bytes)
	} else if s.Storage == "" {
		if _, err := os.Lstat(s.storeFile()); !os.IsNotExist(err) {
			return store, errProtection
		}
		return s.emptyStore()
	} else {
		return store, errProtection
	}
	if !strings.HasPrefix(data, envelope) {
		return store, errProtection
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(data[len(envelope):]))
	if err != nil {
		return store, errProtection
	}
	if json.Unmarshal(raw, &store) != nil || len(store.Wrapped) != 77 || store.Items == nil {
		return store, errors.New("invalid encrypted store")
	}
	return store, nil
}

func (s *gateway) storeFile() string {
	return filepath.Join(s.dir, storePath)
}

// Only an unfinished first write may be retried. A missing established
// store, an invalid envelope or an unavailable backend must fail closed.
func (s *gateway) emptyStore() (credentials, error) {
	for _, p := range s.Providers {
		if p.Sealed {
			return credentials{}, errProtection
		}
	}
	return credentials{Items: map[string][]byte{}}, nil
}

func (s *gateway) writeStore(store credentials) bool {
	raw, err := json.Marshal(store)
	if err != nil {
		return false
	}
	data := envelope + base64.StdEncoding.EncodeToString(raw)
	switch s.Storage {
	case "file":
		return writePrivate(s.storeFile(), []byte(data))
	case "keyring":
		if s.storage() != "keyring" {
			return false
		}
		_, ok := s.vault("store", "vault", data)
		return ok
	}
	return false
}

func (s *gateway) unlock(tty *os.File, create bool) bool {
	if s.agent == nil || tty == nil {
		return false
	}
	if _, ok := s.agent.call([]byte("R"), nil); ok {
		return true
	}
	store, err := s.loadStore()
	if err != nil {
		return false
	}
	if len(store.Wrapped) != 0 {
		_, ok := s.agent.call(append([]byte("U"), store.Wrapped...), tty)
		return ok && s.finishStore()
	}
	if !create {
		return false
	}
	mode := s.storage()
	if mode == "unavailable" {
		return false
	}
	if s.Storage == "" && mode == "keyring" {
		if _, absent := s.vault("absent", "vault", ""); !absent {
			return false
		}
	}
	wrapped, ok := s.agent.call([]byte("C"), tty)
	if !ok {
		return false
	}
	store.Wrapped = wrapped
	s.Storage = mode
	s.StoragePending = true
	if !s.save() || !s.writeStore(store) {
		s.agent.call([]byte("F"), nil)
		return false
	}
	saved, err := s.loadStore()
	if err != nil || !bytes.Equal(saved.Wrapped, wrapped) || len(saved.Items) != 0 {
		s.agent.call([]byte("F"), nil)
		return false
	}
	return s.finishStore()
}

func (s *gateway) finishStore() bool {
	if !s.StoragePending {
		return true
	}
	s.StoragePending = false
	if s.save() {
		return true
	}
	s.StoragePending = true
	s.agent.call([]byte("F"), nil)
	return false
}

func (s *gateway) sealed(i int) (sealedKey, bool) {
	p := s.Providers[i]
	if !p.Sealed || p.NoKey || s.agent == nil {
		return sealedKey{}, false
	}
	store, err := s.loadStore()
	if err != nil {
		return sealedKey{}, false
	}
	key := sealedKey{Binding: s.keyBinding(i, s.code(i), s.origins[i]), Cipher: store.Items[s.code(i)]}
	_, ok := s.agent.call(key.command('V', 0), nil)
	return key, ok
}

func (key sealedKey) command(op, header byte) []byte {
	msg := append([]byte{op, header}, key.Binding...)
	return append(append(msg, 0), key.Cipher...)
}

func (key sealedKey) reference() string {
	raw, _ := json.Marshal(key)
	return envelope + base64.StdEncoding.EncodeToString(raw)
}

func (a *agent) release(key sealedKey, header byte, fd *os.File) bool {
	_, ok := a.call(key.command('A', header), fd)
	return ok
}

func (s *gateway) removeSealed(code string) bool {
	store, err := s.loadStore()
	if err != nil {
		return false
	}
	delete(store.Items, code)
	return s.writeStore(store)
}
