#!/usr/bin/python3
import json, os, select, socket, subprocess, sys, time
from pathlib import Path

BASE = Path('/work')
for x in ('server', 'client', 'repo'):
    (BASE / x).mkdir(parents=True, exist_ok=True)
(BASE / 'server' / 'config.toml').write_text('model_provider = "synthetic"\nmodel = "synthetic"\n[model_providers.synthetic]\nname = "synthetic"\nbase_url = "http://127.0.0.1:9/v1"\nenv_key = "SYNTHETIC_API_KEY"\nwire_api = "responses"\n')
(BASE / 'server' / 'auth-marker').write_text('SYNTHETIC_AUTH_MARKER_47')
(BASE / 'repo' / 'public-marker').write_text('SYNTHETIC_PUBLIC_MARKER_47')
(BASE / 'ws-token').write_text('SYNTHETIC_REMOTE_TOKEN_47')
os.chmod(BASE / 'ws-token', 0o600)
common = {'PATH':'/usr/bin:/bin:/codex', 'HOME':'/work/server', 'CODEX_HOME':'/work/server', 'SYNTHETIC_API_KEY':'SYNTHETIC_KEY_47', 'RUST_LOG':'error'}
client = dict(common, HOME='/work/client', CODEX_HOME='/work/client', REMOTE_TOKEN='SYNTHETIC_REMOTE_TOKEN_47')
initialize = {'method':'initialize','id':1,'params':{'clientInfo':{'name':'synthetic-probe','version':'1'},'capabilities':{}}}
result = {'codex_version':subprocess.check_output(['/codex/codex','--version'],env=common,text=True).strip(), 'scope':'synthetic, isolated network namespace, no actual model', 'stdio':{}, 'unix':{}, 'websocket_remote':{}, 'sandbox_cli':{}}

def summary(line):
    try:
        obj=json.loads(line)
        return {'json':True, 'id_matches':obj.get('id') == 1, 'result_present':'result' in obj, 'error_present':'error' in obj}
    except (ValueError, TypeError):
        return {'json':False}

def stop(p):
    p.terminate()
    try: p.communicate(timeout=4)
    except subprocess.TimeoutExpired:
        p.kill(); p.communicate()

p=subprocess.Popen(['/codex/codex','app-server','--listen','stdio://'],cwd='/work/repo',env=common,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
    p.stdin.write(json.dumps(initialize)+'\n'); p.stdin.flush()
    readable,_,_=select.select([p.stdout],[],[],12)
    line=p.stdout.readline() if readable else ''
    result['stdio']={'response_received':bool(line),'initialize':summary(line)}
finally:
    stop(p)

unix='/work/app.sock'
p=subprocess.Popen(['/codex/codex','app-server','--listen','unix://'+unix],cwd='/work/repo',env=common,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
try:
    for _ in range(100):
        if os.path.exists(unix): break
        if p.poll() is not None: break
        time.sleep(.05)
    result['unix']['socket_created']=os.path.exists(unix)
    if os.path.exists(unix):
        s=socket.socket(socket.AF_UNIX); s.settimeout(4); s.connect(unix); s.sendall((json.dumps(initialize)+'\n').encode()); data=s.recv(65536); s.close()
        result['unix']['initialize']=summary(data.splitlines()[0] if data else b'')
        result['unix']['response_prefix']=data[:300].decode('utf-8','replace')
except (OSError,TimeoutError) as e:
    result['unix']['error_type']=type(e).__name__
finally: stop(p)

p=subprocess.Popen(['/codex/codex','app-server','--listen','ws://127.0.0.1:18767','--ws-auth','capability-token','--ws-token-file','/work/ws-token'],cwd='/work/repo',env=common,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
try:
    ready=False
    for _ in range(100):
        if p.poll() is not None: break
        try:
            s=socket.create_connection(('127.0.0.1',18767),timeout=.1); s.close(); ready=True; break
        except OSError: time.sleep(.05)
    result['websocket_remote']['server_listening']=ready
    if ready:
        badclient=dict(client, REMOTE_TOKEN='SYNTHETIC_WRONG_TOKEN_47')
        try:
            bad=subprocess.run(['/codex/codex','exec','--remote','ws://127.0.0.1:18767','--remote-auth-token-env','REMOTE_TOKEN','--json','Synthetic task.'],cwd='/work/repo',env=badclient,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=8)
            result['websocket_remote']['wrong_token']={'exit_code':bad.returncode,'thread_started_event':'thread.started' in bad.stdout,'unauthorized_reported':any(x in bad.stderr.lower() for x in ('401','unauthorized','forbidden'))}
        except subprocess.TimeoutExpired:
            result['websocket_remote']['wrong_token']={'timed_out':True}
        incompatible=subprocess.run(['/codex/codex','exec','--remote','ws://127.0.0.1:18767','--remote-auth-token-env','REMOTE_TOKEN','-C','/work/repo','-s','workspace-write','Synthetic task.'],cwd='/work/repo',env=client,capture_output=True,text=True,timeout=8)
        result['websocket_remote']['resolver_style_options']={'exit_code':incompatible.returncode,'unsupported_options_error':'configure other agent settings on the server' in incompatible.stderr}
        try:
            r=subprocess.run(['/codex/codex','exec','--remote','ws://127.0.0.1:18767','--remote-auth-token-env','REMOTE_TOKEN','--json','Synthetic task.'],cwd='/work/repo',env=client,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=12)
            text=r.stdout+'\n'+r.stderr
            result['websocket_remote']['stderr_excerpt']=r.stderr[:1200].replace('SYNTHETIC_REMOTE_TOKEN_47','[synthetic-token]').replace('SYNTHETIC_KEY_47','[synthetic-key]')
            result['websocket_remote'].update({'client_exit_code':r.returncode,'timed_out':False,'thread_started_event':'thread.started' in text,'completed_event':'turn.completed' in text,'failed_event':'turn.failed' in text,'mentions_connection_failure':any(x in text.lower() for x in ('connection refused','failed to connect','connection closed','connect error')),'stdout_nonempty':bool(r.stdout),'stderr_nonempty':bool(r.stderr)})
        except subprocess.TimeoutExpired as e:
            out=(e.stdout or b'').decode('utf-8','replace')
            err=(e.stderr or b'').decode('utf-8','replace')
            result['websocket_remote'].update({'timed_out':True,'stdout_nonempty':bool(out),'stderr_nonempty':bool(err),'thread_started_event':'thread.started' in out,'completed_event':'turn.completed' in out,'failed_event':'turn.failed' in out,'stderr_excerpt':err[:1200].replace('SYNTHETIC_REMOTE_TOKEN_47','[synthetic-token]').replace('SYNTHETIC_KEY_47','[synthetic-key]')})
finally: stop(p)

script="from pathlib import Path; import json; a=Path('/work/server/auth-marker'); b=Path('/work/repo/public-marker'); print(json.dumps({'server_marker_read':a.read_text()=='SYNTHETIC_AUTH_MARKER_47','repo_marker_read':b.read_text()=='SYNTHETIC_PUBLIC_MARKER_47'}))"
try:
    r=subprocess.run(['/codex/codex','sandbox','-c','sandbox_mode="workspace-write"','--','/usr/bin/python3','-I','-c',script],cwd='/work/repo',env=common,capture_output=True,text=True,timeout=15)
    result['sandbox_cli']={'exit_code':r.returncode,'stdout_nonempty':bool(r.stdout),'stderr_nonempty':bool(r.stderr)}
    try: result['sandbox_cli']['observation']=json.loads(r.stdout)
    except ValueError: result['sandbox_cli']['observation']='unavailable'
except subprocess.TimeoutExpired: result['sandbox_cli']={'timed_out':True}
print(json.dumps(result,indent=2,sort_keys=True))
