// !!! SHARED MODULE — edit tools/shared/issue-history.mjs only !!!
/**
 * issue-history.mjs — history rewrite 감지와 force push 거버넌스 (#212, 설계 16.6).
 *
 * SAMSARA 스크립트는 원격 history 를 다시 쓰지 않는다. 작업 브랜치 push 는 원격 head 가 로컬 HEAD 의
 * 조상일 때만 force 없이 하고, 아니면 held 로 멈춘다. force push 가 필요하면 사람이 승인하고, 직접 확인한
 * 원격 SHA 를 명시한 lease 로 실행한다. 스킬 밖에서 실행한 force push 는 막지 못하므로 리뷰·승인 때 기록한
 * SHA 와 지금 SHA 의 관계로 감지하고 재검증 대상을 알린다. 강제는 서버 측 branch protection 의 몫이다.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';

/** 허용된 rewrite 뒤 다시 검증해야 하는 상태(설계 16.6). */
export const REWRITE_REVALIDATE = Object.freeze(['review', 'evidence', 'pr-head', 'merge-approval', 'ci']);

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
  return git(cwd, ['push', `--force-with-lease=${ref}:${expectedSha ?? ''}`, remote, `HEAD:${ref}`]);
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
      git(cwd, ['fetch', '--quiet', remote, `refs/heads/${branch}`]);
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
  const p = git(cwd, ['push', '-u', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
  if (p.code !== 0) return { pushed: false, branch, localSha, remoteSha, error: p.err || p.out };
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
