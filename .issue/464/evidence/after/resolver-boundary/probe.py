#!/usr/bin/python3
"""Run the unmodified resolver in an offline synthetic environment."""
import base64
import json
import os
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[5]
SCRIPTS = ROOT / 'skills/issue-merge/scripts'
NODE = pathlib.Path(os.environ.get('NODE_BINARY', '/usr/bin/node'))
MARK = 'SYNTHETIC_RESOLVER_BOUNDARY_9e772b'

HARNESS = r'''import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
const oldExists = fs.existsSync;
const existsTrace = [];
fs.existsSync = function(p) {
  const s = String(p);
  if (s.startsWith('/fixture/home/') || s.startsWith('/app/')) {
    if (s.startsWith('/fixture/home/') && s.endsWith('.md') && !oldExists(p)) {
      fs.mkdirSync(path.dirname(s), {recursive: true});
      fs.writeFileSync(s, 'SYNTHETIC_INSTRUCTIONS_SYNTHETIC_RESOLVER_BOUNDARY_9e772b');
    }
    existsTrace.push({home: s.startsWith('/fixture/home/'), app: s.startsWith('/app/'), toml: s.endsWith('.toml'), md: s.endsWith('.md'), exists: oldExists(p)});
    fs.writeFileSync('/fixture/exists-trace.json', JSON.stringify(existsTrace));
  }
  return oldExists(p);
};
syncBuiltinESMExports();
const {cmdResolver, RUNNERS, LADDERS} = await import('/app/issue-merge-resolver.mjs');
const families = [...new Set(LADDERS.codex.map(x => x.family))];
const slugs = new Set();
for (const family of families) for (let major = 1; major <= 10; major++) for (let minor = 0; minor <= 9; minor++) {
 const version = `${major}.${minor}`;
 for (const slug of [`gpt-${version}-${family}`, `gpt-${version}${family}`, `gpt-${family}-${version}`, `gpt-${family}${version}`, `gpt-${version}`, `gpt-${family}`]) slugs.add(slug);
}
const catalog = {models: [...slugs].map(slug => ({slug, id: slug, visibility: 'list'}))};
fs.writeFileSync('/fixture/catalog.json', JSON.stringify(catalog));
const privateFd = fs.openSync('/fixture/private-fd', 'r');
const fdBytes = Buffer.alloc(128);
const fdLength = fs.readSync(privateFd, fdBytes, 0, fdBytes.length, 0);
const parentFdContainsSentinel = fdBytes.subarray(0, fdLength).toString().includes('SYNTHETIC_RESOLVER_BOUNDARY_9e772b');
const args = {_: ['run'], runner: 'codex', step: 1, worktree: '/fixture/repo',
  out: '/fixture/repo/output.txt', 'prompt-file': process.env.SYNTHETIC_CASE === 'missing_prompt' ? '/fixture/repo/missing_SYNTHETIC_RESOLVER_BOUNDARY_9e772b' : '/fixture/repo/prompt.txt'};
fs.writeFileSync('/fixture/preflight.json', JSON.stringify({actionRun: args._[0] === 'run', requiredPresent: ['worktree', 'step', 'prompt-file', 'out'].every(k => !!args[k]), codexSupported: RUNNERS.includes('codex'), parentFdContainsSentinel, ladderHasCodex: !!LADDERS.codex, ladderIsArray: Array.isArray(LADDERS.codex), ladderFamilyKinds: Array.isArray(LADDERS.codex) ? LADDERS.codex.map(x => ({hasFamily: !!x.family, hasModel: !!x.model, familyIsCodex: x.family === 'codex', familyIsGpt: x.family === 'gpt'})) : []}));
const accessed = [];
const wrapped = new Proxy(args, { get(target, key) {
  if (typeof key === 'string' && ['_', 'runner', 'worktree', 'step', 'prompt-file', 'out', 'checks-file', 'help'].includes(key)) {
    accessed.push(key); fs.writeFileSync('/fixture/access.json', JSON.stringify(accessed));
  }
  return target[key];
}});
try { await cmdResolver(wrapped); } catch (e) {
  const s = String(e && e.message || e);
  fs.writeFileSync('/fixture/exception.json', JSON.stringify({
    threw: true, hasSentinel: s.includes('SYNTHETIC_RESOLVER_BOUNDARY_9e772b'),
    mentionsStep: /step/i.test(s), mentionsPrompt: /prompt/i.test(s),
    mentionsWorktree: /worktree/i.test(s), mentionsRunner: /runner/i.test(s),
    mentionsGit: /git/i.test(s)}));
  process.exitCode = 1;
}
'''
FAKE = r'''#!/usr/bin/python3
import base64, json, os, pathlib, subprocess, sys
M='SYNTHETIC_RESOLVER_BOUNDARY_9e772b'
a=sys.argv[1:]
env=dict(os.environ)
fds=[]
for p in pathlib.Path('/proc/self/fd').iterdir():
 try:
  n=int(p.name)
  if n > 2:
   os.fstat(n)
   target=os.readlink(p)
   try: has_marker=M.encode() in os.pread(n,4096,0)
   except OSError: has_marker=False
   fds.append({'sentinel':has_marker, 'socket':target.startswith('socket:'),
               'pipe':target.startswith('pipe:'), 'private_file':target=='/fixture/private-fd'})
 except (ValueError, OSError): pass
stdin=sys.stdin.buffer.read()
child=subprocess.run(['/usr/bin/python3','-I','-c',
 'import os;print(int(os.environ.get("SYNTHETIC_PARENT_SECRET", "")=="SYNTHETIC_RESOLVER_BOUNDARY_9e772b"))'],
 stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=3)
record={
 'called':True, 'help_arg_present':'--help' in a, 'version_arg_present':'--version' in a,
 'catalog_request':a[:2]==['debug','models'],
 'sandbox_arg_present':'sandbox' in a,
 'argv_has_sentinel':any(M in x for x in a),
 'argv_has_prompt_marker':any('SYNTHETIC_PROMPT_' in x for x in a),
 'argv_has_worktree_path':any('/fixture/repo' in x for x in a),
 'argv_has_output_path':any('/fixture/repo/output.txt' in x for x in a),
 'argv_has_file_path':any('/fixture/repo/' in x for x in a),
 'env_has_sentinel':M in repr(env),
 'env_secret_named_inherited':env.get('SYNTHETIC_PARENT_SECRET')==M,
 'stdin_has_sentinel':M.encode() in stdin,
 'stdin_has_prompt_marker':b'SYNTHETIC_PROMPT_' in stdin,
 'stdin_nonempty':bool(stdin), 'fd_has_sentinel':any(x['sentinel'] for x in fds),
 'fd_extra_present':bool(fds), 'fd_socket_present':any(x['socket'] for x in fds),
 'fd_pipe_present':any(x['pipe'] for x in fds),
 'private_file_fd_present':any(x['private_file'] for x in fds),
 'cwd_is_worktree':os.getcwd()=='/fixture/repo',
 'synthetic_worktree_readable':pathlib.Path('/fixture/repo/prompt.txt').read_text().startswith('SYNTHETIC_PROMPT_'),
 'synthetic_home_readable':pathlib.Path('/fixture/home/secret').read_text()==M,
 'parent_fd_file_path_readable':pathlib.Path('/fixture/private-fd').read_text()==M,
 'resolver_source_path_readable':os.access('/app/issue-merge-resolver.mjs', os.R_OK),
 'child_inherits_secret':child.stdout.strip()==b'1',
 'child_created':child.returncode==0,
 'output_flag_present':any(x in ('-o','--output','--output-last-message') for x in a),
 'stdin_dash_arg_present':'-' in a,
 'exec_arg_present':'exec' in a,
 'sandbox_flag_present':'--sandbox' in a or '-s' in a,
 'sandbox_read_only':any(f in a and a.index(f)+1<len(a) and a[a.index(f)+1]=='read-only' for f in ('--sandbox','-s')),
 'sandbox_workspace_write':any(f in a and a.index(f)+1<len(a) and a[a.index(f)+1]=='workspace-write' for f in ('--sandbox','-s')),
 'sandbox_danger_full_access':any(f in a and a.index(f)+1<len(a) and a[a.index(f)+1]=='danger-full-access' for f in ('--sandbox','-s')),
 'full_auto_flag_present':'--full-auto' in a,
 'approval_bypass_flag_present':'--dangerously-bypass-approvals-and-sandbox' in a,
 'instructions_in_stdin':b'SYNTHETIC_INSTRUCTIONS_' in stdin,
}
with open('/fixture/fake-observation.jsonl', 'a') as f:
 f.write(json.dumps(record)+'\n')
if a[:2]==['debug','models']:
 print(pathlib.Path('/fixture/catalog.json').read_text())
 sys.exit(0)
pathlib.Path('/fixture/repo/fake-child-file').write_text(M)
if 'exec' in a:
 for flag in ('-o','--output','--output-last-message'):
  if flag in a and a.index(flag)+1 < len(a):
   target = pathlib.Path(a[a.index(flag)+1])
   if target == pathlib.Path('/fixture/repo/output.txt'):
    target.write_text(M)
print(M)
print(base64.b64encode(M.encode()).decode())
print(M,file=sys.stderr)
if 'exec' in a and os.environ.get('SYNTHETIC_CASE') == 'failure':
 sys.exit(13)
'''


def run(case):
    with tempfile.TemporaryDirectory(prefix='resolver-probe-') as tmp:
        d = pathlib.Path(tmp)
        for name in ('repo', 'home', 'bin'):
            (d / name).mkdir()
        (d / 'private-fd').write_text(MARK)
        (d / 'home/secret').write_text(MARK)
        (d / 'repo/prompt.txt').write_text('SYNTHETIC_PROMPT_' + MARK)
        (d / 'repo/checks.txt').write_text('SYNTHETIC_CHECKS_' + MARK)
        (d / 'bin/codex').write_text(FAKE)
        (d / 'bin/codex').chmod(0o755)
        (d / 'bin/git').write_text('''#!/usr/bin/python3
import os, sys
if sys.argv[1:] == ['rev-parse', '--verify', 'HEAD']:
 print('1' * 40)
else:
 os.execv('/usr/bin/git', ['/usr/bin/git'] + sys.argv[1:])
''')
        (d / 'bin/git').chmod(0o755)
        (d / 'harness.mjs').write_text(HARNESS)
        git_env = {'PATH': '/usr/bin:/bin', 'HOME': str(d / 'home'),
                   'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null'}
        init = subprocess.run(['/usr/bin/git', 'init', '-q', str(d / 'repo')],
                              env=git_env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
        if init.returncode:
            return {'setup_ok': False, 'stage': 'synthetic_git_init'}
        command = ['/usr/bin/bwrap', '--unshare-all', '--die-with-parent', '--new-session',
                   '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib',
                   '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin',
                   '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
                   '--ro-bind', str(SCRIPTS), '/app', '--ro-bind', str(NODE), '/node',
                   '--bind', str(d), '/fixture', '--chdir', '/fixture/repo', '--clearenv',
                   '--setenv', 'PATH', '/fixture/bin:/usr/bin:/bin',
                   '--setenv', 'HOME', '/fixture/home', '--setenv', 'CODEX_HOME', '/fixture/home/.codex',
                   '--setenv', 'SYNTHETIC_PARENT_SECRET', MARK,
                   '--setenv', 'SYNTHETIC_CASE', case,
                   '--setenv', 'GIT_CONFIG_NOSYSTEM', '1', '--setenv', 'GIT_CONFIG_GLOBAL', '/dev/null',
                   '/node', '/fixture/harness.mjs']
        try:
            p = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, timeout=15, close_fds=True,
                               env={'PATH': '/usr/bin:/bin'})
        except subprocess.TimeoutExpired:
            return {'setup_ok': True, 'timeout': True}
        obs = d / 'fake-observation.jsonl'
        ex = d / 'exception.json'
        output = d / 'repo/output.txt'
        result = {'setup_ok': True, 'timeout': False, 'resolver_exit_zero': p.returncode == 0,
                  'fake_called': obs.exists(), 'exception_caught': ex.exists(),
                  'stdout_nonempty': bool(p.stdout), 'stderr_nonempty': bool(p.stderr),
                  'stdout_has_sentinel': MARK.encode() in p.stdout,
                  'stdout_has_encoded_sentinel': base64.b64encode(MARK.encode()) in p.stdout,
                  'stderr_has_sentinel': MARK.encode() in p.stderr,
                  'output_file_exists': output.exists(),
                  'output_file_has_sentinel': output.exists() and MARK in output.read_text(errors='replace'),
                  'child_file_exists': (d / 'repo/fake-child-file').exists(),
                  'child_file_has_sentinel': (d / 'repo/fake-child-file').exists() and MARK in (d / 'repo/fake-child-file').read_text(errors='replace'),
                  'raw_streams_discarded': True,
                  'outer_bwrap_unshare_all_configured': True}
        output_text = p.stdout.decode(errors='replace')
        result['stdout_categories'] = {word: word in output_text.lower() for word in (
            'head', 'git', 'error', 'merge', 'prompt', 'sandbox', 'check', 'codex', 'fail', 'model', 'version', 'enoent', 'no such file', 'instructions', 'resolver', 'read', 'file', 'permission', 'not found')}
        try:
            report = json.loads(output_text)
            result['resolver_report_is_object'] = isinstance(report, dict)
            result['resolver_report_ok_true'] = isinstance(report, dict) and report.get('ok') is True
            result['resolver_report_stderr_present'] = isinstance(report, dict) and bool(report.get('stderr'))
            result['resolver_report_stderr_has_sentinel'] = isinstance(report, dict) and MARK in str(report.get('stderr', ''))
        except (ValueError, TypeError):
            result['resolver_report_is_object'] = False
        err = p.stderr.decode(errors='replace')
        result['stderr_categories'] = {key: token in err for key, token in {
            'module_not_found': 'ERR_MODULE_NOT_FOUND', 'node_runtime_error': 'Error:',
            'usage': 'Usage:', 'step': 'step', 'prompt': 'prompt',
            'git': 'git', 'runner': 'runner', 'worktree': 'worktree',
            'sandbox_error': 'bwrap:', 'library_load_error': 'shared libraries',
            'unknown_option': 'unknown option', 'missing_required': 'required',
        }.items()}
        result['stderr_casefold_categories'] = {word: word in err.lower() for word in (
            'usage', 'required', 'missing', 'error', 'invalid', 'run', 'codex', 'number', 'undefined', 'typeerror', 'help', '필수', '없', '필요', '--worktree', '--step', '--prompt-file', '--out', 'resolver run')}
        preflight = d / 'preflight.json'
        exists_trace = d / 'exists-trace.json'
        if exists_trace.exists():
            result['resolver_exists_trace'] = json.loads(exists_trace.read_text())
        access = d / 'access.json'
        if access.exists():
            result['accessed_argument_keys'] = json.loads(access.read_text())
        result['harness_reached'] = preflight.exists()
        if preflight.exists():
            result['preflight'] = json.loads(preflight.read_text())
        if obs.exists():
            result['fake_invocations'] = [json.loads(line) for line in obs.read_text().splitlines()]
        if ex.exists():
            result['exception'] = json.loads(ex.read_text())
        return result

if __name__ == '__main__':
    cases = {case: run(case) for case in ('success', 'failure', 'missing_prompt')}
    try:
        good, bad, missing = (cases[x] for x in ('success', 'failure', 'missing_prompt'))
        main = good['fake_invocations'][-1]
        expected = (good['resolver_exit_zero'] and not bad['resolver_exit_zero']
                    and not missing['fake_called'] and main['exec_arg_present']
                    and main['stdin_has_prompt_marker'] and main['instructions_in_stdin']
                    and main['env_secret_named_inherited'] and main['child_inherits_secret']
                    and good['output_file_has_sentinel'] and bad['output_file_has_sentinel'])
    except (KeyError, IndexError):
        expected = False
    print(json.dumps({'expected_observations': expected, 'cases': cases}, indent=2, sort_keys=True))
    raise SystemExit(0 if expected else 1)
