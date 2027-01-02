#include "vault.h"
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <string.h>
#include <sys/socket.h>

static unsigned char master[MASTER_SIZE];
static int unlocked;

int master_ready(void) { return unlocked; }

// The descriptor connects two brokers directly. The old process keeps its
// copy until the update commits. A failed transfer clears the receiver.
int transfer_master(int fd, int sending) {
    if (fd < 0 || (!sending && unlocked)) return 0;
    if (sending) {
        if (!unlocked) return send(fd, "0", 1, MSG_NOSIGNAL) == 1;
        return send(fd, master, sizeof master, MSG_NOSIGNAL) == sizeof master;
    }
    unsigned char buf[MASTER_SIZE + 1];
    ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n == MASTER_SIZE) {
        memcpy(master, buf, MASTER_SIZE);
        unlocked = 1;
    }
    int ok = unlocked || (n == 1 && buf[0] == '0');
    OPENSSL_cleanse(buf, sizeof buf);
    return ok;
}

void forget_master(void) {
    OPENSSL_cleanse(master, sizeof master);
    unlocked = 0;
}

// Version, nonce, ciphertext, authentication tag. Only authenticated
// plaintext may leave this function, even on a truncated or damaged item.
static int transform(int encrypt, const unsigned char *secret, const char *binding,
                     unsigned char *envelope, unsigned char *plain, size_t length) {
    if (!length || length > KEY_LIMIT || !binding || !*binding) return 0;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    unsigned char *nonce = envelope + 1;
    unsigned char *cipher = nonce + NONCE_SIZE;
    unsigned char *tag = cipher + length;
    unsigned char tail[EVP_MAX_BLOCK_LENGTH];
    int written = 0;
    if (encrypt) envelope[0] = 1;
    int ok = ctx && envelope[0] == 1 && (!encrypt || RAND_bytes(nonce, NONCE_SIZE) == 1) &&
        EVP_CipherInit_ex(ctx, EVP_aes_256_gcm(), NULL, secret, nonce, encrypt) == 1 &&
        EVP_CipherUpdate(ctx, NULL, &written, (const unsigned char *)binding, strlen(binding)) == 1 &&
        EVP_CipherUpdate(ctx, encrypt ? cipher : plain, &written, encrypt ? plain : cipher, length) == 1 &&
        written == (int)length &&
        (encrypt || EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, TAG_SIZE, tag) == 1) &&
        EVP_CipherFinal_ex(ctx, tail, &written) == 1 && written == 0 &&
        (!encrypt || EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, TAG_SIZE, tag) == 1);
    EVP_CIPHER_CTX_free(ctx);
    OPENSSL_cleanse(tail, sizeof tail);
    if (!ok) OPENSSL_cleanse(encrypt ? envelope : plain, length + (encrypt ? ENVELOPE_SIZE : 0));
    return ok;
}

static int derive(int create, const unsigned char *phrase, size_t length, unsigned char *wrapped) {
    unsigned char derived[MASTER_SIZE];
    if (unlocked || !length || length > KEY_LIMIT) return 0;
    int ok = (!create || (RAND_bytes(wrapped, SALT_SIZE) == 1 && RAND_bytes(master, sizeof master) == 1)) &&
        PKCS5_PBKDF2_HMAC((const char *)phrase, length, wrapped, SALT_SIZE, 600000,
                          EVP_sha256(), sizeof derived, derived) == 1 &&
        transform(create, derived, "openmodelbridge/master/v1", wrapped + SALT_SIZE, master, sizeof master);
    OPENSSL_cleanse(derived, sizeof derived);
    if (!ok) forget_master();
    unlocked = ok;
    return ok;
}

int wrap_master(const unsigned char *phrase, size_t length, unsigned char *wrapped) {
    return derive(1, phrase, length, wrapped);
}

int unlock_master(const unsigned char *phrase, size_t length, const unsigned char *wrapped) {
    return derive(0, phrase, length, (unsigned char *)wrapped);
}

int seal_key(const char *binding, const unsigned char *key, size_t length, unsigned char *sealed) {
    return unlocked && transform(1, master, binding, sealed, (unsigned char *)key, length);
}

int open_key(const char *binding, const unsigned char *sealed, size_t length, unsigned char *key) {
    return unlocked && length > ENVELOPE_SIZE &&
        transform(0, master, binding, (unsigned char *)sealed, key, length - ENVELOPE_SIZE);
}
