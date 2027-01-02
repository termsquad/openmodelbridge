# Appended only to the loopback Codex package guest, after its clean removal.
# Both original CLIs remain on PATH. Use a single private, synthetic key.
import termios

os.chdir(original.parent / 'consumer')
automatic = ['npx', 'openmodelbridge', 'setup']
question = 'Which coding assistants would you like to configure?'
menu_prompt = 'Provider number or name'


def configure_both(keys=b'\r', connect=False, repeat=False):
    pid, fd = terminal.start(*automatic)
    try:
        screen = ''

        def expect(text):
            nonlocal screen
            for _ in range(120):
                screen += terminal.read(fd, .12)
                if text in screen:
                    return
            raise AssertionError('missing setup step ' + text)

        expect('Space toggle')
        assert question in screen and '[x] Claude Code' in screen and '[x] Codex CLI' in screen
        if repeat:
            assert 'already configured' in screen
        os.write(fd, keys)
        if not repeat:
            expect(menu_prompt)
            os.write(fd, b'ci\r' if connect else b'\r')
        if connect:
            for prompt in ('OpenModelBridge passphrase (hidden)', 'Confirm passphrase (hidden)'):
                expect(prompt)
                assert not termios.tcgetattr(fd)[3] & termios.ECHO
                os.write(fd, b'fixture-vault-phrase\r')
            expect('API key (hidden)')
            assert not termios.tcgetattr(fd)[3] & termios.ECHO
            os.write(fd, b'fixture-1\r')
        expect('Ready.')
        screen += terminal.read(fd, 1)
        assert 'fixture-' not in screen
        assert screen.count(menu_prompt) == int(not repeat)
        assert screen.count('API key (hidden)') == int(connect)
        assert os.waitpid(pid, os.WNOHANG) == (pid, 0)
        pid = None
    finally:
        if pid:
            terminal.stop(pid, fd)
        else:
            os.close(fd)


def remove():
    assert 'OpenModelBridge removed.' in dialog(['npx', 'openmodelbridge', 'uninstall'], 'Continue removal', 'yes')
    assert not app.exists() and not launcher.is_symlink() and not codex.is_symlink()


def status():
    js = 'import {control} from "./node_modules/openmodelbridge/dist/runtime.js";' \
         'const {PID, Available} = await control("status"); console.log(JSON.stringify([PID, Available]))'
    return json.loads(run('node', '--input-type=module', '-e', js).stdout)


def assert_both():
    assert launcher.is_symlink() and codex.is_symlink()
    assert run('claude', '--version').stdout.startswith('2.1.354 ')
    assert run('codex', '--version').stdout.strip() == 'codex-cli 0.180.0'


with mock.ThreadingHTTPServer(('127.0.0.1', 19001), mock.Provider) as server:
    mock.threading.Thread(target=server.serve_forever, daemon=True).start()
    # Abort before the installer writes a runtime or asks for a credential.
    assert 'Setup cancelled' in dialog(automatic, 'Space toggle', '\x03')
    assert not app.exists() and not launcher.exists() and not codex.exists()
    for keys, first in [(b'\r', 'both'), (b'\x1b[B \r', 'claude'), (b' \r', 'codex')]:
        configure_both(keys, connect=True)
        assert launcher.is_symlink() == (first != 'codex')
        assert codex.is_symlink() == (first != 'claude')
        saved = status()
        assert saved[1] == [True, True] + [False] * 16
        runtime = (app / 'dist/gateway').stat().st_ino
        client = 'claude' if first == 'both' else first
        assert 'OpenModelBridge is off' in dialog(['omb', client, 'off'], 'Reopen', '')
        history = (profile if client == 'claude' else bridge_profile) / 'history-marker'
        history.write_text('retained')
        configure_both(repeat=True)
        assert_both()
        assert saved == status() and (app / 'dist/gateway').stat().st_ino == runtime
        assert history.read_text() == 'retained' and json.loads((app / (client + '-mode.json')).read_text()) == 'off'
        assert 'omb/ci/vendor/first' in (profile / 'settings.json').read_text()
        assert 'OpenModelBridge is on' in dialog(['omb', client, 'on'], 'Reopen', '')
        history.unlink()
        remove()
        print('PASS one prompt, shared gateway, preserved mode and history after selecting ' + first)

# Install the native Claude CLI in ~/.local/bin after Codex setup. Only the
# new launcher needs the managed PATH directory.
assert 'Ready.' in dialog([*automatic, 'codex'], menu_prompt, '')
launcher.symlink_to(original)
rc = home / '.bashrc'
prior = rc.read_bytes() if rc.exists() else None
configure_both(repeat=True)
assert launcher.readlink() == original and (app / 'bin/claude').is_symlink()
assert codex.is_symlink() and (home / '.local/bin/omb').is_symlink()
assert run('/bin/bash', '-c', 'source ~/.bashrc; command -v claude').stdout.strip() == str(app / 'bin/claude')
assert 'OpenModelBridge removed.' in dialog(['npx', 'openmodelbridge', 'uninstall'], 'Continue removal', 'yes')
assert launcher.readlink() == original and not codex.exists()
assert (rc.read_bytes() if rc.exists() else None) == prior
launcher.unlink()
print('PASS late native Claude installation, mixed command paths and restoration')

# Exercise real discovery for each missing CLI and each incompatible banner.
for client in ('claude', 'codex'):
    native = original if client == 'claude' else tools / 'node_modules/.bin/codex'
    saved_binary = native.with_name('saved-' + client)
    native.rename(saved_binary)
    try:
        for incompatible in (False, True):
            if incompatible:
                native.write_text('#!/bin/sh\necho unsupported-version\n')
                native.chmod(0o700)
            screen = dialog(automatic, menu_prompt, '')
            assert question not in screen and 'Ready.' in screen
            assert ('Claude Code' if client == 'claude' else 'Codex CLI') + ' unavailable' in screen
            assert ('requires' if incompatible else 'Install ') in screen
            assert launcher.is_symlink() == (client == 'codex')
            assert codex.is_symlink() == (client == 'claude')
            remove()
    finally:
        saved_binary.replace(native)
    print('PASS automatic setup with missing and incompatible ' + client)

if (original.parent / 'provider_ui.py').is_file():
    import provider_ui
    from contextlib import ExitStack
    # A fresh synthetic profile, after the signed-out setup and removal checks.
    configure_both()
    mock.mixed_calls.clear()
    with ExitStack() as stack:
        provider_ui.connect(mock, stack, app, home / '.local/bin/omb', claude=True)
        settings = profile / 'settings.json'
        own = json.loads(settings.read_text())
        assert [x['model'] for x in own['modelPicker']['options']] == [
            'omb/custom1/local-model', 'omb/custom2/manual-model']
        helper = home / 'synthetic-identity'
        helper.write_text('#!/bin/sh\nprintf %s mock-native\n')
        helper.chmod(0o700)
        settings.write_text(json.dumps({**own, 'apiKeyHelper': str(helper)}))
        result = run('claude', '--model', 'omb/custom1/local-model', '-p', 'CLAUDE_MARKER',
                     CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION='0', CLAUDE_CODE_DISABLE_AUTO_TITLE='1')
        assert result.returncode == 0 and 'OMB_OK' in result.stdout, (result.returncode, len(mock.mixed_calls))
        assert mock.mixed_calls and all(x == 'local-model' for x in mock.mixed_calls)
        print('PASS Claude Code custom model picker rows and streamed response in the isolated guest')
