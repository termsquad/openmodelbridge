#define _GNU_SOURCE
#include "memory.h"
#include <stdio.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/prctl.h>
#include <string.h>
#include <unistd.h>

// Run single-threaded, before opening a terminal, importing a key or
// accepting a connection. Install the future lock first. Linux charges the
// entire address space for MCL_CURRENT, including file-backed text.
int protect_memory(void) {
    if (setrlimit(RLIMIT_CORE, &(struct rlimit){0, 0}) ||
        prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) ||
        mlockall(MCL_FUTURE | MCL_ONFAULT))
        return 0;
    FILE *maps = fopen("/proc/self/maps", "re");
    if (!maps) return 0;
    char line[1024], permissions[5];
    unsigned long start, end, inode;
    int ok = 1;
    while (fgets(line, sizeof line, maps)) {
        if (!strchr(line, '\n') ||
            sscanf(line, "%lx-%lx %4s %*s %*s %lu", &start, &end, permissions, &inode) != 4 ||
            end <= start) {
            ok = 0;
            break;
        }
        if (permissions[1] != 'w' && (inode || strstr(line, "[vvar") ||
            strstr(line, "[vdso]") || strstr(line, "[vsyscall]"))) continue;
        if (mlock2((void *)start, end - start, MLOCK_ONFAULT)) {
            ok = 0;
            break;
        }
    }
    return fclose(maps) == 0 && ok;
}
