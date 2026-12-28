"""Exercise the actual guest commands with synthetic data on loopback only."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import termios
import threading
import time

import terminal

assert os.getuid() and [n for _, n in socket.if_nameindex()] == ['lo']
calls = []
mixed_calls = []
account = None


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.server.server_port == 19006:
            assert self.headers['x-api-key'] == 'fixture-3'
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"data":[{"id":"other","type":"model"}]}')
            return
        assert self.path.startswith('/v1/models?') and self.headers['x-api-key'] == 'fixture-1'
        calls.append('catalog')
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(dict(data=[dict(id='vendor/' + name, type='text', features=['tool-use'],
                                                  supported_endpoints=['/v1/messages'])
                                                for name in ('first', 'second')])).encode())

    def do_POST(self):
        assert self.path == '/v1/messages'
        raw = self.rfile.read(int(self.headers['content-length']))
        if account:
            account.verify(self.server.server_port, self.headers, self.path, raw)
        body = json.loads(raw)
        if self.server.server_port == 19006:
            assert self.headers['x-api-key'] == 'fixture-3' and body['model'] == 'other'
            assert 'SHARED_MARKER' in str(body['messages'])
        else:
            assert self.headers['x-api-key'] == 'fixture-1' and self.headers['x-ci-model-lock'] == '1'
            assert body['model'] == 'vendor/second'
        assert body['stream']
        if account:
            assert mixed_calls == ['native']
            assert all(t in str(body['messages']) for t in ('FIRST_MARKER', 'NATIVE_OK', 'SHARED_MARKER'))
            mixed_calls.append('external')
        else:
            assert 'OWNER_MARKER' in str(body['messages'])
        if not account and calls.count('inference'):
            assert 'SECOND_MARKER' in str(body['messages']) and 'OMB_OK' in str(body['messages'])
        calls.append('inference')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for event in [dict(type='message_start', message=dict(usage=dict(input_tokens=6))),
                      dict(type='content_block_start', index=0, content_block=dict(type='text', text='')),
                      dict(type='content_block_delta', index=0, delta=dict(type='text_delta', text='OMB_OK')),
                      dict(type='content_block_stop', index=0),
                      dict(type='message_delta', delta=dict(stop_reason='end_turn'), usage=dict(output_tokens=2)),
                      dict(type='message_stop')]:
            self.wfile.write(('data: ' + json.dumps(event) + '\n\n').encode())


class Native(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.server.server_port == 19012:
            return account.workspace(self)
        self.send_error(426 if self.headers.get('Upgrade') == 'websocket' else 404)

    def do_POST(self):
        if self.server.server_port == 19012:
            return account.workspace(self)
        raw = self.rfile.read(int(self.headers['content-length']))
        account.verify(19010, self.headers, self.path, raw)
        body = json.loads(raw)
        if body.get('text', {}).get('format', {}).get('schema', {}).get('required') == ['title']:
            self.send_error(403)
            return
        assert body['model'] == 'lab-native'
        assert 'FIRST_MARKER' in str(body['input'])
        assert 'DENIED_MARKER' not in str(body['input'])
        if mixed_calls:
            assert mixed_calls == ['native', 'external']
            assert 'SHARED_MARKER' in str(body['input']) and 'OMB_OK' in str(body['input'])
        mixed_calls.append('native')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        def event(name, **fields):
            self.wfile.write(('data: '+json.dumps(dict(type=name, **fields))+'\n\n').encode())
        rid = 'resp_' + str(len(mixed_calls))
        item = dict(type='message', id='msg_' + rid, role='assistant', phase='final_answer',
                    content=[dict(type='output_text', text='NATIVE_OK')])
        event('response.created', response=dict(id=rid))
        event('response.output_item.added', output_index=0, item={**item, 'content': []})
        event('response.output_text.delta', output_index=0, content_index=0, delta='NATIVE_OK')
        event('response.output_item.done', output_index=0, item=item)
        event('response.completed', response=dict(id=rid, status='completed', output=[item]))


def paired_terminal(native, during_session=None):
    global account
    import ssl
    import subprocess
    from codex_auth import AccountFixture
    from codex_fixed import configure
    os.environ['CODEX_HOME'] = str(native)
    account = AccountFixture(native)
    del os.environ['CODEX_HOME']
    configure(native, ['lab-native'], 0, 'features.enable_request_compression = false',
              selected=0, native_provider='openai')
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
                    '-nodes', '-days', '1', '-subj', '/CN=workspace', '-addext', 'subjectAltName=IP:127.0.0.1',
                    '-addext', 'basicConstraints=critical,CA:FALSE', '-keyout', 'workspace.key',
                    '-out', 'workspace.crt'], cwd=native, check=True, stderr=subprocess.DEVNULL)
    with ThreadingHTTPServer(('127.0.0.1', 19010), Native) as direct, ThreadingHTTPServer(('127.0.0.1', 19012), Native) as api:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(native/'workspace.crt', native/'workspace.key')
        api.socket = tls.wrap_socket(api.socket, server_side=True)
        for server in (direct, api):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        pid, fd = terminal.start('codex')
        try:
            wait_for(fd, 'Codex')
            terminal.read(fd, 1)
            submit(fd, 'FIRST_MARKER')
            wait_for(fd, 'NATIVE_OK')
            terminal.read(fd, .6)
            print('PASS initial ChatGPT turn')
            if during_session:
                during_session()
            def pick(name):
                submit(fd, '/model')
                labels = ['LabGPT', 'first', 'second', 'other']
                menu = wait_for(fd, 'SelectModel', *labels).split('SelectModel', 1)[1]
                os.write(fd, str(1 + sorted(labels, key=menu.index).index(name)).encode())
                wait_for(fd, 'OpenModelBridge', 'Donotshare', 'Sharecontext')
                os.write(fd, b'\x1b[B')
                terminal.read(fd, .2)
                os.write(fd, b'\r')
                terminal.read(fd, .6)
            pick('second')
            assert mixed_calls == ['native']
            submit(fd, 'SHARED_MARKER')
            wait_for(fd, 'OMB_OK')
            terminal.read(fd, .6)
            print('PASS transferred native history to external thread')
            pick('LabGPT')
            assert mixed_calls == ['native', 'external']
            submit(fd, 'LAST_MARKER')
            wait_for(fd, 'NATIVE_OK')
            assert mixed_calls == ['native', 'external', 'native']
            account.check_unchanged()
            print('PASS native picker round trip in one terminal with isolated accounts')
            submit(fd, '/exit')
            assert os.waitpid(pid, 0)[1] == 0
            pid = None
        finally:
            if pid:
                terminal.stop(pid, fd)
            else:
                os.close(fd)


def wait_for(fd, *tokens):
    screen = ''
    end = time.monotonic() + 10
    while time.monotonic() < end:
        screen += terminal.read(fd, .2)
        assert 'fixture-' not in screen and 'type private' not in screen
        if all(word in screen.replace(' ', '') for word in tokens):
            return screen.replace(' ', '')
    raise AssertionError(('missing terminal state', tokens, [
        tag for tag in ('error', 'trust', 'Codex', 'connected', 'profile', 'failed', 'closed', 'CheaperInference',
                        'OpenModelBridge', 'Select', 'Unable', 'login', 'provider') if tag.lower() in screen.lower()]))


def submit(fd, value):
    for char in value:
        os.write(fd, char.encode())
        time.sleep(.04)
    terminal.read(fd, .3)
    os.write(fd, b'\r')


def connect(key, code=b'ci'):
    pid, fd = terminal.start('omb')
    try:
        wait_for(fd, 'Providernumberorname', 'CheaperInference', 'CommandCode', 'RouterPlus', 'FireworksNexus')
        os.write(fd, code + b'\r')
        wait_for(fd, 'APIkey(hidden)')
        assert not termios.tcgetattr(fd)[3] & termios.ECHO
        os.write(fd, key + b'\r')
        if code == b'rp':
            wait_for(fd, 'RouterPlusconnected')
        elif key:
            wait_for(fd, 'CheaperInferenceconnected', '2modelsin/model')
        result = os.waitpid(pid, 0)
        pid = None
        assert result[1] == 0
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


os.environ['PATH'] = str(Path.cwd() / 'commands') + ':' + os.environ['PATH']


def signed_out():
    pid, fd = terminal.start('codex', 'login', 'status')
    try:
        screen = wait_for(fd, 'Notloggedin')
        assert 'CheaperInference' not in screen and 'OpenModelBridge' not in screen
        assert os.waitpid(pid, 0)[1] == 1 << 8
        pid = None
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


signed_out()


def toggle(mode):
    pid, fd = terminal.start('omb', 'codex', mode)
    try:
        wait_for(fd, 'OpenModelBridgeis' + mode, 'Reopencodex')
        assert os.waitpid(pid, 0)[1] == 0
        pid = None
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


toggle('off')
toggle('off')
signed_out()
toggle('on')
toggle('on')
# The external bootstrap refuses to run if it sees the native profile.
native = Path.home() / '.codex'
native.mkdir(mode=0o700, exist_ok=True)
assert not (native / 'auth.json').exists()
for args in (('login', '--with-api-key'), ('login', 'status', '--help'), ('exec', 'test')):
    pid, fd = terminal.start('codex', *args)
    try:
        assert os.waitpid(pid, 0)[1] == 2 << 8
    finally:
        os.close(fd)
print('PASS official signed-out status and rejection of other arguments')
with ThreadingHTTPServer(('127.0.0.1', 19001), Provider) as ci, ThreadingHTTPServer(('127.0.0.1', 19006), Provider) as rp:
    for server in (ci, rp):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    connect(b'')
    assert not calls
    connect(b'fixture-1')
    connect(b'fixture-3', b'rp')
    assert calls == ['catalog']
    print('omb connects and exits without inference')
    pid, fd = terminal.start('codex')
    try:
        wait_for(fd, 'Codex')
        terminal.read(fd, 1)
        toggle('off')
        assert calls == ['catalog']
        def select_model(name):
            submit(fd, '/model')
            labels = ['first', 'second', 'other']
            menu = wait_for(fd, 'SelectModel', *labels).split('SelectModel', 1)[1]
            os.write(fd, str(1 + sorted(labels, key=menu.index).index(name)).encode())

        select_model('second')
        assert calls == ['catalog']
        screen = terminal.read(fd, 1)
        assert 'Share context' not in screen and calls == ['catalog']
        print('native picker changed models without inference or a transfer form')
        for marker in ('OWNER_MARKER', 'SECOND_MARKER'):
            submit(fd, marker)
            wait_for(fd, 'OMB_OK')
            terminal.read(fd, .6)
        assert calls == ['catalog', 'inference', 'inference']
        print('PASS two user turns on selected model with prior context')
        select_model('other')
        wait_for(fd, 'OpenModelBridge', 'Donotshare', 'Sharecontext')
        os.write(fd, b'\x1b[B')
        terminal.read(fd, .2)
        os.write(fd, b'\r')
        terminal.read(fd, .6)
        assert calls.count('inference') == 2
        submit(fd, 'SHARED_MARKER')
        wait_for(fd, 'OMB_OK')
        assert calls.count('inference') == 3
        print('PASS confirmed cross-provider switch preserved the thread')
        submit(fd, '/exit')
        result = os.waitpid(pid, 0)
        pid = None
        assert result[1] == 0
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)
    signed_out()
    toggle('on')
    assert not (native / 'auth.json').exists()
    assert calls.count('inference') == 3
    paired_terminal(native)
