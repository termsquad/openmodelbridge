"""One disposable PTY. Exercise a confirmed, supervised switch of Codex threads."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import struct
import subprocess
import termios
import time
import uuid

import terminal
from codex_fixed import configure, LABELS, ROUTE


@contextmanager
def client(binary, model, slave, resume, native_provider, native_catalog, external_home=None):
    lab = Path(__file__).parent
    env = os.environ.copy()
    if external_home:
        env = dict(HOME=env['HOME'], PATH=env['PATH'], LANG=env['LANG'], TERM=env['TERM'],
                   TMPDIR=env['TMPDIR'], CODEX_HOME=str(external_home))
    path = str(lab / 'picker.sock')
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(path)
        listener.listen(1)
        listener.settimeout(8)
        args = [binary, '--no-alt-screen', '--remote', 'unix://' + path]
        if resume:
            args.extend(['resume', resume[0]])
        pid = os.fork()
        if not pid:
            os.login_tty(slave)
            os.execve(binary, args, env)
        proxy = None
        try:
            with listener.accept()[0] as peer:
                cred = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
                assert struct.unpack('3i', cred)[:2] == (pid, os.getuid())
                os.unlink(path)
                reader, writer = os.pipe()
                with os.fdopen(reader) as events:
                    proxy = subprocess.Popen(['node', lab / 'codex_picker.mjs', str(peer.fileno()),
                                              binary, model, str(writer), native_provider, json.dumps(native_catalog),
                                              *resume, *(['confined'] if external_home else [])],
                                             env=env, pass_fds=(peer.fileno(), writer), start_new_session=True)
                    os.close(writer)
                    yield events
                    assert proxy.poll() is None
        finally:
            # Only these idle, synthetic guest clients share this test PTY.
            if proxy:
                try:
                    os.killpg(proxy.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                proxy.wait(timeout=3)
            if not os.waitpid(pid, os.WNOHANG)[0]:
                os.kill(pid, signal.SIGTERM)
                os.waitpid(pid, 0)


def run_picker(profile, native_models, external, policy, binary, app_server, rpc, activate, bridge, calls,
               failed, native_provider, confined=False, repeat=False):
    os.environ['TERM'] = 'xterm-256color'
    fd, slave = os.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 44, 120, 0, 0))
    clean = termios.tcgetattr(slave)
    if native_provider == 'openai':
        policy = 'features.enable_request_compression = false\n' + policy
    policy = 'approval_policy = "never"\n' + policy
    if confined:
        # A fresh Codex index for just this conversation. Each side keeps
        # logs in its own profile, outside the shared history index.
        index_dir = profile.parent / 'codex-conversation'
        index_dir.mkdir(mode=0o700)
        policy = f'sqlite_home = "{index_dir}"\nlog_dir = "{profile}/log"\n' + policy
    # Discover native IDs before the mixed picker can contribute any rows.
    native_labels = ['LabGPT', 'LabAlt'][:len(native_models)]
    configure(profile, native_models, 0, policy, selected=0, native_provider=native_provider, labels=native_labels)
    with app_server() as proc:
        catalog = rpc(proc, 'model/list')
    assert not catalog.get('nextCursor')
    visible = [row['model'] for row in catalog['data'] if not row['hidden']]
    assert visible == native_models
    assert [row['model'] for row in catalog['data'] if row['isDefault']] == [visible[0]]
    print('native catalog verified before projection', len(visible))
    models = [visible[0], *external, *visible[1:]]
    labels = [*LABELS, *native_labels[1:]]
    route = [*ROUTE[:-1], models.index(visible[-1]), 0] if len(visible) > 1 else ROUTE
    if repeat:
        route.extend([1, 0])

    def check_replay(previous):
        # A PTY has no terminal emulator to answer the initial position
        # probe. Keep control sequences intact across reads and strip both
        # BEL- and ST-terminated OSCs before checking visible text.
        data = b''
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and not failed.is_set():
            if not select.select([fd], [], [], .1)[0]:
                continue
            chunk = os.read(fd, 65536)
            if b'\x1b[6n' in data[-3:] + chunk:
                os.write(fd, b'\x1b[1;1R')
            data += chunk
            assert len(data) <= 2 * 1024 * 1024
            text = re.sub(rb'\x1b(?:\[[0-?]*[ -/]*[@-~]|\].*?(?:\x07|\x1b\\))', b'', data)
            if b'Codex' in text and previous.encode() in text:
                print('previous response visible on resume')
                return
        raise RuntimeError('missing previous reply after resume')

    def wait_for(stage, *tokens):
        screen = ''
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not failed.is_set():
            screen += ''.join(terminal.read(fd, .2).split())
            if all(token in screen for token in tokens):
                return screen
        raise RuntimeError('missing terminal output during ' + stage)

    def submit(value):
        for char in value:
            os.write(fd, char.encode())
            time.sleep(.04)
        terminal.read(fd, .3)
        os.write(fd, b'\r')

    resume = []
    ids = set()
    index = 0
    slot = 0
    try:
        while index < len(route):
            external_home = None
            if confined and models[slot] in external:
                external_home = profile.parent / 'openmodelbridge-codex'
                external_home.mkdir(mode=0o700, exist_ok=repeat)
                assert resume and len(list((profile / 'sessions').rglob(f'rollout-*-{resume[0]}.jsonl'))) == 1
            active_policy = policy.replace(str(profile), str(external_home)) if external_home else policy
            configure(external_home or profile, models, 0, active_policy, selected=slot, native_provider=native_provider,
                      labels=labels)
            if native_provider == 'openai':
                auth_file = profile / 'auth.json'
                assert auth_file.is_file()
                private = [auth_file]
                if confined:
                    private.extend([index_dir, *index_dir.rglob('*'), *(profile / 'sessions').rglob('*.jsonl')])
                probe = subprocess.run([binary, 'sandbox', '--', 'python3', '-c',
                                        'import os,sys; sys.exit(any(os.access(p,os.R_OK) for p in sys.argv[1:]))',
                                        *private], env=dict(os.environ, CODEX_HOME=str(external_home or profile)),
                                       capture_output=True, timeout=10)
                assert probe.returncode == 0
                print('private profile files hidden from sandbox')
            termios.tcsetattr(slave, termios.TCSAFLUSH, clean)
            terminal.read(fd, .1)
            with client(binary, models[slot], slave, resume, native_provider, catalog, external_home) as events:
                if resume:
                    check_replay('MOCK_OK_' + str(index - 1))
                else:
                    wait_for('startup', 'Codex')
                terminal.read(fd, .8)
                while True:
                    print('turn', index, labels[slot])
                    submit('FIRST_MARKER' if not index else 'NEXT_MARKER_' + str(index))
                    wait_for('reply', 'MOCK_OK_' + str(index))
                    terminal.read(fd, .5)
                    if not index:
                        files = list((profile / 'sessions').rglob('rollout-*.jsonl'))
                        assert len(files) == 1
                        current = str(uuid.UUID(files[0].stem[-36:]))
                        ids.add(current)
                    index += 1
                    assert len(calls) == index
                    if index == len(route):
                        assert len(ids) == (5 if repeat else 3)
                        return
                    submit('/model')
                    menu = wait_for('picker', 'SelectModel', *labels).split('SelectModel', 1)[1]
                    order = sorted(labels, key=menu.index)
                    target = route[index]
                    os.write(fd, str(order.index(labels[target]) + 1).encode())
                    if models[slot] in visible and models[target] in visible:
                        screen = terminal.read(fd, 1)
                        assert 'OpenModelBridge' not in screen and len(calls) == index
                        slot = target
                        continue
                    crossing = (models[slot] in visible) != (models[target] in visible)
                    wait_for('consent', 'OpenModelBridge', 'Donotshare', 'Sharecontext',
                             *(['newthread'] if crossing else []))
                    assert len(calls) == index
                    os.write(fd, b'\x1b[B')
                    terminal.read(fd, .2)
                    os.write(fd, b'\r')
                    terminal.read(fd, .6)
                    if crossing:
                        assert select.select([events], [], [], 5)[0]
                        choice = json.loads(events.readline())
                        assert choice['thread'] == current and choice['model'] == models[target]
                        break
                    slot = target
            if models[slot] in external:
                if external_home:
                    assert not (external_home / 'auth.json').exists()
                    assert not list(external_home.rglob('rollout-*.jsonl'))
                    print('external profile has no credential or persistent rollout copy')
                probe = dict(model=models[slot], stream=True, input=[
                    dict(type='message', role='user', content=[dict(type='input_text', text='DENY')])])
                bridge(payload=probe, thread_id=current, expected=403)
                print('previous OMB thread revoked')
            slot = models.index(choice['model'])
            with app_server() as proc:
                provider = native_provider if models[slot] in visible else 'omb'
                result = rpc(proc, 'thread/fork', threadId=current, modelProvider=provider,
                             model=choice['model'], approvalPolicy='never')
                child = result['thread']
                assert child['forkedFromId'] == current and child['id'] not in ids
                assert child['modelProvider'] == result['modelProvider'] == provider
                assert result['model'] == choice['model'] and len(calls) == index
                # Only IDs from previously verified handoffs, newest first.
                resume = [child['id'], current, *resume[1:]]
                current = child['id']
                ids.add(current)
                activate(current)
                print('verified child for', provider)
            with app_server() as proc:
                saved = rpc(proc, 'thread/read', threadId=current, includeTurns=False)['thread']
                assert saved['id'] == current and saved['forkedFromId'] == resume[1]
                assert saved['modelProvider'] == provider
                print('verified child on disk')
    finally:
        os.close(fd)
        os.close(slave)
