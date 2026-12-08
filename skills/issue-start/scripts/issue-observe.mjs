/**
 * issue-observe.mjs — 작업·워크트리·lock·scheduler·agent 상태 조회와 doctor (#217, 설계 21장·23.6·25장).
 *
 *   operations   끝나지 않은 Journal 작업과 복구 안내
 *   worktrees    워크트리의 이슈·브랜치·경로·dirty 와 붙은 agent
 *   locks        lock 파일과 소유자 상태(살아 있음 · 회수 가능 · 확인 불가)
 *   queue        merge scheduler 에 저장된 항목
 *   agents       herdr agent 와 이슈·워크트리 대응
 *   doctor       위 전부와 환경·라벨 state 불일치를 25장 오류 구조로 종합
 *   overview     이슈 묶음의 의존 그래프와 이슈별 워크트리·agent·작업·review·증거·PR·CI·scheduler, Journal 흐름 통계 (#223)
 *
 * 읽기 전용이다. Journal·lock·scheduler 파일, 실제 Git 상태, herdr agent 목록에서 매번 계산하고 아무것도 쓰지 않는다.
 * git 은 --no-optional-locks 로 불러 index 갱신도 하지 않는다. 별도 이벤트 저장소·telemetry 는 없다.
 * 결과는 실행 승인의 근거가 아니다. 실행 명령은 실제 상태를 다시 보고 스스로 판정한다.
 * JSON 구조는 references/observe.md 가 정본이고 issue-observe.test.mjs 가 대조한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { launchKey, OPERATION_TYPE as AGENT_LAUNCH } from './issue-agent-launch.mjs';
import {
  analyzeDependencies, dependencyGraph, git, inferIssue, LEGACY_SETTINGS_PATH, projectSettingsPath, run, SETTINGS_PATH,
  unknownOptionReason,
} from './issue-common.mjs';
import { checkJournalWritable, listOperations, TRANSITIONS } from './issue-journal.mjs';
import { inspectLocks, readWorktreeList, repoIdentity, repositoryId, worktreeId } from './issue-lock.mjs';
import { reconcileWorktreeCreate, worktreeDirty } from './issue-recovery.mjs';
import { redact } from './issue-redact.mjs';
import { entryProblem, storeProblem } from './issue-scheduler-store.mjs';
import { checkSettings, readSettingsFile, settingsFileExists } from './issue-settings.mjs';
import { createTracker, resolveProviderConfig } from './issue-tracker.mjs';
import { parseWorktreeList } from './worktree-provider.mjs';

export const SCHEMA = 'samsara-observe/v1';
export const COMMANDS = ['operations', 'worktrees', 'locks', 'queue', 'agents', 'doctor', 'overview'];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const START = path.join(HERE, 'issue-start.mjs');
const MERGE = path.resolve(HERE, '..', '..', 'issue-merge', 'scripts', 'issue-merge.mjs');
const LIVE_OWNER = ['alive', 'child-alive'];
const CLOSED_LABEL = 'status:close';
const TRACKER_LIMIT = 200;
const PR_LIMIT = 200;

/* ------------------------------------------------------------------ 수집 */

/** 안전하지 않은 lock 경로는 건너뛰고 ctx.unsafeLocks 에 모은다. doctor 는 진단으로 내고, 다른 조회는 safeLocks 로 멈춘다. */
function collectLocks(ctx, { checkWritable = false } = {}) {
  if (ctx.locks) return ctx.locks;
  const unsafe = [];
  ctx.locks = inspectLocks({ cwd: ctx.root, home: ctx.home, checkWritable, onUnsafe: (error, scope) => unsafe.push({ error, scope }) }).map((lock) => ({
    ...lock,
    ageMs: lock.acquiredAt ? Math.max(0, ctx.now - Date.parse(lock.acquiredAt)) : null,
  }));
  ctx.unsafeLocks = unsafe;
  return ctx.locks;
}

function safeLocks(ctx) {
  const locks = collectLocks(ctx);
  if (ctx.unsafeLocks.length > 0) throw ctx.unsafeLocks[0].error;
  return locks;
}

function collectWorktrees(ctx) {
  if (ctx.worktrees) return ctx.worktrees;
  const listed = readWorktreeList(ctx.root, ['-z']);
  if (listed.code !== 0) throw new ObserveError('INVALID_REPOSITORY', `git worktree list 실패: ${listed.err || listed.out}`);
  ctx.worktrees = parseWorktreeList(listed.out).map((entry, index) => ({
    path: entry.path,
    branch: entry.branch,
    head: entry.head,
    issueId: entry.branch && inferIssue(entry.branch) ? Number(inferIssue(entry.branch)) : null,
    main: index === 0,
    prunable: entry.prunable,
    bare: entry.bare,
  }));
  return ctx.worktrees;
}

function collectAgents(ctx) {
  if (ctx.agents) return ctx.agents;
  const r = run('herdr', ['agent', 'list']);
  let list = null;
  if (r.code === 0) {
    try {
      list = JSON.parse(r.out)?.result?.agents;
    } catch {
      list = null;
    }
  }
  if (!Array.isArray(list)) {
    ctx.agents = {
      available: false,
      error: r.code === 0 ? 'herdr agent list 출력이 JSON 이 아니다' : redact(r.err || r.out || 'herdr 를 실행하지 못했다'),
      agents: [],
      everyone: [],
    };
    return ctx.agents;
  }
  const inside = (dir, wt) => dir === worktreeId(wt.path) || dir.startsWith(`${worktreeId(wt.path)}${path.sep}`);
  const all = collectWorktrees(ctx);
  const worktrees = all.filter((wt) => wt.issueId !== null && !wt.main);
  const everyone = list.map((a) => {
    const dirs = [a.cwd, a.foreground_cwd].filter(Boolean).map((dir) => worktreeId(dir));
    // 이슈 번호는 저장소마다 따로다. 다른 저장소에서 도는 agent 는 이 저장소의 어느 이슈에도 붙지 않는다.
    const inRepo = dirs.some((dir) => all.some((wt) => inside(dir, wt)));
    const { role, issueIds } = roleOf(a.name);
    const here = inRepo ? worktrees.find((wt) => dirs.some((dir) => inside(dir, wt))) : null;
    const ids = inRepo ? [...new Set([...issueIds, ...(here ? [here.issueId] : [])])] : [];
    const worktree = here ?? worktrees.find((wt) => ids.includes(wt.issueId)) ?? null;
    return {
      inRepo,
      agent: {
        name: a.name ?? null,
        paneId: a.pane_id ?? null,
        tabId: a.tab_id ?? null,
        status: a.agent_status ?? null,
        cwd: a.foreground_cwd ?? a.cwd ?? null,
        role,
        issueIds: ids,
        worktreePath: worktree?.path ?? null,
      },
    };
  });
  // herdr 의 agent 이름은 서버 전체에서 하나다. 같은 이름 충돌은 다른 저장소의 agent 까지 본다.
  ctx.agents = {
    available: true,
    error: null,
    agents: everyone.filter((x) => x.inRepo).map((x) => x.agent),
    everyone: everyone.map((x) => x.agent),
  };
  return ctx.agents;
}

/** herdr-orch 의 agent 이름 규칙: 착수 tab `issue-<N>`, 통합 tab `merge-<N>-<M>...`. */
export function roleOf(name) {
  const start = /^issue-(\d+)$/.exec(name ?? '');
  if (start) return { role: 'start', issueIds: [Number(start[1])] };
  const merge = /^merge-(\d+(?:-\d+)*)$/.exec(name ?? '');
  if (merge) return { role: 'merge', issueIds: merge[1].split('-').map(Number) };
  return { role: 'other', issueIds: [] };
}

/**
 * name 이라는 agent 를 새로 띄우면 겹치는 agent. 같은 이름이거나, 같은 이슈에 같은 역할로 붙은 agent 다.
 * 착수 역할은 그 이슈 워크트리 안에서 도는 이름 없는 agent 와도 겹친다. 통합 tab 은 착수 tab 과 겹치지 않는다.
 */
export function conflictingAgents(agents, name) {
  const want = roleOf(name);
  const sameRole = (a) => (want.role === 'merge' ? a.role === 'merge' : a.role !== 'merge');
  return agents.filter((a) => a.name === name
    || (want.issueIds.some((id) => a.issueIds.includes(id)) && sameRole(a)));
}

function collectQueue(ctx) {
  if (ctx.queue) return ctx.queue;
  const common = repoIdentity(ctx.root);
  const dir = path.join(common, 'samsara', 'scheduler');
  const repoId = repositoryId(common);
  const queues = [];
  const unreadable = [];
  ctx.schedulerHistory = [];
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : [];
  for (const name of names) {
    let store;
    try {
      store = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      unreadable.push({ file: name, error: 'SCHEDULER_CORRUPT' });
      continue;
    }
    const problem = storeProblem(store, { fileName: name, repositoryId: repoId });
    if (problem) {
      unreadable.push({ file: name, error: problem.code });
      continue;
    }
    const valid = Object.entries(store.entries).filter(([key, e]) => !entryProblem(key, e)).map(([, e]) => e);
    if (valid.length !== Object.keys(store.entries).length) unreadable.push({ file: name, error: 'SCHEDULER_CORRUPT' });
    const histories = new Map(valid.map((e) => [e, e.history.filter((h) => typeof h?.at === 'string' && typeof h.status === 'string')]));
    for (const e of valid) {
      ctx.schedulerHistory.push({ baseBranch: store.baseBranch ?? null, issueId: e.issueId ?? null, status: e.status, history: histories.get(e) });
    }
    queues.push({
      baseBranch: store.baseBranch ?? null,
      file: name,
      entries: valid.sort((a, b) => a.prNumber - b.prNumber).map((e) => ({
        prNumber: e.prNumber,
        issueId: e.issueId ?? null,
        branch: e.branch ?? null,
        status: e.status,
        claimed: Boolean(e.claimed),
        verdict: e.verdict ?? null,
        reasons: redact(e.reasons ?? []),
        holdReason: redact(e.holdReason ?? null),
        retryCount: e.retryCount ?? 0,
        lastError: redact(e.lastError ?? null),
        updatedAt: histories.get(e).at(-1)?.at ?? null,
      })),
    });
  }
  ctx.queue = { queues, unreadable };
  return ctx.queue;
}

/**
 * 끝나지 않은 Journal 작업. active 는 그 이슈 lock 을 살아 있는 프로세스가 쥐고 있다는 뜻이다(작업이 실제로 도는 중).
 * 멈춘 워크트리 생성은 issue-recovery 의 처리기로 실제 상태를 분류한다. 분류는 관측만 하고 Journal 을 쓰지 않는다.
 */
function collectOperations(ctx) {
  if (ctx.operations) return ctx.operations;
  const held = collectLocks(ctx).filter((l) => l.kind === 'lock' && LIVE_OWNER.includes(l.ownerState));
  const heldIssues = new Set(held.filter((l) => l.scope === 'issue').map((l) => String(l.id)));
  const heldWorktrees = new Set(held.filter((l) => l.scope === 'worktree').map((l) => l.id));
  const heldLaunches = new Set(held.filter((l) => l.scope === 'agent').map((l) => launchKey(l.id)));
  const operations = [];
  const unreadable = [];
  for (const item of listOperations(ctx.root)) {
    if (item.error) {
      unreadable.push({ file: item.file, error: item.error });
      continue;
    }
    const op = item.record;
    if (TRANSITIONS[op.status].length === 0) continue;
    // 실행 경계는 이슈 lock 이나(이슈를 모르면) 워크트리 lock 을 쥔다. agent 띄우기는 그 이름의 agent lock 이다.
    // 다른 명령이 같은 lock 을 쥐어도 active 로 보인다.
    const active = (op.issueId !== null && heldIssues.has(String(op.issueId)))
      || (op.worktreePath !== null && heldWorktrees.has(worktreeId(op.worktreePath)))
      || (op.operationType === AGENT_LAUNCH && heldLaunches.has(op.idempotencyKey));
    const recovery = !active && op.operationType === 'worktree-create'
      ? reconcileWorktreeCreate(ctx.root, op, { pendingMetadata: (target) => ctx.pendingMetadata(op, target) })
      : null;
    operations.push({
      operationId: op.operationId,
      operationType: op.operationType,
      issueId: op.issueId === null ? null : Number(op.issueId),
      branch: op.branch,
      worktreePath: op.worktreePath,
      status: op.status,
      startedAt: op.startedAt,
      updatedAt: op.updatedAt,
      errorCode: op.errorCode,
      active,
      recovery: recovery && {
        classification: recovery.classification,
        action: recovery.action,
        retryable: recovery.retryable,
        requiresApproval: recovery.requiresApproval,
        reasons: recovery.reasons,
        observed: recovery.observed,
      },
      suggestedAction: active ? null : suggestRecovery(ctx, op),
    });
  }
  ctx.operations = { operations, unreadable };
  return ctx.operations;
}

/** 작업 종류마다 재조정을 맡은 명령. 실행은 그 명령이 실제 상태와 승인을 다시 보고 정한다. */
/** 안내 명령을 그대로 붙여 넣어도 되게 공백·특수문자가 든 인자를 감싼다. */
const sh = (value) => (/^[\w@%+=:,./-]+$/.test(String(value)) ? String(value) : `'${String(value).replaceAll("'", "'\\''")}'`);

const RECOVERY = {
  'worktree-create': (op) => `node ${sh(START)} worktree ${op.issueId} --branch ${sh(op.branch)} --path ${sh(op.worktreePath)} --dry-run`
    + ' 로 분류를 확인한 뒤, 남은 단계를 이으려면 --dry-run 대신 --recover, 직접 확인한 기록을 닫으려면'
    + ` --dismiss ${op.operationId} 를 붙여 실행한다`,
  'pr-merge': (op, base) => `node ${sh(MERGE)} schedule --base ${sh(base)} 가 Journal 과 원격 PR 상태로 이 merge 를 재조정한다`,
  'issue-close': (op, base) => `node ${sh(MERGE)} schedule --base ${sh(base)} 가 이슈 상태로 재조정한다. 이슈가 열려 있으면 issue-merge close --issue ${op.issueId} 를 승인 뒤 다시 실행한다`,
  'worktree-cleanup': (op) => {
    const cmd = `node ${sh(MERGE)} cleanup --worktree ${sh(op.worktreePath)}${op.branch ? ` --branch ${sh(op.branch)}` : ''}`;
    return `워크트리가 남아 있으면 ${cmd} --dry-run 으로 확인한다. 이미 제거됐다면 남은 브랜치 정리를 확인하고 승인 뒤 ${cmd} --recover 를 실행한다`;
  },
  [AGENT_LAUNCH]: (op) => {
    const name = op.idempotencyKey.slice(AGENT_LAUNCH.length + 1);
    return `herdr agent list 로 ${sh(name)} 이 떠 있는지 확인한다. 떠 있으면 띄우기는 끝난 것이고, 없으면 그 tab 을 닫고 띄운 명령(start-tab.sh, watchdog)을 다시 실행한다`;
  },
  'conflict-push': (op) => `git -C ${sh(op.worktreePath)} status -sb 와 git ls-remote origin ${sh(op.branch)} 로 해소 커밋이 원격에 올라갔는지 확인한다`,
};

function suggestRecovery(ctx, op) {
  const guide = RECOVERY[op.operationType];
  if (!guide) return `Journal 기록 ${op.operationId} 를 열어 실제 상태와 대조한다`;
  const pr = /^pr-merge:(\d+):/.exec(op.idempotencyKey ?? '')?.[1];
  const entry = collectQueue(ctx).queues.find((q) => q.entries.some((e) => String(e.prNumber) === pr || String(e.issueId) === String(op.issueId)));
  return guide(op, entry?.baseBranch ?? '<base>');
}

/* ------------------------------------------------------------------ doctor */

export class ObserveError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 25장 오류 구조. */
function finding(severity, code, message, fields = {}) {
  return {
    severity,
    code,
    message,
    operationId: fields.operationId ?? null,
    observedState: fields.observedState ?? null,
    expectedState: fields.expectedState ?? null,
    retryable: fields.retryable ?? false,
    recoveryRequired: fields.recoveryRequired ?? false,
    suggestedAction: fields.suggestedAction ?? null,
  };
}

function lockLabel(lock) {
  return `${lock.scope ?? '?'}${lock.id ? ` ${lock.id}` : ''} (${path.basename(lock.path)})`;
}

/**
 * 사용자·저장소 설정 파일을 다른 명령이 읽는 그대로 읽어 본다. 손상·읽기 실패와 스키마 위반을 낸다.
 * legacy 사용자 설정은 옮기지 않고 그 자리에서 읽는다. 옮기는 일은 다음 issue-* 실행이 한다.
 */
function settingsFindings(ctx) {
  const probe = fs.existsSync(SETTINGS_PATH) ? false : legacyProbe();
  const legacy = probe === true;
  const user = legacy ? LEGACY_SETTINGS_PATH : SETTINGS_PATH;
  const findings = probe instanceof Error ? [unreadableFinding(probe, LEGACY_SETTINGS_PATH)] : legacy ? [finding('warn', 'SETTINGS_MIGRATION_PENDING', `이전 필요: legacy 설정 ${LEGACY_SETTINGS_PATH} 를 아직 ${SETTINGS_PATH} 로 옮기지 않았다`, {
    observedState: { file: LEGACY_SETTINGS_PATH }, expectedState: { file: SETTINGS_PATH },
    suggestedAction: '트래커를 쓰는 issue-* 명령(예: issue-start fetch, issue-merge inventory)이 한 번 옮긴다. doctor 는 설정 파일을 쓰지 않는다',
  })] : [];
  for (const file of [user, projectSettingsPath(ctx.root)]) {
    let settings;
    try {
      settings = readSettingsFile(file);
    } catch (error) {
      if (error?.name !== 'SettingsError') throw error;
      findings.push(unreadableFinding(error, file));
      continue;
    }
    for (const e of checkSettings(settings).errors) {
      findings.push(finding('error', e.code, `${file} — ${e.path}: ${redact(e.message)}`, {
        observedState: { file, path: e.path }, suggestedAction: `${file} 의 ${e.path} 를 고치거나 지운다. 그때까지 이 값은 쓰이지 않거나 명령을 멈춘다`,
      }));
    }
  }
  return findings;
}

/** legacy 사용자 설정이 있으면 true, 없으면 false, 권한·링크 루프로 확인할 수 없으면 그 SettingsError. */
function legacyProbe() {
  try {
    return settingsFileExists(LEGACY_SETTINGS_PATH);
  } catch (error) {
    if (error?.name !== 'SettingsError') throw error;
    return error;
  }
}

function unreadableFinding(error, file) {
  return finding('error', error.code, redact(`${error.file} — ${error.detail}`), {
    observedState: { file }, suggestedAction: `${error.suggestedAction ?? `${file} 를 고치거나 지운 뒤 다시 실행한다`}. 이 파일을 읽는 명령은 모두 멈춘다`,
  });
}

function doctor(ctx, opts) {
  const checks = [];
  const findings = [];
  const check = (name, status, detail) => checks.push({ name, status, detail });

  const major = Number(process.versions.node.split('.')[0]);
  check('node', major >= 18 ? 'ok' : 'error', `node ${process.versions.node}`);
  const gitVersion = git(['--version']);
  check('git', gitVersion.code === 0 ? 'ok' : 'error', redact(gitVersion.out || gitVersion.err));
  check('repository', 'ok', repoIdentity(ctx.root));

  const settings = settingsFindings(ctx);
  findings.push(...settings);
  check('settings', settings.some((f) => f.severity === 'error') ? 'error' : settings.length > 0 ? 'warn' : 'ok',
    `설정 파일 ${settings.length > 0 ? `문제 ${settings.length}개` : '정상'}`);

  // 쓰기 권한은 doctor 만 본다. 조회 명령은 lock 을 만들지 않으므로 읽을 수 있으면 읽는다.
  const locks = collectLocks(ctx, { checkWritable: true });
  for (const { error, scope } of ctx.unsafeLocks) {
    const label = { symlink: 'symlink 라 읽지 않은 lock 파일', file: '읽지 못한 lock 파일' }[error.scope] ?? '검사하지 못한 lock 폴더';
    // 진행 중 판정에 쓰는 이슈·워크트리·agent lock 은 저장소 범위에만 있다.
    const caveat = scope === 'repository' ? ' — 진행 중인 작업도 중단된 것으로 보일 수 있다' : '';
    findings.push(finding('error', error.code, `${label}: ${error.path} (${error.why})${caveat}`, {
      observedState: { scope, path: error.path },
      suggestedAction: error.suggestedAction,
    }));
  }

  let operations = [];
  let unreadable = [];
  let journalError = null;
  try {
    ({ operations, unreadable } = collectOperations(ctx));
    checkJournalWritable(ctx.root);
  } catch (error) {
    if (error?.name !== 'JournalError') throw error;
    journalError = error;
    findings.push(finding('error', error.code, `Journal 폴더를 쓰거나 읽을 수 없다: ${redact(error.detail)}`, {
      suggestedAction: `${error.suggestedAction ?? '폴더를 확인한 뒤 다시 실행한다'}. 그때까지 Journal 을 쓰는 명령은 멈춘다`,
    }));
  }
  for (const item of unreadable) {
    findings.push(finding('error', item.error, `Journal 파일을 읽지 못했다: ${item.file}`, {
      suggestedAction: '파일을 직접 열어 확인한다. 재조정은 이 파일을 건너뛴다',
    }));
  }
  for (const op of operations) {
    const label = `${op.operationType} #${op.issueId ?? '-'} (${op.status})`;
    if (op.active) {
      findings.push(finding('info', 'OPERATION_RUNNING', `진행 중: ${label}`, { operationId: op.operationId }));
      continue;
    }
    findings.push(finding('error', 'RECOVERY_REQUIRED', `중단된 작업: ${label}${op.recovery ? ` — ${op.recovery.classification}` : ''}`, {
      operationId: op.operationId,
      observedState: op.recovery?.observed ?? null,
      expectedState: Object.fromEntries(Object.entries({ branch: op.branch, worktreePath: op.worktreePath, status: 'completed' })
        .filter(([, value]) => value !== null)),
      retryable: op.recovery?.retryable ?? false,
      recoveryRequired: true,
      suggestedAction: op.suggestedAction,
    }));
  }
  check('journal', journalError || unreadable.length > 0 ? 'error' : operations.some((op) => !op.active) ? 'warn' : 'ok',
    `끝나지 않은 작업 ${operations.length}개, 읽지 못한 파일 ${unreadable.length}개`);

  for (const lock of locks) {
    const owner = lock.pid ? `pid ${lock.pid} @ ${lock.host}${lock.operation ? `, ${lock.operation}` : ''}` : '소유자 기록 없음';
    const observedState = { ownerState: lock.ownerState, kind: lock.kind, path: lock.path, ageMs: lock.ageMs };
    // pending 은 lock 을 기다리는 프로세스가 미리 써 둔 소유자 기록이다. lock 을 쥔 것도, 획득을 막는 것도 아니다.
    if (lock.kind === 'pending' && !lock.reclaimable) {
      findings.push(finding('info', 'LOCK_WAITING', `lock 대기 기록: ${lockLabel(lock)} — ${owner}${lock.ownerState === 'unknown' ? ' (소유자 확인 불가, 쓰는 중일 수 있다)' : ''}`, { observedState }));
    } else if (LIVE_OWNER.includes(lock.ownerState)) {
      findings.push(finding('info', 'LOCK_HELD', `사용 중인 lock: ${lockLabel(lock)} — ${owner}`, { observedState }));
    } else if (lock.reclaimable) {
      findings.push(finding('warn', 'LOCK_STALE', `소유자가 끝난 lock: ${lockLabel(lock)} — ${owner}`, {
        observedState, retryable: true, suggestedAction: '다음에 같은 lock 을 잡는 명령이 자동으로 회수한다. 지우지 않아도 된다',
      }));
    } else {
      findings.push(finding('error', 'LOCK_OWNER_UNKNOWN', `소유자를 확인할 수 없는 lock: ${lockLabel(lock)} — ${owner}`, {
        observedState, suggestedAction: `소유 프로세스가 끝났는지 직접 확인한 뒤 ${lock.path} 를 지운다`,
      }));
    }
  }
  const unsafe = ctx.unsafeLocks.length;
  check('locks', unsafe > 0 || locks.some((l) => l.ownerState === 'unknown' && l.kind !== 'pending') ? 'error' : locks.some((l) => l.reclaimable) ? 'warn' : 'ok',
    `lock 파일 ${locks.length}개${unsafe > 0 ? `, 읽지 못한 lock 경로 ${unsafe}개(LOCK_UNSAFE_PATH)` : ''}`);

  const worktrees = collectWorktrees(ctx);
  for (const wt of worktrees.filter((w) => w.prunable)) {
    findings.push(finding('warn', 'WORKTREE_MISSING', `등록됐지만 폴더가 없는 워크트리: ${wt.path} (${wt.branch ?? 'detached'})`, {
      observedState: { path: wt.path, prunable: true },
      suggestedAction: 'git worktree prune --dry-run 으로 확인한 뒤 git worktree prune 으로 등록을 정리한다',
    }));
  }
  check('worktrees', worktrees.some((w) => w.prunable) ? 'warn' : 'ok', `워크트리 ${worktrees.length}개`);

  const queue = collectQueue(ctx);
  for (const item of queue.unreadable) {
    findings.push(finding('error', item.error, `scheduler 파일을 읽지 못했다: ${item.file}`, {
      suggestedAction: 'issue-merge schedule 은 이 파일이 있는 base 에서 멈춘다. 파일을 확인하고 고치거나 지운다',
    }));
  }
  for (const q of queue.queues) {
    for (const e of q.entries.filter((x) => x.status === 'recovery-required')) {
      findings.push(finding('error', 'RECOVERY_REQUIRED', `scheduler PR #${e.prNumber} (#${e.issueId}) 이 복구 대기다`, {
        observedState: { status: e.status, lastError: e.lastError }, recoveryRequired: true,
        suggestedAction: `node ${sh(MERGE)} schedule --base ${sh(q.baseBranch)} 로 원격 상태와 재조정한다`,
      }));
    }
    for (const e of q.entries.filter((x) => x.status === 'failed')) {
      findings.push(finding('warn', 'SCHEDULER_FAILED', `scheduler PR #${e.prNumber} (#${e.issueId}) 이 재시도 상한을 넘었다(${e.lastError ?? '-'})`, {
        observedState: { status: e.status, retryCount: e.retryCount },
        suggestedAction: '원인을 고친 새 commit 을 올리면 다시 판정된다',
      }));
    }
  }
  check('queue', queue.unreadable.length > 0 ? 'error' : 'ok', `scheduler ${queue.queues.length}개, 읽지 못한 파일 ${queue.unreadable.length}개`);

  const agents = collectAgents(ctx);
  if (!agents.available) check('agents', 'skipped', agents.error);
  else {
    const starts = new Map();
    for (const a of agents.agents.filter((x) => x.role !== 'merge')) {
      for (const id of a.issueIds) starts.set(id, [...(starts.get(id) ?? []), a.name ?? a.paneId]);
    }
    for (const [id, names] of starts) {
      if (names.length < 2) continue;
      findings.push(finding('error', 'OWNERSHIP_MISMATCH', `이슈 #${id} 에 착수 agent 가 ${names.length}개 붙어 있다: ${names.join(', ')}`, {
        observedState: { issueId: id, agents: names }, expectedState: { agents: 1 },
        suggestedAction: '하나만 남기고 나머지 tab 을 닫는다',
      }));
    }
    check('agents', 'ok', `herdr agent ${agents.agents.length}개`);
  }

  if (opts.offline) check('tracker', 'skipped', '--offline');
  else {
    let issues;
    let settingsError = null;
    try {
      issues = createTracker(ctx.root, { persist: false }).issueList({ state: 'open', limit: TRACKER_LIMIT, fields: 'number,title,labels' });
    } catch (error) {
      if (error?.name !== 'SettingsError') throw error;
      settingsError = error;
    }
    if (settingsError) check('tracker', 'skipped', `설정 파일 문제로 트래커를 정하지 못했다: ${redact(settingsError.message)}`);
    else if (!issues) {
      check('tracker', 'unknown', '열린 이슈를 조회하지 못했다');
      findings.push(finding('warn', 'REMOTE_STATE_UNKNOWN', '라벨·state 불일치를 확인하지 못했다(열린 이슈 조회 실패)', {
        retryable: true, suggestedAction: '트래커 인증과 네트워크를 확인한 뒤 다시 실행하거나 --offline 으로 건너뛴다',
      }));
    } else {
      for (const issue of issues.filter((i) => (i.labels ?? []).some((l) => l.name === CLOSED_LABEL))) {
        findings.push(finding('error', 'LABEL_STATE_MISMATCH', `${issue.key ?? `#${issue.number}`} 은 열려 있는데 ${CLOSED_LABEL} 라벨이 붙어 있다`, {
          observedState: { state: 'OPEN', label: CLOSED_LABEL }, expectedState: { state: 'CLOSED' }, recoveryRequired: true,
          suggestedAction: `통합 검증이 끝난 이슈면 issue-merge close --issue ${issue.number} 를 승인 뒤 다시 실행하고, 아니면 상태 라벨을 실제 진행에 맞춘다`,
        }));
      }
      check('tracker', 'ok', `열린 이슈 ${issues.length}개${issues.length >= TRACKER_LIMIT ? ` (상한 ${TRACKER_LIMIT}개까지만 봤다)` : ''}`);
    }
  }

  return { ok: !findings.some((f) => f.severity === 'error'), checks, findings };
}

/* ------------------------------------------------------------------ overview */

const BLOCKING_SEVERITY = ['critical', 'high'];
const CI_FAIL = ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const CI_PASS = ['SUCCESS', 'SKIPPED', 'NEUTRAL'];
const SCHEDULER_QUEUED = ['discovered', 'waiting', 'blocked', 'ready'];

/** PR 은 저장소 전체를 한 번만 읽는다. 실패하면 null 이고 이슈별 PR 은 unknown 이 된다. */
function collectPulls(ctx, opts) {
  if (ctx.pulls !== undefined) return ctx.pulls;
  ctx.pulls = null;
  if (opts.offline) return ctx.pulls;
  const repo = resolveProviderConfig(undefined, { root: ctx.root, persist: false }).github.repo;
  const args = ['pr', 'list', '--state', 'all', '--limit', String(PR_LIMIT), '--json', 'number,state,url,isDraft,headRefName,statusCheckRollup'];
  const r = run('gh', repo ? [...args, '--repo', repo] : args, { cwd: ctx.root });
  if (r.code !== 0) return ctx.pulls;
  try {
    const list = JSON.parse(r.out);
    if (Array.isArray(list)) ctx.pulls = list;
  } catch {
    ctx.pulls = null;
  }
  return ctx.pulls;
}

function ciSummary(rollup) {
  if (!Array.isArray(rollup)) return 'unknown';
  if (rollup.length === 0) return 'none';
  const states = rollup.map((c) => String(c?.conclusion || c?.state || '').toUpperCase());
  if (states.some((s) => CI_FAIL.includes(s))) return 'fail';
  return states.every((s) => CI_PASS.includes(s)) ? 'pass' : 'pending';
}

/** 목록이 상한까지 찼는데 이 이슈의 PR 이 없으면, 상한 밖에 있을 수 있어 없다고 하지 않고 unknown 이다. */
function pullFor(pulls, number) {
  const unknown = { number: null, state: 'unknown', url: null, isDraft: null, ci: 'unknown' };
  if (pulls === null) return unknown;
  const mine = pulls.filter((p) => Number(inferIssue(p.headRefName)) === number);
  const pr = mine.find((p) => p.state === 'OPEN') ?? mine[0];
  if (!pr) return pulls.length >= PR_LIMIT ? unknown : null;
  return { number: pr.number, state: pr.state, url: pr.url ?? null, isDraft: Boolean(pr.isDraft), ci: ciSummary(pr.statusCheckRollup) };
}

/** `.issue/<n>/evidence/` 의 review·증거. 이슈 워크트리를 먼저 보고, 없으면 증거가 미러된 주 체크아웃을 본다. */
function evidenceFor(dirs, number) {
  for (const { location, dir } of dirs) {
    const evidence = path.join(dir, '.issue', String(number), 'evidence');
    if (!fs.existsSync(evidence)) continue;
    const count = (sub) => {
      try {
        return fs.readdirSync(path.join(evidence, sub)).length;
      } catch {
        return 0;
      }
    };
    let review = null;
    const file = path.join(evidence, 'review.json');
    if (fs.existsSync(file)) {
      try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        review = {
          status: typeof record.status === 'string' ? record.status : 'unknown',
          blocking: Array.isArray(record.findings)
            ? record.findings.filter((f) => BLOCKING_SEVERITY.includes(String(f?.severity).toLowerCase())).length
            : null,
          reviewedSha: typeof record.reviewedSha === 'string' ? record.reviewedSha : null,
        };
      } catch {
        review = { status: 'unknown', blocking: null, reviewedSha: null };
      }
    }
    return {
      review,
      evidence: { location, before: count('before'), after: count('after'), comment: fs.existsSync(path.join(evidence, 'comment.md')) },
    };
  }
  return { review: null, evidence: null };
}

function spread(values) {
  const sorted = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { count: 0, medianMs: null, maxMs: null };
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return { count: sorted.length, medianMs: median, maxMs: sorted.at(-1) };
}

const span = (from, to) => Date.parse(to) - Date.parse(from);

/**
 * 묶음 이슈의 Journal 작업과 scheduler 이력에서 계산한 흐름 통계.
 * 소요는 시작부터 completed 까지, 착수 대기는 시작부터 처음 running 까지다.
 * merge 대기는 scheduler 항목의 가장 이른 이력부터 처음 dispatch 될 때까지다. 이력은 항목마다 최근 20개만 남아서 하한값이다.
 */
function flowStats(ctx, numbers) {
  const set = new Set(numbers);
  const records = listOperations(ctx.root).filter((item) => item.record && set.has(Number(item.record.issueId))).map((item) => item.record);
  const types = [...new Set(records.map((op) => op.operationType))].sort();
  const operations = types.map((operationType) => {
    const ops = records.filter((op) => op.operationType === operationType);
    const done = ops.filter((op) => op.status === 'completed');
    return {
      operationType,
      total: ops.length,
      completed: done.length,
      unfinished: ops.filter((op) => TRANSITIONS[op.status].length > 0).length,
      durationMs: spread(done.map((op) => span(op.startedAt, op.completedAt))),
      startWaitMs: spread(ops.map((op) => {
        const running = op.history?.find((h) => h.status === 'running');
        return running ? span(op.startedAt, running.at) : NaN;
      })),
    };
  });

  collectQueue(ctx);
  const entries = ctx.schedulerHistory.filter((e) => set.has(Number(e.issueId)));
  const waits = [];
  let waitingNow = 0;
  const holds = new Map();
  for (const e of entries) {
    const first = e.history[0];
    const dispatched = e.history.find((h) => !SCHEDULER_QUEUED.includes(h.status));
    if (first && dispatched) waits.push(span(first.at, dispatched.at));
    if (SCHEDULER_QUEUED.includes(e.status)) waitingNow += 1;
    const reasons = new Set(e.history.filter((h) => h.status === 'waiting' && h.reason)
      .flatMap((h) => String(h.reason).split(' / ')).map((r) => redact(r.trim())).filter(Boolean));
    for (const reason of reasons) holds.set(reason, (holds.get(reason) ?? 0) + 1);
  }
  return {
    operations,
    merge: {
      entries: entries.length,
      waitingNow,
      waitMs: spread(waits),
      holdReasons: [...holds].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    },
  };
}

const mermaidId = (n) => `i${n}`;

function mermaid(nodes, edges) {
  const lines = ['flowchart LR'];
  for (const node of nodes) lines.push(`  ${mermaidId(node.number)}["#${node.number} ${node.tracker}"]:::${node.tracker.replace(/[^a-z]/g, '')}`);
  for (const { from, to } of edges) lines.push(`  ${mermaidId(from)} --> ${mermaidId(to)}`);
  lines.push('  classDef done fill:#d3f9d8,stroke:#2b8a3e', '  classDef open fill:#fff3bf,stroke:#e67700',
    '  classDef unknown fill:#f1f3f5,stroke:#868e96,stroke-dasharray:3', '  classDef missing fill:#ffe3e3,stroke:#c92a2a',
    '  classDef notissue fill:#ffe3e3,stroke:#c92a2a');
  return lines.join('\n');
}

/**
 * 이슈 묶음 하나의 통합 조회. roots 에서 `## 선행 이슈` 를 따라 닿는 이슈를 모두 본다.
 * 원격(트래커·PR) 조회가 실패하면 그 값만 unknown 이고 나머지 로컬 상태는 그대로 낸다.
 */
function overview(ctx, opts) {
  const roots = opts.issues;
  const lookups = new Map();
  const base = opts.offline
    ? { issueLookup: () => ({ error: '--offline' }), issueRelations: () => ({ error: '--offline' }) }
    : createTracker(ctx.root, { persist: false });
  const tracker = {
    provider: base.provider,
    issueLookup(n) {
      const found = base.issueLookup(n);
      lookups.set(Number(n), found.issue ?? null);
      return found;
    },
    // 착수 게이트와 같은 판정이 되게 관계(Blocked by·Parent·sub-issue)도 넘긴다(#471).
    issueRelations: (n) => base.issueRelations(n),
  };
  const graph = dependencyGraph(tracker, roots);
  const deps = analyzeDependencies(graph, roots);
  const numbers = deps.order ?? [...graph.keys()].sort((a, b) => a - b);
  const edges = numbers.flatMap((n) => graph.get(n).predecessors.map((from) => ({ from, to: n })));

  const worktrees = collectWorktrees(ctx);
  const main = worktrees.find((wt) => wt.main);
  const agents = collectAgents(ctx);
  safeLocks(ctx);
  const { operations } = collectOperations(ctx);
  const { queues, unreadable: schedulerUnreadable } = collectQueue(ctx);
  const pulls = collectPulls(ctx, opts);
  const blocked = new Map(deps.blocked.map((b) => [b.number, b.waitingOn]));

  const issues = numbers.map((number) => {
    const node = graph.get(number);
    const issue = lookups.get(number);
    const own = worktrees.filter((wt) => wt.issueId === number && !wt.main);
    const dirs = [...own.filter((wt) => !wt.prunable).map((wt) => ({ location: 'worktree', dir: wt.path })),
      ...(main ? [{ location: 'main', dir: main.path }] : [])];
    const label = (issue?.labels ?? []).map((l) => l?.name ?? l).find((name) => /^status:/.test(name));
    return {
      number,
      title: issue?.title ?? null,
      root: roots.includes(number),
      tracker: node.status,
      statusLabel: label ?? null,
      predecessors: node.predecessors,
      waitingOn: blocked.get(number) ?? [],
      worktrees: own.map((wt) => ({ path: wt.path, branch: wt.branch, dirty: wt.prunable || wt.bare ? null : worktreeDirty(wt.path) })),
      agents: agents.agents.filter((a) => a.issueIds.includes(number))
        .map((a) => ({ name: a.name, status: a.status, role: a.role })),
      operations: operations.filter((op) => op.issueId === number)
        .map((op) => ({ operationId: op.operationId, operationType: op.operationType, status: op.status, active: op.active })),
      ...evidenceFor(dirs, number),
      pr: pullFor(pulls, number),
      scheduler: queues.flatMap((q) => q.entries.filter((e) => Number(e.issueId) === number)
        .map((e) => ({ baseBranch: q.baseBranch, prNumber: e.prNumber, status: e.status, verdict: e.verdict, holdReason: e.holdReason }))),
    };
  });

  const sources = {
    tracker: opts.offline ? 'skipped' : deps.unknown.length ? 'unknown' : 'ok',
    pulls: opts.offline ? 'skipped' : pulls === null ? 'unknown' : 'ok',
    agents: agents.available ? 'ok' : 'unknown',
  };
  return {
    roots,
    sources,
    dependencies: {
      edges,
      cycles: deps.cycles,
      missing: deps.missing,
      notIssue: deps.notIssue,
      unknown: deps.unknown,
      ready: deps.ready,
      order: deps.order,
    },
    mermaid: mermaid(issues, edges),
    issues,
    schedulerUnreadable,
    flow: flowStats(ctx, numbers),
  };
}

/* ------------------------------------------------------------------ 조회 */

export function observe(command, ctx, opts = {}) {
  const base = { schema: SCHEMA, command };
  switch (command) {
    case 'operations':
      safeLocks(ctx);
      return { ...base, ...collectOperations(ctx) };
    case 'worktrees': {
      const agents = collectAgents(ctx).agents;
      return {
        ...base,
        worktrees: collectWorktrees(ctx).map(({ bare, ...wt }) => ({
          ...wt,
          dirty: wt.prunable || bare ? null : worktreeDirty(wt.path),
          agents: agents.filter((a) => a.worktreePath === wt.path).map((a) => a.name ?? a.paneId),
        })),
      };
    }
    case 'locks': return { ...base, locks: safeLocks(ctx) };
    case 'queue': return { ...base, ...collectQueue(ctx) };
    case 'agents': {
      const { available, error, agents, everyone } = collectAgents(ctx);
      let list = opts.for ? conflictingAgents(everyone, opts.for) : agents;
      if (opts.issue) list = list.filter((a) => a.issueIds.includes(Number(opts.issue)));
      return { ...base, available, error, agents: list };
    }
    case 'doctor': return { ...base, ...doctor(ctx, opts) };
    case 'overview': return { ...base, ...overview(ctx, opts) };
    default: throw new ObserveError('INVALID_REQUEST', `알 수 없는 조회: ${command}`);
  }
}

/* ------------------------------------------------------------------ 사람용 출력 */

const ago = (ms) => (ms === null ? '-' : ms < 60_000 ? `${Math.round(ms / 1000)}초` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}분` : `${Math.round(ms / 3_600_000)}시간`);
const OWNER_TEXT = { alive: '살아 있음', 'child-alive': '살아 있음(자식)', dead: '회수 가능', 'reused-pid': '회수 가능(PID 재사용)', unknown: '확인 불가' };
const SEVERITY_MARK = { error: '✗', warn: '!', info: '·' };

const TRACKER_MARK = { done: '✓', open: '●', missing: '?', 'not-issue': '?', unknown: '?' };
const SOURCE_TEXT = { ok: '확인', unknown: 'unknown(조회 실패)', skipped: '건너뜀' };

function renderOverview(result, say) {
  const { dependencies: deps, issues } = result;
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  const mark = (n) => `#${n}${TRACKER_MARK[byNumber.get(n)?.tracker] ?? '?'}`;
  say(`의존 그래프 (기준 ${result.roots.map((n) => `#${n}`).join(' ')})`);
  if (result.mermaidOnly) {
    for (const line of ['```mermaid', ...result.mermaid.split('\n'), '```']) say(line);
  } else {
    for (const i of issues) {
      const state = i.tracker !== 'open' ? i.tracker : i.waitingOn.length ? `막힘 ← ${i.waitingOn.map((n) => `#${n}`).join(' ')}` : '착수 가능';
      say(`  ${mark(i.number)} ${state}${i.predecessors.length ? `  선행 ${i.predecessors.map(mark).join(' ')}` : ''}`);
    }
  }
  for (const cycle of deps.cycles) say(`  ✗ 순환: ${cycle.map((n) => `#${n}`).join(' → ')}`);
  say();
  for (const i of issues) {
    say(`#${i.number} ${i.title ?? '(제목 모름)'}  ${i.tracker}${i.statusLabel ? ` · ${i.statusLabel}` : ''}`);
    for (const wt of i.worktrees) say(`  워크트리  ${wt.branch ?? 'detached'}  ${wt.dirty === null ? '상태 모름' : wt.dirty ? 'dirty' : 'clean'}  ${wt.path}`);
    for (const a of i.agents) say(`  agent     ${a.name ?? '-'}  ${a.status ?? '-'}  ${a.role}`);
    for (const op of i.operations) say(`  작업      ${op.active ? '진행 중' : '중단됨'}  ${op.operationType}  ${op.status}  ${op.operationId}`);
    if (i.review) say(`  review    ${i.review.status}  blocking ${i.review.blocking ?? '-'}  ${i.review.reviewedSha?.slice(0, 7) ?? '-'}`);
    if (i.evidence) say(`  증거      before ${i.evidence.before} · after ${i.evidence.after} · 코멘트 ${i.evidence.comment ? '있음' : '없음'} (${i.evidence.location === 'main' ? '주 체크아웃' : '워크트리'})`);
    if (i.pr) say(`  PR        ${i.pr.number ? `#${i.pr.number} ` : ''}${i.pr.state}${i.pr.isDraft ? ' draft' : ''}  CI ${i.pr.ci}`);
    for (const e of i.scheduler) say(`  scheduler base ${e.baseBranch}  PR #${e.prNumber}  ${e.status}  ${e.verdict ?? '-'}${e.holdReason ? `  보류: ${e.holdReason}` : ''}`);
  }
  for (const item of result.schedulerUnreadable) say(`✗ 읽지 못한 scheduler 파일 ${item.file} (${item.error}) — 이 파일의 항목은 위에 없다`);
  say();
  say('흐름 통계 (Journal·scheduler 이력)');
  const time = (s) => (s.count ? `중앙 ${ago(s.medianMs)} · 최대 ${ago(s.maxMs)}` : '-');
  if (result.flow.operations.length === 0) say('  Journal 기록 없음');
  for (const op of result.flow.operations) {
    say(`  ${op.operationType}  ${op.total}건 (완료 ${op.completed} · 미완 ${op.unfinished})  소요 ${time(op.durationMs)}  착수 대기 ${time(op.startWaitMs)}`);
  }
  const merge = result.flow.merge;
  say(`  merge 대기  항목 ${merge.entries}개 · 지금 대기 ${merge.waitingNow}개  ${time(merge.waitMs)}`);
  for (const h of merge.holdReasons) say(`    HOLD ${h.count}  ${h.reason}`);
  say();
  say(`원격 조회: 트래커 ${SOURCE_TEXT[result.sources.tracker]} · PR ${SOURCE_TEXT[result.sources.pulls]} · herdr ${SOURCE_TEXT[result.sources.agents]}`);
  say('이 결과는 실행 승인의 근거가 아니다. 실행 명령은 실제 상태를 다시 보고 판정한다.');
}

export function render(result) {
  const lines = [];
  const say = (line = '') => lines.push(line);
  switch (result.command) {
    case 'operations':
      if (result.operations.length === 0) say('끝나지 않은 작업이 없다.');
      for (const op of result.operations) {
        say(`${op.active ? '진행 중' : '중단됨'}  ${op.operationType} #${op.issueId ?? '-'}  ${op.status}  ${op.operationId}`);
        say(`  브랜치 ${op.branch ?? '-'}  경로 ${op.worktreePath ?? '-'}  갱신 ${op.updatedAt}${op.errorCode ? `  오류 ${op.errorCode}` : ''}`);
        if (op.recovery) {
          say(`  재조정 ${op.recovery.classification} (action=${op.recovery.action}, retryable=${op.recovery.retryable})`);
          for (const reason of op.recovery.reasons) say(`    · ${reason}`);
        }
        if (op.suggestedAction) say(`  복구: ${op.suggestedAction}`);
      }
      for (const item of result.unreadable) say(`✗ 읽지 못한 Journal 파일 ${item.file} (${item.error})`);
      break;
    case 'worktrees':
      for (const wt of result.worktrees) {
        const state = wt.prunable ? '폴더 없음' : wt.dirty === null ? '상태 모름' : wt.dirty ? 'dirty' : 'clean';
        say(`${wt.issueId ? `#${wt.issueId}` : wt.main ? '(main)' : '-'}  ${wt.branch ?? 'detached'}  ${state}  ${wt.path}${wt.agents.length ? `  agent ${wt.agents.join(', ')}` : ''}`);
      }
      break;
    case 'locks':
      if (result.locks.length === 0) say('남은 lock 이 없다.');
      for (const lock of result.locks) {
        const state = lock.kind === 'pending' && !lock.reclaimable ? '대기 중' : OWNER_TEXT[lock.ownerState];
        say(`${state}  ${lockLabel(lock)}  ${lock.kind}  ${lock.pid ? `pid ${lock.pid} @ ${lock.host}` : '기록 없음'}  ${ago(lock.ageMs)} 전  ${lock.operation ?? ''}`.trimEnd());
      }
      break;
    case 'queue':
      if (result.queues.length === 0 && result.unreadable.length === 0) say('scheduler 기록이 없다.');
      for (const q of result.queues) {
        say(`base ${q.baseBranch} (저장된 상태. 실행 상태는 issue-merge schedule 이 다시 계산한다)`);
        for (const e of q.entries) {
          say(`  PR #${e.prNumber} #${e.issueId ?? '-'}  ${e.status}${e.claimed ? ' (claimed)' : ''}  ${e.verdict ?? '-'}${e.holdReason ? `  보류: ${e.holdReason}` : ''}${e.lastError ? `  오류 ${e.lastError} (${e.retryCount}회)` : ''}`);
        }
      }
      for (const item of result.unreadable) say(`✗ 읽지 못한 scheduler 파일 ${item.file} (${item.error})`);
      break;
    case 'agents':
      if (!result.available) say(`herdr agent 를 조회하지 못했다: ${result.error}`);
      else if (result.agents.length === 0) say('붙은 agent 가 없다.');
      for (const a of result.agents) {
        say(`${a.name ?? '-'}  ${a.status ?? '-'}  ${a.role}  이슈 ${a.issueIds.map((id) => `#${id}`).join(' ') || '-'}  ${a.worktreePath ?? '-'}  pane ${a.paneId ?? '-'}`);
      }
      break;
    case 'overview':
      renderOverview(result, say);
      break;
    case 'doctor':
      for (const c of result.checks) say(`[${c.status}] ${c.name}: ${c.detail}`);
      say();
      if (result.findings.length === 0) say('발견된 문제가 없다.');
      for (const f of result.findings) {
        say(`${SEVERITY_MARK[f.severity]} ${f.code}  ${f.message}${f.operationId ? `  (${f.operationId})` : ''}`);
        if (f.suggestedAction) say(`    조치: ${f.suggestedAction}`);
      }
      say();
      say(result.ok ? '결과: 조치가 필요한 문제 없음' : '결과: 조치가 필요한 문제 있음');
      break;
    default:
  }
  return lines.join('\n');
}

const OBSERVE_USAGE = `사용법:
  node issue-start.mjs operations|worktrees|locks|queue [--json]
  node issue-start.mjs agents [--issue <n>] [--for <agent-name>] [--json]
  node issue-start.mjs doctor [--offline] [--json]
  node issue-start.mjs overview <issue-number>... [--offline] [--mermaid] [--json]`;

/** `59`·`#59` 처럼 1 이상의 안전 정수인 이슈 번호인지. 0 과 거대수는 gh 를 부르기 전에 거른다. */
const isIssueNumber = (value) => /^#?\d+$/.test(value ?? '') && Number(value.replace('#', '')) > 0 && Number.isSafeInteger(Number(value.replace('#', '')));

const OPTIONS = {
  operations: ['json'], worktrees: ['json'], locks: ['json'], queue: ['json'],
  agents: ['json', 'issue', 'for'], doctor: ['json', 'offline'], overview: ['json', 'offline', 'mermaid'],
};

/**
 * CLI 진입. 조회 실패도 25장 구조로 낸다. --json 이면 stdout 에 { schema, command, error } 를, 아니면 stderr 에 사람용 문장을 쓴다.
 * exit 0 조회 완료(문제가 있어도) · 1 조회 실패 · 2 잘못된 요청.
 */
export function runObserveCli(command, argv, ctx) {
  const opts = { json: argv.includes('--json'), offline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') continue;
    else if (arg === '--offline' && command === 'doctor') opts.offline = true;
    else if (arg === '--issue' && command === 'agents' && isIssueNumber(argv[i + 1])) opts.issue = argv[++i].replace('#', '');
    else if (arg === '--for' && command === 'agents' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.for = argv[++i];
    else if (arg === '--offline' && command === 'overview') opts.offline = true;
    else if (arg === '--mermaid' && command === 'overview') opts.mermaid = true;
    else if (command === 'overview' && isIssueNumber(arg)) opts.issues = [...new Set([...(opts.issues ?? []), Number(arg.replace('#', ''))])];
    else if (command === 'overview' && !arg.startsWith('-')) {
      return exitWith(opts, command, new ObserveError('INVALID_REQUEST', `이슈 번호가 아니다: ${arg} (overview <이슈 번호>...)`), 2);
    }
    else if (arg.startsWith('--') && !OPTIONS[command].includes(arg.slice(2))) {
      return exitWith(opts, command, new ObserveError('INVALID_REQUEST', unknownOptionReason(command, [arg.slice(2)], OPTIONS[command])), 2);
    }
    else if (arg.startsWith('--')) {
      return exitWith(opts, command, new ObserveError('INVALID_REQUEST', `${arg} 의 값이 올바르지 않다: ${argv[i + 1] ?? '(없음)'}`), 2);
    }
    else return exitWith(opts, command, new ObserveError('INVALID_REQUEST', `알 수 없는 인자: ${arg}`), 2);
  }
  if (command === 'overview' && !opts.issues?.length) {
    return exitWith(opts, command, new ObserveError('INVALID_REQUEST', 'overview <이슈 번호>... 가 필요하다'), 2);
  }
  let result;
  try {
    if (!ctx.root) throw new ObserveError('INVALID_REPOSITORY', 'git 저장소가 아니다. 저장소 안에서 실행한다');
    result = observe(command, { now: Date.now(), ...ctx }, opts);
  } catch (error) {
    return exitWith(opts, command, error, 1);
  }
  console.log(opts.json ? JSON.stringify(result, null, 2) : render({ ...result, mermaidOnly: opts.mermaid }));
  return 0;
}

function exitWith(opts, command, error, code) {
  const { severity, ...body } = finding('error', error.code ?? 'INTERNAL_ERROR', redact(error.message), {
    suggestedAction: code === 2 ? `references/observe.md 의 ${command} 옵션을 확인한다` : error.suggestedAction ?? null,
  });
  if (opts.json) console.log(JSON.stringify({ schema: SCHEMA, command, error: body }, null, 2));
  // Journal·lock·fs 오류의 메시지는 이미 코드로 시작한다.
  else console.error(`✗ ${body.message.startsWith(`${body.code}:`) ? body.message : `${body.code}: ${body.message}`}${code === 2 ? `\n\n${OBSERVE_USAGE}` : ''}`);
  process.exitCode = code;
  return code;
}
