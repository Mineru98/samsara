// Usage: node repro-206.mjs <path to issue-merge.mjs>
// Calls merge / close / cleanup directly (no phase, no approval) against a temp repo and a fake gh.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function world(checks) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'repro-206-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt');
  mkdirSync(bin);
  sh(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'clone', '-q', origin, repo);
  sh(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  sh(repo, 'push', '-q', 'origin', 'main');
  sh(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'a.txt'), 'a\n');
  sh(wt, 'add', 'a.txt');
  sh(wt, 'commit', '-q', '-m', 'work');
  sh(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  const head = sh(wt, 'rev-parse', 'HEAD');
  const base = sh(repo, 'rev-parse', 'HEAD');
  const log = path.join(tmp, 'gh.log');
  const pr = JSON.stringify({ number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main', headRefOid: head, baseRefOid: base, title: 'PR', body: '', commits: [] });
  const checksOut = checks === 'error'
    ? 'echo "error connecting to api.github.com" >&2; exit 1'
    : `echo '[{"name":"ci","state":"SUCCESS","bucket":"pass"}]'`;
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "$*" >> '${log}'
case "$1 $2" in
  "auth status") exit 0;;
  "pr view") echo '${pr}';;
  "pr list") echo '[{"number":42,"state":"OPEN"}]';;
  "pr checks") ${checksOut};;
  "issue view") echo '{"number":7,"state":"OPEN","labels":[],"comments":[]}';;
esac
exit 0
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const run = (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { out = null; }
    return { code: r.status, out, stderr: r.stderr.trim(), calls };
  };
  return { tmp, wt, head, run, done: () => rmSync(tmp, { recursive: true, force: true }) };
}

const MUTATING = /^(pr merge|issue close|issue edit|issue comment)\b/;
const report = (name, r, extra = '') => {
  const mutations = r.calls.filter((c) => MUTATING.test(c));
  console.log(`## ${name}`);
  console.log(`exit: ${r.code}`);
  console.log(`holdCode: ${r.out?.holdCode ?? '-'}`);
  console.log(`state-changing gh calls: ${mutations.length ? mutations.join(' | ') : '(none)'}`);
  if (extra) console.log(extra);
  if (r.stderr) console.log(`stderr: ${r.stderr.split('\n')[0]}`);
  console.log('');
};

let w = world('ok');
report('1. merge --pr 42 --head <sha> without approval record', w.run('merge', '--pr', '42', '--head', w.head, '--method', 'squash'));
w.done();

w = world('ok');
report('2. close --issue 7 without approval record', w.run('close', '--issue', '7'));
w.done();

w = world('ok');
{
  const r = w.run('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--force');
  report('3. cleanup --force on a worktree whose PR is open and issue is open, without approval record', r,
    `worktree still exists: ${existsSync(w.wt)}`);
}
w.done();

w = world('error');
report('4. merge when gh pr checks fails (lookup error)', w.run('merge', '--pr', '42', '--head', w.head, '--method', 'squash'));
w.done();
