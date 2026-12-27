/**
 * issue-merge-scheduler.mjs — merge 후보와 진행 상태를 저장소·base 별로 남기는 scheduler (#215, 설계 19장).
 *
 *   schedule --base <b> [--live <N>...] [--owned <N>...] [--merging] [--claim [--review-id <id>]]
 *   schedule hold --base <b> --pr <n> (--reason <text> | --clear)
 *   schedule mark --base <b> --pr <n> --status <preflight|resolving|reviewing|awaiting-approval>
 *   schedule release --base <b> (--pr <n> | --owned <N>...)   merge tab 이 merge 없이 끝났다. 넘긴 항목을 다시 판정 대상으로
 *
 * 저장  <git-common-dir>/samsara/scheduler/<base 해시>.json   PR 번호가 키라 같은 PR 은 한 항목뿐이다
 *
 * 새 merge 엔진이 아니다(ADR-013). 분류는 candidates, 실행과 승인은 issue-merge merge·close·approve 가 한다.
 * scheduler 는 순서와 대기만 기억한다. 실행 상태(merging·verifying·completed·recovery-required)는 저장값을
 * 믿지 않고 매번 Journal 과 실제 PR·이슈 상태에서 다시 구한다. 원격 상태가 정본이다(ADR-014).
 * 로컬 scheduler 는 같은 저장소 안의 중복 dispatch 만 막는다. 원격 merge 의 전역 원자성은 보장하지 않는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { analyzeDependencies, dependencyGraph, isStatusLabel } from './issue-common.mjs';
import { JournalError, listOperations, transition } from './issue-journal.mjs';
import { LockError, repoIdentity, repositoryId, withLocks, writeFileAtomic } from './issue-lock.mjs';
import { classifyCandidates, mergeAction, parseCandidateArgs } from './issue-merge-candidates.mjs';
import { findApproval, readPr } from './issue-merge-guard.mjs';
import { entryProblem, SCHEMA_VERSION, storeFileName, storeProblem } from './issue-scheduler-store.mjs';
import { createTracker } from './issue-tracker.mjs';

export const MAX_RETRIES = 3;
const HISTORY_LIMIT = 20;
const LOCK_WAIT_MS = 60_000;

const QUEUED = ['discovered', 'waiting', 'blocked', 'ready'];
const DISPATCHED = ['analyzing', 'preflight', 'resolving', 'reviewing', 'awaiting-approval'];
const MARKABLE = DISPATCHED.slice(1);

/**
 * 허용 전이. 표에 없는 전이는 거부한다.
 * discovered  새 PR 이거나 새 commit·재시도로 다시 판정할 항목. 같은 sync 안에서 바로 아래 셋 중 하나가 된다
 * waiting     HOLD. 사유(reasons·holdReason)와 함께 남는다
 * blocked     MERGE 지만 같은 묶음 밖의 선행 이슈가 끝나지 않았다
 * ready       merge tab 에 넘길 수 있다
 * analyzing~awaiting-approval   --claim 으로 merge tab 에 넘긴 뒤 issue-merge 진행. mark 로 기록한다.
 *             release 전까지 다른 실행이 다시 넘기지 않는다(T25). merge 가 실패·중단돼도 sync 는 claim 을 풀지 않고
 *             awaiting-approval 로 둔다(merge tab 이 재승인으로 잇거나 release 한다)
 * merging·verifying·completed·recovery-required   Journal(pr-merge·issue-close)과 원격 상태에서 파생
 * failed      재시도 상한을 넘었다. 새 commit 이 와야 다시 판정한다. 재시도는 어느 대기 상태에서든 상한에 닿을 수 있다
 * cancelled   PR 이 닫혔거나 EXCLUDE 가 됐다
 * 실행은 scheduler 밖(issue-merge 직접 실행)에서도 일어난다. 그래서 Journal 이 관측한 실행(merging·
 * recovery-required)과 원격 merge(verifying)는 completed 가 아닌 어느 상태에서든 들어온다.
 */
export const TRANSITIONS = Object.freeze({
  discovered: ['waiting', 'blocked', 'ready', 'merging', 'verifying', 'recovery-required', 'failed', 'cancelled'],
  waiting: ['discovered', 'blocked', 'ready', 'merging', 'verifying', 'recovery-required', 'failed', 'cancelled'],
  blocked: ['discovered', 'waiting', 'ready', 'merging', 'verifying', 'recovery-required', 'failed', 'cancelled'],
  ready: ['discovered', 'waiting', 'blocked', 'analyzing', 'merging', 'verifying', 'recovery-required', 'failed', 'cancelled'],
  analyzing: ['discovered', 'preflight', 'resolving', 'reviewing', 'awaiting-approval', 'merging', 'failed', 'verifying', 'recovery-required', 'cancelled'],
  preflight: ['discovered', 'resolving', 'reviewing', 'awaiting-approval', 'merging', 'failed', 'verifying', 'recovery-required', 'cancelled'],
  resolving: ['discovered', 'preflight', 'reviewing', 'awaiting-approval', 'merging', 'failed', 'verifying', 'recovery-required', 'cancelled'],
  reviewing: ['discovered', 'preflight', 'resolving', 'awaiting-approval', 'merging', 'failed', 'verifying', 'recovery-required', 'cancelled'],
  'awaiting-approval': ['discovered', 'preflight', 'resolving', 'reviewing', 'merging', 'failed', 'verifying', 'recovery-required', 'cancelled'],
  merging: ['discovered', 'awaiting-approval', 'verifying', 'failed', 'recovery-required', 'cancelled'],
  verifying: ['completed', 'recovery-required'],
  'recovery-required': ['discovered', 'merging', 'verifying', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: ['discovered', 'merging', 'verifying', 'recovery-required', 'cancelled'],
  cancelled: ['discovered', 'merging', 'verifying', 'recovery-required', 'failed'],
});

export class SchedulerError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = 'SchedulerError';
    this.code = code;
    this.detail = detail;
  }
}

/* ------------------------------------------------------------------ 저장 */

export function storePath(root, base) {
  return path.join(repoIdentity(root), 'samsara', 'scheduler', storeFileName(base));
}

function loadStore(root, base) {
  const file = storePath(root, base);
  const repoId = repositoryId(repoIdentity(root));
  if (!fs.existsSync(file)) return { file, store: { schemaVersion: SCHEMA_VERSION, repositoryId: repoId, baseBranch: base, entries: {} } };
  let store;
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new SchedulerError('SCHEDULER_CORRUPT', `JSON 이 아니다: ${file}`);
  }
  const problem = storeProblem(store, { fileName: path.basename(file), repositoryId: repoId });
  if (problem) throw new SchedulerError(problem.code, `${problem.detail}: ${file}`);
  for (const [key, entry] of Object.entries(store.entries)) {
    const reason = entryProblem(key, entry);
    if (reason) throw new SchedulerError('SCHEDULER_CORRUPT', `항목 ${key} 의 ${reason}: ${file}`);
  }
  return { file, store };
}

/** 모든 base 의 저장된 기록에서 merge 가 끝나지 않은 PR 번호. 다시 계산하지 않고 읽기만 한다. 기록을 읽지 못하면 SchedulerError 다. */
export function mergesInFlight(root) {
  const dir = path.dirname(storePath(root, ''));
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
  return files.flatMap((name) => {
    let base;
    try {
      base = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))?.baseBranch;
    } catch {
      base = null;
    }
    if (typeof base !== 'string' || storeFileName(base) !== name) throw new SchedulerError('SCHEDULER_CORRUPT', path.join(dir, name));
    return Object.values(loadStore(root, base).store.entries)
      .filter((entry) => [...DISPATCHED, 'merging', 'verifying', 'recovery-required'].includes(entry.status))
      .map((entry) => entry.prNumber);
  });
}

function saveStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify(store, null, 1)}\n`);
}

function withStore(root, base, fn) {
  return withLocks([{ scope: 'repository' }], () => {
    const { file, store } = loadStore(root, base);
    const result = fn(store);
    saveStore(file, store);
    return result;
  }, { cwd: root, operation: 'issue-merge schedule', timeoutMs: LOCK_WAIT_MS });
}

/* ------------------------------------------------------------------ 전이 */

function move(entry, status, reason = null) {
  if (entry.status === status) return;
  if (!TRANSITIONS[entry.status].includes(status)) {
    throw new SchedulerError('SCHEDULER_INVALID_TRANSITION', `PR #${entry.prNumber} ${entry.status} -> ${status}`);
  }
  entry.status = status;
  // claim 은 넘긴 상태 안에서만 유지된다. 거기서 벗어나면(취소·복구·재시도·완료) 표시도 사라진다.
  if (![...DISPATCHED, 'merging'].includes(status)) entry.claimed = false;
  entry.history = [...entry.history, { status, at: new Date().toISOString(), reason }].slice(-HISTORY_LIMIT);
}

/** 진행 중이던 항목을 다시 판정 대상으로 돌린다. 상한을 넘으면 failed 다. */
function retry(entry, code) {
  entry.retryCount += 1;
  entry.lastError = code;
  if (entry.retryCount > MAX_RETRIES) move(entry, 'failed', `${code}: 재시도 ${MAX_RETRIES}회 초과`);
  else move(entry, 'discovered', `${code}: 재시도 ${entry.retryCount}/${MAX_RETRIES}`);
}

function newEntry(store, row) {
  return {
    schedulerEntryId: `${store.repositoryId}:${store.baseBranch}:${row.pr}`,
    prNumber: row.pr,
    issueId: row.issue,
    branch: row.branch,
    baseBranch: store.baseBranch,
    expectedHeadSha: row.head,
    dependencyIds: [],
    status: 'discovered',
    verdict: null,
    reasons: [],
    holdReason: null,
    retryCount: 0,
    lastError: null,
    operationId: null,
    settledOperations: [],
    approvalReference: null,
    history: [{ status: 'discovered', at: new Date().toISOString(), reason: null }],
  };
}

/* ------------------------------------------------------------ 실행 상태 파생 */

const latest = (ops, key) => ops.filter((op) => op.idempotencyKey === key).at(-1) ?? null;

/**
 * 이 PR 의 merge 뒤에 시작한 issue-close 작업. 키가 이슈 번호뿐이라 이슈를 다시 열고 새 PR 을 merge 하면
 * 지난 회차의 close 가 남아 있다. 이 PR 의 merge 작업(head 무관)보다 늦게 시작한 것만 본다.
 * merge 작업이 없으면(GitHub 에서 직접 merge) 어느 close 가 이번 것인지 모르므로 실제 이슈 상태만 믿는다.
 * close 명령도 이 구간으로 통합 검증 실패를 판정한다(integrationFailure).
 * 기준은 그 PR 의 가장 이른 merge 작업이다(상태 무관). PR 은 한 번만 merge 되므로 그 뒤 기록은 모두 이번 회차다.
 * 이미 merge 된 PR 에 merge 를 다시 돌려 생긴 기록이 기준을 뒤로 밀면 그 사이에 남긴 통합 검증 실패가 구간 밖으로 빠진다.
 */
function closeAfterMerge(ops, pr, issue) {
  const merge = ops.find((op) => op.idempotencyKey?.startsWith(`pr-merge:${pr}:`));
  if (!merge) return null;
  return ops.filter((op) => op.idempotencyKey === `issue-close:${issue}` && op.startedAt >= merge.startedAt).at(-1) ?? null;
}

const integrationFailed = (op) => op?.status === 'recovery-required' && op.errorCode === 'INTEGRATION_FAILED';

/**
 * 이번 회차에 남은 통합 검증 실패 기록. 없으면 null.
 * 기준 merge 기록을 찾지 못하면(Journal 정리 등) 회차를 가를 수 없으므로 막는 쪽으로 판정한다.
 * 이 이슈의 마지막 close 기록이 실패면 그 실패를 유효로 본다.
 */
export function integrationFailure(ops, pr, issue) {
  const anchored = ops.some((op) => op.idempotencyKey?.startsWith(`pr-merge:${pr}:`));
  const op = anchored ? closeAfterMerge(ops, pr, issue) : ops.filter((o) => o.idempotencyKey === `issue-close:${issue}`).at(-1);
  return integrationFailed(op) ? op : null;
}

const closeOperation = (ctx, entry) => closeAfterMerge(ctx.ops, entry.prNumber, entry.issueId);

/** 그 이슈 lock 을 지금 누가 쥐고 있는지. 쥔 프로세스가 죽었으면 lock 을 회수하고 false 다. */
function executorAlive(root, issueId) {
  try {
    withLocks([{ scope: 'issue', id: issueId }], () => {}, { cwd: root, operation: 'issue-merge schedule probe', timeoutMs: 300 });
    return false;
  } catch (error) {
    if (error instanceof LockError && ['LOCK_TIMEOUT', 'LOCK_OWNER_UNKNOWN'].includes(error.code)) return true;
    throw error;
  }
}

/**
 * Journal 의 pr-merge 작업으로 실행 상태를 정한다. 다룰 작업이 없으면 false 를 돌려준다.
 * 끊긴 작업은 원격 PR 을 조회해 merge 됐으면 verifying, 열려 있으면 재시도, 닫혔으면 cancelled 로 보낸다.
 */
function deriveMerge(ctx, entry) {
  const op = latest(ctx.ops, `pr-merge:${entry.prNumber}:${entry.expectedHeadSha}`);
  if (!op || entry.settledOperations.includes(op.operationId)) return false;
  entry.operationId = op.operationId;
  if (['requested', 'prepared', 'running'].includes(op.status) && executorAlive(ctx.root, entry.issueId)) {
    move(entry, 'merging', `journal ${op.status}`);
    return true;
  }
  if (op.status === 'completed') {
    move(entry, 'verifying', 'journal completed');
    return true;
  }
  const live = readPr(ctx.root, entry.prNumber);
  if (!live) {
    ctx.errors.push({ pr: entry.prNumber, code: 'PR_STATE_UNAVAILABLE', detail: `journal ${op.status} 를 이어갈 PR 상태를 조회하지 못함` });
    return true;
  }
  if (['recovery-required', 'compensating'].includes(op.status)) {
    // Journal 은 복구를 기다려도 원격에서 merge 가 끝났으면 원격을 따른다(ADR-014).
    if (live.state === 'MERGED') move(entry, 'verifying', `journal ${op.status}, 원격 MERGED`);
    else move(entry, 'recovery-required', op.errorCode);
    return true;
  }
  const code = op.status === 'failed' ? (op.errorCode ?? 'MERGE_FAILED') : 'MERGE_INTERRUPTED';
  if (live.state === 'OPEN' && entry.claimed) {
    // 넘긴 항목은 merge tab 이 다시 승인받아 이어가거나 release 로 돌려준다. sync 가 claim 을 풀지 않는다.
    // 이 작업은 release 가 정산하므로 여기서는 세지 않는다.
    entry.lastError = code;
    if (entry.status === 'merging') move(entry, 'awaiting-approval', `${code}: merge tab 이 이어가거나 release 한다`);
    return true;
  }
  entry.settledOperations = [...entry.settledOperations, op.operationId].slice(-HISTORY_LIMIT);
  if (live.state === 'MERGED') move(entry, 'verifying', `journal ${op.status}, 원격 MERGED`);
  else if (live.state === 'CLOSED') move(entry, 'cancelled', `journal ${op.status}, 원격 CLOSED`);
  else retry(entry, code);
  return true;
}

export function hasCloseStatus(issue) {
  if (!Array.isArray(issue?.labels)) return false;
  const statuses = issue.labels.map((label) => label?.name ?? label).filter(isStatusLabel);
  return statuses.length === 1 && statuses[0] === 'status:close';
}

/** merge 된 PR 의 이슈 close 를 확인한다. close 가 끊겼으면 이어서 할 명령을 resume 에 남긴다. */
function deriveVerify(ctx, entry) {
  const op = closeOperation(ctx, entry);
  // 통합 검증 실패 기록은 이슈가 자동으로 닫혀 있어도 완료로 보지 않는다.
  const failure = integrationFailure(ctx.ops, entry.prNumber, entry.issueId);
  if (failure) {
    entry.operationId = failure.operationId;
    move(entry, 'recovery-required', failure.errorCode);
    return;
  }
  // 원격에서 닫혔어도 미확인 라벨이나 코멘트 등 close 의 복구가 끝났다는 뜻은 아니다.
  if (op && ['recovery-required', 'compensating'].includes(op.status)) {
    entry.operationId = op.operationId;
    move(entry, 'recovery-required', op.errorCode);
    return;
  }
  const state = ctx.issueStates.get(entry.issueId);
  let statusMismatch = false;
  if (state === 'CLOSED') {
    const tracker = createTracker(ctx.root);
    const skipped = op?.status === 'completed' && op.observedState?.statusSkipped === true;
    // GitHub 자동 종료는 진행 라벨을 바꾸지 않는다. 이번 회차의 --no-status 만 예외다.
    if (tracker.provider === 'github' && !skipped) {
      const { issue } = tracker.issueLookup(entry.issueId);
      if (issue?.state !== 'CLOSED' || !Array.isArray(issue.labels)) {
        ctx.errors.push({ pr: entry.prNumber, issue: entry.issueId, code: 'ISSUE_STATE_UNAVAILABLE', detail: '이슈 종료 상태와 라벨을 확인하지 못함' });
        return;
      }
      statusMismatch = !hasCloseStatus(issue);
    }
    if (!statusMismatch) return move(entry, 'completed', op?.status === 'completed' ? 'issue-close completed' : '이슈 CLOSED');
  } else if (op?.status === 'completed') {
    // 사용자가 다시 연 이슈일 수도 있다. 이전 완료 기록만으로 완료 처리하거나 자동으로 닫지 않는다.
    entry.operationId = op.operationId;
    move(entry, 'recovery-required', state === 'OPEN' ? '종료 기록과 달리 이슈가 열려 있음' : '이슈 종료 여부를 확인하지 못함');
    return;
  }
  if (op && ['requested', 'prepared', 'running'].includes(op.status) && executorAlive(ctx.root, entry.issueId)) return;
  const reason = op ? `issue-close ${op.status}` : 'merge 뒤 close 전';
  ctx.resume.push({ pr: entry.prNumber, issue: entry.issueId, next: `issue-merge close --issue ${entry.issueId}`, reason: statusMismatch ? '상태 라벨 불일치' : reason });
}

const UNFINISHED = ['requested', 'prepared', 'running', 'interrupted'];

/**
 * 완료된 항목에 남은 끝나지 않은 pr-merge·이번 회차 issue-close 기록을 닫는다. 죽은 실행이 남긴 기록이라
 * 닫지 않으면 doctor 가 끝난 merge 를 계속 복구 대기로 보고한다. 이슈 lock 을 쥔 실행이 있으면 건드리지 않는다.
 * 시작하지 못한 기록은 cancelled 다. 시작한 merge 는 원격 merge 가 결과이므로 completed(RECONCILED) 다.
 * 시작한 close 는 코멘트를 달았는지 모르므로 failed(INTERRUPTED) 로 둔다. completed 로 두면 close 재실행이
 * 이미 닫은 것으로 보고 코멘트를 건너뛴다. close 는 이 표식을 보고 원격 코멘트를 확인한 뒤 이어 단다.
 */
function settleInterrupted(ctx, entry) {
  const merge = ctx.ops.find((op) => op.idempotencyKey?.startsWith(`pr-merge:${entry.prNumber}:`));
  const stale = ctx.ops.filter((op) => UNFINISHED.includes(op.status)
    && (op.idempotencyKey?.startsWith(`pr-merge:${entry.prNumber}:`)
      || (merge && op.idempotencyKey === `issue-close:${entry.issueId}` && op.startedAt >= merge.startedAt)));
  if (!stale.length || executorAlive(ctx.root, entry.issueId)) return;
  for (const op of stale) {
    const started = ['running', 'interrupted'].includes(op.status);
    const close = op.operationType === 'issue-close';
    const [status, errorCode] = !started ? ['cancelled', 'RECONCILED'] : close ? ['failed', 'INTERRUPTED'] : ['completed', 'RECONCILED'];
    try {
      transition(op, status, { errorCode, recoveryAction: `scheduler: PR #${entry.prNumber} 완료 확인` });
    } catch (error) {
      // 조회한 뒤 그 실행이 스스로 끝냈다. 디스크의 기록이 정본이다.
      if (!(error instanceof JournalError) || error.code !== 'JOURNAL_INVALID_TRANSITION') throw error;
    }
  }
}

/* ------------------------------------------------------------------ sync */

/** MERGE 후보의 선행 이슈(본문 ∪ Blocked by). 같은 묶음의 MERGE 후보는 순서로 풀리므로 막지 않는다. */
function dependencies(root, issues) {
  if (!issues.length) return { order: [], blockedBy: new Map(), predecessors: new Map(), waitingOn: new Map(), unknown: [] };
  const graph = dependencyGraph(createTracker(root), issues);
  const analysis = analyzeDependencies(graph, issues);
  const blockedBy = new Map();
  // merge 순서는 선행(본문 ∪ Blocked by)만 본다. Parent·sub-issue 사유는 착수 게이트의 것이라 merge 를 막지 않는다.
  for (const { number, waitingOn, external = [] } of analysis.blocked) {
    const outside = waitingOn.filter((p) => !issues.includes(p));
    const why = [
      ...(outside.length ? [`선행 이슈 미완료: ${outside.map((p) => `#${p}(${graph.get(p)?.status ?? 'unknown'})`).join(' ')}`] : []),
      ...(external.length ? [`다른 저장소 선행 미완료: ${external.join(' ')}`] : []),
    ];
    if (why.length) blockedBy.set(number, why.join(' / '));
  }
  for (const cycle of analysis.cycles) for (const n of cycle) blockedBy.set(n, `선행 이슈 순환: ${cycle.map((p) => `#${p}`).join(' ')}`);
  for (const n of issues) if (graph.get(n)?.status !== 'open') blockedBy.set(n, `이슈 조회 결과 ${graph.get(n)?.status ?? 'unknown'}`);
  const order = (analysis.order ?? [...issues].sort((a, b) => a - b)).filter((n) => issues.includes(n));
  return {
    order,
    blockedBy,
    predecessors: new Map(issues.map((n) => [n, graph.get(n)?.predecessors ?? []])),
    waitingOn: new Map(analysis.blocked.map(({ number, waitingOn }) => [number, waitingOn])),
    unknown: analysis.unknown,
  };
}

function classify(ctx, entry, row) {
  entry.verdict = row.verdict;
  entry.reasons = row.reasons;
  if (row.verdict === 'EXCLUDE') return move(entry, 'cancelled', row.reasons.join(' / '));
  if (entry.holdReason) return move(entry, 'waiting', `보류: ${entry.holdReason}`);
  if (row.verdict === 'HOLD') return move(entry, 'waiting', row.reasons.join(' / '));
  const blocked = ctx.deps.blockedBy.get(entry.issueId);
  if (blocked) return move(entry, 'blocked', blocked);
  return move(entry, 'ready');
}

/**
 * 열린 PR 하나를 재조정한다. 새 commit 이면 대기 중 항목은 처음부터 다시 판정하고 보류·재시도를 지운다.
 * 넘긴(dispatched) 항목은 head 만 바꾼다. 새 head 의 재승인은 merge tab 의 issue-merge 가 받는다.
 * 어느 쪽이든 승인 참조는 새 head 로 다시 찾으므로 이전 head 의 승인은 쓰이지 않는다.
 */
function reconcileOpen(ctx, entry, row) {
  entry.branch = row.branch;
  // 이전 head 의 merge 작업부터 정리한다. 끊긴 merge 가 끝나야 새 head 로 넘어갈 수 있다.
  let derived = deriveMerge(ctx, entry);
  if (row.head !== entry.expectedHeadSha && !['merging', 'verifying', 'completed'].includes(entry.status)) {
    const reason = `새 commit ${String(entry.expectedHeadSha).slice(0, 7)} -> ${row.head.slice(0, 7)}: 재평가`;
    Object.assign(entry, { expectedHeadSha: row.head, holdReason: null, operationId: null });
    if ([...QUEUED, 'failed', 'cancelled', 'recovery-required'].includes(entry.status)) {
      Object.assign(entry, { retryCount: 0, lastError: null });
      move(entry, 'discovered', reason);
    } else {
      entry.history = [...entry.history, { status: entry.status, at: new Date().toISOString(), reason }].slice(-HISTORY_LIMIT);
    }
    derived = deriveMerge(ctx, entry);
  }
  if (derived && entry.status !== 'discovered') return;
  if (entry.status === 'cancelled') {
    if (row.verdict === 'EXCLUDE') return;
    move(entry, 'discovered', '다시 후보가 됨');
  }
  if (!QUEUED.includes(entry.status)) {
    entry.verdict = row.verdict;
    entry.reasons = row.reasons;
    return;
  }
  classify(ctx, entry, row);
}

function reconcileGone(ctx, entry) {
  if (['completed', 'cancelled'].includes(entry.status)) return;
  const close = closeOperation(ctx, entry);
  if (entry.status === 'recovery-required' && ['recovery-required', 'compensating'].includes(close?.status)) return;
  if (entry.status === 'recovery-required' && integrationFailure(ctx.ops, entry.prNumber, entry.issueId)) return;
  if (deriveMerge(ctx, entry) && entry.status !== 'verifying') return;
  if (entry.status !== 'verifying') {
    const live = readPr(ctx.root, entry.prNumber);
    if (!live) {
      ctx.errors.push({ pr: entry.prNumber, code: 'PR_STATE_UNAVAILABLE', detail: '열린 PR 목록에서 빠진 PR 의 상태를 조회하지 못함' });
      return;
    }
    if (live.state === 'CLOSED') return move(entry, 'cancelled', '원격 CLOSED');
    if (live.state !== 'MERGED') return;
    move(entry, 'verifying', '원격 MERGED');
  }
  deriveVerify(ctx, entry);
}

function approvalReference(root, entry) {
  const found = findApproval(root, 'pr-merge', (t) => (t.pr === entry.prNumber && t.expectedHeadSha === entry.expectedHeadSha) || 'other');
  return found.record?.approvalId ?? null;
}

const summary = (e) => ({
  pr: e.prNumber, issue: e.issueId, status: e.status, verdict: e.verdict, reasons: e.reasons, holdReason: e.holdReason,
  expectedHeadSha: e.expectedHeadSha, dependencyIds: e.dependencyIds, retryCount: e.retryCount, lastError: e.lastError,
  operationId: e.operationId, approvalReference: e.approvalReference, statusReason: e.history.at(-1)?.reason ?? null,
});

/**
 * 같은 묶음의 선행 이슈가 ready 가 아니면(보류·blocked·넘김) 후행도 ready 로 두지 않는다.
 * 묶음 밖 선행은 dependencies() 가 이미 막았다. 막힘이 번지므로 바뀌지 않을 때까지 돈다.
 */
function blockOnPredecessors(entries, deps) {
  const byIssue = new Map(entries.map((e) => [e.issueId, e]));
  for (let changed = true; changed;) {
    changed = false;
    for (const entry of entries) {
      if (entry.status !== 'ready') continue;
      const stuck = (deps.waitingOn.get(entry.issueId) ?? []).filter((p) => byIssue.has(p) && byIssue.get(p).status !== 'ready');
      if (!stuck.length) continue;
      move(entry, 'blocked', `선행 이슈 미완료: ${stuck.map((p) => `#${p}(${byIssue.get(p).status})`).join(' ')}`);
      changed = true;
    }
  }
}

/**
 * 외부 조회는 lock 밖에서 한다. 그 사이 다른 실행이 더 새 조회로 저장한 항목(observedAt)은 이 실행의
 * 낡은 조회로 다시 판정하지 않는다. 새 head 를 되돌리거나 보류를 지우지 않게 한다. 다른 항목은 그대로 진행한다.
 */
export function syncSchedule(root, opts) {
  const { base, live = [], owned = [], merging = false, claim = false, skill = '/issue-merge' } = opts;
  let repo = null;
  if (claim && opts['review-id']) {
    const result = spawnSync('gh', ['api', 'repos/{owner}/{repo}'], { cwd: root, encoding: 'utf8', timeout: 30000 });
    try { if (result.status === 0) repo = JSON.parse(result.stdout).full_name ?? null; } catch {}
  }
  const snapshotAt = new Date().toISOString();
  const classified = classifyCandidates(root, opts);
  // 다른 오케스트레이터가 맡은 PR 은 이 실행이 등록·취소·dispatch 하지 않는다.
  const prRows = classified.rows.filter((r) => r.kind === 'pr' && (r.issue === null || owned.includes(r.issue)));
  const deps = dependencies(root, prRows.filter((r) => r.verdict === 'MERGE').map((r) => r.issue));
  const journal = listOperations(root);
  const ops = journal.filter((x) => x.record).map((x) => x.record);

  return withStore(root, base, (store) => {
    const fresh = (entry) => !(entry.observedAt > snapshotAt);
    const ctx = { root, ops, deps, errors: [], resume: [], issueStates: classified.issueStates };
    // 선행 이슈 조회 실패는 blocked 로 막는 것과 별개로 오류다. "후보 없음" 으로 끝나지 않게 한다(T59).
    for (const n of deps.unknown) ctx.errors.push({ pr: null, issue: n, code: 'ISSUE_STATE_UNAVAILABLE', detail: `선행 이슈 #${n} 를 조회하지 못함` });
    for (const bad of journal.filter((x) => x.error)) ctx.errors.push({ pr: null, code: bad.error, detail: `Journal 파일을 읽지 못함: ${bad.file}` });
    const open = new Set(classified.rows.filter((r) => r.kind === 'pr').map((r) => String(r.pr)));
    for (const row of prRows) {
      let entry = store.entries[row.pr];
      if (!entry) {
        if (row.verdict === 'EXCLUDE') continue;
        entry = newEntry(store, row);
        store.entries[row.pr] = entry;
      }
      if (!fresh(entry)) continue;
      entry.dependencyIds = deps.predecessors.get(entry.issueId) ?? entry.dependencyIds;
      reconcileOpen(ctx, entry, row);
      entry.observedAt = snapshotAt;
    }
    for (const [pr, entry] of Object.entries(store.entries)) {
      if (open.has(pr) || !owned.includes(entry.issueId) || !fresh(entry)) continue;
      reconcileGone(ctx, entry);
      if (entry.status === 'completed') settleInterrupted(ctx, entry);
      entry.observedAt = snapshotAt;
    }
    blockOnPredecessors(Object.values(store.entries).filter((e) => owned.includes(e.issueId)), deps);
    for (const entry of Object.values(store.entries).filter((e) => owned.includes(e.issueId))) {
      entry.approvalReference = ['completed', 'cancelled'].includes(entry.status) ? entry.approvalReference : approvalReference(root, entry);
      entry.updatedAt = new Date().toISOString();
    }

    const entries = Object.values(store.entries).filter((e) => owned.includes(e.issueId));
    const readyIssues = deps.order.filter((n) => entries.some((e) => e.issueId === n && e.status === 'ready'));
    const inFlight = entries.filter((e) => [...DISPATCHED, 'merging'].includes(e.status));
    let plan = mergeAction(readyIssues, { live, merging, skill });
    if (inFlight.length && plan.action !== 'wait') {
      plan = { ...plan, action: 'wait', action_reason: `이미 merge 단계에 있는 항목이 있다: ${inFlight.map((e) => `#${e.issueId}`).join(' ')}` };
    }
    const claimed = [];
    // 조회하지 못한 PR 이 있으면 merge 상태를 모르는 채 넘기지 않는다.
    if (ctx.errors.length && plan.action === 'merge') plan = { ...plan, action: 'wait', action_reason: '조회 실패가 있어 넘기지 않는다(errors 참고)' };
    if (claim && plan.action === 'merge') {
      for (const n of readyIssues) {
        const entry = entries.find((e) => e.issueId === n && e.status === 'ready');
        move(entry, 'analyzing', 'claim');
        entry.claimed = true;
        claimed.push(n);
      }
    }
    return {
      base,
      ...(claim ? { repo, reviewOwned: owned, correlationId: opts['review-id'] ?? null } : {}),
      store: storePath(root, base),
      rows: classified.rows,
      overlap: classified.overlap,
      entries: entries.map(summary),
      ...plan,
      claimed,
      resume: ctx.resume,
      errors: ctx.errors,
    };
  });
}

/* ------------------------------------------------------------- hold·mark */

function entryFor(store, pr) {
  const entry = store.entries[Number(pr)];
  if (!entry) throw new SchedulerError('SCHEDULER_ENTRY_NOT_FOUND', `PR #${pr} 는 이 base 의 scheduler 에 없다`);
  return entry;
}

/** 사유가 풀렸다는 근거(새 commit)가 오기 전까지 MERGE 판정이어도 보류한다. */
export function holdEntry(root, { base, pr, reason, clear }) {
  if (!clear && !reason) throw new SchedulerError('USAGE', '--reason <사유> 또는 --clear 가 필요하다.');
  return withStore(root, base, (store) => {
    const entry = entryFor(store, pr);
    if (!QUEUED.includes(entry.status)) throw new SchedulerError('SCHEDULER_INVALID_TRANSITION', `PR #${pr} 가 ${entry.status} 라 보류를 바꾸지 않는다`);
    entry.holdReason = clear ? null : reason;
    move(entry, clear ? 'discovered' : 'waiting', clear ? '보류 해제' : `보류: ${reason}`);
    return summary(entry);
  });
}

export function markEntry(root, { base, pr, status }) {
  if (!MARKABLE.includes(status)) throw new SchedulerError('USAGE', `--status 는 ${MARKABLE.join(' | ')} 중 하나여야 한다: ${status ?? '(없음)'}`);
  return withStore(root, base, (store) => {
    const entry = entryFor(store, pr);
    move(entry, status, 'mark');
    return summary(entry);
  });
}

/** merge tab 이 merge 없이 끝났을 때 넘긴 항목을 되돌린다. 재시도 횟수에 들어간다. */
export function releaseEntries(root, { base, pr, owned = [] }) {
  if (!pr && !owned.length) throw new SchedulerError('USAGE', '--pr <n> 또는 --owned <N>... 가 필요하다. 다른 오케스트레이터가 넘긴 항목은 되돌리지 않는다.');
  return withStore(root, base, (store) => {
    const claimed = (e) => DISPATCHED.includes(e.status) || (e.status === 'merging' && e.claimed);
    const picked = pr ? [entryFor(store, pr)] : Object.values(store.entries).filter((e) => claimed(e) && owned.includes(e.issueId));
    // merge 실행 프로세스가 아직 살아 있으면 되돌리지 않는다. busy 로 알려 잠시 뒤 다시 release 하게 한다.
    const busy = picked.filter((e) => e.status === 'merging' && executorAlive(root, e.issueId));
    const targets = picked.filter((e) => !busy.includes(e));
    for (const entry of targets) {
      if (!claimed(entry)) throw new SchedulerError('SCHEDULER_INVALID_TRANSITION', `PR #${entry.prNumber} 가 ${entry.status} 라 release 하지 않는다`);
      // merge tab 이 남긴 같은 head 의 실패 작업은 이 release 로 셌다. 다음 sync 가 다시 세지 않는다.
      // 실행 중으로 남았지만 실행 프로세스가 죽은 작업도 같다. 원격 merge 여부는 다음 sync 가 원격에서 다시 본다.
      const done = listOperations(root).map((x) => x.record)
        .filter((op) => op?.idempotencyKey === `pr-merge:${entry.prNumber}:${entry.expectedHeadSha}`)
        .filter((op) => ['failed', 'interrupted', 'cancelled', 'compensated'].includes(op.status)
          || (['requested', 'prepared', 'running'].includes(op.status) && !executorAlive(root, entry.issueId)))
        .map((op) => op.operationId);
      entry.settledOperations = [...new Set([...entry.settledOperations, ...done])].slice(-HISTORY_LIMIT);
      retry(entry, 'DISPATCH_RELEASED');
    }
    return { released: targets.map(summary), busy: busy.map(summary) };
  });
}

const SCHEDULE_OPTIONS = {
  sync: ['base', 'live', 'owned', 'merging', 'claim', 'review-id'],
  hold: ['base', 'pr', 'reason', 'clear'],
  mark: ['base', 'pr', 'status'],
  release: ['base', 'pr', 'owned'],
};

export function cmdSchedule(root, argv) {
  const sub = ['hold', 'mark', 'release'].includes(argv[0]) ? argv[0] : 'sync';
  const args = parseCandidateArgs(sub === 'sync' ? argv : argv.slice(1), sub === 'sync' ? 'schedule' : `schedule ${sub}`, SCHEDULE_OPTIONS[sub]);
  if (!args.base) throw new SchedulerError('USAGE', '--base <branch> 가 필요하다.');
  if (args['review-id'] && (!args.claim || !/^[A-Za-z0-9_-]{8,128}$/.test(args['review-id']))) throw new SchedulerError('USAGE', '--review-id 는 --claim 과 함께 8~128자 영숫자, - 또는 _ 를 받는다.');
  if ((sub === 'hold' || sub === 'mark') && !args.pr) throw new SchedulerError('USAGE', '--pr <n> 가 필요하다.');
  if (args.pr !== undefined && !(/^\d+$/.test(args.pr) && Number(args.pr) > 0 && Number.isSafeInteger(Number(args.pr)))) {
    throw new SchedulerError('USAGE', `PR 번호가 아니다: ${args.pr} (--pr 는 1 이상의 숫자만 받는다)`);
  }
  let result;
  if (sub === 'hold') result = holdEntry(root, args);
  else if (sub === 'mark') result = markEntry(root, args);
  else if (sub === 'release') result = releaseEntries(root, args);
  else result = syncSchedule(root, { ...args, skill: process.env.ORCH === 'codex' ? '$issue-merge' : '/issue-merge' });
  console.log(JSON.stringify(result, null, 1));
  if (result.errors?.length) process.exitCode = 2;
}
