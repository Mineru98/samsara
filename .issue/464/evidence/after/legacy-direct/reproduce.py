#!/usr/bin/env python3
"""Run catalog and sandbox checks without allowing a Codex model invocation."""
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parents[5]
t = pathlib.Path(sys.argv[1]).resolve()
assert t.is_dir() and not any(t.iterdir())
auth = pathlib.Path.home() / '.codex' / 'auth.json'
result = {'model_invocation_allowed': False, 'synthetic_repository': True}
def terminate(signum, frame):
    raise SystemExit(128 + signum)
for sig in (signal.SIGTERM, signal.SIGHUP):
    signal.signal(sig, terminate)
env = {'HOME': str(t / 'home'), 'CODEX_HOME': str(t / 'home' / '.codex'),
       'PATH': str(t / 'bin') + ':/usr/bin:/bin', 'LANG': 'C.UTF-8'}

def run(args, timeout=90, cwd=None):
    p = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout)
        return p.returncode, out.decode(errors='replace'), err.decode(errors='replace')
    except BaseException:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        p.communicate()
        raise

def resolver(label):
    trace = t / (label + '.trace')
    argv = ['strace', '-f', '-e', 'trace=execve,exit_group', '-s', '1024', '-o', str(trace),
            '/usr/bin/node', str(root / 'skills/issue-merge/scripts/issue-merge.mjs'),
            'resolver', 'run', '--worktree', str(t / 'repo'), '--step', '1',
            '--prompt-file', str(t / 'prompt.txt'), '--out', str(t / 'response.txt'), '--runner', 'codex']
    code, out, err = run(argv, 150, t / 'repo')
    item = {'resolver_exit': code}
    try:
        data = json.loads(out)
        item['ok'] = data.get('ok')
        item['code'] = data.get('code')
        error = data.get('error', '')
    except ValueError:
        error = err
    if 'sol 계열 모델이 없다' in error:
        item['failure'] = 'real catalog contains no matching visible sol model'
    elif 'astra 계열 모델이 없다' in error:
        item['failure'] = 'real catalog contains no matching visible astra model'
    elif error:
        item['failure'] = 'other error, details withheld'
    text = trace.read_text(errors='replace') if trace.exists() else ''
    calls = {}
    for line in text.splitlines():
        m = re.match(r'(\d+) execve\("[^"]*/vendor/[^"]*/codex/codex", \[(.*?)\], .* = 0', line)
        if m:
            pid, args = m.groups()
            for key, marker in [('catalog', '"debug", "models"'), ('help', '"sandbox", "--help"'),
                                ('sandbox_linux', '"sandbox", "linux"'), ('exec_binary', '"exec", "-C"')]:
                if marker in args:
                    ends = re.findall(r'^' + pid + r'\s+\+\+\+ exited with (\d+) \+\+\+$', text, re.M)
                    calls[key] = int(ends[-1]) if ends else None
                    if key == 'sandbox_linux':
                        try:
                            argv = json.loads('[' + args + ']')
                            item['sandbox_linux_arguments_match'] = argv[1:] == ['sandbox', 'linux', '-c', 'sandbox_mode="workspace-write"', '--', 'true']
                        except ValueError:
                            item['sandbox_linux_arguments_match'] = False
    item['actual_binary_exits'] = calls
    item['exec_wrapper_blocked'] = (t / 'blocked').exists()
    return item

try:
    for d in ('home/.codex', 'bin', 'install', 'cache', 'repo'):
        (t / d).mkdir(parents=True, exist_ok=True)
    code, _, _ = run(['/usr/bin/npm', 'install', '--prefix', str(t / 'install'), '--cache', str(t / 'cache'),
                       '--userconfig', '/dev/null', '--registry=https://registry.npmjs.org',
                       '--no-audit', '--no-fund', '--ignore-scripts', '--no-save', '@openai/codex@0.130.0'], 180)
    result['npm_install_exit'] = code
    if code != 0:
        raise RuntimeError('package installation failed')
    binpath = next((t / 'install/node_modules').glob('@openai/codex-linux-*/vendor/*/codex/codex'))
    shutil.copyfile(auth, t / 'home/.codex/auth.json')
    os.chmod(t / 'home/.codex/auth.json', 0o600)
    wrapper = t / 'bin/codex'
    wrapper.write_text('#!/bin/sh\nif [ "$1" = exec ]; then : > "' + str(t / 'blocked') + '"; exit 125; fi\nexec "' + str(binpath) + '" "$@"\n')
    wrapper.chmod(0o700)
    result['codex_version_exit'], version, _ = run(['codex', '--version'])
    result['codex_version'] = version.strip() if re.fullmatch(r'codex-cli 0\.130\.0\s*', version) else 'unexpected version'
    c, _, _ = run(['git', 'init', '-q', str(t / 'repo')])
    if c: raise RuntimeError('fixture git initialization failed')
    git_wrapper = t / 'bin/git'
    git_wrapper.write_text('#!/bin/sh\nif [ "$1" = rev-parse ] && [ "$2" = --verify ] && [ "$3" = HEAD ]; then printf "%040d\\n" 0; exit 0; fi\nexec /usr/bin/git "$@"\n')
    git_wrapper.chmod(0o700)
    result['fixture_head'] = 'git wrapper supplies synthetic HEAD only; no Git commit is created'
    (t / 'prompt.txt').write_text('Do not read or modify files. Reply with exactly OK.\n')
    cat_code, catalog_out, _ = run(['codex', 'debug', 'models'], 90, t / 'repo')
    result['catalog_with_auth_file_exit'] = cat_code
    catalog = json.loads(catalog_out) if cat_code == 0 else None
    if catalog is not None:
        def matches(family):
            pattern = re.compile(r'^gpt-\d+(?:\.\d+)*-' + family + '$')
            return sum(1 for x in catalog.get('models', []) if x.get('visibility') != 'hide' and pattern.fullmatch(x.get('slug', x.get('id', '')) or ''))
        result['catalog_with_auth_file_matching_families'] = {f: matches(f) for f in ('sol', 'astra')}
    result['real_catalog_resolver'] = resolver('real')
    if catalog and catalog.get('models'):
        a = catalog['models'][0].copy()
        b = a.copy()
        a['slug'], b['slug'] = 'gpt-9-sol', 'gpt-9-astra'
        (t / 'fixture.json').write_text(json.dumps({'models': [a, b]}))
        (t / 'home/.codex/config.toml').write_text('model_catalog_json = "' + str(t / 'fixture.json') + '"\n')
        (t / 'blocked').unlink(missing_ok=True)
        result['synthetic_catalog_resolver'] = resolver('fixture')
    c, status, _ = run(['git', '-C', str(t / 'repo'), 'status', '--porcelain'])
    result['synthetic_repository_clean'] = c == 0 and not status.strip()
except Exception as e:
    result['harness_failure'] = type(e).__name__ + ': ' + str(e) if isinstance(e, RuntimeError) else type(e).__name__
finally:
    try:
        (t / 'home/.codex/auth.json').unlink(missing_ok=True)
        result['auth_removed_by_harness'] = not (t / 'home/.codex/auth.json').exists()
    except OSError:
        result['auth_removed_by_harness'] = False
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
