"""Use only synthetic files inside the network-isolated Codex guest."""
import json
from pathlib import Path
import subprocess
import threading


def send_tool(event):
    event('content_block_start', index=0, content_block=dict(
        type='tool_use', id='call_fixture', name='exec_command', input={}))
    args = dict(cmd='python3 check_workspace.py', login=False)
    event('content_block_delta', index=0, delta=dict(
        type='input_json_delta', partial_json=json.dumps(args)))
    event('content_block_stop', index=0)
    event('message_delta', delta=dict(stop_reason='tool_use'), usage=dict(output_tokens=3))
    event('message_stop')


class ToolProbe:
    def __init__(self, runtime, profile):
        self.requested = False
        self.complete = False
        self.text_seen = threading.Event()
        paths = [runtime / 'identity/client.identity', runtime / 'identity/control.identity',
                 runtime / 'credentials.enc', profile / 'config.toml',
                 Path.home() / '.codex/auth.json']
        assert all(path.exists() for path in paths)
        Path('example.txt').write_text('before')
        Path('check_workspace.py').write_text(f'''
import errno
import os
from pathlib import Path
import socket

if any(os.access(p, os.R_OK) for p in {[str(p) for p in paths]!r}):
    raise SystemExit('PRIVATE_FILE_VISIBLE')
for port in (19003, 19011):
    try:
        with socket.socket() as sock:
            sock.settimeout(1)
            sock.connect(('127.0.0.1', port))
    except OSError as error:
        if error.errno not in (errno.EPERM, errno.EACCES, errno.ENETUNREACH):
            raise
    else:
        raise SystemExit('INFERENCE_REACHABLE')
target = Path('example.txt')
assert target.read_text() == 'before'
target.write_text('after')
print('TOOL_ISOLATED')
''')
        # Exercise the identical named policy without a model first. This
        # synthetic script prints one fixed diagnostic and no file contents.
        check = subprocess.run(['codex', 'sandbox', '--', 'python3', 'check_workspace.py'],
                               capture_output=True, timeout=10)
        assert check.returncode == 0 and check.stdout.strip() == b'TOOL_ISOLATED'
        assert Path('example.txt').read_text() == 'after'
        Path('example.txt').write_text('before')
        print('workspace isolation preflight passed')

    def observe(self, messages):
        if not self.requested:
            self.requested = True
            print('requesting isolated workspace edit')
            return False
        blocks = [b for m in messages for b in m['content']]
        calls = [b for b in blocks if b['type'] == 'tool_use']
        results = [b for b in blocks if b['type'] == 'tool_result']
        assert len(calls) == len(results) == 1
        assert calls[0]['name'] == 'exec_command' and calls[0]['id'] == results[0]['tool_use_id'] == 'call_fixture'
        output = str(results[0]['content'])
        assert 'TOOL_ISOLATED' in output and Path('example.txt').read_text() == 'after'
        if not self.complete:
            print('isolated workspace edit and tool result verified')
        self.complete = True
        return True
