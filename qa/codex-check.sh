#!/bin/bash
# Remote sandbox only. Prepare the guest before dropping network access.
set -euo pipefail
probe=${1:-resume}
case "$probe" in
  resume|fixed-rpc|fixed-tui|picker|external|tools|fork|fork-tui|fork-auth) ;;
  *) exit 2 ;;
esac
test "$#" -le 1
test ! -e .git && test ! -e "$HOME/.codex" && test ! -e /etc/codex || exit 2
lab=$(mktemp -d "$(getent passwd "$(id -u)" | cut -d: -f6)/omb.XXXXXXXX")
trap 'wait || true; rm -rf -- "$lab"' EXIT
extras=()
if [[ $probe == picker || $probe == external || $probe == tools || $probe == fork-tui || $probe == fork-auth ]]; then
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
node --test qa/*.test.mjs
wait "$cli"
wait "$build"
(cd gateway && go test ./... && go test -tags omb_lab -run Codex ./... && go vet ./...) &
checks=$!
mkdir "$lab/home" "$lab/project"
cp qa/codex.py qa/codex_fixed.py experiments/local/terminal.py "$lab/"
cp dist/{config,codex,codex-picker,runtime,platform,linux,target}.js "$lab/"
echo '{"type":"module"}' > "$lab/package.json"
sudo -n unshare -n -- bash -ec '
ip link set lo up
cd "$1/project"
exec runuser -u "$2" -- env -i HOME="$1/home" PATH="$1/node_modules/.bin:$3" LANG=C.UTF-8 timeout 100 python3 -u "$1/codex.py" "$4"
' _ "$lab" "$(id -un)" "$PATH" "$probe"
wait "$checks"
