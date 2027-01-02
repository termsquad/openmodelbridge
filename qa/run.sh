#!/bin/bash
# Remote sandbox only. Reuse the frozen Claude fixture and isolated guest bootstrap.
set -euo pipefail
test ! -e .git && test ! -e /etc/claude-code && test ! -e "$HOME/.claude" || exit 2
mkdir -p export
cp -r cli qa plugin .gitignore package.json tsconfig.json gateway export/
npm ci --omit=optional --no-fund --no-audit --ignore-scripts &
deps=$!
lab=$(mktemp -d /tmp/omb.XXXXXXXX)
trap 'sudo -n rm -rf -- "$lab"' EXIT
node -v; which node npm; id; command -v go || :; command -v secret-tool || :; command -v systemctl || :
# Extract the frozen guest dependency bootstrap only.
sed -n '/^($/,/^)/p' experiments/isolation/run.sh | sed '/^npm install/,$d' | sed '$ { /^($/d; }' > "$lab/deps.sh"
. "$lab/deps.sh"
sed -n '/^install_go() (/,/^)/p' experiments/isolation/run.sh > "$lab/toolchain.sh"
. "$lab/toolchain.sh"
npm install --prefix "$lab/cli" --no-audit --no-fund --fetch-retries=1 @anthropic-ai/claude-code@2.1.354 &
cli=$!
install_go
pkg=$(apt-cache show libssl-dev)
rel=$(awk '/^Filename: /{print $2;exit}' <<<"$pkg")
sha=$(awk '/^SHA256: /{print $2;exit}' <<<"$pkg")
curl --retry 2 -fsSL "https://archive.ubuntu.com/ubuntu/$rel" -o "$lab/ssl.deb"
echo "$sha  $lab/ssl.deb" | sha256sum -c -
dpkg-deb -x "$lab/ssl.deb" "$lab/ssl"
export CPATH="$lab/ssl/usr/include:$lab/ssl/usr/include/x86_64-linux-gnu"
for library in libssl libcrypto; do
  ln -s "/usr/lib/x86_64-linux-gnu/$library.so.3" "$lab/ssl/usr/lib/x86_64-linux-gnu/$library.so.3"
done
export LIBRARY_PATH="$lab/ssl/usr/lib/x86_64-linux-gnu"
export GOROOT="$lab/toolchain/usr/lib/go-1.22"
(cd gateway && "$lab/toolchain/usr/lib/go-1.22/bin/go" build -tags omb_lab -o "$lab/compiled" .) &
compile=$!
wait "$cli"
cp -L "$lab/cli/node_modules/.bin/claude" "$lab/claude"
export GOROOT="$lab/toolchain/usr/lib/go-1.22"
export PATH="$GOROOT/bin:$PATH"
cp experiments/local/terminal.py experiments/isolation/probe.py qa/protected_client.py "$lab"
chmod 644 "$lab/probe.py" "$lab/terminal.py"
sed -e '/^init()$/,$d' -e 's|else "private/ci"|else "identity/sample.txt"|' -e 's|shell="CHECK_DENIED" in last|shell="PROBE_COMPLETE" in last|' experiments/local/measure.py > "$lab/measure.py"
sed '/^def enroll/,$d' experiments/isolation/suite.py >> "$lab/measure.py"
sed '/^def dialog/,$d' docs/validation/reassessment/qa/resume.py >> "$lab/measure.py"

# Translate the frozen fixtures in the disposable guest only.
sed -i 's|occ/|omb/|g;s|occ[.]|omb.|g' "$lab/measure.py" "$lab/probe.py"
sed -i 's|PATH=str(LAB)+|PATH=str(LAB/"home/.local/bin")+":"+str(LAB)+|' "$lab/measure.py"
wait "$deps"
node_modules/.bin/tsc
node scripts/build-native.mjs
gcc -O2 -Wall -Werror -o "$lab/locked" qa/locked.c gateway/native/memory.c -lssl -lcrypto
gcc -O2 -Wall -Werror -o "$lab/vault" qa/vault.c gateway/native/memory.c gateway/native/vault.c -lcrypto
"$lab/locked"
"$lab/vault"
if (ulimit -l 0 && dist/protected check); then exit 1; fi
wait "$compile"
cp "$lab/compiled" dist/gateway
if [[ ${1:-main} == migration || ${1:-main} == update ]]; then
  node --test qa/release.test.mjs
  (cd gateway && go test -race -run 'TestLatestCache|TestPluginArchivePaths' ./...)
else
  node --test qa/*.test.mjs
  (cd gateway && gofmt -w *.go && go test ./... && go vet ./...)
fi
cp gateway/*.go export/gateway/
if [[ ${1:-main} == latency || ${1:-main} == blocked || ${1:-main} == protected || ${1:-main} == package || ${1:-main} == update || ${1:-main} == migration || ${1:-main} == codex-package || ${1:-main} == keyring || ${1:-main} == expanded ]]; then
  cp -r scripts package-lock.json export/
  if [[ $1 == codex-package || $1 == keyring || $1 == expanded ]]; then
    if [[ $1 == expanded ]]; then
      cp qa/provider_ui.py "$lab/"
      set -- codex-package
    fi
    if [[ $1 == keyring ]]; then
      bash qa/keyring-deps.sh "$lab"
      cp qa/keyring_fixture.py "$lab/"
      set -- codex-package
    fi
    # Never export this loopback-only archive. Keep the synthetic CA out of the product.
    sed -i -e 's|https://api.cheaperinference.com|http://127.0.0.1:19001|' \
      -e 's|https://api.commandcode.ai|http://127.0.0.1:19002|' \
      -e 's|https://api.fireworks.ai|http://127.0.0.1:19007|' \
      -e 's|https://api.routerplus.com|http://127.0.0.1:19006|' gateway/state.go
    sed -i '/^function authenticated()/i nativeEnv.CODEX_CA_CERTIFICATE = nativeHome + "/workspace.crt"' scripts/codex-guest.mjs
  elif [[ $1 == protected ]]; then
    sed -i -e 's|https://api.anthropic.com|http://127.0.0.1:19009|' -e 's|https://api.cheaperinference.com|http://127.0.0.1:19009|' gateway/state.go
  elif [[ $1 == update ]]; then
    # This disposable test build must never leave the guest.
    sed -i 's|https://registry.npmjs.org|http://127.0.0.1:19009|' gateway/update.go
    sed -i -e 's|https://api.cheaperinference.com|http://127.0.0.1:19009|' \
      -e 's|https://api.commandcode.ai|http://127.0.0.1:19009|' \
      -e 's|https://api.routerplus.com|http://127.0.0.1:19009/routerplus|' \
      -e 's|https://api.fireworks.ai|http://127.0.0.1:19009|' gateway/state.go
  fi
  bash qa/package.sh "$lab" "$1" "${2:-}"
  exit
fi
# Rehearse the private package only inside the same loopback-only fixture.
if [[ ${1:-main} == private-check ]]; then
  sed -n '/^# Bind both halves/,/^[(]cd gateway.*go build/p' qa/prepare-pair.sh > "$lab/bind.sh"
  lab="$lab" bash -eu "$lab/bind.sh"
else
  sed -i 's/export const lab = false/export const lab = true/' dist/linux.js
  grep 'export const lab = true' dist/linux.js
fi
npm pack --silent
mkdir -p "$lab/app/node_modules/openmodelbridge" "$lab/app/node_modules/.bin"
cp -R node_modules/. "$lab/app/node_modules/"
tar xzf ./openmodelbridge-*.tgz --strip-components=1 -C "$lab/app/node_modules/openmodelbridge"
chmod +x "$lab/app/node_modules/openmodelbridge/dist/cli.js"
ln -s ../openmodelbridge/dist/cli.js "$lab/app/node_modules/.bin/openmodelbridge"
chmod -R a+rX "$lab/app"
ln -s "$lab/app/node_modules/.bin/openmodelbridge" "$lab/openmodelbridge"
ln -s "$lab/app/node_modules" "$lab/node_modules"
sed -i 's/"x-untrusted":"drop-me"/"x-untrusted":"drop-me","x-claude-code-session-id":"bench-"+model.replace(chr(47),"-")/' "$lab/measure.py"
sed -i 's|identity/sample.txt|home/.local/share/openmodelbridge/sample.txt|g' "$lab/measure.py"
# The direct benchmark still uses the disposable lab certificate, not a
# gateway identity. Its private key lives under the lab identity directory.
sed -i 's|ctx.load_cert_chain("client.crt","client.key")|ctx.load_cert_chain("client.crt","identity/client.key")|' "$lab/measure.py"
sed -i 's|    env.update(extra or {})|    env.pop("ANTHROPIC_API_KEY",None)\n    env.update(extra or {})|' "$lab/measure.py"
sed -i 's|        EVENTS.append(dict(slot=slot|        if slot == 0 and "authorization" in self.headers:\n            correct = self.headers.get("authorization") == "Bearer " + AUTH[0] and "x-api-key" not in self.headers and "x-untrusted" not in self.headers\n        EVENTS.append(dict(slot=slot|' "$lab/measure.py"
sed -i -e 's|identity/client.key|home/.local/share/openmodelbridge/identity/client.identity|' -e "s|lab/'service.crt'|lab/'home/.local/share/openmodelbridge/identity/service.crt'|" -e "s|lab/'client.crt'|lab/'home/.local/share/openmodelbridge/identity/client.crt'|" "$lab/probe.py"
sed -i 's/model_ok=model == (MODELS\[0\] if not slot else "shared")/model_ok=model in ((MODELS[0], "claude-sonnet-5-6") if not slot else (expected_ci if slot==1 else "shared",))/' "$lab/measure.py"
sed -i 's/EVENTS.append(dict(slot=slot/EVENTS.append(dict(original="ORIGINAL_ONLY_MARKER" in str(body),markers=[n for n in range(5) if "TURN_MARKER_"+str(n) in str(body)],prompt="TURN_MARKER_" in last,prior="TURN_MARKER_0" in str(body),slot=slot/' "$lab/measure.py"
sed -i 's/IS_DEMO="1"/CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION="0", CLAUDE_CODE_DISABLE_AUTO_TITLE="1", IS_DEMO="1"/' "$lab/measure.py"
sed -i "s|str(LAB/'identity')|str(LAB/'home/.local/share/openmodelbridge')|" "$lab/measure.py"
sed -i "s|json.dumps({'model':'omb/cc/shared'}))|json.dumps({'model':'omb/cc/shared','stream':True}),{'x-claude-code-session-id':'probe'})|" "$lab/probe.py"
sed -i "s|lab / 'home/.claude/settings.json'|lab / 'home/.local/share/openmodelbridge-claude/settings.json'|" "$lab/probe.py"
# Pace 30 synthetic output tokens over 400 ms to exercise the half-shaded cell at ~75 TPS.
if [[ ${1:-main} == pair || ${1:-main} == providers ]]; then
  sed -i 's/usage={"output_tokens":3}/usage={"output_tokens":30}/' "$lab/measure.py"
  sed -i '/text="MOCK_OK"/i\            send("content_block_delta",index=0,delta=dict(type="text_delta",text=" "))\n            time.sleep(0.4)' "$lab/measure.py"
fi
# Verify effective agent confinement and inheritance in the synthetic home.
sed -i "/^data = dict(client=/i profile = lab / 'home/.local/share/openmodelbridge-claude'" "$lab/probe.py"
sed -i "s|data = dict(client=|data = dict(profile_env='CLAUDE_CONFIG_DIR' in os.environ, profile_read=os.access(profile/'settings.json',os.R_OK), default_read=os.access(lab/'home/.claude/settings.json',os.R_OK), client=|" "$lab/probe.py"
# Exercise the literal command for the MVP and retain a direct-binary control.
sed -i "s|str(LAB/'claude')|client_binary|g" "$lab/measure.py"
echo 'client_binary="claude"' >> "$lab/measure.py"
if [[ ${1:-main} == routing || ${1:-main} == launcher || ${1:-main} == profiles ]]; then
  # Reuse the clean install, hidden terminal entry and mock providers.
  grep -q '^if os.environ.get(.*CASE' qa/interactive.py
  sed '/^if os.environ.get(.*CASE/,$d' qa/interactive.py >> "$lab/measure.py"
  # The old suites deliberately keep testing a caller with a shared profile.
  if [[ $1 != profiles ]]; then
    echo 'def client_env(port): return dict(profile_client_env(port),CLAUDE_CONFIG_DIR=str(CONFIG.parent))' >> "$lab/measure.py"
  fi
  if [[ $1 == launcher || $1 == profiles ]]; then
    sed -e '/^check("clean")/,/^# Demo mode/{ /^# Demo mode/!d; }' -e '/^# Create real transcripts/,$d' qa/routing.py >> "$lab/measure.py"
    cat "qa/$1.py" >> "$lab/measure.py"
  else
    echo "client_binary=str(LAB/'claude')" >> "$lab/measure.py"
    cat qa/routing.py >> "$lab/measure.py"
  fi
else
  cat qa/interactive.py >> "$lab/measure.py"
fi
sudo -n chown root:root "$lab/claude"
sed -n '/^sudo -n unshare/,$p' experiments/isolation/run.sh | sed '/mkdir -m755 \/etc\/claude-code/d; s|755 /etc/claude-code identity|755 identity|;s|PATH=/usr/local/bin:|PATH=/usr/local/bin:|' > "$lab/isolate"
case "${1:-main}" in
  main|routing|launcher|profiles) ;;
  private-check) sed -i 's|exec env -i PATH=|exec env -i CASE=private-check PATH=|' "$lab/isolate" ;;
  providers)
    sed -i 's|exec env -i PATH=|exec env -i CASE=providers PATH=|' "$lab/isolate"
    sed -i -e 's/slot != 2 else self.headers/slot not in (2,4) else self.headers/' \
      -e 's/if slot == 2 else ""/if slot in (2,4) else ""/' \
      -e 's/expected_ci if slot==1 else "shared"/expected_ci if slot==1 else "auto" if slot==4 else "shared"/' \
      -e 's/range(5) if "TURN_MARKER_/range(6) if "TURN_MARKER_/' "$lab/measure.py"
    ;;
  unsigned) sed -i 's|exec env -i PATH=|exec env -i CASE=unsigned PATH=|' "$lab/isolate" ;;
  pair) sed -i 's|exec env -i PATH=|exec env -i CASE=pair PATH=|' "$lab/isolate" ;;
  toggle) sed -i 's|exec env -i PATH=|exec env -i CASE=toggle PATH=|' "$lab/isolate" ;;
  retirement) sed -i 's|exec env -i PATH=|exec env -i CASE=retirement PATH=|' "$lab/isolate" ;;
  *) exit 2 ;;
esac
. "$lab/isolate"
