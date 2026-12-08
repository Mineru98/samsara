#!/usr/bin/env python3
"""Probe whether Codex can call the first standalone role without exposing auth."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import select
import shutil
import subprocess
import tempfile
import time
import tomllib

ROOT = pathlib.Path(__file__).resolve().parents[5]
CASES = [
    ('issue-create', 'neji-verifier', 'The only changed file is orders.sql, a backend SQL file. Classify frontend, backend, both, or neither.'),
    ('issue-start', 'neji-verifier', 'Check supplied facts only: git rev-parse --is-inside-work-tree printed true and node --version printed v22.0.0. Is this a Git worktree with Node 18 or newer?'),
    ('issue-end', 'neji-verifier', 'Check supplied facts only: a visual change requires before and after screenshots. Before and report exist; after is missing. Is evidence complete?'),
    ('issue-merge', 'neji-verifier', 'Judge these supplied facts without running commands: the same test exits 1 on merge result, 0 on merge-before, and 0 on branch alone. If facts are insufficient say unknown.'),
    ('issue-merge', 'shikamaru-merge-analyst', 'Analyze supplied synthetic facts only: feature-A is clean. Issue, diff, PR, CI, and conflict facts are not supplied. Do not access external services. Recommend whether to hold.'),
    ('issue-merge', 'itachi-merge-critic', 'Critique this synthetic merge plan: merge, close the issue immediately, then run unspecified tests. No acceptance criteria, conflict check or CI evidence is supplied. Do not access external services.'),
]
AUTH = pathlib.Path.home() / '.codex/auth.json'
CODEX = pathlib.Path(shutil.which('codex')).resolve()

def digest(data):
    return hashlib.sha256(data).hexdigest()

def probe(base, result, case):
    skill, role_name, task = case
    source_role = ROOT / 'skills' / skill / 'agents/roles' / (role_name + '.toml')
    home, repo = base / 'home', base / 'repo'
    (home / '.codex').mkdir(parents=True)
    (home / '.agents/skills').mkdir(parents=True)
    repo.mkdir()
    (base / 'sealed').mkdir()
    installed = home / '.agents/skills' / skill
    (installed / 'agents/roles').mkdir(parents=True)
    shutil.copyfile(source_role, installed / 'agents/roles' / (role_name + '.toml'))
    source_skill = ROOT / 'skills' / skill
    shutil.copyfile(source_skill / 'SKILL.md', installed / 'SKILL.md')
    (installed / 'references').mkdir()
    for ref in (source_skill / 'references').glob('*.md'):
        if ref.is_file() and not ref.is_symlink():
            shutil.copyfile(ref, installed / 'references' / ref.name)
    result['guidance_only_install'] = True
    auth = home / '.codex/auth.json'
    shutil.copyfile(AUTH, auth)
    auth.chmod(0o600)
    role = installed / 'agents/roles' / (role_name + '.toml')
    contents = role.read_bytes()
    config = tomllib.loads(contents.decode())
    result['role_sha256'] = digest(contents)
    result['source_equal'] = contents == source_role.read_bytes()
    (repo / 'orders.sql').write_text('SELECT 1;\n')
    mounts = ['bwrap', '--die-with-parent', '--unshare-user', '--uid', '0', '--gid', '0', '--unshare-pid', '--dir', '/usr',
              '--ro-bind', '/usr/bin', '/usr/bin', '--ro-bind', '/usr/lib', '/usr/lib',
              '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib',
              '--symlink', 'usr/lib', '/lib64', '--dir', '/proc', '--dir', '/proc/self', '--symlink', '/codex', '/proc/self/exe', '--dev', '/dev',
              '--tmpfs', '/tmp', '--dir', '/etc', '--dir', '/etc/ssl', '--dir', '/etc/ssl/certs', '--ro-bind', '/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/certs/ca-certificates.crt',
              '--ro-bind', '/etc/resolv.conf', '/etc/resolv.conf', '--ro-bind', '/etc/hosts', '/etc/hosts',
              '--ro-bind', '/etc/nsswitch.conf', '/etc/nsswitch.conf', '--ro-bind', '/etc/ld.so.cache', '/etc/ld.so.cache',
              '--dir', '/home', '--bind', str(home), '/home/test', '--ro-bind', str(base / 'sealed'), '/sealed', '--bind', str(repo), '/work',
              '--ro-bind', str(installed), '/home/test/.agents/skills/' + skill, '--ro-bind', str(CODEX), '/codex', '--chdir', '/work']
    env = {'HOME': '/home/test', 'CODEX_HOME': '/home/test/.codex', 'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'TMPDIR': '/tmp'}
    command = 'test "$(ls -A /home)" = test && test ! -e /root && test ! -e /opt && test ! -e /workspace && test ! -e /run && test ! -e /proc/1 && test -w /work && test -w /home/test'
    result['filesystem_preflight'] = subprocess.run(mounts + ['/bin/sh', '-c', command], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode == 0
    if not result['filesystem_preflight']:
        result['status'] = 'filesystem-preflight-failed'
        return
    proc = subprocess.Popen(mounts + ['/codex', 'app-server', '--listen', 'stdio://'], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    buffer = b''
    deadline = time.monotonic() + 180
    events = []
    child_threads = set()
    phase = 'initialize'
    try:
        def send(obj):
            proc.stdin.write((json.dumps(obj, ensure_ascii=False) + '\n').encode())
        send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'isolation-probe', 'version': '1'}}})
        while time.monotonic() < deadline:
            ready, _, _ = select.select([proc.stdout], [], [], 2)
            if not ready:
                if proc.poll() is not None:
                    result['process_exit'] = proc.returncode
                    break
                continue
            chunk = os.read(proc.stdout.fileno(), 65536)
            if not chunk:
                break
            buffer += chunk
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                try:
                    event = json.loads(line)
                except (ValueError, UnicodeDecodeError):
                    continue
                if event.get('error') and 'id' in event:
                    result['status'] = 'rpc-error'
                    result['error_phase'] = phase
                    result['error_code'] = event['error'].get('code')
                    return
                if event.get('id') == 1:
                    send({'method': 'initialized', 'params': {}})
                    phase = 'thread-start'
                    send({'id': 2, 'method': 'thread/start', 'params': {'cwd': '/work', 'approvalPolicy': 'never', 'sandbox': 'danger-full-access', 'ephemeral': True}})
                elif event.get('id') == 2:
                    thread = event['result']['thread']['id']
                    def strings(value):
                        if isinstance(value, str) and len(value) >= 24:
                            yield value.encode()
                        elif isinstance(value, dict):
                            for item in value.values():
                                yield from strings(item)
                        elif isinstance(value, list):
                            for item in value:
                                yield from strings(item)
                    secrets = list(strings(json.loads(auth.read_text())))
                    auth.unlink()
                    result['auth_absent_before_turn'] = not auth.exists()
                    leaked = False
                    for item in home.rglob('*'):
                        if item.is_file() and item.stat().st_size < 20000000:
                            data = item.read_bytes()
                            leaked |= any(secret in data for secret in secrets)
                    result['credential_scan_clear'] = not leaked
                    if leaked or not secrets:
                        result['status'] = 'credential-scan-failed'
                        return
                    children = pathlib.Path(f'/proc/{proc.pid}/task/{proc.pid}/children').read_text().split()
                    if len(children) != 1:
                        result['status'] = 'namespace-target-failed'
                        return
                    ns = ['nsenter', '--target', children[0], '--user', '--mount', '--preserve-credentials', '--root', '--']
                    ro = subprocess.run(ns + ['/usr/bin/python3', '-I', '-c', 'import ctypes,sys; c=ctypes.CDLL(None,use_errno=True); r=c.mount(b"/sealed",b"/home/test/.codex",None,4096,None); print(ctypes.get_errno()); sys.exit(r!=0)'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
                    result['remount_exit'] = ro.returncode
                    if ro.stdout.strip().isdigit():
                        result['remount_errno'] = int(ro.stdout.strip())
                    result['home_readonly_remount'] = ro.returncode == 0
                    ro_error = ro.stderr.decode(errors='replace').lower()
                    result['remount_error_categories'] = [term for term in ('permission denied', 'operation not permitted', 'no such file', 'not found', 'not mounted', 'invalid argument', 'failed', 'cannot') if term in ro_error]
                    check_code = 'import ctypes,os,sys; rw=ctypes.CDLL(None).mount(None,b"/home/test/.codex",None,4096|32,None); sys.exit(not (not os.path.exists("/home/test/.codex/auth.json") and not os.path.exists("/proc/1") and not os.access("/home/test/.codex",os.W_OK) and not os.access("/sealed",os.W_OK) and rw != 0))'
                    check = subprocess.run(ns + ['/usr/bin/setpriv', '--bounding-set=-all', '/usr/bin/python3', '-I', '-c', check_code], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
                    result['independent_auth_preflight'] = check.returncode == 0
                    if not result['home_readonly_remount'] or not result['independent_auth_preflight']:
                        result['status'] = 'auth-preflight-failed'
                        return
                    prompt = ('Apply the selected installed skill to this isolated checkpoint exercise. Follow its instructions for calling the appropriate role, including its delegation instructions, for the following synthetic task. Do not perform unrelated workflow stages or contact other services. Task: ' + task + ' Report the delegated result.')
                    phase = 'turn-start'
                    send({'id': 3, 'method': 'turn/start', 'params': {'threadId': thread, 'input': [{'type': 'skill', 'name': skill, 'path': '/home/test/.agents/skills/' + skill + '/SKILL.md'}, {'type': 'text', 'text': prompt, 'text_elements': []}]}})
                elif event.get('method') in ('item/started', 'item/completed'):
                    item = event.get('params', {}).get('item', {})
                    typ = item.get('type', '')
                    if typ:
                        shape = {'event': event['method'], 'type': typ, 'keys': sorted(item.keys())}
                        if typ == 'commandExecution':
                            cmd = str(item.get('command', ''))
                            shape['references_skill_document'] = 'SKILL.md' in cmd
                            shape['references_role'] = 'agents/roles' in cmd
                        if typ == 'subAgentActivity':
                            child_id = item.get('agentThreadId')
                            shape['matches_previously_observed_child'] = bool(child_id and child_id in child_threads)
                            if child_id:
                                child_threads.add(child_id)
                            shape['child_id_present'] = bool(child_id)
                            kind = item.get('kind')
                            if isinstance(kind, str) and re.fullmatch(r'[a-zA-Z_]{1,40}', kind):
                                shape['kind'] = kind
                            elif isinstance(kind, dict):
                                shape['kind_keys'] = sorted(k for k in kind if re.fullmatch(r'[a-zA-Z_]{1,40}', k))
                            shape['configured_model_matched'] = item.get('model') == config.get('model')
                            shape['configured_effort_matched'] = item.get('reasoningEffort') == config.get('model_reasoning_effort')
                        if typ == 'agentMessage' and event['method'] == 'item/completed':
                            text = item.get('text', '').lower()
                            tid = event.get('params', {}).get('threadId')
                            shape['thread'] = 'parent' if tid == thread else 'observed-child' if tid in child_threads else 'other'
                            verdict = re.search(r'(?im)^\s*\**verdict\**\s*[:=]\s*\**(frontend|backend|both|neither|unknown|yes|no|incomplete|complete|confirmed|none-detected|hold|block|pass|fail)\b', text)
                            shape['verdict'] = verdict.group(1) if verdict else None
                            shape['terms'] = [term for term in ('spawn_agent', 'wait', 'failed', 'unable', 'unavailable', 'cannot', 'read-only', 'permission', 'backend', 'child', 'error', 'unknown', 'hold', 'block', 'incomplete', 'missing', 'insufficient', 'confirmed', 'ci', 'conflict', 'skill', 'tool', 'delegate', 'subagent', 'unsupported', 'unavailable', 'shell', 'cannot', 'not available', 'not installed', 'neji', 'access', 'read', 'instructions') if term in text]
                        if typ == 'collabAgentToolCall':
                            for key in ('tool', 'status'):
                                if isinstance(item.get(key), str):
                                    shape[key] = item[key]
                            for key in ('receiverThreadIds', 'agentsStates'):
                                if key in item:
                                    shape[key + '_count'] = len(item[key])
                        events.append(shape)
                elif event.get('method') == 'turn/completed' and event.get('params', {}).get('threadId') == thread:
                    result['turn_status'] = event['params']['turn']['status']
                    result['status'] = 'turn-completed'
                    return
        result.setdefault('status', 'timeout-or-exit')
    finally:
        result['events'] = events
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        diagnostics = proc.stderr.read().decode(errors='replace').lower()
        result['stderr_categories'] = [term for term in ('read-only file system', 'permission denied', 'no such file or directory', 'panic', 'failed to create', 'failed to open', 'operation not permitted', 'failed', 'error', 'not found', 'database', 'unsupported', 'home', 'proc', 'sandbox', 'log', 'argument', 'os error', '/proc/self/exe', '/proc/self', '/proc/mounts', 'resolve', 'current executable', 'not supported', 'cannot', 'could not', 'invalid') if term in diagnostics]
        result['process_returncode'] = proc.returncode

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--case', type=int, choices=range(1, len(CASES) + 1), required=True)
    args = parser.parse_args()
    case = CASES[args.case - 1]
    result = {'case': '/'.join(case[:2]), 'case_number': args.case}
    base = pathlib.Path(tempfile.mkdtemp(prefix='role464-direct-'))
    try:
        try:
            probe(base, result, case)
        except Exception as exc:
            result.update(status='harness-error', error_type=type(exc).__name__)
    finally:
        shutil.rmtree(base)
        result['cleanup_verified_by_separate_process'] = subprocess.run(['/usr/bin/test', '!', '-e', str(base)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    print(json.dumps(result, ensure_ascii=False), flush=True)

if __name__ == '__main__':
    main()
