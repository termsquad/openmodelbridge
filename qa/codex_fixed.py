"""Loopback-only probe of model changes within a single Codex provider."""
from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import threading
import time

import terminal


LABELS = ['LabGPT', 'LabCI', 'LabCC', 'LabRP', 'LabFW']
ROUTE = [0, 1, 2, 3, 4, 0]


def configure(profile, models):
    rows = []
    for i, slug in enumerate(models):
        rows.append(dict(
            slug=slug, display_name=LABELS[i], priority=i, description='Loopback mock',
            visibility='list', supported_in_api=True, shell_type='unified_exec',
            base_instructions='Respond with text only.', input_modalities=['text'],
            default_reasoning_level='medium', supported_reasoning_levels=[
                dict(effort='medium', description='Lab default')],
            support_verbosity=False, supports_reasoning_summary_parameter=False,
            truncation_policy=dict(mode='tokens', limit=10000), experimental_supported_tools=[]))
    catalog = profile / 'models.json'
    catalog.write_text(json.dumps(dict(models=rows)))
    (profile / 'config.toml').write_text(f'''
model_provider = "omb"
model = "{models[0]}"
model_catalog_json = {json.dumps(str(catalog))}
openai_base_url = "http://127.0.0.1:19012/v1"
check_for_update_on_startup = false
web_search = "disabled"
[projects.{json.dumps(str(Path.cwd()))}]
trust_level = "trusted"
[model_providers.omb]
name = "OpenModelBridge"
base_url = "http://127.0.0.1:19011/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = true
request_max_retries = 0
stream_max_retries = 0
''')


class FixedProbe:
    def __init__(self, profile, models, bridge):
        configure(profile, models)
        self.models = models
        self.bridge = bridge
        self.thread = None
        self.failed = threading.Event()
        self.lock = threading.Lock()
        self.armed = False
        self.history = []

    def prepare(self, index):
        slot = ROUTE[index]
        model = self.models[slot]
        assert not self.failed.is_set() and len(self.history) == index * 2
        print('selecting', LABELS[slot], 'for turn', index + 1)
        # The driver supplies explicit control actions. Only external turns
        # use the existing Go adapter and its external-only thread registry.
        if slot == 1:
            self.bridge('codex-start', Source='startup', Session=self.thread, Model=model)
        elif slot:
            for op in ('codex-prepare', 'codex-selection'):
                self.bridge(op, Session=self.thread, From=self.models[ROUTE[index - 1]],
                            Model=model, Requested=model, Source='terminal')
        with self.lock:
            self.slot = slot
            self.marker = 'FIRST_MARKER' if not index else f'NEXT_MARKER_{index}'
            self.reply = f'MOCK_OK_{index}'
            self.armed = True
        return model

    def relay(self, headers, body):
        # Consume exactly one prearranged request. No grant is issued here.
        with self.lock:
            assert self.armed and not self.failed.is_set()
            self.armed = False
            assert headers.get_all('authorization') == ['Bearer synthetic-only']
            assert 'x-api-key' not in headers and 'content-encoding' not in headers
            ids = headers.get_all('thread-id')
            assert ids and len(ids) == 1 and ids[0]
            assert body['model'] == self.models[self.slot] and body['stream']
            assert not body.get('previous_response_id') and not body.get('store')
            assert self.marker in str(body['input'])
            if self.thread is None:
                # The PTY has no thread/start result. Observe the first mock ID.
                assert not self.slot and not self.history
                self.thread = ids[0]
            assert ids == [self.thread]
        if self.slot:
            return self.bridge(payload=body, thread_id=self.thread)
        with closing(http.client.HTTPConnection('127.0.0.1', 19010, timeout=5)) as conn:
            conn.request('POST', '/v1/responses', json.dumps(body), {
                'Authorization': headers['authorization'], 'X-Lab-Relay': 'fixed'})
            res = conn.getresponse()
            assert res.status == 200
            return res.read()

    def observe(self, slot, headers, body):
        with self.lock:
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
            self.history = expected + [('assistant', self.reply)]
            return self.reply

    def run_rpc(self, proc, rpc, turn):
        data = rpc(proc, 'model/list')['data']
        assert sorted((m['model'], m['displayName']) for m in data) == sorted(zip(self.models, LABELS))
        result = rpc(proc, 'thread/start', approvalPolicy='never', sandbox='read-only')
        assert result['modelProvider'] == 'omb' and result['model'] == self.models[0]
        self.thread = result['thread']['id']
        assert self.thread
        for i in range(len(ROUTE)):
            model = self.prepare(i)
            turn(proc, self.thread, self.marker, self.reply, **({'model': model} if i else {}))

    def run_tui(self):
        os.environ['TERM'] = 'xterm-256color'
        pid, fd = terminal.start('codex', '--no-alt-screen', '-a', 'never', '-s', 'read-only')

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

        try:
            wait_for('startup', 'Codex')
            terminal.read(fd, 1)
            for i, slot in enumerate(ROUTE):
                if i:
                    submit('/model')
                    menu = wait_for('picker', 'SelectModel', *LABELS).split('SelectModel', 1)[1]
                    order = sorted(LABELS, key=menu.index)
                    os.write(fd, str(order.index(LABELS[slot]) + 1).encode())
                    terminal.read(fd, .6)
                self.prepare(i)
                submit(self.marker)
                wait_for('reply', self.reply)
                terminal.read(fd, .4)
        finally:
            terminal.stop(pid, fd)
