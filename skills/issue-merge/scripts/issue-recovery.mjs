// !!! SHARED MODULE — edit tools/shared/issue-recovery.mjs only !!!
/**
 * issue-recovery.mjs — 중단된 작업의 상태 재조정과 최소 복구 (설계 12.6~12.9, ADR-005, ADR-017).
 *
 * Journal 은 무엇을 하려다 멈췄는지만 알려 준다. 판정은 실제 상태로 한다.
 * 작업 종류마다 처리기가 관측 → 분류를 맡고, 범용 rollback 은 두지 않는다.
 * 이 모듈은 reset·clean·브랜치 삭제·재시도를 하지 않는다. 분류하고 Journal 을 정리할 뿐이며,
 * 이어서 실행할지는 호출자가 분류와 승인으로 정한다.
 *
 *   Reconciliation {
 *     classification     CLASSIFICATIONS 중 하나
 *     retryable          남은 단계를 다시 실행해도 되는가
 *     requiresApproval   이어서 실행하려면 승인이 필요한가
 *     hold               승인이 있어도 자동으로 진행하지 않는가
 *     action             호출자가 이어서 할 단계 (none | run | attach-worktree | copy-issue-metadata | apply-settings | delete-branches | inspect)
 *     reasons[]          판정 근거
 *     observed           관측한 실제 상태 (관측하지 못했으면 null)
 *   }
 */
import fs from 'node:fs';
import path from 'node:path';
import { git } from './issue-common.mjs';
import { listOperations, transition } from './issue-journal.mjs';
import { redact } from './issue-redact.mjs';
import { parseWorktreeList } from './worktree-provider.mjs';

export const CLASSIFICATIONS = Object.freeze([
  'not-executed',
  'partially-executed',
  'already-completed',
  'externally-modified',
  'conflicting-state',
  'unknown-state',
]);

const POLICY = Object.freeze({
  'not-executed': { retryable: true, requiresApproval: false, hold: false },
  'already-completed': { retryable: false, requiresApproval: false, hold: false },
  'partially-executed': { retryable: true, requiresApproval: true, hold: false },
  'externally-modified': { retryable: false, requiresApproval: true, hold: true },
  'conflicting-state': { retryable: false, requiresApproval: true, hold: true },
  'unknown-state': { retryable: false, requiresApproval: true, hold: true },
});

/** 끝나지 않은 레코드. 이 상태로 남은 작업만 재조정한다. */
const PENDING = ['requested', 'prepared', 'running', 'interrupted', 'recovery-required'];

function verdict(classification, action, reasons, observed = null) {
  return { classification, ...POLICY[classification], action, reasons: [reasons].flat(), observed };
}

/** 이 이슈(issueId 를 주지 않으면 모든 이슈)의 끝나지 않은 작업과 읽지 못한 Journal 파일. */
export function pendingOperations(cwd, { operationType, issueId }) {
  const pending = [];
  const unreadable = [];
  for (const item of listOperations(cwd)) {
    if (item.error) unreadable.push(item);
    else if (item.record.operationType === operationType && PENDING.includes(item.record.status)
      && (issueId === undefined || String(item.record.issueId) === String(issueId))) pending.push(item.record);
  }
  return { pending, unreadable };
}

/* ------------------------------------------------------------------ 워크트리 생성 */

/**
 * 12.8 Worktree Creation. 브랜치, 워크트리 등록, 경로, HEAD, 사용자 변경, 이슈 메타데이터를 본다.
 * pendingMetadata(worktreePath) 는 워크트리로 아직 옮기지 않은 이슈 메타데이터 파일 수다.
 * git 조회가 하나라도 실패하면 모르는 것으로 보고 던진다.
 */
export function observeWorktreeCreate(root, record, { pendingMetadata = () => 0 } = {}) {
  const ref = git(['rev-parse', '--verify', '--quiet', `refs/heads/${record.branch}^{commit}`], { cwd: root });
  const listed = git(['worktree', 'list', '--porcelain', '-z'], { cwd: root });
  if (ref.code > 1 || listed.code !== 0) {
    throw new Error(`실제 상태를 조회하지 못했다: ${redact(ref.err || listed.err || (ref.code > 1 ? ref.out : listed.out))}`);
  }

  const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
  const target = real(record.worktreePath);
  const entries = parseWorktreeList(listed.out);
  const entry = entries.find((e) => real(e.path) === target) ?? null;
  const elsewhere = entries.find((e) => e.branch === record.branch && real(e.path) !== target)?.path ?? null;

  const dirty = entry ? worktreeDirty(entry.path, { required: true }) : null;
  return {
    branchExists: ref.code === 0,
    branchHead: ref.code === 0 ? ref.out : null,
    worktreeRegistered: Boolean(entry),
    worktreeBranch: entry?.branch ?? null,
    headSha: entry?.head ?? null,
    elsewhere,
    pathExists: Boolean(fs.lstatSync(record.worktreePath, { throwIfNoEntry: false })),
    dirty,
    pendingMetadata: entry ? pendingMetadata(entry.path) : null,
    observedAt: new Date().toISOString(),
  };
}

/**
 * 워크트리에 사용자 변경이 있는지. index 를 갱신하지 않는다(--no-optional-locks).
 * 조회하지 못하면 null, 생성 재조정(required)은 오류를 던진다.
 * 옮겨 온 .issue/ 는 기준 브랜치가 무시 블록을 커밋하지 않았으면 untracked 로 보인다. 사용자 변경이 아니다.
 */
export function worktreeDirty(worktree, { required = false } = {}) {
  const status = git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], { cwd: worktree });
  if (status.code !== 0) {
    if (required) throw new Error(`워크트리 상태를 조회하지 못했다: ${redact(status.err || status.out)}`);
    return null;
  }
  return status.out.split('\0').some((item) => item !== '' && !/^\? \.issue(\/|$)/.test(item));
}

/** 관측을 분류한다. 순수 함수다. */
export function classifyWorktreeCreate(record, o) {
  const createsBranch = record.creationMode === 'new-branch' || record.creationMode === 'remote-branch';
  if (!record.branch || !record.worktreePath || !(createsBranch || record.creationMode === 'local-branch')) {
    return verdict('unknown-state', 'inspect', '레코드에 브랜치, 경로, 생성 방식이 없다', o);
  }
  if (o.elsewhere) {
    return verdict('conflicting-state', 'inspect', `브랜치 ${record.branch} 가 다른 경로 ${o.elsewhere} 에 워크트리로 붙어 있다`, o);
  }
  if (o.worktreeRegistered) {
    if (o.worktreeBranch !== record.branch) {
      return verdict('conflicting-state', 'inspect', `경로에 다른 브랜치(${o.worktreeBranch ?? 'detached'})의 워크트리가 있다`, o);
    }
    if (!record.expectedBaseSha) return verdict('unknown-state', 'inspect', '시작 커밋 기록이 없어 HEAD 를 대조할 수 없다', o);
    if (o.headSha !== record.expectedBaseSha) {
      return verdict('externally-modified', 'inspect', `워크트리 HEAD ${o.headSha} 가 기록한 시작 커밋 ${record.expectedBaseSha} 와 다르다`, o);
    }
    if (o.dirty) return verdict('externally-modified', 'inspect', '워크트리에 커밋하지 않은 변경이 있다', o);
    if (o.pendingMetadata > 0) {
      return verdict('partially-executed', 'copy-issue-metadata', `워크트리는 있고 이슈 메타데이터 ${o.pendingMetadata}개가 아직 옮겨지지 않았다`, o);
    }
    return verdict('already-completed', 'none', '브랜치, 워크트리, HEAD, 이슈 메타데이터가 모두 기록과 맞다', o);
  }
  if (o.pathExists) return verdict('conflicting-state', 'inspect', `경로 ${record.worktreePath} 가 있지만 워크트리로 등록되지 않았다`, o);
  if (!createsBranch) {
    return o.branchExists
      ? verdict('not-executed', 'run', '기존 브랜치는 그대로고 워크트리는 만들어지지 않았다', o)
      : verdict('externally-modified', 'inspect', `붙이려던 기존 브랜치 ${record.branch} 가 사라졌다`, o);
  }
  if (!o.branchExists) return verdict('not-executed', 'run', '브랜치와 워크트리가 모두 없다', o);
  if (!record.expectedBaseSha) return verdict('unknown-state', 'inspect', '시작 커밋 기록이 없어 브랜치가 이 작업의 것인지 알 수 없다', o);
  if (o.branchHead !== record.expectedBaseSha) {
    return verdict('externally-modified', 'inspect', `브랜치가 기록한 시작 커밋 ${record.expectedBaseSha} 에서 ${o.branchHead} 로 움직였다`, o);
  }
  return verdict('partially-executed', 'attach-worktree', '브랜치만 만들어졌고 워크트리는 없다', o);
}

export function reconcileWorktreeCreate(root, record, opts) {
  let observed;
  try {
    observed = observeWorktreeCreate(root, record, opts);
  } catch (error) {
    return verdict('unknown-state', 'inspect', redact(error.message));
  }
  return classifyWorktreeCreate(record, observed);
}

/* ------------------------------------------------------------------ 워크트리 정리 */

/**
 * 워크트리 정리(issue-merge cleanup)는 워크트리 제거 → 로컬 브랜치 삭제 → 원격 브랜치 삭제 순이다.
 * 워크트리 등록, 경로, 사용자 변경을 본다. git 조회가 실패하면 던진다.
 */
export function observeWorktreeCleanup(root, record) {
  const listed = git(['worktree', 'list', '--porcelain', '-z'], { cwd: root });
  if (listed.code !== 0) throw new Error(`실제 상태를 조회하지 못했다: ${listed.err}`);
  const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
  const entry = parseWorktreeList(listed.out).find((e) => real(e.path) === real(record.worktreePath)) ?? null;
  const pathExists = Boolean(fs.lstatSync(record.worktreePath, { throwIfNoEntry: false }));
  let dirty = null;
  if (entry && pathExists) {
    const status = git(['--no-optional-locks', 'status', '--porcelain', '-z'], { cwd: entry.path });
    if (status.code !== 0) throw new Error(`워크트리 상태를 조회하지 못했다: ${status.err}`);
    dirty = status.out !== '';
  }
  return { worktreeRegistered: Boolean(entry), pathExists, dirty, observedAt: new Date().toISOString() };
}

/** 관측을 분류한다. 순수 함수다. */
export function classifyWorktreeCleanup(record, o) {
  if (!record.worktreePath) return verdict('unknown-state', 'inspect', '레코드에 워크트리 경로가 없다', o);
  // 정리는 running 에 들어간 뒤에야 지운다. 그 전에 멈춘 기록은 지금 상태와 무관하게 아무것도 하지 않았다.
  if (record.status === 'requested' || record.status === 'prepared') {
    return verdict('not-executed', 'run', `기록이 ${record.status} 에서 멈춰 제거를 시작하지 않았다`, o);
  }
  if (o.worktreeRegistered && o.pathExists) {
    return o.dirty
      ? verdict('externally-modified', 'inspect', '워크트리가 남아 있고 커밋하지 않은 변경이 있다. 제거가 일부 진행됐는지 사용자 변경인지 알 수 없다', o)
      : verdict('not-executed', 'run', '워크트리가 그대로 등록돼 있다', o);
  }
  if (o.worktreeRegistered) return verdict('conflicting-state', 'inspect', '워크트리 등록은 남았는데 경로가 없다', o);
  if (o.pathExists) return verdict('conflicting-state', 'inspect', `경로 ${record.worktreePath} 가 남았는데 워크트리로 등록되지 않았다`, o);
  return verdict('partially-executed', 'delete-branches', '워크트리는 지워졌고 브랜치 정리가 끝났는지 알 수 없다', o);
}

export function reconcileWorktreeCleanup(root, record) {
  let observed;
  try {
    observed = observeWorktreeCleanup(root, record);
  } catch (error) {
    return verdict('unknown-state', 'inspect', error.message);
  }
  return classifyWorktreeCleanup(record, observed);
}

/* ------------------------------------------------------------------ 설정 갱신 */

/**
 * 설정 파일에 expected(중첩 객체)의 값이 모두 들어 있는지 본다. 쓰지 않는다.
 * 읽을 수 없거나 JSON 객체가 아니면 unknown-state 다. 그 파일을 기본값으로 읽고 다시 쓰면 원본이 사라진다.
 */
export function reconcileSettingsUpdate(file, expected) {
  let current;
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') current = {};
    else return verdict('unknown-state', 'inspect', `설정 파일을 읽지 못했다(${error.code ?? error.message}): ${file}`);
  }
  if (current === null || typeof current !== 'object' || Array.isArray(current)) {
    return verdict('unknown-state', 'inspect', `설정 파일이 JSON 객체가 아니다: ${file}`);
  }
  const missing = leaves(expected).filter(([keys, value]) => keys.reduce((node, key) => node?.[key], current) !== value);
  return missing.length === 0
    ? verdict('already-completed', 'none', '설정에 이미 같은 값이 있다')
    : verdict('not-executed', 'apply-settings', `반영되지 않은 키: ${missing.map(([keys]) => keys.join('.')).join(', ')}`);
}

function leaves(value, prefix = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [[prefix, value]];
  return Object.entries(value).flatMap(([key, inner]) => leaves(inner, [...prefix, key]));
}

/* ------------------------------------------------------------------ Journal 정리 */

const HOLD_STATUS = { 'externally-modified': 'EXTERNALLY_MODIFIED', 'conflicting-state': 'CONFLICTING_STATE', 'partially-executed': 'PARTIALLY_EXECUTED' };

/**
 * 재조정 결과를 Journal 에 남긴다. unknown-state 는 아무것도 쓰지 않는다.
 *   already-completed   → completed
 *   not-executed        → failed (recovery-required 면 cancelled)
 *   그 밖의 보류         → recovery-required (전이가 허용될 때)
 * 갱신한 레코드를 돌려준다.
 */
export function settleOperation(record, result) {
  const update = { recoveryAction: result.action, observedState: result.observed };
  if (result.classification === 'already-completed') {
    return transition(record, 'completed', { ...update, errorCode: 'RECONCILED', headAfter: result.observed?.headSha ?? null });
  }
  if (result.classification === 'not-executed') {
    return transition(record, record.status === 'recovery-required' ? 'cancelled' : 'failed', { ...update, errorCode: 'NOT_EXECUTED' });
  }
  if (HOLD_STATUS[result.classification] && ['running', 'interrupted'].includes(record.status)) {
    return transition(record, 'recovery-required', {
      ...update, errorCode: HOLD_STATUS[result.classification], errorSummary: result.reasons.join('; '),
    });
  }
  return record;
}

/* ------------------------------------------------------------------ checkpoint (12.6) */

/**
 * refs/samsara/checkpoints/<issue>/<operation>. refs/heads·refs/tags 밖이라 `git push`·`git push --all`·`--tags` 로
 * 나가지 않는다. `git push --mirror` 는 refs/* 를 모두 보내므로 이 ref 도 전송한다(ADR-017).
 * 커밋을 가리키는 ref 일 뿐이다. 미커밋 변경·untracked·ignored 파일은 담지 않는다.
 */
export function checkpointRef(issueId, operationId) {
  const ref = `refs/samsara/checkpoints/${issueId}/${operationId}`;
  if (git(['check-ref-format', ref]).code !== 0) throw new Error(`checkpoint ref 이름이 올바르지 않다: ${ref}`);
  return ref;
}

/** 이미 있으면 덮지 않고 실패한다. 만든 ref 이름을 돌려준다. */
export function createCheckpoint(cwd, { issueId, operationId, sha }) {
  const ref = checkpointRef(issueId, operationId);
  const r = git(['update-ref', '--no-deref', ref, sha, ''], { cwd });
  if (r.code !== 0) throw new Error(`checkpoint 를 만들지 못했다(${ref}): ${r.err}`);
  return ref;
}

/** 없으면 null. */
export function readCheckpoint(cwd, { issueId, operationId }) {
  const r = git(['rev-parse', '--verify', '--quiet', `${checkpointRef(issueId, operationId)}^{commit}`], { cwd });
  return r.code === 0 ? r.out : null;
}
