import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { listOperations } from './issue-journal.mjs';

/*
 * 이슈 #215. merge 후보 판정(candidates)과 영속 scheduler(schedule).
 * gh 는 상태 파일을 읽는 가짜, git 은 실제 임시 저장소다. GIT_FAIL 에 든 인자열이 나오면 git 이 실패한다.
 * CANDIDATES_PY=<merge-candidates.py> 로 돌리면 parity 테스트가 옛 Python 분류기를 같은 입력으로 돌린다.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'issue-merge.mjs');
const OBSERVE = path.join(HERE, '..', '..', 'issue-start', 'scripts', 'issue-start.mjs');
const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const argv = process.argv.slice(2);
if (process.env.REVIEW_CALLS && argv[0] === 'api') fs.appendFileSync(process.env.REVIEW_CALLS, argv[1] + '\\n');
const cmd = argv.slice(0, 2).join(' ');
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
// candidates 의 PR 상세 조회(files 포함)는 'pr view detail' 로 따로 실패시킨다. 'pr view' 는 merge 상태 조회만 실패한다.
const failKey = cmd === 'pr view' && argv.join(' ').includes('files') ? 'pr view detail' : cmd;
if (s.fail[failKey]) { process.stderr.write(s.fail[failKey]); process.exit(1); }
const n = Number(argv[2]);
if (cmd === 'api --hostname' && argv[2] === 'ghe.example.com') {
  if (argv[3] === 'repos/owner/repo') { out({ full_name: 'owner/repo' }); process.exit(0); }
  const url = new URL(argv[3], 'https://ghe.example.com/');
  if (url.pathname === '/repos/owner/repo/issues' && url.searchParams.get('state') === 'all') {
    const page = Number(url.searchParams.get('page'));
    const rows = s.issuePages?.[page - 1] ?? [];
    if (typeof rows === 'string') { process.stderr.write(rows); process.exit(1); }
    out(rows); process.exit(0);
  }
}
switch (cmd) {
  case 'api repos/{owner}/{repo}': out({ full_name: process.env.GH_REPO || 'owner/repo' }); break;
  case 'pr list':
    // 동시 배치의 GitHub 처럼 무거운 필드를 든 목록 조회는 거부한다(#504)
    if (/files|statusCheckRollup|mergeable/.test(argv.join(' '))) { process.stderr.write('GraphQL: API rate limit already exceeded for user ID 1.'); process.exit(1); }
    out(s.prs.filter((p) => (s.prState[p.number] ?? 'OPEN') === 'OPEN')); break;
  case 'issue list': out(s.issues); break;
  case 'pr view': {
    const p = s.prs.find((x) => x.number === n);
    if (!p) process.exit(1);
    // unknownOnce 의 PR 은 첫 상세 조회에서만 mergeable=UNKNOWN 이다(GitHub 가 아직 계산 중). 조회 순서는 따로 덧붙여 남긴다
    if (s.unknownOnce && failKey === 'pr view detail') {
      const log = process.env.GH_STATE + '.views';
      const seen = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).map(Number) : [];
      fs.appendFileSync(log, n + '\\n');
      if (s.unknownOnce.includes(n) && !seen.includes(n)) p.mergeable = 'UNKNOWN';
    }
    out({ ...p, number: n, state: s.prState[n] ?? 'OPEN', headRefName: p.headRefName, headRefOid: p.headRefOid,
      baseRefName: p.baseRefName, baseRefOid: s.baseOid, body: '', mergeCommit: null,
      // detailMoved 의 PR 은 목록을 읽은 뒤 바뀐 것처럼 상세 조회에서만 다른 값을 돌려준다
      ...(failKey === 'pr view detail' ? s.detailMoved?.[n] : {}) });
    break;
  }
  case 'pr checks': process.stderr.write("no checks reported on the branch\\n"); process.exit(1);
  case 'issue view': {
    const i = s.issues.find((x) => x.number === n);
    if (!i) { process.stderr.write('Could not resolve to an issue'); process.exit(1); }
    if (argv.join(' ').includes('blockedBy')) {
      const none = { nodes: [], totalCount: 0 };
      out({ url: 'https://github.com/o/r/issues/' + n, parent: null, subIssues: none, blockedBy: none, blocking: none, ...(s.relations?.[n] ?? {}) });
      break;
    }
    out({ number: n, state: i.state, body: s.bodies[n] ?? '', labels: i.labels, url: 'https://github.com/o/r/issues/' + n });
    break;
  }
  default: process.stderr.write('unstubbed ' + cmd); process.exit(1);
}
`;

test('claim reports the repository, actual owned batch and caller correlation', (t) => {
  const w = world();
  t.after(w.cleanup);
  const result = w.schedule(['--owned', '101', '102', '--claim', '--review-id', 'batch-123'], { GH_REPO: 'other/repo' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.repo, 'other/repo');
  assert.equal(result.json.base, 'main');
  assert.deepEqual(result.json.reviewOwned, [101, 102]);
  assert.equal(result.json.correlationId, 'batch-123');
});

test('display rejects actual scheduler claims from another repo, batch, base or correlation', (t) => {
  const w = world();
  t.after(w.cleanup);
  w.addIssue(101); w.addIssue(102); w.addIssue(103);
  w.addPr(1, 'feat/101-work'); w.addPr(2, 'feat/102-work', { isDraft: true });
  w.addPr(3, 'fix/102-old', { baseRefName: 'other', isDraft: true });
  w.save();
  const args = ['--owned', '101', '102', '--claim', '--review-id', 'batch-123'];
  const claim = w.schedule(args, { GH_REPO: 'owner/repo' });
  const other = world();
  t.after(other.cleanup);
  other.addIssue(101); other.addIssue(102); other.addIssue(103);
  other.addPr(1, 'feat/101-work'); other.addPr(2, 'feat/102-work', { isDraft: true }); other.save();
  const wrongRepo = other.schedule(args, { GH_REPO: 'other/repo' });
  const wrongBatch = other.schedule(['--owned', '101', '103', '--claim', '--review-id', 'batch-123'], { GH_REPO: 'owner/repo' });
  const wrongBase = w.schedule([...args, '--base', 'other'], { GH_REPO: 'owner/repo' });
  const wrongId = w.schedule(['--owned', '101', '102', '--claim', '--review-id', 'batch-456'], { GH_REPO: 'owner/repo' });
  w.addPr(4, 'fix/102-new', { isDraft: true }); w.save();
  const duplicate = w.schedule(args, { GH_REPO: 'owner/repo' });
  for (const result of [claim, wrongRepo, wrongBatch, wrongBase, wrongId, duplicate]) assert.equal(result.code, 0, result.stderr);
  const batchFile = path.join(w.tmp, 'review-batch.json');
  const expectedFile = path.join(w.tmp, 'expected.json');
  const claimFile = path.join(w.tmp, 'claim.json');
  const calls = path.join(w.tmp, 'review-calls');
  writeFileSync(batchFile, JSON.stringify({ repo: 'owner/repo', prs: [1] }));
  writeFileSync(expectedFile, JSON.stringify({ repo: 'owner/repo', base: 'main', owned: [101, 102], correlationId: 'batch-123' }));
  for (const [result, additional] of [[claim, true], [wrongRepo, false], [wrongBatch, false], [wrongBase, false], [wrongId, false], [duplicate, false]]) {
    writeFileSync(claimFile, JSON.stringify(result.json));
    writeFileSync(calls, '');
    const r = spawnSync('node', [path.join(HERE, '../../herdr-orch/scripts/review-display.mjs'), batchFile, expectedFile, claimFile], { cwd: w.repo, encoding: 'utf8', env: w.env({ GH_REPO: 'owner/repo', REVIEW_CALLS: calls }) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).map(row => row.number), additional ? [1, 2] : [1]);
    const endpoints = readFileSync(calls, 'utf8');
    assert.equal(endpoints.includes('/pulls/2'), additional);
    assert.doesNotMatch(endpoints, /\/pulls\/(3|4)(?:$|\n)/);
    if (result === duplicate) assert.match(r.stderr, /중복.*미확인/);
  }
});

const FAKE_GIT = `#!/bin/sh
if [ -n "$GIT_FAIL" ]; then case "$*" in *"$GIT_FAIL"*) echo "fatal: injected" >&2; exit 128 ;; esac; fi
exec ${REAL_GIT} "$@"
`;

function git(cwd, ...args) {
  return execFileSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
}

/**
 * 임시 저장소 하나. spec.branches 마다 워크트리를 만들고(wt:false 면 브랜치만), spec.prs 를 gh 가 돌려준다.
 * PR head 는 기본으로 그 워크트리 HEAD 다.
 */
function world({ branches = [], noCi = true } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-sched-'));
  const repo = path.join(tmp, 'repo');
  const bin = path.join(tmp, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  writeFileSync(path.join(bin, 'git'), FAKE_GIT);
  chmodSync(path.join(bin, 'gh'), 0o755);
  chmodSync(path.join(bin, 'git'), 0o755);
  if (noCi !== undefined) {
    mkdirSync(path.join(repo, '.issue'), { recursive: true });
    writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify(noCi === null ? {} : { merge: { noCi } }));
  }
  const wts = {};
  for (const b of branches) {
    const wt = path.join(tmp, b.replace(/\W+/g, '-'));
    git(repo, 'worktree', 'add', '-q', '-b', b, wt);
    writeFileSync(path.join(wt, `${b.replace(/\W+/g, '-')}.txt`), 'work\n');
    git(wt, 'add', '.');
    git(wt, 'commit', '-q', '-m', 'work');
    wts[b] = wt;
  }
  const state = { fail: {}, prs: [], issues: [], prState: {}, bodies: {}, baseOid: git(repo, 'rev-parse', 'HEAD') };
  const stateFile = path.join(tmp, 'gh.json');
  const save = () => writeFileSync(stateFile, JSON.stringify(state));
  save();
  const env = (extra = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_STATE: stateFile, GIT_FAIL: '', ...extra });
  const exec = (argv, extra) => {
    const r = spawnSync('node', [SCRIPT, ...argv], { cwd: repo, encoding: 'utf8', env: env(extra) });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* 오류 출력 */ }
    return { code: r.status, json, stderr: r.stderr };
  };
  return {
    tmp, repo, wts, state, save, env, exec,
    head: (b) => git(wts[b], 'rev-parse', 'HEAD'),
    addPr(number, branch, patch = {}) {
      state.prs.push({
        number, title: 't', headRefName: branch, headRefOid: wts[branch] ? git(wts[branch], 'rev-parse', 'HEAD') : 'a'.repeat(40),
        baseRefName: 'main', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
        statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }],
        files: [{ path: `.issue/${/(\d+)/.exec(branch)?.[1]}/evidence/a.webp` }, { path: `src/${number}.js` }],
        ...patch,
      });
    },
    addIssue(number, labels = ['status:review'], issueState = 'OPEN') {
      state.issues.push({ number, state: issueState, labels: labels.map((name) => ({ name })) });
    },
    schedule: (args, extra) => exec(['schedule', '--base', 'main', ...args], extra),
    entry: (json, pr) => json.entries.find((e) => e.pr === pr),
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

test('claim 응답은 명시적 owned 와 각 PR 의 base 를 참고 표시용으로 함께 낸다', (t) => {
  const w = world({ branches: ['feat/1-ready', 'feat/2-held', 'feat/3-outside'] });
  t.after(w.cleanup);
  for (const n of [1, 2, 3]) w.addIssue(n);
  w.addPr(101, 'feat/1-ready');
  w.addPr(102, 'feat/2-held', { isDraft: true });
  w.addPr(103, 'feat/3-outside', { baseRefName: 'other' });
  w.save();
  const result = w.schedule(['--owned', '1', '2', '--claim']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.json.claimed, [1]);
  assert.deepEqual(result.json.reviewOwned, [1, 2]);
  assert.deepEqual(result.json.rows.filter(r => r.kind === 'pr').map(r => [r.pr, r.baseRef]), [[101, 'main'], [102, 'main'], [103, 'other']]);
  assert.equal(w.entry(result.json, 102).status, 'waiting');

  const bin = path.join(w.tmp, 'review-bin');
  mkdirSync(bin);
  const calls = path.join(w.tmp, 'review-calls');
  writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const endpoint = process.argv[3];
fs.appendFileSync(process.env.REVIEW_CALLS, endpoint + '\\n');
const n = Number(endpoint.match(/\\/(?:pulls|issues)\\/(\\d+)/)[1]);
const label = n === 102 ? 'review:human' : 'review:blocked';
const head = 'a'.repeat(40), base = 'b'.repeat(40);
const data = endpoint.includes('/pulls/') ? {number:n, head:{sha:head}, base:{sha:base,ref:'main',repo:{full_name:'owner/repo'}}}
  : endpoint.includes('/labels?') ? [{name:label}]
  : [{id:1,user:{id:42},body:'<!-- samsara-pr-labels:v1 '+JSON.stringify({head,base,baseRef:'main',labels:[label]})+' -->'}];
process.stdout.write((process.argv.includes('--include') ? 'HTTP/2 200 OK\\r\\n\\r\\n' : '') + JSON.stringify(data));
`, { mode: 0o755 });
  const batch = path.join(w.tmp, 'review-batch.json');
  writeFileSync(batch, JSON.stringify({ repo: 'owner/repo', prs: [101], trustedAuthorId: 42, claim: result.json }));
  const display = spawnSync('node', [path.join(HERE, '../../herdr-orch/scripts/review-display.mjs'), batch], {
    cwd: w.repo, encoding: 'utf8', env: w.env({ PATH: `${bin}:${process.env.PATH}`, REVIEW_CALLS: calls }),
  });
  assert.equal(display.status, 0, display.stderr);
  const rows = JSON.parse(display.stdout);
  assert.deepEqual(rows.map(row => row.number), [101]);
  assert.match(display.stderr, /승인표 밖.*미확인/);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /\/(?:pulls|issues)\/(?:102|103)(?:[/?]|$)/m);
});

/* ---------------------------------------------------------------- 판정 parity */

const PARITY_OWNED = ['1', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '20', '21', '22'];

function parityWorld() {
  const w = world({
    branches: ['feat/1-clean', 'feat/2-other', 'chore/docs', 'feat/4-base', 'feat/5-draft', 'feat/6-conflict', 'feat/7-ci',
      'feat/8-status', 'feat/9-noev', 'feat/10-live', 'feat/11-closed', 'feat/12-dirty', 'feat/13-scratch',
      'feat/14-unpushed', 'feat/15-zero', 'feat/16-overlap', 'feat/20-nopr', 'feat/21-gone', 'feat/22-live'],
  });
  for (const n of [1, 2, 4, 5, 6, 7, 9, 10, 12, 13, 14, 15, 16, 17, 20, 22]) w.addIssue(n);
  w.addIssue(8, ['status:in-process']);
  w.addIssue(11, ['status:review'], 'CLOSED');
  w.addIssue(21, [], 'CLOSED');
  w.addPr(101, 'feat/1-clean', { files: [{ path: '.issue/1/evidence/a.webp' }, { path: 'src/shared.js' }] });
  w.addPr(102, 'feat/2-other');
  w.addPr(103, 'chore/docs');
  w.addPr(104, 'feat/4-base', { baseRefName: 'dev' });
  w.addPr(105, 'feat/5-draft', { isDraft: true });
  w.addPr(106, 'feat/6-conflict', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
  w.addPr(107, 'feat/7-ci', { statusCheckRollup: [{ name: 'lint', conclusion: 'FAILURE' }, { context: 'ext', state: 'PENDING' }] });
  w.addPr(108, 'feat/8-status');
  w.addPr(109, 'feat/9-noev', { files: [{ path: 'src/9.js' }] });
  w.addPr(110, 'feat/10-live');
  w.addPr(111, 'feat/11-closed');
  w.addPr(112, 'feat/12-dirty');
  writeFileSync(path.join(w.wts['feat/12-dirty'], 'base.txt'), 'changed\n');
  w.addPr(113, 'feat/13-scratch');
  mkdirSync(path.join(w.wts['feat/13-scratch'], '.issue', '13', 'evidence'), { recursive: true });
  writeFileSync(path.join(w.wts['feat/13-scratch'], '.issue', '13', 'evidence', 'pr-body.md'), 'x\n');
  w.addPr(114, 'feat/14-unpushed', { headRefOid: git(w.wts['feat/14-unpushed'], 'rev-parse', 'HEAD~1') });
  w.addPr(115, 'feat/15-zero', { statusCheckRollup: [] });
  w.addPr(116, 'feat/16-overlap', { files: [{ path: '.issue/16/evidence/a.webp' }, { path: 'src/shared.js' }] });
  w.addPr(117, 'feat/17-remote');
  w.save();
  return w;
}

/** merge-candidates.py 가 같은 입력에 낸 판정. 새 분류기는 같은 판정·사유를 내야 한다(완료 기준 5). */
const PARITY_ROWS = [
  ['pr', 1, 101, 'MERGE', []],
  ['pr', 2, 102, 'EXCLUDE', ['이 오케스트레이터가 맡은 이슈가 아님']],
  ['pr', null, 103, 'EXCLUDE', ['브랜치에서 이슈 번호를 못 찾음']],
  ['pr', 4, 104, 'EXCLUDE', ['base 가 dev']],
  ['pr', 5, 105, 'HOLD', ['draft PR']],
  ['pr', 6, 106, 'HOLD', ['mergeable=CONFLICTING', 'mergeState=DIRTY']],
  ['pr', 7, 107, 'HOLD', ['check 미통과: lint,ext']],
  ['pr', 8, 108, 'HOLD', ['이슈 상태 status:in-process (status:review 아님)']],
  ['pr', 9, 109, 'HOLD', ['PR 에 증거 파일 없음']],
  ['pr', 10, 110, 'HOLD', ['tab 이 아직 작업 중']],
  ['pr', 11, 111, 'EXCLUDE', ['이슈 #11 이 CLOSED']],
  ['pr', 12, 112, 'HOLD', ['워크트리에 저장 안 된 변경']],
  ['pr', 13, 113, 'MERGE', ['작업 파일만 남음: .issue/13/evidence/pr-body.md']],
  ['pr', 14, 114, 'HOLD', ['워크트리 HEAD 와 PR head 가 다름(미push 커밋)']],
  ['pr', 15, 115, 'MERGE', []],
  ['pr', 16, 116, 'MERGE', []],
  ['pr', 17, 117, 'MERGE', []],
  ['worktree', 20, null, 'EXCLUDE', ['열린 PR 없음']],
  ['worktree', 21, null, 'EXCLUDE', ['이슈 #21 이 이미 닫힘 — 남은 워크트리']],
  ['worktree', 22, null, 'HOLD', ['tab 이 아직 작업 중 — PR 전']],
];

function candidates(w, args, extra) {
  const argv = ['--base', 'main', ...args];
  if (!process.env.CANDIDATES_PY) return w.exec(['candidates', ...argv], extra);
  const r = spawnSync('python3', [process.env.CANDIDATES_PY, ...argv], { cwd: w.repo, encoding: 'utf8', env: w.env(extra) });
  return { code: r.status, json: r.status === 0 ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

test('같은 입력이면 MERGE·HOLD·EXCLUDE 판정과 사유가 merge-candidates.py 와 같다', (t) => {
  const w = parityWorld();
  t.after(w.cleanup);
  const r = candidates(w, ['--owned', ...PARITY_OWNED, '--live', '10', '22']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows.map((x) => [x.kind, x.issue, x.pr, x.verdict, x.reasons]), PARITY_ROWS);
  assert.deepEqual(r.json.overlap, [{ a: 1, b: 16, files: ['src/shared.js'] }]);
  assert.deepEqual([r.json.action, r.json.merge_issues, r.json.merge_command], ['wait', [1, 13, 15, 16, 17], '/issue-merge #1 #13 #15 #16 #17']);
  const merging = candidates(w, ['--owned', ...PARITY_OWNED, '--merging']);
  assert.equal(merging.json.action, 'wait');
  assert.equal(merging.json.action_reason, '다른 /issue-merge tab 이 아직 돈다');
  const free = candidates(w, ['--owned', ...PARITY_OWNED]);
  assert.equal(free.json.action, 'merge');
});

const changed = { skip: Boolean(process.env.CANDIDATES_PY) && '옛 분류기는 이 결함을 갖고 있다' };

test('gh 조회가 실패하면 후보 없음이 아니라 오류로 끝난다(T59)', changed, (t) => {
  const w = world({ branches: ['feat/1-a'] });
  t.after(w.cleanup);
  w.addIssue(1);
  w.addPr(101, 'feat/1-a');
  for (const cmd of ['pr list', 'pr view detail', 'issue list']) {
    w.state.fail = { [cmd]: 'HTTP 502' };
    w.save();
    const r = candidates(w, ['--owned', '1']);
    assert.equal(r.code, 2, `${cmd}: ${r.stderr}`);
    assert.match(r.stderr, /GH_QUERY_FAILED: gh .*HTTP 502/);
    assert.equal(r.json, null);
  }
});

test('#504 번호 없는 브랜치·미소유 이슈·다른 base·닫힌 이슈는 PR 상세를 읽지 않고 제외한다', changed, (t) => {
  const w = world();
  t.after(w.cleanup);
  w.addPr(101, 'chore/docs');
  w.addPr(102, 'feat/2-other'); w.addIssue(2);
  w.addPr(103, 'feat/3-base', { baseRefName: 'dev' }); w.addIssue(3);
  w.addPr(104, 'feat/4-closed'); w.addIssue(4, ['status:review'], 'CLOSED');
  w.addPr(105, 'feat/5-missing');
  w.state.fail['pr view detail'] = 'unexpected PR detail request';
  w.save();
  const args = ['--owned', '3', '4', '5'];
  const r = candidates(w, args);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows.map(({ pr, verdict, reasons }) => [pr, verdict, ...reasons]), [
    [101, 'EXCLUDE', '브랜치에서 이슈 번호를 못 찾음'],
    [102, 'EXCLUDE', '이 오케스트레이터가 맡은 이슈가 아님'],
    [103, 'EXCLUDE', 'base 가 dev'],
    [104, 'EXCLUDE', '이슈 #4 이 CLOSED'],
    [105, 'EXCLUDE', '이슈 #5 이 None'],
  ]);
  w.addPr(106, 'feat/6-eligible'); w.addIssue(6);
  w.save();
  const withEligible = candidates(w, [...args, '6']);
  assert.equal(withEligible.code, 2);
  assert.match(withEligible.stderr, /gh pr view: unexpected PR detail request/);
});

test('#535 candidates 는 GraphQL 제한 뒤 REST 다음 페이지를 읽고 이슈 목록의 PR 을 제외한다', (t) => {
  const w = world();
  t.after(w.cleanup);
  w.addPr(101, 'feat/1-ready');
  w.addPr(102, 'feat/2-refers-to-pr');
  w.addPr(103, 'feat/3-closed');
  w.state.fail['issue list'] = 'GraphQL: API rate limit already exceeded';
  w.state.issuePages = [Array.from({ length: 100 }, (_, i) => ({ number: 200 + i, state: 'open', labels: [] })), [
    { number: 1, state: 'open', labels: [{ name: 'status:review' }] },
    { number: 2, state: 'open', labels: [{ name: 'status:review' }], pull_request: {} },
    { number: 3, state: 'closed', labels: [] },
  ]];
  const run = () => { w.save(); return w.exec(['candidates', '--base', 'main', '--owned', '1', '2', '3'], { GH_REPO: 'ghe.example.com/owner/repo' }); };
  const r = run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows.map(({ pr, verdict }) => [pr, verdict]), [[101, 'MERGE'], [102, 'EXCLUDE'], [103, 'EXCLUDE']]);
  assert.deepEqual(r.json.rows[1].reasons, ['이슈 #2 이 None']);
  assert.deepEqual(r.json.rows[2].reasons, ['이슈 #3 이 CLOSED']);
  for (const page of ['HTTP 502: page unavailable', {}]) {
    w.state.issuePages[1] = page;
    const failed = run();
    assert.equal(failed.code, 2, failed.stderr);
    assert.match(failed.stderr, /GH_QUERY_FAILED: gh issue list/);
    assert.equal(failed.json, null);
  }
});

test('#504 mergeable 이 UNKNOWN 인 PR 이 여럿이어도 그 PR 만 다시 묻고 기다림은 회차마다 한 번이다', changed, (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b', 'feat/3-c'] });
  t.after(w.cleanup);
  for (const n of [1, 2, 3]) w.addIssue(n);
  w.addPr(101, 'feat/1-a');
  w.addPr(102, 'feat/2-b');
  w.addPr(103, 'feat/3-c');
  w.state.unknownOnce = [101, 102];
  w.save();
  const started = Date.now();
  const r = candidates(w, ['--owned', '1', '2', '3']);
  const elapsed = Date.now() - started;
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows.map((x) => [x.pr, x.verdict]), [[101, 'MERGE'], [102, 'MERGE'], [103, 'MERGE']]);
  assert.deepEqual(readFileSync(path.join(w.tmp, 'gh.json.views'), 'utf8').split('\n').filter(Boolean).map(Number), [101, 102, 103, 101, 102]);
  assert.ok(elapsed < 9000, `UNKNOWN PR 두 개가 5초씩 따로 기다리지 않는다: ${elapsed}ms`);
});

test('#504 목록과 상세 조회 사이에 PR head·base·draft·상태가 바뀌면 MERGE 가 아니라 다시 조회할 HOLD 다', changed, (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b', 'feat/3-c', 'feat/4-d', 'feat/5-e'] });
  t.after(w.cleanup);
  for (const n of [1, 2, 3, 4, 5]) {
    w.addIssue(n);
    w.addPr(100 + n, `feat/${n}-${'abcde'[n - 1]}`);
  }
  w.state.detailMoved = { 101: { headRefOid: 'b'.repeat(40) }, 102: { baseRefName: 'other' }, 103: { isDraft: true }, 104: { state: 'CLOSED' } };
  w.state.unknownOnce = [101, 102, 103, 104];
  w.save();
  const r = candidates(w, ['--owned', '1', '2', '3', '4', '5']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows.map((x) => [x.pr, x.verdict]), [[101, 'HOLD'], [102, 'HOLD'], [103, 'HOLD'], [104, 'HOLD'], [105, 'MERGE']]);
  for (const row of r.json.rows.slice(0, 4)) assert.match(row.reasons.join(' / '), /다시 조회/);
  assert.deepEqual(r.json.merge_issues, [5]);
  const views = readFileSync(path.join(w.tmp, 'gh.json.views'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(views, ['101', '102', '103', '104', '105'], '스냅샷이 바뀌면 UNKNOWN 이어도 같은 회차에 다시 묻지 않는다');
  const s = w.schedule(['--owned', '1', '2', '3', '4', '5']);
  assert.equal(s.code, 0, s.stderr);
  assert.equal(w.entry(s.json, 101).status, 'waiting', '바뀐 PR 의 목록 head 로 merge 를 준비하지 않는다');
});

test('git 조회가 실패하면 로컬 검사를 건너뛰지 않고 HOLD 다(R-03)', changed, (t) => {
  const w = world({ branches: ['feat/1-a'] });
  t.after(w.cleanup);
  w.addIssue(1);
  w.addPr(101, 'feat/1-a', { headRefOid: git(w.wts['feat/1-a'], 'rev-parse', 'HEAD~1') });
  w.save();
  const cases = {
    'worktree list': '워크트리 목록을 조회하지 못함(미push 커밋·저장 안 된 변경 확인 불가)',
    'rev-parse HEAD': '워크트리 HEAD 를 조회하지 못함',
    'status --porcelain': '워크트리 상태를 조회하지 못함',
  };
  for (const [fail, reason] of Object.entries(cases)) {
    const r = candidates(w, ['--owned', '1'], { GIT_FAIL: fail });
    assert.equal(r.code, 0, r.stderr);
    const row = r.json.rows.find((x) => x.pr === 101);
    assert.equal(row.verdict, 'HOLD', fail);
    assert.ok(row.reasons.includes(reason), `${fail}: ${row.reasons}`);
    assert.equal(r.json.action, 'none');
  }
});

test('check 0개는 ciGate 와 merge.noCi 로 판정한다(R-04)', changed, (t) => {
  const expected = [[true, 'MERGE', []], [false, 'HOLD', ['check 0개, merge.noCi=false(CI 가 돌지 않음)']],
    [null, 'HOLD', ['check 0개, merge.noCi 미정(issue-merge ci --set none|present 로 정한다)']]];
  for (const [noCi, verdict, reasons] of expected) {
    const w = world({ branches: ['feat/1-a'], noCi });
    t.after(w.cleanup);
    w.addIssue(1);
    w.addPr(101, 'feat/1-a', { statusCheckRollup: [] });
    w.save();
    const row = candidates(w, ['--owned', '1']).json.rows[0];
    assert.deepEqual([row.verdict, row.reasons], [verdict, reasons], `noCi=${noCi}`);
  }
});

/* ------------------------------------------------------------------ scheduler */

function readyWorld({ reviewed = false } = {}) {
  const branch = 'feat/1-a';
  const w = world({ branches: [branch] });
  if (reviewed) {
    const wt = w.wts[branch];
    const evidence = path.join(wt, '.issue', '1', 'evidence');
    const reviewFile = path.join(evidence, 'review.json');
    mkdirSync(evidence, { recursive: true });
    writeFileSync(reviewFile, `${JSON.stringify({
      schemaVersion: 1, issue: 1, mode: 'delegate', status: 'reviewed', base: 'main', mergeBase: null,
      reviewedSha: w.head(branch), coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [],
    }, null, 2)}\n`);
    git(wt, 'add', '-f', reviewFile);
    git(wt, 'commit', '-q', '-m', 'docs(issue-1): review');
  }
  w.addIssue(1);
  w.addPr(101, branch);
  w.save();
  return w;
}

function runAsync(w, argv) {
  return new Promise((resolve) => {
    const child = spawn('node', [SCRIPT, ...argv], { cwd: w.repo, env: w.env() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, json: code === 0 ? JSON.parse(stdout) : null, stderr }));
  });
}

test('같은 scheduler 를 동시에 두 번 돌려도 같은 PR 은 한 번만 merge 단계로 간다(T25)', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const argv = ['schedule', '--base', 'main', '--owned', '1', '--claim'];
  const results = await Promise.all([runAsync(w, argv), runAsync(w, argv), runAsync(w, argv)]);
  for (const r of results) assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(results.map((r) => r.json.claimed).flat(), [1]);
  const loser = results.find((r) => r.json.claimed.length === 0);
  assert.equal(loser.json.action, 'wait');
  assert.match(loser.json.action_reason, /이미 merge 단계/);
  const after = w.schedule(['--owned', '1', '--claim']).json;
  assert.deepEqual(after.claimed, []);
  assert.equal(after.entries.length, 1, '같은 PR 은 한 항목뿐');
  assert.equal(w.entry(after, 101).status, 'analyzing');
});

/** 실제 merge·close 실행(guarded)처럼 이슈 lock 을 쥐고 Journal 을 running 으로 남긴 채 멈춘 프로세스. */
function hangingExecutor(w, journal) {
  const code = `
    import { beginOperation, transition } from ${JSON.stringify(path.join(HERE, 'issue-journal.mjs'))};
    import { withLocks } from ${JSON.stringify(path.join(HERE, 'issue-lock.mjs'))};
    withLocks([{ scope: 'issue', id: '1' }], () => {
      let op = beginOperation({ cwd: process.cwd(), ...${JSON.stringify(journal)} });
      op = transition(op, 'prepared');
      transition(op, 'running');
      process.stdout.write('running\\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
    }, { cwd: process.cwd() });
  `;
  const child = spawn('node', ['--input-type=module', '-e', code], { cwd: w.repo, env: w.env() });
  child.fixtureRepo = w.repo;
  return new Promise((resolve, reject) => {
    child.stdout.once('data', () => resolve(child));
    child.once('exit', (c) => reject(new Error(`executor exited ${c}`)));
  });
}

const kill = (child) => new Promise((resolve) => {
  child.once('exit', () => {
    if (process.platform !== 'linux') rmSync(path.join(child.fixtureRepo, '.git', 'samsara', 'locks', 'issue-1.lock'), { force: true });
    resolve();
  });
  process.kill(child.pid, 'SIGKILL');
});

test('merging 중 죽은 merge 는 실제 PR 상태를 보고 이어간다: 열려 있으면 재시도(T26)', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  const child = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' });
  t.after(() => child.exitCode === null && child.kill('SIGKILL'));
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'merging');
  await kill(child);

  const resumed = w.schedule(['--owned', '1', '--claim']).json;
  const e = w.entry(resumed, 101);
  assert.deepEqual([e.status, e.lastError, resumed.claimed], ['awaiting-approval', 'MERGE_INTERRUPTED', []], 'claim 은 sync 가 풀지 않는다');
  assert.equal(w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']).code, 0);
  assert.deepEqual(w.entry(w.schedule(['--owned', '1']).json, 101).retryCount, 1);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).retryCount, 1, '같은 Journal 작업은 한 번만 센다');
  assert.deepEqual(w.schedule(['--owned', '1', '--claim']).json.claimed, [1], '다시 merge 단계로 넘긴다');
});

test('merging·verifying 중 죽어도 원격에서 merge 됐으면 verifying 으로 이어 close 를 남긴다(T26, T55)', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  const merge = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' });
  t.after(() => merge.exitCode === null && merge.kill('SIGKILL'));
  w.state.prState[101] = 'MERGED';
  w.save();
  await kill(merge);

  let r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'verifying');
  assert.deepEqual(r.resume, [{ pr: 101, issue: 1, next: 'issue-merge close --issue 1', reason: 'merge 뒤 close 전' }]);

  const close = await hangingExecutor(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' });
  t.after(() => close.exitCode === null && close.kill('SIGKILL'));
  r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume], ['verifying', []], 'close 가 도는 동안은 기다린다');
  await kill(close);

  r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'verifying');
  assert.equal(r.resume[0].reason, 'issue-close running');
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume], ['completed', []]);
});

test('죽은 merge·close 를 이어 completed 가 되면 그 실행들의 Journal 기록도 끝난 상태로 닫힌다(T26)', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  const key = `pr-merge:101:${w.head('feat/1-a')}`;
  await kill(await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: key, issueId: '1', branch: 'feat/1-a' }));
  const merge = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: key, issueId: '1', branch: 'feat/1-a' });
  w.state.prState[101] = 'MERGED';
  w.save();
  await kill(merge);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'verifying');
  await kill(await hangingExecutor(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' }));
  journalOp(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1' }, ['prepared', 'running', 'completed']);

  const records = () => listOperations(w.repo).map((x) => [x.record.operationType, x.record.status]);
  const pending = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(pending, 101).status, pending.resume], ['recovery-required', []], '종료 기록과 달리 원격에서 열려 있으면 완료 처리하거나 자동으로 다시 닫지 않는다');
  assert.deepEqual(records(), [['pr-merge', 'running'], ['pr-merge', 'running'], ['issue-close', 'running'], ['issue-close', 'completed']]);
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'completed');
  assert.deepEqual(records(), [['pr-merge', 'completed'], ['pr-merge', 'completed'], ['issue-close', 'failed'], ['issue-close', 'completed']]);
  assert.equal(listOperations(w.repo)[2].record.errorCode, 'INTERRUPTED', '코멘트를 달았는지 모르는 close 는 완료로 보지 않는다');
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'completed', '다시 돌려도 같다');
});

test('완료된 항목이어도 이슈 lock 을 쥔 close 실행의 기록은 그 실행이 끝날 때까지 건드리지 않는다', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  const close = await hangingExecutor(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' });
  t.after(() => close.exitCode === null && close.kill('SIGKILL'));
  const closeStatus = () => listOperations(w.repo).find((x) => x.record.operationType === 'issue-close').record.status;

  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'completed');
  assert.equal(closeStatus(), 'running', '살아 있는 실행의 기록이다');
  await kill(close);
  w.schedule(['--owned', '1']);
  assert.equal(closeStatus(), 'failed');
});

test('대기 중 PR 에 새 commit 이 오면 재평가하고 이전 head 의 승인을 쓰지 않는다', (t) => {
  const w = readyWorld({ reviewed: true });
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  const oldHead = w.head('feat/1-a');
  writeFileSync(path.join(w.tmp, 'batch.txt'), `MERGE-BATCH pr=#101 head=${oldHead.slice(0, 7)} preflight=clean ci=none critic=proceed\n`);
  const approved = w.exec(['approve', '--operation', 'pr-merge', '--batch-file', path.join(w.tmp, 'batch.txt')]);
  assert.equal(approved.json?.recorded, true, approved.stderr || JSON.stringify(approved.json));
  assert.equal(w.schedule(['--owned', '1']).json.entries[0].approvalReference, approved.json.approvalId);
  w.exec(['schedule', 'hold', '--base', 'main', '--pr', '101', '--reason', '결함 확인']);

  writeFileSync(path.join(w.wts['feat/1-a'], 'fix.txt'), 'fix\n');
  git(w.wts['feat/1-a'], 'add', '.');
  git(w.wts['feat/1-a'], 'commit', '-q', '-m', 'fix');
  w.state.prs[0].headRefOid = w.head('feat/1-a');
  w.save();
  const e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.equal(e.expectedHeadSha, w.head('feat/1-a'));
  assert.equal(e.approvalReference, null, '이전 head 승인은 참조하지 않는다');
  assert.deepEqual([e.status, e.holdReason], ['ready', null], '보류는 새 commit 으로 풀리고 다시 판정한다');
});

test('HOLD 는 사유와 함께 유지되고 MERGE 판정이 와도 새 commit 전까지 풀리지 않는다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  const held = w.exec(['schedule', 'hold', '--base', 'main', '--pr', '101', '--reason', '결함 확인으로 보류']);
  assert.equal(held.json.status, 'waiting');
  const r = w.schedule(['--owned', '1', '--claim']).json;
  assert.deepEqual([w.entry(r, 101).status, w.entry(r, 101).holdReason, r.claimed], ['waiting', '결함 확인으로 보류', []]);
  w.exec(['schedule', 'hold', '--base', 'main', '--pr', '101', '--clear']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'ready');
});

test('재시도는 상한을 넘으면 failed 로 멈추고 새 commit 이 와야 다시 판정한다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  for (let i = 1; i <= 4; i += 1) {
    assert.deepEqual(w.schedule(['--owned', '1', '--claim']).json.claimed, [1], `회차 ${i}`);
    w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']);
  }
  let e = w.entry(w.schedule(['--owned', '1', '--claim']).json, 101);
  assert.deepEqual([e.status, e.retryCount, e.lastError], ['failed', 4, 'DISPATCH_RELEASED']);
  git(w.wts['feat/1-a'], 'commit', '-q', '--allow-empty', '-m', 'again');
  w.state.prs[0].headRefOid = w.head('feat/1-a');
  w.save();
  e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.retryCount], ['ready', 0]);
});

test('선행 이슈를 반영해 순서를 정하고 묶음 밖 선행이 열려 있으면 blocked 다', (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b', 'feat/3-c'] });
  t.after(w.cleanup);
  for (const n of [1, 2, 3]) w.addIssue(n);
  w.addIssue(9, []);
  w.state.bodies = { 1: '## 선행 이슈\n\n- [ ] #2 b\n', 3: '## 선행 이슈\n\n- [ ] #9 열린 선행\n' };
  w.addPr(101, 'feat/1-a');
  w.addPr(102, 'feat/2-b');
  w.addPr(103, 'feat/3-c');
  w.save();
  const r = w.schedule(['--owned', '1', '2', '3']).json;
  assert.deepEqual(r.merge_issues, [2, 1], '선행 #2 가 먼저');
  assert.equal(w.entry(r, 103).status, 'blocked');
  assert.match(w.entry(r, 103).statusReason, /#9\(open\)/);
  assert.deepEqual(w.entry(r, 101).dependencyIds, [2]);
  w.state.fail = { 'issue view': 'HTTP 502' };
  w.save();
  const unknown = w.schedule(['--owned', '1', '2', '3']);
  assert.equal(unknown.code, 2, '선행 조회 실패는 후보 없음이 아니라 오류다(T59)');
  assert.ok(unknown.json.errors.some((e) => e.code === 'ISSUE_STATE_UNAVAILABLE'));
  assert.deepEqual(unknown.json.entries.map((e) => e.status), ['blocked', 'blocked', 'blocked'], '선행 조회 실패는 통과로 보지 않는다');
});

test('scheduler 의 gh 조회 실패는 오류로 끝나고 저장된 상태를 바꾸지 않는다(T59)', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const first = w.schedule(['--owned', '1']).json;
  const before = readFileSync(first.store, 'utf8');
  w.state.fail = { 'pr list': 'HTTP 502' };
  w.save();
  const r = w.schedule(['--owned', '1', '--claim']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /GH_QUERY_FAILED/);
  assert.equal(readFileSync(first.store, 'utf8'), before);
});

test('#643 자동 종료 뒤 진행 라벨이 어긋나면 기본 close 를 안내하고 보정 후에만 완료한다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  w.state.prState[101] = 'MERGED';
  w.state.issues[0].state = 'CLOSED';
  for (const labels of [['status:review'], [], ['status:close', 'status:review']]) {
    w.state.issues[0].labels = labels.map((name) => ({ name }));
    w.save();
    const r = w.schedule(['--owned', '1']).json;
    assert.deepEqual([w.entry(r, 101).status, r.resume.map((x) => x.next)], ['verifying', ['issue-merge close --issue 1']]);
  }
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  const r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume], ['completed', []]);
});

test('scheduler 밖에서 merge·close 된 PR 은 원격 상태를 따라 completed 가 된다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  w.state.prState[101] = 'MERGED';
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  const r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'completed');
  assert.deepEqual(w.entry(r, 101).statusReason, '이슈 CLOSED');
});

test('scheduler 밖 PR 상태 조회가 실패하면 상태를 추측하지 않고 오류로 남긴다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  w.state.prState[101] = 'MERGED';
  w.state.fail = { 'pr view': 'HTTP 502' };
  w.save();
  const r = w.schedule(['--owned', '1']);
  assert.equal(r.code, 2);
  assert.deepEqual(r.json.errors.map((e) => [e.pr, e.code]), [[101, 'PR_STATE_UNAVAILABLE']]);
  assert.equal(w.entry(r.json, 101).status, 'ready');
});

/** Journal 에 작업 하나를 남기고 끝나는 프로세스. statuses 순서대로 전이한다. */
function journalOp(w, journal, statuses, errorCode = 'MERGE_NOT_OBSERVED') {
  const code = `
    import { beginOperation, transition } from ${JSON.stringify(path.join(HERE, 'issue-journal.mjs'))};
    let op = beginOperation({ cwd: process.cwd(), ...${JSON.stringify(journal)} });
    for (const s of ${JSON.stringify(statuses)}) op = transition(op, s, s === 'recovery-required' ? { errorCode: ${JSON.stringify(errorCode)} } : {});
  `;
  execFileSync('node', ['--input-type=module', '-e', code], { cwd: w.repo, env: w.env() });
}

test('같은 묶음의 선행 이슈가 보류되면 후행 이슈도 넘기지 않는다', (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b'] });
  t.after(w.cleanup);
  w.addIssue(1);
  w.addIssue(2);
  w.state.bodies = { 1: '## 선행 이슈\n\n- [ ] #2 b\n' };
  w.addPr(101, 'feat/1-a');
  w.addPr(102, 'feat/2-b');
  w.save();
  w.schedule(['--owned', '1', '2']);
  w.exec(['schedule', 'hold', '--base', 'main', '--pr', '102', '--reason', '결함 확인']);
  const r = w.schedule(['--owned', '1', '2', '--claim']).json;
  assert.deepEqual(r.claimed, []);
  assert.deepEqual([w.entry(r, 101).status, w.entry(r, 101).statusReason], ['blocked', '선행 이슈 미완료: #2(waiting)']);
});

test('recovery-required 라도 원격에서 merge 됐으면 verifying 으로 이어간다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' },
    ['prepared', 'running', 'recovery-required']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'recovery-required');
  w.state.prState[101] = 'MERGED';
  w.save();
  const r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'verifying');
  assert.equal(r.resume[0].next, 'issue-merge close --issue 1');
});

test('merging 중 새 commit 이 오면 끊긴 merge 를 정리한 뒤 새 head 로 다시 판정한다', async (t) => {
  const w = readyWorld({ reviewed: true });
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  const oldHead = w.head('feat/1-a');
  writeFileSync(path.join(w.tmp, 'batch.txt'), `MERGE-BATCH pr=#101 head=${oldHead.slice(0, 7)} preflight=clean ci=none critic=proceed\n`);
  assert.equal(w.exec(['approve', '--operation', 'pr-merge', '--batch-file', path.join(w.tmp, 'batch.txt')]).json?.recorded, true);
  w.schedule(['--owned', '1', '--claim']);
  const child = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${oldHead}`, issueId: '1', branch: 'feat/1-a' });
  t.after(() => child.exitCode === null && child.kill('SIGKILL'));
  git(w.wts['feat/1-a'], 'commit', '-q', '--allow-empty', '-m', 'late');
  w.state.prs[0].headRefOid = w.head('feat/1-a');
  w.save();
  assert.deepEqual([w.entry(w.schedule(['--owned', '1']).json, 101).status, w.entry(w.schedule(['--owned', '1']).json, 101).expectedHeadSha], ['merging', oldHead]);
  await kill(child);
  let e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.expectedHeadSha, e.approvalReference], ['awaiting-approval', w.head('feat/1-a'), null]);
  w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']);
  e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.expectedHeadSha, e.approvalReference], ['ready', w.head('feat/1-a'), null]);
});

test('같은 base 의 다른 오케스트레이터가 맡은 항목은 취소·대기·release 하지 않는다', (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b'] });
  t.after(w.cleanup);
  w.addIssue(1);
  w.addIssue(2);
  w.addPr(101, 'feat/1-a');
  w.addPr(102, 'feat/2-b');
  w.save();
  assert.deepEqual(w.schedule(['--owned', '1', '--claim']).json.claimed, [1]);
  const other = w.schedule(['--owned', '2', '--claim']).json;
  assert.deepEqual([other.claimed, other.entries.map((e) => e.pr)], [[2], [102]]);
  w.exec(['schedule', 'release', '--base', 'main', '--owned', '2']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'analyzing');
  assert.equal(w.exec(['schedule', 'release', '--base', 'main']).code, 2, '범위 없는 release 는 거부');
});

test('실패한 merge 뒤 release 는 한 번만 세고 상한에 닿으면 failed, 닫히면 cancelled 다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const key = { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' };
  for (let i = 1; i <= 4; i += 1) {
    assert.deepEqual(w.schedule(['--owned', '1', '--claim']).json.claimed, [1], `회차 ${i}`);
    journalOp(w, key, ['prepared', 'running', 'failed']);
    assert.equal(w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']).code, 0);
    const r = w.schedule(['--owned', '1']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(w.entry(r.json, 101).retryCount, i, '같은 실패를 두 번 세지 않는다');
  }
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'failed');
  w.state.prState[101] = 'CLOSED';
  w.save();
  const closed = w.schedule(['--owned', '1']);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(w.entry(closed.json, 101).status, 'cancelled');
});

test('조회 실패가 있으면 --claim 해도 넘기지 않는다', (t) => {
  const w = world({ branches: ['feat/1-a', 'feat/2-b'] });
  t.after(w.cleanup);
  w.addIssue(1);
  w.addIssue(2);
  w.addPr(101, 'feat/1-a');
  w.addPr(102, 'feat/2-b');
  w.save();
  w.schedule(['--owned', '1', '2']);
  w.state.prState[102] = 'MERGED';
  w.state.fail = { 'pr view': 'HTTP 502' };
  w.save();
  const r = w.schedule(['--owned', '1', '2', '--claim']);
  assert.equal(r.code, 2);
  assert.deepEqual([r.json.claimed, r.json.action], [[], 'wait']);
  assert.equal(w.entry(r.json, 101).status, 'ready');
});

test('--live·--owned 에 숫자가 아닌 값이 오면 조용히 무시하지 않고 실패한다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const r = w.exec(['candidates', '--base', 'main', '--owned', '1', '--live', '#1']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /^✗ 이슈 번호가 아니다: #1 .*\n\n사용법:/);
  assert.doesNotMatch(r.stderr, /USAGE/);
});

test('실행 중에 죽은 merge 를 release 하면 한 번만 센다', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  const child = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' });
  t.after(() => child.exitCode === null && child.kill('SIGKILL'));
  await kill(child);
  assert.equal(w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']).code, 0);
  const e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.retryCount, e.lastError], ['ready', 1, 'DISPATCH_RELEASED']);
});

test('recovery-required 에서 재시도 상한에 닿아도 sync 가 멈추지 않고 failed 가 된다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const key = { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' };
  for (let i = 1; i <= 3; i += 1) {
    w.schedule(['--owned', '1', '--claim']);
    w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']);
  }
  journalOp(w, key, ['prepared', 'running', 'recovery-required']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'recovery-required');
  journalOp(w, key, ['prepared', 'running', 'interrupted']);
  const r = w.schedule(['--owned', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([w.entry(r.json, 101).status, w.entry(r.json, 101).retryCount], ['failed', 4]);
});

test('merge tab 이 살아 있는 동안 merge 가 한 번 실패해도 같은 PR 을 다시 넘기지 않는다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'failed']);
  const r = w.schedule(['--owned', '1', '--claim']).json;
  assert.deepEqual([w.entry(r, 101).status, r.claimed], ['analyzing', []]);
  assert.equal(w.exec(['schedule', 'mark', '--base', 'main', '--pr', '101', '--status', 'awaiting-approval']).code, 0);
  assert.equal(w.exec(['schedule', 'release', '--base', 'main', '--pr', '101']).code, 0);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).retryCount, 1);
});

test('recovery 를 기다리는 merge 의 PR 조회가 실패하면 상태를 바꾸지 않고 오류로 남긴다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'recovery-required']);
  w.state.fail = { 'pr view': 'HTTP 502' };
  w.save();
  const r = w.schedule(['--owned', '1']);
  assert.equal(r.code, 2);
  assert.deepEqual([w.entry(r.json, 101).status, r.json.errors[0].code], ['ready', 'PR_STATE_UNAVAILABLE']);
});

test('claim 된 항목이 복구·취소를 거치면 claim 이 풀려 다시 판정되고 빠져나온다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  const key = { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' };
  w.schedule(['--owned', '1', '--claim']);
  journalOp(w, key, ['prepared', 'running', 'recovery-required']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'recovery-required');
  journalOp(w, key, ['prepared', 'running', 'interrupted']);
  let e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.retryCount], ['ready', 1], 'recovery 뒤 열린 PR 은 재시도로 빠져나온다');

  w.schedule(['--owned', '1', '--claim']);
  w.state.prState[101] = 'CLOSED';
  w.save();
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'cancelled');
  w.addIssue(9, []);
  w.state.bodies = { 1: '## 선행 이슈\n\n- [ ] #9 열린 선행\n' };
  w.state.prState[101] = 'OPEN';
  w.save();
  const r = w.schedule(['--owned', '1', '--claim']).json;
  assert.deepEqual([w.entry(r, 101).status, r.claimed], ['blocked', []], '다시 열린 PR 은 남은 claim 없이 다시 판정한다');
});

for (const code of ['STATUS_NOT_OBSERVED', 'CLOSE_NOT_OBSERVED']) test(`#643 이슈가 닫혀도 ${code} 복구는 표준 close 의 재확인을 기다린다`, (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.state.issues[0].state = 'CLOSED';
  w.save();
  const close = { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1' };
  journalOp(w, close, ['prepared', 'running', 'recovery-required'], code);
  const r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, w.entry(r, 101).statusReason, r.resume], ['recovery-required', code, []]);
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  journalOp(w, close, ['prepared', 'running', 'completed']);
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'completed');
});

test('지난 회차의 close 기록은 새로 merge 된 PR 을 완료로 만들지 않는다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'completed']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.save();
  const r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume.map((x) => x.next)], ['verifying', ['issue-merge close --issue 1']]);
});

test('release 는 merge 가 아직 도는 항목을 busy 로 알리고, 끝난 뒤에는 되돌린다', async (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1', '--claim']);
  const child = await hangingExecutor(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' });
  t.after(() => child.exitCode === null && child.kill('SIGKILL'));
  assert.equal(w.entry(w.schedule(['--owned', '1']).json, 101).status, 'merging');
  let out = w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']).json;
  assert.deepEqual([out.released.length, out.busy.map((e) => e.pr)], [0, [101]]);
  await kill(child);
  out = w.exec(['schedule', 'release', '--base', 'main', '--owned', '1']).json;
  assert.deepEqual([out.released.map((e) => e.pr), out.busy], [[101], []]);
  const e = w.entry(w.schedule(['--owned', '1']).json, 101);
  assert.deepEqual([e.status, e.retryCount], ['ready', 1]);
});

test('merge 기록 없이 원격에서 merge 된 PR 은 지난 close 기록이 아니라 실제 이슈 상태로 완료를 판정한다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.save();
  let r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume.map((x) => x.next)], ['verifying', ['issue-merge close --issue 1']]);
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'completed');
});

test('T32 merge 뒤 통합 검증 실패를 기록하면 verifying 에서 recovery-required 로 가고, 재실행은 close 를 내지 않고 그 상태에서 이어진다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.save();
  let r = w.schedule(['--owned', '1']).json;
  assert.deepEqual([w.entry(r, 101).status, r.resume.map((x) => x.next)], ['verifying', ['issue-merge close --issue 1']]);

  const close = { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' };
  journalOp(w, close, ['prepared', 'running', 'recovery-required'], 'INTEGRATION_FAILED');
  for (let i = 0; i < 2; i += 1) {
    r = w.schedule(['--owned', '1']).json;
    const e = w.entry(r, 101);
    assert.deepEqual([e.status, e.statusReason, r.resume], ['recovery-required', 'INTEGRATION_FAILED', []], '이슈를 닫으라고 하지 않는다');
  }
  assert.equal(w.state.issues[0].state, 'OPEN');
  w.state.issues[0].state = 'CLOSED';
  w.save();
  r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'recovery-required', '자동으로 닫힌 이슈도 실패 기록이 있으면 완료가 아니다');

  journalOp(w, close, ['prepared', 'running', 'completed']);
  w.state.issues[0].state = 'CLOSED';
  w.state.issues[0].labels = [{ name: 'status:close' }];
  w.save();
  r = w.schedule(['--owned', '1']).json;
  assert.equal(w.entry(r, 101).status, 'completed');
});

test('T32 Journal 정리로 merge 기록만 지워져도 scheduler 는 남은 통합 실패 기록으로 recovery-required 를 유지한다', (t) => {
  const w = readyWorld();
  t.after(w.cleanup);
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'pr-merge', idempotencyKey: `pr-merge:101:${w.head('feat/1-a')}`, issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'completed']);
  w.state.prState[101] = 'MERGED';
  w.save();
  w.schedule(['--owned', '1']);
  journalOp(w, { operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1', branch: 'feat/1-a' }, ['prepared', 'running', 'recovery-required'], 'INTEGRATION_FAILED');
  const dir = path.join(w.repo, '.git', 'samsara', 'journal');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    if (JSON.parse(readFileSync(path.join(dir, f), 'utf8')).operationType === 'pr-merge') rmSync(path.join(dir, f));
  }
  w.state.issues[0].state = 'CLOSED';
  w.save();
  for (let i = 0; i < 2; i += 1) {
    const r = w.schedule(['--owned', '1']).json;
    const e = w.entry(r, 101);
    assert.deepEqual([e.status, e.statusReason, r.resume], ['recovery-required', 'INTEGRATION_FAILED', []], '기준을 잃어도 완료로 기울지 않는다');
  }
});

test('#355 저장 파일에 허용되지 않는 status 가 있으면 schedule·mark 가 TypeError 대신 SCHEDULER_CORRUPT 로 멈추고 overview 도 같은 판정이다', (t) => {
  for (const bad of ['bogus', ['preflight'], ['resolving']]) {
    const w = readyWorld();
    t.after(w.cleanup);
    const first = w.schedule(['--owned', '1']).json;
    const store = JSON.parse(readFileSync(first.store, 'utf8'));
    const [key] = Object.keys(store.entries);
    store.entries[key].status = bad;
    writeFileSync(first.store, JSON.stringify(store));
    const before = readFileSync(first.store, 'utf8');
    for (const args of [['--owned', '1'], ['mark', '--pr', String(store.entries[key].prNumber), '--status', 'resolving']]) {
      const r = args[0] === 'mark' ? w.exec(['schedule', 'mark', '--base', 'main', ...args.slice(1)]) : w.schedule(args);
      assert.equal(r.code, 2, r.stderr);
      assert.match(r.stderr, /SCHEDULER_CORRUPT: 항목 \S+ 의 status .* 는 허용되지 않는다/);
      assert.doesNotMatch(r.stderr, /TypeError/);
    }
    assert.equal(readFileSync(first.store, 'utf8'), before, `status ${JSON.stringify(bad)} 를 바꿔 저장하지 않는다`);
    const queue = spawnSync('node', [OBSERVE, 'queue', '--json'], { cwd: w.repo, encoding: 'utf8', env: w.env() });
    assert.equal(queue.status, 0, queue.stderr);
    assert.deepEqual(JSON.parse(queue.stdout).unreadable.map((u) => u.error), ['SCHEDULER_CORRUPT'], `overview 쪽도 ${JSON.stringify(bad)} 를 손상으로 본다`);
  }
});

test('#355 손상 scheduler 파일은 schedule·mark 와 queue·doctor·overview 가 모두 SCHEDULER_CORRUPT 로 보고 저장 파일을 바꾸지 않는다', (t) => {
  const cases = {
    'status 없음': (s, k) => { delete s.entries[k].status; },
    'prNumber 없음': (s, k) => { delete s.entries[k].prNumber; },
    'history 없음': (s, k) => { delete s.entries[k].history; },
    'history null': (s, k) => { s.entries[k].history = null; },
    'settledOperations 없음': (s, k) => { delete s.entries[k].settledOperations; },
    'issueId null': (s, k) => { s.entries[k].issueId = null; },
    'prNumber 문자열': (s, k) => { s.entries[k].prNumber = String(s.entries[k].prNumber); },
    'retryCount 없음': (s, k) => { delete s.entries[k].retryCount; },
    'observedAt 객체': (s, k) => { s.entries[k].observedAt = {}; },
    'observedAt ISO 가 아닌 날짜': (s, k) => { s.entries[k].observedAt = 'December 17, 1995 03:24:00'; },
    'observedAt 미래': (s, k) => { s.entries[k].observedAt = '2999-01-01T00:00:00.000Z'; },
    'prNumber 가 키와 다름': (s, k) => { s.entries[k].prNumber = 999; },
    'entries 배열': (s) => { s.entries = []; },
    'entries null': (s) => { s.entries = null; },
    'entries 문자열': (s) => { s.entries = 'x'; },
    'baseBranch 가 위치와 다름': (s) => { s.baseBranch = 'other'; },
    'repositoryId 가 위치와 다름': (s) => { s.repositoryId = '0000000000000000'; },
  };
  for (const [name, corrupt] of Object.entries(cases)) {
    const w = readyWorld();
    t.after(w.cleanup);
    const first = w.schedule(['--owned', '1']).json;
    const store = JSON.parse(readFileSync(first.store, 'utf8'));
    const [key] = Object.keys(store.entries);
    corrupt(store, key);
    writeFileSync(first.store, JSON.stringify(store));
    const before = readFileSync(first.store, 'utf8');
    for (const r of [w.schedule(['--owned', '1']), w.exec(['schedule', 'mark', '--base', 'main', '--pr', key, '--status', 'resolving'])]) {
      assert.equal(r.code, 2, `${name}: ${r.stderr}`);
      assert.match(r.stderr, /SCHEDULER_CORRUPT: /, name);
      assert.doesNotMatch(r.stderr, /TypeError|\n\s+at /, name);
      assert.doesNotMatch(r.stderr, /undefined/, `${name}: 사유에 undefined 를 쓰지 않는다`);
    }
    assert.equal(readFileSync(first.store, 'utf8'), before, `${name}: 저장 파일을 바꾸지 않는다`);
    const observe = (args) => {
      const r = spawnSync('node', [OBSERVE, ...args, '--json'], { cwd: w.repo, encoding: 'utf8', env: w.env() });
      assert.equal(r.status, 0, `${name} ${args[0]}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };
    assert.deepEqual(observe(['queue']).unreadable.map((u) => u.error), ['SCHEDULER_CORRUPT'], `${name}: queue`);
    assert.ok(observe(['doctor', '--offline']).findings.some((f) => f.code === 'SCHEDULER_CORRUPT'), `${name}: doctor`);
    assert.deepEqual(observe(['overview', '1', '--offline']).schedulerUnreadable.map((u) => u.error), ['SCHEDULER_CORRUPT'], `${name}: overview`);
  }
});

test('#355 손상 사유는 없는 필드를 undefined 대신 "없음" 과 허용값·필요한 모양으로 알린다', async () => {
  const { entryProblem, SCHEDULER_STATUSES } = await import('./issue-scheduler-store.mjs');
  const base = { prNumber: 5, issueId: 1, status: 'waiting', retryCount: 0, history: [], settledOperations: [] };
  assert.equal(entryProblem('5', base), null);
  const { status: _s, ...noStatus } = base;
  assert.equal(entryProblem('5', noStatus), `status 없음 (가능: ${SCHEDULER_STATUSES.join('|')})`);
  assert.equal(entryProblem('5', { ...base, status: 'bogus' }), `status "bogus" 는 허용되지 않는다 (가능: ${SCHEDULER_STATUSES.join('|')})`);
  const { prNumber: _p, ...noPr } = base;
  assert.equal(entryProblem('5', noPr), 'prNumber 없음 (필요: 양의 정수)');
  assert.equal(entryProblem('5', { ...base, issueId: 0 }), 'issueId 값이 맞지 않는다 (받은 값: 0, 필요: 양의 정수)');
  assert.equal(entryProblem('5', { ...base, prNumber: 9 }), 'prNumber 9 가 항목 키 "5" 와 다르다');
  assert.equal(entryProblem('5', { ...base, history: 'x'.repeat(100) }), `history 값이 맞지 않는다 (받은 값: "${'x'.repeat(36)}..., 필요: 배열)`);
});

test('#355 값이 없을(undefined·null) 때 scheduler 사유 문구는 undefined·null 대신 "없음" 을 쓴다', async (t) => {
  const { entryProblem, storeProblem } = await import('./issue-scheduler-store.mjs');
  const where = { fileName: 'x.json', repositoryId: 'r' };
  const reasons = [
    ...[{}, null, [], { schemaVersion: null }, { schemaVersion: undefined }].map((store) => storeProblem(store, where).detail),
    storeProblem({ schemaVersion: 2 }, where).detail,
  ];
  const base = { prNumber: 5, issueId: 1, status: 'waiting', retryCount: 0, history: [], settledOperations: [] };
  for (const field of ['status', 'prNumber', 'issueId', 'retryCount', 'history', 'settledOperations']) {
    for (const absent of [undefined, null]) reasons.push(entryProblem('5', { ...base, [field]: absent }));
  }
  for (const reason of reasons) assert.doesNotMatch(reason, /undefined|null/, reason);
  assert.deepEqual(reasons.slice(0, 6), [...Array(5).fill('schemaVersion 없음 (지원: 1)'), 'schemaVersion 2 는 지원하지 않는다 (지원: 1)']);
  assert.ok(reasons.slice(6).every((reason) => / 없음 \((가능|필요): /.test(reason)), reasons.slice(6).join('\n'));

  const w = readyWorld();
  t.after(w.cleanup);
  const first = w.schedule(['--owned', '1']).json;
  const store = JSON.parse(readFileSync(first.store, 'utf8'));
  delete store.schemaVersion;
  writeFileSync(first.store, JSON.stringify(store));
  for (const r of [w.schedule(['--owned', '1']), w.exec(['schedule', 'mark', '--base', 'main', '--pr', Object.keys(store.entries)[0], '--status', 'resolving'])]) {
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /SCHEDULER_UNSUPPORTED_SCHEMA: schemaVersion 없음 \(지원: 1\): /);
    assert.doesNotMatch(r.stderr, /undefined/);
  }
  const queue = spawnSync('node', [OBSERVE, 'queue', '--json'], { cwd: w.repo, encoding: 'utf8', env: w.env() });
  assert.deepEqual(JSON.parse(queue.stdout).unreadable.map((u) => u.error), ['SCHEDULER_UNSUPPORTED_SCHEMA']);
});

test('#355 공유 판정의 SCHEDULER_STATUSES 는 scheduler 전이표의 상태와 같다', async () => {
  const { SCHEDULER_STATUSES } = await import('./issue-scheduler-store.mjs');
  const { TRANSITIONS } = await import('./issue-merge-scheduler.mjs');
  assert.deepEqual([...SCHEDULER_STATUSES], Object.keys(TRANSITIONS));
});
