#define _GNU_SOURCE
#include "agent.h"
#include "memory.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static int local_socket(const char *path, int type) {
    struct sockaddr_un addr = {.sun_family = AF_UNIX};
    int fd = socket(AF_UNIX, type | SOCK_CLOEXEC, 0);
    if (fd < 0 || strlen(path) >= sizeof addr.sun_path) return -1;
    strcpy(addr.sun_path, path);
    if (connect(fd, (struct sockaddr *)&addr, sizeof addr)) { close(fd); return -1; }
    return fd;
}

static int write_all(int fd, const unsigned char *buf, size_t size) {
    while (size) {
        ssize_t n = write(fd, buf, size);
        if (n <= 0) return 0;
        size -= (size_t)n;
        buf += n;
    }
    return 1;
}

// One connection serves one request. The plaintext half is always an
// inherited socketpair; TLS and all credentials stay in this process.
static int stream(SSL *tls, int remote, int local, int auth_channel, packet *auth, SSL *frontend, size_t remaining) {
    struct pollfd fds[] = {{remote, POLLIN, 0}, {local, POLLIN, 0}, {auth_channel, POLLIN, 0}};
    unsigned char buf[PART];
    int ok = 0;
    for (;;) {
        int pending = tls && SSL_pending(tls);
        int local_pending = frontend && SSL_pending(frontend);
        if (!pending && !local_pending && poll(fds, 3, 600000) <= 0) break;
        if (fds[2].revents & POLLHUP) fds[2].fd = -1;
        if (fds[2].fd >= 0 && fds[2].revents) {
            packet req;
            if (!recv_packet(auth_channel, &req) || req.fd < 0 || req.size != 1 ||
                req.data[0] != 'N' || !auth || !auth->size) break;
            int sent = send_packet(req.fd, auth->data, auth->size, -1);
            close(req.fd);
            OPENSSL_cleanse(auth, sizeof *auth);
            if (!sent) break;
            fds[2].fd = -1;
        }
        if (pending || fds[0].revents) {
            if (!remaining) break;
            size_t limit = remaining < sizeof buf ? remaining : sizeof buf;
            int n = tls ? SSL_read(tls, buf, limit) : (int)read(remote, buf, limit);
            if (n <= 0) { ok = 1; break; }
            remaining -= (size_t)n;
            if (frontend ? SSL_write(frontend, buf, n) != n : !write_all(local, buf, n)) break;
        }
        if (local_pending || fds[1].revents) {
            ssize_t n = frontend ? SSL_read(frontend, buf, sizeof buf) : read(local, buf, sizeof buf);
            if (n <= 0) { ok = 1; break; }
            if (tls ? SSL_write(tls, buf, (int)n) != n : !write_all(remote, buf, n)) break;
        }
    }
    OPENSSL_cleanse(buf, sizeof buf);
    return ok;
}

// Parse only the HTTP/1.1 header section, rejecting ambiguous field names,
// folded headers and multiple credential fields. The body is streamed as-is.
static int inbound(SSL *tls, int local, packet *auth, size_t *remaining) {
    char buf[32768];
    int size = 0, ok = 0;
    char *end = NULL;
    int have_length = 0;
    while (!end && size < (int)sizeof buf - 1) {
        int n = SSL_read(tls, buf + size, sizeof buf - 1 - size);
        if (n <= 0) goto done;
        size += n;
        buf[size] = 0;
        end = strstr(buf, "\r\n\r\n");
    }
    if (!end) goto done;
    char *line = strstr(buf, "\r\n");
    if (!line || strncmp(buf, "POST ", 5) || memchr(buf, '\n', line - buf) || memchr(buf, '\r', line - buf)) goto done;
    char *path = buf + 5;
    if (strncmp(path, "/v1/messages", 12) && strncmp(path, "/v1/responses ", 14)) goto done;
    line += 2;
    if (!write_all(local, (unsigned char *)buf, line - buf)) goto done;
    while (line < end) {
        char *next = strstr(line, "\r\n");
        char *colon = strchr(line, ':');
        if (!next || !colon || colon >= next || line == colon ||
            memchr(line, '\n', next - line) || memchr(line, '\r', next - line)) goto done;
        for (char *p = line; p < colon; p++)
            if (*p <= 32 || *p >= 127) goto done;
        int bearer = colon - line == 13 && !strncasecmp(line, "authorization", 13);
        int api = colon - line == 9 && !strncasecmp(line, "x-api-key", 9);
        if (colon - line == 17 && !strncasecmp(line, "transfer-encoding", 17)) goto done;
        if (colon - line == 14 && !strncasecmp(line, "content-length", 14)) {
            if (have_length) goto done;
            have_length = 1;
            char *value = colon + 1;
            while (value < next && *value == ' ') value++;
            if (value == next) goto done;
            for (; value < next; value++) {
                if (*value < '0' || *value > '9' || *remaining > 32*1024*1024) goto done;
                *remaining = *remaining * 10 + (*value - '0');
            }
        }
        if (bearer || api) {
            if (auth->size || next - line >= KEY_LIMIT + 32) goto done;
            char *value = colon + 1;
            while (value < next && *value == ' ') value++;
            if (value == next || (bearer && (next - value <= 7 || memcmp(value, "Bearer ", 7)))) goto done;
            if (bearer) value += 7;
            for (char *p = value; p < next; p++) if (*p <= 32 || *p >= 127 || *p == ',') goto done;
            auth->size = (size_t)(next - value) + 1;
            auth->data[0] = api ? 'X' : 'B';
            memcpy(auth->data + 1, value, auth->size - 1);
            const char *placeholder = api ? "X-Api-Key: mock-native" : "Authorization: Bearer mock-native";
            // The loopback Codex fixture checks a fixed public sentinel.
            // Never forward the original field, even on a laboratory build.
            if (bearer && !strncmp(path, "/v1/responses ", 14) &&
                next - value == 14 && !memcmp(value, "synthetic-only", 14))
                placeholder = "Authorization: Bearer synthetic-only";
            if (!write_all(local, (unsigned char *)placeholder, strlen(placeholder))) goto done;
        } else if (!write_all(local, (unsigned char *)line, next - line)) goto done;
        if (!write_all(local, (const unsigned char *)"\r\n", 2)) goto done;
        line = next + 2;
    }
    size_t body = size - (size_t)(end + 4 - buf);
    if (!have_length || body > *remaining || *remaining > 32*1024*1024) goto done;
    *remaining -= body;
    ok = write_all(local, (unsigned char *)end + 2, body + 2);
done:
    OPENSSL_cleanse(buf, sizeof buf);
    return ok;
}

int serve(int fd, int channel, int admin) {
    SSL_CTX *ctx = load_identity(channel, admin ? 'a' : 's');
    SSL *tls = ctx ? SSL_new(ctx) : NULL;
    packet auth = {0};
    size_t remaining = admin ? SIZE_MAX : 0;
    int ok = tls && SSL_set_fd(tls, fd) && SSL_accept(tls) == 1;
    if (ok && !admin) ok = inbound(tls, 5, &auth, &remaining);
    if (ok) ok = stream(tls, fd, 5, admin ? -1 : channel, &auth, NULL, remaining);
    OPENSSL_cleanse(&auth, sizeof auth);
    SSL_free(tls);
    SSL_CTX_free(ctx);
    return ok ? 0 : 1;
}

int relay(int fd, int mode) {
    int admin = mode == 1 || mode == 2;
    int bootstrap = local_socket(admin ? "identity/control.identity" : "identity/client.identity", SOCK_SEQPACKET);
    char ready;
    if (bootstrap < 0 || read(bootstrap, &ready, 1) != 1 || ready != '1' ||
        !protect_memory() || !OPENSSL_init_ssl(OPENSSL_INIT_NO_LOAD_CONFIG, NULL)) return 1;
    if (mode == 2) {
        unsigned char ticket[32];
        if (read(5, ticket, sizeof ticket) != sizeof ticket ||
            !send_packet(bootstrap, ticket, sizeof ticket, 4)) return 1;
        close(4);
        close(5);
    } else if (!send_packet(bootstrap, mode == 3 ? "2" : "1", 1, -1)) return 1;
    SSL_CTX *ctx = load_identity(bootstrap, admin ? 'c' : 'i');
    SSL_CTX *front = mode == 3 ? load_identity(bootstrap, 's') : NULL;
    if (bootstrap >= 0) close(bootstrap);
    if (!ctx || (mode == 3 && !front)) return 1;
    int remote = admin ? local_socket("identity/control.sock", SOCK_STREAM) : socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (!admin && remote >= 0) {
        struct sockaddr_in addr = {.sin_family = AF_INET, .sin_port = htons(19003),
                                    .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
        // TLS 1.3 sends the client Finished and the first HTTP bytes in
        // separate records. Avoid waiting for a delayed ACK on loopback.
        int enabled = 1;
        if (setsockopt(remote, IPPROTO_TCP, TCP_NODELAY, &enabled, sizeof enabled)) {
            close(remote);
            return 1;
        }
        if (connect(remote, (struct sockaddr *)&addr, sizeof addr)) { close(remote); remote = -1; }
    }
    SSL *tls = SSL_new(ctx);
    SSL *local = NULL;
    if (front) {
        // Node hands the accepted socket to this process in nonblocking
        // mode. The relay owns it exclusively and uses blocking OpenSSL I/O.
        int flags = fcntl(fd, F_GETFL);
        if (flags < 0 || fcntl(fd, F_SETFL, flags & ~O_NONBLOCK)) return 1;
        SSL_CTX_set_verify(front, SSL_VERIFY_NONE, NULL);
        local = SSL_new(front);
        if (!local || !SSL_set_fd(local, fd) || SSL_accept(local) != 1) return 1;
    }
    int ok = remote >= 0 && tls && SSL_set_fd(tls, remote) && SSL_connect(tls) == 1 &&
             stream(tls, remote, fd, -1, NULL, local, SIZE_MAX);
    SSL_free(local);
    SSL_CTX_free(front);
    SSL_free(tls);
    SSL_CTX_free(ctx);
    if (remote >= 0) close(remote);
    return ok ? 0 : 1;
}

static int send_header(SSL *tls, int fd, const unsigned char *data, size_t length) {
    return tls ? SSL_write(tls, data, length) == (int)length : write_all(fd, data, length);
}

// The gateway dials a checked address and provides the TLS hostname.
// Credentials are injected only after server verification, before any body.
int upstream(int fd, int channel, const char *host, int plaintext) {
    SSL_CTX *ctx = NULL;
    SSL *tls = NULL;
    packet key = {0};
    int ok = 0;
    if (!plaintext) {
        ctx = SSL_CTX_new(TLS_client_method());
        if (!ctx || !SSL_CTX_set_default_verify_paths(ctx)) goto done;
        SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);
        tls = SSL_new(ctx);
        unsigned char ip[16];
        int literal = inet_pton(AF_INET, host, ip) == 1 || inet_pton(AF_INET6, host, ip) == 1;
        if (!tls || !SSL_set_fd(tls, fd) ||
            !(literal ? X509_VERIFY_PARAM_set1_ip_asc(SSL_get0_param(tls), host) :
               SSL_set_tlsext_host_name(tls, host) && SSL_set1_host(tls, host)) ||
            SSL_connect(tls) != 1) goto done;
    }
    if (!recv_packet(channel, &key) || key.fd >= 0) goto done;
    unsigned char hdr[32768];
    size_t size = 0;
    unsigned char *split = NULL;
    while (!split && size < sizeof hdr) {
        ssize_t n = read(5, hdr + size, sizeof hdr - size);
        if (n <= 0) goto done;
        size += n;
        split = memmem(hdr, size, "\r\n\r\n", 4);
    }
    if (!split || !send_header(tls, fd, hdr, (size_t)(split + 2 - hdr))) goto done;
    if (key.size > 1) {
        const char *prefix = key.data[0] == 'X' ? "X-Api-Key: " : key.data[0] == 'B' ? "Authorization: Bearer " : "";
        if (!*prefix || !send_header(tls, fd, (const unsigned char *)prefix, strlen(prefix)) ||
            !send_header(tls, fd, key.data + 1, key.size - 1) ||
            !send_header(tls, fd, (const unsigned char *)"\r\n", 2)) goto done;
    }
    OPENSSL_cleanse(&key, sizeof key);
    ok = send_header(tls, fd, split + 2, size - (size_t)(split + 2 - hdr)) &&
         stream(tls, fd, 5, -1, NULL, NULL, SIZE_MAX);
done:
    OPENSSL_cleanse(&key, sizeof key);
    SSL_free(tls);
    SSL_CTX_free(ctx);
    return ok ? 0 : 1;
}
