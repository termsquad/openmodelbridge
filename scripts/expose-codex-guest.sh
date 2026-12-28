#!/bin/bash
# Provision only a disposable TermSquad guest whose terminal skips .bashrc.
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
uid=$(id -u)
[[ $# == 0 && $uid != 0 && $uid == "$EUID" && $(hostname) == minisandbox && ! -e .git ]]
[[ $(getent passwd "$uid" | cut -d: -f6) == /home/user ]]
omb=$(readlink -f "$HOME/.local/bin/omb")
root=${omb%/commands/omb}
[[ $root =~ ^/home/user/omb\.[a-zA-Z0-9]+$ && -O $root && -f $root/scripts/codex-launch.sh ]]
for name in omb codex; do
  target="$root/commands/$name"
  [[ $(readlink -f "$HOME/.local/bin/$name") == "$target" && -O $target && -f $target && -x $target ]]
  [[ ! -e /usr/local/bin/$name && ! -L /usr/local/bin/$name ]] || exit 1
  if command -v "$name" >/dev/null; then exit 1; fi
done

stage=$(sudo -n mktemp -d /usr/local/bin/.omb.XXXXXXXX)
cleanup() {
  local result=$?
  for name in omb codex; do
    if (( result != 0 )) && sudo -n test "$stage/$name" -ef "/usr/local/bin/$name"; then
      sudo -n unlink "/usr/local/bin/$name"
    fi
    sudo -n rm -f -- "$stage/$name"
  done
  sudo -n rmdir "$stage"
}
trap cleanup EXIT
for name in omb codex; do
  printf '%s\n' '#!/bin/bash -p' "if [[ \$UID != $uid || \$EUID != $uid ]]; then exit 2; fi" \
    "exec $root/commands/$name \"\$@\"" | sudo -n tee "$stage/$name" >/dev/null
  sudo -n chmod 755 "$stage/$name"
  sudo -n ln -T "$stage/$name" "/usr/local/bin/$name"
done
env -i HOME=/home/user PATH="$PATH" /bin/bash --noprofile --norc -ec '
  [[ $(command -v omb) == /usr/local/bin/omb && $(command -v codex) == /usr/local/bin/codex ]]
'
echo 'Ready. Run omb to connect a provider, then codex and /model.'
