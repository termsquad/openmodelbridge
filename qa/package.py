"""Exercise the actual npm artifact as a signed-out user in a network namespace."""
import json
import os
from pathlib import Path
import subprocess as sp
import terminal

home = Path.home()
app = home / '.local/share/openccmodels'
profile = home / '.local/share/openccmodels-claude'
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
        screen += terminal.read(fd, 6)
        return screen
    finally:
        terminal.stop(pid, fd)

def setup():
    screen = dialog(['npx','openccmodels','setup'], 'Provider number or name', '')
    assert 'Ready.' in screen and 'CheaperInference' in screen and all(name in screen for name in ('Command Code', 'RouterPlus', 'Fireworks Nexus'))

manifest = json.loads(Path('node_modules/openccmodels/package.json').read_text())
assert manifest['private'] and not manifest.get('scripts')
assert manifest['os'] == ['linux'] and manifest['cpu'] == ['x64']
assert run('npx','openccmodels','--version').stdout.strip() == manifest['version']
assert 'setup' in run('npx','openccmodels','--help').stdout
assert run('npx','openccmodels','setup').returncode != 0
assert not app.exists() and not profile.exists()
setup()
settings = profile / 'settings.json'
snapshot = settings.read_bytes()
config = json.loads(snapshot)
assert config['sandbox']['failIfUnavailable'] and config['statusLine']
assert config['env']['ANTHROPIC_BASE_URL'] == 'https://127.0.0.1:19003'
assert launcher.is_symlink() and (home/'.local/bin/occ').is_symlink()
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
    for op in ('uninstall','setup','update'):
        assert 'Existing installation' in dialog(['npx','openccmodels',op], 'Existing installation', '')
        assert settings.read_bytes()==snapshot and (app/'dist/gateway').exists()
    installed_manifest.write_text(json.dumps({**json.loads(current), 'version':'0.0.0'}))
    assert 'Existing installation differs' in dialog(['npx','openccmodels','setup'],'Existing installation differs','')
finally:
    installed_manifest.write_bytes(current)
assert run('claude','--version').stdout.startswith('2.1.354 ')
assert run('claude','--version',ANTHROPIC_API_KEY='fixture').returncode != 0
assert run('claude','--version',HOME='/tmp').returncode != 0
assert json.loads(run('claude','auth','status','--json').stdout)['loggedIn'] is False
# Simulate an in-place CLI update without changing the official executable.
saved = original.with_suffix('.saved')
original.rename(saved)
try:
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
        assert result.returncode != 0 and '2.1.354' in result.stderr
        assert not Path('unexpected-launch').exists()
    assert settings.read_bytes() == snapshot
finally:
    saved.replace(original)
print('PASS: incompatible CLI blocked before startup, resume, continue, help and version')
assert 'CheaperInference' in dialog(['occ'],'Provider number or name','')
assert 'OpenCCModels removed.' in dialog(['npx','openccmodels','uninstall'],'Continue removal','yes')
assert not launcher.is_symlink() and not (home/'.local/bin/occ').is_symlink()
assert not app.exists() and original.exists() and stock.read_bytes() == before
assert json.loads(settings.read_text()) == {}
print('PASS: offline npx, identity refusal, setup twice, launcher, occ, uninstall and restoration')

# Run the unpublished archive by absolute path in a directory with no node_modules.
os.chdir(original.parent / 'standalone')
archive = next(original.parent.glob('openccmodels-*.tgz'))
npx = ['npx','--yes','--package='+str(archive),'openccmodels']
assert 'Ready.' in dialog([*npx,'setup'],'Provider number or name','')
assert run('claude','--version').stdout.startswith('2.1.354 ')
unrelated = {'enabledPlugins': {}, 'extraKnownMarketplaces': {}}
settings.write_text(json.dumps({**json.loads(settings.read_text()), **unrelated}))
assert 'OpenCCModels removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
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
    assert 'Ready.' in dialog([*npx,'setup'],'Provider number or name','')
    assert launcher.readlink() == original
    assert rc.read_bytes().count(b'openccmodels/bin') == 1
    shell = run('/bin/bash','-c','source ~/.bashrc; command -v claude; command -v occ; claude --version')
    assert shell.stdout.splitlines() == [str(app/'bin/claude'), str(app/'bin/occ'), '2.1.354 (Claude Code)'], shell
    assert 'CheaperInference' in dialog([str(app/'bin/occ')],'Provider number or name','')
    rules = json.loads(settings.read_text())['sandbox']['filesystem']
    assert os.environ['XDG_RUNTIME_DIR'] in rules['denyRead']
    assert str(rc) in rules['denyWrite']
assert run(app/'dist/gateway','--check-memory').returncode == 0
original.rename(saved)
try:
    original.write_text("""#!/bin/sh
[ -z "${DBUS_SESSION_BUS_ADDRESS+x}${XDG_RUNTIME_DIR+x}" ] || exit 1
echo '2.1.354 (Claude Code)'
""")
    original.chmod(0o755)
    assert run(app/'bin/claude','--version').stdout.startswith('2.1.354 ')
finally:
    saved.replace(original)
managed = rc.read_bytes()
rc.write_bytes(managed.replace(b'# OpenCCModels PATH', b'# Changed'))
assert 'Configuration changed' in dialog([*npx,'uninstall'],'Configuration changed','')
assert (app/'bin/claude').exists() and launcher.readlink()==original
rc.write_bytes(managed)
with rc.open('ab') as out: out.write(b'\n# Added later\n')
assert 'OpenCCModels removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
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
assert b'openccmodels/bin' in zsh.read_bytes()
assert 'OpenCCModels removed.' in dialog([*npx,'uninstall'],'Continue removal','yes')
assert not zsh.exists() and launcher.readlink()==original
print('PASS: unsafe startup file refused and installer-created Zsh file removed')
