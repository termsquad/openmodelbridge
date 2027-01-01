package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"
)

// Use the same pinned control channel for terminal entry and handoff checks.
// Neither caller uses proxy settings, redirects or a provider endpoint.
func localControl(ctx context.Context, a action, result any) bool {
	cert, err := tls.LoadX509KeyPair("control.crt", "control.key")
	ca, readErr := os.ReadFile("service.crt")
	roots := x509.NewCertPool()
	if err != nil || readErr != nil || !roots.AppendCertsFromPEM(ca) {
		return false
	}
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{
		MinVersion: tls.VersionTLS13, RootCAs: roots, Certificates: []tls.Certificate{cert},
	}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	data, err := json.Marshal(a)
	if err != nil {
		return false
	}
	defer clear(data)
	req, err := http.NewRequestWithContext(ctx, "POST", "https://127.0.0.1:19003/control", bytes.NewReader(data))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == 200 && (result == nil || json.NewDecoder(resp.Body).Decode(result) == nil)
}

func connectTerminal(slot string, keyring, configure bool) int {
	i, err := strconv.Atoi(slot)
	if err != nil || i < 0 || !configure && (i == 0 || i >= len(codes)) || os.Getenv("CLAUDECODE") != "" {
		return 1
	}
	protectMemory()
	a := action{Op: "connect", Slot: i, Keyring: keyring}
	if configure {
		// The pipe carries only public setup fields. Read the credential from
		// the controlling terminal after the parent has stopped reading it.
		var cfg struct {
			Name, Base, Code, Variant string
			Keyring, NoKey, Manual    bool
		}
		dec := json.NewDecoder(io.LimitReader(os.Stdin, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&cfg) != nil || dec.Decode(new(any)) != io.EOF {
			return 1
		}
		a.Name, a.Base, a.Code, a.Variant = cfg.Name, cfg.Base, cfg.Code, cfg.Variant
		a.Keyring, a.NoKey, a.Manual = cfg.Keyring, cfg.NoKey, cfg.Manual
		if i == 0 && cfg.Base == "" || i > 0 && cfg.Code == "" {
			return 1
		}
	}
	key, ok := hiddenInput()
	if !ok {
		return 1
	}
	defer clear(key)
	if len(key) == 0 && !a.NoKey {
		return 2
	}
	if len(key) > 0 {
		a.Key = string(key)
		a.NoKey = false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer cancel()
	if configure {
		var result struct{ Connected string }
		if !localControl(ctx, a, &result) || !validCredentialCode(result.Connected) {
			return 1
		}
		if _, err := io.WriteString(os.Stdout, result.Connected); err != nil {
			return 1
		}
		return 0
	}
	if !localControl(ctx, a, nil) {
		return 1
	}
	return 0
}
