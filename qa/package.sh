#!/bin/bash
# Called only by qa/run.sh in a disposable guest. Use real npm installation.
set -euo pipefail
lab=$1
[[ ! -e .git && "$lab" =~ ^/tmp/omb\.[a-zA-Z0-9]+$ && -x "$lab/claude" ]] || exit 2
if [[ ${2:-package} == migration ]]; then
  node scripts/pack-linux.mjs --release
else
  npm run pack:linux
fi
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
if [[ ${2:-package} == latency ]]; then
  sed -i '/^setup()$/,$d' "$lab/package.py"
  cat qa/latency.py >> "$lab/package.py"
elif [[ ${2:-package} == protected || ${2:-package} == blocked ]]; then
  sed -i '/^setup()$/,$d' "$lab/package.py"
  cat "qa/$2.py" >> "$lab/package.py"
elif [[ ${2:-package} == migration ]]; then
  mkdir "$lab/old"
  case "${3:-0.1.0-experimental.9}" in
    0.2.0) integrity='pH++2Md1GvU4hsl3rZa+1cdFP48hE5V5WgeGidv/tHbmGZ8iWuQynt1JVNcGg74L80HBHpnSTKaMIYTIB0nS4Q==' ;;
    0.1.0-experimental.9) integrity='nr9zeIBBEGRQHWq/93bHWu2xEfXiJD0Ns4oKFWveuMQgEdqdC5f8w8DyjgdGiIGBejSLu2PYbIvAuuF9el5gTA==' ;;
    0.1.0-experimental.10) integrity='1CQLG3uhLVRiyyfWC3qLigBx2k55PUUqpmmK/86of0JT4ow22GvZLPAqpwXuPxDt0nfDWmdWO2AVkdV5Ok6Qvw==' ;;
    0.2.0-beta.1) integrity='gxgLkoGR8Erkm8R5erhFm+uzIdNGhwINcZKsI968ILKYrQgiIgzYCPFHSu8yOdiZefSqgWGDKuZyjB1Oqb1SNg==' ;;
    *) exit 2 ;;
  esac
  npm pack "openmodelbridge@${3:-0.1.0-experimental.9}" --pack-destination "$lab/old" --registry=https://registry.npmjs.org --ignore-scripts --silent
  previous=$(find "$lab/old" -name 'openmodelbridge-*.tgz' -print -quit)
  test "$(openssl dgst -sha512 -binary "$previous" | openssl base64 -A)" = "$integrity"
  npm install --prefix "$lab/old" --omit=optional --ignore-scripts --no-audit --no-fund --cache "$lab/cache" "$previous"
  npm install --prefix "$lab/codex-cli" --no-fund --no-audit --ignore-scripts --fetch-retries=1 @openai/codex@0.180.0
  # The published gateway has a fixed HTTPS registry. Only the isolated
  # namespace sees these loopback hosts and its disposable trust root.
  echo '127.0.0.1 localhost registry.npmjs.org api.cheaperinference.com' > "$lab/hosts"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Registry fixture' \
    -addext 'subjectAltName=DNS:registry.npmjs.org,DNS:api.cheaperinference.com' \
    -keyout "$lab/registry.key" -out "$lab/registry.crt" 2>/dev/null
  if [[ ${3:-0.1.0-experimental.9} != 0.1.0-experimental.9 ]]; then
    bash qa/keyring-deps.sh "$lab"
    cp qa/keyring_fixture.py "$lab/"
  fi
  sed -i '/^def setup()/,$d' "$lab/package.py"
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
  if test -f "$1/registry.crt"; then
    # This sysctl belongs to the new, loopback-only network namespace.
    echo 443 > /proc/sys/net/ipv4/ip_unprivileged_port_start
    mount --bind "$1/hosts" /etc/hosts
    mount --bind "$1/registry.crt" /etc/ssl/certs/ca-certificates.crt
  fi
  mount -t tmpfs -o "mode=700,uid=$2,gid=$3" tmpfs "$4"
  if test -f "$1/keyring_fixture.py"; then
    install -d -o "$2" -g "$3" -m 700 "/run/user/$2"
  fi
  exec setpriv --reuid="$2" --regid="$3" --clear-groups env -i HOME="$4" PATH="$4/.local/bin:$1:/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 TERM=xterm-256color npm_config_cache="$1/cache" npm_config_offline=true npm_config_omit=optional npm_config_ignore_scripts=true DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 python3 -B ../package.py
' _ "$lab" "$(id -u)" "$(id -g)" "$(getent passwd "$(id -u)" | cut -d: -f6)"
