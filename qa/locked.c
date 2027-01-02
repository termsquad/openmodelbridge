// Exercise OpenSSL in a disposable process under the account's hard limit.
#include <openssl/ssl.h>
#include <openssl/err.h>
#include <openssl/x509.h>
#include <openssl/evp.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/prctl.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "../gateway/native/memory.h"

static void report(void) {
    FILE *f = fopen("/proc/self/status", "r");
    assert(f);
    char line[256];
    while (fgets(line, sizeof line, f))
        if (!strncmp(line, "VmLck:", 6) || !strncmp(line, "VmRSS:", 6) ||
            !strncmp(line, "VmSize:", 7))
            fputs(line, stdout);
    fclose(f);
}

int main(void) {
    setbuf(stdout, NULL);
    struct rlimit budget = {8 * 1024 * 1024, 8 * 1024 * 1024};
    assert(!setrlimit(RLIMIT_MEMLOCK, &budget));
    report();
    if (!protect_memory()) {
        perror("protect_memory");
        return 1;
    }
    assert(!prctl(PR_GET_DUMPABLE, 0, 0, 0, 0));
    void *future = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    assert(future != MAP_FAILED);
    memset(future, 1, 4096);
    assert(!getrlimit(RLIMIT_CORE, &budget) && !budget.rlim_cur && !budget.rlim_max);
    FILE *maps = fopen("/proc/self/smaps", "r");
    assert(maps);
    char mapping[512];
    int writable = 0;
    while (fgets(mapping, sizeof mapping, maps)) {
        unsigned long start, end;
        char perm[5];
        if (sscanf(mapping, "%lx-%lx %4s", &start, &end, perm) == 3)
            writable = perm[1] == 'w';
        if (writable && !strncmp(mapping, "VmFlags:", 8))
            assert(strstr(mapping, " lo "));
    }
    fclose(maps);
    EVP_PKEY *key = EVP_PKEY_Q_keygen(NULL, NULL, "EC", "prime256v1");
    assert(key);
    X509 *cert = X509_new();
    assert(cert && X509_set_version(cert, 2));
    assert(ASN1_INTEGER_set(X509_get_serialNumber(cert), 1));
    assert(X509_gmtime_adj(X509_getm_notBefore(cert), -60));
    assert(X509_gmtime_adj(X509_getm_notAfter(cert), 3600));
    assert(X509_set_pubkey(cert, key));
    X509_NAME *name = X509_get_subject_name(cert);
    assert(X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, (unsigned char *)"test", -1, -1, 0));
    assert(X509_set_issuer_name(cert, name));
    assert(X509_sign(cert, key, EVP_sha256()));
    unsigned char derived[32], salt[16] = {0};
    assert(PKCS5_PBKDF2_HMAC("synthetic", 9, salt, 16, 600000, EVP_sha256(), 32, derived));
    SSL_CTX *ctx = SSL_CTX_new(TLS_method());
    assert(ctx && SSL_CTX_set_min_proto_version(ctx, TLS1_3_VERSION));
    assert(SSL_CTX_use_certificate(ctx, cert) && SSL_CTX_use_PrivateKey(ctx, key));
    assert(X509_STORE_add_cert(SSL_CTX_get_cert_store(ctx), cert));
    SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER | SSL_VERIFY_FAIL_IF_NO_PEER_CERT, NULL);
    SSL *a = SSL_new(ctx), *b = SSL_new(ctx);
    BIO *x, *y;
    assert(a && b && BIO_new_bio_pair(&x, 0, &y, 0));
    SSL_set_bio(a, x, x);
    SSL_set_bio(b, y, y);
    SSL_set_connect_state(a);
    SSL_set_accept_state(b);
    for (int i = 0; i < 10; i++) {
        int ar = SSL_do_handshake(a);
        if (ar != 1 && SSL_get_error(a, ar) != SSL_ERROR_WANT_READ) {
            report();
            ERR_print_errors_fp(stderr);
            return 1;
        }
        int br = SSL_do_handshake(b);
        if (br != 1 && SSL_get_error(b, br) != SSL_ERROR_WANT_READ) {
            report();
            ERR_print_errors_fp(stderr);
            return 1;
        }
        if (ar == 1 && br == 1) break;
    }
    assert(SSL_is_init_finished(a) && SSL_is_init_finished(b));
    char payload[16384] = {0}, received[16384];
    for (int i = 0; i < 256; i++) {
        assert(SSL_write(a, payload, sizeof payload) == sizeof payload);
        assert(SSL_read(b, received, sizeof received) == sizeof received);
    }
    report();
    OPENSSL_cleanse(derived, sizeof derived);
    SSL_free(a);
    SSL_free(b);
    SSL_CTX_free(ctx);
    EVP_PKEY_free(key);
    X509_free(cert);
    puts("PASS: locked TLS 1.3, PBKDF2 and 4 MiB transfer");
}
