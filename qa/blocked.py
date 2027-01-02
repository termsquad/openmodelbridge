"""Negative control for the Linux account package without a memlock budget."""
import resource
resource.setrlimit(resource.RLIMIT_MEMLOCK, (0, 0))
screen = dialog(['npx','openmodelbridge','setup'], 'Ready.', '')
assert 'Protected memory unavailable' in screen and 'API key (hidden)' not in screen
assert launcher.is_symlink() and (app/'install.json').is_file()
assert run('claude','--version').returncode == 0
assert not list(app.glob('*.key')) and not (app/'identity').exists()
assert not (app/'credentials.enc').exists()
assert 'Protected memory unavailable' in dialog(['omb','providers'], 'Run omb to connect', '')
assert run(app/'dist/gateway','--check-memory').returncode != 0
assert run(app/'dist/gateway',app,'--connect','1').returncode != 0
print('PASS: setup and status without locked memory, no secret prompt or listener')
