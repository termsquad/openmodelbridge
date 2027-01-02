"""Upgrade real public packages in an isolated guest with a local HTTPS registry."""
import base64
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import shutil
import ssl
import threading

lab = original.parent
old = lab / 'old/node_modules/openmodelbridge'
previous = json.loads((old / 'package.json').read_text())['version']
target = json.loads(Path('node_modules/openmodelbridge/package.json').read_text())['version']
archive = (lab / f'openmodelbridge-{target}.tgz').read_bytes()
path = f'/openmodelbridge/-/openmodelbridge-{target}.tgz'
metadata = dict(name='openmodelbridge', version=target, dist=dict(
    tarball='https://registry.npmjs.org' + path,
    integrity='sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode()))
downloads = []
catalogs = []


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.headers['Host'] == 'registry.npmjs.org':
            assert not self.headers.get('authorization') and not self.headers.get('x-api-key')
            if self.path == '/openmodelbridge/latest':
                data = json.dumps(metadata).encode()
            elif self.path == path:
                downloads.append(self.path)
                data = archive
            else:
                return self.send_error(404)
        else:
            assert self.headers['Host'] == 'api.cheaperinference.com'
            assert self.path.startswith('/v1/models') and self.headers['x-api-key'] == 'fixture-ci'
            catalogs.append(self.path)
            data = b'{"data":[{"id":"coder","type":"text","supported_endpoints":["/v1/messages"],"features":["tool-use"]}]}'
        self.send_response(200)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def control(op, **fields):
    ctx = ssl.create_default_context(cafile=str(app / 'service.crt'))
    ctx.load_cert_chain(app / 'control.crt', app / 'control.key')
    conn = http.client.HTTPSConnection('127.0.0.1', 19003, context=ctx, timeout=10)
    conn.request('POST', '/control', json.dumps(dict(Op=op, **fields)))
    response = conn.getresponse()
    assert response.status == 200, (op, response.status)
    result = json.load(response)
    conn.close()
    return result


server = ThreadingHTTPServer(('127.0.0.1', 443), Fixture)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(lab / 'registry.crt', lab / 'registry.key')
server.socket = tls.wrap_socket(server.socket, server_side=True)
threading.Thread(target=server.serve_forever, daemon=True).start()
os.environ['SHELL'] = '/bin/bash'
legacy = previous == '0.1.0-experimental.9'
if not legacy:
    import keyring_fixture as vault
    vault.start()
    tools = home / 'tools'
    shutil.copytree(lab / 'codex-cli', tools, symlinks=True)
    os.environ['PATH'] = str(home / '.local/bin') + ':' + str(tools / 'node_modules/.bin') + ':' + os.environ['PATH']

setup = ['node', str(old / 'dist/cli.js'), 'setup']
assert 'Ready.' in dialog(setup if legacy else setup + ['claude'], 'Provider number or name', '')
if not legacy:
    assert 'Ready.' in dialog(setup + ['codex'], 'Ready.', '')
    assert run('codex', '--version').stdout.startswith('codex-cli 0.180.0')
assert json.loads((app / 'dist/package.json').read_text())['version'] == previous
assert 'OpenModelBridge is off' in dialog(['omb', 'claude', 'off'], 'Reopen', '')
control('connect', Slot=1, Key='fixture-ci', Keyring=not legacy)
assert catalogs
control('start', Session='fixture', Source='startup', Model='claude-sonnet-5-6')
for op in ('prepare', 'selection'):
    control(op, Session='fixture', From='claude-sonnet-5-6', Model='omb/ci/coder',
            Requested='omb/ci/coder', Source='picker')
if previous == '0.2.0-beta.1':
    for index in (1, 2):
        result = control('connect', Name='Local', Base=f'http://127.0.0.1:1912{index}/v1',
                         Manual=True, Selected=[f'vendor/model{index}'], Key=f'fixture-{index}', Keyring=index == 2)
        assert result['Connected'] == f'custom{index}'
    assert vault.count() == 2
if not legacy:
    assert run('node', app / 'dist/cli.js', 'providers', '').returncode == 0
    assert 'OpenModelBridge is off' in dialog(['omb', 'codex', 'off'], 'Reopen', '')
    assert 'Codex metrics are off' in dialog(['omb', 'codex', 'status-line', 'off'], 'Reopen', '')
    assert vault.count() == (2 if previous == '0.2.0-beta.1' else 1)

profiles = [profile]
if not legacy:
    profiles.append(app.parent / 'openmodelbridge-codex/native')
tracked = [stock, app / 'state.json', app / 'install.json', *app.glob('*-mode.json')]
if not legacy:
    tracked.append(app / 'codex.json')
for root in profiles:
    assert root.is_dir()
    history = root / 'sessions/fixture.jsonl'
    history.parent.mkdir(exist_ok=True)
    history.write_text('synthetic conversation')
    tracked.append(history)
    if (root / 'settings.json').exists():
        tracked.append(root / 'settings.json')
snapshot = {p: p.read_bytes() for p in tracked}
assert b'fixture-' not in snapshot[app / 'state.json']
before = control('status')
assert before['Available'][1] and before['Sessions']['fixture']['Model'] == 'omb/ci/coder'
if previous == '0.2.0':
    import signal
    import time
    os.kill(before['PID'], signal.SIGTERM)
    time.sleep(.5)
    upgrade = ['node', str(Path('node_modules/openmodelbridge/dist/cli.js').resolve()), 'update']
    identity = {p: p.read_bytes() for p in app.glob('*.key')}
    assert len(identity) == 3 and vault.count() == 1
    assert 'Install this update?' in dialog(upgrade, 'Install this update?', 'n')
    assert not downloads and all(p.read_bytes() == data for p, data in identity.items())
    screen = dialog(upgrade, 'Install this update?', 'y')
    assert f'Updated OpenModelBridge to v{target}' in screen, screen[-250:]
    assert downloads == [path] and not list(app.glob('*.key'))
    assert not (app / 'transport-migration.json').exists()
    assert all(p.read_bytes() == data for p, data in snapshot.items()
               if p.name not in ('settings.json', 'install.json', 'state.json'))
    after = vault.status()
    assert after['Sessions'] == before['Sessions'] and not after['Available'][1]
    assert vault.count() == 1 and after['Providers'][1]['Keyring']
    original_items = vault.bus('SearchItems', 'a{ss}', '1', 'application', 'openmodelbridge')
    pid, fd = terminal.start('omb', 'unlock')
    try:
        screen = terminal.read(fd, 3)
        assert 'Legacy keyring entries remain pending' in screen
        assert 'passphrase (hidden)' not in screen and 'API key (hidden)' not in screen
    finally:
        terminal.stop(pid, fd)
    state = vault.status()
    assert not state['Unlocked'] and not state['Available'][1] and not state.get('Storage')
    assert state['Providers'][1]['Keyring'] and not state['Providers'][1].get('Sealed')
    assert vault.bus('SearchItems', 'a{ss}', '1', 'application', 'openmodelbridge') == original_items
    assert not (app / 'credentials.enc').exists()
    assert run('claude', '--version').stdout.startswith('2.1.354 ')
    assert run('codex', '--version').stdout.startswith('codex-cli 0.180.0')
    print('PASS stopped 0.2.0 recovery and deferred plaintext migration without prompting or clearing')
    server.shutdown()
    raise SystemExit(0)
assert 'Install this update?' in dialog(['omb', 'update'], 'Install this update?', 'n')
assert not downloads and control('status')['PID'] == before['PID']
screen = dialog(['omb', 'update'], 'Install this update?', 'y')
assert f'Updated OpenModelBridge to v{target}' in screen, screen[-250:]
assert downloads == [path]
after = control('status')
assert after['PID'] != before['PID'] and after['Sessions'] == before['Sessions']
assert after['Providers'][:len(before['Providers'])] == before['Providers']
assert after['Available'][:len(before['Available'])] == before['Available']
assert all(p.read_bytes() == data for p, data in snapshot.items())
assert json.loads((app / 'dist/package.json').read_text())['version'] == target
assert run('claude', '--version').stdout.startswith('2.1.354 ')
if not legacy:
    assert run('codex', '--version').stdout.startswith('codex-cli 0.180.0')
    assert vault.count() == (2 if previous == '0.2.0-beta.1' else 1)
count = len(catalogs)
assert control('refresh', Slot=1)['Providers'][1]['Models'] == ['coder']
assert len(catalogs) == count + 1
if previous == '0.2.0-beta.1':
    for index in (1, 2):
        item = control('refresh', Slot=17+index, Code=f'custom{index}')['Providers'][17+index]
        assert item['Selected'] == item['Models'] == [f'vendor/model{index}']
    print('PASS two custom routes, manual selections, RAM and keyring credentials')
assert 'up to date' in dialog(['omb', 'update'], 'up to date', '')
assert downloads == [path]
print(f'PASS {previous} -> {target} with omb update, profiles, preferences, history, credentials and launcher links')
server.shutdown()
