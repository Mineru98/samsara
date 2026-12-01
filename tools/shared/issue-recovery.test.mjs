import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { beginOperation, readOperation, transition } from './issue-journal.mjs';
import {
  CLASSIFICATIONS, classifyWorktreeCleanup, classifyWorktreeCreate, createCheckpoint, readCheckpoint,
  reconcileSettingsUpdate, reconcileWorktreeCleanup, reconcileWorktreeCreate, settleOperation,
} from './issue-recovery.mjs';

const BASE = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const record = (fields = {}) => ({
  branch: 'fix/9-x', worktreePath: '/w/repo-issue-9', creationMode: 'new-branch', expectedBaseSha: BASE, ...fields,
});
const observed = (fields = {}) => ({
  branchExists: false, branchHead: null, worktreeRegistered: false, worktreeBranch: null, headSha: null,
  elsewhere: null, pathExists: false, dirty: null, pendingMetadata: null, ...fields,
});
const attached = (fields = {}) => observed({
  branchExists: true, branchHead: BASE, worktreeRegistered: true, worktreeBranch: 'fix/9-x', headSha: BASE,
  pathExists: true, dirty: false, pendingMetadata: 0, ...fields,
});

test('워크트리 생성 관측은 여섯 분류 중 하나로, 보류 분류는 재시도 가능으로 표시되지 않는다', () => {
  const cases = [
    ['아무것도 없음', record(), observed(), 'not-executed', 'run'],
    ['브랜치만 시작 커밋에 있음', record(), observed({ branchExists: true, branchHead: BASE }), 'partially-executed', 'attach-worktree'],
    ['메타데이터가 덜 옮겨짐', record(), attached({ pendingMetadata: 2 }), 'partially-executed', 'copy-issue-metadata'],
    ['전부 기록과 맞음', record(), attached(), 'already-completed', 'none'],
    ['브랜치가 움직임', record(), observed({ branchExists: true, branchHead: OTHER }), 'externally-modified', 'inspect'],
    ['워크트리 HEAD 가 움직임', record(), attached({ headSha: OTHER }), 'externally-modified', 'inspect'],
    ['워크트리에 사용자 변경', record(), attached({ dirty: true, pendingMetadata: 1 }), 'externally-modified', 'inspect'],
    ['붙일 기존 브랜치가 사라짐', record({ creationMode: 'local-branch' }), observed(), 'externally-modified', 'inspect'],
    ['기존 브랜치가 그대로', record({ creationMode: 'local-branch' }), observed({ branchExists: true, branchHead: OTHER }), 'not-executed', 'run'],
    ['다른 경로에 붙어 있음', record(), observed({ branchExists: true, branchHead: BASE, elsewhere: '/w/other' }), 'conflicting-state', 'inspect'],
    ['경로에 다른 브랜치 워크트리', record(), attached({ worktreeBranch: 'fix/1-y' }), 'conflicting-state', 'inspect'],
    ['경로가 워크트리가 아님', record(), observed({ pathExists: true }), 'conflicting-state', 'inspect'],
    ['시작 커밋 기록 없음', record({ expectedBaseSha: null }), observed({ branchExists: true, branchHead: BASE }), 'unknown-state', 'inspect'],
    ['생성 방식 기록 없음', record({ creationMode: null }), observed(), 'unknown-state', 'inspect'],
  ];
  for (const [name, rec, obs, classification, action] of cases) {
    const result = classifyWorktreeCreate(rec, obs);
    assert.equal(result.classification, classification, name);
    assert.equal(result.action, action, name);
    assert.ok(result.reasons.length > 0, name);
    if (['externally-modified', 'conflicting-state', 'unknown-state'].includes(classification)) {
      assert.equal(result.retryable, false, name);
      assert.equal(result.hold, true, name);
    }
  }
  assert.deepEqual(new Set(cases.map((c) => c[3])), new Set(CLASSIFICATIONS));
});

test('워크트리 정리 관측은 그대로 둔 것, 워크트리만 지운 것, 확정할 수 없는 것으로 나뉜다', () => {
  const cleanup = { branch: 'fix/9-x', worktreePath: '/w/repo-issue-9' };
  const cases = [
    ['워크트리가 깨끗하게 그대로', cleanup, { worktreeRegistered: true, pathExists: true, dirty: false }, 'not-executed', 'run'],
    ['워크트리에 커밋하지 않은 변경', cleanup, { worktreeRegistered: true, pathExists: true, dirty: true }, 'externally-modified', 'inspect'],
    ['워크트리만 지워짐', cleanup, { worktreeRegistered: false, pathExists: false, dirty: null }, 'partially-executed', 'delete-branches'],
    ['등록만 남음', cleanup, { worktreeRegistered: true, pathExists: false, dirty: null }, 'conflicting-state', 'inspect'],
    ['경로만 남음', cleanup, { worktreeRegistered: false, pathExists: true, dirty: null }, 'conflicting-state', 'inspect'],
    ['경로 기록 없음', { branch: 'fix/9-x' }, { worktreeRegistered: false, pathExists: false, dirty: null }, 'unknown-state', 'inspect'],
    ['running 전에 멈춘 기록은 워크트리가 없어도 실행 전', { ...cleanup, status: 'prepared' }, { worktreeRegistered: false, pathExists: false, dirty: null }, 'not-executed', 'run'],
  ];
  for (const [name, rec, obs, classification, action] of cases) {
    const result = classifyWorktreeCleanup(rec, obs);
    assert.deepEqual([result.classification, result.action], [classification, action], name);
  }
  const partial = classifyWorktreeCleanup(cleanup, { worktreeRegistered: false, pathExists: false, dirty: null });
  assert.deepEqual([partial.retryable, partial.requiresApproval, partial.hold], [true, true, false], '브랜치 정리는 승인(--recover) 뒤에만 이어서 한다');
});

test('부분 실행은 재시도 가능이지만 승인이 필요하다', () => {
  const result = classifyWorktreeCreate(record(), observed({ branchExists: true, branchHead: BASE }));
  assert.equal(result.retryable, true);
  assert.equal(result.requiresApproval, true);
  assert.equal(result.hold, false);
});

function repo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const g = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const root = path.join(dir, 'repo');
  g(dir, 'init', '-q', '-b', 'main', root);
  writeFileSync(path.join(root, 'a.txt'), 'a\n');
  g(root, 'add', '-A');
  g(root, 'commit', '-qm', 'init');
  return { dir, root, g };
}

function runningOperation(root) {
  let op = beginOperation({
    cwd: root, operationType: 'worktree-create', idempotencyKey: 'worktree-create:9:fix/9-x', issueId: 9,
    branch: 'fix/9-x', worktreePath: '/w/repo-issue-9', creationMode: 'new-branch',
  });
  op = transition(op, 'prepared');
  return transition(op, 'running', { expectedBaseSha: BASE });
}

test('생성 재조정은 untracked .issue 를 메타데이터로 보고 정리 재조정은 변경으로 본다', (t) => {
  const { dir, root, g } = repo(t);
  const worktreePath = path.join(dir, 'worktree');
  const branch = 'fix/9-x';
  g(root, 'worktree', 'add', '-qb', branch, worktreePath);
  mkdirSync(path.join(worktreePath, '.issue'));
  writeFileSync(path.join(worktreePath, '.issue', 'metadata.json'), '{}');

  const operation = { ...record({ branch, worktreePath }), status: 'running', expectedBaseSha: g(root, 'rev-parse', 'HEAD') };
  assert.equal(reconcileWorktreeCreate(root, operation).classification, 'already-completed');
  assert.equal(reconcileWorktreeCleanup(root, operation).classification, 'externally-modified');
});

test('재조정 결과에 따라 Journal 을 닫고, 확정할 수 없으면 쓰지 않는다', (t) => {
  const { root } = repo(t);
  const settle = (classification) => settleOperation(runningOperation(root), classifyWorktreeCreate(record(), {
    'already-completed': attached(),
    'not-executed': observed(),
    'externally-modified': attached({ dirty: true }),
  }[classification] ?? observed({ branchExists: true, branchHead: BASE })));

  const done = settle('already-completed');
  assert.equal(done.status, 'completed');
  assert.equal(done.errorCode, 'RECONCILED');
  assert.equal(done.headAfter, BASE);
  assert.equal(settle('not-executed').status, 'failed');
  const held = settle('externally-modified');
  assert.equal(held.status, 'recovery-required');
  assert.equal(held.errorCode, 'EXTERNALLY_MODIFIED');
  assert.equal(held.recoveryAction, 'inspect');
  assert.equal(settle('partially-executed').status, 'recovery-required');

  const op = runningOperation(root);
  const unknown = classifyWorktreeCreate(record({ expectedBaseSha: null }), observed({ branchExists: true }));
  assert.equal(settleOperation(op, unknown), op);
  assert.equal(readOperation(root, op.operationId).status, 'running');
});

test('설정 갱신은 이미 반영됐는지, 반영되지 않았는지, 읽을 수 없는지로 나뉜다', (t) => {
  const { dir } = repo(t);
  const file = path.join(dir, 'settings.json');
  const expected = { git: { baseBranch: 'main' } };
  assert.equal(reconcileSettingsUpdate(file, expected).classification, 'not-executed');
  writeFileSync(file, '﻿{"git":{"baseBranch":"main","detectedAt":"x"},"cli":{}}');
  assert.equal(reconcileSettingsUpdate(file, expected).classification, 'already-completed');
  writeFileSync(file, '{"git":{"baseBranch":"dev"}}');
  const pending = reconcileSettingsUpdate(file, expected);
  assert.equal(pending.classification, 'not-executed');
  assert.match(pending.reasons[0], /git\.baseBranch/);
  writeFileSync(file, '{"git":{"baseBr');
  const broken = reconcileSettingsUpdate(file, expected);
  assert.equal(broken.classification, 'unknown-state');
  assert.equal(broken.retryable, false);
  writeFileSync(file, '[]');
  assert.equal(reconcileSettingsUpdate(file, expected).classification, 'unknown-state');
});

test('checkpoint ref 는 덮어쓰지 않고, git push 와 push --all 로 나가지 않으며 --mirror 로는 나간다', (t) => {
  const { dir, root, g } = repo(t);
  const head = g(root, 'rev-parse', 'HEAD');
  const ref = createCheckpoint(root, { issueId: 9, operationId: 'op-1', sha: head });
  assert.equal(ref, 'refs/samsara/checkpoints/9/op-1');
  assert.equal(readCheckpoint(root, { issueId: 9, operationId: 'op-1' }), head);
  assert.equal(readCheckpoint(root, { issueId: 9, operationId: 'none' }), null);
  assert.throws(() => createCheckpoint(root, { issueId: 9, operationId: 'op-1', sha: head }), /checkpoint/);
  assert.throws(() => createCheckpoint(root, { issueId: 9, operationId: 'bad..name', sha: head }), /올바르지/);

  const remoteRefs = (args) => {
    const remote = path.join(dir, `${args.join('')}.git`);
    g(dir, 'init', '-q', '--bare', remote);
    g(root, 'remote', 'remove', 'origin');
    g(root, 'remote', 'add', 'origin', remote);
    g(root, 'fetch', '-q', 'origin');
    if (args.length === 1) g(root, 'push', '-q', '-u', 'origin', 'main');
    g(root, ...args);
    return g(remote, 'for-each-ref', '--format=%(refname)', 'refs/samsara/');
  };
  g(root, 'remote', 'add', 'origin', path.join(dir, 'none.git'));
  assert.equal(remoteRefs(['push']), '');
  assert.equal(remoteRefs(['push', '--all']), '');
  assert.equal(remoteRefs(['push', '--mirror']), ref);
});

test('interrupted·recovery-required 에서 출발해도 전이표 안에서만 닫는다', (t) => {
  const { root } = repo(t);
  const interrupted = transition(runningOperation(root), 'interrupted', { errorCode: 'PROCESS_EXITED' });
  assert.equal(settleOperation(interrupted, classifyWorktreeCreate(record(), attached())).status, 'completed');

  const held = settleOperation(runningOperation(root), classifyWorktreeCreate(record(), attached({ dirty: true })));
  assert.equal(held.status, 'recovery-required');
  assert.equal(settleOperation(held, classifyWorktreeCreate(record(), observed())).status, 'cancelled');

  const again = settleOperation(runningOperation(root), classifyWorktreeCreate(record(), attached({ dirty: true })));
  assert.equal(settleOperation(again, classifyWorktreeCreate(record(), attached({ dirty: true }))).status, 'recovery-required');

  const prepared = transition(beginOperation({
    cwd: root, operationType: 'worktree-create', idempotencyKey: 'k', issueId: 9, branch: 'fix/9-x', worktreePath: '/w/x', creationMode: 'new-branch',
  }), 'prepared');
  assert.throws(() => settleOperation(prepared, classifyWorktreeCreate(record(), attached())), /JOURNAL_INVALID_TRANSITION/);
});
