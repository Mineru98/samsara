/**
 * issue-relations.mjs — 착수 게이트. 본문 `## 선행 이슈` 와 GitHub Relationships(Blocked by·Parent·sub-issue)로
 * 이슈를 지금 착수해도 되는지 판정한다.
 *
 * 사유
 *   BLOCKED_BY           본문 선행 ∪ Blocked by 중 끝나지 않은 것이 있다. 끝남은 닫힘 또는 status:close 다.
 *                        다른 저장소의 blocker 는 닫혀야 끝남이다.
 *   HAS_OPEN_SUB_ISSUES  열린 sub-issue 가 남은 상위 이슈다.
 *   PARENT_BLOCKED       조상 이슈가 BLOCKED_BY 다. 그 조상의 하위 이슈끼리 건 의존은 상속하지 않는다.
 *   PARENT_CLOSED        조상 이슈가 닫혔다.
 *   ISSUE_CLOSED         이 이슈가 닫혔다.
 *   UNVERIFIED           조회 실패, 목록이 잘림(totalCount > 받은 수), gh 2.94.0 미만.
 *
 * `--allow-pending-predecessors` 는 닫힘(PARENT_CLOSED·ISSUE_CLOSED)을 뺀 사유를 넘길 수 있고, 넘긴 사유는 기록에 남는다.
 * 트래커는 issueLookup(n) 과 issueRelations(n) 만 쓴다. 관계는 이슈 조회와 따로 부른다(gh 2.94.0 미만 호환).
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, isIssueDone, predecessorNumbers } from './issue-common.mjs';
import {
  GATE_REASON_CODES, GATE_RECORD_VERSION, UNBYPASSABLE, issueTrackerId, sameTarget, validateGateRecord,
} from './issue-gate-contract.mjs';

export { GATE_REASON_CODES, UNBYPASSABLE };
/** GitHub 의 sub-issue 중첩 한도(8단)보다 넉넉하게 잡은 조상 순회 한도. 넘으면 UNVERIFIED 다. */
const MAX_DEPTH = 16;

const isClosed = (state) => String(state ?? '').toUpperCase() === 'CLOSED';
const repoOf = (url) => String(url ?? '').replace(/\/(issues|pull)\/\d+\/?$/, '').toLowerCase();

/** 같은 판정 안에서 같은 이슈를 두 번 묻지 않게 트래커 호출을 기억한다. 이미 감싼 것은 그대로 쓴다. */
export function memoTracker(tracker) {
  if (tracker?.memoized) return tracker;
  const issues = new Map();
  const relations = new Map();
  return {
    memoized: true,
    provider: tracker.provider,
    issueLookup(n) {
      const k = Number(n);
      if (!issues.has(k)) issues.set(k, tracker.issueLookup(k));
      return issues.get(k);
    },
    issueRelations(n) {
      const k = Number(n);
      if (!relations.has(k)) {
        relations.set(k, typeof tracker.issueRelations === 'function'
          ? tracker.issueRelations(k)
          : { unsupported: true, provider: tracker.provider ?? 'unknown' });
      }
      return relations.get(k);
    },
  };
}

const reason = (code, detail, issues = []) => ({ code, detail, issues });

/** 관계 응답이 판정에 쓸 수 있는지. 쓸 수 없으면 UNVERIFIED 사유 하나, 서버에 관계가 없으면 경고 하나. */
function relationProblems(rel, n, provider) {
  const key = `#${n}`;
  if (rel.error) return { unverified: reason('UNVERIFIED', `${key} 관계 조회 실패: ${rel.error}`, [n]) };
  if (rel.unsupported) {
    // Jira·facts 는 원래 관계가 없다. GitHub 인데 없으면 GHES 가 관계 필드를 모르는 것이다.
    const silent = ['jira', 'facts'].includes(rel.provider ?? provider);
    return { warning: silent ? null : `${key}: 서버에 GitHub Relationships 필드가 없어 본문 선행만 판정한다(GHES 는 sub-issue 3.17+, blocked-by 3.19+).` };
  }
  const cut = ['subIssues', 'blockedBy'].filter((k) => rel.relations[k].totalCount > rel.relations[k].nodes.length);
  if (cut.length) return { unverified: reason('UNVERIFIED', `${key} 의 ${cut.join('·')} 목록이 잘렸다(totalCount 가 받은 수보다 크다).`, [n]) };
  return {};
}

/**
 * 한 이슈의 직접 blocker. 본문 선행(같은 저장소 번호) ∪ Blocked by.
 * 반환: { numbers: [같은 저장소 번호], external: [{ url, state }], relations | null, parent | null, problems }
 */
export function directBlockers(tracker, n, issue) {
  const t = memoTracker(tracker);
  const numbers = predecessorNumbers(issue?.body);
  const external = [];
  const rel = t.issueRelations(n);
  const problems = relationProblems(rel, n, t.provider);
  const relations = rel.relations ?? null;
  if (relations && !problems.unverified) {
    const home = repoOf(issue?.url ?? relations.url);
    for (const node of relations.blockedBy.nodes) {
      if (node.url && home && repoOf(node.url) !== home) external.push({ url: node.url, state: node.state });
      else if (!numbers.includes(node.number)) numbers.push(node.number);
    }
  }
  const parent = problems.unverified ? rel.closedParent ?? null : relations?.parent ?? null;
  return { numbers, external, relations, parent, problems };
}

/** 같은 저장소 blocker 하나의 상태. done | pending | unverified */
function blockerState(t, k) {
  const found = t.issueLookup(k);
  if (found.issue) return { state: isIssueDone(found.issue) ? 'done' : 'pending', issue: found.issue };
  if (found.missing) return { state: 'pending', detail: '없는 이슈' };
  if (found.notIssue) return { state: 'pending', detail: '이슈가 아닌 PR 번호' };
  return { state: 'unverified', detail: found.error ?? '조회 실패' };
}

/**
 * k 가 ancestor 의 하위(자손) 이슈인가. 부모 사슬을 따라 올라간다.
 * 확인하지 못하면 { unknownAt: 관계를 읽지 못한 번호 } 다. 관계가 없는 트래커(unsupported)는 하위 관계도 없다.
 */
function isDescendant(t, k, ancestor) {
  let current = k;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const rel = t.issueRelations(current);
    if (rel.error) return { unknownAt: current };
    const parent = rel.relations?.parent;
    if (!parent) return false;
    if (parent.number === ancestor) return true;
    current = parent.number;
  }
  return { unknownAt: current };
}

/** blocker 목록 중 끝나지 않은 것과 확인 못 한 것. exclude(k) 가 true 인 번호는 빼고 본다. */
function pendingBlockers(t, blockers, exclude = () => false) {
  const pending = [];
  const unverified = [];
  const unverifiedNumbers = [];
  const states = [];
  const pendingNumbers = [];
  const pendingExternal = [];
  for (const k of blockers.numbers) {
    const s = blockerState(t, k);
    if (s.state === 'pending') {
      const skip = exclude(k);
      if (skip?.unknownAt !== undefined) {
        unverified.push(`#${k} 가 하위 이슈인지 확인하지 못했다(#${skip.unknownAt} 관계 조회 실패)`);
        unverifiedNumbers.push(skip.unknownAt);
      }
      else if (!skip) {
        pending.push(`#${k}`);
        pendingNumbers.push(k);
      }
    } else if (s.state === 'unverified') {
      unverified.push(`#${k} 조회 실패: ${s.detail}`);
      unverifiedNumbers.push(k);
    }
    states.push({ number: k, done: s.state === 'done' ? true : s.state === 'pending' ? false : null });
  }
  for (const e of blockers.external) {
    if (!isClosed(e.state)) {
      pending.push(e.url);
      pendingExternal.push(e.url);
    }
    states.push({ url: e.url, done: isClosed(e.state) });
  }
  return { pending, pendingNumbers, pendingExternal, unverified, unverifiedNumbers, states };
}

/**
 * 이슈 n 의 관계 사실 — 의존 그래프와 gate 가 함께 쓴다.
 * BLOCKED_BY 는 호출자가 numbers·external 로 판정한다(그래프는 간선으로, gate 는 직접 조회로).
 * 반환: 같은 저장소 선행·상속 선행, 조상 사슬, 다른 저장소 관계, 착수 차단 사유와 경고.
 */
export function relationFacts(tracker, n, issue) {
  const t = memoTracker(tracker);
  const own = directBlockers(t, n, issue);
  const reasons = [];
  const warnings = [];
  const ancestry = { ancestors: [], inherited: new Set(), inheritedExternal: new Set(), externalParent: null };
  if (own.problems.warning) warnings.push(own.problems.warning);
  if (own.problems.unverified) reasons.push(own.problems.unverified);
  const rel = own.relations;
  if (rel && !own.problems.unverified) {
    const open = rel.subIssues.nodes.filter((s) => !isClosed(s.state));
    if (open.length) reasons.push(reason('HAS_OPEN_SUB_ISSUES', `열린 sub-issue: ${open.map((s) => `#${s.number}`).join(' ')}`, open.map((s) => s.number)));
  }
  reasons.push(...ancestorReasons(t, n, issue, own.parent, warnings, ancestry));
  const { ancestors, inherited, inheritedExternal, externalParent } = ancestry;
  return { numbers: own.numbers, external: own.external, ancestors, inherited: [...inherited],
    inheritedExternal: [...inheritedExternal], externalParent, reasons, warnings };
}

/** 조상 사슬을 올라가며 PARENT_CLOSED·PARENT_BLOCKED·UNVERIFIED 를 모은다. */
function ancestorReasons(t, n, issue, firstParent, warnings, ancestry) {
  const reasons = [];
  const seen = new Set([n]);
  const home = repoOf(issue?.url);
  let parent = firstParent;
  for (let depth = 0; parent; depth += 1) {
    const p = parent.number;
    const otherRepo = parent.url && home && repoOf(parent.url) !== home;
    if (!otherRepo && (depth >= MAX_DEPTH || seen.has(p))) {
      reasons.push({ ...reason('UNVERIFIED', `조상 사슬이 끝나지 않는다(#${p} 에서 멈춤).`, [p]), ancestor: true });
      break;
    }
    if (otherRepo) ancestry.externalParent = parent.url;
    else {
      seen.add(p);
      ancestry.ancestors.push(p);
    }
    if (isClosed(parent.state)) {
      reasons.push(reason('PARENT_CLOSED', `조상 이슈 #${p} 가 닫혔다.`, [p]));
      break;
    }
    if (otherRepo) {
      warnings.push(`조상 ${parent.url} 은 다른 저장소라 닫힘만 확인했다.`);
      break;
    }
    const found = t.issueLookup(p);
    if (!found.issue) {
      reasons.push({ ...reason('UNVERIFIED', `조상 이슈 #${p} 조회 실패: ${found.error ?? '없는 이슈'}`, [p]), ancestor: true });
      break;
    }
    if (isClosed(found.issue.state)) {
      reasons.push(reason('PARENT_CLOSED', `조상 이슈 #${p} 가 닫혔다.`, [p]));
      break;
    }
    const blockers = directBlockers(t, p, found.issue);
    if (blockers.problems.warning) warnings.push(blockers.problems.warning);
    if (blockers.problems.unverified) {
      reasons.push({ ...blockers.problems.unverified, ancestor: true });
      parent = blockers.parent;
      continue;
    }
    // 조상의 하위 이슈끼리 건 의존은 상속하지 않는다. 상속하면 하위 이슈가 자기 자신이나 형제를 기다리는 교착이 생긴다.
    const { pending, pendingNumbers, pendingExternal, unverified, unverifiedNumbers } = pendingBlockers(t, blockers, (k) => isDescendant(t, k, p));
    for (const blocker of pendingNumbers) ancestry.inherited.add(blocker);
    for (const blocker of pendingExternal) ancestry.inheritedExternal.add(blocker);
    if (pending.length) reasons.push(reason('PARENT_BLOCKED', `조상 이슈 #${p} 가 ${pending.join(' ')} 를 기다린다.`, [p]));
    if (unverified.length) reasons.push({ ...reason('UNVERIFIED', `조상 이슈 #${p}: ${unverified.join(', ')}`, unverifiedNumbers), ancestor: true });
    parent = blockers.parent;
  }
  return reasons;
}

/**
 * 착수 게이트. 반환: { issue, gate: ready|blocked|unverified, reasons, bypassed, warnings, blockers, checkedAt }
 * issue 옵션으로 방금 조회한 이슈를 넘기면 그 이슈는 다시 묻지 않는다.
 */
export function evaluateGate(tracker, number, { allowPendingPredecessors = false, issue: given = null } = {}) {
  const t = memoTracker(tracker);
  const n = Number(number);
  const all = [];
  const warnings = [];
  let blockers = [];
  const found = given ? { issue: given } : t.issueLookup(n);
  if (!found.issue) {
    all.push(reason('UNVERIFIED', `#${n} 조회 실패: ${found.error ?? (found.notIssue ? '이슈가 아닌 PR 번호' : '없는 이슈')}`, [n]));
  } else {
    const issue = found.issue;
    if (isClosed(issue.state)) all.push(reason('ISSUE_CLOSED', `#${n} 가 닫혔다.`, [n]));
    const facts = relationFacts(t, n, issue);
    warnings.push(...facts.warnings);
    const { pending, unverified, unverifiedNumbers, states } = pendingBlockers(t, facts);
    blockers = states;
    if (pending.length) all.push(reason('BLOCKED_BY', `끝나지 않은 선행: ${pending.join(' ')}`, pending));
    if (unverified.length) all.push(reason('UNVERIFIED', `선행 확인 실패: ${unverified.join(', ')}`, unverifiedNumbers));
    all.push(...facts.reasons);
  }
  const bypassed = allowPendingPredecessors ? all.filter((r) => !UNBYPASSABLE.has(r.code)) : [];
  const reasons = all.filter((r) => !bypassed.includes(r));
  let gate = 'ready';
  if (reasons.some((r) => r.code !== 'UNVERIFIED')) gate = 'blocked';
  else if (reasons.length) gate = 'unverified';
  const queried = found.issue ? issueTrackerId(t.provider, found.issue.url, n) : null;
  return { issue: n, gate, reasons, bypassed, warnings, blockers, checkedAt: new Date().toISOString(), queried };
}

/**
 * evaluateGate 결과를 현재 저장소·트래커(expected, gateTarget)에 적용할 판정으로 바꾼다(#518).
 * 조회한 대상이 현재와 같다고 확인되지 않으면 UNVERIFIED 사유를 붙여 ready 가 되지 않게 한다.
 * 이 사유는 선행 우회(bypassed)로 넘길 수 없다. 반환값은 그대로 기록하고 CLI·hook 이 같은 판정을 쓴다.
 */
export function targetGate(result, expected) {
  const { queried = null, ...rest } = result;
  const target = { code: expected?.code ?? null, tracker: queried };
  if (sameTarget(target, expected)) return { ...rest, target };
  const reasons = [...rest.reasons, reason('UNVERIFIED',
    `#${rest.issue} 판정 대상 확인 실패: 조회한 트래커 ${queried ?? '확인 불가'}, 현재 저장소·트래커 ${expected?.tracker ?? '확인 불가'}`, [rest.issue])];
  return { ...rest, gate: reasons.some((r) => r.code !== 'UNVERIFIED') ? 'blocked' : 'unverified', reasons, target };
}

/** 사유 코드를 중복 없이 순서대로. */
export const reasonCodes = (reasons) => [...new Set(reasons.map((r) => r.code))];

/** <git-common-dir>/samsara/gates/<n>.json. 저장소 트리 밖이라 커밋·워크트리 복사로 들어오지 않는다. */
export function gateRecordPath(root, number) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root });
  if (common.code !== 0 || !common.out) return null;
  return path.join(common.out, 'samsara', 'gates', `${Number(number)}.json`);
}

/** gate 결과를 임시 파일에 쓴 뒤 원자적으로 교체한다. 실패하면 null. */
export function writeGateRecord(root, result, { command } = {}) {
  const record = { ...result, schemaVersion: GATE_RECORD_VERSION, command };
  const valid = validateGateRecord(record, result.issue);
  const saved = valid ? record : {
    schemaVersion: GATE_RECORD_VERSION, command: ['gate', 'fetch', 'worktree'].includes(command) ? command : 'gate',
    issue: result.issue, gate: 'unverified',
    reasons: [reason('UNVERIFIED', '게이트 기록 계약 검증 실패', [result.issue])],
    bypassed: [], warnings: [], blockers: [], checkedAt: new Date().toISOString(), target: { code: null, tracker: null },
  };
  if (!valid) console.error('✗ 게이트 기록 계약 검증 실패. unverified 기록으로 교체한다.');
  if (!validateGateRecord(saved, result.issue)) return null;
  const file = gateRecordPath(root, result.issue);
  if (!file) return null;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(saved, null, 2)}\n`);
    renameSync(tmp, file);
    return file;
  } catch {
    return null;
  }
}

/** 사람이 읽을 판정 줄. 막힌 사유·넘긴 사유·경고를 stderr 로 낸다. */
export function reportGate(result, { write = console.error } = {}) {
  for (const r of result.reasons) write(`  ✗ ${r.code}: ${r.detail}`);
  for (const r of result.bypassed) write(`  ! --allow-pending-predecessors 로 넘김 — ${r.code}: ${r.detail}`);
  for (const w of result.warnings) write(`  ! ${w}`);
}
