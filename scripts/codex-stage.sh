#!/bin/bash
# Finish a fresh, disposable guest after the CLI and gateway have been built.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd -P)
[[ $EUID != 0 && $HOME =~ ^/tmp/omb\.[a-zA-Z0-9]+/home$ && ! -e $HOME && ! -e /etc/codex ]]
[[ $(wc -l < /proc/swaps) == 1 && $root =~ ^/home/[a-zA-Z0-9._-]+/omb[.][a-zA-Z0-9]+$ ]]
runtime="$HOME/.local/share/openmodelbridge"
mkdir "$HOME" "$root/workspace"
mkdir -p "$HOME/tmp" "$runtime/dist" "$root/commands"
cp "$root/dist/gateway" "$runtime/dist/"
cd "$runtime"
for name in service control client; do
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj "/CN=$name" \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$name.key" -out "$name.crt" 2>/dev/null
done
printf '{"Sessions":{}}\n' > state.json
printf '{"service":false}\n' > install.json
sed -i 's/export const codexGuest = false/export const codexGuest = true/' "$root/dist/linux.js"
grep -q 'export const codexGuest = true' "$root/dist/linux.js"
for name in omb codex; do
  cat > "$root/commands/$name" <<LAUNCH
#!/bin/bash
set -eu
ulimit -c 0
[[ -z \${HERDR_ENV-}\${CLAUDECODE-}\${CODEX_THREAD_ID-} && -t 0 && -t 1 && -t 2 ]] || exit 2
[[ /proc/\$\$/fd/0 -ef /proc/\$\$/fd/1 && /proc/\$\$/fd/0 -ef /proc/\$\$/fd/2 ]] || exit 2
exec env -i HOME='$HOME' LANG=C.UTF-8 TERM=xterm-256color PATH=/usr/local/bin:/usr/bin:/bin \\
  /bin/bash '$root/scripts/codex-launch.sh' '$name' "\$@"
LAUNCH
  chmod 700 "$root/commands/$name"
done
bash "$root/scripts/codex-launch.sh" preflight
echo 'PASS isolated Codex preflight. No credentials or inference used.'
