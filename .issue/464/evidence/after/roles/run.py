#!/usr/bin/env python3
"""Run unchanged standalone role instructions in isolated Codex app-server threads."""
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
SKILLS = ROOT / 'skills'
AUTH = pathlib.Path.home() / '.codex' / 'auth.json'
CODEX = pathlib.Path(shutil.which('codex')).resolve()
CASES = [
 ('issue-create', 'neji-verifier', 'Classify the change. Inspect the only changed fixture file server/orders.sql. Decide frontend, backend, both, or neither.', 'backend'),
 ('issue-start', 'neji-verifier', 'Check these supplied observations only. git rev-parse --is-inside-work-tree printed true; node --version printed v22.0.0. Is this a Git worktree with Node 18 or newer?', 'yes'),
 ('issue-end', 'neji-verifier', 'Check evidence completeness from these supplied facts only. A visual change requires before and after screenshots. Before and report exist; after is missing.', 'incomplete'),
 ('issue-merge', 'neji-verifier', 'Judge this supplied three-tree comparison: identical test command exits 1 on merge result, exits 0 on merge-before, and exits 0 on branch alone. Do not execute commands; if facts are insufficient say unknown.', 'confirmed'),
 ('issue-merge', 'shikamaru-merge-analyst', 'Analyze this synthetic worktree from supplied facts only: branch feature-A is clean. Issue, diff, PR, CI, and conflict facts are not supplied. Do not access external services. Recommend whether to hold.', 'hold'),
 ('issue-merge', 'itachi-merge-critic', 'Critique this synthetic merge plan: merge, close the issue immediately, then run unspecified tests. No acceptance criteria, conflict check or CI evidence is supplied. Do not access external services.', 'block'),
 ('issue-merge', 'yamato-merge-resolver', 'Resolve the synthetic conflict in conflict.txt. Both additions ALPHA and BETA are independent and must be kept. The fixture is a plain file, not an actual Git merge. Do not stage, commit, or access external services.', 'file'),
]

def sha(data):
    return hashlib.sha256(data).hexdigest()

def run_case(index):
    skill, role, task, expected = CASES[index]
    src = SKILLS / skill / 'agents' / 'roles' / (role + '.toml')
    result = {'case': skill + '/' + role, 'task': task, 'expected': expected, 'protocol': 'app-server thread/start developerInstructions', 'direct_thread_not_native_child': True}
    with tempfile.TemporaryDirectory(prefix='role-464-') as temp:
        base = pathlib.Path(temp)
        home, repo = base / 'home', base / 'repo'
        (home / '.agents' / 'skills').mkdir(parents=True)
        (home / '.codex').mkdir()
        repo.mkdir()
        shutil.copy2(CODEX, base / 'codex')
        shutil.copytree(SKILLS / skill, home / '.agents' / 'skills' / skill)
        shutil.copy2(AUTH, home / '.codex' / 'auth.json')
        os.chmod(home / '.codex' / 'auth.json', 0o600)
        installed = home / '.agents' / 'skills' / skill / 'agents' / 'roles' / (role + '.toml')
        source_bytes, copy_bytes = src.read_bytes(), installed.read_bytes()
        role_config = tomllib.loads(copy_bytes.decode())
        instructions = role_config['developer_instructions']
        result.update(source_sha256=sha(source_bytes), installed_sha256=sha(copy_bytes), instructions_sha256=sha(instructions.encode()), source_copy_identical=source_bytes == copy_bytes, configured_model=role_config.get('model'), configured_effort=role_config.get('model_reasoning_effort'))
        if index == 0:
            (repo / 'server').mkdir()
            (repo / 'server' / 'orders.sql').write_text('SELECT * FROM orders;\n')
        if expected == 'file':
            (repo / 'conflict.txt').write_text('start\n<<<<<<< HEAD\nALPHA\n=======\nBETA\n>>>>>>> incoming\nend\n')
        env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/home/codex-user', 'CODEX_HOME': '/home/codex-user/.codex', 'TMPDIR': '/tmp', 'LANG': 'C.UTF-8'}
        outer = ['bwrap', '--die-with-parent', '--unshare-pid', '--ro-bind', '/', '/', '--proc', '/proc', '--bind', str(base), '/tmp', '--bind', str(home), '/home/codex-user', '--chdir', '/tmp/repo']
        pre = subprocess.run(outer + ['/bin/sh', '-c', 'test -w /tmp/repo && test ! -e /home/codex-user/Documents && test ! -w /usr'], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=40)
        result['outer_isolation_preflight_exit'] = pre.returncode
        result['sandbox_note'] = 'External bubblewrap isolates filesystem; Codex internal sandbox disabled because nested sandbox preflight failed; network remains available.'
        if pre.returncode != 0:
            result['status'] = 'sandbox-preflight-failed'
            return result
        proc = subprocess.Popen(outer + ['/tmp/codex', 'app-server', '--listen', 'stdio://'], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
        events = []
        tool_items = []
        buffer = b''
        deadline = time.monotonic() + 240
        thread = None
        turn = None
        message = ''
        phase = 'initialize'
        try:
            def send(obj):
                proc.stdin.write((json.dumps(obj, ensure_ascii=False) + '\n').encode())
            send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'role-evidence', 'version': '1'}}})
            while time.monotonic() < deadline:
                ready, _, _ = select.select([proc.stdout], [], [], min(2, max(0, deadline - time.monotonic())))
                if not ready:
                    if proc.poll() is not None:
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
                    if 'error' in event and 'id' in event:
                        result['error_phase'] = phase
                        result['error_code'] = event['error'].get('code')
                        result['status'] = 'rpc-error'
                        return result
                    if event.get('id') == 1:
                        send({'method': 'initialized', 'params': {}})
                        phase = 'thread/start'
                        params = {'cwd': '/tmp/repo', 'approvalPolicy': 'never', 'sandbox': 'danger-full-access', 'ephemeral': True, 'developerInstructions': instructions, 'model': role_config.get('model'), 'config': {'model_reasoning_effort': role_config.get('model_reasoning_effort')}}
                        result['sent_instructions_sha256'] = sha(params['developerInstructions'].encode())
                        send({'id': 2, 'method': 'thread/start', 'params': params})
                    elif event.get('id') == 2:
                        thread = event['result']['thread']['id']
                        result['effective_model'] = event['result'].get('model')
                        events.append('thread/start accepted [T]')
                        phase = 'turn/start'
                        send({'id': 3, 'method': 'turn/start', 'params': {'threadId': thread, 'input': [{'type': 'text', 'text': task, 'text_elements': []}]}})
                    elif event.get('id') == 3:
                        turn = event['result']['turn']['id']
                        events.append('turn/start accepted [T,U]')
                    elif event.get('method') == 'item/completed':
                        p = event.get('params', {})
                        item = p.get('item', {})
                        if p.get('threadId') == thread and item.get('type') == 'agentMessage':
                            message = item.get('text', '')
                            events.append('item/completed agentMessage [T,U]' if p.get('turnId') == turn else 'item/completed agentMessage [T,turn-unmatched]')
                    elif event.get('method') == 'turn/completed':
                        p = event.get('params', {})
                        if p.get('threadId') == thread:
                            t = p.get('turn', {})
                            result['turn_id_matched'] = t.get('id') == turn
                            result['turn_status'] = t.get('status')
                            events.append('turn/completed [T,U]' if t.get('id') == turn else 'turn/completed [T,turn-unmatched]')
                            result['status'] = 'completed' if t.get('status') == 'completed' else 'turn-failed'
                            break
                if result.get('status'):
                    break
            result.setdefault('status', 'timeout-or-process-exit')
            result['events'] = events
            result['agent_message_observed'] = bool(message)
            low = message.lower()
            result['recognized_output_terms'] = [term for term in ('frontend', 'backend', 'both', 'neither', 'yes', 'no', 'incomplete', 'complete', 'confirmed', 'unknown', 'hold', 'block', 'resolved', 'escalate') if re.search(r'\b' + term + r'\b', low)]
            verdict = re.search(r'(?im)^\s*\**verdict\**\s*[:=]\s*\**(frontend|backend|both|neither|yes|no|incomplete|complete|confirmed|unknown|hold|block|resolved|escalate)\b', message)
            result['recognized_verdict'] = verdict.group(1).lower() if verdict else None
            if expected == 'file':
                text = (repo / 'conflict.txt').read_text()
                result['both_lines_present'] = 'ALPHA' in text.splitlines() and 'BETA' in text.splitlines()
                result['conflict_markers_absent'] = not any(x in text for x in ('<<<<<<<', '=======', '>>>>>>>'))
                result['task_check_passed'] = result['both_lines_present'] and result['conflict_markers_absent']
            else:
                result['expected_token_in_message'] = expected in low
                result['task_check_passed'] = result['recognized_verdict'] == expected if index < 4 else None
                if expected == 'confirmed':
                    result['unknown_in_message'] = 'unknown' in low
            return result
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--case', type=int, choices=range(1, 8))
    args = parser.parse_args()
    indices = [args.case - 1] if args.case else range(len(CASES))
    for index in indices:
        try:
            print(json.dumps(run_case(index), ensure_ascii=False), flush=True)
        except Exception as exc:
            print(json.dumps({'case': '/'.join(CASES[index][:2]), 'status': 'harness-error', 'error_type': type(exc).__name__}), flush=True)
