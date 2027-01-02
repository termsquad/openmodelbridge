package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	secretTool = "/usr/bin/secret-tool"
	busTool    = "/usr/bin/busctl"
	service    = "org.freedesktop.secrets"
	root       = "/org/freedesktop/secrets"
)

// Only the account gateway can contact the standard local user bus. Never
// inherit an address, loader settings or a provider environment from a caller.
func keyring(op string, code string, key string) (string, bool) {
	return keyringOperation(op, code, key, nil)
}

func keyringOperation(op string, code string, key string, output *os.File) (string, bool) {
	if labBuild || pairHome != "@account" || codexHome != "" || !validCredentialCode(code) && code != "vault" {
		return "", false
	}
	uid := os.Getuid()
	dir := "/run/user/" + strconv.Itoa(uid)
	f, err := os.Lstat(dir)
	socket, sockErr := os.Lstat(dir + "/bus")
	if os.IsNotExist(err) || os.IsNotExist(sockErr) {
		return "memory", op == "probe"
	}
	if err != nil || !f.IsDir() || f.Mode().Perm() != 0700 || int(f.Sys().(*syscall.Stat_t).Uid) != uid ||
		sockErr != nil || socket.Mode()&os.ModeSocket == 0 || int(socket.Sys().(*syscall.Stat_t).Uid) != uid {
		return "", false
	}
	for _, path := range []string{secretTool, busTool} {
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			return "memory", op == "probe"
		}
		if err != nil || !info.Mode().IsRegular() || info.Mode()&0022 != 0 ||
			info.Mode()&0111 == 0 || info.Sys().(*syscall.Stat_t).Uid != 0 {
			return "", false
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	address := "unix:path=" + dir + "/bus"
	run := func(path, input string, args ...string) ([]byte, bool) {
		cmd := exec.CommandContext(ctx, path, args...)
		cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=/usr/bin:/bin", "LANG=C",
			"XDG_RUNTIME_DIR=" + dir, "DBUS_SESSION_BUS_ADDRESS=" + address}
		if input != "" {
			cmd.Stdin = strings.NewReader(input)
		}
		out, err := cmd.Output()
		return out, err == nil
	}
	// Metadata only. Check lock state before using libsecret, which may
	// otherwise prompt for unlock or clear only the unlocked subset.
	query := func(result any, args ...string) bool {
		out, ok := run(busTool, "", append([]string{"--address=" + address, "--json=short"}, args...)...)
		var reply struct{ Data json.RawMessage }
		return ok && json.Unmarshal(out, &reply) == nil && json.Unmarshal(reply.Data, result) == nil
	}
	attrs := []string{"application", "openmodelbridge", "provider", code}
	search := func() (string, bool) {
		var items [][]string
		if !query(&items, append([]string{"call", service, root, "org.freedesktop.Secret.Service", "SearchItems", "a{ss}", "2"}, attrs...)...) ||
			len(items) != 2 || len(items[1]) != 0 || len(items[0]) > 1 {
			return "", false
		}
		if len(items[0]) == 0 {
			return "", true
		}
		path := items[0][0]
		return path, strings.HasPrefix(path, root+"/collection/") && !strings.HasPrefix(path, root+"/collection/session/")
	}
	item, ok := search()
	if !ok {
		return "", false
	}
	switch op {
	case "available":
		return "", item != ""
	case "lookup":
		if item == "" || code != "vault" {
			return "", false
		}
		out, ok := run(secretTool, "", append([]string{"lookup"}, attrs...)...)
		defer clear(out)
		return string(out), ok
	case "legacy":
		if output == nil || item == "" || code == "vault" || !memoryOnlySwap(os.ReadFile) {
			return "", false
		}
		cmd := exec.CommandContext(ctx, secretTool, append([]string{"lookup"}, attrs...)...)
		cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=/usr/bin:/bin", "LANG=C",
			"XDG_RUNTIME_DIR=" + dir, "DBUS_SESSION_BUS_ADDRESS=" + address}
		cmd.Stdout = output
		return "", cmd.Run() == nil && memoryOnlySwap(os.ReadFile)
	case "probe", "store", "clear":
		var alias []string
		var locked *bool
		if !query(&alias, "call", service, root, "org.freedesktop.Secret.Service", "ReadAlias", "s", "default") ||
			len(alias) != 1 || !strings.HasPrefix(alias[0], root+"/collection/") || alias[0] == root+"/collection/session" ||
			(item != "" && !strings.HasPrefix(item, alias[0]+"/")) ||
			!query(&locked, "get-property", service, alias[0], "org.freedesktop.Secret.Collection", "Locked") || locked == nil || *locked {
			return "", false
		}
		if op == "probe" {
			return "keyring", true
		}
		if op == "clear" {
			if item == "" {
				return "", true
			}
			if _, ok := run(secretTool, "", append([]string{"clear"}, attrs...)...); !ok {
				return "", false
			}
			remaining, ok := search()
			return "", ok && remaining == ""
		}
		_, ok := run(secretTool, key, append([]string{"store", "--label=OpenModelBridge " + code}, attrs...)...)
		if !ok {
			return "", false
		}
		saved, found := search()
		return "", found && strings.HasPrefix(saved, alias[0]+"/")
	}
	return "", false
}
