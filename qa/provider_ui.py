"""Only loaded by the network-isolated expanded package case."""
import json
import os
import termios

import terminal


def connect(mock, stack, app, menu, claude=False):
    class Chat(mock.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            assert self.path == '/v1/models'
            assert 'authorization' not in self.headers
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"data":[{"id":"local-model"},{"id":"blocked","tools":false}]}')

        def do_POST(self):
            assert self.path == '/v1/chat/completions'
            assert 'x-api-key' not in self.headers and 'chatgpt-account-id' not in self.headers
            body = json.loads(self.rfile.read(int(self.headers['content-length'])))
            model = body['model']
            assert model in mock.custom_labels
            if claude:
                assert 'CLAUDE_MARKER' in str(body['messages'])
                assert self.server.server_port == 19121
            else:
                assert body['stream']
                assert 'FIRST_MARKER' in str(body['messages']) and 'CHECK_' + model in str(body['messages'])
            if model == 'local-model':
                assert 'authorization' not in self.headers
            else:
                assert self.headers['authorization'] == 'Bearer fixture-local'
            mock.mixed_calls.append(model)
            self.send_response(200)
            if not body['stream']:
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(dict(id='chat-fixture', choices=[dict(index=0,
                    message=dict(role='assistant', content='OMB_OK'), finish_reason='stop')],
                    usage=dict(prompt_tokens=20, completion_tokens=2))).encode())
                return
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            chunk = dict(id='chat-fixture', choices=[dict(index=0, delta=dict(content='OMB_OK'), finish_reason='stop')],
                         usage=dict(prompt_tokens=20, completion_tokens=2))
            self.wfile.write(('data: ' + json.dumps(chunk) + '\n\ndata: [DONE]\n\n').encode())

    for port in (19121, 19122):
        server = stack.enter_context(mock.ThreadingHTTPServer(('127.0.0.1', port), Chat))
        mock.threading.Thread(target=server.serve_forever, daemon=True).start()

    def answer(steps, skip=False):
        pid, fd = terminal.start(str(menu))
        try:
            for prompt, value in steps:
                mock.wait_for(fd, prompt)
                if prompt == 'APIkey(hidden)':
                    assert not termios.tcgetattr(fd)[3] & termios.ECHO
                os.write(fd, value + b'\r')
            if not skip:
                mock.wait_for(fd, '1modelsin/model')
            assert os.waitpid(pid, 0)[1] == 0
            pid = None
        finally:
            if pid:
                terminal.stop(pid, fd)
            else:
                os.close(fd)

    answer([('Providernumberorname', b'mimo'),
            ('1.Singapore·2.China·3.Europe(Enterfor1)', b'3'),
            ('APIkey(hidden)', b'')], skip=True)
    print('PASS MiMo subscription region selector and skipped key')

    for index, port in enumerate((19121, 19122)):
        steps = [('Providernumberorname', b'custom'), ('Providername', b'Local'),
                 ('BaseURL', f'http://127.0.0.1:{port}/v1'.encode()),
                 ('discovermodels', b'm' if index else b''), ('withoutanAPIkey', b'n' if index else b'y')]
        if index:
            steps += [('APIkey(hidden)', b'fixture-local'), ('ModelIDs', b'manual-model')]
        else:
            steps += [('withoutauthentication', b'yes'), ('Modelnumbers', b'1')]
        answer(steps)
    state = (app / 'state.json').read_bytes()
    assert b'fixture-local' not in state and not mock.mixed_calls
    entries = json.loads(state)['Providers'][18:]
    assert [p['Code'] for p in entries] == ['custom1', 'custom2']
    assert [p['Models'] for p in entries] == [['local-model'], ['manual-model']]
    mock.custom_labels[:] = ['local-model', 'manual-model']
    print('PASS independent optional credentials and discovered and manual custom models')
