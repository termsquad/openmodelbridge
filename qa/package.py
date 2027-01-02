"""Exercise the actual npm artifact as a signed-out user in a network namespace."""
import fcntl
import json
import os
from pathlib import Path
import subprocess as sp
import terminal
from concurrent.futures import ThreadPoolExecutor

home = Path.home()
app = home / '.local/share/openmodelbridge'
profile = home / '.local/share/openmodelbridge-claude'
launcher = home / '.local/bin/claude'
original = Path.cwd().parent / 'claude'
assert os.geteuid() and home.is_mount() and not any(home.iterdir())
assert len(Path('/proc/net/route').read_text().splitlines()) == 1
assert not (Path.cwd() / 'node_modules/.bin/claude').exists()
assert not any(Path(p, 'go').exists() for p in os.environ['PATH'].split(':'))
stock = home / '.claude/settings.json'
stock.parent.mkdir()
stock.write_text('{"language":"English"}')
before = stock.read_bytes()

def run(*argv, **extra):
    return sp.run(argv, capture_output=True, timeout=30, text=True, env={**os.environ, **extra})

def dialog(command, prompt, answer):
    pid, fd = terminal.start(*command)
    try:
        screen = ''
        for _ in range(150):
            screen += terminal.read(fd, .15)
            if prompt in screen:
                break
        assert prompt in screen, screen[-350:]
        os.write(fd, answer.encode()+b'\r')
        screen += terminal.read(fd, 30 if 'update' in command else 6)
        return screen
    finally:
        terminal.stop(pid, fd)

def setup():
    repeated = app.exists()
    screen = dialog(['npx','openmodelbridge','setup'], 'Ready.' if repeated else 'Provider number or name', '')
    assert 'Ready.' in screen and 'Codex CLI unavailable' in screen
    if repeated:
        assert 'already configured' in screen and 'Provider number' not in screen
    else:
        assert 'CheaperInference' in screen and all(name in screen for name in ('Command Code', 'RouterPlus', 'Fireworks Nexus'))

manifest = json.loads(Path('node_modules/openmodelbridge/package.json').read_text())
assert manifest['private'] and not manifest.get('scripts')
assert manifest['homepage'] == 'https://github.com/termsquad/openmodelbridge'
assert manifest['repository']['url'] == 'git+' + manifest['homepage'] + '.git'
assert manifest['os'] == ['linux'] and manifest['cpu'] == ['x64']
assert run('npx','openmodelbridge','--version').stdout.strip() == manifest['version']
help_text = run('npx','openmodelbridge','--help').stdout
assert all(line in help_text.splitlines() for line in [
    'OpenModelBridge', '  npx openmodelbridge setup', '  npx openmodelbridge setup claude',
    '  npx openmodelbridge setup codex', '  omb', '  omb update',
    '  omb claude off', '  omb claude on',
    '  npx openmodelbridge uninstall',
])
assert 'openmodelbridge@latest update' not in help_text
assert run('npx','openmodelbridge','update').returncode != 0
assert run('npx','openmodelbridge','setup').returncode != 0
assert not app.exists() and not profile.exists()
# A previous preview must never be treated as the original Claude launcher.
previous = app.parent/'openccmodels'
previous.mkdir(parents=True)
(previous/'install.json').write_text('{}')
assert 'Existing preview' in dialog(['npx','openmodelbridge','setup'], 'Existing preview', '')
assert not app.exists() and not profile.exists()
assert (previous/'install.json').read_text()=='{}'
(previous/'install.json').unlink()
previous.rmdir()
setup()
settings = profile / 'settings.json'
snapshot = settings.read_bytes()
config = json.loads(snapshot)
assert config['sandbox']['failIfUnavailable'] and config['statusLine']
assert config['env']['ANTHROPIC_BASE_URL'] == 'https://127.0.0.1:19003'
assert launcher.is_symlink() and (home/'.local/bin/omb').is_symlink()
assert (home/'.local/bin/omb').resolve() == app/'dist/omb.js'
assert not (home/'.local/bin/occ').is_symlink()
assert os.access(app/'dist/gateway',os.X_OK)
plugin = app/'dist/plugin'
assert (plugin/'.claude-plugin/plugin.json').is_file()
assert not (plugin/'commands.test.ts').exists()
assert not list((app/'dist').glob('.validation-*'))
hooks = plugin/'hooks/hooks.json'
hooks.rename(plugin/'saved')
try:
    assert run('claude','--continue').returncode != 0
finally:
    (plugin/'saved').rename(hooks)
setup()
assert settings.read_bytes() == snapshot
# Neither setup nor maintenance may silently operate on an incompatible installation.
installed_manifest = app/'package.json'
current = installed_manifest.read_bytes()
installed_manifest.write_text('{"type":"module","protocol":"unsupported"}')
try:
    for op in ('uninstall','setup'):
        assert 'Existing installation' in dialog(['npx','openmodelbridge',op], 'Existing installation', '')
        assert settings.read_bytes()==snapshot and (app/'dist/gateway').exists()
    assert 'Update blocked' in dialog(['omb','update'], 'Update blocked', '')
    installed_manifest.write_text(json.dumps({**json.loads(current), 'version':'0.0.0'}))
    assert 'Existing installation differs' in dialog(['npx','openmodelbridge','setup'],'Existing installation differs','')
finally:
    installed_manifest.write_bytes(current)
assert run('claude','--version').stdout.startswith('2.1.354 ')
assert run('claude','--version',ANTHROPIC_API_KEY='fixture').returncode != 0
assert run('claude','--version',HOME='/tmp').returncode != 0
assert json.loads(run('claude','auth','status','--json').stdout)['loggedIn'] is False
def toggle(mode):
    message = 'OpenModelBridge is ' + mode + '.'
    assert message in dialog(['omb','claude',mode],message,'')

def directory(binary='claude'):
    status = json.loads(run(binary,'auth','status','--json').stdout)
    assert not status['loggedIn']
    return status.get('configDirectory')

mode_file = app/'claude-mode.json'
assert directory() == str(profile)
assert run('omb','claude','off').returncode != 0
assert 'private terminal' in dialog(['omb','claude','off','extra'],'private terminal','')
assert 'private terminal' in dialog(['env','CLAUDECODE=1','omb','claude','off'],'private terminal','')
assert not mode_file.exists()
toggle('off')
assert mode_file.stat().st_mode & 0o777 == 0o600
toggle('off')
setup()
assert directory() == directory(original) != str(profile)
assert run('claude','--version',CLAUDE_CONFIG_DIR=str(profile)).returncode != 0
assert run('claude','--model=omb/ci/shared','--help').returncode != 0
hooks.rename(plugin/'saved')
try:
    assert run('claude','--version').returncode == 0
finally:
    (plugin/'saved').rename(hooks)
mode_file.write_text('"invalid"')
assert run('claude','--version').returncode != 0
mode_file.write_text('"off"')
toggle('on')
toggle('on')
assert directory() == str(profile)
assert settings.read_bytes() == snapshot and stock.read_bytes() == before
print('PASS: on/off, original profile, persistent setup, isolation, private terminal and invalid state')
# Simulate an in-place CLI update without changing the official executable.
saved = original.with_suffix('.saved')
original.rename(saved)
try:
    original.write_text("""#!/bin/sh
case "$1" in
    --help|plugin) exec "$0.saved" "$@" ;;
    --settings) [ "$3" != -p ] || exec "$0.saved" "$@" ;;
esac
touch original-called
if /usr/bin/flock -xn "$HOME/.local/share/openmodelbridge/sessions.lock" true; then
    touch missing-lock
fi
if [ "$1" = --version ]; then echo '2.1.354 (Claude Code)'; else printf '%s\\0' "$@"; fi
""")
    original.chmod(0o755)
    with (app/'sessions.lock').open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert run('claude','--version').returncode != 0
        assert not Path('original-called').exists(), 'Version probe ran under exclusive lock'
    args = ['--', '$(touch unexpected-launch)', '', 'two\nlines', "a'b"]
    result = run('claude', *args)
    assert result.returncode == 0 and result.stdout.endswith('\0'.join([*args,'']))
    assert not Path('unexpected-launch').exists() and not Path('missing-lock').exists()
    assert Path('original-called').exists()
    print('PASS: shared lock covers the version probe and final exec with literal arguments')
    original.write_text("""#!/bin/sh
if [ "$1" = --version ]; then
    echo '2.1.355 (Claude Code)'
else
    touch unexpected-launch
fi
""")
    original.chmod(0o755)
    for args in [[], ['--resume','fixture'], ['--continue'], ['--help'], ['--version']]:
        result = run('claude', *args)
        assert result.returncode != 0 and 'Unsupported Claude Code' in result.stderr
        assert not Path('unexpected-launch').exists()
    assert settings.read_bytes() == snapshot
finally:
    saved.replace(original)
print('PASS: incompatible CLI blocked before startup, resume, continue, help and version')
# Crash the test process after the first settings write, without test hooks in the package.
fault = Path.cwd()/'fault.mjs'
fault.write_text("""
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
for (const name of ['renameSync','rmSync','rmdirSync']) {
  const original = fs[name]
  fs[name] = (...args) => {
    if (name==='rmdirSync' && args[0] === process.env.STOP_BEFORE)
      process.kill(process.pid,'SIGKILL')
    const result = original(...args)
    if (args[name==='renameSync'?1:0] === process.env.STOP_AFTER)
      process.kill(process.pid,'SIGKILL')
    return result
  }
}
syncBuiltinESMExports()
""")
cli = app/'dist/cli.js'
assert run('node','--import',fault,cli,'status-line','off',STOP_AFTER=str(settings)).returncode == -9
assert 'statusLine' not in json.loads(settings.read_text())
# A refused launcher must not replay even an already pending preference write.
pending = [app/'preference.json', app/'install.json', settings]
with (app/'sessions.lock').open() as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    checkpoint = [path.read_bytes() for path in pending]
    assert run('claude','--continue').returncode != 0
    assert [path.read_bytes() for path in pending] == checkpoint
print('PASS: exclusive maintenance blocks launch before preference recovery')
assert run('node',cli,'status-line','on').returncode == 0
with ThreadPoolExecutor(6) as pool:
    ops = [('providers', ''),('status-line','off'),('status-line','on')]*4
    results = list(pool.map(lambda args: run('node',cli,*args), ops))
    assert all(r.returncode == 0 for r in results), [(r.args[-2:],r.returncode,r.stderr[-250:]) for r in results if r.returncode]
assert run('node',cli,'status-line','on').returncode == 0
assert json.loads(settings.read_text())==config
print('PASS: concurrent preferences and recovery after interrupting the settings write')
pid,fd=terminal.start('omb')
try:
    assert 'Provider number' in terminal.read(fd,1)
    os.write(fd,b'1\r')
    assert 'OpenModelBridge passphrase (hidden)' in terminal.read(fd,1)
    os.write(fd,b'fixture test passphrase\r')
    assert 'Confirm passphrase (hidden)' in terminal.read(fd,1)
    os.write(fd,b'fixture test passphrase\r')
    assert 'API key (hidden)' in terminal.read(fd,1)
    workers = [proc for proc in Path('/proc').glob('[0-9]*') if
               (proc / 'comm').exists() and (proc / 'comm').read_text().strip() == 'protected']
    assert any('VmLck:' in (proc/'status').read_text() and
        any(line.split()[4:6]==['0','0'] for line in (proc/'limits').read_text().splitlines() if line.startswith('Max core file size'))
        for proc in workers)
    os.write(fd,b'\r')
    terminal.read(fd,1)
finally:
    terminal.stop(pid,fd)
print('PASS: protected native worker owns the key prompt with zero core limits')
assert 'CheaperInference' in dialog(['omb'],'Provider number or name','')
toggle('off')
package_cli=Path('node_modules/openmodelbridge/dist/cli.js')
# Keep the selector open while testing the setup/removal lock in both orders.
probe = home / '.local/bin/codex'
import shutil
selector = home / 'selector'
shutil.copytree(original.parent / 'codex-cli', selector, symlinks=True)
probe.symlink_to(selector / 'node_modules/.bin/codex')
for first, prompt, answer, second in [
    ('setup','Which coding assistants',b'\x03','uninstall'),
    ('uninstall','Continue removal',b'cancel\r','setup'),
]:
    pid,fd=terminal.start('node',str(package_cli),first)
    try:
        assert prompt in terminal.read(fd,5)
        other,out=terminal.start('node',str(package_cli),second)
        try:
            screen=terminal.read(out,2)
            assert 'Another operation is in progress' in screen, (first,second,screen)
        finally:
            terminal.stop(other,out)
        os.write(fd,answer)
        terminal.read(fd,3)
    finally:
        terminal.stop(pid,fd)
    assert json.loads(settings.read_text())==config and launcher.is_symlink()
probe.unlink()
shutil.rmtree(selector)
print('PASS: setup and uninstall exclude one another in both orders')
for point in [settings,launcher]:
    dialog(['env','STOP_AFTER='+str(point),'node','--import',str(fault),str(package_cli),'uninstall'],
           'Continue removal' if point==settings else 'Resuming removal','yes')
    assert app.exists() and json.loads(settings.read_text()) == {}
    assert launcher.is_symlink() == (point==settings)
for stop, point in [
    ('STOP_AFTER',app/'install.json'), ('STOP_AFTER',app/'sessions.lock'),
    ('STOP_BEFORE',app), ('STOP_AFTER',app),
]:
    dialog(['env',stop+'='+str(point),'node','--import',str(fault),str(package_cli),'uninstall'],
           'Resuming removal','')
    assert not (app/'install.json').exists()
    assert app.exists() == (stop=='STOP_BEFORE' or point!=app)
    if point!=app/'install.json':
        assert not (app/'sessions.lock').exists()
    assert 'Removal pending' in dialog(['npx','openmodelbridge','setup'],'Removal pending','')
assert 'OpenModelBridge removed.' in dialog(['npx','openmodelbridge','uninstall'],'OpenModelBridge removed.','')
print('PASS: uninstall resumes after metadata deletion and on both sides of rmdir')
assert not launcher.is_symlink() and not (home/'.local/bin/omb').is_symlink()
assert not app.exists() and original.exists() and stock.read_bytes() == before
assert run('node',package_cli,'uninstall').returncode == 0
assert json.loads(settings.read_text()) == {}
print('PASS: offline npx, identity refusal, setup twice, launcher, omb, uninstall and restoration')

# Run the unpublished archive by absolute path in a directory with no node_modules.
os.chdir(original.parent / 'standalone')
archive = next(original.parent.glob('openmodelbridge-*.tgz'))
npx = ['npx','--yes','--package='+str(archive),'openmodelbridge']
assert 'Ready.' in dialog([*npx,'setup'],'Provider number or name','')
assert run('claude','--version').stdout.startswith('2.1.354 ')
unrelated = {'enabledPlugins': {}, 'extraKnownMarketplaces': {}}
settings.write_text(json.dumps({**json.loads(settings.read_text()), **unrelated}))
assert 'OpenModelBridge removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
assert json.loads(settings.read_text()) == unrelated
assert stock.read_bytes() == before and not app.exists() and not launcher.is_symlink()
print('PASS: standalone tarball through npx --package')

# The native installer already owns ~/.local/bin/claude. Keep that link intact.
os.environ.update(SHELL='/bin/bash', XDG_RUNTIME_DIR=f'/run/user/{os.getuid()}',
                  DBUS_SESSION_BUS_ADDRESS=f'unix:path=/run/user/{os.getuid()}/bus')
launcher.symlink_to(original)
rc = home/'.bashrc'
rc.write_bytes(b'# Keep my settings')
rc.chmod(0o640)
assert 'Unsupported desktop' in dialog(
    ['env','DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/fixture',*npx,'setup'],'Unsupported desktop','')
assert not app.exists()
for i in range(2):
    assert 'Ready.' in dialog([*npx,'setup'],'Ready.' if i else 'Provider number or name','')
    assert launcher.readlink() == original
    assert rc.read_bytes().count(b'openmodelbridge/bin') == 1
    shell = run('/bin/bash','-c','source ~/.bashrc; command -v claude; command -v omb; claude --version')
    assert shell.stdout.splitlines() == [str(app/'bin/claude'), str(app/'bin/omb'), '2.1.354 (Claude Code)'], shell
    assert 'CheaperInference' in dialog([str(app/'bin/omb')],'Provider number or name','')
    rules = json.loads(settings.read_text())['sandbox']['filesystem']
    assert os.environ['XDG_RUNTIME_DIR'] in rules['denyRead']
    assert str(rc) in rules['denyWrite']
assert run(app/'dist/gateway','--check-memory').returncode == 0
original.rename(saved)
try:
    original.write_text("""#!/bin/sh
[ -z "${DBUS_SESSION_BUS_ADDRESS+x}${XDG_RUNTIME_DIR+x}" ] || exit 1
exec "$(/usr/bin/readlink -f "$0").saved" "$@"
""")
    original.chmod(0o755)
    assert run(app/'bin/claude','--version').stdout.startswith('2.1.354 ')
finally:
    saved.replace(original)
managed = rc.read_bytes()
rc.write_bytes(managed.replace(b'# OpenModelBridge PATH', b'# Changed'))
assert 'Configuration changed' in dialog([*npx,'uninstall'],'Configuration changed','')
assert (app/'bin/claude').exists() and launcher.readlink()==original
rc.write_bytes(managed)
with rc.open('ab') as out: out.write(b'\n# Added later\n')
assert 'OpenModelBridge removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
assert rc.read_bytes()==b'# Keep my settings\n# Added later\n' and rc.stat().st_mode & 0o777==0o640
assert launcher.readlink()==original and stock.read_bytes()==before and not app.exists()
print('PASS: native install path, desktop environment, fresh shell, repeated setup and reversible PATH')
os.environ['SHELL']='/bin/zsh'
zsh = home/'.zshrc'
zsh.symlink_to(rc)
assert 'Existing shell configuration' in dialog([*npx,'setup'],'Existing shell configuration','')
assert not app.exists() and zsh.is_symlink()
zsh.unlink()
assert 'Ready.' in dialog([*npx,'setup'],'Provider number or name','')
assert b'openmodelbridge/bin' in zsh.read_bytes()
assert 'OpenModelBridge removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
assert not zsh.exists() and launcher.readlink()==original
print('PASS: unsafe startup file refused and installer-created Zsh file removed')
