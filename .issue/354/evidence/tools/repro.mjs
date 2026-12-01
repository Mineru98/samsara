// #354 D24·D25·D26 재현. 사용: node repro.mjs <samsara 저장소 루트>
// 원격은 bare 저장소, gh 는 상태 파일을 읽는 가짜, HOME 은 임시 폴더다. 실제 gh·원격에는 쓰지 않는다.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(process.argv[2] ?? '.');
const MERGE = path.join(ROOT, 'skills/issue-merge/scripts/issue-merge.mjs');
const END = path.join(ROOT, 'skills/issue-end/scripts/issue-end.mjs');
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const a = process.argv.slice(2);
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
switch (a.slice(0, 2).join(' ')) {
  case 'auth status': break;
  case 'repo view': out({ nameWithOwner: 'o/r', isPrivate: false, defaultBranchRef: { name: 'main' } }); break;
  case 'pr list': out([{ number: s.pr.number, state: s.pr.state, url: 'https://github.com/o/r/pull/42', isDraft: false, mergeable: 'UNKNOWN' }]); break;
  case 'pr view': out(s.pr); break;
  case 'issue view': out({ number: 7, title: 't', state: s.issueState, body: '', labels: [], comments: [], url: 'https://github.com/o/r/issues/7' }); break;
  default: process.exit(1);
}
`;

// branch -d 를 실제로 실행한 직후 부모(issue-merge)를 SIGKILL 한다. 정리 도중 중단을 만든다.
const KILL_AFTER_BRANCH_DELETE = `#!/bin/sh
if [ "$1" = branch ] && [ "$2" = -d ]; then ${REAL_GIT} "$@"; kill -9 $PPID; exit 137; fi
exec ${REAL_GIT} "$@"
`;

function sh(cwd, cmd, args, env) {
  return spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
}

function world({ landed = false } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'repro-354-'));
  const bin = path.join(tmp, 'bin');
  const killBin = path.join(tmp, 'kill-bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'repo-issue-7');
  mkdirSync(bin);
  mkdirSync(killBin);
  mkdirSync(path.join(tmp, '.issue'));
  writeFileSync(path.join(tmp, '.issue', 'settings.json'), JSON.stringify({ merge: { autoProceed: true } }));
  const env = {
    ...process.env, HOME: tmp, GH_STATE: path.join(tmp, 'gh.json'), PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (cwd, ...args) => {
    const r = sh(cwd, 'git', args, env);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'b.txt'), 'work\n');
  const ev = path.join(wt, '.issue', '7', 'evidence');
  for (const dir of ['before', 'after']) {
    mkdirSync(path.join(ev, dir), { recursive: true });
    writeFileSync(path.join(ev, dir, 'r.txt'), `${dir}\n`);
  }
  writeFileSync(path.join(ev, 'comment.md'), '# report\n');
  git(wt, 'add', '-f', '.');
  git(wt, 'commit', '-qm', 'work + evidence');
  git(wt, 'push', '-q', 'origin', 'feat/7-x');
  // issue-start evidence-mirror 처럼 같은 증거를 main 에도 올린다.
  git(repo, 'checkout', '-q', 'feat/7-x', '--', '.issue');
  git(repo, 'commit', '-qm', 'docs(issue-7): evidence');
  if (landed) git(repo, 'merge', '-q', '--no-edit', 'feat/7-x');
  git(repo, 'push', '-q', 'origin', 'main');
  git(wt, 'fetch', '-q', 'origin');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  writeFileSync(path.join(killBin, 'git'), KILL_AFTER_BRANCH_DELETE);
  chmodSync(path.join(killBin, 'git'), 0o755);
  const head = git(wt, 'rev-parse', 'HEAD');
  writeFileSync(env.GH_STATE, JSON.stringify({
    pr: { number: 42, state: 'MERGED', headRefName: 'feat/7-x', baseRefName: 'main', headRefOid: head, body: '작업 요약', comments: [] },
    issueState: 'CLOSED',
  }));
  const node = (script, args, { cwd = repo, kill = false } = {}) => {
    const r = sh(cwd, process.execPath, [script, ...args], kill ? { ...env, PATH: `${killBin}${path.delimiter}${env.PATH}` } : env);
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    return { code: r.status, signal: r.signal, json, err: r.stderr.trim().split('\n').slice(-2).join(' | ') };
  };
  const branchExists = () => sh(repo, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/feat/7-x'], env).status === 0;
  return { tmp, repo, wt, ev, git, node, head, branchExists, done: () => rmSync(tmp, { recursive: true, force: true }) };
}

const pick = (j, keys) => (j ? Object.fromEntries(keys.map((k) => [k, j[k]])) : null);
const show = (label, v) => console.log(`${label}\n  ${JSON.stringify(v)}`);

console.log(`target: ${ROOT} @ ${sh(ROOT, 'git', ['rev-parse', '--short', 'HEAD']).stdout.trim()}`);

{
  console.log('\n## D24 pr-body.md 만 untracked 인 워크트리 cleanup (PR MERGED, 이슈 CLOSED, autoProceed=true)');
  const w = world();
  writeFileSync(path.join(w.ev, 'pr-body.md'), '본문\n');
  const dry = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--dry-run']);
  show('cleanup --dry-run', pick(dry.json, ['auto', 'askReasons', 'dirty', 'workFiles']));
  const run = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--head', w.head]);
  show('cleanup --head (승인 없음)', { code: run.code, ...pick(run.json, ['holdCode', 'worktreeRemoved', 'askReasons', 'blockers']), wtExists: existsSync(w.wt) });
  w.done();
}

{
  console.log('\n## D24 PR 생성 뒤 issue-end context (pr-body.md untracked, 증거는 main 에 게시됨)');
  const w = world();
  writeFileSync(path.join(w.ev, 'pr-body.md'), '본문\n');
  const ctx = w.node(END, ['context', '--base', 'main'], { cwd: w.wt });
  show('context', { code: ctx.code, evidencePublished: ctx.json?.evidencePublished, evidence: ctx.json?.evidence?.files ?? ctx.json?.evidence, missing: ctx.json?.evidencePublication?.checked?.map((c) => c.missing) });
  w.done();
}

{
  console.log('\n## D25 push 안 된 로컬 커밋이 있는 워크트리 cleanup');
  const w = world();
  writeFileSync(path.join(w.wt, 'local-only.txt'), 'unpushed\n');
  w.git(w.wt, 'add', 'local-only.txt');
  w.git(w.wt, 'commit', '-qm', 'local only');
  const dry = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--dry-run']);
  show('cleanup --dry-run', { ...pick(dry.json, ['auto', 'askReasons']), headSha: dry.json?.headSha?.slice(0, 7), remoteHead: dry.json?.remoteHead?.slice(0, 7) });
  const run = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--head', dry.json?.headSha]);
  show('cleanup --head (승인 없음)', { code: run.code, ...pick(run.json, ['holdCode', 'worktreeRemoved']), wtExists: existsSync(w.wt) });
  w.done();
}

{
  console.log('\n## D26 squash merge 뒤 cleanup: git branch -d 가 거부해 로컬 브랜치가 남음');
  const w = world();
  const run = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--head', w.head]);
  show('cleanup --head', { code: run.code, ...pick(run.json, ['worktreeRemoved', 'branchDeleted', 'reason', 'remoteBranchDeleted']), branchExists: w.branchExists() });
  w.done();
}

{
  console.log('\n## D26 branch -d 직후 중단 → cleanup --recover');
  const w = world({ landed: true });
  const killed = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--head', w.head], { kill: true });
  show('cleanup (branch -d 직후 SIGKILL)', { code: killed.code, signal: killed.signal, branchExists: w.branchExists() });
  const rec = w.node(MERGE, ['cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--recover']);
  show('cleanup --recover', { code: rec.code, ...pick(rec.json, ['worktreeRemoved', 'branchDeleted', 'reason', 'holdCode']), branchExists: w.branchExists() });
  w.done();
}
