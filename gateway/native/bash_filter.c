#define _XOPEN_SOURCE 700
#include <ftw.h>
#include <sys/xattr.h>
#include "agent.h"
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/syscall.h>
#include <unistd.h>

// Bubblewrap loads this filter before starting Bash. No identity or broker
// connection is opened. Reject foreign ABIs, including x32 on x86-64.
#define REJECT BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
#define DENY(name) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 1), REJECT

int bash_filter(void) {
    static const struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), REJECT,
        DENY(socket), DENY(socketpair), DENY(connect), DENY(bind), DENY(listen),
        DENY(io_uring_setup), DENY(io_uring_enter), DENY(io_uring_register),
        DENY(unshare), DENY(setns), DENY(mount), DENY(ptrace),
        DENY(keyctl), DENY(add_key), DENY(request_key),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    return write(STDOUT_FILENO, filter, sizeof filter) != sizeof filter;
}

// A sparse upper layer is only unambiguous for ordinary copy-up and
// device whiteouts. Never turn opaque directories or redirects into edits.
static int check_entry(const char *path, const struct stat *st, int type, struct FTW *info) {
    (void)st;
    if (type == FTW_DNR || type == FTW_NS || info->level > 65) return 1;
    const char *attrs[] = {"user.overlay.opaque", "user.overlay.redirect",
                           "user.overlay.metacopy", "user.overlay.whiteout"};
    for (size_t i = 0; i < sizeof attrs / sizeof attrs[0]; i++) {
        if (lgetxattr(path, attrs[i], NULL, 0) >= 0 || errno != ENODATA) return 1;
    }
    return 0;
}

int check_overlay(void) {
    return nftw(".", check_entry, 16, FTW_PHYS | FTW_MOUNT) != 0;
}
