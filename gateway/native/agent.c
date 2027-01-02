#define _GNU_SOURCE
#include "agent.h"
#include "memory.h"
#include <errno.h>
#include <fcntl.h>
#include <openssl/crypto.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>

int send_packet(int fd, const void *buf, size_t size, int pass) {
    struct iovec vec = {.iov_base = (void *)buf, .iov_len = size};
    struct msghdr msg = {.msg_iov = &vec, .msg_iovlen = 1};
    char control[CMSG_SPACE(sizeof(int))] = {0};
    if (pass >= 0) {
        msg.msg_control = control;
        msg.msg_controllen = sizeof control;
        struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
        c->cmsg_level = SOL_SOCKET;
        c->cmsg_type = SCM_RIGHTS;
        c->cmsg_len = CMSG_LEN(sizeof(int));
        memcpy(CMSG_DATA(c), &pass, sizeof pass);
    }
    return sendmsg(fd, &msg, MSG_NOSIGNAL) == (ssize_t)size;
}

int recv_packet(int fd, packet *p) {
    struct iovec vec = {.iov_base = p->data, .iov_len = sizeof p->data};
    char control[CMSG_SPACE(sizeof(int))] = {0};
    struct msghdr msg = {.msg_iov = &vec, .msg_iovlen = 1,
                         .msg_control = control, .msg_controllen = sizeof control};
    p->fd = -1;
    ssize_t n = recvmsg(fd, &msg, MSG_CMSG_CLOEXEC);
    if (n <= 0 || msg.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) return 0;
    struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
    if (c) {
        if (c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS ||
            c->cmsg_len != CMSG_LEN(sizeof(int)) || CMSG_NXTHDR(&msg, c)) return 0;
        memcpy(&p->fd, CMSG_DATA(c), sizeof p->fd);
    }
    p->size = (size_t)n;
    return 1;
}

// The terminal is passed by descriptor, never by a user-controlled path.
// Do not echo input or expose the prompt to the JavaScript process.
static int hidden(int tty, const char *label, unsigned char *buf, int phrase) {
    struct termios original, mode;
    if (tty < 0 || tcgetattr(tty, &original)) return -1;
    mode = original;
    mode.c_lflag &= ~(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
    mode.c_cc[VMIN] = 1;
    mode.c_cc[VTIME] = 0;
    if (tcsetattr(tty, TCSAFLUSH, &mode)) return -1;
    int count = 0;
    unsigned char ch = 0;
    struct pollfd ready = {.fd = tty, .events = POLLIN};
    if (write(tty, label, strlen(label)) != (ssize_t)strlen(label)) count = -1;
    while (count >= 0) {
        if (poll(&ready, 1, 120000) != 1 || read(tty, &ch, 1) != 1) { count = -1; break; }
        if (ch == '\r' || ch == '\n') break;
        if (ch == 8 || ch == 127) {
            if (count) buf[--count] = 0;
        } else if (ch < (phrase ? 32 : 33) || ch > 126 || count == KEY_LIMIT) {
            count = -1;
        } else {
            buf[count++] = ch;
        }
    }
    OPENSSL_cleanse(&ch, sizeof ch);
    if (tcsetattr(tty, TCSAFLUSH, &original) || write(tty, "\n", 1) != 1) return -1;
    return count;
}

static int read_phrase(packet *p, unsigned char *out) {
    int create = p->data[0] == 'C';
    if (master_ready() || p->size != (create ? 1 : WRAPPED_SIZE + 1)) return 0;
    unsigned char phrase[KEY_LIMIT], again[KEY_LIMIT];
    int n = hidden(p->fd, "OpenModelBridge passphrase (hidden): ", phrase, 1);
    int ok = n > 0;
    if (create) {
        ok = n >= 12 && hidden(p->fd, "Confirm passphrase (hidden): ", again, 1) == n &&
             !CRYPTO_memcmp(phrase, again, n) && wrap_master(phrase, n, out);
    } else if (ok) {
        ok = unlock_master(phrase, n, p->data + 1);
    }
    OPENSSL_cleanse(phrase, sizeof phrase);
    OPENSSL_cleanse(again, sizeof again);
    return ok ? (create ? WRAPPED_SIZE : 1) : 0;
}

static int read_key(packet *p, unsigned char *out) {
    if (!master_ready() || p->size < 3 || p->data[p->size - 1]) return 0;
    char *binding = (char *)p->data + 1;
    unsigned char key[KEY_LIMIT];
    int n = 0;
    if (p->data[0] == 'M') {
        unsigned char ch = 0;
        ssize_t got;
        while ((got = read(p->fd, &ch, 1)) == 1) {
            if (ch < 33 || ch > 126 || n == KEY_LIMIT) { n = -1; break; }
            key[n++] = ch;
        }
        OPENSSL_cleanse(&ch, sizeof ch);
        if (got < 0) n = -1;
    } else {
        n = hidden(p->fd, "API key (hidden): ", key, 0);
    }
    int valid = n > 0;
    if (!strncmp(binding, "ali:", 4)) valid = n >= 6 && !memcmp(key, "sk-sp-", 6);
    if (!strncmp(binding, "mimo:", 5)) valid = (n >= 3 && !memcmp(key, "tp-", 3)) ||
                                                (n >= 4 && !memcmp(key, "ttp-", 4));
    if (!strncmp(binding, "omp:", 4)) valid = n >= 7 && !memcmp(key, "sk-omp-", 7);
    int ok = valid && seal_key(binding, key, n, out);
    OPENSSL_cleanse(key, sizeof key);
    return ok ? n + ENVELOPE_SIZE : n == 0 ? -1 : 0;
}

// Only an empty v2 RAM handoff is safe to import without an interactive
// passphrase. Leave nonempty handoffs with the original gateway.
static int empty_legacy(int fd) {
    char line[1024];
    size_t n = 0;
    while (n < sizeof line - 1 && read(fd, line + n, 1) == 1) {
        if (line[n++] == '\n') break;
    }
    line[n] = 0;
    int ok = n > 4 && line[0] == '[' && line[n-2] == ']' && line[n-1] == '\n';
    for (size_t i = 1; ok && i < n-2; i++) {
        if (i % 3 == 0 ? line[i] != ',' : line[i] != '"') ok = 0;
    }
    OPENSSL_cleanse(line, sizeof line);
    return ok;
}

// Only the gateway owns this anonymous channel. Replies contain public
// certificates, ciphertext or status. No plaintext credential goes to Go.
static int broker(void) {
    packet in;
    unsigned char out[PACKET];
    if (!generate_identities() || !send_packet(3, "1", 1, -1)) return 1;
    while (recv_packet(3, &in)) {
        int n = 0;
        out[1] = 0;
        switch (in.data[0]) {
        case 'C': case 'U': n = read_phrase(&in, out + 1); break;
        case 'K': case 'M': n = read_key(&in, out + 1); break;
        case 'F': forget_master(); n = 1; break;
        case 'R': n = master_ready(); break;
        case 'T': case 'D': n = transfer_master(in.fd, in.data[0] == 'T'); break;
        case 'L': n = empty_legacy(in.fd); break;
        case 'I': if (in.size == 2 && in.fd >= 0) n = identity(in.data[1], in.fd); break;
        case 'P': if (in.size == 2) n = public_certificate(in.data[1], out + 1); break;
        case 'V': case 'A': {
            if (in.size < 3) break;
            unsigned char *end = memchr(in.data + 2, 0, in.size - 2);
            if (!end || !master_ready()) break;
            size_t len = in.size - (size_t)(end + 1 - in.data);
            unsigned char key[KEY_LIMIT];
            if (open_key((char *)in.data + 2, end + 1, len, key)) {
                if (in.data[0] == 'V') n = 1;
                else if (in.fd >= 0) {
                    unsigned char value[KEY_LIMIT + 1];
                    value[0] = in.data[1];
                    memcpy(value + 1, key, len - ENVELOPE_SIZE);
                    n = send_packet(in.fd, value, len - ENVELOPE_SIZE + 1, -1);
                    OPENSSL_cleanse(value, sizeof value);
                }
            }
            OPENSSL_cleanse(key, sizeof key);
            break;
        }
        }
        if (in.fd >= 0) close(in.fd);
        out[0] = n > 0 ? '1' : n < 0 ? '2' : '0';
        if (!send_packet(3, out, n > 0 ? (size_t)n + 1 : 1, -1)) break;
        OPENSSL_cleanse(&in, sizeof in);
        OPENSSL_cleanse(out, sizeof out);
    }
    forget_master();
    erase_identities();
    return 0;
}

int main(int argc, char **argv) {
    if (getuid() == 0 || getuid() != geteuid() || argc < 2 || prctl(PR_SET_PDEATHSIG, SIGTERM)) return 1;
    signal(SIGPIPE, SIG_IGN);
    // The bootstrap checks /proc/<pid>/exe before the client disables
    // dumpability. It releases no private material until the lock succeeds.
    if (argc == 2 && !strcmp(argv[1], "control")) return relay(3, 1);
    if (argc == 2 && !strcmp(argv[1], "client")) return relay(3, 0);
    if (argc == 2 && !strcmp(argv[1], "terminal")) return relay(3, 2);
    if (argc == 2 && !strcmp(argv[1], "claude")) return relay(3, 3);
    if (!protect_memory() || !OPENSSL_init_ssl(OPENSSL_INIT_NO_LOAD_CONFIG, NULL)) return 1;
    if (argc == 2 && !strcmp(argv[1], "check")) return 0;
    if (argc == 2 && !strcmp(argv[1], "broker")) return broker();
    if (argc == 2 && !strcmp(argv[1], "serve")) return serve(3, 4, 0);
    if (argc == 2 && !strcmp(argv[1], "admin")) return serve(3, 4, 1);
    if (argc == 3 && !strcmp(argv[1], "upstream")) return upstream(3, 4, argv[2], 0);
    if (argc == 3 && !strcmp(argv[1], "fixture")) return upstream(3, 4, argv[2], 1);
    return 1;
}
