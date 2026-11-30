/**
 * worktree-provider.mjs — Worktree Provider 계약과 Native Git 구현.
 *
 * Provider 는 승인된 계획을 실행하고 구조화된 결과를 돌려준다. 브랜치 이름·경로·배치 같은
 * 정책 결정, 사람이 읽는 출력, exit code 는 스킬 경계(issue-start.mjs)의 몫이다.
 * 실패는 throw 나 process.exit 대신 결과의 `status`·`errorCode` 로 알린다.
 *
 *   creationMode   existing-worktree | local-branch | remote-branch | new-branch
 *   status         ok | failed
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { git, WORKSPACE_DIR } from './issue-common.mjs';

export const PROVIDER_NATIVE = 'native';

export const CREATION_MODES = ['existing-worktree', 'local-branch', 'remote-branch', 'new-branch'];

function canonical(p) {
  const abs = path.resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** 깨진 심볼릭 링크도 자리를 차지한 것으로 본다. `git worktree add` 가 그렇게 판정한다. */
const occupied = (p) => Boolean(lstatSync(p, { throwIfNoEntry: false }));

const refExists = (root, ref) => git(['show-ref', '--verify', '--quiet', ref], { cwd: root }).code === 0;

/** `git worktree list --porcelain -z` 를 항목 배열로. 경로에 개행이 있어도 깨지지 않는다. */
export function parseWorktreeList(raw) {
  const entries = [];
  let entry = null;
  for (const field of String(raw).split('\0')) {
    if (field === '') {
      if (entry) entries.push(entry);
      entry = null;
      continue;
    }
    const space = field.indexOf(' ');
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? '' : field.slice(space + 1);
    if (key === 'worktree') {
      if (entry) entries.push(entry);
      entry = {
        path: value, head: null, branch: null, detached: false, bare: false, locked: false, prunable: false,
      };
    } else if (!entry) continue;
    else if (key === 'HEAD') entry.head = value;
    else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'detached' || key === 'bare' || key === 'locked' || key === 'prunable') entry[key] = true;
  }
  if (entry) entries.push(entry);
  return entries;
}

function list({ repositoryRoot }) {
  const r = git(['worktree', 'list', '--porcelain', '-z'], { cwd: repositoryRoot });
  return r.code === 0 ? parseWorktreeList(r.out) : [];
}

function findEntry(repositoryRoot, worktreePath) {
  const target = canonical(worktreePath);
  return list({ repositoryRoot }).find((e) => canonical(e.path) === target) ?? null;
}

function inspect({ repositoryRoot, worktreePath }) {
  const entry = findEntry(repositoryRoot, worktreePath);
  if (!entry) return null;
  const status = git(['status', '--porcelain=v2', '-z'], { cwd: entry.path });
  return { ...entry, dirty: status.code !== 0 || status.out !== '' };
}

function detect() {
  const r = git(['--version']);
  const version = r.code === 0 ? r.out.match(/\d+(\.\d+)+/)?.[0] ?? null : null;
  return { provider: PROVIDER_NATIVE, available: r.code === 0, version };
}

function capabilities() {
  return {
    provider: PROVIDER_NATIVE,
    creationModes: CREATION_MODES,
    reuseExisting: true,
    remoteTracking: true,
    remove: true,
    preserveBranch: true,
  };
}

function resolveMode(root, remote, branch) {
  if (refExists(root, `refs/heads/${branch}`)) return 'local-branch';
  if (refExists(root, `refs/remotes/${remote}/${branch}`)) return 'remote-branch';
  return 'new-branch';
}

/**
 * 무엇을 만들지 정한다. 읽기만 한다.
 * 기존 워크트리가 있으면 요청 경로가 달라도 그 워크트리를 쓴다.
 * `pathExists` 는 `create` 가 PATH_EXISTS 로 멈출 상태인지다. `create` 는 실행 직전에 다시 확인한다.
 */
function planCreate({ repositoryRoot, remote, branch, baseRef, worktreePath }) {
  const existing = list({ repositoryRoot }).find((e) => e.branch === branch) ?? null;
  return {
    provider: PROVIDER_NATIVE,
    repositoryRoot,
    remote,
    branch,
    baseRef,
    worktreePath,
    existingPath: existing?.path ?? null,
    pathExists: !existing && occupied(worktreePath),
    creationMode: existing ? 'existing-worktree' : resolveMode(repositoryRoot, remote, branch),
  };
}

/**
 * 계획을 실행한다. 원격을 받아온 뒤 생성 모드를 다시 판정하고, `beforeCreate` 를 부른 다음 만든다.
 * `beforeCreate(resolved)` 는 디렉터리·브랜치를 만들기 직전에 스킬 정책을 끼워 넣는 자리다.
 */
function create(plan, { beforeCreate } = {}) {
  const { repositoryRoot: root, remote, branch, baseRef } = plan;
  const requestedBaseRef = `${remote}/${baseRef}`;
  const result = (fields) => ({
    provider: PROVIDER_NATIVE,
    branch,
    path: plan.worktreePath,
    requestedBaseRef,
    headSha: null,
    creationMode: plan.creationMode,
    created: false,
    reused: false,
    verified: false,
    status: 'failed',
    errorCode: null,
    detail: null,
    warnings: [],
    ...fields,
  });

  const verify = (target, fields) => {
    const entry = findEntry(root, target);
    const ok = Boolean(entry && entry.branch === branch && !entry.detached && entry.head);
    if (!ok) {
      return result({
        ...fields,
        path: target,
        errorCode: 'POSTCONDITION_FAILED',
        detail: `워크트리 ${target} 가 브랜치 ${branch} 를 체크아웃한 상태로 확인되지 않습니다`,
      });
    }
    return result({ ...fields, path: entry.path, headSha: entry.head, verified: true, status: 'ok' });
  };

  if (plan.creationMode === 'existing-worktree') {
    return verify(plan.existingPath, { reused: true });
  }
  if (occupied(plan.worktreePath)) {
    return result({ errorCode: 'PATH_EXISTS', detail: `경로가 이미 존재한다: ${plan.worktreePath}` });
  }

  const step = (args) => {
    const r = git(args, { cwd: root });
    return r.code === 0 ? null : `git ${args.join(' ')} 실패: ${r.err || r.out}`;
  };
  const fetchError = step(['fetch', remote, baseRef, '--prune']);
  if (fetchError) return result({ errorCode: 'FETCH_FAILED', detail: fetchError });

  const creationMode = resolveMode(root, remote, branch);
  beforeCreate?.({ ...plan, creationMode });
  mkdirSync(path.dirname(plan.worktreePath), { recursive: true });

  const wt = plan.worktreePath;
  const addArgs = {
    'local-branch': ['worktree', 'add', wt, branch],
    'remote-branch': ['worktree', 'add', '--track', '-b', branch, wt, `${remote}/${branch}`],
    'new-branch': ['worktree', 'add', '-b', branch, wt, requestedBaseRef],
  }[creationMode];
  const addError = step(addArgs);
  if (addError) return result({ creationMode, errorCode: 'ADD_FAILED', detail: addError });

  return verify(wt, { creationMode, created: true });
}

/** 제거 가능 여부를 판정한다. 읽기만 한다. `blockers` 가 비어 있어야 remove 가 실행된다. */
function planRemove({ repositoryRoot, worktreePath, expectedBranch, preserveBranch = true }) {
  const entries = list({ repositoryRoot });
  const entry = inspect({ repositoryRoot, worktreePath });
  const blockers = [];
  if (!entry) blockers.push('NOT_A_WORKTREE');
  else {
    if (entries[0] && canonical(entries[0].path) === canonical(entry.path)) blockers.push('MAIN_CHECKOUT');
    if (expectedBranch && entry.branch !== expectedBranch) blockers.push('BRANCH_MISMATCH');
    if (entry.dirty) blockers.push('DIRTY');
    if (entry.locked) blockers.push('LOCKED');
    // .issue/ 는 gitignore 대상이라 dirty 로 잡히지 않는데 git worktree remove 는 --force 없이도 지운다.
    if (existsSync(path.join(entry.path, WORKSPACE_DIR))) blockers.push('ISSUE_DATA');
  }
  return {
    provider: PROVIDER_NATIVE,
    repositoryRoot,
    worktreePath: entry?.path ?? worktreePath,
    branch: entry?.branch ?? null,
    headSha: entry?.head ?? null,
    preserveBranch,
    blockers,
  };
}

/** 깨끗하고 `.issue/` 자료가 없는 워크트리만 지운다(--force 없음). 브랜치는 preserveBranch 가 false 일 때만 `-d` 로 지운다. */
function remove(plan) {
  const { repositoryRoot: root, worktreePath, branch, preserveBranch } = plan;
  const result = (fields) => ({
    provider: PROVIDER_NATIVE,
    worktreeRemoved: false,
    branchDeleted: false,
    verified: false,
    status: 'failed',
    errorCode: null,
    detail: null,
    warnings: [],
    ...fields,
  });
  if (plan.blockers.length) return result({ errorCode: plan.blockers[0], detail: plan.blockers.join(',') });

  const removed = git(['worktree', 'remove', worktreePath], { cwd: root });
  if (removed.code !== 0) return result({ errorCode: 'REMOVE_FAILED', detail: removed.err || removed.out });

  const warnings = [];
  let branchDeleted = false;
  if (!preserveBranch && branch) {
    const deleted = git(['branch', '-d', branch], { cwd: root });
    if (deleted.code === 0) branchDeleted = true;
    else warnings.push(`브랜치 ${branch} 를 지우지 않았습니다: ${deleted.err || deleted.out}`);
  }

  const gone = !inspect({ repositoryRoot: root, worktreePath }) && !existsSync(worktreePath);
  const verified = gone && (!branchDeleted || !refExists(root, `refs/heads/${branch}`));
  return result({
    worktreeRemoved: gone,
    branchDeleted,
    verified,
    status: verified ? 'ok' : 'failed',
    errorCode: verified ? null : 'POSTCONDITION_FAILED',
    warnings,
  });
}

/** 저장소와 워크트리 목록이 Provider 가 다룰 수 있는 상태인지 본다. */
function healthCheck({ repositoryRoot }) {
  const tool = detect();
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: repositoryRoot });
  const listed = git(['worktree', 'list', '--porcelain', '-z'], { cwd: repositoryRoot });
  const problems = [];
  if (!tool.available) problems.push('GIT_UNAVAILABLE');
  if (commonDir.code !== 0) problems.push('NOT_A_REPOSITORY');
  if (listed.code !== 0) problems.push('WORKTREE_LIST_FAILED');
  const entries = listed.code === 0 ? parseWorktreeList(listed.out) : [];
  return {
    provider: PROVIDER_NATIVE,
    ok: problems.length === 0,
    gitVersion: tool.version,
    gitCommonDir: commonDir.code === 0 ? commonDir.out : null,
    prunable: entries.filter((e) => e.prunable).map((e) => e.path),
    problems,
  };
}

export const nativeGitProvider = Object.freeze({
  id: PROVIDER_NATIVE,
  detect,
  capabilities,
  planCreate,
  create,
  list,
  inspect,
  planRemove,
  remove,
  healthCheck,
});
