"""Invalid, synthetic ChatGPT test data for the loopback-only CLI guest.

Follow Codex's app-server/tests/common/auth_fixtures.rs. Nothing here can
authorize an API call. Never read or import an existing account profile.
"""
import base64
from datetime import datetime, timezone
import json
import os
import socket
import ssl


class AccountFixture:
    def __init__(self, profile):
        assert [name for _, name in socket.if_nameindex()] == ['lo']
        assert os.environ['CODEX_HOME'] == str(profile)
        self.account = 'omb-account-fixture'
        self.access = 'omb-access-fixture'
        self.refresh = 'omb-refresh-fixture'
        self.email = 'fixture@example.invalid'
        claims = {'email': self.email, 'https://api.openai.com/auth': {
            'chatgpt_account_id': self.account,
            'chatgpt_user_id': 'omb-user-fixture',
            'chatgpt_plan_type': 'plus',
        }}
        payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b'=').decode()
        self.identity = 'e30.' + payload + '.dGVzdA'
        tokens = dict(access_token=self.access, refresh_token=self.refresh, id_token=self.identity,
                      account_id=self.account)
        self.data = json.dumps(dict(auth_mode='chatgpt', tokens=tokens,
                                    last_refresh=datetime.now(timezone.utc).isoformat()))
        self.file = profile / 'auth.json'
        with self.file.open('x') as out:
            os.fchmod(out.fileno(), 0o600)
            out.write(self.data)

    def verify(self, port, headers, path, body=b''):
        # Check before decoding, logging or forwarding any incoming request.
        wire = str(headers).encode() + path.encode() + body
        assert self.identity.encode() not in wire and self.refresh.encode() not in wire
        if port not in (19010, 19012):
            assert all(value.encode() not in wire for value in
                       (self.access, self.account, self.email, 'omb-user-fixture'))
            assert 'chatgpt-account-id' not in headers and 'x-inference-authorization' not in headers
        if port == 19011:
            assert 'authorization' not in headers and 'x-api-key' not in headers
        if port == 19010 and path == '/v1/responses':
            assert headers.get_all('authorization') == ['Bearer ' + self.access]
            assert headers.get_all('chatgpt-account-id') == [self.account]
            assert 'x-api-key' not in headers

    def check_unchanged(self):
        assert self.file.read_text() == self.data

    def check_conversation_index(self):
        # Synthetic guest only. Check for literal fixture values, without
        # interpreting, exporting or changing Codex's private index format.
        index = self.file.parent.parent / 'codex-conversation'
        assert index.is_dir() and not index.is_symlink()
        assert any(index.iterdir())
        # Codex stores creator_account_id and creator_user_id in thread
        # metadata. Never allow them in provider requests (see verify).
        private = (self.access, self.refresh, self.identity, self.email)
        creator = (self.account, 'omb-user-fixture')
        for path in index.rglob('*'):
            assert not path.is_symlink()
            if path.is_file():
                data = path.read_bytes()
                assert all(value.encode() not in data for value in private), 'credential marker in shared index'
                if any(value.encode() in data for value in creator):
                    assert path.name in ('state_5.sqlite', 'state_5.sqlite-wal')
        print('no literal fixture token or email in the conversation index')

    def workspace(self, request):
        try:
            if request.command == 'GET' and request.path.split('?')[0] in (
                    '/backend-api/wham/accounts/check', '/api/codex/accounts/check'):
                data = json.dumps({'accounts': [dict(id=self.account,
                    workspace_backend_origin='https://127.0.0.1:19012',
                    account_routing_override='NO_CONSTRAINT')]}).encode()
                request.send_response(200)
                request.send_header('Content-Type', 'application/json')
                request.send_header('Content-Length', str(len(data)))
                request.end_headers()
                request.wfile.write(data)
            else:
                request.send_error(404)
        except (ConnectionError, ssl.SSLEOFError):
            # Background account reads can be canceled on client shutdown.
            pass
