"""Synthetic Linux login keyring on a private session bus in the isolated package guest."""
import json
import os
from pathlib import Path
import signal
import subprocess as sp
import time

runtime = Path('/run/user') / str(os.getuid())
address = 'unix:path=' + str(runtime / 'bus')
home = Path.home()
app = home / '.local/share/openmodelbridge'
assert os.getuid() and home.is_mount() and not (runtime / 'bus').exists()
assert len(Path('/proc/net/route').read_text().splitlines()) == 1
os.environ.update(DBUS_SESSION_BUS_ADDRESS=address, XDG_RUNTIME_DIR=str(runtime))


def unlock():
    sp.run(['gnome-keyring-daemon', '--unlock', '--components=secrets'], input=b'synthetic-test',
           check=True, stdout=sp.DEVNULL, timeout=5)


def login():
    unlock()
    sp.run(['gnome-keyring-daemon', '--start', '--components=secrets'], check=True, stdout=sp.DEVNULL)


def start():
    sp.run(['dbus-daemon', '--session', '--fork', '--address=' + address], check=True)
    login()


def daemon_pid():
    return json.loads(sp.check_output(['busctl', '--address=' + address, '--json=short', 'call',
                      'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                      'GetConnectionUnixProcessID', 's', 'org.freedesktop.secrets'], timeout=5))['data'][0]


def bus(method, *args):
    return json.loads(sp.check_output(['busctl', '--address=' + address, '--json=short', 'call',
                      'org.freedesktop.secrets', '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service',
                      method, *args], timeout=5))['data']


def count():
    unlocked, locked = bus('SearchItems', 'a{ss}', '1', 'application', 'openmodelbridge')
    assert not locked
    return len(unlocked)


def status():
    script = 'import {control} from "./dist/runtime.js"; console.log(JSON.stringify(await control("status")))'
    raw = sp.check_output(['node', '--input-type=module', '-e', script], cwd=app, timeout=10)
    assert b'fixture-' not in raw and b'fixture-' not in (app / 'state.json').read_bytes()
    return json.loads(raw)


def exercise(dialog, menu):
    before = status()
    assert all(p['Keyring'] for p in before['Providers'][1:5]), 'expected persistent connections'
    assert count() == 4, 'expected four unique items'
    assert (home / '.local/share/keyrings/login.keyring').is_file()
    assert b'fixture-' not in (home / '.local/share/keyrings/login.keyring').read_bytes()
    os.kill(before['PID'], signal.SIGTERM)
    time.sleep(.25)
    screen = dialog([str(menu), 'providers'], 'Run omb to connect', '')
    after = status()
    assert screen.count('Linux keyring') == 4 and after['PID'] != before['PID']
    assert after['Available'] == [True] * 5 + [False] * 13
    settings = home / '.local/share/openmodelbridge-claude/settings.json'
    def picker():
        return {row['model'].split('/')[1] for row in json.loads(settings.read_text())['modelPicker']['options']}
    assert picker() == {'ci', 'cc', 'rp', 'fw'}
    print('PASS four provider keys and Claude picker survived a gateway restart')
    collection = bus('ReadAlias', 's', 'default')[0]
    bus('Lock', 'ao', '1', collection)
    assert status()['Available'] == [True] + [False] * 17
    screen = dialog([str(menu)], 'Provider number or name', 'ci')
    assert 'Unlock the default Linux keyring' in screen and 'API key (hidden)' not in screen
    screen = dialog([str(menu), 'providers', 'disconnect', 'ci'], 'yes/no', 'yes')
    assert 'Could not finish' in screen and status()['Providers'][1]['Keyring']
    # Start a new login keyring process to exercise persistence on disk.
    daemon = daemon_pid()
    os.kill(daemon, signal.SIGTERM)
    time.sleep(.5)
    login()
    assert daemon_pid() != daemon and count() == 4
    assert status()['Available'] == [True] * 5 + [False] * 13
    print('PASS locked keyring blocked credentials and recovered after a new keyring login')
    for op in ('disable', 'enable', 'disconnect'):
        screen = dialog([str(menu), 'providers', op, 'fw'],
                        'Run omb to connect' if op == 'enable' else 'yes/no', 'yes')
        assert 'Run omb to connect' in screen
        assert status()['Available'][4] == (op == 'enable')
        assert ('fw' in picker()) == (op == 'enable')
        assert count() == (3 if op == 'disconnect' else 4)
    print('PASS disable retained the shared key and disconnect removed it')
