"""Pinned Codex app-server and real lab gateway, on isolated loopback only."""
from contextlib import closing, contextmanager
import http.client
import json
import os
import signal
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from codex_fixed import FixedProbe, ROUTE
from protected_client import ProtectedClient
import terminal

assert os.getuid() and [n for _, n in socket.if_nameindex()] == ['lo']
home = Path.home()
lab = Path(__file__).parent
mode = sys.argv[1] if len(sys.argv) > 1 else 'resume'
mixed = mode in ('confined-fork', 'confined-repeat')
confined = mode == 'confined' or mixed
profile = home / '.local/share' / ('openmodelbridge-codex-native' if mixed else 'openmodelbridge-codex')
profile.mkdir(parents=True, mode=0o700)
os.environ['CODEX_HOME'] = str(profile)
runtime = home / '.local/share/openmodelbridge'
runtime.mkdir(mode=0o700)
calls = []
ports = [19010, 19001, 19002, 19006, 19007]
native, external = 'gpt-5.4', 'omb/ci/vendor/shared'
ordered_history = mode in ('fork', 'fork-tui', 'fork-auth', 'paired') or mixed
assert ordered_history or mode in ('resume', 'fixed-rpc', 'fixed-tui', 'picker', 'external', 'tools', 'confined')
account = None
if mode in ('fork-auth', 'paired') or mixed:
    from codex_auth import AccountFixture
    native = 'lab-native-a'
    account = AccountFixture(profile)
    os.environ['SSL_CERT_FILE'] = str(runtime / 'workspace.crt')
    os.environ['CODEX_CA_CERTIFICATE'] = os.environ['SSL_CERT_FILE']
native_models = [native, 'lab-native-b'] if account else [native]
fork_route = [*ROUTE, 0] if account else ROUTE
if mode == 'paired':
    fork_route = [0, 1, 0, 1, 0]
if mode == 'confined-repeat':
    fork_route.extend([1, 0])
fork_failed = threading.Event()
external_only = mode in ('external', 'tools', 'confined')
fixed = None


def bridge(op=None, payload=None, thread_id=None, auth=None, expected=200, sink=None, **fields):
    name = 'control' if op else 'client'
    with closing(ProtectedClient(runtime, name)) as conn:
        if op:
            conn.request('POST', '/control', json.dumps(dict(Op=op, **fields)))
        else:
            assert thread_id
            headers = {'Thread-Id': thread_id}
            if auth:
                headers['Authorization'] = auth
            conn.request('POST', '/v1/responses', json.dumps(payload), headers)
        res = conn.getresponse()
        assert res.status == expected, (op, res.status)
        if sink:
            assert not op and res.getheader('Content-Type') == 'text/event-stream'
            sink.send_response(200)
            sink.send_header('Content-Type', 'text/event-stream')
            sink.end_headers()
            while chunk := res.read1(16384):
                sink.wfile.write(chunk)
            return
        return json.loads(res.read()) if op else res.read()


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if account:
            try:
                account.verify(self.server.server_port, self.headers, self.path)
            except AssertionError:
                fork_failed.set()
                self.send_error(403)
                return
            if self.server.server_port == 19012:
                return account.workspace(self)
            if self.server.server_port == 19010:
                if self.headers.get('Upgrade') == 'websocket':
                    self.send_error(426)
                    return
                self.send_error(404)
                return
        if external_only and ('default-profile-only' in str(self.headers) or self.server.server_port == 19010):
            fixed.failed.set()
            self.send_error(403)
            return
        row = dict(id='vendor/shared', type='text', features=['tool-use'],
                   supported_endpoints=['/v1/messages'])
        if self.server.server_port == 19006:
            row['type'] = 'model'
        if self.server.server_port == 19007:
            row = dict(name='auto')
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(dict(data=[row])).encode())

    def do_POST(self):
        try:
            self.post()
        except Exception as error:
            if ordered_history:
                fork_failed.set()
            elif fixed is None:
                raise
            else:
                fixed.failed.set()
            trace = error.__traceback__
            while trace.tb_next:
                trace = trace.tb_next
            print('rejected mock request on port', self.server.server_port,
                  type(error).__name__, trace.tb_frame.f_code.co_name, trace.tb_lineno)
            self.send_error(400)

    def post(self):
        port = self.server.server_port
        if confined and port == 19011:
            raise AssertionError('escaped private transport')
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        if account:
            account.verify(port, self.headers, self.path, raw)
            if port == 19012:
                return account.workspace(self)
            assert 'content-encoding' not in self.headers
        body = json.loads(raw)
        assert 'DENIED_MARKER' not in str(body)
        if ordered_history and port in (19010, 19011):
            if not account or port == 19011:
                assert all(h not in self.headers for h in ('authorization', 'x-api-key', 'chatgpt-account-id'))
            if (not body.get('tools') and
                    body.get('text', {}).get('format', {}).get('schema', {}).get('required') == ['title']):
                self.send_error(403)
                return
            assert (port == 19010) == (body['model'] in native_models)
        if external_only:
            assert port != 19010 and 'default-profile-only' not in str(self.headers) + str(body)
        if port == 19011:
            assert self.path == '/v1/responses'
            if fixed:
                if not fixed.relay(self, body):
                    self.send_error(403)
            else:
                assert 'authorization' not in self.headers
                assert self.headers.get_all('thread-id') == [thread]
                bridge(payload=body, thread_id=thread, sink=self)
            return
        slot = ports.index(port)
        expected = 'synthetic-only' if not slot else 'fixture-' + str(slot)
        if ordered_history and not slot:
            assert self.path == '/v1/responses'
            if not account:
                assert 'authorization' not in self.headers and 'x-api-key' not in self.headers
            if mode in ('fork', 'paired') or calls:
                assert self.headers.get_all('thread-id') == [thread]
            assert body['model'] == (native_models[-1] if len(calls) == len(ROUTE) - 1 else native)
        elif slot in [1, 3]:
            assert self.headers.get_all('x-api-key') == [expected] and 'authorization' not in self.headers
        else:
            assert self.headers.get_all('authorization') == ['Bearer ' + expected] and 'x-api-key' not in self.headers
        if fixed and not slot:
            assert self.path == '/v1/responses' and 'thread-id' not in self.headers
        if slot:
            assert self.path.endswith('/v1/messages') and body['stream']
            assert 'FIRST_MARKER' in str(body) and 'client_metadata' not in body
            if slot > 1:
                assert 'MOCK_OK' in str(body['messages']) and 'NEXT_MARKER' in str(body['messages'])
            assert body['model'] == ('auto' if slot == 4 else 'vendor/shared')
            assert any(t['name'] == 'exec_command' for t in body['tools'])
        reply = fixed.observe(slot, self.headers, body) if fixed else 'MOCK_OK'
        if ordered_history:
            assert slot == fork_route[len(calls)]
            messages = body['messages' if slot else 'input']
            actual = [(m['role'], c['text']) for m in messages for c in m.get('content', [])
                      if c.get('text', '').startswith(('FIRST_MARKER', 'NEXT_MARKER_', 'MOCK_OK_'))]
            i = len(calls)
            expected = [('user', 'FIRST_MARKER')]
            for j in range(i):
                expected.extend([('assistant', f'MOCK_OK_{j}'), ('user', f'NEXT_MARKER_{j+1}')])
            assert actual == expected
            reply = f'MOCK_OK_{i}'
        calls.append(slot)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def event(name, **fields):
            row = json.dumps(dict(type=name, **fields))
            self.wfile.write(('data: ' + row + '\n\n').encode())

        if slot:
            event('message_start', message=dict(usage=dict(input_tokens=20)))
            if reply is None:
                from codex_tools import send_tool
                send_tool(event)
                return
            event('content_block_start', index=0, content_block=dict(type='text', text=''))
            if fixed and fixed.tool and not fixed.tool.text_seen.is_set():
                # The TUI must display the first paragraph while the mock is
                # still waiting to send the second one and the stop events.
                event('content_block_delta', index=0, delta=dict(type='text_delta', text='MOCK_OK_0\n\n'))
                assert fixed.tool.text_seen.wait(4)
                print('terminal displayed text before stream completion')
                reply = 'STREAM_END'
            event('content_block_delta', index=0, delta=dict(type='text_delta', text=reply))
            event('content_block_stop', index=0)
            event('message_delta', delta=dict(stop_reason='end_turn'), usage=dict(output_tokens=3))
            event('message_stop')
            return
        rid = 'resp_native_' + str(len(calls))
        event('response.created', response=dict(id=rid))
        item = dict(type='message', id='msg_native_' + str(len(calls)), role='assistant', phase='final_answer',
                    content=[dict(type='output_text', text=reply)])
        event('response.output_item.added', output_index=0, item={**item, 'content': []})
        event('response.output_text.delta', output_index=0, content_index=0, delta=reply)
        event('response.output_item.done', output_index=0, item=item)
        event('response.completed', response=dict(id=rid, status='completed', output=[item]))


if external_only:
    default_auth = home / '.codex/auth.json'
    default_auth.parent.mkdir(mode=0o700)
    sentinel = json.dumps({'OPENAI_API_KEY': 'default-profile-only'})
    default_auth.write_text(sentinel)
elif not ordered_history:
    (profile / 'auth.json').write_text(json.dumps({'OPENAI_API_KEY': 'synthetic-only'}))
(profile / 'config.toml').write_text('''
openai_base_url = "http://127.0.0.1:19010/v1"
check_for_update_on_startup = false
web_search = "disabled"
[model_providers.omb]
name = "OpenModelBridge"
base_url = "http://127.0.0.1:19011/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
''')


class ProviderMismatch(Exception):
    pass


def rpc(proc, method, **params):
    proc.stdin.write(json.dumps(dict(id=1, method=method, params=params)) + '\n')
    proc.stdin.flush()
    for line in proc.stdout:
        msg = json.loads(line)
        if 'error' in msg:
            if method == 'thread/fork':
                print('fork rejected', msg['error']['code'],
                      'provider restriction', 'provider' in msg['error']['message'].lower())
            if (method == 'thread/resume' and msg['error']['code'] == -32600 and
                    "Cannot change this thread's model provider" in msg['error']['message']):
                raise ProviderMismatch()
            raise RuntimeError((method, msg['error']['code']))
        if msg.get('id') == 1:
            return msg['result']
    raise RuntimeError('app-server closed')


@contextmanager
def app_server(profile_dir=None):
    with subprocess.Popen(['codex', 'app-server'], text=True, stdin=subprocess.PIPE,
                          env=dict(os.environ, CODEX_HOME=str(profile_dir or profile)),
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True) as proc:
        try:
            rpc(proc, 'initialize', clientInfo=dict(name='omb_qa', version='1.0'))
            proc.stdin.write('{"method":"initialized"}\n')
            proc.stdin.flush()
            yield proc
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=2)


def turn(proc, tid, marker, expected, **options):
    started = rpc(proc, 'turn/start', threadId=tid, input=[dict(type='text', text=marker)], **options)
    answer = ''
    for line in proc.stdout:
        msg = json.loads(line)
        if msg.get('method') == 'item/agentMessage/delta':
            assert msg['params']['threadId'] == tid and msg['params']['turnId'] == started['turn']['id']
            answer += msg['params']['delta']
        if msg.get('method') == 'turn/completed':
            result = msg['params']['turn']
            assert msg['params']['threadId'] == tid and result['id'] == started['turn']['id']
            print('turn', result['status'], 'received text', answer == expected)
            assert result['status'] == 'completed' and answer == expected
            return answer
    raise RuntimeError('missing completion')


def run(target, model, marker, tid=None, previous=None):
    global thread
    with app_server() as proc:
        result = rpc(proc, 'thread/resume' if tid else 'thread/start', modelProvider=target,
                     model=model, approvalPolicy='never', sandbox='read-only',
                     **({'threadId': tid} if tid else {}))
        print('active', result['modelProvider'], result['model'])
        thread = result['thread']['id']
        assert (not tid or tid == thread) and result['modelProvider'] == target
        if target == 'omb':
            if not tid:
                bridge('codex-start', Source='startup', Session=thread, Model=model)
            else:
                assert previous
                for op in ('codex-prepare', 'codex-selection'):
                    bridge(op, Session=thread, From=previous, Model=model, Requested=model, Source='terminal')
        turn(proc, thread, marker, 'MOCK_OK')
        return thread


def fork_probe(models):
    global thread
    ids = set()
    with app_server() as proc:
        for i, model in enumerate([native, *models, native]):
            if i in (0, 1, 5):
                target = 'openai' if model == native else 'omb'
                if i == 5:
                    bridge('codex-leave', Source='terminal', Session=thread, From=models[-1])
                result = rpc(proc, 'thread/fork' if i else 'thread/start', modelProvider=target,
                             model=model, approvalPolicy='never', sandbox='read-only',
                             **({'threadId': thread} if i else {}))
                child = result['thread']
                assert result['modelProvider'] == child['modelProvider'] == target and result['model'] == model
                assert child['id'] not in ids and (not i or child['forkedFromId'] == thread)
                thread = child['id']
                ids.add(thread)
                if target == 'omb':
                    bridge('codex-start', Source='startup', Session=thread, Model=model)
            else:
                for op in ('codex-prepare', 'codex-selection'):
                    bridge(op, Session=thread, From=models[i-2], Model=model, Requested=model, Source='terminal')
            assert len(calls) == i
            turn(proc, thread, f'NEXT_MARKER_{i}' if i else 'FIRST_MARKER', f'MOCK_OK_{i}', model=model)


def paired_probe():
    """Keep two provider-bound threads and transfer each completed text pair once."""
    from codex_fixed import configure
    global thread
    companion = profile.parent / 'companion'
    companion.mkdir(mode=0o700)
    for folder, model in ((profile, native), (companion, external)):
        configure(folder, [model], 0, 'features.enable_request_compression = false',
                  selected=0, native_provider='openai')
    with app_server() as direct, app_server(companion) as other:
        servers = [direct, other]
        ids = []
        for proc, model, provider in ((direct, native, 'openai'), (other, external, 'omb')):
            result = rpc(proc, 'thread/start', modelProvider=provider, model=model,
                         approvalPolicy='never', sandbox='read-only', ephemeral=proc is direct)
            assert result['modelProvider'] == provider and result['model'] == model
            ids.append(result['thread']['id'])
        assert ids[0] != ids[1] and not calls
        bridge('codex-start', Source='startup', Session=ids[1], Model=external)
        for i, slot in enumerate(fork_route):
            thread = ids[slot]
            user = f'NEXT_MARKER_{i}' if i else 'FIRST_MARKER'
            answer = turn(servers[slot], thread, user, f'MOCK_OK_{i}')
            if i + 1 < len(fork_route):
                dst = fork_route[i+1]
                rpc(servers[dst], 'thread/inject_items', threadId=ids[dst], items=[
                    dict(type='message', role='user', content=[dict(type='input_text', text=user)]),
                    dict(type='message', role='assistant', content=[dict(type='output_text', text=answer)]),
                ])
            assert calls == fork_route[:i+1]
        bridge('codex-leave', Source='terminal', Session=ids[1], From=external)
        assert not (companion / 'auth.json').exists()
        print('PASS two stable thread IDs, five ordered turns, four text transfers')


def check():
    global fixed
    for _ in range(60):
        try:
            bridge('status')
            break
        except (ConnectionError, http.client.RemoteDisconnected):
            time.sleep(.05)
    if confined:
        from codex_omb import connect, disconnect
        connect(lab, runtime, bridge)
        assert not calls
        snapshot = bridge('status')
    else:
        for slot in range(1, 5):
            pid, fd = terminal.start(str(lab / 'gateway'), str(runtime), '--connect', str(slot))
            try:
                prompts = ['passphrase (hidden)', 'Confirm passphrase'] if slot == 1 else []
                for label in prompts + ['API key (hidden)']:
                    assert label in terminal.read(fd, 1)
                    reply = f'fixture-{slot}' if label.startswith('API') else 'isolated fixture phrase'
                    os.write(fd, reply.encode() + b'\r')
                assert os.waitpid(pid, 0)[1] == 0
            finally:
                os.close(fd)
        snapshot = bridge('status')
    script = """
import { codexVersion, codexModels, codexWorkspacePolicy } from './codex.js'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
codexVersion(execFileSync('codex', ['--version'], {encoding:'utf8'}).trim())
console.log(JSON.stringify({ rows: codexModels(JSON.parse(readFileSync(0,'utf8'))),
  policy: process.argv[1] ? codexWorkspacePolicy(process.argv[1]) : '' }))
"""
    binary = []
    if mode in ('picker', 'fork-tui', 'fork-auth') or mixed or external_only:
        binary = list((lab / 'node_modules/@openai/codex-linux-x64/vendor').glob('*/bin/codex'))
        assert len(binary) == 1 and binary[0].is_file()
    catalog = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script, *binary],
                                                cwd=lab, input=json.dumps(snapshot).encode()))
    models = [m['model'] for m in catalog['rows']]
    assert models == [external, 'omb/cc/vendor/shared', 'omb/rp/vendor/shared', 'omb/fw/auto']
    if ordered_history:
        if mode == 'paired':
            paired_probe()
        elif mode == 'fork':
            fork_probe(models)
        else:
            from codex_fork import run_picker
            def activate(tid):
                global thread
                if confined:
                    account.check_conversation_index()
                thread = tid
            run_picker(profile, native_models, models, catalog['policy'], str(binary[0]),
                       app_server, rpc, activate, bridge, calls, fork_failed, 'openai' if account else 'labnative',
                       confined, mode == 'confined-repeat')
        if confined:
            disconnect(runtime, bridge)
        assert not fork_failed.is_set() and calls == fork_route
        if account:
            account.check_unchanged()
            print('synthetic ChatGPT profile unchanged, native credentials isolated')
        else:
            assert not (profile / 'auth.json').exists()
        print('PASS', mode, calls)
        return
    if mode != 'resume':
        fixed = FixedProbe(profile, [native, *models], bridge, external_only, catalog['policy'])
        if mode in ('tools', 'confined'):
            from codex_tools import ToolProbe
            fixed.tool = ToolProbe(runtime, profile)
            fixed.confined = mode == 'confined'
        if mode == 'fixed-rpc':
            with app_server() as proc:
                fixed.run_rpc(proc, rpc, turn)
        else:
            fixed.run_tui(mode == 'picker' or external_only)
        fixed.check_revocation()
        expected = fixed.route
        if fixed.tool:
            assert fixed.tool.complete
            expected = [fixed.first, *expected]
        if mode == 'confined':
            disconnect(runtime, bridge)
            fixed.check_denied(1)
        assert not fixed.failed.is_set() and calls == expected
        if external_only:
            assert not (profile / 'auth.json').exists() and default_auth.read_text() == sentinel
            print('independent profile ran without OpenAI credentials')
        else:
            assert not (home / '.codex/auth.json').exists()
        print('PASS', mode, 'single thread, visible history and synthetic credentials', calls)
        return
    first = run('openai', native, 'NATIVE_MARKER')
    try:
        run('omb', external, 'NEVER_SEND', first)
    except ProviderMismatch:
        print('confirmed native cross-provider resume rejection')
    else:
        raise AssertionError('reassess cross-provider support')
    assert calls == [0]
    second = run('omb', external, 'FIRST_MARKER')
    for prev, model in zip(models, models[1:]):
        run('omb', model, 'NEXT_MARKER', second, prev)
    assert calls == [0, 1, 2, 3, 4]
    bridge('disable', Slot=4)
    assert not bridge('status')['Available'][4]
    bridge('enable', Slot=4)
    assert bridge('status')['Available'][4]
    bridge('disconnect', Slot=4)
    assert not bridge('status')['Available'][4]
    assert calls == [0, 1, 2, 3, 4]
    assert not (home / '.codex/auth.json').exists()
    print('PASS: external thread continuity, independent credentials and routing', calls)


for name in ['workspace'] if account else []:
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
                    '-nodes', '-days', '1', '-subj', '/CN=' + name, '-addext', 'subjectAltName=IP:127.0.0.1',
                    *(['-addext', 'basicConstraints=critical,CA:FALSE'] if name == 'workspace' else []),
                    '-keyout', name + '.key', '-out', name + '.crt'], check=True, cwd=runtime, stderr=subprocess.DEVNULL)
(runtime / 'state.json').write_text('{"Sessions":{}}')
(runtime / 'dist').mkdir()
shutil.copy2(lab / 'protected', runtime / 'dist/protected')
for port in [19011, *ports, *([19012] if account else [])]:
    server = ThreadingHTTPServer(('127.0.0.1', port), Mock)
    if port == 19012:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(runtime / 'workspace.crt', runtime / 'workspace.key')
        server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
with subprocess.Popen([lab / 'gateway', runtime]) as gateway:
    try:
        check()
    finally:
        gateway.terminate()
