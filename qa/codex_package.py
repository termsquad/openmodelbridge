# Appended to the disposable package fixture. Synthetic login and loopback only.
from codex_auth import AccountFixture
import shutil
print('Testing the Codex launcher in the signed-out package guest')
os.environ['SHELL'] = '/bin/bash'
# The CLI's own sandbox denies executables below /tmp. Install the npm
# distribution in this disposable account, preserving its original links.
tools = home / 'tools'
shutil.copytree(original.parent / 'codex-cli', tools, symlinks=True)
os.environ['PATH'] = str(home / '.local/bin') + ':' + str(tools / 'node_modules/.bin') + ':' + os.environ['PATH']
project = home / 'project'
project.mkdir()
os.chdir(project)
codex = home / '.local/bin/codex'
native_profile = home / '.codex'
bridge_profile = app.parent / 'openmodelbridge-codex/native'
loopback = (original.parent / 'codex_mock.py').is_file()
keyring = (original.parent / 'keyring_fixture.py').is_file()
if keyring:
    import keyring_fixture as vault
    vault.start()
for standalone in ((True,) if loopback else (True, False)):
    if not standalone:
        assert 'Ready.' in dialog([*npx, 'setup'], 'Provider number or name', '')
    command = codex if standalone else app / 'bin/codex'
    menu = command.parent / 'omb'
    for _ in range(2):
        assert 'Ready.' in dialog([*npx, 'setup', 'codex'], 'Provider number or name', '')
    assert command.is_symlink() and run(command, '--version').stdout.strip() == 'codex-cli 0.180.0'
    assert 'Not logged in' in dialog([str(command), 'login', 'status'], 'Not logged in', '')
    assert bridge_profile.is_dir()
    for mode in ('off', 'on'):
        assert 'Codex metrics are ' + mode in dialog([str(menu), 'codex', 'status-line', mode], 'Reopen codex', '')
        assert json.loads((app / 'codex-status-line-mode.json').read_text()) == mode
    assert 'Connect a provider' in dialog([str(command)], 'Connect a provider', '')
    if standalone:
        assert not native_profile.exists()
    else:
        assert 'OpenModelBridge is off' in dialog([str(menu), 'claude', 'off'], 'Reopen claude', '')
    os.environ['CODEX_HOME'] = str(bridge_profile)
    fixture = AccountFixture(bridge_profile)
    del os.environ['CODEX_HOME']
    for state in ('on', 'off', 'off', 'on'):
        assert 'OpenModelBridge is ' + state in dialog([str(menu), 'codex', state], 'Reopen codex', '')
        mode_file = app / 'codex-mode.json'
        assert (json.loads(mode_file.read_text()) if mode_file.exists() else 'on') == state
        if not standalone:
            assert json.loads((app / 'claude-mode.json').read_text()) == 'off'
        expected = 'Not logged in' if state == 'off' else 'Logged in using ChatGPT'
        assert expected in dialog([str(command), 'login', 'status'], expected, '')
        fixture.check_unchanged()
    fixture.file.unlink()
    assert native_profile.is_dir()
    if loopback:
        import codex_mock as mock
        from contextlib import ExitStack
        with ExitStack() as stack:
            for port in (19001, 19002, 19006, 19007):
                server = stack.enter_context(mock.ThreadingHTTPServer(('127.0.0.1', port), mock.Provider))
                mock.threading.Thread(target=server.serve_forever, daemon=True).start()
            mock.connect(b'fixture-1')
            mock.connect(b'fixture-2', b'cc')
            mock.connect(b'fixture-3', b'rp')
            mock.connect(b'fixture-4', b'fw')
            if keyring:
                assert 'Ready.' in dialog([*npx, 'setup'], 'Provider number or name', '')
                vault.exercise(dialog, menu)
                mock.connect(b'fixture-4', b'fw')
                mock.isolation = (f'test ! -S /run/user/{os.getuid()}/bus && '
                                  f'test ! -r {home}/.local/share/keyrings/login.keyring && ')
            def disable_while_open():
                assert 'Close all Claude sessions and Codex' in dialog([*npx, 'uninstall'], 'Close all Claude sessions', '')
                assert 'OpenModelBridge is off' in dialog([str(menu), 'codex', 'off'], 'Reopen codex', '')
                mock.signed_out()
            mock.paired_terminal(bridge_profile, disable_while_open)
            records = list(app.glob('codex-*.json'))
            assert len(list(app.glob('codex-last-*.json'))) == 1
            for record in records:
                data = record.read_text()
                assert record.stat().st_mode & 0o077 == 0
                assert all(t not in data for t in ('FIRST_MARKER', 'OMB_OK', 'WORKSPACE_TEXT',
                                                   'input.txt', 'edited.txt', 'patched.txt', 'fixture-', 'NATIVE_OK'))
            assert 'OpenModelBridge is on' in dialog([str(menu), 'codex', 'on'], 'Reopen codex', '')
            assert 'Logged in using ChatGPT' in dialog([str(command), 'login', 'status'], 'Logged in using ChatGPT', '')
    (app / 'codex-mode.json').write_text('"corrupt"')
    assert run(command, '--version').returncode != 0
    (app / 'codex-mode.json').write_text('"on"')
    assert 'OpenModelBridge removed.' in dialog([*npx, 'uninstall'], 'Continue removal', 'yes')
    assert not app.exists() and not command.is_symlink() and bridge_profile.is_dir()
    if keyring:
        assert vault.count() == 0
        print('PASS uninstall cleared all four Linux keyring entries')
print('PASS: Codex setup, independent modes, guarded launch and removal')
