# Appended to package.py in the network-isolated account. The installed
# gateway controls updates even when a newer npx entry point is used.
import shutil

previous = ['node', str(original.parent / 'old/node_modules/openmodelbridge/dist/cli.js')]
assert 'Ready.' in dialog([*previous, 'setup'], 'Provider number or name', '')
def installed_version():
    return json.loads((app / 'package.json').read_text())['version']

assert installed_version() == '0.1.0-experimental.9'
sentinel = profile / 'retained.txt'
sentinel.write_text('keep')
assert 'Existing installation differs' in dialog(['npx', 'openmodelbridge', 'setup', 'codex'],
                                                'Existing installation differs', '')
assert 'Cannot reach npm or find a stable release' in dialog(['omb', 'update'], 'Cannot reach npm', '')
assert installed_version() == '0.1.0-experimental.9' and launcher.is_symlink()
print('PASS public experimental.9 intact after mismatched setup and offline update')
assert 'OpenModelBridge removed.' in dialog([*previous, 'uninstall'], 'Continue removal', 'yes')
assert sentinel.read_text() == 'keep' and not app.exists()
setup()
assert installed_version() == manifest['version']
tools = home / 'tools'
shutil.copytree(original.parent / 'codex-cli', tools, symlinks=True)
os.environ['PATH'] = str(home / '.local/bin') + ':' + str(tools / 'node_modules/.bin') + ':' + os.environ['PATH']
assert 'Ready.' in dialog(['npx', 'openmodelbridge', 'setup', 'codex'], 'Provider number or name', '')
assert '2.1.354' in run('claude', '--version').stdout
assert '0.180.0' in run('codex', '--version').stdout
assert sentinel.read_text() == 'keep' and stock.read_bytes() == before
assert 'OpenModelBridge removed.' in dialog(['npx', 'openmodelbridge', 'uninstall'], 'Continue removal', 'yes')
assert not app.exists() and sentinel.read_text() == 'keep'
print('PASS public experimental.9 removal, retained profile, candidate setup, both launchers and removal')
