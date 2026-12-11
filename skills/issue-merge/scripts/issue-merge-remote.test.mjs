import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #216. merge 직전·직후의 원격 상태 확인(T55, T60, T61, 설계 19.6~19.10).
 * 원격은 로컬 bare 저장소, gh 는 상태 파일을 쓰는 가짜다. 가짜의 pr merge 는 bare 저장소의 main 에 실제 커밋을 올리고,
 * GitHub 의 자동 종료 규칙(squash·merge 는 제목·본문·커밋, rebase 는 본문·커밋, 수동 연결은 항상)으로 이슈를 닫는다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const HELD = 3;

const FAKE_GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const file = process.env.GH_STATE;
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, argv.join(' ') + '\n');
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const out = (v) => process.stdout.write(JSON.stringify(v) + '\n');
const git = (...a) => execFileSync('git', ['-C', process.env.ORIGIN, '-c', 'user.name=gh', '-c', 'user.email=gh@x', ...a], { encoding: 'utf8' }).trim();
if (argv[0] === 'api' && argv.some((a) => a.includes('isInMergeQueue'))) {
  if (!s.api.graphql) process.exit(1);
  out({ data: { repository: { pullRequest: { isInMergeQueue: Boolean(s.inQueue) } } } });
  process.exit(0);
}
if (argv[0] === 'api') {
  const reply = s.api[argv[1]];
  if (!reply || reply.fail) { process.stderr.write((reply && reply.fail) || 'gh: Not Found (HTTP 404)\n'); process.exit(1); }
  out(reply.body);
  process.exit(0);
}
switch (argv.slice(0, 2).join(' ')) {
  case 'pr view': out(s.pr); break;
  case 'pr checks': out([{ name: 'test', bucket: 'pass' }]); break;
  case 'pr merge': {
    if (s.pr.state === 'MERGED') { process.stderr.write('Pull request #42 was already merged\n'); process.exit(1); }
    if (s.mergeMode === 'unobserved') break;
    // gh 는 터미널이 아니면 queue 에 넣을 때 아무것도 찍지 않고, 이미 queue 에 있으면 이 줄을 찍는다.
    if (s.mergeMode === 'queue-fail') { process.stderr.write('! The merge strategy for main is set by the merge queue\nGraphQL: Pull request is not mergeable\n'); process.exit(1); }
    if (s.mergeMode === 'queue') {
      if (s.inQueue) process.stdout.write('! Pull request #42 is already queued to merge\n');
      s.inQueue = true; save(); break;
    }
    const method = argv[3].slice(2);
    const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#[0-9]+\b/i;
    const sources = [s.pr.body, ...s.pr.commits.map((c) => c.messageHeadline + '\n\n' + c.messageBody), ...(method === 'rebase' ? [] : [s.pr.title])];
    if (sources.some((t) => closing.test(t)) || s.pr.closingIssuesReferences.length) s.issueState = 'CLOSED';
    if (s.mergeMode === 'race') git('update-ref', 'refs/heads/main', git('commit-tree', git('rev-parse', 'refs/heads/main^{tree}'), '-p', 'refs/heads/main', '-m', 'other merge'));
    const base = git('rev-parse', 'refs/heads/main');
    const tree = (c) => git('rev-parse', c + '^{tree}');
    let oid;
    if (method === 'squash') oid = git('commit-tree', tree(s.pr.headRefOid), '-p', base, '-m', s.pr.title);
    else if (method === 'merge') oid = git('commit-tree', tree(s.pr.headRefOid), '-p', base, '-p', s.pr.headRefOid, '-m', 'Merge pull request #42');
    else {
      oid = base;
      const fork = git('merge-base', base, s.pr.headRefOid);
      for (const c of git('rev-list', '--reverse', fork + '..' + s.pr.headRefOid).split('\n')) oid = git('commit-tree', tree(c), '-p', oid, '-m', 'rebased');
    }
    git('update-ref', 'refs/heads/main', oid);
    s.pr.state = 'MERGED';
    s.pr.mergeCommit = s.mergeMode === 'no-commit' ? null : { oid };
    save();
    if (s.mergeMode === 'crash') process.kill(process.ppid, 'SIGKILL');
    break;
  }
  case 'issue view': out({ number: 7, state: s.issueState, labels: [], comments: [] }); break;
  case 'issue close': s.issueState = 'CLOSED'; save(); break;
}
`;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function world({ title = 'feat: work', body = '작업 요약', commitMessage = 'work', linked = [], extraCommits = 0 } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-remote-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt');
  mkdirSync(bin);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'b.txt'), 'work\n');
  git(wt, 'add', 'b.txt');
  git(wt, 'commit', '-q', '-m', commitMessage);
  for (let i = 0; i < extraCommits; i += 1) {
    writeFileSync(path.join(wt, `c${i}.txt`), `${i}\n`);
    git(wt, 'add', '.');
    git(wt, 'commit', '-q', '-m', `more ${i}`);
  }
  const reviewedSha = git(wt, 'rev-parse', 'HEAD');
  mkdirSync(path.join(wt, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(wt, '.issue', '7', 'evidence', 'review.json'),
    JSON.stringify({ schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', reviewedSha, findings: [] }));
  git(wt, 'add', '-f', '.issue/7/evidence/review.json');
  git(wt, 'commit', '-q', '-m', 'docs(issue-7): review');
  git(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);

  const stateFile = path.join(tmp, 'gh-state.json');
  const log = path.join(tmp, 'gh.log');
  const [headline, ...rest] = commitMessage.split('\n');
  writeFileSync(stateFile, JSON.stringify({
    pr: {
      number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main',
      headRefOid: git(wt, 'rev-parse', 'HEAD'), baseRefOid: git(repo, 'rev-parse', 'HEAD'),
      title, body, commits: [{ messageHeadline: headline, messageBody: rest.join('\n').trim() }],
      mergeCommit: null, closingIssuesReferences: linked.map((number) => ({ number })),
    },
    issueState: 'OPEN',
    mergeMode: 'normal',
    api: {},
  }));
  const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const patch = (p) => writeFileSync(stateFile, JSON.stringify({ ...read(), ...p }));
  const env = { ...process.env, HOME: tmp, GH_STATE: stateFile, GH_LOG: log, ORIGIN: origin, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const cli = (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    if (process.platform !== 'linux' && r.signal === 'SIGKILL') {
      rmSync(path.join(repo, '.git', 'samsara', 'locks', 'issue-7.lock'), { force: true });
    }
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { code: r.status, signal: r.signal, json, stderr: r.stderr, merges: calls.filter((c) => c.startsWith('pr merge')) };
  };
  const approve = () => {
    const file = path.join(tmp, 'batch.txt');
    writeFileSync(file, `MERGE-BATCH pr=#42 head=${read().pr.headRefOid} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
    const r = cli('approve', '--operation', 'pr-merge', '--batch-file', file);
    assert.equal(r.code, 0, JSON.stringify(r.json) + r.stderr);
  };
  const merge = (method = 'squash') => cli('merge', '--pr', '42', '--head', read().pr.headRefOid, '--method', method);
  const journal = () => {
    const dir = path.join(repo, '.git', 'samsara', 'journal');
    return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')))
      .filter((op) => op.operationType === 'pr-merge')
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt)) : [];
  };
  return { repo, wt, origin, read, patch, cli, approve, merge, journal, done: () => rmSync(tmp, { recursive: true, force: true }) };
}

function within(opts, body) {
  const w = world(opts);
  try {
    w.approve();
    body(w);
  } finally {
    w.done();
  }
}

test('T60 merge 뒤 merge commit 을 조회해 Journal 과 출력에 기록한다', () => within({}, (w) => {
  const verifiedBase = w.read().pr.baseRefOid;
  const r = w.merge();
  assert.equal(r.code, 0, r.stderr);
  const mergeCommit = git(w.origin, 'rev-parse', 'refs/heads/main');
  assert.equal(r.json.merged, true);
  assert.equal(r.json.mergeObserved, true);
  assert.equal(r.json.mergeCommit, mergeCommit);
  assert.equal(r.json.baseAtMerge, verifiedBase);
  assert.equal(r.json.baseRaced, false);
  const [op] = w.journal();
  assert.equal(op.status, 'completed');
  assert.equal(op.headAfter, mergeCommit);
  assert.equal(op.observedState.mergeCommit, mergeCommit);
}));

test('T60 gh 가 성공해도 MERGED 가 관측되지 않으면 완료가 아니다', () => {
  for (const mode of ['unobserved', 'no-commit']) {
    within({}, (w) => {
      w.patch({ mergeMode: mode });
      const r = w.merge();
      assert.equal(r.code, 1, `${mode}: ${r.stderr}`);
      assert.equal(r.json.merged, false, mode);
      assert.equal(r.json.mergeObserved, false, mode);
      assert.equal(r.json.recoveryRequired, true, mode);
      const [op] = w.journal();
      assert.equal(op.status, 'recovery-required', mode);
      assert.equal(op.errorCode, 'MERGE_NOT_OBSERVED', mode);

      const close = w.cli('close', '--issue', '7', '--no-status');
      assert.equal(close.code, HELD, mode);
      assert.equal(close.json.holdCode, 'MERGE_NOT_OBSERVED', mode);
      assert.equal(w.read().issueState, 'OPEN', mode);
    });
  }
});

test('T55 merge API 성공 직후 프로세스가 죽어도 재실행은 merge 를 다시 부르지 않고 완료를 확인한다', () => within({}, (w) => {
  w.patch({ mergeMode: 'crash' });
  const killed = w.merge();
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(killed.merges.length, 1);
  assert.equal(w.read().pr.state, 'MERGED');

  const again = w.merge();
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(again.merges, [], '이미 merge 된 PR 에 gh pr merge 를 다시 부르지 않는다');
  assert.equal(again.json.merged, true);
  assert.equal(again.json.reconciled, true);
  assert.equal(again.json.mergeCommit, w.read().pr.mergeCommit.oid);
  const ops = w.journal();
  assert.equal(ops.length, 2);
  assert.deepEqual(ops.map((op) => op.status), ['completed', 'completed'], '죽은 프로세스의 running 기록도 확인된 merge 로 닫는다');
  assert.ok(ops.every((op) => op.headAfter === w.read().pr.mergeCommit.oid));
}));

test('T61 세 merge 방식 모두 통합 검증 전에 이슈가 자동으로 닫히지 않는다', () => {
  const cases = [
    { name: '제목', opts: { title: 'fix: closes #7' }, blocks: { squash: 'title', merge: 'title', rebase: null } },
    { name: '본문', opts: { body: 'Resolves #7' }, blocks: { squash: 'body', merge: 'body', rebase: 'body' } },
    { name: '커밋', opts: { commitMessage: 'work\n\nFixes #7' }, blocks: { squash: 'commits', merge: 'commits', rebase: 'commits' } },
    { name: '수동 연결', opts: { linked: [7] }, blocks: { squash: 'linked', merge: 'linked', rebase: 'linked' } },
    { name: '저장소·URL 형식', opts: { commitMessage: 'work\n\nCloses: o/r#7\nFixes https://github.com/o/r/issues/7' }, blocks: { squash: 'commits', merge: 'commits', rebase: 'commits' } },
    { name: '없음', opts: {}, blocks: { squash: null, merge: null, rebase: null } },
  ];
  for (const { name, opts, blocks } of cases) {
    for (const method of ['squash', 'merge', 'rebase']) {
      within(opts, (w) => {
        w.patch({ api: PROTECTED });
        const r = w.merge(method);
        const label = `${method} ${name}`;
        if (blocks[method]) {
          assert.equal(r.code, HELD, label);
          assert.equal(r.json.holdCode, 'AUTO_CLOSE_TRIGGER_REMAINS', label);
          assert.deepEqual([...new Set(r.json.triggerSources.map((t) => t.source))], [blocks[method]], label);
          assert.deepEqual(r.merges, [], label);
        } else {
          assert.equal(r.code, 0, `${label}: ${r.stderr}`);
          assert.equal(r.json.issueAutoClosed, false, label);
        }
        assert.equal(w.read().issueState, 'OPEN', label);
      });
    }
  }
});

test('merge queue 가 없다고 확인되지 않으면 rebase 도 PR 제목을 검사한다', () => within({ title: 'fix: closes #7' }, (w) => {
  const r = w.merge('rebase');
  assert.equal(r.code, HELD, r.stderr);
  assert.equal(r.json.holdCode, 'AUTO_CLOSE_TRIGGER_REMAINS');
  assert.deepEqual(r.json.triggerSources, [{ source: 'title', issue: 7 }]);
  assert.equal(w.read().issueState, 'OPEN');
}));

test('merge 뒤 이슈가 닫혀 있으면 자동 종료로 보고한다', () => within({}, (w) => {
  w.patch({ issueState: 'CLOSED' });
  const r = w.merge();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.issueAutoClosed, true);
  assert.match(r.json.hint, /이미 자동으로 닫혀 있다면/);
}));

test('열린 PR 의 baseRefOid 가 낡았어도 원격 base 를 읽어 그 base 로 검증하고 merge 한다', () => within({}, (w) => {
  git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'earlier merge');
  git(w.repo, 'push', '-q', 'origin', 'main');
  const remoteBase = git(w.origin, 'rev-parse', 'refs/heads/main');
  const r = w.merge();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.verifiedBase, remoteBase);
  assert.equal(r.json.baseAtMerge, remoteBase);
  assert.equal(r.json.baseRaced, false);
}));

test('원격 base 가 이 PR 과 충돌하게 움직였으면 merge 하지 않고 멈춘다', () => within({}, (w) => {
  writeFileSync(path.join(w.repo, 'b.txt'), 'other side\n');
  git(w.repo, 'add', 'b.txt');
  git(w.repo, 'commit', '-q', '-m', 'conflicting merge');
  git(w.repo, 'push', '-q', 'origin', 'main');
  const r = w.merge();
  assert.equal(r.code, HELD, r.stderr);
  assert.equal(r.json.holdCode, 'PREFLIGHT_NOT_CLEAN');
  assert.deepEqual(r.merges, []);
}));

test('검증한 base 와 서버 merge 사이에 다른 merge 가 들어가면 baseRaced 로 보고한다', () => within({}, (w) => {
  w.patch({ mergeMode: 'race' });
  const verified = git(w.origin, 'rev-parse', 'refs/heads/main');
  const r = w.merge();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.verifiedBase, verified);
  assert.notEqual(r.json.baseAtMerge, verified);
  assert.equal(r.json.baseRaced, true);
}));

test('merge·rebase 방식에서도 merge commit 이 올라간 base 를 찾는다', () => {
  for (const method of ['merge', 'rebase']) {
    within({ extraCommits: 2 }, (w) => {
      const verified = git(w.origin, 'rev-parse', 'refs/heads/main');
      const r = w.merge(method);
      assert.equal(r.code, 0, `${method}: ${r.stderr}`);
      assert.equal(r.json.baseAtMerge, verified, method);
      assert.equal(r.json.baseRaced, false, method);
    });
  }
});

test('원격 base ref 를 읽지 못하면 최신 base 를 검증하지 못한 것이라 merge 하지 않는다', () => within({}, (w) => {
  git(w.repo, 'remote', 'set-url', 'origin', path.join(w.repo, 'missing.git'));
  const r = w.merge();
  assert.equal(r.code, HELD, r.stderr);
  assert.equal(r.json.holdCode, 'STALE_BASE');
  assert.equal(r.json.remoteBase, null);
  assert.deepEqual(r.merges, []);
}));

test('스택 base 가 지워져 PR 이 기본 브랜치로 재지정되면 원격 조회보다 먼저 STALE_BASE_BRANCH 로 멈춘다', () => {
  const w = world();
  try {
    w.patch({ pr: { ...w.read().pr, baseRefName: 'stack' } });
    w.approve();
    w.patch({ pr: { ...w.read().pr, baseRefName: 'main' } });
    const r = w.merge();
    assert.equal(r.code, HELD, r.stderr);
    assert.equal(r.json.holdCode, 'STALE_BASE_BRANCH');
    assert.deepEqual(r.merges, []);
  } finally {
    w.done();
  }
});

test('merge 되지 않고 닫힌 PR 은 merge 하지 않는다', () => within({}, (w) => {
  w.patch({ pr: { ...w.read().pr, state: 'CLOSED' } });
  const r = w.merge();
  assert.equal(r.code, HELD);
  assert.equal(r.json.holdCode, 'PR_NOT_OPEN');
  assert.deepEqual(r.merges, []);
}));

const PROTECTED = {
  'repos/{owner}/{repo}/branches/main': { body: { name: 'main', protected: true } },
  'repos/{owner}/{repo}/branches/main/protection/required_status_checks': { body: { strict: true, contexts: ['test'] } },
  'repos/{owner}/{repo}/rules/branches/main': { body: [] },
  graphql: { body: { data: { repository: { mergeQueue: null } } } },
};

test('branch protection·ruleset·required up-to-date·merge queue 를 조회해 보고하고 조회 실패는 unknown 이다', () => {
  const cases = [
    { api: PROTECTED, want: { branchProtection: 'enabled', rulesets: 'none', requiredUpToDate: 'enabled', mergeQueue: 'none' } },
    {
      api: {
        ...PROTECTED,
        'repos/{owner}/{repo}/branches/main': { body: { name: 'main', protected: false } },
        'repos/{owner}/{repo}/rules/branches/main': { body: [{ type: 'deletion' }] },
      },
      want: { branchProtection: 'none', rulesets: 'enabled', requiredUpToDate: 'none', mergeQueue: 'none' },
    },
    {
      api: { ...PROTECTED, 'repos/{owner}/{repo}/branches/main/protection/required_status_checks': { fail: 'gh: Required status checks not enabled (HTTP 404)' } },
      want: { branchProtection: 'enabled', rulesets: 'none', requiredUpToDate: 'none', mergeQueue: 'none' },
    },
    {
      api: { ...PROTECTED, 'repos/{owner}/{repo}/branches/main/protection/required_status_checks': { fail: 'gh: Not Found (HTTP 404)' }, graphql: { fail: 'HTTP 502' } },
      want: { branchProtection: 'enabled', rulesets: 'none', requiredUpToDate: 'unknown', mergeQueue: 'unknown' },
    },
    { api: {}, want: { branchProtection: 'unknown', rulesets: 'unknown', requiredUpToDate: 'unknown', mergeQueue: 'unknown' } },
  ];
  for (const { api, want } of cases) {
    within({}, (w) => {
      w.patch({ api });
      const r = w.merge();
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(r.json.governance, want, JSON.stringify(api));
      assert.deepEqual(w.journal()[0].observedState.governance, want);
    });
  }
});

test('queue 경고를 찍고 실패한 merge 는 queue 대기가 아니라 실패다', () => within({}, (w) => {
  w.patch({ mergeMode: 'queue-fail', api: { ...PROTECTED, 'repos/{owner}/{repo}/rules/branches/main': { body: [{ type: 'merge_queue', parameters: {} }] } } });
  const r = w.merge();
  assert.equal(r.code, 1, r.stderr);
  assert.equal(r.json.merged, false);
  assert.equal(r.json.held, undefined);
  assert.equal(w.journal()[0].status, 'failed');
}));

test('merge queue 가 켜진 저장소에서는 queue 에 넣는 데서 멈추고 merge 된 뒤 재실행이 완료를 확인한다', () => within({}, (w) => {
  w.patch({
    mergeMode: 'queue',
    api: { ...PROTECTED, 'repos/{owner}/{repo}/rules/branches/main': { body: [{ type: 'merge_queue', parameters: {} }] } },
  });
  const queued = w.merge();
  assert.equal(queued.code, HELD, queued.stderr);
  assert.equal(queued.json.holdCode, 'MERGE_QUEUED', '터미널이 아니어서 gh 가 안내를 찍지 않아도 PR 을 조회해 안다');
  assert.equal(queued.json.governance.mergeQueue, 'enabled');
  assert.equal(w.journal()[0].errorCode, 'MERGE_QUEUED');

  const still = w.merge();
  assert.equal(still.code, HELD, still.stderr);
  assert.equal(still.json.holdCode, 'MERGE_QUEUED');

  const oid = git(w.origin, 'rev-parse', 'refs/heads/main');
  w.patch({ pr: { ...w.read().pr, state: 'MERGED', mergeCommit: { oid } } });
  const done = w.merge();
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(done.merges, []);
  assert.equal(done.json.reconciled, true);
  assert.equal(done.json.mergeCommit, oid);
  assert.ok(w.journal().every((op) => op.status === 'completed'), 'queue 대기로 남은 기록도 닫는다');
}));
