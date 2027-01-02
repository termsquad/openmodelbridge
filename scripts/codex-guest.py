"""Bind a single verified Codex TUI to its private app-server observer."""
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile


def main():
    root = Path(__file__).resolve().parent.parent
    off = sys.argv[1:2] == ['--locked-off']
    locked = off or sys.argv[1:2] == ['--locked']
    if locked:
        sys.argv.pop(1)
    binary, node = sys.argv[1:3] if len(sys.argv) >= 3 else (str(root / 'bin/codex'), 'node')
    resume = [] if off else sys.argv[3:]
    args = sys.argv[3:] if off else (['resume', *resume] if resume else [])
    # Keep both flocks through child cleanup even if the launcher dies. The
    # observer can still write checkpoints after the terminal starts closing.
    locks = tuple(range(3, 5 if resume else 4)) if locked else ()
    driver = str(Path(__file__).with_suffix('.mjs'))
    if off:
        initial = 'off:'
    else:
        setup = subprocess.run([node, driver, 'catalog', binary], stdout=subprocess.PIPE, pass_fds=locks)
        if resume and (setup.returncode or not setup.stdout.startswith(b'paired:')):
            sys.exit('Mixed resume requires ChatGPT sign-in and a connected external provider.')
        if setup.returncode == 3:
            if os.environ.get('OMB_CODEX_SPLIT') != '1':
                return subprocess.call([node, driver, 'native', binary], pass_fds=locks)
            initial = 'native:'
        elif setup.returncode:
            return setup.returncode
        else:
            initial = setup.stdout.decode()
    with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_UNIX) as listener:
        path = tmp + '/server.sock'
        listener.bind(path)
        listener.listen(1)
        listener.settimeout(12)
        tui = subprocess.Popen([binary, '--remote', 'unix://' + path] + args,
                               pass_fds=locks)
        observer = None
        try:
            with listener.accept()[0] as peer:
                cred = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
                if struct.unpack('3i', cred)[:2] != (tui.pid, os.getuid()):
                    raise RuntimeError()
                os.unlink(path)
                observer = subprocess.Popen([node, driver, 'observe', binary, str(peer.fileno()),
                                             initial, *resume], pass_fds=(*locks, peer.fileno()),
                                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                            stderr=subprocess.DEVNULL, start_new_session=True)
            return tui.wait()
        finally:
            for proc in (observer, tui):
                if proc and proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, RuntimeError, KeyboardInterrupt):
        sys.exit('Codex terminal closed.')
