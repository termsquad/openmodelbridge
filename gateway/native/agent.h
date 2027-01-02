#ifndef OMB_AGENT_H
#define OMB_AGENT_H
#include <openssl/ssl.h>
#include "vault.h"

enum { PACKET = 16384, PART = 4096 };
typedef struct {
    unsigned char data[PACKET];
    size_t size;
    int fd;
} packet;

int bash_filter(void);
int check_overlay(void);
int send_packet(int fd, const void *buf, size_t size, int pass);
int recv_packet(int fd, packet *p);
int generate_identities(void);
int identity(char role, int fd);
int public_certificate(char role, unsigned char *out);
SSL_CTX *load_identity(int channel, char role);
int serve(int fd, int channel, int admin);
int relay(int fd, int admin);
int upstream(int fd, int channel, const char *host, int plaintext);
void erase_identities(void);
#endif
