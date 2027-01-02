# Appended to the isolated package fixture. Only the local mock receives requests.
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import statistics
import threading
import time
from protected_client import ProtectedClient

key = 'synthetic-only-benchmark'
model = 'omb/custom1/fixture'
seen = []

class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        assert self.path == '/v1/chat/completions' and body['model'] == 'fixture'
        assert self.headers.get_all('Authorization') == ['Bearer ' + key]
        assert 'X-Api-Key' not in self.headers
        seen.append(body['stream'])
        if body['stream']:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            for index in range(8):
                if index:
                    time.sleep(.01)
                choice = dict(index=0, delta=dict(content='synthetic response'),
                              finish_reason='stop' if index == 7 else None)
                chunk = json.dumps(dict(id='chatcmpl-fixture', choices=[choice]))
                self.wfile.write(('data: ' + chunk + '\n\n').encode())
                self.wfile.flush()
            self.wfile.write(b'data: [DONE]\n\n')
            return
        data = json.dumps(dict(id='chatcmpl-fixture', choices=[
            dict(index=0, message=dict(role='assistant', content='synthetic response'), finish_reason='stop')
        ], usage=dict(prompt_tokens=5, completion_tokens=3))).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

def control(op, **fields):
    with closing(ProtectedClient(app, 'control')) as conn:
        conn.request('POST', '/control', json.dumps(dict(Op=op, **fields)))
        reply = conn.getresponse()
        assert reply.status == 200
        return json.load(reply)

def connect():
    pid, fd = terminal.start('omb')
    try:
        for label, answer in [('Provider number', 'custom'), ('Provider name', 'Synthetic'),
                              ('Base URL', 'http://127.0.0.1:19121/v1'), ('manual model IDs', 'm'),
                              ('without an API key', 'n'), ('passphrase (hidden)', 'synthetic benchmark phrase'),
                              ('Confirm passphrase', 'synthetic benchmark phrase'), ('API key (hidden)', key),
                              ('Model IDs from your provider', 'fixture')]:
            screen = ''
            for _ in range(60):
                screen += terminal.read(fd, .15)
                if label in screen:
                    break
            assert label in screen and key not in screen
            os.write(fd, answer.encode() + b'\r')
        assert '1 models in /model.' in terminal.read(fd, 2)
    finally:
        terminal.stop(pid, fd)

def measure(stream):
    with closing(ProtectedClient(app)) as conn:
        started = time.perf_counter_ns()
        conn.request('POST', '/v1/messages', json.dumps(dict(
            model=model, messages=[dict(role='user', content='synthetic request')], max_tokens=10, stream=stream)),
            {'X-Claude-Code-Session-Id': 'synthetic-session', 'Content-Type': 'application/json',
             'Connection': 'close', 'Anthropic-Version': '2023-06-01'})
        res = conn.getresponse()
        assert res.status == 200
        first = res.read(1)
        first_ms = (time.perf_counter_ns() - started) / 1e6
        body = first + res.read()
        total_ms = (time.perf_counter_ns() - started) / 1e6
        if stream:
            assert body.count(b'event: content_block_delta') == 8 and b'event: message_stop' in body
            assert first_ms < total_ms
        else:
            assert json.loads(body)['content'][0]['text'] == 'synthetic response'
        return first_ms, total_ms

server = ThreadingHTTPServer(('127.0.0.1', 19121), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()
gateway_pid = None
try:
    setup()
    gateway_pid = control('status')['PID']
    connect()
    control('start', Session='synthetic-session', Source='startup', Model=model)
    for _ in range(5):
        measure(False)
    for streaming, count in [(False, 40), (True, 15)]:
        first, total = zip(*(measure(streaming) for _ in range(count)))
        print('streaming' if streaming else 'nonstreaming', 'samples', count,
              'median first byte ms', round(statistics.median(first), 3),
              'p95 first byte ms', round(sorted(first)[(95 * count - 1) // 100], 3),
              'median total ms', round(statistics.median(total), 3))
    assert seen == [False] * 45 + [True] * 15
finally:
    server.shutdown()
    if gateway_pid:
        os.kill(gateway_pid, 15)
