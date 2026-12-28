import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { findAttribution } from './issue-media.mjs';
import { ciGate } from './issue-merge-ci.mjs';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';
import { transition } from './issue-journal.mjs';
import { recordResolverPass } from './issue-merge-resolver.mjs';
import { createReviewRunner, finishFallback } from '../../issue-review/scripts/review-runner.mjs';

/*
 * 이슈 #206. phase 를 거치지 않고 merge·close·cleanup 을 직접 불러도 승인 레코드와 최신 상태 재검증을
 * 통과해야 실행되는지 확인한다. 원격은 bare 저장소, gh 는 상태 파일을 읽고 쓰는 가짜다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const HELD = 3;

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const file = process.env.GH_STATE;
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, argv.join(' ') + '\\n');
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
const pr = (s.prs && s.prs[argv[2]]) || s.pr;
const checks = s.checksByPr && s.checksByPr[argv[2]] !== undefined ? s.checksByPr[argv[2]] : s.checks;
switch (argv.slice(0, 2).join(' ')) {
  case 'pr view': if (s.prViewFails) process.exit(1); out(pr); break;
  case 'pr list': out([{ number: s.pr.number, state: s.pr.state }]); break;
  case 'pr checks':
    if (checks === 'error') { process.stderr.write('error connecting to api.github.com\\n'); process.exit(1); }
    if (checks === 'zero') { process.stderr.write("no checks reported on the 'feat/7-x' branch\\n"); process.exit(1); }
    out(checks); break;
  case 'pr merge':
    if (s.mergeFails) { process.stderr.write('HTTP 502: Server Error\\n'); process.exit(1); }
    if (s.mergeHangs) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); process.exit(0); }
    pr.state = 'MERGED'; pr.mergeCommit = { oid: 'f'.repeat(40) }; save(); break;
  case 'issue view':
    if (s.viewStates?.length) { s.issueState = s.viewStates.shift(); save(); }
    if (s.hideClosed && s.issueState === 'CLOSED') process.exit(1);
    out({ number: 7, state: s.issueState, labels: s.labels.map(name => ({ name })), comments: s.hideComments ? [] : (s.comments || []).map((body, i) => ({ body, createdAt: (s.commentTimes || [])[i] })) }); break;
  case 'issue edit': {
    if (s.crashOn === 'issue edit') { process.kill(process.ppid, 'SIGKILL'); break; }
    if (s.editStuck) break;
    const labels = new Set(s.labels);
    for (let i = 3; i < argv.length; i++) {
      if (argv[i] === '--add-label') labels.add(argv[++i]);
      else if (argv[i] === '--remove-label') labels.delete(argv[++i]);
    }
    if (s.reopenOnEdit) s.issueState = 'OPEN';
    s.labels = [...labels]; save(); break;
  }
  case 'issue comment': s.comments = [...(s.comments || []), fs.readFileSync(argv[argv.indexOf('--body-file') + 1], 'utf8')]; s.commentTimes = [...(s.commentTimes || []), new Date().toISOString()]; save(); break;
  case 'issue close': if (s.closeStuck) break; if (s.closeFails) { if (s.closedDespiteFailure) { s.issueState = 'CLOSED'; save(); } process.stderr.write('HTTP 502\\n'); process.exit(1); } s.issueState = 'CLOSED'; save(); if (s.crashOn === 'issue close') process.kill(process.ppid, 'SIGKILL'); break;
}
`;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// #213: merge 는 PR head 에 실린 review.json 이 그 head 의 코드에 유효해야 한다. issue-review record 와 같은 형식이다.
function writeReview(cwd, issue, reviewedSha) {
  mkdirSync(path.join(cwd, '.issue', String(issue), 'evidence'), { recursive: true });
  writeFileSync(path.join(cwd, '.issue', String(issue), 'evidence', 'review.json'), `${JSON.stringify({
    schemaVersion: 1, issue, mode: 'delegate', status: 'reviewed', base: 'main', mergeBase: null, reviewedSha,
    coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [],
  }, null, 2)}\n`);
}

function world() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-guard-'));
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
  git(wt, 'commit', '-q', '-m', 'work');
  writeReview(wt, 7, git(wt, 'rev-parse', 'HEAD'));
  git(wt, 'add', '-f', '.issue');
  git(wt, 'commit', '-q', '-m', 'docs(issue-7): review');
  git(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);

  const stateFile = path.join(tmp, 'gh-state.json');
  const log = path.join(tmp, 'gh.log');
  const state = {
    pr: {
      number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main',
      headRefOid: git(wt, 'rev-parse', 'HEAD'), baseRefOid: git(repo, 'rev-parse', 'HEAD'),
      title: 'feat: work', body: '작업 요약', commits: [], mergeCommit: null, closingIssuesReferences: [],
    },
    checks: [{ name: 'test', bucket: 'pass' }],
    issueState: 'OPEN', labels: [],
  };
  const setState = (patch) => {
    const next = { ...JSON.parse(readFileSync(stateFile, 'utf8')), ...patch };
    writeFileSync(stateFile, JSON.stringify(next));
  };
  const setPr = (patch) => setState({ pr: { ...JSON.parse(readFileSync(stateFile, 'utf8')).pr, ...patch } });
  writeFileSync(stateFile, JSON.stringify(state));

  const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const env = { ...process.env, ...identity, HOME: tmp, GH_STATE: stateFile, GH_LOG: log, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const cli = (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    if (process.platform !== 'linux' && r.signal === 'SIGKILL') {
      rmSync(path.join(repo, '.git', 'samsara', 'locks', 'issue-7.lock'), { force: true });
    }
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { code: r.status, json, stdout: r.stdout, stderr: r.stderr, calls };
  };
  const batch = (lines) => {
    const file = path.join(tmp, 'batch.txt');
    writeFileSync(file, `${lines.join('\n')}\n`);
    return cli('approve', '--operation', 'pr-merge', '--batch-file', file);
  };
  const head = () => JSON.parse(readFileSync(stateFile, 'utf8')).pr.headRefOid;
  const approveMerge = (extra = {}) => {
    const v = { pr: 42, head: head(), preflight: 'clean', ci: 'success', critic: 'proceed', ...extra };
    return batch([`MERGE-BATCH pr=#${v.pr} head=${v.head} preflight=${v.preflight} ci=${v.ci} critic=${v.critic}`, 'MERGE-BATCH integration=1/1']);
  };
  const merge = (h = head()) => cli('merge', '--pr', '42', '--head', h, '--method', 'squash');
  const commonDir = path.join(repo, '.git');
  return {
    tmp, repo, wt, origin, commonDir, env, git, cli, batch, approveMerge, merge, head, setState, setPr,
    done: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

const mutations = (calls) => calls.filter((c) => /^(pr merge|issue close|issue edit|issue comment)\b/.test(c));
const journal = (w) => {
  const dir = path.join(w.commonDir, 'samsara', 'journal');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8'))) : [];
};
const approvalFiles = (w) => {
  const dir = path.join(w.commonDir, 'samsara', 'approvals');
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f));
};

test('T42 승인 레코드 없이 merge·close 를 직접 부르면 실행하지 않고 held 한다', () => {
  const w = world();
  try {
    const m = w.merge();
    assert.equal(m.code, HELD, m.stderr);
    assert.equal(m.json.holdCode, 'MERGE_APPROVAL_REQUIRED');
    assert.equal(m.json.merged, false);
    assert.deepEqual(mutations(m.calls), []);

    const c = w.cli('close', '--issue', '7');
    assert.equal(c.code, HELD, c.stderr);
    assert.equal(c.json.holdCode, 'CLOSE_APPROVAL_REQUIRED');
    assert.deepEqual(mutations(c.calls), []);
    assert.deepEqual(journal(w), [], '승인이 없으면 Journal 도 열지 않는다');
  } finally {
    w.done();
  }
});

test('T42 dry-run 이 auto 가 아닌 워크트리는 승인 없이 지우지 않는다', () => {
  const w = world();
  try {
    const r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--force');
    assert.equal(r.code, HELD, r.stderr);
    assert.equal(r.json.holdCode, 'CLEANUP_APPROVAL_REQUIRED');
    assert.ok(r.json.askReasons.includes('이슈가 열려 있음'), JSON.stringify(r.json.askReasons));
    assert.ok(existsSync(w.wt));

    assert.equal(w.cli('approve', '--operation', 'worktree-cleanup', '--worktree', w.wt).code, 0);
    const done = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--force');
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.json.worktreeRemoved, true);
    assert.equal(existsSync(w.wt), false);
    assert.equal(journal(w).find((op) => op.operationType === 'worktree-cleanup').status, 'completed');
  } finally {
    w.done();
  }
});

test('승인한 PR·head 는 lock·Journal 을 거쳐 merge 되고 postcondition 을 확인한다', () => {
  const w = world();
  try {
    const a = w.approveMerge();
    assert.equal(a.code, 0, JSON.stringify(a.json) + a.stderr);
    assert.match(a.json.approvalId, /^issue-merge:pr-merge:[0-9a-f]{64}$/);
    assert.deepEqual(a.json.allowedOperations, ['pr-merge', 'issue-close']);

    const m = w.merge();
    assert.equal(m.code, 0, m.stderr);
    assert.equal(m.json.merged, true);
    assert.equal(m.json.mergeObserved, true);
    assert.equal(m.json.approvalId, a.json.approvalId);
    assert.deepEqual(mutations(m.calls), [`pr merge 42 --squash --match-head-commit ${w.head()}`]);
    const op = journal(w).find((o) => o.operationType === 'pr-merge');
    assert.equal(op.status, 'completed');
    assert.equal(op.headAfter, 'f'.repeat(40));
    assert.deepEqual(op.history.map((h) => h.status), ['requested', 'prepared', 'running', 'completed']);

    const c = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(c.code, 0, c.stderr);
    assert.equal(c.json.closed, true);
    assert.equal(c.json.closeObserved, true);
    assert.deepEqual(mutations(c.calls), ['issue close 7']);
  } finally {
    w.done();
  }
});

test('#619 close 뒤의 상태 맞추기 명령이 모두 실패해도 끝난 merge·close 결과는 그대로다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().json.merged, true);
    const closed = w.cli('close', '--issue', '7');
    assert.deepEqual([closed.code, closed.json.closed, closed.json.closeObserved], [0, true, true], closed.stderr);
    const snapshot = () => [readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8'), journal(w), git(w.repo, 'rev-parse', 'HEAD')];
    const before = snapshot();

    git(w.repo, 'remote', 'set-url', 'origin', path.join(w.tmp, 'none'));
    const sync = w.cli('sync-base');
    assert.deepEqual([sync.json.ok, sync.json.skipped], [false, 'error']);
    // 이 가짜 gh 는 관계와 이슈 목록에 답하지 않는다.
    for (const args of [['close-parents', '7'], ['external-merged']]) {
      const r = w.cli(...args);
      assert.equal(r.code, 1, `${args[0]}: ${r.stdout}`);
      assert.deepEqual(mutations(r.calls), []);
    }
    assert.deepEqual(snapshot(), before);
    const again = w.cli('close', '--issue', '7');
    assert.deepEqual([again.code, again.json.closed, again.json.alreadyClosed], [0, true, true], '다시 불러도 닫힌 결과를 낸다');
  } finally {
    w.done();
  }
});

test('#618 approve --flow 는 merge 까지 정한 이슈의 PR 만 기록하고 근거를 승인 레코드에 남긴다', () => {
  const w = world();
  try {
    const file = path.join(w.tmp, 'flow-batch.txt');
    const lines = (...integration) => writeFileSync(file, [`MERGE-BATCH pr=#42 head=${w.head()} preflight=clean ci=success critic=proceed`, ...integration, ''].join('\n'));
    lines('MERGE-BATCH integration=2/2');
    const approve = () => w.cli('approve', '--operation', 'pr-merge', '--batch-file', file, '--flow');
    const flows = path.join(w.commonDir, 'samsara', 'flows');
    const record = (issue, until, body = issue) => {
      mkdirSync(flows, { recursive: true });
      writeFileSync(path.join(flows, `${issue}.json`), JSON.stringify({ schemaVersion: 1, issue: body, until, source: 'option', recordedAt: 't' }));
    };
    const refused = (why) => {
      const r = approve();
      assert.equal(r.code, HELD, why);
      assert.equal(r.json.recorded, false, why);
      assert.deepEqual(r.json.refused, [{ pr: 42, refused: 'FLOW_NOT_APPROVED' }], why);
    };
    refused('기록 없음');
    record(8, 'merge');
    refused('다른 이슈의 기록');
    record(7, 'pr');
    refused('pr 까지만 정함');
    record(7, 'merge', 8);
    refused('내용이 다른 이슈를 가리키는 기록');
    assert.equal(w.merge().json.holdCode, 'MERGE_APPROVAL_REQUIRED');

    record(7, 'merge');
    for (const bad of [[], ['MERGE-BATCH integration=0/0'], ['MERGE-BATCH integration=1/2'], ['MERGE-BATCH integration=2/2', 'MERGE-BATCH integration=2/2']]) {
      lines(...bad);
      const r = approve();
      assert.equal(r.code, 1, bad.join());
      assert.match(r.stderr, /전부 통과일 때만 기록한다/);
    }
    assert.equal(w.merge().json.holdCode, 'MERGE_APPROVAL_REQUIRED');
    lines('MERGE-BATCH integration=2/2');

    for (const until of ['release', 'merge']) {
      record(7, until);
      const a = approve();
      assert.equal(a.code, 0, a.stderr);
      assert.equal(a.json.approvalChannel, `issue-merge approve --flow: #7 until=${until} (option, t)`);
    }
    assert.equal(w.merge().json.merged, true);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').code, 0);
    assert.ok(existsSync(path.join(flows, '7.json')), '이슈를 닫지 않으면 범위도 끝나지 않는다');
    w.setState({ closeStuck: true });
    const stuck = w.cli('close', '--issue', '7', '--integration', 'passed', '--no-status');
    assert.deepEqual([stuck.code, stuck.json.closed, stuck.json.closeObserved, stuck.json.recoveryRequired], [1, false, false, true]);
    assert.match(stuck.json.reason, /OPEN/);
    assert.equal(journal(w).some(op => op.observedState?.statusSkipped), false, '닫힘 미관측은 --no-status 완료가 아니다');
    assert.ok(existsSync(path.join(flows, '7.json')), '닫힘을 확인하지 못했으면 범위를 지우지 않는다');
    w.setState({ closeStuck: false, editStuck: true });
    const missing = w.cli('close', '--issue', '7', '--integration', 'passed');
    assert.deepEqual([missing.code, missing.json.closed, missing.json.closeObserved, missing.json.recoveryRequired], [1, false, true, true]);
    assert.match(missing.json.reason, /status:close/);
    assert.equal(existsSync(path.join(flows, '7.json')), false, '닫은 이슈의 범위는 다음 PR 을 승인하지 않는다');
    assert.equal(w.cli('approve', '--operation', 'worktree-cleanup', '--worktree', w.wt, '--flow').code, 2);
  } finally {
    w.done();
  }
});

test('T32 merge 뒤 통합 검증이 실패하면 close 가 이슈를 닫지 않고 recovery-required 로 남기며, 재검증 통과 뒤에만 닫는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);

    const comment = path.join(w.tmp, 'fail.md');
    writeFileSync(comment, '통합 실패\n');
    const withComment = w.cli('close', '--issue', '7', '--integration', 'failed', '--comment-file', comment);
    assert.notEqual(withComment.code, 0, '코멘트를 조용히 버리지 않고 거부한다');
    assert.deepEqual(mutations(withComment.calls), []);

    w.setState({ issueState: 'CLOSED' });
    const failed = w.cli('close', '--issue', '7', '--integration', 'failed');
    assert.equal(failed.code, 0, failed.stderr);
    assert.deepEqual([failed.json.closed, failed.json.integrationFailed, failed.json.recoveryRequired], [false, true, true]);
    assert.equal(failed.json.issueState, 'CLOSED', '자동으로 닫힌 이슈는 다시 열어야 한다는 것을 알 수 있다');
    w.setState({ issueState: 'OPEN' });
    assert.deepEqual(mutations(failed.calls), [], '라벨·코멘트·close 를 건드리지 않는다');
    const op = journal(w).filter((o) => o.operationType === 'issue-close').at(-1);
    assert.deepEqual([op.status, op.errorCode], ['recovery-required', 'INTEGRATION_FAILED']);
    assert.match(op.recoveryAction, /close --issue 7 --integration passed/);

    for (let i = 0; i < 2; i += 1) {
      const again = w.cli('close', '--issue', '7', '--no-status');
      assert.equal(again.code, HELD, again.stderr);
      assert.equal(again.json.holdCode, 'INTEGRATION_NOT_VERIFIED');
      assert.deepEqual(mutations(again.calls), [], '재실행해도 실패 기록에서 멈춘다');
    }

    const bad = w.cli('close', '--issue', '7', '--integration', 'maybe');
    assert.notEqual(bad.code, 0);
    assert.deepEqual(mutations(bad.calls), []);

    const held = w.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.deepEqual([held.code, held.json.holdCode, mutations(held.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    assert.equal(w.approveMerge().code, 0);
    const passed = w.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.equal(passed.code, 0, passed.stderr);
    assert.deepEqual([passed.json.closed, passed.json.closeObserved], [true, true]);
    assert.deepEqual(mutations(passed.calls), ['issue close 7']);
    const closes = journal(w).filter((o) => o.operationType === 'issue-close').sort((a, b) => a.operationId.localeCompare(b.operationId));
    assert.deepEqual(closes.map((o) => o.status), ['completed', 'completed'], 'passed 로 닫으면 앞의 실패 기록도 끝난다');
    const [settled, closer] = closes;
    assert.equal(settled.errorCode, 'INTEGRATION_FAILED', '실패 이력은 남는다');
    assert.ok(settled.recoveryAction.includes(closer.operationId), settled.recoveryAction);
  } finally {
    w.done();
  }
});

test('T32 이미 닫은 이슈에 실패를 기록한 뒤 passed 로 다시 닫으면 실패 기록이 끝난다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--no-status').json.closed, true);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.issueState, 'CLOSED');
    assert.equal(w.cli('close', '--issue', '7', '--no-status').json.holdCode, 'INTEGRATION_NOT_VERIFIED');

    const passed = w.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(passed.json.alreadyClosed, undefined, '지름길로 끝나지 않는다');
    assert.deepEqual(journal(w).filter((o) => o.operationType === 'issue-close').map((o) => o.status), ['completed', 'completed', 'completed']);

    const plain = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.json.alreadyClosed, true);
    assert.deepEqual(mutations(plain.calls), []);
  } finally {
    w.done();
  }
});

test('T43 다른 PR·다른 head 의 승인으로는 merge 하지 않는다', () => {
  const w = world();
  try {
    w.setPr({ number: 43 });
    assert.equal(w.approveMerge({ pr: 43 }).code, 0);
    w.setPr({ number: 42 });
    const otherPr = w.merge();
    assert.equal(otherPr.code, HELD);
    assert.equal(otherPr.json.holdCode, 'MERGE_APPROVAL_REQUIRED');
    assert.deepEqual(otherPr.json.rejected.map((r) => r.reason), ['other-pr']);

    assert.equal(w.approveMerge().code, 0);
    const otherHead = w.merge('e'.repeat(40));
    assert.equal(otherHead.code, 1, '검사한 head 와 PR head 가 다르면 기존대로 head-changed 다');
    const sameHeadOtherRecord = w.merge(w.head());
    assert.equal(sameHeadOtherRecord.code, 0, sameHeadOtherRecord.stderr);
  } finally {
    w.done();
  }
});

test('T43 손으로 만들거나 고친 레코드, 만료된 레코드는 거부한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const [file] = approvalFiles(w);
    const genuine = JSON.parse(readFileSync(file, 'utf8'));

    writeFileSync(file, JSON.stringify({ ...genuine, expiresAt: '2999-01-01T00:00:00.000Z' }));
    let r = w.merge();
    assert.equal(r.code, HELD);
    assert.deepEqual(r.json.rejected.map((x) => x.reason), ['signature-invalid']);

    const { mac, ...body } = genuine;
    writeFileSync(file, JSON.stringify({ ...body, mac: 'a'.repeat(64) }));
    assert.deepEqual(w.merge().json.rejected.map((x) => x.reason), ['signature-invalid']);

    writeFileSync(file, JSON.stringify({ mergeApproved: true, pr: 42 }));
    assert.deepEqual(w.merge().json.rejected.map((x) => x.reason), ['malformed']);

    const key = Buffer.from(readFileSync(path.join(w.commonDir, 'samsara', 'approval.key'), 'utf8').trim(), 'hex');
    const expired = { ...body, expiresAt: new Date(Date.now() - 1000).toISOString() };
    writeFileSync(file, JSON.stringify({ ...expired, mac: createHmac('sha256', key).update(canonicalJsonBytes(expired)).digest('hex') }));
    r = w.merge();
    assert.equal(r.code, HELD);
    assert.deepEqual(r.json.rejected.map((x) => x.reason), ['expired']);
    assert.deepEqual(mutations(r.calls), []);
  } finally {
    w.done();
  }
});

test('#351 approval.key 가 32바이트가 아니면 approve 는 기록하지 않고 merge 는 그 키로 서명한 레코드를 인정하지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const keyFile = path.join(w.commonDir, 'samsara', 'approval.key');
    for (const bad of ['', 'ab'.repeat(16), 'zz'.repeat(32)]) {
      writeFileSync(keyFile, bad);
      const a = w.approveMerge();
      assert.equal(a.code, HELD, `${JSON.stringify(bad)} ${a.stdout}`);
      assert.deepEqual([a.json.holdCode, a.json.recorded], ['APPROVAL_STORE_INVALID', false]);
      assert.match(a.json.detail, /32바이트/);
      const r = w.merge();
      assert.equal(r.code, HELD);
      assert.equal(r.json.holdCode, 'MERGE_APPROVAL_REQUIRED');
      assert.match(r.json.rejected[0].reason, /^approval-store-invalid: .*32바이트/);
      assert.deepEqual(mutations(r.calls), []);
    }
    assert.equal(approvalFiles(w).length, 1, '거부된 approve 는 레코드를 남기지 않는다');

    rmSync(keyFile);
    assert.equal(w.approveMerge().code, 0, '키를 지우면 다음 approve 가 새 키를 만든다');
    assert.equal(readFileSync(keyFile, 'utf8').length, 64);
    assert.equal(w.merge().code, 0);
  } finally {
    w.done();
  }
});

test('#351 처음 approve 여럿이 동시에 돌아도 모두 같은 32바이트 키로 서명하고 merge 가 그 레코드를 인정한다', async () => {
  const w = world();
  try {
    const file = path.join(w.tmp, 'batch.txt');
    writeFileSync(file, `MERGE-BATCH pr=#42 head=${w.head()} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
    // 키 64자를 쓰기 직전에 0.3초 멈춰, 키 파일이 생겼지만 아직 비어 있는 순간을 다른 approve 가 반드시 보게 한다.
    const slowKey = path.join(w.tmp, 'slow-key.mjs');
    writeFileSync(slowKey, `import fs from 'node:fs';
const hex = (data) => /^[0-9a-f]{64}$/.test(String(data));
const pause = () => { fs.appendFileSync(${JSON.stringify(path.join(w.tmp, 'paused'))}, '1'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); };
const { writeSync, writeFileSync } = fs;
fs.writeSync = (fd, data, ...rest) => { if (hex(data)) pause(); return writeSync(fd, data, ...rest); };
fs.writeFileSync = (file, data, opts) => {
  if (!String(file).endsWith('approval.key') || !hex(data)) return writeFileSync(file, data, opts);
  const fd = fs.openSync(file, opts?.flag ?? 'w', opts?.mode ?? 0o666);
  try { pause(); writeSync(fd, data); } finally { fs.closeSync(fd); }
};
`);
    const env = { ...w.env, NODE_OPTIONS: `--import=${pathToFileURL(slowKey).href}` };
    const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, 'approve', '--operation', 'pr-merge', '--batch-file', file], { cwd: w.repo, env });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ code, out }));
    })));
    assert.deepEqual(runs.map((r) => r.code), Array(8).fill(0), runs.map((r) => r.out).join('\n'));
    assert.ok(existsSync(path.join(w.tmp, 'paused')), '키를 쓰는 순간의 지연이 실제로 걸렸다');
    const samsara = path.join(w.commonDir, 'samsara');
    assert.match(readFileSync(path.join(samsara, 'approval.key'), 'utf8'), /^[0-9a-f]{64}$/);
    assert.deepEqual(readdirSync(samsara).filter((n) => n.includes('approval.key.')), [], '임시 키 파일이 남지 않는다');
    assert.ok(approvalFiles(w).length >= 1, '같은 밀리초의 같은 승인은 같은 approvalId 라 한 파일로 모인다');
    const r = w.merge();
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(r.json.rejected ?? [], [], '어느 레코드도 서명 오류로 버려지지 않는다');
  } finally {
    w.done();
  }
});

test('#351 approvals 디렉터리·approval.key·samsara 가 symlink 면 승인 레코드를 쓰지도 읽지도 않는다', () => {
  const cases = {
    approvals: (w, outside) => {
      rmSync(path.join(w.commonDir, 'samsara', 'approvals'), { recursive: true });
      symlinkSync(outside, path.join(w.commonDir, 'samsara', 'approvals'));
    },
    'approval.key': (w, outside) => {
      const key = path.join(w.commonDir, 'samsara', 'approval.key');
      renameSync(key, path.join(outside, 'approval.key'));
      symlinkSync(path.join(outside, 'approval.key'), key);
    },
    samsara: (w, outside) => {
      rmSync(outside, { recursive: true });
      renameSync(path.join(w.commonDir, 'samsara'), outside);
      symlinkSync(outside, path.join(w.commonDir, 'samsara'));
    },
  };
  for (const [name, link] of Object.entries(cases)) {
    const w = world();
    try {
      assert.equal(w.approveMerge().code, 0);
      const outside = path.join(w.tmp, 'outside');
      mkdirSync(outside);
      link(w, outside);
      const before = readdirSync(outside).sort();
      const a = w.approveMerge();
      assert.equal(a.code, HELD, `${name} ${a.stdout}`);
      assert.deepEqual([a.json.holdCode, a.json.recorded], ['APPROVAL_STORE_INVALID', false], name);
      assert.match(a.json.detail, /symlink/, name);
      assert.deepEqual(readdirSync(outside).sort(), before, `${name}: 링크 대상에 쓰지 않는다`);
      const r = w.merge();
      assert.equal(r.code, HELD, name);
      assert.match(r.json.rejected[0].reason, /^approval-store-invalid: .*symlink/, name);
      assert.deepEqual(mutations(r.calls), [], name);
    } finally {
      w.done();
    }
  }
});

test('T19 승인 뒤 head 가 바뀌면 merge 를 막는다', () => {
  const w = world();
  try {
    const approved = w.head();
    assert.equal(w.approveMerge().code, 0);
    writeFileSync(path.join(w.wt, 'c.txt'), 'late push\n');
    w.git(w.wt, 'add', 'c.txt');
    w.git(w.wt, 'commit', '-q', '-m', 'late');
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });
    const r = w.merge(approved);
    assert.equal(r.code, 1);
    assert.equal(r.json.cause, 'head-changed');
    assert.equal(r.json.holdCode, 'STALE_HEAD');
    assert.deepEqual(mutations(r.calls), []);

    const fresh = w.merge(w.head());
    assert.equal(fresh.json.holdCode, 'MERGE_APPROVAL_REQUIRED', '새 head 는 승인을 다시 받아야 한다');
  } finally {
    w.done();
  }
});

test('T58 승인을 기다리는 사이 head 가 바뀌면 approve 가 그 PR 을 기록하지 않는다', () => {
  const w = world();
  try {
    const shown = w.head();
    w.setPr({ headRefOid: 'd'.repeat(40) });
    const r = w.approveMerge({ head: shown.slice(0, 7) });
    assert.equal(r.code, HELD);
    assert.equal(r.json.recorded, false);
    assert.deepEqual(r.json.refused, [{ pr: 42, refused: 'STALE_HEAD' }]);
  } finally {
    w.done();
  }
});

test('T20 T58 승인 뒤 base 가 바뀌면 preflight 를 다시 계산하고 결과대로 진행하거나 막는다', () => {
  const clean = world();
  try {
    assert.equal(clean.approveMerge().code, 0);
    writeFileSync(path.join(clean.repo, 'other.txt'), 'other\n');
    clean.git(clean.repo, 'add', 'other.txt');
    clean.git(clean.repo, 'commit', '-q', '-m', 'other merged first');
    clean.git(clean.repo, 'push', '-q', 'origin', 'main');
    clean.setPr({ baseRefOid: clean.git(clean.repo, 'rev-parse', 'HEAD') });
    const r = clean.merge();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.merged, true);
  } finally {
    clean.done();
  }

  const conflict = world();
  try {
    assert.equal(conflict.approveMerge().code, 0);
    writeFileSync(path.join(conflict.wt, 'a.txt'), 'branch side\n');
    conflict.git(conflict.wt, 'commit', '-q', '-am', 'branch edits a');
    writeReview(conflict.wt, 7, conflict.git(conflict.wt, 'rev-parse', 'HEAD'));
    conflict.git(conflict.wt, 'commit', '-q', '-am', 'docs(issue-7): review');
    conflict.git(conflict.wt, 'push', '-q', 'origin', 'feat/7-x');
    conflict.setPr({ headRefOid: conflict.git(conflict.wt, 'rev-parse', 'HEAD') });
    assert.equal(conflict.approveMerge().code, 0);
    writeFileSync(path.join(conflict.repo, 'a.txt'), 'base side\n');
    conflict.git(conflict.repo, 'commit', '-q', '-am', 'base edits a');
    conflict.git(conflict.repo, 'push', '-q', 'origin', 'main');
    conflict.setPr({ baseRefOid: conflict.git(conflict.repo, 'rev-parse', 'HEAD') });
    const r = conflict.merge();
    assert.equal(r.code, HELD, r.stderr);
    assert.equal(r.json.holdCode, 'PREFLIGHT_NOT_CLEAN');
    assert.equal(r.json.baseChanged, true);
    assert.deepEqual(mutations(r.calls), []);
  } finally {
    conflict.done();
  }
});

test('T21 승인 뒤 checks 가 바뀌면 CI 판정을 다시 계산한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setState({ checks: [{ name: 'test', bucket: 'fail' }] });
    let r = w.merge();
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'CI_NOT_SUCCESSFUL');
    assert.equal(r.json.ci, 'failure');
    assert.equal(r.json.checksChanged, true);

    w.setState({ checks: 'zero' });
    writeFileSync(path.join(w.repo, '.issue', 'settings.json'), JSON.stringify({ merge: { noCi: true } }));
    r = w.merge();
    assert.equal(r.json.holdCode, 'STALE_CHECKS', '승인 때 있던 check 가 사라지면 승인을 다시 받는다');

    w.setState({ checks: [{ name: 'test', bucket: 'pass' }, { name: 'lint', bucket: 'pass' }] });
    r = w.merge();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.merged, true, '바뀐 checks 가 모두 통과면 승인은 유지된다');
  } finally {
    w.done();
  }
});

test('T70 checks 조회 실패는 CI 없음이나 성공이 아니라 보류다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setState({ checks: 'error' });
    const r = w.merge();
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'CI_NOT_SUCCESSFUL');
    assert.equal(r.json.ci, 'unavailable');
    assert.deepEqual(mutations(r.calls), []);

    const a = w.approveMerge();
    assert.equal(a.code, HELD);
    assert.deepEqual(a.json.refused, [{ pr: 42, refused: 'CI_NOT_SUCCESSFUL' }]);
  } finally {
    w.done();
  }
});

test('본문에 자동 종료 문구가 생기면 merge 를 막고, merge 되지 않은 PR 의 이슈는 닫지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setPr({ body: '요약\n\nCloses #7' });
    const r = w.merge();
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'AUTO_CLOSE_TRIGGER_REMAINS');

    const c = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(c.code, HELD);
    assert.equal(c.json.holdCode, 'MERGE_NOT_OBSERVED');
    assert.deepEqual(mutations(c.calls), []);
  } finally {
    w.done();
  }
});

test('cleanup 승인 뒤 워크트리 HEAD 가 바뀌면 지우지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.cli('approve', '--operation', 'worktree-cleanup', '--worktree', w.wt).code, 0);
    writeFileSync(path.join(w.wt, 'd.txt'), 'after approval\n');
    w.git(w.wt, 'add', 'd.txt');
    w.git(w.wt, 'commit', '-q', '-m', 'after approval');
    const r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x');
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'CLEANUP_APPROVAL_MISMATCH');
    assert.ok(existsSync(w.wt));
  } finally {
    w.done();
  }
});

test('승인 뒤 PR 의 base 브랜치가 바뀌면 merge 를 막는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setPr({ baseRefName: 'release' });
    const r = w.merge();
    assert.equal(r.code, HELD);
    assert.equal(r.json.holdCode, 'STALE_BASE_BRANCH');
    assert.deepEqual(mutations(r.calls), []);
  } finally {
    w.done();
  }
});

test('승인 없는 cleanup 은 --branch 이름만 바꿔서 auto 판정을 빌릴 수 없다', () => {
  const w = world();
  try {
    w.setPr({ state: 'MERGED' });
    w.setState({ issueState: 'CLOSED' });
    w.git(w.repo, 'branch', 'feat/8-done');
    const r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/8-done');
    assert.equal(r.code, HELD, r.stdout + r.stderr);
    assert.equal(r.json.holdCode, 'CLEANUP_APPROVAL_REQUIRED');
    assert.deepEqual(r.json.askReasons, ['워크트리 브랜치가 --branch 와 다름']);
    assert.ok(existsSync(w.wt));
  } finally {
    w.done();
  }
});

/* #309 항목을 #206 에서 함께 고친다. */

test('cleanup --dry-run 도 워크트리 브랜치가 --branch 와 다르면 auto 가 아니다', () => {
  const w = world();
  try {
    w.setPr({ state: 'MERGED' });
    w.setState({ issueState: 'CLOSED' });
    w.git(w.repo, 'branch', 'feat/8-done');
    const dry = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/8-done', '--dry-run');
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(dry.json.auto, false, 'dry-run 과 실행이 같은 판정을 낸다');
    assert.ok(dry.json.askReasons.includes('워크트리 브랜치가 --branch 와 다름'), JSON.stringify(dry.json.askReasons));
  } finally {
    w.done();
  }
});

test('T20 T58 preflight 를 본 뒤 승인 전에 base 가 움직여 충돌하면 approve 가 기록하지 않는다', () => {
  const w = world();
  try {
    writeFileSync(path.join(w.wt, 'a.txt'), 'branch side\n');
    w.git(w.wt, 'commit', '-q', '-am', 'branch edits a');
    w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });
    writeFileSync(path.join(w.repo, 'a.txt'), 'base side\n');
    w.git(w.repo, 'commit', '-q', '-am', 'base edits a while user reads the table');
    w.git(w.repo, 'push', '-q', 'origin', 'main');
    w.setPr({ baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });

    const a = w.approveMerge();
    assert.equal(a.code, HELD, JSON.stringify(a.json));
    assert.deepEqual(a.json.refused, [{ pr: 42, refused: 'PREFLIGHT_NOT_CLEAN' }]);
    const m = w.merge();
    assert.equal(m.code, HELD);
    assert.deepEqual(mutations(m.calls), []);
  } finally {
    w.done();
  }
});

test('T21 승인 때 있던 check 일부만 사라져도 STALE_CHECKS 로 멈춘다', () => {
  const w = world();
  try {
    w.setState({ checks: [{ name: 'test', bucket: 'pass' }, { name: 'lint', bucket: 'pass' }] });
    assert.equal(w.approveMerge().code, 0);
    w.setState({ checks: [{ name: 'test', bucket: 'pass' }] });
    const r = w.merge();
    assert.equal(r.code, HELD, r.stdout);
    assert.equal(r.json.holdCode, 'STALE_CHECKS');
    assert.deepEqual(mutations(r.calls), []);
  } finally {
    w.done();
  }
});

test('approve 는 만료된 승인 레코드를 지운다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const [file] = approvalFiles(w);
    const { mac, ...body } = JSON.parse(readFileSync(file, 'utf8'));
    const key = Buffer.from(readFileSync(path.join(w.commonDir, 'samsara', 'approval.key'), 'utf8').trim(), 'hex');
    const expired = { ...body, expiresAt: new Date(Date.now() - 1000).toISOString() };
    writeFileSync(file, JSON.stringify({ ...expired, mac: createHmac('sha256', key).update(canonicalJsonBytes(expired)).digest('hex') }));

    assert.equal(w.cli('approve', '--operation', 'worktree-cleanup', '--worktree', w.wt).code, 0);
    assert.equal(existsSync(file), false, '만료 레코드가 남아 있다');
    assert.equal(approvalFiles(w).length, 1);
  } finally {
    w.done();
  }
});

function conflictWorld({ reviewed = false } = {}) {
  const w = world();
  writeFileSync(path.join(w.wt, 'a.txt'), 'branch side\n');
  w.git(w.wt, 'commit', '-q', '-am', 'branch edits a');
  if (reviewed) {
    writeReview(w.wt, 7, w.git(w.wt, 'rev-parse', 'HEAD'));
    w.git(w.wt, 'commit', '-q', '-am', 'docs(issue-7): review');
  }
  w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
  writeFileSync(path.join(w.repo, 'a.txt'), 'base side\n');
  w.git(w.repo, 'commit', '-q', '-am', 'base edits a');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  const start = w.cli('resolve', '--worktree', w.wt);
  assert.equal(start.json?.clean, false, start.stdout + start.stderr + start.code);
  writeFileSync(path.join(w.wt, 'a.txt'), 'both sides\n');
  // resolver 대역: 해소를 마치고 정상 완료했다고 기록한다. 이 기록이 없으면 --continue 가 진행하지 않는다.
  recordResolverPass(w.wt, 'claude');
  const remoteHead = () => w.git(w.repo, 'ls-remote', 'origin', 'refs/heads/feat/7-x').split(/\s/)[0];
  return { ...w, remoteHead };
}

test('resolve --continue --push 는 승인 레코드 없이 push 하지 않는다', () => {
  const w = conflictWorld();
  try {
    const before = w.remoteHead();
    const r = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(r.code, HELD, r.stdout + r.stderr);
    assert.equal(r.json.holdCode, 'CONFLICT_PUSH_APPROVAL_REQUIRED');
    assert.equal(w.remoteHead(), before);

    const a = w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed');
    assert.equal(a.code, 0, a.stdout + a.stderr);
    const pushed = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
    assert.equal(pushed.json.pushed, true);
    assert.equal(w.remoteHead(), w.git(w.wt, 'rev-parse', 'HEAD'));
    assert.equal(journal(w).find((op) => op.operationType === 'conflict-push').status, 'completed');
  } finally {
    w.done();
  }
});

test('resolve --continue 로 커밋한 뒤 추적하지 않는 파일이 있어도 --continue --push 가 push 한다', () => {
  const w = conflictWorld();
  try {
    writeFileSync(path.join(w.wt, 'pr-body.md'), 'issue-end 가 남긴 작업 파일\n');
    const committed = w.cli('resolve', '--worktree', w.wt, '--continue');
    assert.equal(committed.code, 0, committed.stdout + committed.stderr);
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);

    const pushed = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
    assert.equal(pushed.json.pushed, true);
    assert.equal(w.remoteHead(), w.git(w.wt, 'rev-parse', 'HEAD'));
    assert.match(w.git(w.wt, 'status', '--porcelain'), /^\?\? pr-body\.md$/m, '작업 파일은 커밋되지 않는다');
  } finally {
    w.done();
  }
});

test('--continue 로 merge 를 커밋한 뒤 critic 요구로 고친 내용은 merge 커밋을 그대로 두고 보정 커밋으로 push 한다', () => {
  const w = conflictWorld();
  try {
    const committed = w.cli('resolve', '--worktree', w.wt, '--continue');
    assert.equal(committed.code, 0, committed.stdout + committed.stderr);
    const merge = w.git(w.wt, 'rev-parse', 'HEAD');
    writeFileSync(path.join(w.wt, 'a.txt'), 'both sides, revised after critic\n');
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);

    const pushed = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
    assert.equal(pushed.json.pushed, true);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD^'), merge, 'merge 커밋은 그대로이고 그 위에 새 커밋이 생긴다');
    assert.equal(w.git(w.wt, 'log', '-1', '--format=%s'), 'fix(merge): critic 지적에 따라 충돌 해소 보정');
    assert.equal(w.git(w.wt, 'show', 'HEAD:a.txt'), 'both sides, revised after critic');
    assert.equal(w.remoteHead(), w.git(w.wt, 'rev-parse', 'HEAD'));
  } finally {
    w.done();
  }
});

test('merge 커밋 뒤 보정에 충돌 마커가 다시 들어가면 --continue 와 --continue --push 가 거부한다', () => {
  const w = conflictWorld();
  try {
    assert.equal(w.cli('resolve', '--worktree', w.wt, '--continue').code, 0);
    const before = w.remoteHead();
    const merge = w.git(w.wt, 'rev-parse', 'HEAD');
    writeFileSync(path.join(w.wt, 'a.txt'), 'both sides\n=======\nbase side\n');
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);

    for (const args of [['--continue'], ['--continue', '--push']]) {
      const r = w.cli('resolve', '--worktree', w.wt, ...args);
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.deepEqual(r.json.remaining.map((f) => [f.path, f.markers]), [['a.txt', [2]]]);
    }
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), merge, '보정 커밋을 만들지 않았다');
    assert.equal(w.remoteHead(), before);
  } finally {
    w.done();
  }
});

test('merge 커밋 뒤 보정에서 새로 add 한 파일의 충돌 마커도 거부한다', () => {
  const w = conflictWorld();
  try {
    assert.equal(w.cli('resolve', '--worktree', w.wt, '--continue').code, 0);
    writeFileSync(path.join(w.wt, 'c.txt'), 'x\n>>>>>>> origin/main\n');
    w.git(w.wt, 'add', 'c.txt');
    const r = w.cli('resolve', '--worktree', w.wt, '--continue');
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.deepEqual(r.json.remaining.map((f) => [f.path, f.markers]), [['c.txt', [2]]]);
  } finally {
    w.done();
  }
});

test('merge 를 시작한 적 없는 워크트리의 변경은 --continue 가 보정 커밋으로 만들지 않고 그대로 둔다', () => {
  const w = world();
  try {
    const head = w.git(w.wt, 'rev-parse', 'HEAD');
    writeFileSync(path.join(w.wt, 'b.txt'), 'unrelated work\n');
    w.git(w.wt, 'add', 'b.txt');
    recordResolverPass(w.wt, 'claude');
    const r = w.cli('resolve', '--worktree', w.wt, '--continue');
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /충돌 해소와 무관하므로 커밋하지 않았다/);
    assert.equal(w.git(w.wt, 'rev-parse', 'HEAD'), head);
    assert.equal(w.git(w.wt, 'status', '--porcelain', '--untracked-files=no'), 'M  b.txt', 'stage 한 상태도 그대로다');
  } finally {
    w.done();
  }
});

test('critic 이 승인한 충돌 해소 merge 커밋 뒤 보정 커밋을 올리면 PR merge 승인 전에 리뷰를 다시 요구한다', () => {
  const w = conflictWorld({ reviewed: true });
  try {
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    assert.equal(w.cli('resolve', '--worktree', w.wt, '--continue', '--push').code, 0);
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD'), baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });
    assert.equal(w.approveMerge().code, 0, 'critic 이 승인한 merge 커밋만이면 리뷰를 다시 요구하지 않는다');

    writeFileSync(path.join(w.wt, 'a.txt'), 'both sides, revised after critic\n');
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    assert.equal(w.cli('resolve', '--worktree', w.wt, '--continue', '--push').code, 0);
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });
    const a = w.approveMerge();
    assert.equal(a.code, HELD, a.stdout + a.stderr);
    assert.equal(a.json.refused[0].refused, 'REVIEW_STALE');
  } finally {
    w.done();
  }
});

test('resolve push 승인 뒤 해소 내용이 바뀌거나 critic 이 proceed 가 아니면 push 하지 않는다', () => {
  const w = conflictWorld();
  try {
    const before = w.remoteHead();
    const revise = w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'revise');
    assert.equal(revise.code, HELD);
    assert.deepEqual(revise.json.refused.map((x) => x.refused), ['CRITIC_BLOCK']);

    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    writeFileSync(path.join(w.wt, 'a.txt'), 'changed after critic\n');
    const r = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(r.code, HELD, r.stdout + r.stderr);
    assert.equal(r.json.holdCode, 'CONFLICT_PUSH_APPROVAL_REQUIRED');
    assert.deepEqual(r.json.rejected.map((x) => x.reason), ['other-content']);
    assert.equal(w.remoteHead(), before);
  } finally {
    w.done();
  }
});

test('resolve --continue 는 커밋이 실패하면 committed 로 보고하지 않는다', () => {
  const w = conflictWorld();
  try {
    // hook 이 있으면 resolver 가 codex 로 정해지는 환경에서는 커밋 전에 거부된다(#573). 서명 실패로 커밋을 실패시킨다.
    const signer = path.join(w.commonDir, 'reject-sign');
    writeFileSync(signer, '#!/bin/sh\necho "signer rejects" >&2\nexit 1\n');
    chmodSync(signer, 0o755);
    w.git(w.wt, 'config', 'commit.gpgsign', 'true');
    w.git(w.wt, 'config', 'gpg.program', signer);
    const r = w.cli('resolve', '--worktree', w.wt, '--continue');
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /커밋 실패/);
  } finally {
    w.done();
  }
});

test('T43 merge 에 쓴 승인 레코드를 다시 써도 merge 를 다시 부르지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const again = w.merge();
    assert.equal(again.code, 0);
    assert.equal(again.json.reconciled, true);
    assert.equal(again.json.mergeCommit, 'f'.repeat(40));
    assert.deepEqual(mutations(again.calls), []);

    w.setPr({ state: 'CLOSED', mergeCommit: null });
    assert.equal(w.merge().json.holdCode, 'PR_NOT_OPEN');
  } finally {
    w.done();
  }
});

for (const [step, extra] of [['닫기 직전', ['--no-status']], ['라벨 전환', []]]) {
  test(`#643 ${step} 조회에서만 CLOSED 를 봐도 다시 열린 이슈는 재승인까지 보류한다`, () => {
    const w = world();
    try {
      assert.equal(w.approveMerge().code, 0);
      assert.equal(w.merge().code, 0);
      w.setState({ viewStates: ['OPEN', 'CLOSED', 'OPEN'], labels: ['status:close'] });
      const close = () => w.cli('close', '--issue', '7', ...extra);
      const first = close();
      assert.deepEqual([first.code, first.json.holdCode, first.json.issueState, mutations(first.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', 'OPEN', []]);
      const op = journal(w).find(o => o.operationType === 'issue-close');
      assert.deepEqual([op.status, op.observedState.sawClosed, op.observedState.state], ['recovery-required', true, 'OPEN']);
      const retry = close();
      assert.deepEqual([retry.code, retry.json.holdCode, mutations(retry.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    } finally {
      w.done();
    }
  });
}

test('#645 종료 라벨 보정 조회에서 다시 열린 이슈는 재승인까지 진행 라벨을 보존한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const labels = ['bug', 'status:review'];
    w.setState({ labels });
    assert.equal(w.cli('close', '--issue', '7', '--no-status').json.closed, true);
    w.setState({ viewStates: ['CLOSED', 'OPEN', 'OPEN'] });
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 결과\n');
    const close = () => w.cli('close', '--issue', '7', '--comment-file', comment);
    for (const views of [2, 1]) {
      const held = close();
      assert.deepEqual([held.code, held.json.holdCode, held.json.issueState], [HELD, 'CLOSE_APPROVAL_REQUIRED', 'OPEN']);
      assert.equal(held.calls.filter(c => c.startsWith('issue view ')).length, views);
      assert.deepEqual(held.calls.filter(c => c.startsWith('label create ')), []);
      assert.deepEqual(mutations(held.calls), []);
      const state = JSON.parse(readFileSync(w.env.GH_STATE, 'utf8'));
      assert.deepEqual([state.issueState, state.labels], ['OPEN', labels]);
    }
    const op = journal(w).find(o => o.operationType === 'issue-close' && o.status === 'recovery-required');
    assert.deepEqual([op.errorCode, op.observedState.sawClosed, op.observedState.state], ['CLOSE_APPROVAL_REQUIRED', true, 'OPEN']);
    assert.equal(w.approveMerge().code, 0);
    assert.equal(close().json.closed, true);
  } finally {
    w.done();
  }
});

test('#643 자동 종료 뒤 라벨 변경 중 다시 열리면 최초 닫힘을 기억하고 재승인까지 보류한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    w.setState({ issueState: 'CLOSED', reopenOnEdit: true });
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 결과\n');
    const close = () => w.cli('close', '--issue', '7', '--comment-file', comment);
    const first = close();
    assert.deepEqual([first.code, first.json.holdCode, first.json.issueState, first.json.closeObserved], [HELD, 'CLOSE_APPROVAL_REQUIRED', 'OPEN', false]);
    assert.deepEqual(mutations(first.calls), ['issue edit 7 --add-label status:close']);
    const op = journal(w).find(o => o.operationType === 'issue-close');
    assert.deepEqual([op.status, op.observedState.initialState, op.observedState.state], ['recovery-required', 'CLOSED', 'OPEN']);
    const retry = close();
    assert.deepEqual([retry.code, retry.json.holdCode, mutations(retry.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    assert.equal(w.approveMerge().code, 0);
    assert.equal(close().json.closed, true);
  } finally {
    w.done();
  }
});

test('#643 close 실패 응답 뒤 닫힘과 게시를 확인했다면 바뀐 본문도 재게시하지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    const close = () => w.cli('close', '--issue', '7', '--comment-file', comment);
    writeFileSync(comment, '첫 검증 결과');
    w.setState({ closeFails: true, closedDespiteFailure: true });
    const first = close();
    assert.deepEqual([first.code, first.json.closeObserved, first.json.commented], [1, true, true]);
    writeFileSync(comment, '다시 검증한 결과');
    const retry = close();
    assert.deepEqual([retry.code, retry.json.closed, retry.json.commented, mutations(retry.calls)], [0, true, false, []]);
  } finally {
    w.done();
  }
});

test('#643 같은 회차에서 다시 연 이슈는 종료 전 승인으로 다시 닫지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const close = (...extra) => w.cli('close', '--issue', '7', ...extra);
    assert.equal(close().json.closed, true);
    w.setState({ issueState: 'OPEN', labels: ['status:review'] });
    for (const extra of [[], ['--integration', 'passed', '--no-status']]) {
      const held = close(...extra);
      assert.deepEqual([held.code, held.json.closed, held.json.holdCode], [HELD, false, 'CLOSE_APPROVAL_REQUIRED']);
      assert.deepEqual(mutations(held.calls), []);
    }
    assert.equal(close('--integration', 'failed').json.integrationFailed, true);
    const retried = close('--integration', 'passed');
    assert.deepEqual([retried.code, retried.json.holdCode, mutations(retried.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    assert.equal(w.approveMerge().code, 0);
    const approved = close('--integration', 'passed');
    assert.equal(approved.json.closed, true, approved.stdout + approved.stderr);
    assert.ok(mutations(approved.calls).includes('issue close 7'));
  } finally {
    w.done();
  }
});

test('#643 라벨 복구 중 다시 열면 닫힘 관측 이후 재승인이나 새 PR 회차가 필요하다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const close = (...extra) => w.cli('close', '--issue', '7', ...extra);
    w.setState({ editStuck: true });
    const failed = close();
    assert.deepEqual([failed.code, failed.json.closed, failed.json.closeObserved], [1, false, true]);
    const recovery = journal(w).find(op => op.operationType === 'issue-close');
    assert.deepEqual([recovery.status, recovery.observedState.state], ['recovery-required', 'CLOSED']);
    w.setState({ issueState: 'OPEN', editStuck: false });
    for (const extra of [[], ['--integration', 'passed', '--no-status']]) {
      const held = close(...extra);
      assert.deepEqual([held.code, held.json.holdCode, mutations(held.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    }
    assert.equal(w.approveMerge().code, 0);
    assert.equal(close('--no-status').json.closed, true);
    w.setState({ issueState: 'OPEN' });
    assert.equal(close().json.holdCode, 'CLOSE_APPROVAL_REQUIRED');
    const b = secondPr(w, { issue: 7, number: 43 });
    assert.equal(w.batch([b.line(43), 'MERGE-BATCH integration=1/1']).code, 0);
    assert.equal(b.mergePr(43).code, 0);
    const next = close();
    assert.deepEqual([next.code, next.json.closed, next.json.statusChanged], [0, true, true]);
  } finally {
    w.done();
  }
});

test('#643 통합 검증 실패 후 passed 는 이번 회차에 이미 단 코멘트를 반복하지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    const close = (...extra) => w.cli('close', '--issue', '7', '--comment-file', comment, ...extra);
    assert.equal(close().json.commented, true);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    w.setState({ hideComments: true });
    const passed = close('--integration', 'passed');
    assert.deepEqual([passed.code, passed.json.closed, passed.json.commented, passed.json.commentAlreadyPosted], [0, true, false, true]);
    assert.deepEqual(mutations(passed.calls), []);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    writeFileSync(comment, '새 검증 결과로 통과\n');
    const changed = close('--integration', 'passed');
    assert.deepEqual([changed.code, changed.json.closed, changed.json.commented, changed.json.commentAlreadyPosted], [0, true, false, undefined]);
    assert.deepEqual(mutations(changed.calls), []);
    assert.deepEqual(JSON.parse(readFileSync(w.env.GH_STATE, 'utf8')).comments, ['통합 검증 통과\n']);
    assert.ok(journal(w).filter(op => op.operationType === 'issue-close').every(op => op.status === 'completed'));
  } finally {
    w.done();
  }
});

test('#643 완료 기록이 있어도 누락·중복 진행 라벨만 복구하고 다시 확인한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    const close = (...extra) => w.cli('close', '--issue', '7', '--comment-file', comment, ...extra);
    assert.equal(close('--no-status').code, 0);
    const skipped = () => journal(w).filter(op => op.operationType === 'issue-close' && op.observedState?.statusSkipped);
    assert.deepEqual(skipped().map(op => [op.status, op.observedState.state]), [['completed', 'CLOSED']]);
    assert.deepEqual(mutations(close('--no-status').calls), []);
    w.setState({ editStuck: true, hideComments: true });
    const failed = close();
    assert.deepEqual([failed.code, failed.json.closed, failed.json.closeObserved, failed.json.recoveryRequired], [1, false, true, true]);
    assert.match(failed.json.reason, /status:close/);
    assert.deepEqual(mutations(failed.calls), ['issue edit 7 --add-label status:close']);
    assert.ok(journal(w).some(op => op.status === 'recovery-required' && op.errorCode === 'STATUS_NOT_OBSERVED'));
    w.setState({ editStuck: false });
    const fixed = close();
    assert.deepEqual([fixed.code, fixed.json.closed, fixed.json.status, fixed.json.statusChanged], [0, true, 'status:close', true]);
    assert.deepEqual(mutations(fixed.calls), ['issue edit 7 --add-label status:close']);
    assert.equal(skipped().length, 1, '일반 복구 완료에는 생략 표시를 남기지 않는다');
    assert.ok(journal(w).filter(op => op.operationType === 'issue-close').every(op => op.status === 'completed'));
    w.setState({ labels: ['bug', 'status:close', 'status:review'] });
    const stale = close();
    assert.equal(stale.code, 0, stale.stdout + stale.stderr);
    assert.deepEqual(mutations(stale.calls), ['issue edit 7 --remove-label status:review']);
    assert.deepEqual(JSON.parse(readFileSync(w.env.GH_STATE, 'utf8')).labels, ['bug', 'status:close']);
    assert.deepEqual(mutations(close().calls), []);
  } finally {
    w.done();
  }
});

test('#643 close 뒤 조회에 실패하면 완료하지 않고 재실행에서 쓰기 없이 확인한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    const close = () => w.cli('close', '--issue', '7', '--comment-file', comment);
    w.setState({ issueState: 'UNKNOWN' });
    const unknown = close();
    assert.deepEqual([unknown.code, unknown.json.closed, unknown.json.closeObserved, unknown.json.recoveryRequired], [1, false, false, true]);
    assert.deepEqual(mutations(unknown.calls), []);
    w.setState({ issueState: 'OPEN', hideClosed: true, hideComments: true });
    const failed = close();
    assert.deepEqual([failed.code, failed.json.closed, failed.json.closeObserved, failed.json.recoveryRequired], [1, false, false, true]);
    assert.match(failed.json.reason, /조회 실패/);
    assert.ok(journal(w).some(op => op.status === 'recovery-required' && op.errorCode === 'CLOSE_NOT_OBSERVED'));
    w.setState({ hideClosed: false });
    writeFileSync(comment, '조회 실패 후 변경한 검증 결과\n');
    const again = close();
    assert.deepEqual([again.json.commented, again.json.commentAlreadyPosted], [false, undefined]);
    assert.deepEqual([again.code, again.json.closed, again.json.statusChanged], [0, true, false]);
    assert.deepEqual(mutations(again.calls), []);
  } finally {
    w.done();
  }
});

test('T43 같은 승인 레코드로 close 를 다시 불러도 라벨·코멘트·close 를 되풀이하지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    const first = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(first.code, 0, first.stderr);
    assert.ok(mutations(first.calls).some((c) => c.startsWith('issue close')));

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.json.alreadyClosed, true);
    assert.equal(again.json.commented, false);
    assert.deepEqual(mutations(again.calls), []);
  } finally {
    w.done();
  }
});

test('close 가 코멘트를 단 뒤 죽으면 재실행은 같은 코멘트를 다시 달지 않고 닫기를 마친다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ crashOn: 'issue close' });
    const crashed = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(crashed.code, null, '프로세스가 죽었다');
    w.setState({ crashOn: null });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.commented, false);
    assert.equal(again.json.closeObserved, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments, ['통합 검증 통과\n']);
  } finally {
    w.done();
  }
});

test('원격이 코멘트를 돌려주지 않아도 코멘트 뒤 죽은 close 의 재실행은 코멘트를 다시 달지 않고 끊긴 기록을 닫는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ crashOn: 'issue close', hideComments: true });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.commented, false);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments.length, 1);
    assert.deepEqual(journal(w).filter((op) => op.operationType === 'issue-close').map((op) => op.status), ['completed', 'completed']);
  } finally {
    w.done();
  }
});

test('원격이 코멘트를 돌려주지 않아도 close 가 연달아 끊긴 뒤의 재실행은 코멘트를 다시 달지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ crashOn: 'issue close', hideComments: true });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ labels: [], crashOn: 'issue edit', issueState: 'OPEN' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.commented, false);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments.length, 1);
  } finally {
    w.done();
  }
});

test('끊긴 close 기록이 완료 기록과 함께 남아 있으면 close 재실행이 그 기록을 닫는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ crashOn: 'issue close' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null });
    const dir = path.join(w.commonDir, 'samsara', 'journal');
    const stale = `${journal(w).find((op) => op.operationType === 'issue-close' && op.status === 'running').operationId}.json`;
    const leftover = readFileSync(path.join(dir, stale), 'utf8');
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, 0);
    writeFileSync(path.join(dir, stale), leftover);

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.json.alreadyClosed, true, again.stdout + again.stderr);
    assert.deepEqual(mutations(again.calls), []);
    assert.deepEqual(journal(w).filter((op) => op.operationType === 'issue-close').map((op) => op.status), ['completed', 'completed']);
  } finally {
    w.done();
  }
});

test('close 가 코멘트를 달기 전에 죽으면 재실행이 코멘트를 단다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ labels: [], crashOn: 'issue edit' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.commented, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments, ['통합 검증 통과\n']);
  } finally {
    w.done();
  }
});

test('코멘트 전에 죽은 close 를 scheduler 가 INTERRUPTED 로 닫고 이슈가 자동으로 닫혀도 재실행이 코멘트를 단다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n\n- 항목\n');
    w.setState({ labels: [], crashOn: 'issue edit' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null, issueState: 'CLOSED' });
    transition(journal(w).find((op) => op.operationType === 'issue-close'), 'failed', { errorCode: 'INTERRUPTED' });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.commented, true);
    const third = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(third.json.alreadyClosed, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments, ['통합 검증 통과\n\n- 항목\n']);
  } finally {
    w.done();
  }
});

test('#643 자동 종료 상태에서 라벨 쓰기 중 중단돼도 재오픈한 이슈는 다시 닫지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    w.setState({ issueState: 'CLOSED', crashOn: 'issue edit' });
    assert.equal(w.cli('close', '--issue', '7').code, null);
    w.setState({ issueState: 'OPEN', crashOn: null });
    const retry = w.cli('close', '--issue', '7');
    assert.deepEqual([retry.code, retry.json.holdCode, mutations(retry.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
  } finally {
    w.done();
  }
});

test('#643 통합 실패 시 이미 닫혔던 이슈가 다시 열리면 재승인 전까지 닫지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    w.setState({ issueState: 'CLOSED' });
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.issueState, 'CLOSED');
    w.setState({ issueState: 'OPEN' });
    const held = w.cli('close', '--issue', '7', '--integration', 'passed');
    assert.deepEqual([held.code, held.json.holdCode, mutations(held.calls)], [HELD, 'CLOSE_APPROVAL_REQUIRED', []]);
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'passed').json.closed, true);
  } finally {
    w.done();
  }
});

test('코멘트 뒤 이슈 close 가 실패하면 재실행은 코멘트를 다시 달지 않고 닫기만 한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ closeFails: true });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, 1);
    w.setState({ closeFails: false });
    writeFileSync(comment, '재시도에서 변경한 결과\n');
    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.json.commented, false);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.closeObserved, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments, ['통합 검증 통과\n']);
  } finally {
    w.done();
  }
});

test('남이 먼저 닫은 이슈에도 close 는 라벨과 통합 검증 코멘트를 남긴다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    w.setState({ issueState: 'CLOSED' });
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    const r = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.alreadyClosed, undefined);
    assert.ok(mutations(r.calls).some((c) => c.startsWith('issue comment')));
  } finally {
    w.done();
  }
});

test('T43 다른 clone 으로 복사한 승인 레코드는 서명이 맞지 않아 거부한다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const other = path.join(w.tmp, 'other');
    w.git(w.tmp, 'clone', '-q', w.origin, other);
    mkdirSync(path.join(other, '.issue', '7', 'evidence'), { recursive: true });
    writeFileSync(path.join(other, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
    const to = path.join(other, '.git', 'samsara', 'approvals');
    mkdirSync(to, { recursive: true });
    for (const file of approvalFiles(w)) writeFileSync(path.join(to, path.basename(file)), readFileSync(file));

    const r = spawnSync('node', [SCRIPT, 'merge', '--pr', '42', '--head', w.head(), '--method', 'squash'], {
      cwd: other, env: { ...process.env, HOME: w.tmp, GH_STATE: path.join(w.tmp, 'gh-state.json'), GH_LOG: path.join(w.tmp, 'gh.log'), PATH: `${path.join(w.tmp, 'bin')}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8',
    });
    assert.equal(r.status, HELD, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).rejected.map((x) => x.reason), ['signature-invalid']);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).pr.state, 'OPEN');
  } finally {
    w.done();
  }
});

test('승인 서명 키와 레코드는 소유자만 읽고 쓸 수 있다', { skip: process.platform === 'win32' && 'POSIX 권한' }, () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const samsara = path.join(w.commonDir, 'samsara');
    for (const file of [path.join(samsara, 'approval.key'), ...approvalFiles(w)]) {
      assert.equal(statSync(file).mode & 0o077, 0, file);
    }
    assert.equal(statSync(path.join(samsara, 'approvals')).mode & 0o077, 0);
  } finally {
    w.done();
  }
});

/* #213: merge 는 PR head 의 review.json 을 변경 유형별 표로 판정한다(R-11, ADR-009). */

const pushReviewChange = (w, file, content, message) => {
  mkdirSync(path.dirname(path.join(w.wt, file)), { recursive: true });
  writeFileSync(path.join(w.wt, file), content);
  w.git(w.wt, 'add', '-f', file);
  w.git(w.wt, 'commit', '-q', '-m', message);
  w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
  w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });
};

test('T18 R-11 리뷰 뒤 코드 커밋이 올라오면 approve 가 기록하지 않고 merge 도 하지 않는다', () => {
  const w = world();
  try {
    pushReviewChange(w, 'b.txt', 'work after review\n', 'more work');
    const a = w.approveMerge();
    assert.equal(a.code, HELD, a.stdout + a.stderr);
    const [refused] = a.json.refused;
    assert.equal(refused.refused, 'REVIEW_STALE');
    assert.equal(refused.review.state, 'stale');
    assert.ok(refused.review.changes.includes('code'));
    assert.ok(refused.review.invalidates.includes('review'));
    assert.equal(a.json.recorded, false);
    const m = w.merge();
    assert.equal(m.json.holdCode, 'MERGE_APPROVAL_REQUIRED');
    assert.deepEqual(mutations(m.calls), []);
  } finally {
    w.done();
  }
});

test('T44 T45 증거 전용 커밋 뒤에는 리뷰가 유효하고 PR head 와 merge 승인만 다시 받는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const approved = w.head();
    pushReviewChange(w, '.issue/7/evidence/comment.md', '# report v2\n', 'docs(issue-7): evidence');

    const stale = w.merge(approved);
    assert.equal(stale.json.holdCode, 'STALE_HEAD');
    assert.equal(stale.json.history, 'appended');
    assert.deepEqual(stale.json.changes, ['evidence']);
    assert.deepEqual(stale.json.invalidates, ['evidence', 'pr-head', 'merge-approval']);
    assert.deepEqual(mutations(stale.calls), []);

    assert.equal(w.approveMerge().code, 0, '증거 커밋만으로 리뷰를 다시 요구하지 않는다');
    const r = w.merge();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.merged, true);
    assert.equal(r.json.review.state, 'reviewed');
    assert.equal(r.json.review.prHeadSha, w.head());
    assert.notEqual(r.json.review.reviewedSha, r.json.review.prHeadSha, '리뷰 대상과 PR head 가 달라도 정상이다');
    assert.deepEqual(r.json.review.changes, ['evidence']);
  } finally {
    w.done();
  }
});

test('PR head 에 review.json 이 없거나 읽을 수 없으면 approve 가 기록하지 않는다', () => {
  const w = world();
  try {
    w.git(w.wt, 'rm', '-q', '.issue/7/evidence/review.json');
    w.git(w.wt, 'commit', '-q', '-m', 'drop review');
    w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });
    const missing = w.approveMerge();
    assert.equal(missing.code, HELD);
    assert.equal(missing.json.refused[0].refused, 'REVIEW_MISSING');

    pushReviewChange(w, '.issue/7/evidence/review.json', '{broken', 'broken review');
    const unknown = w.approveMerge();
    assert.equal(unknown.code, HELD);
    assert.equal(unknown.json.refused[0].refused, 'REVIEW_UNKNOWN');
    assert.equal(unknown.json.refused[0].review.reason, 'unreadable');
  } finally {
    w.done();
  }
});

test('새 all-skipped 실행이 이전 성공을 덮어쓰면 merge 승인을 막는다', async () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const target = w.git(w.wt, 'rev-list', '-1', 'HEAD', '--', ':/', ':(top,exclude).issue');
    const preview = { to: target, merge_base: w.git(w.wt, 'merge-base', 'main', 'HEAD'), reviewable_count: 1, reviewable_files: [{ path: 'b.txt' }] };
    const previewFile = path.join(w.tmp, 'preview.json');
    writeFileSync(previewFile, JSON.stringify(preview));
    const request = { issue: 7, runId: 'all-skipped', targetSha: target, host: 'agy', workspaceId: 'test', workspacePath: w.wt,
      resultPath: path.join(w.tmp, 'result.json'), input: { targetSha: target, preview } };
    const run = await createReviewRunner()(request);
    assert.equal(run.state, 'fallback');
    writeFileSync(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: target,
      coverage: { total_files: 1, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'b.txt', reason: 'skipped' }] }, findings: [] }));
    assert.equal((await finishFallback(request, run.token, { agentExited: true })).state, 'completed');
    const script = fileURLToPath(new URL('../../issue-review/scripts/issue-review.mjs', import.meta.url));
    const record = spawnSync(process.execPath, [script, 'record', '--issue', '7', '--target', target, '--input', request.resultPath,
      '--base', 'main', '--run-id', request.runId, '--preview', previewFile, '--token', run.token], { cwd: w.wt, env: w.env, encoding: 'utf8' });
    assert.equal(record.status, 0, record.stderr);
    assert.match(record.stdout, /STATUS=incomplete/);
    const file = '.issue/7/evidence/review.json';
    pushReviewChange(w, file, readFileSync(path.join(w.wt, file), 'utf8'), 'docs(issue-7): incomplete review');
    const approval = w.approveMerge();
    assert.equal(approval.code, HELD, approval.stdout + approval.stderr);
    assert.equal(approval.json.refused[0].refused, 'REVIEW_INCOMPLETE');
    assert.equal(approval.json.recorded, false);
    const result = w.merge();
    assert.deepEqual(mutations(result.calls), []);
  } finally {
    w.done();
  }
});

test('전부 건너뛴 기존 reviewed 결과는 merge 승인을 막는다', () => {
  const w = world();
  try {
    const file = path.join(w.wt, '.issue', '7', 'evidence', 'review.json');
    const review = JSON.parse(readFileSync(file, 'utf8'));
    review.coverage = { total_files: 1, reviewed_files: 0, skipped_files: [{ path: 'b.txt', reason: 'skip' }] };
    pushReviewChange(w, '.issue/7/evidence/review.json', JSON.stringify(review), 'docs(issue-7): incomplete review');
    const approval = w.approveMerge();
    assert.equal(approval.code, HELD, approval.stdout + approval.stderr);
    assert.equal(approval.json.refused[0].refused, 'REVIEW_INCOMPLETE');
    assert.equal(approval.json.refused[0].review.state, 'incomplete');
    assert.equal(approval.json.recorded, false);
    const result = w.merge();
    assert.deepEqual(mutations(result.calls), []);
  } finally {
    w.done();
  }
});

test('T68 skip 기록은 기존 정책대로 merge 를 막지 않고 skipped-with-reason 으로 보고한다', () => {
  const w = world();
  try {
    const file = path.join(w.wt, '.issue', '7', 'evidence', 'review.json');
    const review = JSON.parse(readFileSync(file, 'utf8'));
    pushReviewChange(w, '.issue/7/evidence/review.json',
      JSON.stringify({ ...review, status: 'skipped', skipReason: 'ocr 미설치', coverage: undefined }), 'docs(issue-7): review skipped');
    assert.equal(w.approveMerge().code, 0);
    const r = w.merge();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.review.state, 'skipped-with-reason');
  } finally {
    w.done();
  }
});

test('충돌 해소 merge 커밋은 그 해소를 critic 이 승인한 기록이 있을 때만 리뷰를 다시 요구하지 않는다', () => {
  for (const keepCriticRecord of [true, false]) {
    const w = conflictWorld({ reviewed: true });
    try {
      assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
      const pushed = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
      assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
      const resolution = w.git(w.wt, 'rev-parse', 'HEAD');
      w.setPr({ headRefOid: resolution, baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });
      if (!keepCriticRecord) approvalFiles(w).forEach((file) => rmSync(file));

      const a = w.approveMerge();
      if (keepCriticRecord) {
        assert.equal(a.code, 0, a.stdout + a.stderr);
        const r = w.merge();
        assert.equal(r.code, 0, r.stdout + r.stderr);
        assert.equal(r.json.review.state, 'reviewed');
        assert.ok(r.json.review.changes.includes('conflict-resolution'));
        assert.deepEqual(r.json.review.criticReviewed, [resolution]);
      } else {
        assert.equal(a.code, HELD, a.stdout + a.stderr);
        assert.equal(a.json.refused[0].refused, 'REVIEW_STALE');
        assert.ok(a.json.refused[0].review.changes.includes('conflict-resolution'));
      }
    } finally {
      w.done();
    }
  }
});

test('리뷰 뒤 base 를 충돌 없이 합친 PR head 는 리뷰를 다시 요구하지 않고 preflight 만 다시 본다', () => {
  const w = world();
  try {
    writeFileSync(path.join(w.repo, 'other.txt'), 'other\n');
    w.git(w.repo, 'add', 'other.txt');
    w.git(w.repo, 'commit', '-q', '-m', 'other merged first');
    w.git(w.repo, 'push', '-q', 'origin', 'main');
    w.git(w.wt, 'fetch', '-q', 'origin', 'main');
    w.git(w.wt, 'merge', '-q', '--no-edit', 'origin/main');
    w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD'), baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });
    assert.equal(w.approveMerge().code, 0);
    const r = w.merge();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.json.review.state, 'reviewed');
    assert.ok(r.json.review.changes.includes('base'));
    assert.ok(!r.json.review.invalidates.includes('review'));
  } finally {
    w.done();
  }
});

test('critic 승인 뒤 해소 내용이 바뀐 merge 커밋은 리뷰를 다시 요구한다', () => {
  const w = conflictWorld({ reviewed: true });
  try {
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    writeFileSync(path.join(w.wt, 'a.txt'), 'changed after critic\n');
    w.git(w.wt, 'commit', '-q', '-am', 'resolve differently');
    w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD'), baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });
    const a = w.approveMerge();
    assert.equal(a.code, HELD, a.stdout + a.stderr);
    assert.equal(a.json.refused[0].refused, 'REVIEW_STALE');
  } finally {
    w.done();
  }
});

test('diff.mnemonicPrefix 설정이 있어도 critic 승인한 해소를 알아본다', () => {
  const w = conflictWorld({ reviewed: true });
  try {
    w.git(w.repo, 'config', 'diff.mnemonicPrefix', 'true');
    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    assert.equal(w.cli('resolve', '--worktree', w.wt, '--continue', '--push').code, 0);
    w.setPr({ headRefOid: w.git(w.wt, 'rev-parse', 'HEAD'), baseRefOid: w.git(w.repo, 'rev-parse', 'HEAD') });
    const a = w.approveMerge();
    assert.equal(a.code, 0, a.stdout + a.stderr);
  } finally {
    w.done();
  }
});

/* ------------------------------------------------------------------ #259 */

/*
 * 0.3.11~0.3.12 계약이 승인 레코드·guard 위에서 유지되는지 본다.
 * 일괄 승인(#184)은 레코드 하나의 targets 여러 개이고, head 가 바뀐 PR 의 대상만 무효다(ADR-008, ADR-009 표).
 */
function secondPr(w, { issue = 8, number = 43 } = {}) {
  const branch = `feat/${issue}-y`;
  const wt = path.join(w.tmp, `wt-${issue}`);
  w.git(w.repo, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  writeFileSync(path.join(wt, `${issue}.txt`), 'work\n');
  w.git(wt, 'add', `${issue}.txt`);
  w.git(wt, 'commit', '-q', '-m', 'work');
  writeReview(wt, issue, w.git(wt, 'rev-parse', 'HEAD'));
  w.git(wt, 'add', '-f', '.issue');
  w.git(wt, 'commit', '-q', '-m', `docs(issue-${issue}): review`);
  w.git(wt, 'push', '-q', 'origin', branch);
  mkdirSync(path.join(w.repo, '.issue', String(issue), 'evidence'), { recursive: true });
  writeFileSync(path.join(w.repo, '.issue', String(issue), 'evidence', 'comment.md'), '# report\n');
  const first = JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).pr;
  const pr = { ...first, number, headRefName: branch, headRefOid: w.git(wt, 'rev-parse', 'HEAD') };
  w.setState({ prs: { [first.number]: first, [number]: pr } });
  const setPr = (n, patch) => {
    const { prs } = JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8'));
    w.setState({ prs: { ...prs, [n]: { ...prs[n], ...patch } } });
  };
  const headOf = (n) => JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).prs[n].headRefOid;
  const line = (n, ci = 'success') => `MERGE-BATCH pr=#${n} head=${headOf(n)} preflight=clean ci=${ci} critic=proceed`;
  const mergePr = (n, head = headOf(n)) => w.cli('merge', '--pr', String(n), '--head', head, '--method', 'squash');
  return { wt, branch, setPr, headOf, line, mergePr };
}

test('다시 연 회차의 close 가 코멘트 전에 죽고 이슈가 다른 경로로 닫혀도 재실행은 지난 회차 완료 기록을 보지 않고 코멘트를 단다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, 0);

    w.setState({ issueState: 'OPEN' });
    const b = secondPr(w, { issue: 7, number: 43 });
    assert.equal(w.batch([b.line(43), 'MERGE-BATCH integration=1/1']).code, 0);
    assert.equal(b.mergePr(43).code, 0);
    w.setState({ labels: [], crashOn: 'issue edit' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null, issueState: 'CLOSED' });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.alreadyClosed, undefined);
    assert.equal(again.json.commented, true);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments.length, 2, '회차마다 코멘트 하나');
    const rerun = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(rerun.json.alreadyClosed, true);
    assert.deepEqual(mutations(rerun.calls), []);
  } finally {
    w.done();
  }
});

test('issue-merge 밖에서 merge 한 다시 연 회차의 close 재실행도 지난 회차 완료 기록을 보지 않고 코멘트를 단다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, 0);

    w.setState({ issueState: 'OPEN' });
    const b = secondPr(w, { issue: 7, number: 43 });
    assert.equal(w.batch([b.line(43), 'MERGE-BATCH integration=1/1']).code, 0);
    b.setPr(43, { state: 'MERGED', mergeCommit: { oid: 'e'.repeat(40) } });
    w.setState({ labels: [], crashOn: 'issue edit' });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, null);
    w.setState({ crashOn: null, issueState: 'CLOSED' });

    const again = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.alreadyClosed, undefined);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments.length, 2, '회차마다 코멘트 하나');
  } finally {
    w.done();
  }
});

test('지난 회차의 끝나지 않은 close 기록은 다음 회차 close 의 코멘트를 막지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const comment = path.join(w.tmp, 'close.md');
    writeFileSync(comment, '통합 검증 통과\n');
    w.setState({ closeFails: true });
    assert.equal(w.cli('close', '--issue', '7', '--comment-file', comment).code, 1);
    w.setState({ closeFails: false });

    const b = secondPr(w, { issue: 7, number: 43 });
    assert.equal(w.batch([b.line(43), 'MERGE-BATCH integration=1/1']).code, 0);
    assert.equal(b.mergePr(43).code, 0);
    const next = w.cli('close', '--issue', '7', '--comment-file', comment);
    assert.equal(next.code, 0, next.stdout + next.stderr);
    assert.equal(next.json.commented, true);
    assert.equal(JSON.parse(readFileSync(path.join(w.tmp, 'gh-state.json'), 'utf8')).comments.length, 2, '회차마다 코멘트 하나');
  } finally {
    w.done();
  }
});

test('T32 지난 회차의 통합 실패 기록은 revert 뒤 새 PR 을 merge 한 다음 회차의 close 를 막지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    assert.equal(w.cli('close', '--issue', '7', '--no-status').json.holdCode, 'INTEGRATION_NOT_VERIFIED');

    const b = secondPr(w, { issue: 7, number: 43 });
    assert.equal(w.batch([b.line(43), 'MERGE-BATCH integration=1/1']).code, 0);
    assert.equal(b.mergePr(43).code, 0);
    const next = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(next.code, 0, next.stdout + next.stderr);
    assert.deepEqual([next.json.closed, next.json.closeObserved], [true, true]);
    assert.deepEqual(mutations(next.calls), ['issue close 7']);
  } finally {
    w.done();
  }
});

test('T32 이미 merge 된 PR 에 merge 를 다시 돌려도 이번 회차의 통합 실패 기록이 유지된다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    const again = w.merge();
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.json.reconciled, true);
    const close = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(close.code, HELD, close.stdout + close.stderr);
    assert.equal(close.json.holdCode, 'INTEGRATION_NOT_VERIFIED');
    assert.deepEqual(mutations(close.calls), []);
  } finally {
    w.done();
  }
});

test('T32 첫 merge 가 실패한 뒤 GitHub 에서 merge 된 PR 도 merge 재실행이 통합 실패 기록을 가리지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setState({ mergeFails: true });
    assert.notEqual(w.merge().code, 0);
    assert.equal(journal(w).find((o) => o.operationType === 'pr-merge').status, 'failed');
    w.setState({ mergeFails: false });
    w.setPr({ state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } });

    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    const again = w.merge();
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.json.reconciled, true);
    const close = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(close.code, HELD, close.stdout + close.stderr);
    assert.equal(close.json.holdCode, 'INTEGRATION_NOT_VERIFIED');
    assert.deepEqual(mutations(close.calls), []);
  } finally {
    w.done();
  }
});

test('#353 gh pr merge 가 시간 초과되면 결과 불확실로 알리고 다시 보내지 않는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setState({ mergeHangs: true });
    w.env.SAMSARA_GH_TIMEOUT_MS = '500';
    const r = w.merge();
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.json.cause, 'uncertain');
    assert.match(r.json.reason, /^TIMEOUT_UNCERTAIN: gh pr merge/);
    assert.match(r.json.hint, /자동으로 다시 시도하지 않았다/);
    assert.equal(r.calls.filter((c) => c.startsWith('pr merge')).length, 1);
    const op = journal(w).find((o) => o.operationType === 'pr-merge');
    assert.deepEqual([op.status, op.errorCode], ['failed', 'MERGE_UNCERTAIN']);
  } finally {
    w.done();
  }
});

/** HOME 설정을 Jira 로 바꾸고 Jira REST 를 흉내 내는 가짜 curl 을 둔다. 요청은 jira.log 에 남는다. */
function useJira(w, status) {
  const bin = path.join(w.tmp, 'jira-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
const url = argv.at(-1).replace(/^https?:\\/\\/[^/]+\\/rest\\/api\\/3/, '');
const method = argv[argv.indexOf('-X') + 1];
fs.appendFileSync(${JSON.stringify(path.join(w.tmp, 'jira.log'))}, method + ' ' + url + '\\n');
const routes = [
  ['/issue/ACME-7/transitions', 200, { transitions: [{ id: '31', name: 'Reopen', to: { name: 'To Do' } }] }],
  ['/issue/ACME-7', 200, { key: 'ACME-7', fields: { summary: 's', status: { name: ${JSON.stringify(status)} }, labels: [] } }],
];
const [, code, body] = routes.find(([p]) => url.startsWith(p)) ?? [null, 500, { errorMessages: ['no route ' + url] }];
process.stdout.write(JSON.stringify(body) + '\\n' + code);
`);
  chmodSync(path.join(bin, 'curl'), 0o755);
  mkdirSync(path.join(w.tmp, '.issue'), { recursive: true });
  writeFileSync(path.join(w.tmp, '.issue', 'settings.json'), JSON.stringify({
    provider: { type: 'jira', jira: { baseUrl: 'https://acme.example', projectKey: 'ACME', email: 'a@b.c' } },
  }));
  return {
    cli: (...args) => {
      const r = spawnSync('node', [SCRIPT, ...args], {
        cwd: w.repo, encoding: 'utf8',
        env: { ...w.env, PATH: `${bin}${path.delimiter}${w.env.PATH}`, JIRA_API_TOKEN: 'stub' },
      });
      let json = null;
      try { json = JSON.parse(r.stdout); } catch { json = null; }
      return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
    },
    requests: () => (existsSync(path.join(w.tmp, 'jira.log')) ? readFileSync(path.join(w.tmp, 'jira.log'), 'utf8').split('\n').filter(Boolean) : []),
  };
}

test('T32 Jira 에서 이미 Done 인 이슈도 실패 기록 뒤 --integration passed 로 복구가 끝난다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    const jira = useJira(w, 'Done');
    const failed = jira.cli('close', '--issue', '7', '--integration', 'failed');
    assert.equal(failed.code, 0, failed.stdout + failed.stderr);
    assert.equal(failed.json.issueState, 'CLOSED');

    const passed = jira.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.equal(passed.code, 0, passed.stdout + passed.stderr);
    assert.deepEqual([passed.json.closed, passed.json.closeObserved], [true, true]);
    assert.ok(!jira.requests().some((r) => r.startsWith('POST ')), '이미 완료된 이슈에 전이를 실행하지 않는다');
    const last = journal(w).filter((o) => o.operationType === 'issue-close').sort((a, b) => a.operationId.localeCompare(b.operationId)).at(-1);
    assert.equal(last.status, 'completed');
  } finally {
    w.done();
  }
});

test('T32 Journal 정리로 merge 기록만 지워져도 남은 통합 실패 기록은 유효로 보고 close 를 막는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    const dir = path.join(w.commonDir, 'samsara', 'journal');
    for (const op of journal(w).filter((o) => o.operationType === 'pr-merge')) rmSync(path.join(dir, `${op.operationId}.json`));
    assert.deepEqual(journal(w).filter((o) => o.operationType === 'pr-merge'), []);

    const close = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(close.code, HELD, close.stdout + close.stderr);
    assert.equal(close.json.holdCode, 'INTEGRATION_NOT_VERIFIED');
    assert.deepEqual(mutations(close.calls), []);
    const passed = w.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.equal(passed.code, 0, passed.stderr);
    assert.deepEqual(mutations(passed.calls), ['issue close 7']);
  } finally {
    w.done();
  }
});

test('T32 통합 실패 기록 파일이 손상되면 옵션 없는 close 는 닫지 않고 passed 로만 닫는다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    assert.equal(w.merge().code, 0);
    assert.equal(w.cli('close', '--issue', '7', '--integration', 'failed').json.integrationFailed, true);
    const dir = path.join(w.commonDir, 'samsara', 'journal');
    for (const op of journal(w).filter((o) => o.operationType === 'issue-close')) writeFileSync(path.join(dir, `${op.operationId}.json`), '{"corrupt');

    const close = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(close.code, HELD, close.stdout + close.stderr);
    assert.equal(close.json.holdCode, 'JOURNAL_UNREADABLE');
    assert.deepEqual(mutations(close.calls), []);
    const passed = w.cli('close', '--issue', '7', '--no-status', '--integration', 'passed');
    assert.equal(passed.code, 0, passed.stderr);
    assert.deepEqual(mutations(passed.calls), ['issue close 7']);
  } finally {
    w.done();
  }
});

test('T32 merge 기록이 없는 PR 의 통합 실패는 회차에 묶을 수 없어 기록하지 않고 멈춘다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    w.setPr({ state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } });
    const r = w.cli('close', '--issue', '7', '--integration', 'failed');
    assert.equal(r.code, HELD, r.stderr);
    assert.equal(r.json.holdCode, 'MERGE_RECORD_MISSING');
    assert.deepEqual(journal(w).filter((o) => o.operationType === 'issue-close'), []);
    assert.deepEqual(mutations(r.calls), []);
  } finally {
    w.done();
  }
});

test('#259 일괄 승인 뒤 한 PR 의 head 가 바뀌면 그 PR 의 승인만 무효이고 나머지는 merge 된다', () => {
  const w = world();
  try {
    const b = secondPr(w);
    const a = w.batch([b.line(42), b.line(43), 'MERGE-BATCH integration=2/2']);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.deepEqual(a.json.targets.map((t) => t.pr), [42, 43], '일괄 승인 1회가 후보 전체를 레코드 하나에 담는다');
    assert.equal(approvalFiles(w).length, 1);

    const approved = b.headOf(42);
    writeFileSync(path.join(w.wt, '.issue', '7', 'evidence', 'late.md'), 'late evidence\n');
    w.git(w.wt, 'add', '-f', '.issue');
    w.git(w.wt, 'commit', '-q', '-m', 'docs(issue-7): late evidence');
    w.git(w.wt, 'push', '-q', 'origin', 'feat/7-x');
    b.setPr(42, { headRefOid: w.git(w.wt, 'rev-parse', 'HEAD') });

    const stale = b.mergePr(42, approved);
    assert.equal(stale.json.holdCode, 'STALE_HEAD');
    assert.equal(stale.json.merged, false);
    assert.equal(stale.json.history, 'appended');
    assert.deepEqual(mutations(stale.calls), []);
    const fresh = b.mergePr(42);
    assert.equal(fresh.code, HELD, fresh.stdout + fresh.stderr);
    assert.equal(fresh.json.holdCode, 'MERGE_APPROVAL_REQUIRED', '바뀐 head 는 같은 레코드로 merge 하지 않는다');
    assert.deepEqual(fresh.json.rejected.map((x) => [x.approvalId, x.reason]), [[a.json.approvalId, 'other-head, other-pr']], '같은 레코드의 PR 42 대상은 head 가, PR 43 대상은 PR 이 다르다');
    assert.deepEqual(mutations(fresh.calls), []);

    const other = b.mergePr(43);
    assert.equal(other.code, 0, other.stdout + other.stderr);
    assert.equal(other.json.merged, true, 'head 가 그대로인 PR 은 같은 일괄 승인으로 merge 된다');
    assert.equal(other.json.approvalId, a.json.approvalId);
    assert.deepEqual(mutations(other.calls), [`pr merge 43 --squash --match-head-commit ${b.headOf(43)}`]);

    const again = w.batch([b.line(42), 'MERGE-BATCH integration=1/1']);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.equal(again.json.targets[0].expectedHeadSha, b.headOf(42), '증거 전용 변경은 리뷰를 다시 돌리지 않고 승인만 다시 받는다');
    assert.equal(b.mergePr(42).json.merged, true, '바뀐 PR 만 다시 승인받으면 merge 된다');
  } finally {
    w.done();
  }
});

test('#259 merge.noCi=true 에서 check 0개 PR 은 merge 되고 checks 조회 실패 PR 은 보류된다', () => {
  const w = world();
  try {
    writeFileSync(path.join(w.repo, '.issue', 'settings.json'), JSON.stringify({ merge: { noCi: true } }));
    const b = secondPr(w);
    w.setState({ checksByPr: { 42: 'zero', 43: 'error' } });

    const a = w.batch([b.line(42, 'none'), b.line(43, 'none'), 'MERGE-BATCH integration=2/2']);
    assert.equal(a.code, HELD, a.stdout + a.stderr);
    assert.deepEqual(a.json.targets.map((t) => [t.pr, t.ci]), [[42, 'none']]);
    assert.deepEqual(a.json.refused, [{ pr: 43, refused: 'CI_NOT_SUCCESSFUL' }], '조회 실패는 CI 없음이 아니다');

    const none = b.mergePr(42);
    assert.equal(none.code, 0, none.stdout + none.stderr);
    assert.equal(none.json.merged, true);

    const failed = b.mergePr(43);
    assert.equal(failed.code, HELD);
    assert.equal(failed.json.holdCode, 'MERGE_APPROVAL_REQUIRED', '조회 실패 PR 은 승인 레코드에 오르지 않는다');
    assert.deepEqual(mutations(failed.calls), []);

    w.setState({ checksByPr: { 42: 'zero', 43: 'zero' } });
    assert.equal(w.batch([b.line(43, 'none'), 'MERGE-BATCH integration=1/1']).code, 0);
    w.setState({ checksByPr: { 42: 'zero', 43: 'error' } });
    const flaky = b.mergePr(43);
    assert.equal(flaky.code, HELD);
    assert.equal(flaky.json.holdCode, 'CI_NOT_SUCCESSFUL');
    assert.equal(flaky.json.ci, 'unavailable', '승인 뒤 조회가 실패해도 none 으로 보지 않는다');
    assert.deepEqual(mutations(flaky.calls), []);
  } finally {
    w.done();
  }
});

test('#259 R-04 check 0개 PR 의 승인 기록은 merge.noCi 세 값 모두에서 ciGate 판정을 따른다', () => {
  for (const noCi of [true, false, null]) {
    const w = world();
    try {
      if (noCi !== null) writeFileSync(path.join(w.repo, '.issue', 'settings.json'), JSON.stringify({ merge: { noCi } }));
      w.setState({ checks: 'zero' });
      const gate = ciGate('none', noCi);
      const a = w.approveMerge({ ci: 'none' });
      if (gate === 'no-checks') {
        assert.equal(a.code, 0, `noCi=${noCi} ${a.stdout}`);
        assert.equal(w.merge().json.merged, true);
      } else {
        assert.equal(a.code, HELD, `noCi=${noCi} gate=${gate}`);
        assert.deepEqual(a.json.refused, [{ pr: 42, refused: 'CI_NOT_SUCCESSFUL' }]);
        assert.equal(w.merge().json.holdCode, 'MERGE_APPROVAL_REQUIRED');
      }
    } finally {
      w.done();
    }
  }
});

test('#259 merge.autoProceed=true 여도 해소 push 는 승인 레코드와 지금 해소 내용이 맞아야 한다', () => {
  const w = conflictWorld();
  try {
    writeFileSync(path.join(w.repo, '.issue', 'settings.json'), JSON.stringify({ merge: { autoProceed: true } }));
    const before = w.remoteHead();
    const r = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(r.code, HELD, r.stdout + r.stderr);
    assert.equal(r.json.holdCode, 'CONFLICT_PUSH_APPROVAL_REQUIRED');
    assert.equal(w.remoteHead(), before);

    assert.equal(w.cli('approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed').code, 0);
    const pushed = w.cli('resolve', '--worktree', w.wt, '--continue', '--push');
    assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
    assert.equal(w.remoteHead(), w.git(w.wt, 'rev-parse', 'HEAD'));
    assert.equal(w.git(w.wt, 'merge-base', '--is-ancestor', before, 'HEAD'), '', 'force 없는 push 라 원격 head 가 새 head 의 조상이다');
  } finally {
    w.done();
  }
});

test('#259 Journal·승인 레코드·실행 출력에 attribution 줄과 승인자 밖의 개인 정보가 없다', () => {
  const w = world();
  try {
    const a = w.approveMerge();
    const m = w.merge();
    const c = w.cli('close', '--issue', '7', '--no-status');
    assert.equal(c.code, 0, c.stdout + c.stderr);
    const records = approvalFiles(w).map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const ops = journal(w);
    assert.ok(ops.length >= 2);
    for (const text of [a.stdout, m.stdout, c.stdout, ...records.map((r) => JSON.stringify(r, null, 2)), ...ops.map((o) => JSON.stringify(o, null, 2))]) {
      assert.deepEqual(findAttribution(text), [], text);
      assert.doesNotMatch(text, /[\w.+-]+@[\w-]+/, '메일 주소(fixture 신원 t@t 포함)를 남기지 않는다');
    }
    const identity = /^(approvedBy|author|user|userName|email|host|hostname)$/;
    const keys = (value) => (value && typeof value === 'object'
      ? Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]) : []);
    for (const op of ops) assert.deepEqual(keys(op).filter((k) => identity.test(k)), [], 'Journal 은 승인자도 남기지 않는다');
    for (const record of records) assert.deepEqual(keys(record).filter((k) => identity.test(k)), ['approvedBy'], '승인 레코드의 신원은 승인자뿐이다');
  } finally {
    w.done();
  }
});

test('#355 samsara/journal·locks 가 symlink 면 merge 는 스택 대신 holdCode JSON 으로 멈춘다', () => {
  for (const [link, code] of [['journal', 'JOURNAL_UNSAFE_PATH'], ['locks', 'LOCK_UNSAFE_PATH']]) {
    const w = world();
    try {
      assert.equal(w.approveMerge().code, 0);
      const outside = path.join(w.tmp, 'outside');
      mkdirSync(outside);
      rmSync(path.join(w.commonDir, 'samsara', link), { recursive: true, force: true });
      symlinkSync(outside, path.join(w.commonDir, 'samsara', link));
      const r = w.merge();
      assert.equal(r.code, 3, r.stderr);
      assert.equal(r.json.held, true);
      assert.equal(r.json.holdCode, code);
      assert.match(r.json.hint, /아무것도 실행하지 않았다/);
      assert.match(r.json.detail, new RegExp(code));
      assert.deepEqual(mutations(r.calls), []);
      assert.deepEqual(readdirSync(outside), [], '바깥 디렉터리에 쓰지 않는다');
    } finally {
      w.done();
    }
  }
});

test('#355 samsara/journal 에 쓸 수 없으면 merge 는 스택 대신 JOURNAL_PERMISSION_DENIED hold 로 멈춘다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, () => {
    const w = world();
    const journal = path.join(w.commonDir, 'samsara', 'journal');
    try {
      assert.equal(w.approveMerge().code, 0);
      mkdirSync(journal, { recursive: true });
      chmodSync(journal, 0o500);
      const r = w.merge();
      assert.equal(r.code, 3, r.stderr);
      assert.equal(r.json.holdCode, 'JOURNAL_PERMISSION_DENIED');
      assert.match(r.json.hint, /아무것도 실행하지 않았다/);
      assert.deepEqual(mutations(r.calls), []);
    } finally {
      chmodSync(journal, 0o700);
      w.done();
    }
  });

test('#355 없는 --batch-file 은 스택 없이 한 줄로 끝난다', () => {
  const w = world();
  try {
    const r = w.cli('approve', '--operation', 'pr-merge', '--batch-file', path.join(w.tmp, 'missing.txt'));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^✗ --batch-file \S+ 를 읽지 못했다: 파일이 없다\. /);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  } finally {
    w.done();
  }
});

test('#355 gh 를 찾지 못하면 merge 오류가 빈 이유 대신 확인할 것을 알린다', () => {
  const w = world();
  try {
    assert.equal(w.approveMerge().code, 0);
    const nogh = path.join(w.tmp, 'nogh');
    mkdirSync(nogh);
    for (const tool of ['node', 'git', 'sh']) {
      symlinkSync(spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim(), path.join(nogh, tool));
    }
    const r = spawnSync(path.join(nogh, 'node'), [SCRIPT, 'merge', '--pr', '42', '--head', w.head(), '--method', 'squash'],
      { cwd: w.repo, env: { ...w.env, PATH: nogh }, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /PR head branch 조회 실패: gh pr view 가 출력 없이 exit \d+ 로 끝났다\. gh 가 설치돼 PATH 에 있는지/);
  } finally {
    w.done();
  }
});
