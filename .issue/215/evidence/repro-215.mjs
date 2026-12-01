#!/usr/bin/env node
// usage: node repro-215.mjs <repo-root>
// main 의 merge-candidates.py 와 이 브랜치의 issue-merge candidates 를 같은 gh·git stub 으로 돌린다.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(process.argv[2] ?? '.');
const python = path.join(repoRoot, 'skills/herdr-orch/scripts/merge-candidates.py');
const node = path.join(repoRoot, 'skills/issue-merge/scripts/issue-merge.mjs');
const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-215-'));
const repo = path.join(tmp, 'repo');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const g = (args, cwd = repo) => execFileSync(realGit, args, { cwd, encoding: 'utf8' }).trim();
fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']);
g(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
const wt = path.join(tmp, 'wt-7');
g(['worktree', 'add', '-q', '-b', 'feat/7-x', wt]);
g(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'unpushed'], wt);
const head = g(['rev-parse', 'HEAD~1'], wt);
const tip = g(['rev-parse', 'HEAD'], wt);

fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const s = JSON.parse(require('fs').readFileSync(process.env.GH_STUB, 'utf8'));
const r = s[process.argv.slice(2, 4).join(' ')] ?? { code: 1, err: 'unstubbed' };
if (r.out !== undefined) process.stdout.write(typeof r.out === 'string' ? r.out : JSON.stringify(r.out));
if (r.err) process.stderr.write(r.err);
process.exit(r.code ?? 0);
`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case "$*" in *"$GIT_FAIL"*) [ -n "$GIT_FAIL" ] && { echo "fatal: stub" >&2; exit 128; } ;; esac
exec ${realGit} "$@"
`, { mode: 0o755 });

const pr = (checks, oid = head) => ({
  number: 70, title: 't', headRefName: 'feat/7-x', headRefOid: oid, baseRefName: 'main', isDraft: false,
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: checks,
  files: [{ path: '.issue/7/evidence/a.webp' }, { path: 'src/a.js' }],
});
const issues = [{ number: 7, state: 'OPEN', labels: [{ name: 'status:review' }] }];
const ok = [{ name: 'test', conclusion: 'SUCCESS' }];

const scenarios = [
  ['T59 gh pr list 실패', { 'pr list': { code: 1, err: 'HTTP 502' }, 'issue list': { out: issues } }, ''],
  ['T59 gh issue list 실패', { 'pr list': { out: [pr(ok)] }, 'issue list': { code: 1, err: 'HTTP 502' } }, ''],
  ['R-03 git worktree list 실패(미push 커밋 있음)', { 'pr list': { out: [pr(ok)] }, 'issue list': { out: issues } }, 'worktree list'],
  ['R-03 git rev-parse 실패(미push 커밋 있음)', { 'pr list': { out: [pr(ok)] }, 'issue list': { out: issues } }, 'rev-parse HEAD'],
  ['R-04 check 0개, merge.noCi 미정', { 'pr list': { out: [pr([], tip)] }, 'issue list': { out: issues } }, ''],
];

const classifier = fs.existsSync(python)
  ? { name: 'merge-candidates.py', cmd: ['python3', python, '--base', 'main', '--owned', '7'] }
  : { name: 'issue-merge candidates', cmd: ['node', node, 'candidates', '--base', 'main', '--owned', '7'] };
console.log(`# ${classifier.name} (${path.relative(process.cwd(), repoRoot) || '.'})`);
for (const [title, stub, gitFail] of scenarios) {
  const file = path.join(tmp, 'gh.json');
  fs.writeFileSync(file, JSON.stringify(stub));
  const r = spawnSync(classifier.cmd[0], classifier.cmd.slice(1), {
    cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_STUB: file, GIT_FAIL: gitFail },
  });
  let summary;
  try {
    const out = JSON.parse(r.stdout);
    summary = out.rows.map((row) => `${row.kind} #${row.issue} ${row.verdict} [${row.reasons.join(' / ')}]`).join('; ') || 'rows: []';
    summary += ` action=${out.action}`;
  } catch {
    summary = (r.stderr || r.stdout).trim().split('\n').at(-1);
  }
  console.log(`- ${title}\n  exit=${r.status} ${summary}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
