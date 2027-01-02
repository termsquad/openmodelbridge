#!/bin/bash
# Prepare a disposable, signed-out Linux guest. Never stage in a real profile.
set +x
set -euo pipefail
umask 077
ulimit -c 0
[[ $# == 0 && $EUID != 0 && $(uname -sm) == 'Linux x86_64' && ! -e .git && ! -e /etc/codex ]]
guest=$(getent passwd "$(id -u)" | cut -d: -f6)
[[ $guest =~ ^/home/[a-zA-Z0-9._-]+$ && ! -e "$HOME/.codex" && ! -L "$HOME/.codex" ]]
[[ -z ${HERDR_ENV-}${CLAUDECODE-}${CODEX_THREAD_ID-} && $(wc -l < /proc/swaps) == 1 ]]
for tool in bwrap openssl go node npm python3 flock; do command -v "$tool" >/dev/null; done
root=$(mktemp -d "$guest/omb.XXXXXXXX")
holder=$(mktemp -d /tmp/omb.XXXXXXXX)
trap 'rm -rf -- "$root" "$holder"' EXIT
npm ci --ignore-scripts --omit=optional --no-audit --no-fund
node_modules/.bin/tsc
node scripts/build-native.mjs
mkdir "$root/bin" "$root/scripts"
cp -R dist "$root/dist"
printf '{"type":"module"}\n' > "$root/dist/package.json"
cp scripts/codex-{stage.sh,launch.sh,guest.mjs,guest.py} "$root/scripts/"
sed -i "s|const pairHome = '';|const pairHome = '$holder/home';|" "$root/dist/linux.js"
grep -Fq "const pairHome = '$holder/home';" "$root/dist/linux.js"
(cd gateway && go build -trimpath -ldflags "-X main.pairHome=$holder/home -X main.codexHome=$holder/home" -o "$root/dist/gateway" .)
npm install --prefix "$root" --registry=https://registry.npmjs.org --ignore-scripts --no-fund --no-audit \
  --fetch-retries=1 @openai/codex@0.180.0 ws@8.18.3
cp "$root"/node_modules/@openai/codex-linux-x64/vendor/*/bin/codex "$root/bin/codex"
mkdir -p "$HOME/.local/bin"
for name in omb codex; do
  [[ ! -e "$HOME/.local/bin/$name" && ! -L "$HOME/.local/bin/$name" ]]
done
env -i HOME="$holder/home" LANG=C.UTF-8 TERM=xterm-256color PATH=/usr/local/bin:/usr/bin:/bin \
  /bin/bash "$root/scripts/codex-stage.sh"
trap - EXIT
for name in omb codex; do
  ln -sT "$root/commands/$name" "$HOME/.local/bin/$name"
done
echo 'Staged omb and codex. Verify both commands in the guest terminal before handoff.'
