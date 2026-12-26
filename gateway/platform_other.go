//go:build !linux

package main

import "os"

// Compilation is useful for portability checks. Activation requires a verified OS implementation.
func memoryOnlySwap(func(string) ([]byte, error)) bool        { return false }
func platformReady() bool                                     { return false }
func protectProcess(bool) *os.File                            { return nil }
func exclusive(string) (*os.File, error)                      { return nil, os.ErrInvalid }
func exchange(string, string) error                           { return os.ErrInvalid }
func keyring(action string, i int, key string) (string, bool) { return "", false }
