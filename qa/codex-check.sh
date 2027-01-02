#!/bin/bash
# Remote sandbox only. Prepare the guest before dropping network access.
set -euo pipefail
probe=${1:-resume}
case "$probe" in
  resume|fixed-rpc|fixed-tui|picker|external|tools|confined|fork|fork-tui|fork-auth|paired|confined-fork|confined-repeat|confined-guest) ;;
  *) exit 2 ;;
esac
test "$#" -le 1
test ! -e .git && test ! -e "$HOME/.codex" && test ! -e /etc/codex || exit 2
lab=$(mktemp -d "$(getent passwd "$(id -u)" | cut -d: -f6)/omb.XXXXXXXX")
admin=$(mktemp -d /tmp/omb.XXXXXXXX)
trap 'wait || true; rm -rf -- "$lab" "$admin"' EXIT
extras=()
if [[ $probe == picker || $probe == external || $probe == tools || $probe == confined* || $probe == fork-tui || $probe == fork-auth ]]; then
  extras+=(ws@8.18.3)
  cp qa/codex_picker.mjs qa/codex_tools.py qa/codex_fork.py qa/codex_auth.py "$lab/"
  sed -n '/^($/,/^)/p' experiments/isolation/run.sh | sed '/^npm install/,$d' | sed '$ { /^($/d; }' > "$lab/deps.sh"
  . "$lab/deps.sh"
fi
npm install --prefix "$lab" --no-fund --no-audit --ignore-scripts --fetch-retries=1 @openai/codex@0.180.0 "${extras[@]}" &
cli=$!
npm ci --omit=optional --ignore-scripts --no-fund --no-audit &
deps=$!
sed -n '/^install_go() (/,/^)/p' experiments/isolation/run.sh |
  sed 's/curl -fsSL/curl --retry 2 --retry-all-errors -fsSL/' > "$lab/go.sh"
. "$lab/go.sh"
install_go
export GOROOT="$lab/toolchain/usr/lib/go-1.22"
export PATH="$GOROOT/bin:$PATH"
(cd gateway && go build -tags omb_lab -o "$lab/gateway" .) &
build=$!
wait "$deps"
node_modules/.bin/tsc
node scripts/build-native.mjs
node --test qa/*.test.mjs
wait "$cli"
wait "$build"
(cd gateway && go test ./... && go test -tags omb_lab -run Codex ./... && go vet ./...) &
checks=$!
guest="$lab/home"
scratch=/tmp
if [[ $probe == confined* ]]; then
  guest="$admin/home"
  scratch="$admin/tmp"
  mkdir "$scratch"
  cp qa/codex_omb.py "$lab/"
  cp -r dist "$lab/stage"
  # Same isolated lab target as qa/run.sh, with no change to the account package.
  sed -i 's/export const lab = false/export const lab = true/' "$lab/stage/linux.js"
  grep -q 'export const lab = true' "$lab/stage/linux.js"
fi
mkdir "$guest" "$lab/project"
if [[ $probe == paired ]]; then cp qa/codex_auth.py "$lab/"; fi
cp qa/codex.py qa/codex_fixed.py qa/protected_client.py experiments/local/terminal.py dist/protected "$lab/"
cp dist/{config,codex,codex-picker,codex-linux,codex-relay,runtime,platform,linux,target}.js "$lab/"
if [[ $probe == confined* ]]; then cp "$lab/stage/linux.js" "$lab/"; fi
echo '{"type":"module"}' > "$lab/package.json"
if [[ $probe == confined-guest ]]; then
  mkdir "$lab/bin" "$lab/scripts"
  mv "$lab/stage" "$lab/dist"
  cp "$lab/gateway" "$lab/dist/"
  cp "$lab"/node_modules/@openai/codex-linux-x64/vendor/*/bin/codex "$lab/bin/codex"
  cp scripts/codex-{guest.mjs,guest.py,launch.sh,stage.sh} "$lab/scripts/"
  # Confined loopback only. The synthetic account has its own local CA.
  sed -i '/^function authenticated()/i nativeEnv.CODEX_CA_CERTIFICATE = nativeHome + "/workspace.crt"' "$lab/scripts/codex-guest.mjs"
  cp qa/codex_guest.py "$lab/"
  rmdir "$guest"
  sudo -n unshare -n -- bash -ec '
  ip link set lo up
  cd "$1"
  runuser -u "$2" -- env -i HOME="$3" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 TERM=xterm-256color bash scripts/codex-stage.sh
  exec runuser -u "$2" -- env -i HOME="$3" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 TERM=xterm-256color timeout 90 python3 -u codex_guest.py
  ' _ "$lab" "$(id -un)" "$guest"
  wait "$checks"
  exit
fi
sudo -n unshare -n -- bash -ec '
ip link set lo up
cd "$1/project"
exec runuser -u "$2" -- env -i HOME="$5" PATH="$1/node_modules/.bin:$3" LANG=C.UTF-8 TMPDIR="$6" timeout 100 python3 -u "$1/codex.py" "$4"
' _ "$lab" "$(id -un)" "$PATH" "$probe" "$guest" "$scratch"
wait "$checks"
