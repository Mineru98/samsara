// qa-sec 하네스: 임시 HOME + 로컬 bare origin + 가짜 gh. 운영 저장소·실제 gh 를 쓰지 않는다.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const REPO = process.env.QA_REPO;
// QA 가짜 토큰. 증거 미러의 secret 검사가 리터럴을 막아 실행 시점에 조립한다(원본 qa-sec-evidence/world.mjs 와 같은 값).
export const TOKEN = ['ghp', 'QAsecretTOKEN0123456789abcdefghijklmn'].join('_');
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, argv.join(' ') + '\\n');
fs.appendFileSync(process.env.GH_LOG + '.env', JSON.stringify({ GH_TOKEN: process.env.GH_TOKEN ?? null, GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? null }) + '\\n');
const save = () => fs.writeFileSync(process.env.GH_STATE, JSON.stringify(s));
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
const pr = s.pr;
switch (argv.slice(0, 2).join(' ')) {
  case 'pr view': if (s.prViewFails) process.exit(1); out(pr); break;
  case 'pr list': out([{ number: pr.number, state: pr.state }]); break;
  case 'pr checks': if (s.checks === 'error') { process.stderr.write('error connecting to api.github.com\\n'); process.exit(1); } out(s.checks); break;
  case 'pr merge':
    if (s.mergeFails) { process.stderr.write(s.mergeFails + '\\n'); process.exit(1); }
    pr.state = 'MERGED'; pr.mergeCommit = { oid: 'f'.repeat(40) }; save(); break;
  case 'issue view': out({ number: 7, state: s.issueState, labels: [], comments: [] }); break;
  case 'issue close': s.issueState = 'CLOSED'; save(); break;
  case 'auth status': process.stdout.write('github.com\\n  Logged in as qa (token: ' + (process.env.GH_TOKEN ?? '') + ')\\n'); break;
}
`;
export function sh(cwd, cmd, args, env) {
  return spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
}
export function world() {
  const tmp = mkdtempSync('/tmp/qa-sec-w-');
  const bin = path.join(tmp, 'bin'); mkdirSync(bin);
  const home = path.join(tmp, 'home'); mkdirSync(home);
  const origin = path.join(tmp, 'origin.git'); const repo = path.join(tmp, 'repo'); const wt = path.join(tmp, 'wt');
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GH_TOKEN: TOKEN,
    GH_STATE: path.join(tmp, 'gh-state.json'), GH_LOG: path.join(tmp, 'gh.log'), TMPDIR: tmp };
  const g = (cwd, ...a) => { const r = sh(cwd, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], env); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  g(tmp, 'init', '-q', '--bare', '-b', 'main', origin); g(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n'); g(repo, 'add', 'a.txt'); g(repo, 'commit', '-q', '-m', 'base'); g(repo, 'push', '-q', 'origin', 'main');
  g(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'b.txt'), 'work\n'); g(wt, 'add', 'b.txt'); g(wt, 'commit', '-q', '-m', 'work');
  const sha = g(wt, 'rev-parse', 'HEAD');
  mkdirSync(path.join(wt, '.issue/7/evidence'), { recursive: true });
  writeFileSync(path.join(wt, '.issue/7/evidence/review.json'), JSON.stringify({ schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', base: 'main', mergeBase: null, reviewedSha: sha, coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }, null, 2));
  g(wt, 'add', '-f', '.issue'); g(wt, 'commit', '-q', '-m', 'docs(issue-7): review'); g(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(repo, '.issue/7/evidence'), { recursive: true }); writeFileSync(path.join(repo, '.issue/7/evidence/comment.md'), '# report\n');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH); chmodSync(path.join(bin, 'gh'), 0o755);
  const state = { pr: { number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main', headRefOid: g(wt, 'rev-parse', 'HEAD'), baseRefOid: g(repo, 'rev-parse', 'HEAD'), title: 'feat: work', body: '작업 요약', commits: [], mergeCommit: null, closingIssuesReferences: [] }, checks: [{ name: 'test', bucket: 'pass' }], issueState: 'OPEN' };
  writeFileSync(env.GH_STATE, JSON.stringify(state));
  const cliFor = (script, cwd = repo) => (...args) => {
    rmSync(env.GH_LOG, { force: true });
    const r = spawnSync('node', [path.join(REPO, 'skills', script.split('/')[0], 'scripts', script.split('/')[1]), ...args], { cwd, env, encoding: 'utf8' });
    const calls = existsSync(env.GH_LOG) ? readFileSync(env.GH_LOG, 'utf8').split('\n').filter(Boolean) : [];
    let json = null; try { json = JSON.parse(r.stdout); } catch {}
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, json, calls };
  };
  const cli = cliFor('issue-merge/issue-merge.mjs');
  const getState = () => JSON.parse(readFileSync(env.GH_STATE, 'utf8'));
  const setState = (p) => writeFileSync(env.GH_STATE, JSON.stringify({ ...getState(), ...p }));
  const setPr = (p) => setState({ pr: { ...getState().pr, ...p } });
  const approveMerge = (o = {}) => {
    const v = { pr: 42, head: getState().pr.headRefOid, preflight: 'clean', ci: 'success', critic: 'proceed', ...o };
    const f = path.join(tmp, 'batch.txt');
    writeFileSync(f, `MERGE-BATCH pr=#${v.pr} head=${v.head} preflight=${v.preflight} ci=${v.ci} critic=${v.critic}\nMERGE-BATCH integration=1/1\n`);
    return cli('approve', '--operation', 'pr-merge', '--batch-file', f);
  };
  const merge = (h) => cli('merge', '--pr', '42', '--head', h ?? getState().pr.headRefOid, '--method', 'squash');
  const common = path.join(repo, '.git');
  const mutations = (calls) => calls.filter((c) => /^(pr merge|issue close|issue edit|issue comment)\b/.test(c));
  return { tmp, repo, wt, origin, env, g, cli, cliFor, getState, setState, setPr, approveMerge, merge, common, mutations, done: () => rmSync(tmp, { recursive: true, force: true }) };
}
export function grepTree(dir, needle) {
  const r = spawnSync('grep', ['-rIl', '--', needle, dir], { encoding: 'utf8' });
  return r.stdout.split('\n').filter(Boolean);
}
