#!/bin/bash
set -euo pipefail
out=$(realpath "$1")
cd "$(dirname "$0")"
echo '25bc6476292b2e614220989c77b0b6fca87bb2525d9747b31a6639b1fb602418  socat-1.8.1.3.tar.bz2' | sha256sum -c -
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xjf socat-1.8.1.3.tar.bz2 -C "$work" --strip-components=1
cd "$work"
export SOURCE_DATE_EPOCH=1782432000
CFLAGS='-O2 -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE' LDFLAGS='-pie -Wl,-z,relro,-z,now' \
  ./configure --disable-openssl --disable-readline --disable-libwrap --disable-exec --disable-system --disable-shell >configure.log
make -j4 socat >build.log
strip socat
./socat -V
readelf -d socat | grep NEEDED
cp socat "$out"
