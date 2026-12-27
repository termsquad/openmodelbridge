"""Loopback-only probe of model changes within a single Codex provider."""
import json
import os
from pathlib import Path
import random
import signal
import socket
import struct
import subprocess
import threading
import time
import uuid

import terminal


LABELS = ['LabGPT', 'LabCI', 'LabCC', 'LabRP', 'LabFW']
ROUTE = [0, 1, 2, 3, 4, 0]


def configure(profile, models, first, policy, selected=None, native_provider='labnative', labels=LABELS):
    rows = []
    for i, slug in enumerate(models):
        if i < first:
            continue
        rows.append(dict(
            slug=slug, display_name=labels[i], priority=i, description='Loopback mock',
            visibility='list', supported_in_api=True, shell_type='unified_exec',
            base_instructions='Respond with text only.', input_modalities=['text'],
            default_reasoning_level='medium', supported_reasoning_levels=[
                dict(effort='medium', description='Lab default')],
            support_verbosity=False, supports_reasoning_summary_parameter=False,
            truncation_policy=dict(mode='tokens', limit=10000), experimental_supported_tools=[]))
    catalog = profile / 'models.json'
    catalog.write_text(json.dumps(dict(models=rows)))
    (profile / 'config.toml').write_text(f'''
model_provider = "{native_provider if selected is not None and not models[selected].startswith('omb/') else 'omb'}"
model = "{models[first if selected is None else selected]}"
model_catalog_json = {json.dumps(str(catalog))}
openai_base_url = "http://127.0.0.1:{19010 if native_provider == 'openai' else 19012}/v1"
chatgpt_base_url = "https://127.0.0.1:19012/backend-api"
check_for_update_on_startup = false
web_search = "disabled"
{policy}
[projects.{json.dumps(str(Path.cwd()))}]
trust_level = "trusted"
[model_providers.omb]
name = "OpenModelBridge"
base_url = "http://127.0.0.1:19011/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = {str(first == 0 and selected is None).lower()}
request_max_retries = 0
stream_max_retries = 0
{NATIVE_MOCK if selected is not None and native_provider == 'labnative' else ''}
''')


# The interactive OpenAI provider requires sign-in. Exercise two separate
# provider identities on loopback without signing in or emulating a login.
NATIVE_MOCK = '''
[model_providers.labnative]
name = "Native mock"
base_url = "http://127.0.0.1:19010/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
'''


class FixedProbe:
    def __init__(self, profile, models, bridge, external_only=False, policy=''):
        self.first = 1 if external_only else 0
        configure(profile, models, self.first, policy)
        self.profile = profile
        self.models = models
        self.bridge = bridge
        self.thread = None
        self.enrolled = threading.Event()
        self.failed = threading.Event()
        self.lock = threading.Lock()
        self.armed = False
        self.history = []
        self.tui = False
        self.remote = False
        self.confined = False
        self.route = ROUTE
        self.tool = None
        self.blocked_titles = 0

    def enroll(self, thread):
        assert thread and not self.enrolled.is_set()
        self.bridge('codex-start', Source='startup', Session=thread, Model=self.models[0])
        self.thread = thread
        self.enrolled.set()

    def prepare(self, index):
        slot = self.route[index]
        model = self.models[slot]
        assert not self.failed.is_set() and len(self.history) == index * 2
        print('selecting', LABELS[slot], 'for turn', index + 1)
        if index and not self.remote:
            for op in ('codex-prepare', 'codex-selection'):
                self.bridge(op, Session=self.thread, From=self.models[ROUTE[index - 1]],
                            Model=model, Requested=model, Source='terminal')
        with self.lock:
            self.slot = slot
            self.marker = 'FIRST_MARKER' if not index else f'NEXT_MARKER_{index}'
            self.reply = f'MOCK_OK_{index}'
            if self.tool and index == 0:
                self.reply += '\n\nSTREAM_END'
            self.armed = True
        return model

    def relay(self, sink, body):
        # Consume exactly one prearranged request. No grant is issued here.
        headers = sink.headers
        assert self.enrolled.wait(5)
        with self.lock:
            # The TUI requests a structured title on a temporary thread.
            # Refuse it before it can consume a user turn or reach a mock.
            ids = headers.get_all('thread-id')
            if self.first:
                assert 'authorization' not in headers and 'chatgpt-account-id' not in headers
                assert body['model'] in self.models[1:]
            schema = body.get('text', {}).get('format', {}).get('schema', {})
            if (self.tui and not self.blocked_titles and ids and len(ids) == 1
                    and ids[0] and ids[0] != self.thread and not body.get('tools')
                    and schema.get('required') == ['title']):
                self.blocked_titles += 1
                print('blocked separate title request')
                return False
            assert self.armed and not self.failed.is_set()
            self.armed = False
            if not self.first:
                assert headers.get_all('authorization') == ['Bearer synthetic-only']
            assert 'x-api-key' not in headers and 'content-encoding' not in headers
            assert ids and len(ids) == 1 and ids[0]
            assert body['model'] == self.models[self.slot] and body['stream']
            assert not body.get('previous_response_id') and not body.get('store')
            assert self.marker in str(body['input'])
            assert ids == [self.thread]
            auth = headers['authorization'] if body['model'] == self.models[0] else None
        self.bridge(payload=body, thread_id=self.thread, auth=auth, sink=sink)
        return True

    def check_denied(self, slot):
        probe = dict(model=self.models[slot], stream=True, input=[
            dict(type='message', role='user', content=[dict(type='input_text', text='DENY')])])
        self.bridge(payload=probe, thread_id=self.thread, expected=403,
                    auth=None if slot else 'Bearer synthetic-only')

    def check_revocation(self):
        assert not self.armed and len(self.history) == len(self.route) * 2
        self.check_denied(self.route[-2])
        print('previous external route rejected after return')

    def observe(self, slot, headers, body):
        with self.lock:
            if self.confined:
                # The namespace relay bypasses the Python HTTP fixture.
                assert self.armed and headers.get('X-CI-Model-Lock') == ('1' if slot == 1 else None)
                self.armed = False
            assert not self.armed and slot == self.slot
            if slot:
                assert 'synthetic-only' not in str(headers) + str(body)
            else:
                assert body['model'] == self.models[0]
            for i in range(1, 5):
                if i != slot:
                    assert f'fixture-{i}' not in str(headers) + str(body)
            # Inspect the actual upstream payload, including translated Messages.
            messages = body['messages' if slot else 'input']
            expected = self.history + [('user', self.marker)]
            actual = [(m['role'], c['text']) for m in messages for c in m.get('content', [])
                      if c.get('text', '').startswith(('FIRST_MARKER', 'NEXT_MARKER_', 'MOCK_OK_'))]
            assert actual == expected
            if self.tool and not self.tool.observe(messages):
                self.armed = True
                return None
            self.history = expected + [('assistant', self.reply)]
            return self.reply

    def run_rpc(self, proc, rpc, turn):
        data = rpc(proc, 'model/list')['data']
        assert sorted((m['model'], m['displayName']) for m in data) == sorted(zip(self.models, LABELS))
        result = rpc(proc, 'thread/start', approvalPolicy='never', sandbox='read-only')
        assert result['modelProvider'] == 'omb' and result['model'] == self.models[0]
        self.enroll(result['thread']['id'])
        for i in range(len(ROUTE)):
            model = self.prepare(i)
            turn(proc, self.thread, self.marker, self.reply, **({'model': model} if i else {}))

    def run_tui(self, remote=False):
        self.remote = remote
        self.tui = True
        os.environ['TERM'] = 'xterm-256color'
        args = ['--no-alt-screen', '-a', 'never']
        if not remote:
            args.extend(['-s', 'read-only'])
        proxy = None
        binary = 'codex'
        if remote:
            lab = Path(__file__).parent
            binaries = [p for p in (lab / 'node_modules/@openai').rglob('codex') if p.is_file()]
            assert len(binaries) == 1
            binary = str(binaries[0])
            listener = socket.socket(socket.AF_UNIX)
            path = str(lab / 'picker.sock')
            listener.bind(path)
            listener.listen(1)
            listener.settimeout(8)
            args.extend(['--remote', 'unix://' + path])
            remaining = list(range(self.first + 1, 5))
            random.SystemRandom().shuffle(remaining)
            self.route = [self.first] * 3 + remaining + [self.first]
        pid, fd = terminal.start(binary, *args)

        def wait_for(stage, *tokens):
            screen = ''
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline and not self.failed.is_set():
                screen += ''.join(terminal.read(fd, .2).split())
                if all(token in screen for token in tokens):
                    return screen
            raise RuntimeError('missing terminal output during ' + stage)

        def submit(text):
            # Keep short commands out of the terminal paste detector.
            for char in text:
                os.write(fd, char.encode())
                time.sleep(.04)
            terminal.read(fd, .3)
            os.write(fd, b'\r')

        def menu_order():
            submit('/model')
            labels = LABELS[self.first:]
            menu = wait_for('picker', 'SelectModel', *labels).split('SelectModel', 1)[1]
            if self.first:
                assert 'LabGPT' not in menu
            return sorted(labels, key=menu.index)

        def pick(order, target):
            os.write(fd, str(order.index(LABELS[target]) + 1).encode())

        try:
            if remote:
                with listener, listener.accept()[0] as peer:
                    cred = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
                    assert struct.unpack('3i', cred)[:2] == (pid, os.getuid())
                    os.unlink(path)
                    proxy = subprocess.Popen(['node', lab / 'codex_picker.mjs', str(peer.fileno()), binary,
                                              self.models[self.first], *(['confined'] if self.confined else [])],
                                             pass_fds=(peer.fileno(),), start_new_session=True)
            wait_for('startup', 'Codex')
            terminal.read(fd, 1)
            for i, slot in enumerate(self.route):
                if i:
                    print('opening picker')
                    order = menu_order()
                    if remote and i == 1:
                        print('canceling picker')
                        os.write(fd, b'\x1b')
                    elif remote:
                        target = self.route[3] if i == 2 else slot
                        pick(order, target)
                        wait_for('consent', 'OpenModelBridge', 'Donotshare', 'Sharecontext')
                        self.check_denied(target)
                        if i == 2:
                            os.write(fd, b'\r')
                            terminal.read(fd, .6)
                            self.check_denied(target)
                            print('default refusal preserved the previous route')
                            submit('DENIED_MARKER')
                            wait_for('local refusal', 'OpenModelBridge', 'reselect')
                            print('unapproved turn stopped locally')
                            # The TUI restores the rejected draft to the composer.
                            terminal.read(fd, .5)
                            os.write(fd, b'\x05\x15')
                            terminal.read(fd, .3)
                            pick(menu_order(), self.first)
                        else:
                            os.write(fd, b'\x1b[B')
                            terminal.read(fd, .2)
                            os.write(fd, b'\r')
                    else:
                        pick(order, slot)
                    terminal.read(fd, .6)
                    if remote and i == 1:
                        for other in range(5):
                            if other != self.first:
                                self.check_denied(other)
                        print('all alternate routes rejected after cancellation')
                self.prepare(i)
                submit(self.marker)
                if not i:
                    # In this fresh guest the CLI creates one session file.
                    # Use its filename only, independently of the HTTP request.
                    deadline = time.monotonic() + 4
                    while time.monotonic() < deadline:
                        files = list((self.profile / 'sessions').rglob('rollout-*.jsonl'))
                        if files:
                            assert len(files) == 1
                            tid = str(uuid.UUID(files[0].stem[-36:]))
                            if remote:
                                # Independent assertion only. Admission belongs to the socket observer.
                                self.thread = tid
                                self.enrolled.set()
                            else:
                                self.enroll(tid)
                            break
                        time.sleep(.05)
                    assert self.enrolled.is_set()
                if self.tool and not i:
                    wait_for('first streamed text', 'MOCK_OK_0')
                    self.tool.text_seen.set()
                    wait_for('second streamed text', 'STREAM_END')
                else:
                    wait_for('reply', self.reply)
                terminal.read(fd, .4)
            if remote:
                assert proxy.poll() is None
        finally:
            terminal.stop(pid, fd)
            if proxy:
                try:
                    os.killpg(proxy.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                proxy.wait(timeout=3)
