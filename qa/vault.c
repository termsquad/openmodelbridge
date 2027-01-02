#define _GNU_SOURCE
#include "../gateway/native/vault.h"
#include "../gateway/native/memory.h"
#include <assert.h>
#include <string.h>
#include <sys/resource.h>

int main(void) {
    const unsigned char phrase[] = "fixture-only passphrase for testing";
    const char *binding = "installation/ci/https://fixture.invalid";
    unsigned char key[KEY_LIMIT], restored[KEY_LIMIT];
    unsigned char first[KEY_LIMIT + ENVELOPE_SIZE], second[sizeof first], wrapped[WRAPPED_SIZE];
    memset(key, 'a', sizeof key);
    assert(!setrlimit(RLIMIT_MEMLOCK, &(struct rlimit){8388608, 8388608}));
    assert(protect_memory());
    assert(!master_ready() && !seal_key(binding, key, sizeof key, first));
    assert(wrap_master(phrase, sizeof phrase, wrapped) && master_ready());
    assert(seal_key(binding, key, sizeof key, first) && seal_key(binding, key, sizeof key, second));
    assert(memcmp(first, second, sizeof first));
    assert(!memmem(first, sizeof first, key, 64));
    forget_master();
    assert(!open_key(binding, first, sizeof first, restored));
    assert(!unlock_master(phrase, sizeof phrase - 2, wrapped) && !master_ready());
    assert(unlock_master(phrase, sizeof phrase, wrapped));
    assert(open_key(binding, first, sizeof first, restored));
    assert(!memcmp(key, restored, sizeof key));
    assert(!open_key("other", first, sizeof first, restored));
    assert(!open_key(binding, first, sizeof first - 1, restored));
    first[sizeof first - 1] ^= 1;
    assert(!open_key(binding, first, sizeof first, restored));
    for (size_t i = 0; i < sizeof restored; ++i) assert(!restored[i]);
    forget_master();
    wrapped[0] ^= 1;
    assert(!unlock_master(phrase, sizeof phrase, wrapped) && !master_ready());
    return 0;
}
