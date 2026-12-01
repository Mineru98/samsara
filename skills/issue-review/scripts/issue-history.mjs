// !!! SHARED MODULE — edit tools/shared/issue-history.mjs only !!!
/**
 * issue-history.mjs — history rewrite 감지와 force push 거버넌스 (#212, 설계 16.6).
 *
 * SAMSARA 스크립트는 원격 history 를 다시 쓰지 않는다. 작업 브랜치 push 는 원격 head 가 로컬 HEAD 의
 * 조상일 때만 force 없이 하고, 아니면 held 로 멈춘다. force push 가 필요하면 사람이 승인하고, 직접 확인한
 * 원격 SHA 를 명시한 lease 로 실행한다. 스킬 밖에서 실행한 force push 는 막지 못하므로 리뷰·승인 때 기록한
 * SHA 와 지금 SHA 의 관계로 감지하고 재검증 대상을 알린다. 강제는 서버 측 branch protection 의 몫이다.
 *
 * 커밋이 뒤에 붙기만 한 경우는 변경 유형별로 다시 할 검증이 다르다(#213, 설계 17.3). 그 표(REVALIDATE)와
 * 리뷰 상태 판정(reviewState)을 여기 한 곳에 두고 issue-review check 와 issue-merge guard 가 함께 쓴다.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { withLocks } from './issue-lock.mjs';

const CHECKS = ['review', 'evidence', 'pr-head', 'merge-approval', 'ci', 'merge-preflight', 'auto-close-trigger'];

/**
 * 변경 유형 → 다시 검증할 상태(설계 11.4, 17.3, 16.6). 증거 전용 커밋과 base 변경은 리뷰를 무효화하지 않는다.
 * 충돌 해소는 코드가 바뀐 것이라 리뷰를 다시 본다. merge 에서는 그 해소를 critic 이 본 승인이 이 재검증이다.
 */
export const REVALIDATE = Object.freeze({
  code: Object.freeze(['review', 'evidence', 'pr-head', 'merge-approval', 'ci']),
  evidence: Object.freeze(['evidence', 'pr-head', 'merge-approval']),
  base: Object.freeze(['merge-preflight']),
  'conflict-resolution': Object.freeze(['review', 'evidence', 'pr-head', 'merge-approval', 'ci', 'merge-preflight']),
  'pr-body': Object.freeze(['merge-approval', 'auto-close-trigger']),
  ci: Object.freeze(['merge-approval', 'ci']),
  rewrite: Object.freeze(['review', 'evidence', 'pr-head', 'merge-approval', 'ci']),
});

/** 허용된 rewrite 뒤 다시 검증해야 하는 상태(설계 16.6). */
export const REWRITE_REVALIDATE = REVALIDATE.rewrite;

/** 변경 유형들이 무효화하는 검증의 합집합. 순서는 CHECKS 를 따른다. */
export function revalidateFor(changes) {
  const due = new Set(changes.flatMap((change) => REVALIDATE[change] ?? REVALIDATE.code));
  return CHECKS.filter((check) => due.has(check));
}

/** 리뷰 대상 경로. 증거(.issue)만 바꾼 커밋은 코드 변경이 아니다. reviewedSha 가 이 경로의 마지막 커밋이다. */
export const CODE_PATHS = Object.freeze([':/', ':(top,exclude).issue']);
export const BLOCKING_SEVERITIES = Object.freeze(['critical', 'high']);

const SHA = /^[0-9a-f]{7,64}$/;

const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

const HINT = {
  REMOTE_HISTORY_REWRITE: '원격 브랜치 head 가 로컬 HEAD 의 조상이 아닙니다. push 하면 원격 history 를 다시 쓰게 되므로 스크립트는 하지 않습니다. remoteOnlyCommits 가 force push 로 사라질 커밋입니다. 전부 rebase·amend 전의 내 커밋일 때만 사용자 승인을 받아 forcePushCommand 를 직접 실행하고 revalidate 의 상태를 다시 검증하세요. 다른 작업자의 커밋이 있으면 먼저 받아서 합치세요.',
  REMOTE_AHEAD: '원격 브랜치에 로컬에 없는 커밋이 있고 로컬은 그 조상입니다. 덮어쓰지 말고 먼저 받아 오세요.',
  REMOTE_HISTORY_UNVERIFIED: '원격 브랜치 head 커밋을 받아 오지 못해 조상 관계를 확인하지 못했습니다. 확인하지 못한 상태로 push 하지 않습니다.',
};

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

/**
 * 기록한 SHA(리뷰·승인 시점)와 지금 SHA 의 관계.
 *   same       같다
 *   appended   기록한 SHA 가 지금의 조상이다. 커밋이 뒤에 붙었을 뿐이다
 *   rewritten  조상이 아니다. rebase·amend·reset·force push 로 history 가 바뀌었다
 *   unknown    SHA 형식이 아니거나 커밋을 이 저장소에서 찾지 못해 판정하지 못했다
 */
export function historyRelation(cwd, recordedSha, currentSha) {
  if (!SHA.test(recordedSha ?? '') || !SHA.test(currentSha ?? '')) return 'unknown';
  if (recordedSha === currentSha) return 'same';
  const r = git(cwd, ['merge-base', '--is-ancestor', recordedSha, currentSha]);
  if (r.code === 0) return 'appended';
  if (r.code === 1) return 'rewritten';
  return 'unknown';
}

/**
 * 커밋 하나의 변경 유형. 부모와 비교해 .issue 밖이 그대로면 evidence 다.
 * base 를 합친 merge 커밋은 자동 merge 결과와 코드가 같으면 base, 다르면 손으로 고친 것이라 conflict-resolution 이다.
 * 충돌난 파일이 전부 .issue(증거)일 때만 같은 비교로 base 가 될 수 있다. 코드 충돌은 표식 없이 남는 것
 * (modify/delete, 바이너리)도 있어서 트리 비교만으로는 해소를 알아보지 못하므로 언제나 conflict-resolution 이다.
 * 판정하지 못하는 것은 code 로 둔다.
 */
function commitChange(cwd, sha, parents, baseRef) {
  if (parents.length === 0) return 'code';
  const [first, ...others] = parents;
  if (git(cwd, ['diff', '--quiet', first, sha, '--', ...CODE_PATHS]).code === 0) return 'evidence';
  if (others.length !== 1 || !baseRef || git(cwd, ['merge-base', '--is-ancestor', others[0], baseRef]).code !== 0) return 'code';
  // 충돌 경로는 저장소 루트 기준·따옴표 없이 받아야 .issue/ 접두어를 믿을 수 있다.
  const top = git(cwd, ['rev-parse', '--show-toplevel']).out;
  const merged = git(top || cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', first, others[0]]);
  const [tree, ...conflicted] = merged.out.split('\0').filter(Boolean);
  if (merged.code > 1 || !SHA.test(tree ?? '')) return 'code';
  if (merged.code === 1 && (conflicted.length === 0 || conflicted.some((file) => !file.startsWith('.issue/')))) return 'conflict-resolution';
  return git(cwd, ['diff', '--quiet', tree, sha, '--', ...CODE_PATHS]).code === 0 ? 'base' : 'conflict-resolution';
}

/**
 * from 뒤에 붙은 커밋을 오래된 것부터 분류한다. first-parent 만 따라가므로 base 를 합칠 때 딸려 온 base 쪽 커밋은 세지 않는다.
 * baseRef 는 merge 커밋이 base 를 합친 것인지 판단하는 기준이다. 목록을 얻지 못하면 null.
 */
export function classifyCommits(cwd, fromSha, toSha, { baseRef = null } = {}) {
  const r = git(cwd, ['rev-list', '--first-parent', '--parents', `${fromSha}..${toSha}`]);
  if (r.code !== 0) return null;
  return r.out.split('\n').filter(Boolean).reverse().map((line) => {
    const [sha, ...parents] = line.split(' ');
    return { sha, parents, change: commitChange(cwd, sha, parents, baseRef) };
  });
}

/**
 * review.json(text, 없으면 null)이 head 의 코드에 대해 아직 유효한지 판정한다(설계 17.4).
 *   reviewed             리뷰가 유효하고 critical·high 지적이 없다
 *   failed               리뷰는 유효하지만 critical·high 지적이 남았다. 남긴 채 진행하는 정책은 호출자 몫이다
 *   skipped-with-reason  skip 기록이 유효하다. 통과한 리뷰와 같게 보고하지 않는다
 *   stale                리뷰 뒤 코드가 바뀌었거나(커밋·미커밋·충돌 해소) history 가 다시 쓰였다
 *   missing              review.json 이 없다
 *   unknown              review.json 을 읽지 못했거나 리뷰한 커밋을 찾지 못했다
 * commits 는 reviewedSha 뒤에 붙은 커밋의 분류, revalidate 는 그 변경이 무효화한 검증이다.
 * reviewedElsewhere(commit) 가 true 인 커밋은 리뷰 재검증을 다른 경로(충돌 해소의 critic 승인)에서 마친 것으로 본다.
 */
export function reviewState(cwd, text, { head, baseRef = null, dirty = false, reviewedElsewhere = () => false }) {
  if (text === null) return { state: 'missing' };
  let review;
  try {
    review = JSON.parse(text);
  } catch (error) {
    return { state: 'unknown', reason: 'unreadable', error: error.message };
  }
  if (!['reviewed', 'skipped'].includes(review?.status) || typeof review.reviewedSha !== 'string') {
    return { state: 'unknown', reason: 'malformed' };
  }
  const history = historyRelation(cwd, review.reviewedSha, head);
  if (history === 'rewritten' || history === 'unknown') {
    return {
      state: history === 'rewritten' ? 'stale' : 'unknown', reason: history, review, history,
      commits: [], changes: ['rewrite'], revalidate: [...REWRITE_REVALIDATE],
    };
  }
  const commits = history === 'same' ? [] : classifyCommits(cwd, review.reviewedSha, head, { baseRef });
  if (commits === null) return { state: 'unknown', reason: 'unclassified', review, history };
  const changes = [...new Set([...commits.map((c) => c.change), ...(dirty ? ['code'] : [])])];
  const revalidate = revalidateFor(changes);
  const needsReview = (c) => REVALIDATE[c.change].includes('review');
  const criticReviewed = commits.filter((c) => needsReview(c) && reviewedElsewhere(c)).map((c) => c.sha);
  const unreviewed = dirty || commits.some((c) => needsReview(c) && !criticReviewed.includes(c.sha));
  const blocking = (review.findings ?? []).filter((f) => BLOCKING_SEVERITIES.includes(f?.severity)).length;
  const state = unreviewed ? 'stale'
    : review.status === 'skipped' ? 'skipped-with-reason'
      : blocking > 0 ? 'failed' : 'reviewed';
  return { state, review, history, commits, changes, revalidate, criticReviewed };
}

/** 원격 브랜치 head 를 `git ls-remote` 로 직접 읽는다. remote-tracking ref 는 보지 않는다. 없으면 null. */
export function remoteBranchHead(cwd, branch, remote = 'origin') {
  const ref = `refs/heads/${branch}`;
  const r = git(cwd, ['ls-remote', '--exit-code', remote, ref]);
  if (r.code === 2) return null;
  if (r.code !== 0) throw new Error(`원격 ${remote} 의 ${ref} 를 조회하지 못했다: ${r.err || r.out}`);
  const line = r.out.split('\n').find((l) => l.endsWith(`\t${ref}`));
  return line ? line.split('\t')[0] : null;
}

/**
 * 직접 확인한 원격 SHA 를 명시한 lease 로 push 한다. expectedSha 가 null 이면 그 브랜치가 아직 없어야 한다.
 * 원격이 그 사이 바뀌었으면 git 이 거부하고 아무것도 덮어쓰지 않는다.
 */
export function leasePush(cwd, branch, expectedSha, { remote = 'origin' } = {}) {
  const ref = `refs/heads/${branch}`;
  return pushTracked(cwd, remote, [`--force-with-lease=${ref}:${expectedSha ?? ''}`, `HEAD:${ref}`], { [ref]: git(cwd, ['rev-parse', 'HEAD']).out });
}

/**
 * remote 의 push URL 로 push 하고, 성공하면 원격 추적 ref 를 git-admin lock 안에서 맞춘다.
 * 원격 이름으로 push 하면 git 이 lock 밖에서 추적 ref 를 바꿔 다른 프로세스의 fetch 와 `cannot lock ref` 로 부딪힌다(#320).
 * 네트워크 push 는 lock 밖에서 한다. updates 는 { 'refs/heads/<b>': push 한 sha | null(삭제) } 이다.
 * 추적 ref 는 기본 fetch refspec(refs/heads/* → refs/remotes/<remote>/*)일 때만, 앞으로만 움직인다.
 * 먼저 push 한 프로세스가 lock 을 늦게 잡아도 뒤에 받아 온 값을 옛 커밋으로 되돌리지 않는다. 남은 차이는 다음 fetch 가 맞춘다.
 */
export function pushTracked(cwd, remote, args, updates) {
  const url = git(cwd, ['remote', 'get-url', '--push', remote]);
  if (url.code !== 0) return url;
  const pushed = git(cwd, ['push', url.out, ...args]);
  if (pushed.code !== 0) return pushed;
  const specs = git(cwd, ['config', '--get-all', `remote.${remote}.fetch`]).out.split('\n');
  if (!specs.some((spec) => spec.replace(/^\+/, '') === `refs/heads/*:refs/remotes/${remote}/*`)) return pushed;
  // push 는 이미 끝났다. 추적 ref 는 다음 fetch 가 맞추므로, 맞추지 못해도 push 를 실패로 보고하지 않는다.
  try {
    withLocks([{ scope: 'git-admin' }], () => updateTracking(cwd, remote, updates), { cwd, operation: 'push tracking refs' });
  } catch (error) {
    return { ...pushed, trackingError: error.message };
  }
  return pushed;
}

function updateTracking(cwd, remote, updates) {
  for (const [ref, sha] of Object.entries(updates)) {
    const tracking = ref.replace(/^refs\/heads\//, `refs/remotes/${remote}/`);
    const current = git(cwd, ['rev-parse', '--verify', '--quiet', tracking]).out;
    if (!sha) git(cwd, ['update-ref', '-d', tracking]);
    else if (!current || git(cwd, ['merge-base', '--is-ancestor', current, sha]).code === 0) git(cwd, ['update-ref', tracking, sha]);
  }
}

/**
 * 현재 브랜치를 force 없이 push 한다. 원격 head 가 로컬 HEAD 의 조상이 아니면 push 하지 않고 held 를 돌려준다.
 * 조상 확인 뒤 원격이 바뀌어도 force 가 아니므로 git 이 non-fast-forward 로 거부한다.
 */
export function pushBranch(cwd, { remote = 'origin' } = {}) {
  const branch = git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out;
  if (!branch) return { pushed: false, error: 'HEAD 가 브랜치가 아니다(detached). 브랜치에서 실행한다' };
  const localSha = git(cwd, ['rev-parse', 'HEAD']).out;
  const remoteSha = remoteBranchHead(cwd, branch, remote);
  if (remoteSha && remoteSha !== localSha) {
    let relation = historyRelation(cwd, remoteSha, localSha);
    if (relation === 'unknown') {
      withLocks([{ scope: 'git-admin' }], () => git(cwd, ['fetch', '--quiet', remote, `refs/heads/${branch}`]), { cwd, operation: 'branch-push fetch' });
      relation = historyRelation(cwd, remoteSha, localSha);
    }
    if (relation === 'rewritten' && historyRelation(cwd, localSha, remoteSha) === 'appended') {
      return { held: true, holdCode: 'REMOTE_AHEAD', hint: HINT.REMOTE_AHEAD, pushed: false, branch, localSha, remoteSha };
    }
    if (relation === 'unknown') {
      return {
        held: true, holdCode: 'REMOTE_HISTORY_UNVERIFIED', hint: HINT.REMOTE_HISTORY_UNVERIFIED, pushed: false, branch, localSha, remoteSha,
      };
    }
    if (relation === 'rewritten') {
      const remoteOnly = git(cwd, ['log', '--format=%H %an %s', `${localSha}..${remoteSha}`]).out.split('\n').filter(Boolean);
      return {
        held: true,
        holdCode: 'REMOTE_HISTORY_REWRITE',
        hint: HINT.REMOTE_HISTORY_REWRITE,
        pushed: false,
        branch,
        localSha,
        remoteSha,
        remoteOnlyCommits: remoteOnly,
        revalidate: [...REWRITE_REVALIDATE],
        forcePushCommand: ['git', 'push', `--force-with-lease=refs/heads/${branch}:${remoteSha}`, remote, `HEAD:refs/heads/${branch}`]
          .map(shellQuote).join(' '),
      };
    }
  }
  const ref = `refs/heads/${branch}`;
  const p = pushTracked(cwd, remote, [`${ref}:${ref}`], { [ref]: localSha });
  if (p.code !== 0) return { pushed: false, branch, localSha, remoteSha, error: p.err || p.out };
  // `push -u` 가 하던 upstream 기록이다. .git/config 쓰기라 lock 안에서 한다.
  try {
    withLocks([{ scope: 'git-admin' }], () => {
      git(cwd, ['config', `branch.${branch}.remote`, remote]);
      git(cwd, ['config', `branch.${branch}.merge`, ref]);
    }, { cwd, operation: 'branch-push upstream' });
  } catch (error) {
    return { pushed: true, branch, localSha, remoteSha, upstreamError: error.message };
  }
  return { pushed: true, branch, localSha, remoteSha };
}

/** `branch-push` 하위 명령. held 는 phase 와 같은 exit 3, push 실패는 exit 1 이다. */
export function runBranchPushCli(cwd) {
  let result;
  try {
    result = pushBranch(cwd);
  } catch (error) {
    result = { pushed: false, error: error.message };
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.held) process.exit(3);
  if (!result.pushed) process.exit(1);
}
