package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"time"
)

// Use the same pinned control channel for terminal entry and handoff checks.
// Neither caller uses proxy settings, redirects or a provider endpoint.
func localControl(ctx context.Context, a action, result any) bool {
	conn, err := controlConnection(&a)
	if err != nil {
		return false
	}
	defer conn.Close()
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true,
		DialContext: func(context.Context, string, string) (net.Conn, error) { return conn, nil }},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	data, err := json.Marshal(a)
	if err != nil {
		return false
	}
	defer clear(data)
	req, err := http.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:19003/control", bytes.NewReader(data))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode == 204 && a.Op == "connect" {
		os.Exit(2)
	}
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
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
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
