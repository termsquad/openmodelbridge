//go:build !linux

package main

import "os"

func restoreSocket(*os.File) error { return os.ErrInvalid }

// Compilation is useful for portability checks. Activation requires a verified OS implementation.
func memoryOnlySwap(func(string) ([]byte, error)) bool              { return false }
func platformReady() bool                                           { return false }
func protectProcess(bool) *os.File                                  { return nil }
func exclusive(string) (*os.File, error)                            { return nil, os.ErrInvalid }
func exchange(string, string) error                                 { return os.ErrInvalid }
func keyring(action string, code string, key string) (string, bool) { return "", false }
func protectMemory()                                                { os.Exit(1) }
func hiddenInput() ([]byte, bool)                                   { return nil, false }
