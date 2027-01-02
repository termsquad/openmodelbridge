"""Loopback guest only. Drive the installed menu through an independent PTY."""
import json
import os
from pathlib import Path
import shutil
import socket
import termios
import time

import terminal


def menu(args, steps):
    pid, fd = terminal.start('omb', *args)
    deadline = time.monotonic() + 12
    screen = ''
    try:
        for prompt, answer in steps:
            while prompt not in screen and time.monotonic() < deadline:
                screen += terminal.read(fd, .1)
            assert prompt in screen, 'missing management prompt'
            if prompt == 'API key (hidden)':
                assert not termios.tcgetattr(fd)[3] & termios.ECHO
            screen = ''
            os.write(fd, answer + b'\r')
        while time.monotonic() < deadline:
            screen += terminal.read(fd, .1)
            assert 'fixture-' not in screen
            if (result := os.waitpid(pid, os.WNOHANG))[0]:
                pid = None
                assert result[1] == 0, 'management command failed'
                return screen
        raise TimeoutError('management command did not finish')
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


def connect(lab, runtime, bridge):
    assert [n for _, n in socket.if_nameindex()] == ['lo']
    home = Path.home()
    assert home.parent.parent == Path('/tmp') and home.parent.name.startswith('omb.')
    profile = home / '.local/share/openmodelbridge-claude'
    profile.mkdir(mode=0o700)
    (profile / '.openmodelbridge-profile').write_text('1\n')
    (profile / 'settings.json').write_text('{}')
    (runtime / 'install.json').write_text(json.dumps(dict(original=str(lab / 'claude'), installed={}, before={})))
    (runtime / 'package.json').write_text('{"protocol":"2","type":"module"}')
    dist = runtime / 'dist'
    shutil.copytree(lab / 'stage', dist, dirs_exist_ok=True)
    shutil.copy2(lab / 'gateway', dist / 'gateway')
    (dist / 'omb.js').chmod(0o700)
    # Mirror the verified launcher layout. The fixture never launches Claude.
    commands = home / '.local/bin'
    commands.mkdir()
    (commands / 'claude').symlink_to(dist / 'launch.js')
    (commands / 'omb').symlink_to(dist / 'omb.js')
    os.environ['PATH'] = str(commands) + ':' + os.environ['PATH']
    def rows():
        settings = json.loads((profile / 'settings.json').read_text())
        return [item['model'] for item in settings['modelPicker']['options']]

    for slot, code in enumerate([b'ci', b'2', b'RouterPlus', b'nexus'], 1):
        assert not bridge('status')['Available'][slot]
        steps = [('Provider number or name', code)]
        if slot == 1:
            steps += [('passphrase (hidden)', b'isolated fixture phrase'), ('Confirm passphrase', b'isolated fixture phrase')]
        result = menu([], [*steps, ('API key (hidden)', f'fixture-{slot}'.encode())])
        assert 'in /model.' in result and bridge('status')['Available'][slot]
        assert b'fixture-' not in (runtime / 'state.json').read_bytes()
    expected = ['omb/ci/vendor/shared', 'omb/cc/vendor/shared', 'omb/rp/vendor/shared', 'omb/fw/auto']
    assert rows() == expected
    print('four hidden omb prompts and shared Claude picker verified')
    args = ['providers', 'disable', 'ci']
    menu(args, [('This affects all enabled integrations', b'no')])
    assert rows() == expected and bridge('status')['Available'][1]
    menu(args, [('This affects all enabled integrations', b'yes')])
    assert rows() == expected[1:] and not bridge('status')['Available'][1]
    menu(['providers', 'enable', 'ci'], [])
    assert rows() == expected and bridge('status')['Available'][1]
    print('confirmed disable and re-enable preserved the key')


def disconnect(runtime, bridge):
    args = ['providers', 'disconnect', 'ci']
    menu(args, [('This affects all enabled integrations', b'no')])
    assert bridge('status')['Available'][1]
    menu(args, [('This affects all enabled integrations', b'yes')])
    assert not bridge('status')['Available'][1]
    settings = json.loads((runtime.parent / 'openmodelbridge-claude/settings.json').read_text())
    assert all(not row['model'].startswith('omb/ci/') for row in settings['modelPicker']['options'])
    print('cancellation preserved access, confirmed disconnect removed the shared row')
