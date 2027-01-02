"""Use the installed native client in the isolated lab, without exporting a key."""
import http.client
import socket
import ssl
import subprocess
import threading


class ProtectedClient(http.client.HTTPConnection):
    def __init__(self, app, role='client', prefix=()):
        super().__init__('127.0.0.1', 19003, timeout=10)
        self.app = app
        self.role = role
        self.prefix = prefix

    def connect(self):
        self.sock, peer = socket.socketpair()
        self.sock.settimeout(self.timeout)
        with peer:
            fd = peer.fileno()
            if self.role == 'claude':
                # Node passes a nonblocking, accepted socket to this relay.
                peer.setblocking(False)
            relay = subprocess.Popen(
                [*self.prefix, '/bin/bash', '-c', 'exec 3<&"$1"; shift; exec "$@"',
                 'relay', str(fd), './dist/protected', self.role],
                cwd=self.app, pass_fds=(fd,), stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        # http.client closes its connection before the caller drains a
        # response with Connection: close. Reap the relay independently.
        threading.Thread(target=relay.wait, daemon=True).start()
        if self.role == 'claude':
            tls = ssl.create_default_context(cafile=str(self.app / 'identity/service.crt'))
            self.sock = tls.wrap_socket(self.sock, server_hostname='127.0.0.1')
