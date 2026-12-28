#!/bin/bash
# Remote guest only. Never invoke the interactive sign-in in this test.
set -euo pipefail
test ! -e .git && test ! -e "$HOME/.codex" && test ! -e /etc/codex
script=qa/prepare-codex-login.sh
test -f "$script"
bash -n "$script"
for arg in '' '--unexpected'; do
  code=0
  bash "$script" ${arg:+"$arg"} </dev/null || code=$?
  test "$code" = 2
done
python3 - "$script" <<'PY'
import os
import subprocess
import sys
master, slave = os.openpty()
try:
    proc = subprocess.Popen(['/bin/bash', sys.argv[1]], stdin=slave, stdout=slave, stderr=slave,
                            env={'HOME': os.environ['HOME']})
    os.write(master, b'cancel\n')
    assert proc.wait(timeout=10) == 2
    assert b'unrecorded disposable terminal' in os.read(master, 4096)
finally:
    os.close(slave)
    os.close(master)
PY
bash "$script" --check
test ! -e "$HOME/.codex"
echo 'PASS private login guards and signed-out CLI preflight'
