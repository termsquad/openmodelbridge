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
[[ $mode == codex || $mode == preflight ]] || exit 2
exec 9>"$HOME/codex.lock"
flock -n 9 || { echo 'A Codex session is already running.' >&2; exit 1; }
if [[ $mode == codex ]]; then
  enabled=$(node --input-type=module -e 'const {integrationMode}=await import(process.argv[1]); console.log(integrationMode("codex"))' "$root/dist/launcher.js")
  [[ $enabled == on || $enabled == off ]] || exit 2
  if [[ $enabled == off ]]; then
    export CODEX_HOME="$HOME/original"
    mkdir -p "$CODEX_HOME"
    if [[ $# == 0 ]]; then
      exec "$root/bin/codex" --sandbox read-only --ask-for-approval never --ignore-user-config
    fi
  fi
fi
if [[ $mode == codex && ${1-} == login ]]; then
  if (( $# > 2 )) || [[ $# == 2 && $2 != @(status|--device-auth|-h|--help) ]]; then
    echo 'Use codex login, codex login --device-auth or codex login status in this guest.' >&2
    exit 2
  fi
  # Use the official CLI in the fresh guest home. Keep workspace settings
  # and the external app-server out of account authentication.
  cd "$HOME"
  [[ ! -L .codex && $( "$root/bin/codex" --version ) == 'codex-cli 0.180.0' ]] || exit 2
  exec "$root/bin/codex" "$@"
fi
[[ $# == 0 ]] || exit 2
export CODEX_HOME="$HOME/.local/share/openmodelbridge-codex"
mkdir "$CODEX_HOME"
archive=$(mktemp -d "$HOME/.local/share/codex-session.XXXXXXXX")
trap 'mv -T "$CODEX_HOME" "$archive"' EXIT
if [[ $mode == preflight ]]; then
  node "$root/scripts/codex-guest.mjs" preflight "$root/bin/codex"
else
  python3 "$root/scripts/codex-guest.py"
fi
