/**
 * issue-merge-candidates.mjs — herdr-orch 의 merge 후보를 MERGE / HOLD / EXCLUDE 로 나눈다.
 *
 *   candidates --base <branch> [--live <N>...] [--owned <N>...] [--merging]
 *
 * 규칙은 herdr-orch 의 merge-candidates.py 에서 옮겼다(ADR-013). 같은 입력이면 판정과 사유가 같다.
 * 바뀐 것은 셋이다.
 *   gh 조회 실패      "후보 없음" 으로 진행하지 않고 오류로 끝난다(T59)
 *   git 조회 실패     로컬 검사를 건너뛰지 않고 HOLD 로 보낸다(R-03)
 *   check 0개         ciGate 와 merge.noCi 로 판정한다. 판정기가 하나다(R-04)
 * 읽기만 하고 아무것도 바꾸지 않는다.
 */
import process from 'node:process';
import { git, inferIssue, issueWorkFiles, run, unknownOptionReason } from './issue-common.mjs';
import { ciGate, readNoCi } from './issue-merge-ci.mjs';
import { readWorktreeList } from './issue-lock.mjs';
import { gitHost } from './issue-tracker.mjs';

// 열린 PR 전부에 files·checks 를 한 쿼리로 물으면 동시 배치에서 GraphQL 이 거부한다(#504). 목록은 가볍게, 상세는 판정할 PR 만 읽는다.
const PR_LIST_FIELDS = 'number,title,headRefName,headRefOid,baseRefName,isDraft';
// 상세는 목록과 다른 시점이라 같은 PR·head·base·열림·non-draft 인지 다시 받아 목록과 맞춘다
const PR_DETAIL_FIELDS = 'number,state,headRefName,headRefOid,baseRefName,isDraft,mergeable,mergeStateStatus,statusCheckRollup,files';
const SNAPSHOT_FIELDS = ['number', 'headRefName', 'headRefOid', 'baseRefName', 'isDraft'];
const PASSING_CHECK = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
const CLEAN_STATES = ['CLEAN', 'HAS_HOOKS', 'UNSTABLE'];
const UNKNOWN_RETRIES = 7;
const UNKNOWN_WAIT_MS = 5000;

export class CandidatesError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = 'CandidatesError';
    this.code = code;
    this.detail = detail;
  }
}

const named = (list, key) => Array.isArray(list) && list.every((entry) => typeof entry?.[key] === 'string');

/** gh JSON 조회. 응답이 valid 를 통과해야 한다. 모양이 다르면 판정하지 않고 멈춘다. */
function ghJson(args, cwd, valid) {
  const r = run('gh', args, { cwd });
  const what = `gh ${args.slice(0, 2).join(' ')}`;
  if (r.code !== 0) throw new CandidatesError('GH_QUERY_FAILED', `${what}: ${r.err || `exit ${r.code}`}`);
  let value;
  try {
    value = JSON.parse(r.out);
  } catch {
    throw new CandidatesError('GH_QUERY_FAILED', `${what}: 출력이 JSON 이 아님`);
  }
  if (!valid(value)) throw new CandidatesError('GH_QUERY_FAILED', `${what}: 응답이 예상한 모양이 아님`);
  return value;
}

/** gh 목록 조회. 항목마다 valid 를 통과해야 한다. */
const ghList = (args, cwd, valid) => ghJson(args, cwd, (list) => Array.isArray(list)
  && list.every((item) => item && typeof item === 'object' && valid(item)));

function snapshotChanges(pr, detail) {
  const moved = SNAPSHOT_FIELDS.filter((key) => detail[key] !== pr[key]);
  if (detail.state !== 'OPEN') moved.push(`state=${detail.state}`);
  return moved;
}

function prDetails(root, prs) {
  const details = new Map();
  let pending = prs;
  for (let attempt = 1; ; attempt += 1) {
    for (const { number } of pending) {
      details.set(number, ghJson(['pr', 'view', String(number), '--json', PR_DETAIL_FIELDS], root, (d) => named(d?.files, 'path')));
    }
    pending = pending.filter((pr) => {
      const detail = details.get(pr.number);
      return detail.mergeable === 'UNKNOWN' && snapshotChanges(pr, detail).length === 0;
    });
    if (!pending.length || attempt === UNKNOWN_RETRIES) return details;
    sleep(UNKNOWN_WAIT_MS);
  }
}

/** 워크트리 브랜치 → 경로. 조회에 실패하면 null 이다. 빈 맵과 섞지 않는다. */
function worktreesByBranch(cwd) {
  const r = readWorktreeList(cwd);
  if (r.code !== 0) return null;
  const map = new Map();
  for (const block of r.out.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block);
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block);
    if (path && branch) map.set(branch[1], path[1]);
  }
  return map;
}

function worktreeReasons(wt, headRefOid) {
  const hold = [];
  const notes = [];
  const head = git(['rev-parse', 'HEAD'], { cwd: wt });
  if (head.code !== 0) hold.push('워크트리 HEAD 를 조회하지 못함');
  else if (head.out !== headRefOid) hold.push('워크트리 HEAD 와 PR head 가 다름(미push 커밋)');
  const status = git(['status', '--porcelain', '-uall'], { cwd: wt });
  if (status.code !== 0) return { hold: [...hold, '워크트리 상태를 조회하지 못함'], notes };
  const dirty = status.out.split('\n').filter(Boolean);
  const scratch = issueWorkFiles(dirty);
  if (dirty.length > scratch.length) hold.push('워크트리에 저장 안 된 변경');
  else if (scratch.length) notes.push(`작업 파일만 남음: ${scratch.join(', ')}`);
  return { hold, notes };
}

function ciReason(checks, noCi) {
  const bad = checks.filter((c) => !PASSING_CHECK.includes(c.conclusion || c.state));
  const summary = bad.length ? 'fail' : checks.length ? 'pass' : 'none';
  const gate = ciGate(summary, summary === 'none' ? noCi() : null);
  if (gate === 'pass' || gate === 'no-checks') return null;
  if (bad.length) return `check 미통과: ${bad.map((c) => c.name || c.context).join(',')}`;
  if (gate === 'ask') return 'check 0개, merge.noCi 미정(issue-merge ci --set none|present 로 정한다)';
  return 'check 0개, merge.noCi=false(CI 가 돌지 않음)';
}

/** inferIssue 는 문자열을 돌려준다. 판정·출력은 번호로 한다. */
const issueNo = (branch) => {
  const n = inferIssue(branch);
  return n === null ? null : Number(n);
};

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 분류만 한다. gh 조회가 실패하면 CandidatesError 를 던진다. */
export function classifyCandidates(root, { base, live = [], owned = [], merging = false, skill = '/issue-merge' }) {
  const prs = ghList(['pr', 'list', '--state', 'open', '--limit', '200', '--json', PR_LIST_FIELDS], root, (pr) => typeof pr.headRefName === 'string');
  const issueList = gitHost.issueStates(root);
  if (issueList.error) throw new CandidatesError('GH_QUERY_FAILED', `gh issue list: ${issueList.error}`);
  const issues = new Map(issueList.items.map((issue) => [issue.number, issue]));
  // 이슈 번호가 없거나, 맡지 않았거나, base 가 다르거나, 이슈가 열려 있지 않은 PR 은 제외가 정해져 상세를 읽지 않는다
  const details = prDetails(root, prs.filter((pr) => {
    const n = issueNo(pr.headRefName);
    return n !== null && owned.includes(n) && pr.baseRefName === base && issues.get(n)?.state === 'OPEN';
  }));
  const worktrees = worktreesByBranch(root);
  let noCiValue;
  // merge.noCi 는 check 0개 PR 이 있을 때만 읽는다. 읽지 못하면 판정하지 않고 멈춘다.
  const noCi = () => {
    if (noCiValue !== undefined) return noCiValue;
    try {
      noCiValue = readNoCi(root);
    } catch (error) {
      throw new CandidatesError('SETTINGS_UNREADABLE', `merge.noCi 를 읽지 못함: ${error.message}`);
    }
    return noCiValue;
  };
  const issueState = (n) => issues.get(n)?.state ?? 'None';
  const statusLabel = (n) => (issues.get(n)?.labels ?? []).map((l) => l.name).find((l) => l.startsWith('status:')) ?? 'status:-';

  const rows = [];
  const seen = new Set();
  for (const pr of prs) {
    const n = issueNo(pr.headRefName);
    seen.add(pr.headRefName);
    const hold = [];
    const exclude = [];
    const notes = [];
    if (n === null) exclude.push('브랜치에서 이슈 번호를 못 찾음');
    else if (!owned.includes(n)) exclude.push('이 오케스트레이터가 맡은 이슈가 아님');
    if (live.includes(n)) hold.push('tab 이 아직 작업 중');
    if (pr.baseRefName !== base) exclude.push(`base 가 ${pr.baseRefName}`);
    if (pr.isDraft) hold.push('draft PR');
    const detail = details.get(pr.number) ?? null;
    if (detail) {
      const moved = snapshotChanges(pr, detail);
      if (moved.length) hold.push(`목록 조회 뒤 PR 이 바뀜(${moved.join(',')}) — 다시 조회`);
      if (detail.mergeable !== 'MERGEABLE') hold.push(`mergeable=${detail.mergeable}`);
      if (!CLEAN_STATES.includes(detail.mergeStateStatus)) hold.push(`mergeState=${detail.mergeStateStatus}`);
      const ci = ciReason(detail.statusCheckRollup ?? [], noCi);
      if (ci) hold.push(ci);
    }
    if (n !== null) {
      if (issueState(n) !== 'OPEN') exclude.push(`이슈 #${n} 이 ${issueState(n)}`);
      else if (statusLabel(n) !== 'status:review') hold.push(`이슈 상태 ${statusLabel(n)} (status:review 아님)`);
      if (detail && !detail.files.some((f) => f.path.startsWith(`.issue/${n}/evidence/`))) hold.push('PR 에 증거 파일 없음');
    }
    if (!detail && !exclude.length) hold.push('PR 상세를 읽지 않음');
    if (worktrees === null) {
      hold.push('워크트리 목록을 조회하지 못함(미push 커밋·저장 안 된 변경 확인 불가)');
    } else if (worktrees.has(pr.headRefName)) {
      const local = worktreeReasons(worktrees.get(pr.headRefName), pr.headRefOid);
      hold.push(...local.hold);
      notes.push(...local.notes);
    }
    let verdict = 'MERGE';
    if (exclude.length) verdict = 'EXCLUDE';
    else if (hold.length) verdict = 'HOLD';
    rows.push({
      kind: 'pr', issue: n, pr: pr.number, branch: pr.headRefName, head: pr.headRefOid, baseRef: pr.baseRefName,
      verdict, reasons: [...exclude, ...hold, ...notes],
      files: (detail?.files ?? []).map((f) => f.path).filter((f) => !f.startsWith('.issue/')),
    });
  }

  // 열린 PR 이 없는 워크트리는 merge 후보가 아니지만 표에는 남긴다.
  for (const [branch, wt] of worktrees ?? []) {
    if (seen.has(branch) || wt === process.cwd()) continue;
    const n = issueNo(branch);
    if (n === null) continue;
    let reason = '열린 PR 없음';
    if (issueState(n) === 'CLOSED') reason = `이슈 #${n} 이 이미 닫힘 — 남은 워크트리`;
    else if (live.includes(n)) reason = 'tab 이 아직 작업 중 — PR 전';
    rows.push({ kind: 'worktree', issue: n, pr: null, branch, head: null, verdict: live.includes(n) ? 'HOLD' : 'EXCLUDE', reasons: [reason], files: [] });
  }

  // MERGE 후보끼리 겹치는 파일. 막지 않는다(순서·충돌은 issue-merge 가 처리).
  const merge = rows.filter((r) => r.verdict === 'MERGE');
  const overlap = [];
  merge.forEach((x, i) => {
    for (const y of merge.slice(i + 1)) {
      const common = [...new Set(x.files)].filter((f) => y.files.includes(f)).sort();
      if (common.length) overlap.push({ a: x.issue, b: y.issue, files: common });
    }
  });
  const issueStates = new Map([...issues].map(([n, i]) => [n, i.state]));
  return { rows, overlap, issueStates, ...mergeAction(merge.map((r) => r.issue).sort((a, b) => a - b), { live, merging, skill }) };
}

/** 후보 이슈 번호(merge 순서)로 merge tab 을 띄울지 정한다. */
export function mergeAction(nums, { live, merging, skill }) {
  let action = 'merge';
  let why = '작업 중인 tab 이 없고 MERGE 판정이 있다';
  if (!nums.length) [action, why] = ['none', 'MERGE 판정이 없다'];
  else if (merging) [action, why] = ['wait', `다른 ${skill} tab 이 아직 돈다`];
  else if (live.length) [action, why] = ['wait', `아직 작업 중인 이슈 tab 이 있다: ${live.map((n) => `#${n}`).join(' ')} — 끝나면 함께 묶는다`];
  return {
    action,
    action_reason: why,
    merge_issues: nums,
    merge_command: nums.length ? `${skill} ${nums.map((n) => `#${n}`).join(' ')}` : null,
  };
}

/**
 * `--live 1 2 --owned 3` 처럼 값 여러 개를 받는 옵션을 읽는다.
 * accepted 밖의 옵션, 위치 인자, 값이 빠진 옵션은 USAGE 로 막는다. 오타 옵션이 조용히 무시된 채 실행되지 않게 한다.
 * 값 자리의 `--…` 는 값이 빠진 것으로 보고 다음 옵션으로 읽는다. 자유 문장인 `--reason` 만 `--` 로 시작하는 값을 받는다.
 */
export function parseCandidateArgs(argv, command, accepted) {
  const out = { live: [], owned: [], merging: false, _: [] };
  const given = [];
  let missing = null;
  let list = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) given.push(a.slice(2));
    if (a === '--live' || a === '--owned') list = out[a.slice(2)];
    else if (['--merging', '--claim', '--clear'].includes(a)) [out[a.slice(2)], list] = [true, null];
    else if (a.startsWith('--')) {
      const value = argv[i + 1];
      list = null;
      if (value === '') {
        missing ??= a;
        i += 1;
      } else if (value === undefined || (value.startsWith('--') && a !== '--reason')) missing ??= a;
      else {
        out[a.slice(2)] = value;
        i += 1;
      }
    } else if (list && /^\d+$/.test(a) && Number(a) > 0 && Number.isSafeInteger(Number(a))) list.push(Number(a));
    else if (list) throw new CandidatesError('USAGE', `이슈 번호가 아니다: ${a} (--live·--owned 는 1 이상의 숫자만 받는다)`);
    else out._.push(a);
  }
  const reason = unknownOptionReason(command, given, accepted);
  if (reason) throw new CandidatesError('USAGE', reason);
  if (missing) throw new CandidatesError('USAGE', `${missing} 에 값이 필요하다`);
  if (out._.length) throw new CandidatesError('USAGE', `${command} 는 위치 인자를 받지 않는다: ${out._.join(' ')}`);
  return out;
}

export function cmdCandidates(root, argv) {
  const args = parseCandidateArgs(argv, 'candidates', ['base', 'live', 'owned', 'merging']);
  if (!args.base) throw new CandidatesError('USAGE', '--base <branch> 가 필요하다.');
  const skill = process.env.ORCH === 'codex' ? '$issue-merge' : '/issue-merge';
  const { issueStates, ...result } = classifyCandidates(root, { ...args, skill });
  console.log(JSON.stringify({ base: args.base, ...result }, null, 1));
}
