package main

import (
	"os"
	"os/exec"
	"syscall"
	"testing"
)

func TestCredentialReaderMemoryPolicy(t *testing.T) {
	if os.Getenv("OMB_MEMORY_TEST_CHILD") == "1" {
		protectMemory()
		var limit syscall.Rlimit
		dumpable, _, err := syscall.Syscall(syscall.SYS_PRCTL, syscall.PR_GET_DUMPABLE, 0, 0)
		if err != 0 || dumpable != 0 || syscall.Getrlimit(syscall.RLIMIT_CORE, &limit) != nil || limit.Max != 0 || limit.Cur != 0 {
			t.Fatal("credential reader could dump memory")
		}
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestCredentialReaderMemoryPolicy$")
	cmd.Env = append(os.Environ(), "OMB_MEMORY_TEST_CHILD=1")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestMemoryOnlySwap(t *testing.T) {
	const header = "Filename\tType\tSize\tUsed\tPriority\n"
	const ram = "/dev/zram0\tpartition\t4096\t0\t100\n"
	const disk = "/swapfile file 4096 0 -2\n"
	for _, tc := range []struct {
		table, backing string
		want           bool
	}{
		{header, "", true},
		{header + ram, "none\n", true},
		{header + ram, "/dev/sda\n", false},
		{header + ram, "", false},
		{header + disk, "none\n", false},
		{header + ram + disk, "none\n", false},
		{header + "/dev/zram0 file 4096 0 -2\n", "none\n", false},
		{header + "/dev/zram1 partition 4096 0 -2\n", "none\n", false},
		{"", "", false},
	} {
		read := func(path string) ([]byte, error) {
			switch path {
			case "/proc/swaps":
				return []byte(tc.table), nil
			case "/sys/block/zram0/backing_dev":
				if tc.backing != "" {
					return []byte(tc.backing), nil
				}
			}
			return nil, os.ErrNotExist
		}
		if memoryOnlySwap(read) != tc.want {
			t.Errorf("unexpected swap decision for %+v", tc)
		}
	}
}
