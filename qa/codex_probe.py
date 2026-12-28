"""A separate loopback build exercises the private prompt with synthetic data."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
import socket
import termios
import threading
import time

import terminal

assert os.getuid() and [n for _, n in socket.if_nameindex()] == ['lo']
calls = []


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        assert self.path.startswith('/v1/models?') and self.headers['x-api-key'] == 'fixture-1'
        calls.append('catalog')
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(dict(data=[dict(id='vendor/shared', type='text', features=['tool-use'],
                                                  supported_endpoints=['/v1/messages'])])).encode())

    def do_POST(self):
        assert self.path == '/v1/messages' and self.headers['x-api-key'] == 'fixture-1'
        assert self.headers['x-ci-model-lock'] == '1'
        assert json.loads(self.rfile.read(int(self.headers['content-length']))) == dict(
            model='vendor/shared', stream=True, max_tokens=64,
            messages=[dict(role='user', content='Reply with exactly OMB_OK')])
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


def run(mode, steps, expected):
    pid, fd = terminal.start('/bin/bash', 'scripts/codex-probe.sh', mode)
    deadline = time.monotonic() + 25
    try:
        for prompt, answer in [*steps, (expected, None)]:
            screen = ''
            while prompt not in screen and time.monotonic() < deadline:
                screen += terminal.read(fd, .1)
                assert 'fixture-' not in screen
                error = re.search(r'Check failed during ([a-z/ ]+)\.', screen)
                assert not error, 'probe failed during ' + error.group(1)
            assert prompt in screen, 'missing ' + prompt
            if prompt == 'API key (hidden)':
                assert not termios.tcgetattr(fd)[3] & termios.ECHO
            if answer is not None:
                os.write(fd, answer + b'\r')
        result = os.waitpid(pid, 0)
        pid = None
        assert result[1] == 0
        assert not Path.home().exists()
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


with ThreadingHTTPServer(('127.0.0.1', 19001), Provider) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    run('--check', [], 'PASS isolated Codex preflight')
    assert not calls
    print('preflight passed without credentials')
    base = [('type private', b'private'), ('API key (hidden)', b'fixture-1'), ('model number', b'1')]
    run('--run', [base[0], ('API key (hidden)', b'')], 'Canceled. No request sent.')
    assert not calls
    run('--run', [*base, ('[yes/no]', b'no')], 'Canceled. No inference sent.')
    assert calls == ['catalog']
    print('cancellation passed without inference')
    run('--run', [*base, ('[yes/no]', b'yes')], 'PASS Codex received')
    assert calls == ['catalog', 'catalog', 'inference']
    print('PASS one fixed request, matching answer, no retained home')
