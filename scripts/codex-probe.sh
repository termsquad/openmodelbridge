#!/bin/bash
# Called only through the guest wrapper with a clean environment.
set +x
set -euo pipefail
umask 077
ulimit -c 0
root=$(cd "$(dirname "$0")/.." && pwd -P)
[[ $# == 1 && ( $1 == --check || $1 == --run ) && $EUID != 0 && ! -e /etc/codex ]]
[[ $HOME =~ ^/tmp/omb\.[a-zA-Z0-9]+/home$ && $(wc -l < /proc/swaps) == 1 ]]
if [[ $1 == --run ]]; then
  [[ -t 0 && -t 1 && -t 2 && /proc/$$/fd/0 -ef /proc/$$/fd/1 && /proc/$$/fd/0 -ef /proc/$$/fd/2 ]] || exit 2
  echo 'Private Codex check with CheaperInference. Keys stay in memory and go only to CheaperInference.'
  echo 'The provider may route internally. No inference until you select a model and confirm.'
  read -r -p 'Confirm this is your own unrecorded disposable terminal [type private] ' answer
  [[ $answer == private ]] || exit 2
fi
runtime="$HOME/.local/share/openmodelbridge"
export CODEX_HOME="$HOME/.local/share/openmodelbridge-codex"
export TMPDIR="$HOME/tmp"
mkdir "$HOME"
pid=
cleanup() {
  if [[ -n $pid ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$HOME" "$work"
}
work=$(mktemp -d "$root/work.XXXXXXXX")
trap cleanup EXIT
trap 'exit 130' INT HUP TERM
mkdir -p "$runtime" "$CODEX_HOME" "$TMPDIR"
cd "$runtime"
for name in service control client; do
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj "/CN=$name" \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$name.key" -out "$name.crt" 2>/dev/null
done
printf '{"Sessions":{}}\n' > state.json
"$root/dist/gateway" "$runtime" --codex-probe </dev/null >/dev/null 2>&1 &
pid=$!
cd "$work"
runner="$root/scripts/codex-probe.mjs"
node "$runner" --ready
kill -0 "$pid"
if [[ $1 == --run ]]; then
  "$root/dist/gateway" "$runtime" --connect 1 || {
    result=$?
    if [[ $result == 2 ]]; then
      echo 'Canceled. No request sent.'
      exit 0
    fi
    echo 'Could not connect to CheaperInference. No inference sent.' >&2
    exit 1
  }
fi
node "$runner" "$1" "$root/bin/codex"
