#!/bin/bash
set -euo pipefail
umask 077
ulimit -c 0
root=$(cd "$(dirname "$0")/.." && pwd -P)
[[ $EUID != 0 && $HOME =~ ^/tmp/omb\.[a-zA-Z0-9]+/home$ && ! -e /etc/codex && $(wc -l < /proc/swaps) == 1 ]]
export TMPDIR="$HOME/tmp"
cd "$root/workspace"
mode=$1
shift
if [[ $mode == omb ]]; then
  exec node "$root/dist/omb.js" "$@"
fi
[[ $# == 0 && ( $mode == codex || $mode == preflight ) ]] || exit 2
export CODEX_HOME="$HOME/.local/share/openmodelbridge-codex"
exec 9>"$HOME/codex.lock"
flock -n 9 || { echo 'A Codex session is already running.' >&2; exit 1; }
mkdir "$CODEX_HOME"
archive=$(mktemp -d "$HOME/.local/share/codex-session.XXXXXXXX")
trap 'mv -T "$CODEX_HOME" "$archive"' EXIT
if [[ $mode == preflight ]]; then
  node "$root/scripts/codex-guest.mjs" preflight "$root/bin/codex"
else
  python3 "$root/scripts/codex-guest.py"
fi
