#ifndef OMB_VAULT_H
#define OMB_VAULT_H
#include <stddef.h>

enum { MASTER_SIZE = 32, SALT_SIZE = 16, NONCE_SIZE = 12, TAG_SIZE = 16,
       ENVELOPE_SIZE = 1 + NONCE_SIZE + TAG_SIZE, WRAPPED_SIZE = SALT_SIZE + MASTER_SIZE + ENVELOPE_SIZE,
       KEY_LIMIT = 4096 };

int wrap_master(const unsigned char *phrase, size_t length, unsigned char *wrapped);
int unlock_master(const unsigned char *phrase, size_t length, const unsigned char *wrapped);
int master_ready(void);
void forget_master(void);
int transfer_master(int fd, int send);
int seal_key(const char *binding, const unsigned char *key, size_t length, unsigned char *sealed);
int open_key(const char *binding, const unsigned char *sealed, size_t length, unsigned char *key);
#endif
