package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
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
	if s.Storage == "" {
		if _, err := os.Lstat(storePath); !os.IsNotExist(err) {
			return store, errProtection
		}
		return credentials{Items: map[string][]byte{}}, nil
	}
	var data string
	if s.Storage == "keyring" {
		if s.storage() != "keyring" {
			return store, errProtection
		}
		var ok bool
		data, ok = s.vault("lookup", "vault", "")
		if !ok {
			return store, errProtection
		}
	} else if s.Storage == "file" {
		bytes, err := readPrivate(storePath)
		if err != nil {
			return store, err
		}
		data = string(bytes)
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

func (s *gateway) writeStore(store credentials) bool {
	raw, err := json.Marshal(store)
	if err != nil {
		return false
	}
	data := envelope + base64.StdEncoding.EncodeToString(raw)
	switch s.Storage {
	case "file":
		return writePrivate(storePath, []byte(data))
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
	if s.Storage != "" {
		_, ok := s.agent.call(append([]byte("U"), store.Wrapped...), tty)
		return ok
	}
	if !create {
		for _, p := range s.Providers {
			if p.Keyring && !p.Sealed {
				// Do not create an empty store or request a new phrase
				// when the old service cannot safely release its item.
				if !memoryOnlySwap(os.ReadFile) {
					return false
				}
				create = true
				break
			}
		}
		if !create {
			return false
		}
	}
	mode := s.storage()
	if mode == "unavailable" {
		return false
	}
	wrapped, ok := s.agent.call([]byte("C"), tty)
	if !ok {
		return false
	}
	store.Wrapped = wrapped
	s.Storage = mode
	if !s.save() || !s.writeStore(store) {
		s.agent.call([]byte("F"), nil)
		return false
	}
	return true
}

// Keep the old reference until the encrypted replacement can be read back
// and authenticated. A retry can finish an interrupted clear without a
// second plaintext lookup.
func (s *gateway) migrateKeyring() bool {
	for i, p := range s.Providers {
		if !p.Keyring || p.Sealed {
			continue
		}
		if s.Storage != "keyring" || !memoryOnlySwap(os.ReadFile) {
			// A pending legacy item must not block other encrypted
			// connections. Keep it unavailable and retry on unlock.
			if s.Storage == "keyring" {
				return true
			}
			return false
		}
		store, err := s.loadStore()
		if err != nil {
			return false
		}
		code := s.code(i)
		key := sealedKey{Binding: s.keyBinding(i, code, s.origins[i]), Cipher: store.Items[code]}
		if len(key.Cipher) == 0 {
			reader, writer, err := os.Pipe()
			if err != nil {
				return false
			}
			done := make(chan bool, 1)
			go func() {
				_, ok := keyringOperation("legacy", code, "", writer)
				writer.Close()
				done <- ok
			}()
			msg := append([]byte("M"), key.Binding...)
			cipher, ok := s.agent.call(append(msg, 0), reader)
			reader.Close()
			if !<-done || !ok {
				return false
			}
			store.Items[code] = cipher
			if !s.writeStore(store) {
				return false
			}
			saved, err := s.loadStore()
			if err != nil {
				return false
			}
			key.Cipher = saved.Items[code]
		}
		if _, ok := s.agent.call(key.command('V', 0), nil); !ok {
			return false
		}
		if _, ok := s.vault("clear", code, ""); !ok {
			return false
		}
		s.Providers[i].Sealed = true
		if !s.save() {
			return false
		}
	}
	return true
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
