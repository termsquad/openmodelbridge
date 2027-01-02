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
tool_steps = []
native_threads = set()
isolation = ''
custom_labels = []


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.server.server_port in (19002, 19007):
            slot = 2 if self.server.server_port == 19002 else 4
            assert self.headers['authorization'] == 'Bearer fixture-' + str(slot)
            self.send_response(200)
            self.end_headers()
            row = dict(id='command-model', supported_endpoints=['/v1/messages']) if slot == 2 else dict(name='auto')
            self.wfile.write(json.dumps(dict(data=[row])).encode())
            return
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
        port = self.server.server_port
        prefix = {19002: '/provider', 19007: '/inference'}.get(port, '')
        assert self.path == prefix + '/v1/messages'
        raw = self.rfile.read(int(self.headers['content-length']))
        if account:
            account.verify(self.server.server_port, self.headers, self.path, raw)
        body = json.loads(raw)
        if port in (19002, 19007):
            slot, model = (2, 'command-model') if port == 19002 else (4, 'auto')
            assert self.headers['authorization'] == 'Bearer fixture-' + str(slot)
            assert 'x-api-key' not in self.headers and body['model'] == model
            if slot == 2:
                assert self.headers['CommandCode-Session-Id'].startswith('codex-')
        elif port == 19006:
            assert self.headers['x-api-key'] == 'fixture-3' and body['model'] == 'other'
            assert 'SHARED_MARKER' in str(body['messages'])
            assert body['provider']['allow_fallbacks'] is False
        else:
            assert self.headers['x-api-key'] == 'fixture-1' and self.headers['x-ci-model-lock'] == '1'
            assert body['model'] == 'vendor/second'
        assert body['stream']
        if account and port != 19001:
            assert [19002, 19006, 19007][len(mixed_calls) - 6] == port
            assert all(str(body['messages']).count(t) == 1 for t in
                       ('FIRST_MARKER', 'NEXT_PROVIDER', 'RESTORED_LAST', 'WORKSPACE_TEXT'))
            mixed_calls.append(body['model'])
        elif account:
            assert mixed_calls in (['native'], ['native', 'external', 'native', 'native'])
            assert all(t in str(body['messages']) for t in ('FIRST_MARKER', 'NATIVE_OK', 'SHARED_MARKER'))
            if len(mixed_calls) == 4:
                assert all(str(body['messages']).count(t) == 1 for t in
                           ('FIRST_MARKER', 'SHARED_MARKER', 'LAST_MARKER', 'RESUMED_MARKER', 'NEXT_PROVIDER'))
            blocks = [b for m in body['messages'] for b in m['content']]
            expected = ['call_native', 'call_patch'] + (['call_external'] if 'external' in tool_steps else [])
            assert [b['input']['input'] for b in blocks if b.get('name') == 'apply_patch'] == [patch]
            assert [b['id'] for b in blocks if b['type'] == 'tool_use'] == expected
            assert [b['tool_use_id'] for b in blocks if b['type'] == 'tool_result'] == expected
            assert 'WORKSPACE_TEXT' in str([b['content'] for b in blocks if b['type'] == 'tool_result'])
            if 'external' not in tool_steps:
                tool_steps.append('external')
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                args = dict(cmd=isolation + "printf 'edited' >> edited.txt && cat edited.txt", login=False)
                for event in [dict(type='message_start', message=dict(usage=dict(input_tokens=6))),
                              dict(type='content_block_start', index=0, content_block=dict(
                                  type='tool_use', id='call_external', name='exec_command', input={})),
                              dict(type='content_block_delta', index=0, delta=dict(
                                  type='input_json_delta', partial_json=json.dumps(args))),
                              dict(type='content_block_stop', index=0),
                              dict(type='message_delta', delta=dict(stop_reason='tool_use'), usage=dict(output_tokens=2)),
                              dict(type='message_stop')]:
                    self.wfile.write(('data: '+json.dumps(event)+'\n\n').encode())
                return
            assert 'edited' in str([b['content'] for b in blocks if b['type'] == 'tool_result'])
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


patch = '*** Begin Patch\n*** Add File: patched.txt\n+patch-ok\n*** End Patch'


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
        native_threads.add(self.headers['thread-id'])
        assert None not in native_threads and len(native_threads) == 1
        assert 'FIRST_MARKER' in str(body['input'])
        assert 'DENIED_MARKER' not in str(body['input'])
        if mixed_calls:
            assert mixed_calls in (['native', 'external'], ['native', 'external', 'native'],
                                   ['native', 'external', 'native', 'native', 'external'])
            assert 'SHARED_MARKER' in str(body['input']) and 'OMB_OK' in str(body['input'])
            if len(mixed_calls) == 3:
                assert 'LAST_MARKER' in str(body['input']) and 'RESUMED_MARKER' in str(body['input'])
                assert str(body['input']).count('SHARED_MARKER') == 1
            if len(mixed_calls) == 5:
                assert all(str(body['input']).count(t) == 1 for t in
                           ('SHARED_MARKER', 'RESUMED_MARKER', 'NEXT_PROVIDER', 'RESTORED_LAST'))
            results = [b for b in body['input'] if b['type'] == 'function_call_output']
            assert [b['call_id'] for b in results] == ['call_native', 'call_external']
            assert 'edited' in results[-1]['output']
        mixed_calls.append('native')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        def event(name, **fields):
            self.wfile.write(('data: '+json.dumps(dict(type=name, **fields))+'\n\n').encode())
        if not tool_steps:
            mixed_calls.pop()
            tool_steps.append('native')
            item = dict(type='function_call', id='fc_native', call_id='call_native', name='exec_command',
                        arguments=json.dumps(dict(cmd=isolation + 'cat input.txt', login=False)))
            event('response.created', response=dict(id='resp_tool'))
            event('response.output_item.added', output_index=0, item={**item, 'arguments': ''})
            event('response.function_call_arguments.delta', output_index=0, item_id=item['id'], delta=item['arguments'])
            event('response.output_item.done', output_index=0, item=item)
            event('response.completed', response=dict(id='resp_tool', status='completed', output=[item]))
            return
        assert 'WORKSPACE_TEXT' in str(body['input'])
        if 'patch' not in tool_steps:
            mixed_calls.pop()
            tool_steps.append('patch')
            item = dict(type='custom_tool_call', id='ctc_patch', call_id='call_patch', name='apply_patch',
                        status='completed', input=patch)
            event('response.created', response=dict(id='resp_patch'))
            event('response.output_item.added', output_index=0, item={**item, 'input': '', 'status': 'in_progress'})
            event('response.custom_tool_call_input.delta', output_index=0, item_id=item['id'], delta=patch)
            event('response.output_item.done', output_index=0, item=item)
            event('response.completed', response=dict(id='resp_patch', status='completed', output=[item]))
            return
        assert [b['call_id'] for b in body['input'] if b['type'] == 'custom_tool_call_output'] == ['call_patch']
        rid = 'resp_' + str(len(mixed_calls))
        item = dict(type='message', id='msg_' + rid, role='assistant', phase='final_answer',
                    content=[dict(type='output_text', text='NATIVE_OK')])
        event('response.created', response=dict(id=rid))
        event('response.output_item.added', output_index=0, item={**item, 'content': []})
        event('response.output_text.delta', output_index=0, content_index=0, delta='NATIVE_OK')
        event('response.output_item.done', output_index=0, item=item)
        event('response.completed', response=dict(id=rid, status='completed', output=[item],
              usage=dict(input_tokens=42, output_tokens=7, total_tokens=49)))


def paired_terminal(native, during_session=None):
    global account
    import ssl
    import subprocess
    from codex_auth import AccountFixture
    from codex_fixed import configure
    workspace = Path.cwd() if during_session else Path.cwd() / 'workspace'
    (workspace / 'input.txt').write_text('WORKSPACE_TEXT')
    os.environ['CODEX_HOME'] = str(native)
    account = AccountFixture(native)
    del os.environ['CODEX_HOME']
    configure(native, ['lab-native'], 0, 'features.enable_request_compression = false',
              selected=0, native_provider='openai')
    catalog = native / 'models.json'
    models = json.loads(catalog.read_text())
    models['models'][0]['apply_patch_tool_type'] = 'freeform'
    catalog.write_text(json.dumps(models))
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
            submit(fd, '!omb providers')
            wait_for(fd, 'OpenModelBridge', 'CheaperInference', 'Close')
            os.write(fd, b'\r')
            terminal.read(fd, .5)
            assert not mixed_calls
            print('PASS provider menu inside the original terminal without inference')
            submit(fd, 'FIRST_MARKER')
            try:
                wait_for(fd, 'NATIVE_OK')
            except AssertionError:
                print('Initial turn progress', len(mixed_calls), len(tool_steps), (workspace / 'patched.txt').exists())
                raise
            terminal.read(fd, .6)
            assert (workspace / 'patched.txt').read_text().strip() == 'patch-ok'
            print('PASS initial ChatGPT turn with a native patch')
            submit(fd, '!omb status')
            wait_for(fd, 'OpenModelBridge', 'lab-native', '42tokensin', '7tokensout')
            os.write(fd, b'\r')
            terminal.read(fd, .5)
            assert mixed_calls == ['native']
            print('PASS local token usage without inference')
            if during_session:
                during_session()
            def pick(name):
                submit(fd, '/model')
                labels = ['LabGPT', 'first', 'second', 'other']
                if during_session:
                    labels.extend(['command-model', 'auto', *custom_labels])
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
            assert (workspace / 'edited.txt').read_text() == 'edited'
            print('PASS file read and edit crossed in order without re-execution')
            account.check_unchanged()
            print('PASS native picker round trip in one terminal with isolated accounts')
            submit(fd, '/exit')
            assert os.waitpid(pid, 0)[1] == 0
            pid = None
            if during_session:
                os.close(fd)
                pid, fd = terminal.start('omb', 'codex', 'on')
                wait_for(fd, 'Reopencodex')
                assert os.waitpid(pid, 0)[1] == 0
                pid = None
                os.close(fd)
                fd = None
                pid, fd = orphaned_resume()
                assert mixed_calls == ['native', 'external', 'native']
                terminal.read(fd, .6)
                submit(fd, 'RESUMED_MARKER')
                wait_for(fd, 'NATIVE_OK')
                assert mixed_calls == ['native', 'external', 'native', 'native']
                assert (workspace / 'edited.txt').read_text() == 'edited'
                print('PASS native resume preserved the mixed history and both tool results')
                terminal.read(fd, .6)
                pick('second')
                submit(fd, 'NEXT_PROVIDER')
                wait_for(fd, 'OMB_OK')
                assert mixed_calls == ['native', 'external', 'native', 'native', 'external']
                assert (workspace / 'edited.txt').read_text() == 'edited'
                print('PASS provider switch after resume preserved the entire conversation once')
                submit(fd, '/exit')
                assert os.waitpid(pid, 0)[1] == 0
                pid = None
                os.close(fd)
                pid, fd = terminal.start('codex', 'resume', '--last')
                wait_for(fd, 'CheaperInference', 'ChatGPT', 'yes/no')
                os.write(fd, b'no\r')
                assert os.waitpid(pid, 0)[1] == 0
                os.close(fd)
                assert len(mixed_calls) == 5
                pid, fd = terminal.start('codex', 'resume', next(iter(native_threads)))
                wait_for(fd, 'CheaperInference', 'ChatGPT', 'yes/no')
                os.write(fd, b'yes\r')
                wait_for(fd, 'Codex')
                terminal.read(fd, .6)
                assert len(mixed_calls) == 5
                submit(fd, 'RESTORED_LAST')
                wait_for(fd, 'NATIVE_OK')
                assert len(mixed_calls) == 6 and mixed_calls[-1] == 'native'
                assert (workspace / 'edited.txt').read_text() == 'edited'
                account.check_unchanged()
                print('PASS external-last resume asked before sharing and recovered after declining')
                for label in ('command-model', 'other', 'auto'):
                    terminal.read(fd, .6)
                    pick(label)
                    submit(fd, 'CHECK_' + label)
                    wait_for(fd, 'OMB_OK')
                    # The terminal can repaint an earlier OMB_OK while
                    # the newly selected request is still in flight.
                    for _ in range(50):
                        if mixed_calls[-1] == label:
                            break
                        terminal.read(fd, .1)
                    assert mixed_calls[-1] == label, (label, mixed_calls)
                assert len(mixed_calls) == 9
                for label in custom_labels:
                    terminal.read(fd, .6)
                    pick(label)
                    submit(fd, 'CHECK_' + label)
                    wait_for(fd, 'OMB_OK')
                    for _ in range(50):
                        if mixed_calls[-1] == label:
                            break
                        terminal.read(fd, .1)
                    assert mixed_calls[-1] == label, (label, mixed_calls)
                if custom_labels:
                    print('PASS custom endpoint selection and streamed turns in the pinned Codex picker')
                assert (workspace / 'patched.txt').read_text().strip() == 'patch-ok'
                print('PASS all four external mock providers and ChatGPT in the packaged picker')
                terminal.read(fd, .6)
                submit(fd, '!omb providers')
                wait_for(fd, 'OpenModelBridge', 'CheaperInference', 'Close')
                def choose(index):
                    for _ in range(index):
                        os.write(fd, b'\x1b[B')
                        terminal.read(fd, .1)
                    os.write(fd, b'\r')
                choose(1)
                wait_for(fd, 'Disable', 'Disconnect')
                choose(3)
                wait_for(fd, 'ClaudeCodeandCodex', 'Cancel', 'Confirm')
                choose(1)
                wait_for(fd, 'CheaperInferenceisdisabled')
                choose(0)
                terminal.read(fd, .6)
                assert len(mixed_calls) == 9 + len(custom_labels)
                print('PASS shared provider disabled after an explicit local confirmation')
                submit(fd, '/exit')
                assert os.waitpid(pid, 0)[1] == 0
                pid = None
        finally:
            if pid:
                terminal.stop(pid, fd)
            elif fd is not None:
                os.close(fd)


def orphaned_resume():
    # Keep the controlling terminal alive when only the Node launcher dies.
    # The subreaper waits for its orphaned session before closing the PTY.
    supervisor = """
import ctypes, os, subprocess
assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0
child = subprocess.Popen(['codex', 'resume', '--last'])
assert child.wait() == -9
while True:
    try: os.wait()
    except ChildProcessError: break
"""
    pid, fd = terminal.start('python3', '-c', supervisor)
    try:
        wait_for(fd, 'Codex')
        time.sleep(.6)
        # Codex's namespace check can leave an exited bwrap child for
        # this synthetic subreaper. Never ignore an extra live process.
        children = Path(f'/proc/{pid}/task/{pid}/children').read_text().split()
        child, = [c for c in children if Path(f'/proc/{c}/stat').read_text().split()[1:3] != ['(bwrap)', 'Z']]
        assert Path(f'/proc/{child}/exe').resolve().name == 'node'
        os.kill(int(child), 9)
        time.sleep(.3)
        import fcntl
        app = Path.home() / '.local/share/openmodelbridge'
        saved = json.loads(next(app.glob('codex-last-*.json')).read_text())
        for name in ['sessions', 'codex-' + saved['id']]:
            with (app / (name + '.lock')).open() as lock:
                try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError: continue
                raise AssertionError('launcher death released ' + name.split('-')[0])
        print('PASS orphaned Codex terminal retained maintenance and resume locks')
        return pid, fd
    except BaseException:
        terminal.stop(pid, fd)
        raise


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
                        'OpenModelBridge', 'Select', 'first', 'second', 'other', 'Unable', 'login',
                        'provider', 'patch', 'approve', 'allow', 'queued', 'working', 'tokens', 'Close', '42',
                        'proceed', 'turn', 'cancel') if tag.lower() in screen.lower()]))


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
        if code == b'ci' and key == b'fixture-1':
            wait_for(fd, 'passphrase(hidden)')
            os.write(fd, b'isolated fixture phrase\r')
            wait_for(fd, 'Confirmpassphrase(hidden)')
            os.write(fd, b'isolated fixture phrase\r')
        wait_for(fd, 'APIkey(hidden)')
        assert not termios.tcgetattr(fd)[3] & termios.ECHO
        os.write(fd, key + b'\r')
        if code == b'rp':
            wait_for(fd, 'RouterPlusconnected')
        elif code == b'cc':
            wait_for(fd, 'CommandCodekeyconfigured')
        elif code == b'fw':
            wait_for(fd, 'FireworksNexusconnected')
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
