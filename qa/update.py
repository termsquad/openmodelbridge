"""Appended to package.py inside its disposable, loopback-only consumer."""
import base64
import hashlib
import http.client
import io
import ssl
import tarfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

base = 'http://127.0.0.1:19009'
source = next(original.parent.glob('openmodelbridge-*.tgz'))
cache = app/'updates.json'
mode = 'ok'
version = '0.2.2'
requests = []
waiting = threading.Event()
resume = threading.Event()

def package(version, failure):
    stream = io.BytesIO()
    with tarfile.open(source) as src, tarfile.open(fileobj=stream,mode='w:gz',compresslevel=1) as out:
        plugin = {e.name:src.extractfile(e).read() for e in src if e.name.startswith('package/plugin/')}
        if failure.startswith('plugin-'):
            prefix = 'package/plugin/'
            manifest_path = prefix+'.claude-plugin/plugin.json'
            hooks = prefix+'hooks/hooks.json'
            script = prefix+'hooks/register.js'
            plugin[manifest_path] = json.dumps(dict(json.loads(plugin[manifest_path]),version='0.2.0')).encode()
            plugin[hooks] = b'{"modules": ["./register.js"]}\n'
            extra = prefix+'hooks/extra.js'
            plugin[extra] = b"export const title = 'Updated provider menu. Never enter keys here.'\n"
            plugin[script] = b"import { title } from './extra.js'\n" + plugin[script].replace(
                b"'\\nManage a provider. Never enter keys here.'", b"'\\n' + title")
            if failure == 'plugin-two-entries':
                plugin[hooks] = b'{"modules":["./register.js","./extra.js"]}'
            if failure == 'plugin-wrong-name':
                plugin[manifest_path] = plugin[manifest_path].replace(b'openmodelbridge',b'other')
            if failure == 'plugin-path':
                plugin[hooks] = b'{"modules":["../outside.js"]}'
            if failure == 'plugin-broken':
                plugin[script] += b'\nexport function ('
            if failure == 'plugin-empty':
                plugin[script] = b'// __NODE__ __CLI__\nexport function register(on) {}'
            fingerprint = hashlib.sha256(plugin[manifest_path]+plugin[hooks]+plugin[extra]+plugin[script]).hexdigest()
            module = tarfile.TarInfo(extra)
            module.size = len(plugin[extra])
            out.addfile(module,io.BytesIO(plugin[extra]))
        for entry in src:
            if failure in ('launcher.js','retire.js') and entry.name == 'package/dist/'+failure:
                continue
            data = plugin[entry.name] if entry.name in plugin else src.extractfile(entry).read()
            if failure == 'plugin-missing' and entry.name.endswith('register.js'):
                continue
            if entry.name.endswith('/package.json'):
                doc = json.loads(data)
                doc['version'] = version
                if entry.name == 'package/dist/package.json' and failure.startswith('plugin-') and failure != 'plugin-hash':
                    doc['plugin'] = fingerprint
                if entry.name == 'package/dist/package.json' and failure in ('pin-only','compatible-claude'):
                    doc['claude'] = '2.1.355'
                if failure == 'incompatible':
                    doc['protocol'] = 'unsupported'
                if entry.name == 'package/package.json':
                    if failure == 'wrong-repository':
                        doc['repository']['url'] = 'git+https://github.com/other/openmodelbridge.git'
                    doc.pop('dependencies',None)  # No remote SDK resolution for the recovery fixture.
                    manifest = doc
                data = json.dumps(doc).encode()
            if failure == 'compatible-claude' and entry.name == 'package/dist/compatibility.js':
                data = data.replace(b'2.1.354',b'2.1.355')
            if failure == 'rollback' and entry.name == 'package/dist/gateway':
                data = b'broken gateway'
            if failure == 'no-listener' and entry.name == 'package/dist/gateway':
                data = b'#!/usr/bin/python3\nimport os,sys\nsys.stdin.buffer.readline()\nos.write(1,b"\\x01")\nos.read(0,1)\n'
            if failure in ('post-swap','plugin-rollback') and entry.name == 'package/dist/cli.js':
                data += b'\nif (process.argv[2] === "--version") process.exitCode = 1\n'
            if failure == 'overlap' and entry.name == 'package/dist/cli.js':
                data += b"""
if (process.argv[2] === '--version' && process.argv[1].endsWith('/dist/cli.js')) {
  const fs = await import('node:fs')
  if (!fs.existsSync('overlap')) {
    fs.writeFileSync('overlap','')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,600)
  }
}
"""
            entry.size = len(data)
            out.addfile(entry,io.BytesIO(data))
    raw = stream.getvalue()
    manifest['dist'] = dict(tarball=base+'/openmodelbridge/-/openmodelbridge-'+version+'.tgz',
        integrity='sha512-'+base64.b64encode(hashlib.sha512(raw).digest()).decode())
    return manifest,raw

def offer(new, failure='ok'):
    global version,mode,doc,archive
    version,mode = new,failure
    doc,archive = package(version,failure)

class Registry(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        requests.append(self.path)
        if self.path=='/provider/v1/models':
            assert self.headers.get('authorization')=='Bearer synthetic-cc'
            content={'data':[dict(id='coder',supported_endpoints=['/messages'])]}
        elif self.path=='/routerplus/v1/models':
            assert self.headers.get('x-api-key')=='synthetic-rp'
            content={'data':[dict(id='coder',type='model')]}
        elif self.path=='/v1/serverless/models?use_cases=coding':
            assert self.headers.get('authorization')=='Bearer synthetic-fw'
            content={'data':[dict(kind='router',usage_identifier='auto')]}
        elif self.path.startswith('/v1/models'):
            assert self.headers.get('x-api-key') == 'synthetic-only'
            content = {'data':[dict(id='coder',type='text',features=['tool-use'],supported_endpoints=['/v1/messages'])]}
        else:
            assert 'authorization' not in self.headers and 'x-api-key' not in self.headers
            if mode=='offline' or (mode=='download' and self.path.endswith('.tgz')):
                self.send_error(503)
                return
            if self.path=='/openmodelbridge/latest':
                content=doc
            elif self.path=='/openmodelbridge':
                content={'name':'openmodelbridge','dist-tags':{'latest':version},'versions':{version:doc}}
            elif self.path.endswith('.tgz'):
                if mode=='slow':
                    waiting.set()
                    resume.wait(8)
                content=archive if mode!='corrupt' else b'corrupt'
            else:
                self.send_error(404)
                return
        data = content if isinstance(content,bytes) else json.dumps(content).encode()
        self.send_response(200)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        try: self.wfile.write(data)
        except OSError: pass

def connection(role='control'):
    import socket
    local, remote = socket.socketpair()
    def setup_fd():
        os.dup2(remote.fileno(), 3)
    client = sp.Popen([app/'dist/protected',role],cwd=app, preexec_fn=setup_fd,
                      close_fds=False, stdin=sp.DEVNULL, stdout=sp.DEVNULL)
    remote.close()
    local.settimeout(12)
    conn = http.client.HTTPConnection('127.0.0.1', 19003, timeout=12)
    conn.sock = local
    return conn,client

def control(op, **extra):
    if op=='connect':
        assert 'Key' in extra
        pid,fd=terminal.start('omb')
        try:
            def send(prompt, answer):
                text=''
                for _ in range(60):
                    text+=terminal.read(fd,.15)
                    if prompt in text:break
                assert prompt in text, text[-180:]
                os.write(fd,answer.encode()+b'\r')
            code=str(extra.get('Slot',18))
            send('Provider number',code)
            if code=='18':
                send('Provider name','Local')
                send('URL',extra['Base'])
                send('manual model IDs','m')
                send('without an API key','n')
            if not (app/'credentials.enc').exists():
                send('passphrase (hidden)','synthetic local vault phrase')
                send('Confirm passphrase','synthetic local vault phrase')
            send('API key (hidden)',extra['Key'])
            if code=='18':send('Model IDs from your provider','vendor/fixture')
            text=terminal.read(fd,2)
            assert 'refused' not in text, text[-180:]
        finally:
            terminal.stop(pid,fd)
        return control('status')
    conn,client=connection()
    try:
        conn.request('POST','/control',json.dumps(dict(Op=op,**extra)))
        res=conn.getresponse()
        assert res.status==200, (op,res.status)
        return json.load(res)
    finally:
        conn.close()
        client.wait(timeout=5)

def render():
    return sp.check_output(['node',app/'dist/cli.js','render'],input=json.dumps({
        'model':{'id':'omb/ci/coder'},'context_window':{'total_input_tokens':7,'total_output_tokens':8}}),text=True)

def version_now():
    return json.loads((app/'package.json').read_text())['version']

def expire():
    cache.write_text(json.dumps({'Checked':int(time.time())-21601}))

def automatic():
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(lambda _:control('catalog'),range(10)))
    for _ in range(60):
        if json.loads(cache.read_text())['Checked']>time.time()-30:return
        time.sleep(.05)
    raise AssertionError('no automatic check')

def update(expected):
    screen=dialog(['omb','update'],'Install this update?', 'y')
    assert expected in screen,(mode,screen[-220:])

offer(version)
server = ThreadingHTTPServer(('127.0.0.1',19009), Registry)
threading.Thread(target=server.serve_forever,daemon=True).start()
expire()
automatic()
automatic()
assert requests.count('/openmodelbridge/latest')==1,requests
text = render()
assert '7 tokens in / 8 tokens out' in text and 'Update available: v0.2.2 · omb update' in text,text
assert requests.count('/openmodelbridge/latest')==1
expire()
automatic()
assert requests.count('/openmodelbridge/latest')==2
assert run('omb','update').returncode!=0
assert 'independent interactive terminal' in dialog(
    ['env','CLAUDECODE=1','omb','update'],'independent interactive terminal','')
assert 'Install this update?' in dialog(['omb','update'],'Install this update?', 'n')
assert not any(r.endswith('.tgz') for r in requests)
# A model-facing mTLS identity cannot trigger a check or an installation.
seen=len(requests)
for op in ('latest','upgrade'):
    conn,client=connection('client')
    try:
        conn.request('POST','/control',json.dumps(dict(Op=op,Model=version)))
        assert conn.getresponse().status in (403,404)
    except (http.client.RemoteDisconnected,ConnectionResetError):
        pass
    finally:
        conn.close()
        client.wait(timeout=5)
assert len(requests)==seen
print('PASS: shared cache, six-hour expiry, status, non-interactive refusal and cancellation')

old = version_now()
assert control('upgrade', Model=version).get('Problem') == 'invalid'
assert version_now()==old and not any(r.endswith('.tgz') for r in requests)
print('PASS: missing Claude version rejected before download')
# Two idle launchers must block replacement, even without any inference.
children=[sp.Popen(['claude','-p'],stdin=sp.PIPE,stdout=sp.DEVNULL,stderr=sp.DEVNULL) for _ in range(2)]
try:
    time.sleep(1)
    assert all(c.poll() is None for c in children)
    update('Close all Claude sessions')
    assert 'Close all Claude sessions' in dialog(['npx','openmodelbridge','uninstall'],'Close all Claude sessions','')
    assert not control('status')['Frozen']
    assert all(c.poll() is None for c in children)
finally:
    for c in children:
        if c.poll() is None:c.terminate()
        c.wait(timeout=10)
print('PASS: two active sessions retained')

assert run('node',app/'dist/cli.js','status-line','off').returncode==0
assert 'statusLine' not in json.loads(settings.read_text())
initial = control('connect',Slot=1,Key='synthetic-only')
for slot, code in enumerate(['cc','rp','fw'], 2):
    initial=control('connect',Slot=slot,Key='synthetic-'+code)
initial = control('connect', Name='Local', Base='http://127.0.0.1:19121/v1',
                  Key='synthetic-local', Manual=True, Selected=['vendor/fixture'])
assert initial['Providers'][18]['Code'] == 'custom1'
assert initial['Available']==[True]*5+[False]*13+[True]
with ThreadPoolExecutor(4) as pool:
    ops=[('providers',''),('status-line','on'),('providers',''),('status-line','on')]
    assert all(pool.map(lambda args: run('node',cli,*args).returncode==0, ops))
installed=json.loads((app/'install.json').read_text())['installed']
visible=json.loads(settings.read_text())
assert installed['modelPicker']==visible['modelPicker'] and installed['modelPicker']['options']
assert installed['statusLine']==visible['statusLine'] and not (app/'preference.json').exists()
assert run('node',cli,'status-line','off').returncode==0
print('PASS: concurrent catalog and status changes agree on disk')
control('start',Session='fixture',Source='startup',Model='claude-sonnet-5-6')
for op in ('prepare','selection'):
    control(op,Session='fixture',From='claude-sonnet-5-6',Model='omb/ci/coder',Requested='omb/ci/coder',Source='picker')
history=profile/'projects/fixture/test.jsonl'
history.parent.mkdir(parents=True,exist_ok=True)
history.write_text('synthetic history')
auth=profile/'fixture-auth'
auth.write_text('synthetic identity')
tracked=[settings,stock,app/'state.json',app/'install.json',app/'credentials.enc',history,auth]
preserved=[p.read_bytes() for p in tracked]
def intact():
    assert preserved==[p.read_bytes() for p in tracked]
    assert launcher.is_symlink() and (home/'.local/bin/omb').is_symlink()
    assert 'synthetic-' not in (app/'state.json').read_text()
    assert control('status')['Available']==[True]*5+[False]*13+[True]
    assert control('status')['Unlocked']
    assert run('claude','--version').returncode==0

for failure,reason in [('download','Download failed'),('corrupt','integrity'),('incompatible','compatibility'),
                       ('wrong-repository','compatibility'),
                       ('launcher.js','compatibility'),('retire.js','compatibility'),
                       ('no-listener','previous version was retained'),
                       ('rollback','previous version was retained'),('post-swap','previous version was retained')]:
    offer(version,failure)
    update(reason)
    assert version_now()==old and control('status')['PID']==initial['PID']
    intact()
print('PASS: download failure, corruption, compatibility and repository refusal, failed gateway and post-swap rollback')
offer(version,'slow')
pid,fd=terminal.start('omb','update')
try:
    screen=''
    for _ in range(40):
        screen+=terminal.read(fd,.1)
        if 'Install this update?' in screen:break
    os.write(fd,b'y\r')
    assert waiting.wait(4)
finally:
    terminal.stop(pid,fd)
time.sleep(.4)
resume.set()
time.sleep(.6)
assert version_now()==old
intact()
offer(version,'offline')
expire()
automatic()
assert 'Update available' not in render()
assert 'Cannot reach npm' in dialog(['omb','update'],'Cannot reach npm','')
intact()
print('PASS: interrupted download and offline use')

# Submit a mutation over an existing connection to the retiring gateway
# while the permanent path smoke test runs. It must not outlive the snapshot.
def queued_change():
    conn,client=connection()
    conn.request('POST','/control','{"Op":"status"}')
    assert json.load(conn.getresponse())['PID']==initial['PID']
    conn.close()
    client.wait(timeout=5)
    conn,client=connection()
    for _ in range(1200):
        if (app/'overlap').exists():break
        time.sleep(.01)
    assert (app/'overlap').exists()
    try:
        conn.request('POST','/control','{"Op":"disable","Slot":1}')
        assert conn.getresponse().status!=200
    except (http.client.RemoteDisconnected,ConnectionResetError):
        pass
    finally:
        conn.close()
        client.wait(timeout=5)
offer(version,'overlap')
with ThreadPoolExecutor(1) as pool:
    pending=pool.submit(queued_change)
    update('Updated OpenModelBridge to v0.2.2')
    pending.result()
print('PASS: no mutation from the old gateway during handoff')
assert version_now()==version and control('status')['PID']!=initial['PID']
assert 'Update available' not in render()
intact()
for slot in range(1,5):control('refresh',Slot=slot)
assert control('refresh',Slot=18,Code='custom1')['Providers'][18]['Models']==['vendor/fixture']
print('PASS: independent custom key and manual selection survived handoff')
preserved=[p.read_bytes() for p in tracked]
assert 'up to date' in dialog(['omb','update'],'up to date','')
print('PASS: credentials, preferences, routing, profile, history and no-op update')
offer('0.2.3')
update('Updated OpenModelBridge to v0.2.3')
assert version_now()==version
intact()
control('refresh',Slot=1)
print('PASS: subsequent omb update via local registry')
assert 'Continue removal' in dialog(['npx','openmodelbridge','uninstall'],'Continue removal','cancel')
assert not control('status')['Frozen']
assert history.read_bytes()==preserved[-2] and settings.read_bytes()==preserved[0]
print('PASS: inference identity refused and interactive retirement still available')

# Simulate a changed native banner without installing or supporting another real CLI.
original.rename(saved)
try:
    original.write_text("""#!/bin/sh
[ "$1" != plugin ] || exec "$0.saved" "$@"
[ "$1" = --version ] || exit 1
echo '2.1.355 (Claude Code)'
""")
    original.chmod(0o755)
    assert run('claude','--version').returncode != 0
    assert 'Launch remains blocked' in dialog(['omb','update'],'Launch remains blocked','')
    for reason in ('ok','pin-only'):
        offer('0.2.4',reason)
        update('compatibility')
        assert version_now()=='0.2.3' and run('claude','--continue').returncode != 0
    preserved=[p.read_bytes() for p in tracked]
    offer('0.2.4','compatible-claude')
    update('Updated OpenModelBridge to v0.2.4')
    intact()
    assert run('claude','--version').stdout.startswith('2.1.355 ')
    control('refresh',Slot=1)
    original.write_text(original.read_text().replace('2.1.355','2.1.354'))
    assert run('claude','--version').returncode != 0
    offer('0.2.5')
    update('Updated OpenModelBridge to v0.2.5')
finally:
    saved.replace(original)
assert run('claude','--version').stdout.startswith('2.1.354 ')
print('PASS: Claude version drift, mismatched manifest/runtime rejection and omb recovery')

def menu(expected):
    pid,fd=terminal.start('env','IS_DEMO=1','claude')
    try:
        screen=terminal.read(fd,3)
        if 'trustthisfolder' in screen.lower().replace(' ',''):
            os.write(fd,b'\x1b[B')
            terminal.read(fd,.3)
            os.write(fd,b'\r')
            screen=terminal.read(fd,3)
        os.write(fd,b'/providers')
        terminal.read(fd,.4)
        os.write(fd,b'\r')
        screen+=terminal.read(fd,2)
        assert expected.replace(' ','') in screen.replace(' ',''), [
            marker for marker in ('bwrap','blocked','protected','Error','failed','Unable','Cannot',
                                    'OpenModelBridge','Claude','trust','plugin','provider','auth','API',
                                    'Sign in','network','permission','sandbox','startup','IPC','node')
            if marker.lower() in screen.lower()]
    finally:
        terminal.stop(pid,fd)
        time.sleep(.3)

prev_pid=control('status')['PID']
def plugin_snapshot():
    return {p.relative_to(app):p.read_bytes() for p in (app/'dist/plugin').rglob('*') if p.is_file()}
previous_plugin = plugin_snapshot()
for error in ('hash','missing','path','wrong-name','broken','empty','two-entries'):
    offer('0.2.6','plugin-'+error)
    update('compatibility')
    assert version_now()=='0.2.5' and control('status')['PID']==prev_pid and plugin_snapshot()==previous_plugin
print('PASS: inconsistent or invalid plugin rejected before replacement')
offer('0.2.6','plugin-rollback')
update('previous version was retained')
assert version_now()=='0.2.5' and control('status')['PID']==prev_pid
assert previous_plugin and plugin_snapshot()==previous_plugin
menu('Manage a provider.')
preserved=[p.read_bytes() for p in tracked]
offer('0.2.6','plugin-valid')
toggle('off')
update('Updated OpenModelBridge to v0.2.6')
intact()
assert directory() == directory(original) != str(profile)
toggle('on')
assert (app/'dist/plugin/hooks/extra.js').is_file()
assert json.loads((app/'dist/plugin/.claude-plugin/plugin.json').read_text())['version']=='0.2.0'
menu('Updated provider menu.')
control('refresh',Slot=1)
print('PASS: previous plugin ran after rollback and new /providers hook ran after update')
server.shutdown()
raise SystemExit(0)
