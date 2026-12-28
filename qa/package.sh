#!/bin/bash
# Called only by qa/run.sh in a disposable guest. Use real npm installation.
set -euo pipefail
lab=$1
[[ ! -e .git && "$lab" =~ ^/tmp/omb\.[a-zA-Z0-9]+$ && -x "$lab/claude" ]] || exit 2
npm run pack:linux
tarball="openmodelbridge-$(node -p "require('./package.json').version").tgz"
if [[ ${2:-package} == package ]]; then
  cp "$tarball" export/
  sha256sum "$tarball" > export/SHA256SUMS
fi
cp "$tarball" "$lab/"
mkdir "$lab/consumer"
tar -tzf "$tarball" | grep -Fx 'package/npm-shrinkwrap.json'
npm install --prefix "$lab/consumer" --omit=optional --ignore-scripts --no-audit --no-fund --cache "$lab/cache" "$PWD/$tarball"
du -sh "$lab/consumer/node_modules"
mkdir "$lab/standalone"
cp qa/package.py qa/update.py "$lab/"
if [[ ${2:-package} == migration ]]; then
  mkdir "$lab/old"
  npm pack openmodelbridge@0.1.0-experimental.9 --pack-destination "$lab/old" --registry=https://registry.npmjs.org --ignore-scripts --silent
  previous="$lab/old/openmodelbridge-0.1.0-experimental.9.tgz"
  echo "63821420e662c7152c924db7677ffa515b610ad3cbb078b7561d85011ce7088a  $previous" | sha256sum -c -
  npm install --prefix "$lab/old" --omit=optional --ignore-scripts --no-audit --no-fund --cache "$lab/cache" "$previous"
  npm install --prefix "$lab/codex-cli" --no-fund --no-audit --ignore-scripts --fetch-retries=1 @openai/codex@0.180.0
  sed -i '/^setup()$/,$d' "$lab/package.py"
  cat qa/migration.py >> "$lab/package.py"
elif [[ ${2:-package} == package || ${2:-package} == codex-package ]]; then
  npm install --prefix "$lab/codex-cli" --no-fund --no-audit --ignore-scripts --fetch-retries=1 @openai/codex@0.180.0
  cp qa/codex_auth.py "$lab/"
  if [[ ${2:-package} == codex-package ]]; then
    cp qa/codex_fixed.py "$lab/"
    sed '/^signed_out()$/,$d' qa/codex_guest.py > "$lab/codex_mock.py"
    sed -i '/^setup()$/,$d' "$lab/package.py"
    echo 'npx = ["npx", "--yes", "--package=" + str(next(original.parent.glob("*.tgz"))), "openmodelbridge"]' >> "$lab/package.py"
  fi
  cat qa/codex_package.py >> "$lab/package.py"
  if [[ ${2:-package} == codex-package && ! -e "$lab/keyring_fixture.py" ]]; then
    cat qa/setup.py >> "$lab/package.py"
  fi
fi
if [[ ${2:-package} == update ]]; then
  sed -i '/^assert .CheaperInference. in dialog/i exec(open("../update.py").read())' "$lab/package.py"
fi
chmod 755 "$lab" "$lab/claude"
# Mount an empty account home and isolate all network traffic before setup.
sudo -n unshare -n -m bash -eu -c '
  ip link set lo up
  cd "$1/consumer"
  mount -t tmpfs -o "mode=700,uid=$2,gid=$3" tmpfs "$4"
  if test -f "$1/keyring_fixture.py"; then
    install -d -o "$2" -g "$3" -m 700 "/run/user/$2"
  fi
  exec setpriv --reuid="$2" --regid="$3" --clear-groups env -i HOME="$4" PATH="$4/.local/bin:$1:/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 TERM=xterm-256color npm_config_cache="$1/cache" npm_config_offline=true npm_config_omit=optional npm_config_ignore_scripts=true DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 python3 -B ../package.py
' _ "$lab" "$(id -u)" "$(id -g)" "$(getent passwd "$(id -u)" | cut -d: -f6)"
