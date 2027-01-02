#!/bin/bash
# Disposable guest only. Extract the command-line tools without enabling services.
set -euo pipefail
test ! -e .git && test ! -e /run/user/"$(id -u)"/bus || exit 2
cd "$1"
for p in dbus-bin dbus-daemon dbus-session-bus-common gnome-keyring libgck-1-0 libgcr-base-3-1 libsecret-1-0 libsecret-tools libdbus-1-3 libp11-kit0 systemd libsystemd-shared libglib2.0-0t64 libffi8 libcap2 libcryptsetup12 libkmod2 libip4tc2 libargon2-1 libjson-c5 libdevmapper1.02.1 libfdisk1; do
  dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' && continue
  pkg=$(apt-cache show "$p")
  rel=$(awk '/^Filename: /{print $2;exit}' <<<"$pkg")
  sha=$(awk '/^SHA256: /{print $2;exit}' <<<"$pkg")
  curl --retry 2 -fsSL "https://archive.ubuntu.com/ubuntu/$rel" -o "$p.deb" ||
    curl --retry 2 -fsSL "https://snapshot.ubuntu.com/ubuntu/20260915T000000Z/$rel" -o "$p.deb"
  echo "$sha  $p.deb" | sha256sum -c -
  sudo -n dpkg-deb -x "$p.deb" keyring-deps
done
sudo -n cp -a --update=none keyring-deps/usr/. /usr/
sudo -n ldconfig
for tool in dbus-daemon gnome-keyring-daemon secret-tool busctl; do
  test "$(stat -c %u "/usr/bin/$tool")" = 0
  ldd "/usr/bin/$tool" | grep 'not found' && exit 1
done
true
