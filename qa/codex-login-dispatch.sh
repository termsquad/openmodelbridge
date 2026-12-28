#!/bin/bash
# Exercise login argument forwarding without requesting a login code.
set -euo pipefail
umask 077
[[ $EUID != 0 && ! -e .git && ! -e /etc/codex ]]
guest=$(mktemp -d /tmp/omb.XXXXXXXX)
trap 'rm -rf -- "$guest"' EXIT
mkdir "$guest"/{bin,scripts,workspace,home,home/tmp,dist}
echo 'export const integrationMode = () => "on"' > "$guest/dist/launcher.js"
echo '{"type":"module"}' > "$guest/dist/package.json"
cp scripts/codex-launch.sh "$guest/scripts/"
cat > "$guest/bin/codex" <<'STUB'
#!/bin/bash
set -eu
[[ $PWD == "$HOME" && -z ${CODEX_HOME-} ]] || exit 3
if [[ $# == 1 && $1 == --version ]]; then
  echo 'codex-cli 0.180.0'
else
  printf '<%s>' "$@"
fi
STUB
chmod 700 "$guest/bin/codex"
launch() {
  env -i HOME="$guest/home" PATH=/usr/local/bin:/usr/bin:/bin bash "$guest/scripts/codex-launch.sh" codex login "$@"
}
[[ $(launch) == '<login>' ]]
[[ $(launch status) == '<login><status>' ]]
[[ $(launch --help) == '<login><--help>' ]]
[[ $(launch --device-auth) == '<login><--device-auth>' ]]
for arg in --with-api-key --config status --device-auth; do
  if launch --device-auth "$arg" >"$guest/out" 2>"$guest/error"; then exit 1; else [[ $? == 2 ]]; fi
  [[ ! -s $guest/out && -s $guest/error ]]
done
echo 'PASS exact login, status and device authentication dispatch'
