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
for tool in bwrap openssl go node npm; do command -v "$tool" >/dev/null; done
root=$(mktemp -d "$guest/omb-probe.XXXXXXXX")
holder=$(mktemp -d /tmp/omb.XXXXXXXX)
trap 'rm -rf -- "$root" "$holder"' EXIT
npm ci --ignore-scripts --omit=optional --no-audit --no-fund
node_modules/.bin/tsc
mkdir "$root/bin" "$root/scripts" "$root/dist"
cp dist/{config,codex,codex-picker,codex-linux,codex-relay,runtime,platform,linux,target}.js "$root/dist/"
printf '{"type":"module"}\n' > "$root/dist/package.json"
cp scripts/codex-probe.{mjs,sh} "$root/scripts/"
sed -i "s|const pairHome = '';|const pairHome = '$holder/home';|" "$root/dist/linux.js"
grep -Fq "const pairHome = '$holder/home';" "$root/dist/linux.js"
(cd gateway && go build -trimpath -ldflags "-X main.pairHome=$holder/home" -o "$root/dist/gateway" .)
npm install --prefix "$root/cli" --registry=https://registry.npmjs.org --ignore-scripts --no-fund --no-audit \
  --fetch-retries=1 @openai/codex@0.180.0
cp "$root"/cli/node_modules/@openai/codex-linux-x64/vendor/*/bin/codex "$root/bin/codex"
rm -rf -- "$root/cli"
cat > "$root/bin/omb" <<LAUNCH
#!/bin/bash
set -eu
[[ \$# == 0 && -z \${HERDR_ENV-}\${CLAUDECODE-}\${CODEX_THREAD_ID-} ]] || exit 2
exec env -i HOME='$holder/home' LANG=C.UTF-8 TERM=xterm-256color PATH=/usr/local/bin:/usr/bin:/bin \\
  /bin/bash '$root/scripts/codex-probe.sh' --run
LAUNCH
chmod 700 "$root/bin/omb"
env -i HOME="$holder/home" LANG=C.UTF-8 TERM=xterm-256color PATH=/usr/local/bin:/usr/bin:/bin \
  /bin/bash "$root/scripts/codex-probe.sh" --check
test ! -e "$holder/home"
mkdir -p "$HOME/.local/bin"
ln -sT "$root/bin/omb" "$HOME/.local/bin/omb"
trap - EXIT
echo 'Ready for the owner in a private guest terminal. Run omb. Destroy the guest after the check.'
