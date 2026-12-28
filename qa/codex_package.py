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
        with mock.ThreadingHTTPServer(('127.0.0.1', 19001), mock.Provider) as ci, \
                mock.ThreadingHTTPServer(('127.0.0.1', 19006), mock.Provider) as rp:
            for server in (ci, rp):
                mock.threading.Thread(target=server.serve_forever, daemon=True).start()
            mock.connect(b'fixture-1')
            mock.connect(b'fixture-3', b'rp')
            def disable_while_open():
                assert 'Close all Claude sessions and Codex' in dialog([*npx, 'uninstall'], 'Close all Claude sessions', '')
                assert 'OpenModelBridge is off' in dialog([str(menu), 'codex', 'off'], 'Reopen codex', '')
                mock.signed_out()
            mock.paired_terminal(bridge_profile, disable_while_open)
            assert 'OpenModelBridge is on' in dialog([str(menu), 'codex', 'on'], 'Reopen codex', '')
            assert 'Logged in using ChatGPT' in dialog([str(command), 'login', 'status'], 'Logged in using ChatGPT', '')
    (app / 'codex-mode.json').write_text('"corrupt"')
    assert run(command, '--version').returncode != 0
    (app / 'codex-mode.json').write_text('"on"')
    assert 'OpenModelBridge removed.' in dialog([*npx, 'uninstall'], 'Continue removal', 'yes')
    assert not app.exists() and not command.is_symlink() and bridge_profile.is_dir()
print('PASS: Codex setup, independent modes, guarded launch and removal')
