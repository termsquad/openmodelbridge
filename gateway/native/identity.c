#include "agent.h"
#include <openssl/pem.h>
#include <openssl/x509v3.h>
#include <string.h>
#include <unistd.h>

static struct {
    EVP_PKEY *key;
    X509 *cert;
} identities[3];

static int index_of(char role) {
    switch (role) {
    case 's': case 'a': return 0;
    case 'c': return 1;
    case 'i': return 2;
    default: return -1;
    }
}

int generate_identities(void) {
    const char *names[] = {"service", "control", "client"};
    for (int i = 0; i < 3; i++) {
        EVP_PKEY *key = identities[i].key = EVP_PKEY_Q_keygen(NULL, NULL, "EC", "prime256v1");
        X509 *cert = identities[i].cert = X509_new();
        if (!key || !cert || !X509_set_version(cert, 2) ||
            !ASN1_INTEGER_set(X509_get_serialNumber(cert), i + 1) ||
            !X509_gmtime_adj(X509_getm_notBefore(cert), -60) ||
            !X509_gmtime_adj(X509_getm_notAfter(cert), 365L * 86400) || !X509_set_pubkey(cert, key)) return 0;
        X509_NAME *name = X509_get_subject_name(cert);
        if (!X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, (const unsigned char *)names[i], -1, -1, 0) ||
            !X509_set_issuer_name(cert, name)) return 0;
        if (!i) {
            X509_EXTENSION *ext = X509V3_EXT_conf_nid(NULL, NULL, NID_subject_alt_name, "IP:127.0.0.1");
            int ok = ext && X509_add_ext(cert, ext, -1);
            X509_EXTENSION_free(ext);
            if (!ok) return 0;
        }
        if (!X509_sign(cert, key, EVP_sha256())) return 0;
    }
    return 1;
}

void erase_identities(void) {
    for (int i = 0; i < 3; i++) {
        EVP_PKEY_free(identities[i].key);
        X509_free(identities[i].cert);
    }
    memset(identities, 0, sizeof identities);
}

int public_certificate(char role, unsigned char *out) {
    int i = index_of(role);
    if (i < 0) return 0;
    BIO *bio = BIO_new(BIO_s_mem());
    int n = bio && PEM_write_bio_X509(bio, identities[i].cert) ? BIO_read(bio, out, PART) : 0;
    BIO_free(bio);
    return n;
}

// The destination is a connected, private descriptor. Only the matching
// role's key is transferred, and never through the gateway's command pipe.
int identity(char role, int fd) {
    int i = index_of(role);
    if (i < 0 || role == 'a') return 0;
    unsigned char buf[PART], *cursor = buf;
    int n = i2d_PrivateKey(identities[i].key, NULL);
    int ok = n > 0 && n <= PART && i2d_PrivateKey(identities[i].key, &cursor) == n &&
             send_packet(fd, buf, n, -1);
    OPENSSL_cleanse(buf, sizeof buf);
    for (int j = 0; ok && j < 3; j++) {
        cursor = buf;
        n = i2d_X509(identities[j].cert, NULL);
        ok = n > 0 && n <= PART && i2d_X509(identities[j].cert, &cursor) == n &&
             send_packet(fd, buf, n, -1);
    }
    return ok;
}

SSL_CTX *load_identity(int channel, char role) {
    packet in;
    int idx = index_of(role);
    if (idx < 0 || !recv_packet(channel, &in) || in.fd >= 0) return NULL;
    const unsigned char *data = in.data;
    EVP_PKEY *key = d2i_AutoPrivateKey(NULL, &data, in.size);
    OPENSSL_cleanse(&in, sizeof in);
    SSL_CTX *ctx = SSL_CTX_new(TLS_method());
    int ok = key && ctx && SSL_CTX_set_min_proto_version(ctx, TLS1_3_VERSION) &&
             SSL_CTX_use_PrivateKey(ctx, key);
    EVP_PKEY_free(key);
    for (int i = 0; i < 3 && ok; i++) {
        if (!recv_packet(channel, &in) || in.fd >= 0) { ok = 0; break; }
        data = in.data;
        X509 *cert = d2i_X509(NULL, &data, in.size);
        ok = cert && data == in.data + in.size;
        if (ok && i == idx) ok = SSL_CTX_use_certificate(ctx, cert) && SSL_CTX_check_private_key(ctx);
        if (ok && (idx ? i == 0 : i == (role == 'a' ? 1 : 2)))
            ok = X509_STORE_add_cert(SSL_CTX_get_cert_store(ctx), cert);
        X509_free(cert);
    }
    if (!ok) { SSL_CTX_free(ctx); return NULL; }
    SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER | SSL_VERIFY_FAIL_IF_NO_PEER_CERT, NULL);
    SSL_CTX_set_options(ctx, SSL_OP_NO_TICKET);
    SSL_CTX_set_num_tickets(ctx, 0);
    SSL_CTX_set_session_cache_mode(ctx, SSL_SESS_CACHE_OFF);
    return ctx;
}
