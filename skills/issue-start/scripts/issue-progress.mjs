/**
 * issue-progress.mjs — 버전 배치나 이슈 목록의 진행 현황 한 장 (#622).
 *
 *   progress [<n>...] [--version <X.Y.Z>] [--json]
 *
 * 첫 줄은 닫힌 이슈 수 / 전체 수와 백분율이다. 백분율은 GitHub 의 닫힌 이슈 수로만 계산하고 단계별 예상치를 넣지 않는다.
 * 상태를 읽지 못한 이슈가 있으면 백분율을 내지 않고 `확인 못 함` 으로 센다.
 * 읽기 전용이다. 수집은 issue-observe.mjs 의 함수를 쓰고 아무것도 저장하지 않는다. 저장소 하나만 본다.
 * JSON 구조는 references/observe.md 가 정본이고 issue-progress.test.mjs 가 대조한다.
 */
import { analyzeDependencies, dependencyGraph, unknownOptionReason } from './issue-common.mjs';
import {
  collectAgents, collectOperations, collectQueue, exitWith, isIssueNumber, ObserveError, PR_LIMIT, pullFor, safeLocks, SCHEMA,
} from './issue-observe.mjs';
import { listOperations } from './issue-journal.mjs';
import { redact } from './issue-redact.mjs';
import { createTracker, gitHost, resolveProviderConfig } from './issue-tracker.mjs';

const LIST_LIMIT = 500;
const OPTIONS = ['json', 'version'];
const UNKNOWN = '확인 못 함';
const STAGE_TEXT = {
  'status:open': '착수 전', 'status:plan': '분석·계획', 'status:in-process': '구현', 'status:review': '리뷰·merge 대기', 'status:close': '닫기 대기',
};
const STARTED = ['status:plan', 'status:in-process', 'status:review', 'status:close'];
const AGENT_TEXT = { working: '작업 중', idle: '대기', done: '끝남', blocked: '질문 대기' };
/** 표의 줄 순서. 사용자가 답해야 할 것이 맨 위다. */
const STATES = { question: '답 필요', blocked: '막힘', unverified: UNKNOWN, active: '진행 중', waiting: '대기', done: '완료' };
const SOURCE_TEXT = { pulls: 'PR', agents: '담당 tab·질문', operations: '작업 기록', scheduler: 'merge 대기열' };

const PROGRESS_USAGE = `사용법:
  node issue-start.mjs progress <issue-number>... [--json]
  node issue-start.mjs progress --version <X.Y.Z> [<issue-number>...] [--json]`;

/** 라벨 version:<X.Y.Z> 이슈 번호. 목록을 다 읽지 못하면 전체 수를 지어내지 않고 멈춘다. */
function versionIssues(tracker, version) {
  const label = `version:${version}`;
  const list = tracker.issueList({ state: 'all', limit: LIST_LIMIT, label, fields: 'number' });
  if (!list) throw new ObserveError('REMOTE_STATE_UNKNOWN', `${label} 이슈 목록을 조회하지 못했다. 전체 수를 ${UNKNOWN}. 이슈 번호를 직접 주면 번호별로 조회한다`);
  if (list.length >= LIST_LIMIT) throw new ObserveError('REMOTE_STATE_UNKNOWN', `${label} 이슈가 ${LIST_LIMIT}개 이상이라 전체 수를 ${UNKNOWN}`);
  if (!list.length) throw new ObserveError('INVALID_REQUEST', `${label} 라벨이 붙은 이슈가 없다`);
  return list.map((issue) => Number(issue.number));
}

/** 하나를 못 읽어도 나머지를 보여 준다. 못 읽은 출처는 sources 에 unknown 으로 남는다. */
function attempt(read, complete) {
  try {
    const value = read();
    return { value, ok: complete(value) };
  } catch (error) {
    // Journal·lock·파일 시스템 오류는 code 가 있다. code 가 없으면 이 코드의 버그라 숨기지 않는다.
    if (typeof error?.code !== 'string') throw error;
    return { value: null, ok: false };
  }
}

/** PR 목록이 상한까지 찼어도, 이슈보다 먼저 만든 PR 까지 읽었으면 그 이슈의 PR 은 목록 안에 있다(GitHub 는 이슈와 PR 이 번호를 함께 쓴다). */
function pullOf(pulls, number, provider, readRollup) {
  const pr = pullFor(pulls, number, (n) => (pulls.find((p) => p.number === n)?.state === 'OPEN' ? readRollup(n) : undefined));
  if (pr?.state === 'unknown' && pulls && provider === 'github' && pulls.some((p) => p.number < number)) return null;
  return pr && { ...pr, ci: pr.state === 'OPEN' || pr.state === 'unknown' ? pr.ci : null };
}

const refs = (numbers) => numbers.map((n) => `#${n}`).join(' ');

/**
 * 이번 회차에 남은 통합 검증 실패인가. issue-merge-scheduler.mjs 의 integrationFailure 와 같은 규칙이다(스킬끼리는 import 하지 않는다).
 * 이 PR 의 첫 merge 기록 뒤의 마지막 close 기록만 본다. merge 기록이 없으면 이 이슈의 마지막 close 기록을 본다.
 * 새 PR 이 아직 열려 있으면 남은 실패는 지난 회차의 것이다.
 */
function integrationFailed(records, pr, number) {
  if (pr?.state === 'OPEN') return false;
  const merge = records.find((op) => op.idempotencyKey?.startsWith(`pr-merge:${pr?.number}:`));
  const last = records.filter((op) => op.idempotencyKey === `issue-close:${number}` && (!merge || op.startedAt >= merge.startedAt)).at(-1);
  return last?.status === 'recovery-required' && last.errorCode === 'INTEGRATION_FAILED';
}

/** 열린 이슈가 막힌 이유와 풀 행동. 저장된 값과 조회 결과에 근거가 있는 것만 낸다. */
function blockersOf(number, { graph, cycles, lookups, statusLabel, pr, operations, records, entries }) {
  const out = [];
  const add = (code, reason, action) => out.push({ code, reason: redact(reason), action: redact(action) });
  // 자기 관계 조회가 실패해도 본문의 선행은 남는다. 선행의 관계만 못 읽었으면 그 선행은 열린 것이 확인된 이슈다.
  const node = graph.get(number);
  const waitingOn = node.predecessors.filter((n) => graph.get(n)?.status !== 'done');
  const cycle = cycles.find((c) => c.includes(number)) ?? [];
  if (cycle.length) add('DEPENDENCY_CYCLE', `선행 관계가 순환한다: ${refs(cycle)}`, '순환에 든 선행 관계 하나를 지운다');
  const known = waitingOn.filter((n) => lookups.get(n)?.issue && !cycle.includes(n));
  const unsure = waitingOn.filter((n) => !lookups.get(n)?.issue);
  if (known.length) add('BLOCKED_BY', `선행 이슈 ${refs(known)} 미완료`, '선행 이슈를 먼저 끝낸다');
  if (unsure.length) add('PREDECESSOR_UNKNOWN', `선행 이슈 ${refs(unsure)} ${UNKNOWN}`, '번호가 맞는지 확인하고 다시 조회한다');
  for (const url of node.external ?? []) add('BLOCKED_BY', `다른 저장소의 선행 이슈 미완료: ${url}`, '그 이슈를 먼저 끝낸다');
  for (const r of node.reasons ?? []) {
    if (r.code === 'UNVERIFIED') add(r.code, `이슈 관계 ${UNKNOWN}: ${r.detail}`, '원인을 해결하고 다시 조회한다');
    else if (r.code === 'HAS_OPEN_SUB_ISSUES') add(r.code, r.detail, '하위 이슈를 먼저 끝낸다');
    else add(r.code, r.detail, '상위 이슈의 상태를 먼저 정리한다');
  }
  const failedIntegration = integrationFailed(records, pr, number);
  if (pr?.state === 'OPEN') {
    if (pr.ci === 'fail') add('CI_FAILED', `PR #${pr.number} 의 CI 실패`, '실패한 체크를 고친다');
    if (pr.isDraft) add('PR_DRAFT', `PR #${pr.number} 이 초안이다`, '준비되면 ready 로 바꾼다');
  } else if (pr?.state === 'CLOSED') {
    add('PR_CLOSED', `PR #${pr.number} 이 merge 없이 닫혔다`, 'PR 을 다시 열지 새로 만들지 정한다');
  } else if (pr?.state === 'MERGED' && !failedIntegration) {
    add('CLOSE_PENDING', `PR #${pr.number} 은 merge 됐지만 이슈가 열려 있다`, `통합 검증을 확인하고 issue-merge close --issue ${number} 를 승인 뒤 실행한다`);
  }
  if (statusLabel === 'status:close' && pr?.state !== 'MERGED') {
    add('LABEL_STATE_MISMATCH', 'status:close 라벨이 붙었지만 이슈가 열려 있다', '이슈를 닫을지 라벨을 고칠지 정한다');
  }
  for (const e of entries) {
    const why = e.holdReason || e.reasons.join(' / ') || e.lastError || e.status;
    if (e.status === 'recovery-required') add('RECOVERY_REQUIRED', `PR #${e.prNumber} merge 가 중간에 끊겼다`, 'issue-merge schedule 로 원격 상태와 다시 맞춘다');
    else if (e.status === 'failed') add('SCHEDULER_FAILED', `PR #${e.prNumber} merge 재시도 상한 초과: ${why}`, '원인을 고친 새 commit 을 올린다');
    else if (e.status === 'waiting') add('MERGE_HOLD', `PR #${e.prNumber} merge 보류: ${why}`, '보류 사유를 푼 뒤 issue-merge schedule 로 다시 판정한다');
  }
  if (failedIntegration) {
    // 옵션 없는 close 는 INTEGRATION_NOT_VERIFIED 로 다시 멈춘다. 그래서 위의 CLOSE_PENDING 도 내지 않는다.
    add('INTEGRATION_FAILED', 'merge 뒤 통합 검증 실패 (INTEGRATION_FAILED)',
      `원인을 복구해 통합 검증을 다시 통과시킨 뒤 issue-merge close --issue ${number} --integration passed 를 승인 뒤 실행한다`);
  }
  for (const op of operations.filter((o) => !o.active && o.errorCode !== 'INTEGRATION_FAILED')) {
    add('RECOVERY_REQUIRED', `중단된 작업 ${op.operationType}${op.errorCode ? ` (${op.errorCode})` : ''}`, op.suggestedAction ?? 'issue-start operations 로 기록을 확인한다');
  }
  return out;
}

function stateOf({ tracker, agents, blockers, statusLabel }) {
  if (agents.some((a) => a.status === 'blocked')) return 'question';
  if (tracker === 'closed') return 'done';
  if (tracker === 'unknown') return 'unverified';
  if (agents.some((a) => a.status === 'working')) return 'active';
  if (blockers.some((b) => b.code !== 'UNVERIFIED')) return 'blocked';
  return STARTED.includes(statusLabel) ? 'active' : 'waiting';
}

function summaryLine({ total, closed, open, unverified, percent, questions, blocked, blockedComplete }, version) {
  return [
    `${version ? `v${version} ` : ''}완료 ${closed}/${total} (${percent === null ? `백분율 ${UNKNOWN}` : `${percent}%`})`,
    `남음 ${open}`,
    ...(unverified ? [`${UNKNOWN} ${unverified}`] : []),
    `답 필요 ${questions ?? UNKNOWN}`,
    `막힘 ${blockedComplete ? blocked : blocked ? `${blocked} 이상(일부 ${UNKNOWN})` : UNKNOWN}`,
  ].join(' · ');
}

export function progress(ctx, { issues: given = [], version = null }) {
  const base = createTracker(ctx.root, { persist: false });
  const numbers = [...new Set([...(version ? versionIssues(base, version) : []), ...given])].sort((a, b) => a - b);
  const lookups = new Map();
  const graph = dependencyGraph({
    provider: base.provider,
    issueLookup(n) {
      const found = base.issueLookup(n);
      lookups.set(Number(n), found);
      return found;
    },
    issueRelations: (n) => base.issueRelations(n),
  }, numbers);

  const { cycles } = analyzeDependencies(graph, numbers);

  const agentList = collectAgents(ctx);
  const operations = attempt(() => {
    safeLocks(ctx);
    return { ...collectOperations(ctx), records: listOperations(ctx.root).filter((x) => x.record).map((x) => x.record) };
  }, (v) => v.unreadable.length === 0);
  const queue = attempt(() => collectQueue(ctx), (v) => v.unreadable.length === 0);
  const { repo } = resolveProviderConfig(undefined, { root: ctx.root, persist: false }).github;
  const pulls = gitHost.overviewPulls(ctx.root, { repo, limit: PR_LIMIT });

  const issues = numbers.map((number) => {
    const { issue, missing, notIssue, error } = lookups.get(number);
    const tracker = !issue ? 'unknown' : String(issue.state).toUpperCase() === 'CLOSED' ? 'closed' : 'open';
    const statusLabel = (issue?.labels ?? []).map((l) => l?.name ?? l).find((name) => /^status:/.test(name)) ?? null;
    const agents = agentList.agents.filter((a) => a.issueIds.includes(number))
      .map(({ name, status, tabId, paneId }) => ({ name, status, tabId, paneId }));
    const pr = pullOf(pulls, number, base.provider, (n) => gitHost.prStatusRollup(ctx.root, n, { repo }));
    let blockers = [];
    if (tracker === 'open') {
      blockers = blockersOf(number, {
        graph, cycles, lookups, statusLabel, pr,
        operations: (operations.value?.operations ?? []).filter((op) => op.issueId === number),
        records: operations.value?.records ?? [],
        entries: (queue.value?.queues ?? []).flatMap((q) => q.entries)
          .filter((e) => Number(e.issueId) === number && pr?.state === 'OPEN' && e.prNumber === pr.number),
      });
    } else if (tracker === 'unknown') {
      const why = missing ? '없는 이슈 번호' : notIssue ? '이슈가 아니라 PR 번호' : redact(error ?? '조회 실패').split('\n')[0];
      blockers = [{
        code: missing || notIssue ? 'NOT_AN_ISSUE' : 'REMOTE_STATE_UNKNOWN', reason: `상태 ${UNKNOWN}: ${why}`,
        action: missing || notIssue ? '이슈 번호를 확인한다' : '인증과 네트워크를 확인하고 다시 조회한다',
      }];
    }
    return {
      number,
      title: issue?.title ?? null,
      url: issue?.url ?? null,
      state: stateOf({ tracker, agents, blockers, statusLabel }),
      tracker,
      statusLabel,
      stage: tracker === 'closed' ? '완료' : tracker === 'unknown' ? UNKNOWN : STAGE_TEXT[statusLabel] ?? '상태 라벨 없음',
      pr,
      agents,
      blockers,
    };
  });

  const count = (tracker) => issues.filter((i) => i.tracker === tracker).length;
  const [total, closed, unverified] = [issues.length, count('closed'), count('unknown')];
  const questions = agentList.agents.filter((a) => a.status === 'blocked' && a.issueIds.some((n) => numbers.includes(n)))
    .map(({ name, tabId, paneId, issueIds }) => ({ agent: name, tabId, paneId, issueIds: issueIds.filter((n) => numbers.includes(n)) }));
  const summary = {
    total,
    closed,
    open: count('open'),
    unverified,
    percent: unverified ? null : Math.floor((closed * 100) / total),
    questions: agentList.available ? questions.length : null,
    blocked: issues.filter((i) => i.state === 'blocked').length,
    // 모든 이슈의 상태와 열린 이슈의 막힌 이유를 읽었는가. 아니면 blocked 는 확인된 것만 센 하한이다.
    blockedComplete: !unverified && operations.ok && queue.ok && issues.filter((i) => i.tracker === 'open')
      .every((i) => i.pr?.state !== 'unknown' && i.pr?.ci !== 'unknown'
        && !i.blockers.some((b) => ['UNVERIFIED', 'PREDECESSOR_UNKNOWN'].includes(b.code))),
  };
  const order = Object.keys(STATES);
  const source = (ok) => (ok ? 'ok' : 'unknown');
  return {
    schema: SCHEMA,
    command: 'progress',
    version,
    line: summaryLine(summary, version),
    summary,
    questions,
    issues: issues.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.number - b.number),
    sources: {
      pulls: source(pulls !== null), agents: source(agentList.available), operations: source(operations.ok), scheduler: source(queue.ok),
    },
  };
}

/* ------------------------------------------------------------------ 사람용 출력 */

const cell = (text) => String(text).replace(/\s+/g, ' ').replaceAll('|', '\\|');

function prText(pr) {
  if (!pr) return '-';
  if (pr.state === 'unknown') return UNKNOWN;
  if (pr.state !== 'OPEN') return `#${pr.number} ${pr.state === 'MERGED' ? 'merge 됨' : '닫힘'}`;
  const ci = { pass: 'CI 통과', fail: 'CI 실패', pending: 'CI 진행 중', none: 'CI 없음' }[pr.ci] ?? `CI ${UNKNOWN}`;
  return `#${pr.number} ${pr.isDraft ? '초안' : '열림'} · ${ci}`;
}

const place = ({ tabId, paneId }) => tabId ?? paneId ?? '-';

export function renderProgress(result) {
  const lines = [result.line, ''];
  for (const q of result.questions) lines.push(`답 필요: ${refs(q.issueIds)} — ${q.agent ?? '이름 없는 agent'} (tab ${place(q)}) 의 질문에 답한다`);
  if (result.questions.length) lines.push('');
  lines.push('| 이슈 | 상태 | 단계 | PR | 담당 tab | 막힌 이유 | 필요한 행동 |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const i of result.issues) {
    const tabs = i.agents.map((a) => `${a.name ?? '-'} ${AGENT_TEXT[a.status] ?? a.status ?? UNKNOWN} (${place(a)})`).join(', ');
    const actions = [...(i.state === 'question' ? ['tab 의 질문에 답한다'] : []), ...i.blockers.map((b) => b.action)];
    lines.push(`| ${[
      `#${i.number} ${i.title ?? ''}`.trim(), STATES[i.state], i.stage, prText(i.pr),
      tabs || (result.sources.agents === 'ok' ? '-' : UNKNOWN), i.blockers.map((b) => b.reason).join(' / ') || '-', [...new Set(actions)].join(' / ') || '-',
    ].map(cell).join(' | ')} |`);
  }
  const failed = Object.entries(result.sources).filter(([, state]) => state !== 'ok').map(([name]) => SOURCE_TEXT[name]);
  if (failed.length) lines.push('', `${UNKNOWN}: ${failed.join(', ')} (전부 또는 일부를 읽지 못했다)`);
  return lines.join('\n');
}

/** CLI 진입. 출력과 exit code 규칙은 issue-observe.mjs 의 runObserveCli 와 같다. */
export function runProgressCli(command, argv, ctx) {
  const opts = { json: argv.includes('--json'), issues: [] };
  const reject = (message) => exitWith(opts, command, new ObserveError('INVALID_REQUEST', message), 2, PROGRESS_USAGE);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') continue;
    else if (arg === '--version') {
      const value = argv[++i];
      if (!/^v?\d+\.\d+\.\d+$/.test(value ?? '')) return reject(`--version 은 X.Y.Z 형식이다: ${value ?? '(없음)'}`);
      opts.version = value.replace(/^v/, '');
    } else if (arg.startsWith('--')) return reject(unknownOptionReason(command, [arg.slice(2)], OPTIONS));
    else if (isIssueNumber(arg)) opts.issues.push(Number(arg.replace('#', '')));
    else return reject(`이슈 번호가 아니다: ${arg} (progress <이슈 번호>...)`);
  }
  if (!opts.version && !opts.issues.length) return reject('이슈 번호나 --version <X.Y.Z> 가 필요하다');
  try {
    if (!ctx.root) throw new ObserveError('INVALID_REPOSITORY', 'git 저장소가 아니다. 저장소 안에서 실행한다');
    const result = progress({ now: Date.now(), ...ctx }, opts);
    console.log(opts.json ? JSON.stringify(result, null, 2) : renderProgress(result));
    return 0;
  } catch (error) {
    return exitWith(opts, command, error, 1, PROGRESS_USAGE);
  }
}
