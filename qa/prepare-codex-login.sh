#!/bin/bash
# Standalone login check for an owner-operated disposable Linux guest.
# No inference, gateway, provider configuration or export of the account.
set +x
set -euo pipefail
umask 077
ulimit -c 0
export PATH=/usr/local/bin:/usr/bin:/bin
block() { echo "Blocked. $1" >&2; exit 2; }
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]] || block 'Only --check is supported.'
if [[ $# == 0 ]]; then
  [[ -t 0 && -t 1 && -t 2 && -z ${HERDR_ENV-}${CODEX_THREAD_ID-}${CLAUDECODE-}${CI-} ]] ||
    block 'Use a private terminal outside agent control.'
  [[ /proc/$$/fd/0 -ef /proc/$$/fd/1 && /proc/$$/fd/0 -ef /proc/$$/fd/2 ]] ||
    block 'Do not redirect the terminal.'
fi
[[ $EUID != 0 && $(uname -sm) == 'Linux x86_64' && ! -e .git && ! -e /etc/codex &&
   ! -e "$HOME/.codex" && ! -L "$HOME/.codex" ]] || block 'Use a clean disposable Linux x64 guest as a regular user.'
[[ $(stat -f -c %T /dev/shm) == tmpfs && $(wc -l < /proc/swaps) == 1 ]] || block 'Requires tmpfs and no swap.'
if [[ $# == 0 ]]; then
  echo 'Only the official Codex CLI will sign in. The temporary profile will be deleted on exit.'
  read -r -p 'Confirm this is your own unrecorded disposable terminal [type private] ' answer
  [[ $answer == private ]] || exit 2
fi
root=$(mktemp -d /tmp/omb-cli.XXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
session=$(mktemp -d /dev/shm/omb-login.XXXXXXXX)
trap 'rm -rf -- "$session" "$root"' EXIT
trap 'exit 130' INT TERM HUP
mkdir "$session/profile" "$session/tmp" "$session/project"
cd "$root"
env -i HOME="$root" PATH="$PATH" LANG=C.UTF-8 npm install --prefix "$root" \
  --registry=https://registry.npmjs.org --ignore-scripts --no-audit --no-fund --fetch-retries=1 \
  @openai/codex@0.180.0
cd "$session/project"
printf 'cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n' > "$session/profile/config.toml"
run_codex() {
  env -i HOME="$session" CODEX_HOME="$session/profile" TMPDIR="$session/tmp" PATH="$PATH" \
    LANG=C.UTF-8 TERM=xterm-256color "$root/node_modules/.bin/codex" "$@"
}
[[ $(run_codex --version) == 'codex-cli 0.180.0' ]] || block 'Unexpected CLI version.'
run_codex login --help | grep -F -- '--device-auth' >/dev/null || block 'Device login is unavailable.'
if status=$(run_codex login status 2>&1) || [[ $status != *'Not logged in'* || -e "$session/profile/auth.json" ]]; then
  block 'Expected an empty profile.'
fi
if [[ $# == 1 ]]; then
  echo 'PASS signed-out CLI check. No sign-in attempted.'
  exit 0
fi
echo 'Keep the device code private. Complete sign-in only on the official OpenAI page.'
run_codex login --device-auth
run_codex login status 2>&1 | grep -Fx 'Logged in using ChatGPT' >/dev/null ||
  block 'Could not confirm ChatGPT sign-in.'
echo 'PASS ChatGPT login. No model requests made. Destroy the guest after this check.'
