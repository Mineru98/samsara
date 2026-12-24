/**
 * issue-merge-sweep.mjs — merge 된 워크트리를 merge 한 주체와 상관없이 한 번에 정리한다(#617).
 *
 *   cleanup-merged [<n>...] [--dry-run]
 *
 * 지워도 되는지는 여기서 정하지 않는다. 건마다 단건 `cleanup` 을 자식 프로세스로 불러 같은 판정·lock·Journal 을 쓴다.
 * 자식이 실패해도 나머지를 계속한다. 여기서 직접 지우는 것은 폴더가 없는 워크트리 등록과 남은 base-tree 뿐이다.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  detectBase, git, inferIssue, parseIssueNumber, removeTemporaryWorktree, run, WORKSPACE_DIR,
} from './issue-common.mjs';
import { closeHerdrWorkspace, herdrWorktreeBusy } from './herdr-worktree.mjs';
import { repoIdentity, withLocks } from './issue-lock.mjs';
import { mergesInFlight, SchedulerError } from './issue-merge-scheduler.mjs';
import { redact } from './issue-redact.mjs';
import { gitHost } from './issue-tracker.mjs';
import { isWithin, nativeGitProvider } from './worktree-provider.mjs';

/** 단건 cleanup 의 원격 보존 사유 중 merge 뒤 추가 커밋이 있거나 없다고 확인하지 못한 것. 일괄 정리는 이때 로컬도 남긴다. */
export const REMOTE_MOVED = '원격 브랜치 HEAD 가 merge 된 head 와 다름';
export const REMOTE_UNREAD = '원격 브랜치를 조회하지 못함';
export const PR_UNREAD = 'PR·이슈 본문을 확인하지 못해 원격 브랜치를 남김';
const EXTRA_COMMITS = [REMOTE_MOVED, REMOTE_UNREAD, PR_UNREAD];

const PROTECTED = /^(?:main|master|dev)$|^release\/|^evidence\/issue-/;

/** 어느 브랜치·태그·원격 추적 ref 도 이 커밋을 담고 있지 않은지. detached 워크트리를 지우면 잃는다. */
const unreferenced = (root, head) => !git(['for-each-ref', '--count=1', '--contains', head], { cwd: root }).out;
const UNREFERENCED = '어느 브랜치에도 없는 커밋을 가리킴';

export const SUBMODULES = '등록에 서브모듈 저장소가 남아 있음';
const STAGED = 'stage 된 변경이 있거나 확인하지 못함';

const absent = (p) => !lstatSync(p, { throwIfNoEntry: false });

/**
 * 워크트리의 등록(`<git-common-dir>/worktrees/<이름>`)에만 있어 등록을 지우면 함께 사라지는 것.
 * staged 는 index 에만 있는 변경으로 `git status --porcelain` 과 같은 `X  경로` 줄 배열이고, 확인하지 못하면 null 이다.
 * 비어 있지 않은 서브모듈 저장소(modules)가 있으면 push 안 한 커밋이 있는지 여기서 가리지 않고 확인하지 못한 것으로 본다.
 */
function registrationState(root, target) {
  const dir = path.join(repoIdentity(root), 'worktrees');
  const admin = readdirSync(dir).map((name) => path.join(dir, name)).find((at) => {
    const link = path.join(at, 'gitdir');
    return existsSync(link) && path.resolve(at, readFileSync(link, 'utf8').trim()) === path.join(target, '.git');
  });
  if (!admin) return { staged: null, submodules: false };
  const modules = path.join(admin, 'modules');
  if (existsSync(modules) && readdirSync(modules).length) return { staged: null, submodules: true };
  if (!existsSync(path.join(admin, 'index'))) return { staged: [], submodules: false };
  const r = git([`--git-dir=${admin}`, 'diff-index', '--cached', '--name-status', '--no-renames', 'HEAD'], { cwd: root });
  return { staged: r.code === 0 ? r.out.split('\n').filter(Boolean).map((line) => line.replace('\t', '  ')) : null, submodules: false };
}

/** 등록은 남았는데 폴더가 없는 워크트리의 등록 정보와 registrationState. 폴더가 있거나, 등록이 없거나, 경로를 읽을 권한이 없으면 null 이다. */
export function missingWorktree(root, target) {
  try {
    if (!absent(target)) return null;
  } catch {
    return null;
  }
  const parent = path.dirname(target);
  const real = path.join(existsSync(parent) ? realpathSync(parent) : parent, path.basename(target));
  const entry = nativeGitProvider.list({ repositoryRoot: root }).slice(1).find((w) => w.path === target || w.path === real);
  return entry ? { ...entry, ...registrationState(root, entry.path) } : null;
}

/** 폴더가 없는 워크트리의 등록을 지우면 잃는 것이 있으면 그 사유. entry 는 missingWorktree 의 결과다. */
function registrationKept(entry) {
  if (entry?.submodules) return SUBMODULES;
  return entry?.staged?.length === 0 ? null : STAGED;
}

/** 폴더가 없는 워크트리의 등록만 지운다. 브랜치는 건드리지 않는다. reason 이 null 이면 지운 것이다. */
export function removeRegistration(root, target) {
  const reason = withLocks([{ scope: 'git-admin' }], () => {
    const entry = missingWorktree(root, target);
    if (!entry) return '폴더가 다시 생겼거나 등록이 이미 없음';
    const why = registrationKept(entry);
    if (why) return why;
    const r = git(['worktree', 'remove', '--', target], { cwd: root });
    return r.code === 0 ? null : r.err || r.out || `git worktree remove exit ${r.code}`;
  }, { cwd: root, operation: 'issue-merge cleanup-merged' });
  return { reason, herdrWorkspace: reason ? null : closeHerdrWorkspace(root, target) };
}

/**
 * 주 체크아웃을 뺀 워크트리를 정리 관점으로 나눈다. 읽기만 한다. issues(번호 문자열 배열)를 주면 그 이슈와 base-tree 만 본다.
 * 반환: `[{ path, branch, head, locked, issue, pr, kind, reason }]`. pr 은 `{ number, state, url }` 또는 null.
 *   kind = 'merged'     PR 이 MERGED 다(merge 한 주체는 가리지 않는다)
 *          'missing'    폴더가 사라지고 등록만 남았다
 *          'base-tree'  issue-merge 가 만든 임시 워크트리
 *          'kept'       대상이 아니다. 이유는 reason
 */
export function sweepTargets(root, { issues = null } = {}) {
  const base = detectBase(root, 'origin', undefined, { persist: false });
  const all = nativeGitProvider.list({ repositoryRoot: root });
  const helperDirs = all.map((w) => path.join(w.path, WORKSPACE_DIR, 'merge'));
  const targets = [];
  for (const { path: at, branch, head, locked } of all.slice(1)) {
    const issue = inferIssue(branch);
    const item = { path: at, branch, head, locked, issue, pr: null, kind: 'kept', reason: null };
    if (helperDirs.some((dir) => at === path.join(dir, 'base'))) {
      targets.push({ ...item, kind: 'base-tree' });
      continue;
    }
    if (issues && !issues.includes(issue)) continue;
    if (branch && (branch === base || PROTECTED.test(branch))) {
      targets.push({ ...item, reason: '정리 대상에서 빼는 브랜치' });
      continue;
    }
    let missing;
    try {
      missing = absent(at);
    } catch (error) {
      targets.push({ ...item, reason: `경로를 읽지 못함(${error.code ?? error.message})` });
      continue;
    }
    if (missing) item.kind = 'missing';
    if (!issue) item.reason = '브랜치에서 이슈 번호를 읽을 수 없음';
    else {
      const found = gitHost.prLookup(branch, { cwd: root });
      item.pr = found.pr && { number: found.pr.number, state: found.pr.state, url: found.pr.url ?? null };
      if (found.error) item.reason = `PR 을 조회하지 못함(${found.error})`;
      else if (!found.pr) item.reason = 'PR 이 없음';
      else if (found.pr.state !== 'MERGED') item.reason = `PR 이 merge 되지 않음(${found.pr.state})`;
      else if (!missing) item.kind = 'merged';
    }
    targets.push(item);
  }
  // base-tree 를 안에 품은 워크트리는 남는다. 먼저 치우면 dry-run 이 남긴다고 한 그 워크트리가 실제 실행에서 지워지므로 마지막에 둔다.
  return targets.sort((a, b) => Number(a.kind === 'base-tree') - Number(b.kind === 'base-tree'));
}

const NESTED_REPO = 'base-tree 안에 다른 Git 저장소가 있음';
const baseTreeUnread = (error) => `base-tree 폴더를 읽지 못함(${error.code ?? error.message})`;
const sameDirectory = (a, b) => a.isDirectory() && b.isDirectory() && a.dev === b.dev && a.ino === b.ino;

function checkDirectory(at, expected) {
  if (!sameDirectory(lstatSync(at), expected) || !realpathSync.native(at, { encoding: 'buffer' }).equals(at)) {
    throw new Error('폴더가 바뀌었거나 심볼릭 링크임');
  }
}

/** 인덱스나 ignore 규칙과 무관하게 실제 폴더만 훑고, .git 파일의 내용은 읽지 않는다. */
function hasNestedRepository(top, expected) {
  const sep = Buffer.from(path.sep);
  const dotGit = Buffer.from('.git');
  const child = (dir, name) => Buffer.concat([dir, sep, name]);
  const visit = (at, original, isTop) => {
    let fd;
    try {
      let dir = at;
      if (process.platform === 'linux') {
        // 열린 부모 폴더 기준으로 자식을 열어, 검사한 부모가 링크로 교체돼도 밖으로 나가지 않는다.
        fd = openSync(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        if (!sameDirectory(fstatSync(fd), original)) throw new Error('검사 중 폴더가 바뀜');
        dir = Buffer.from(`/proc/self/fd/${fd}`);
      } else checkDirectory(at, original);

      const entries = readdirSync(dir, { encoding: 'buffer', withFileTypes: true });
      if (fd === undefined) checkDirectory(at, original);
      if (!isTop) {
        const marker = lstatSync(child(dir, dotGit), { throwIfNoEntry: false });
        if (marker?.isDirectory() || marker?.isFile()) return true;
        // bare 저장소는 .git 없이 자체 폴더에 HEAD, objects, refs 를 둔다.
        const has = (name, type) => {
          const key = Buffer.from(name);
          return entries.some((e) => e.name.equals(key) && (e[type]() || e.isSymbolicLink()));
        };
        if (has('HEAD', 'isFile') && has('objects', 'isDirectory') && has('refs', 'isDirectory')) return true;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || (isTop && entry.name.equals(dotGit))) continue;
        const next = child(dir, entry.name);
        if (visit(next, lstatSync(next), false)) return true;
      }
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
  return visit(top, expected, true);
}

/** base-tree 를 지우면 안 되는 사유. 진행 중인 merge 가 쓰고 있을 수 있다. */
function baseTreeBusy(root, target) {
  if (target.locked) return '잠긴 워크트리';
  const all = nativeGitProvider.list({ repositoryRoot: root });
  const head = all.find((w) => w.path === target.path)?.head;
  if (!head) return '등록이 이미 없음';
  // 안쪽 워크트리는 gitignore 대상 폴더에 있어 바깥의 git status 에 나오지 않는다.
  if (all.some((w) => w.path !== target.path && isWithin(target.path, w.path))) return '다른 워크트리를 안에 품고 있음';
  if (unreferenced(root, head)) return UNREFERENCED;
  const top = path.resolve(target.path);
  const topPath = Buffer.from(top);
  let entry;
  try {
    entry = lstatSync(topPath, { throwIfNoEntry: false });
    if (entry) checkDirectory(topPath, entry);
  } catch (error) {
    return baseTreeUnread(error);
  }
  if (entry) {
    if (isWithin(top, realpathSync(process.cwd()))) return '현재 작업 중인 워크트리';
    const status = git(['status', '--porcelain', '-uall'], { cwd: target.path });
    if (status.code !== 0) return '작업 트리 상태를 읽지 못함';
    if (status.out) return '미커밋 변경 있음';
    // 워크트리 밖 등록에만 Git 데이터가 있을 수도 있다.
    if (registrationState(root, target.path).submodules) return SUBMODULES;
  } else {
    const why = registrationKept(missingWorktree(root, target.path));
    if (why) return why;
  }
  try {
    const prs = mergesInFlight(root);
    if (prs.length) return `merge 진행 중(${prs.map((n) => `PR #${n}`).join(', ')}). 끝난 회차면 base-tree --remove 로 지운다`;
  } catch (error) {
    if (!(error instanceof SchedulerError)) throw error;
    return 'merge 진행 상태를 읽지 못함';
  }
  if (!entry) return null;
  try {
    if (hasNestedRepository(topPath, entry)) return NESTED_REPO;
    checkDirectory(topPath, entry);
    return null;
  } catch (error) {
    return baseTreeUnread(error);
  }
}

const kept = (reasons) => ({ result: 'kept', reasons });
const failed = (reason) => ({ result: 'failed', reasons: [reason] });

function sweepBaseTree(root, target, dryRun) {
  const busy = baseTreeBusy(root, target);
  if (busy) return kept([busy]);
  if (dryRun) return { result: 'would-remove', reasons: [] };
  // 판정과 제거 사이에 다른 세션이 base-tree 를 다시 쓰기 시작했을 수 있어 lock 안에서 한 번 더 본다.
  return withLocks([{ scope: 'git-admin' }], () => {
    const now = baseTreeBusy(root, target);
    if (now) return kept([now]);
    const error = removeTemporaryWorktree(root, target.path);
    return error ? failed(error) : { result: 'removed', reasons: [] };
  }, { cwd: root, operation: 'issue-merge cleanup-merged' });
}

/** 단건 cleanup 을 부른다. 결과 JSON 이 없으면 오류 첫 줄을 error 로 돌려준다. */
function single(script, target, ...extra) {
  const r = run(process.execPath, [script, 'cleanup', '--worktree', target.path, ...(target.branch ? ['--branch', target.branch] : []), ...extra]);
  try {
    return { json: JSON.parse(r.out) };
  } catch {
    return { error: (r.err || r.out).split('\n')[0] || `cleanup exit ${r.code}` };
  }
}

/** 단건 결과에서 사용자가 알아야 할 남은 것. */
function leftovers(json) {
  return [
    json.reason,
    !json.remoteBranchDeleted && json.remoteBranchReason && json.remoteBranchReason !== '원격 브랜치가 없음' && `원격 브랜치를 남김: ${json.remoteBranchReason}`,
    json.herdrWorkspace?.reason && `herdr workspace 를 닫지 않음: ${json.herdrWorkspace.reason}`,
    json.evidencePreserved === false && '증거 브랜치가 남았는지 확인하지 못함',
  ].filter(Boolean);
}

function sweepWorktree(script, target, dryRun) {
  const { json: facts, error } = single(script, target, '--dry-run');
  if (error) return failed(error);
  if (facts.holdCode) return kept([`${facts.holdCode}: ${facts.reason ?? facts.hint}`]);
  const reasons = [...facts.askReasons, ...facts.remoteKeepReasons.filter((r) => !facts.askReasons.includes(r) && EXTRA_COMMITS.includes(r))];
  if (reasons.length) return kept(reasons);
  if (dryRun) {
    // 이슈 작업 폴더의 사본은 늘 함께 지우므로 알리지 않는다. 전체 목록은 단건 cleanup --dry-run 의 ignoredFiles 에 있다.
    const ignored = facts.ignoredFiles.filter((file) => !file.startsWith(`${WORKSPACE_DIR}/`));
    return {
      result: 'would-remove',
      reasons: [
        ...facts.remoteKeepReasons.map((r) => `원격 브랜치를 남김: ${r}`),
        ...(ignored.length ? [`git 이 무시하는 파일도 함께 지움: ${ignored.slice(0, 5).join(' ')}${ignored.length > 5 ? ` 외 ${ignored.length - 5}개` : ''}`] : []),
      ],
    };
  }

  const done = single(script, target, '--head', facts.headSha);
  if (done.error) return failed(done.error);
  const { json } = done;
  if (json.holdCode === 'CLEANUP_APPROVAL_REQUIRED') return kept(json.askReasons);
  if (json.holdCode) return { ...failed(`${json.holdCode}: ${json.reason ?? json.hint}`), holdCode: json.holdCode };
  if (!json.worktreeRemoved || !json.verified) return failed(json.reason ?? '제거를 확인하지 못함');
  return {
    result: 'removed', reasons: leftovers(json), branchDeleted: json.branchDeleted, remoteBranchDeleted: json.remoteBranchDeleted,
    herdrWorkspace: json.herdrWorkspace,
  };
}

/** 폴더가 없는 등록. PR 이 merge 됐고 단건 판정을 통과하면 브랜치까지, 아니면 등록만 지우고 브랜치를 남긴다. */
function sweepMissing(root, script, target, dryRun) {
  if (target.locked) return kept(['잠긴 워크트리']);
  const only = registrationKept(missingWorktree(root, target.path));
  if (only) return kept([only]);
  let why = [target.reason];
  if (!target.reason) {
    const whole = sweepWorktree(script, target, dryRun);
    // 전에 끊긴 정리면 등록만 지운다. 그 뒤에는 단건 cleanup --recover 가 브랜치 정리를 잇는다.
    const interrupted = whole.holdCode === 'CLEANUP_RECOVERY_REQUIRED';
    if (whole.result !== 'kept' && !interrupted) return whole;
    why = interrupted ? ['전에 끊긴 정리. 브랜치는 cleanup --recover 로 잇는다'] : whole.reasons;
  }
  // 브랜치가 없으면 이 등록이 커밋을 붙잡고 있는 유일한 ref 일 수 있다.
  if (!target.branch && unreferenced(root, target.head)) return kept([UNREFERENCED]);
  const note = target.branch ? [`등록만 정리하고 브랜치를 남김: ${why.join(', ')}`] : [];
  if (dryRun) return { result: 'would-remove', reasons: note };
  const { reason, herdrWorkspace } = removeRegistration(root, target.path);
  return reason ? failed(reason) : { result: 'removed', reasons: [...note, ...leftovers({ herdrWorkspace })], herdrWorkspace };
}

const LABEL = { 'would-remove': '정리 예정', removed: '정리함', kept: '남김', failed: '실패' };

function table(items) {
  const cell = (text) => String(text).replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|');
  return [
    '| 워크트리 | 브랜치 | PR | 결과 | 내용 |',
    '| --- | --- | --- | --- | --- |',
    ...items.map((i) => `| ${[
      i.path, i.branch ?? '-', i.pr ? `#${i.pr.number}` : '-', LABEL[i.result], i.reasons.join(', ') || '-',
    ].map(cell).join(' | ')} |`),
  ].join('\n');
}

/** JSON 은 stdout, 표는 stderr 로 낸다. 실패가 하나라도 있으면 끝까지 돈 뒤 exit 1 이다. */
export function cmdCleanupMerged(root, args, { script, autoProceed }) {
  const issues = args._.length ? args._.map((n) => String(parseIssueNumber(n))) : null;
  const dryRun = Boolean(args.dryRun);
  const items = sweepTargets(root, { issues }).map((target) => {
    let outcome;
    try {
      const busy = target.kind !== 'kept' && autoProceed && herdrWorktreeBusy(root, target.path);
      if (target.kind === 'kept') outcome = kept([target.reason]);
      else if (!autoProceed) outcome = kept(['merge.autoProceed 가 false']);
      else if (busy) outcome = kept([`herdr workspace: ${busy}`]);
      else if (target.kind === 'base-tree') outcome = sweepBaseTree(root, target, dryRun);
      else if (target.kind === 'missing') outcome = sweepMissing(root, script, target, dryRun);
      else outcome = sweepWorktree(script, target, dryRun);
    } catch (error) {
      outcome = failed(error.message);
    }
    const { path: at, branch, issue, pr, kind } = target;
    return { path: at, branch, issue, pr, kind, ...outcome, reasons: outcome.reasons.map((r) => redact(String(r))) };
  });
  const count = (result) => items.filter((i) => i.result === result).length;
  console.log(JSON.stringify({
    dryRun, issues, wouldRemove: count('would-remove'), removed: count('removed'), kept: count('kept'), failed: count('failed'), items,
  }, null, 2));
  console.error(items.length ? table(items) : '정리할 워크트리가 없다.');
  if (count('failed')) process.exitCode = 1;
}
