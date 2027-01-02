"""Synthetic account exercised inside the network-isolated package fixture."""
import base64
import http.client
import json
import os
import signal
import socket
import stat
import statistics
import subprocess as sp
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
from protected_client import ProtectedClient

phrase = b'fixture passphrase for the isolated guest'
marker = b'fixture-provider-key-locked'
vault_path = app / 'credentials.enc'
seen = []

class Catalog(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if body['model'] == 'fixture':
            assert self.headers.get('X-Api-Key') == marker.decode()
            assert 'Authorization' not in self.headers
        else:
            assert self.headers.get('Authorization') == 'Bearer synthetic-native-credential'
            assert 'X-Api-Key' not in self.headers
        seen.append(body['model'])
        data = b'{"ok":true}'
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        assert self.headers.get('X-Api-Key') == marker.decode()
        assert 'Authorization' not in self.headers
        seen.append(self.path)
        data = b'{"data":[{"id":"fixture","type":"text","supported_endpoints":["/v1/messages"],"features":["tool-use"]}]}'
        self.send_response(200)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

def control(op='status', **args):
    js = 'import {control} from "./dist/runtime.js"; console.log(JSON.stringify(await control(process.argv[1],JSON.parse(process.argv[2]))))'
    return json.loads(sp.check_output(['node', '--input-type=module', '-e', js, op, json.dumps(args)], cwd=app, timeout=15))

def prompt(argv, steps):
    pid, fd = terminal.start(*argv)
    try:
        display = ''
        for label, reply in steps:
            for _ in range(60):
                display += terminal.read(fd, .15)
                if label in display:
                    break
            assert label in display, display[-240:]
            os.write(fd, reply + b'\r')
            display = ''
        display += terminal.read(fd, 2)
        assert phrase.decode() not in display and marker.decode() not in display
        return display
    finally:
        terminal.stop(pid, fd)

def unlock(secret):
    return prompt(['omb','unlock'], [('OpenModelBridge passphrase (hidden)', secret)])

def infer(model, session):
    control('start', Session=session, Source='startup', Model=model)
    conn=ProtectedClient(app, 'claude' if model.startswith('claude-') else 'client')
    start=time.monotonic()
    try:
        conn.request('POST','/v1/messages',json.dumps({'model':model,'messages':[]}),
                     {'Authorization':'Bearer synthetic-native-credential',
                      'X-Claude-Code-Session-Id':session,'Anthropic-Version':'2023-06-01',
                      'Anthropic-Beta':'oauth-fixture','Connection':'close'})
        response=conn.getresponse()
        assert response.status == 200, response.status
        assert json.load(response)=={'ok':True}
        return time.monotonic()-start
    finally:
        conn.close()

def worker(pid):
    children = Path(f'/proc/{pid}/task/{pid}/children').read_text().split()
    return next(Path('/proc')/i for i in children if (Path('/proc')/i/'comm').read_text().strip() == 'protected')

def report(pid):
    proc = worker(pid)
    status = (proc/'status').read_text().splitlines()
    print(' '.join(s for s in status if s.startswith(('VmLck:', 'VmRSS:'))))
    assert int(next(s.split()[1] for s in status if s.startswith('VmLck:'))) > 0
    assert '0' == next(s.split()[4] for s in (proc/'limits').read_text().splitlines() if s.startswith('Max core file size'))

server = ThreadingHTTPServer(('127.0.0.1',19009), Catalog)
threading.Thread(target=server.serve_forever, daemon=True).start()
setup()
before = control()
report(before['PID'])
assert not list(app.glob('*.key'))
assert not vault_path.exists()
for name, kind in [('control.identity',socket.SOCK_SEQPACKET), ('control.sock',socket.SOCK_STREAM)]:
    path = app/'identity'/name
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    with socket.socket(socket.AF_UNIX,kind) as raw:
        raw.settimeout(4)
        raw.connect(str(path))
        try:
            raw.sendall(b'POST /control HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}')
            assert raw.recv(1024) == b''
        except ConnectionResetError:
            pass
print('PASS: same-UID direct access refused on both management paths')
screen = prompt(['omb'], [('Provider number',b'1'), ('passphrase (hidden)',phrase),
                           ('Confirm passphrase',phrase), ('API key (hidden)',marker)])
assert 'CheaperInference connected' in screen, screen[-240:]
assert seen and control()['Available'][1]
assert stat.S_IMODE(vault_path.stat().st_mode) == 0o600
snapshot = vault_path.read_bytes()
assert marker not in snapshot and phrase not in snapshot
for path in app.iterdir():
    if path.is_file():
        assert marker not in path.read_bytes() and phrase not in path.read_bytes()
assert control('refresh', Slot=1)['Available'][1]
report(before['PID'])
print('PASS: protected entry, encrypted file and authenticated catalog')
samples=[infer('omb/ci/fixture','external-'+str(i)) for i in range(5)]
samples.extend(infer('claude-sonnet-5-6','native-'+str(i)) for i in range(5))
print('PASS: native and external header separation, median response milliseconds',round(statistics.median(samples)*1000,2))
before_rejection = list(seen)
conn = ProtectedClient(app, 'claude')
try:
    conn.request('POST', '/v1/messages', json.dumps({'model':'claude-sonnet-5-6','messages':[]}),
                 {'Authorization':'Bearer synthetic-native-credential', 'X-Api-Key':'synthetic-conflict',
                  'X-Claude-Code-Session-Id':'native-0', 'Anthropic-Version':'2023-06-01',
                  'Anthropic-Beta':'oauth-fixture'})
    assert conn.getresponse().status >= 400
except (ConnectionError, http.client.RemoteDisconnected):
    pass
finally:
    conn.close()
assert seen == before_rejection
print('PASS: conflicting authorization sent no provider request')
old_cert = (app/'identity/service.crt').read_bytes()
os.kill(before['PID'], signal.SIGTERM)
time.sleep(.4)
assert 'Locked' in dialog(['omb','providers'], 'Run omb to connect', '')
after = control()
assert after['PID'] != before['PID'] and not after['Available'][1] and not after['Unlocked']
assert (app/'identity/service.crt').read_bytes() != old_cert
assert 'Could not' in unlock(b'wrong fixture phrase')
assert not control()['Unlocked']
assert 'unlocked' in unlock(phrase)
assert control('refresh', Slot=1)['Available'][1]
assert vault_path.read_bytes() == snapshot
print('PASS: one unlock after restart, new TLS identity, no new API entry')
assert control('disable', Slot=1)['Providers'][1]['Disabled']
assert control('enable', Slot=1)['Available'][1]
assert not control('disconnect', Slot=1)['Available'][1]
assert not json.loads(base64.b64decode(vault_path.read_bytes().split(b':',1)[1]))['Items']
print('PASS: disable, enable and disconnect')
server.shutdown()
