/**
 * worktree-provider.mjs — Worktree Provider 계약과 Native Git·Worktrunk 구현.
 *
 * Provider 는 승인된 계획을 실행하고 구조화된 결과를 돌려준다. 브랜치 이름·경로·배치 같은
 * 정책 결정, 사람이 읽는 출력, exit code 는 스킬 경계(issue-start.mjs)의 몫이다.
 * 실패는 throw 나 process.exit 대신 결과의 `status`·`errorCode` 로 알린다.
 *
 *   creationMode   existing-worktree | local-branch | remote-branch | new-branch
 *   status         ok | failed
 *
 * 두 Provider 는 생성·제거의 공통 단계(받아오기, 기대 SHA 해석, postcondition)를 공유하고
 * 실제로 만들고 지우는 명령만 다르다. postcondition 은 언제나 Native Git 출력으로 확인한다.
 * 생성의 받아오기부터 postcondition 까지, 제거의 재확인부터 postcondition 까지는 git-admin lock 안에서 한다.
 * 다른 프로세스의 생성·제거와 겹치면 Git 이 config lock 충돌이나 만드는 중인 워크트리 HEAD 로 실패한다(#263).
 * Worktrunk 판정 근거는 docs/architecture/0.4.0/04-worktrunk-capability-matrix.md 와 scripts/probe-worktrunk.mjs 실측이다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, issueWorkFiles, run, WORKSPACE_DIR } from './issue-common.mjs';
import { readWorktreeList, withLocks } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';
import { closeHerdrWorkspace } from './herdr-worktree.mjs';

export const PROVIDER_NATIVE = 'native';
export const PROVIDER_WORKTRUNK = 'worktrunk';

export const CREATION_MODES = ['existing-worktree', 'local-branch', 'remote-branch', 'new-branch'];

/** 실제 경로. 이미 지워진 경로는 부모를 실제 경로로 풀어 같은 위치가 같은 문자열이 되게 한다. */
function canonical(p) {
  const abs = path.resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    try {
      return path.join(realpathSync(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}

/** 깨진 심볼릭 링크도 자리를 차지한 것으로 본다. `git worktree add` 가 그렇게 판정한다. */
const occupied = (p) => Boolean(lstatSync(p, { throwIfNoEntry: false }));

const refExists = (root, ref) => git(['show-ref', '--verify', '--quiet', ref], { cwd: root }).code === 0;

const revParse = (cwd, rev) => {
  const r = git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd });
  return r.code === 0 ? r.out : null;
};

const commonDir = (cwd) => {
  const r = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
  return r.code === 0 ? canonical(r.out) : null;
};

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
  const r = readWorktreeList(repositoryRoot, ['-z']);
  return r.code === 0 ? parseWorktreeList(r.out) : [];
}

function findEntry(repositoryRoot, worktreePath) {
  const target = canonical(worktreePath);
  return list({ repositoryRoot }).find((e) => canonical(e.path) === target) ?? null;
}

/** discardIssueData 면 untracked 작업 파일(issueWorkFiles)은 워크트리와 함께 버릴 것이라 dirty 로 세지 않고 workFiles 로 돌려준다. */
function inspect({ repositoryRoot, worktreePath }, { discardIssueData = false } = {}) {
  const entry = findEntry(repositoryRoot, worktreePath);
  if (!entry) return null;
  const status = git(['status', '--porcelain', '-z', '-uall'], { cwd: entry.path });
  const lines = status.out.split('\0').filter(Boolean);
  const workFiles = discardIssueData && status.code === 0 ? issueWorkFiles(lines) : [];
  return { ...entry, dirty: status.code !== 0 || lines.length > workFiles.length, workFiles };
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

/** 생성 모드별로 새 워크트리 HEAD 가 가리켜야 할 커밋. 신규 브랜치는 이 SHA 가 기대 base SHA 다. */
const START_REF = {
  'new-branch': ({ remote, baseRef }) => `${remote}/${baseRef}`,
  'remote-branch': ({ remote, branch }) => `${remote}/${branch}`,
  'local-branch': ({ branch }) => `refs/heads/${branch}`,
};

/**
 * 무엇을 만들지 정한다. 읽기만 한다.
 * 기존 워크트리가 있으면 요청 경로가 달라도 그 워크트리를 쓴다.
 * `pathExists` 는 `create` 가 PATH_EXISTS 로 멈출 상태인지다. `create` 는 실행 직전에 다시 확인한다.
 */
function planCreateWith(provider) {
  return ({ repositoryRoot, remote, branch, baseRef, worktreePath }) => {
    const existing = list({ repositoryRoot }).find((e) => e.branch === branch) ?? null;
    return {
      provider,
      repositoryRoot,
      remote,
      branch,
      baseRef,
      worktreePath,
      existingPath: existing?.path ?? null,
      pathExists: !existing && occupied(worktreePath),
      creationMode: existing ? 'existing-worktree' : resolveMode(repositoryRoot, remote, branch),
    };
  };
}

/**
 * 생성 결과를 Native Git 출력으로 확인한다(설계 10.8, 14.6). 어긋난 항목을 문장으로 돌려준다.
 * 같은 저장소, 실제 경로 등록, 브랜치, detached 아님, HEAD, remote-branch 의 upstream 을 본다.
 * expectedSha 가 null 이면(기존 워크트리 재사용) HEAD 는 비교하지 않는다. 재사용은 기준 SHA 를 가정하지 않는다.
 */
function postconditionProblems(root, { remote, branch, creationMode, expectedSha }, target) {
  const entry = findEntry(root, target);
  if (!entry) return { entry, problems: [`${target} 가 이 저장소의 워크트리로 등록되지 않았다`] };
  const problems = [];
  if (entry.detached || entry.branch !== branch) problems.push(`브랜치 ${branch} 가 아니라 ${entry.branch ?? 'detached HEAD'} 다`);
  if (!entry.head) problems.push('HEAD 를 읽지 못했다');
  else if (expectedSha && entry.head !== expectedSha) problems.push(`HEAD ${entry.head} 가 기대 SHA ${expectedSha} 와 다르다`);
  if (commonDir(entry.path) !== commonDir(root)) problems.push(`${entry.path} 가 다른 저장소를 가리킨다`);
  if (creationMode === 'remote-branch') {
    const upstream = ['remote', 'merge'].map((key) => git(['config', '--get', `branch.${branch}.${key}`], { cwd: root }).out);
    if (upstream[0] !== remote || upstream[1] !== `refs/heads/${branch}`) {
      problems.push(`upstream 이 ${remote}/${branch} 가 아니다 (${upstream.filter(Boolean).join(' ') || '없음'})`);
    }
  }
  return { entry, problems };
}

/** 실패 뒤 실제 상태를 다시 본다. 브랜치·워크트리·경로 중 하나라도 생겼거나 모르면 복구 대상이다. */
function leftovers(root, { branch, worktreePath, creationMode }) {
  try {
    const branchCreated = creationMode !== 'local-branch' && refExists(root, `refs/heads/${branch}`);
    return branchCreated || Boolean(findEntry(root, worktreePath)) || occupied(worktreePath);
  } catch {
    return true;
  }
}

/**
 * 계획을 실행하는 create 를 만든다. `add(resolved)` 만 Provider 마다 다르다.
 * 원격을 받아온 뒤 생성 모드와 기대 SHA 를 다시 정하고, `beforeCreate(resolved)` 를 부른 다음 만든다.
 * 받아오기 실패는 로컬 브랜치를 쓸 때만 `warnings` 로 낮춘다. 나머지 모드는 원격 기준이 필요하다.
 * `beforeCreate` 는 디렉터리·브랜치를 만들기 직전에 스킬 정책을 끼워 넣는 자리다.
 * 실행이 시작된 뒤의 실패는 다른 Provider 로 다시 시도하지 않는다. 남은 상태를 `recoveryRequired` 로 알린다.
 */
function createWith(provider, add) {
  return (plan, { beforeCreate } = {}) => {
    const { repositoryRoot: root, remote, branch, baseRef } = plan;
    const result = (fields) => ({
      provider,
      branch,
      path: plan.worktreePath,
      requestedBaseRef: `${remote}/${baseRef}`,
      expectedBaseSha: null,
      headSha: null,
      creationMode: plan.creationMode,
      created: false,
      reused: false,
      verified: false,
      status: 'failed',
      errorCode: null,
      detail: null,
      recoveryRequired: false,
      warnings: [],
      ...fields,
    });

    const verify = (target, fields, expectedSha) => {
      const { entry, problems } = postconditionProblems(root, { remote, branch, creationMode: fields.creationMode, expectedSha }, target);
      if (problems.length) {
        return result({
          ...fields,
          path: target,
          errorCode: 'POSTCONDITION_FAILED',
          detail: `워크트리 ${target}: ${problems.join('; ')}`,
          recoveryRequired: Boolean(fields.created),
        });
      }
      return result({ ...fields, path: entry.path, headSha: entry.head, verified: true, status: 'ok' });
    };

    if (plan.creationMode === 'existing-worktree') {
      return verify(plan.existingPath, { reused: true, creationMode: 'existing-worktree' }, null);
    }
    if (occupied(plan.worktreePath)) {
      return result({ errorCode: 'PATH_EXISTS', detail: `경로가 이미 존재한다: ${plan.worktreePath}` });
    }

    return withLocks([{ scope: 'git-admin' }], () => {
      const fetchArgs = ['fetch', remote, baseRef, '--prune'];
      const fetched = git(fetchArgs, { cwd: root });
      const fetchError = fetched.code === 0 ? null : `git ${fetchArgs.join(' ')} 실패: ${fetched.err || fetched.out}`;
      const creationMode = resolveMode(root, remote, branch);
      if (fetchError && creationMode !== 'local-branch') {
        return result({ creationMode, errorCode: 'FETCH_FAILED', detail: fetchError });
      }
      const warnings = fetchError ? [fetchError] : [];
      const startRef = START_REF[creationMode](plan);
      const expectedBaseSha = revParse(root, startRef);
      if (!expectedBaseSha) {
        return result({ creationMode, errorCode: 'BASE_UNRESOLVED', detail: `${startRef} 를 커밋으로 해석하지 못했다`, warnings });
      }

      const resolved = { ...plan, creationMode, expectedBaseSha };
      beforeCreate?.(resolved);
      mkdirSync(path.dirname(plan.worktreePath), { recursive: true });

      const failure = add(resolved);
      if (failure) {
        return result({
          creationMode, expectedBaseSha, ...failure, warnings, recoveryRequired: failure.errorCode === 'PROVIDER_TIMEOUT' || leftovers(root, resolved),
        });
      }
      return verify(plan.worktreePath, { creationMode, expectedBaseSha, created: true, warnings }, expectedBaseSha);
    }, { cwd: root, operation: `${provider} create` });
  };
}

function nativeAdd({ repositoryRoot: root, remote, branch, baseRef, worktreePath: wt, creationMode, expectedBaseSha }) {
  if (creationMode === 'new-branch') {
    const created = git(['branch', '--no-track', branch, expectedBaseSha], { cwd: root });
    if (created.code !== 0) return { errorCode: 'ADD_FAILED', detail: `브랜치 생성 실패: ${redact(created.err || created.out)}` };
    const config = git(['config', '--get', 'branch.autoSetupMerge'], { cwd: root });
    if (config.code !== 0 && config.code !== 1) return { errorCode: 'ADD_FAILED', detail: `upstream 설정 조회 실패: ${redact(config.err || config.out)}` };
    const setting = config.code === 0 ? config.out.toLowerCase() : 'true';
    let track;
    if (setting === 'always') track = true;
    else if (setting === 'inherit') track = false;
    else if (setting === 'simple') track = branch === baseRef;
    else if (config.code === 1) track = true;
    else {
      const parsed = git(['config', '--type=bool', '--get', 'branch.autoSetupMerge'], { cwd: root });
      if (parsed.code !== 0) return { errorCode: 'ADD_FAILED', detail: `upstream 설정 조회 실패: ${redact(parsed.err || parsed.out)}` };
      track = parsed.out === 'true';
    }
    if (track) {
      const upstream = git(['branch', '--set-upstream-to', `${remote}/${baseRef}`, branch], { cwd: root });
      if (upstream.code !== 0) return { errorCode: 'ADD_FAILED', detail: `upstream 설정 실패: ${redact(upstream.err || upstream.out)}` };
    }
  }
  const args = creationMode === 'remote-branch'
    ? ['worktree', 'add', '--track', '-b', branch, wt, `${remote}/${branch}`]
    : ['worktree', 'add', wt, branch];
  const r = git(args, { cwd: root });
  if (r.code !== 0) return { errorCode: 'ADD_FAILED', detail: `git ${args.join(' ')} 실패: ${redact(r.err || r.out)}` };
  return null;
}

/** target 이 root 와 같거나 그 아래인지. 문자열 prefix 가 아니라 경로 구간으로 비교한다. */
export function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

/** 승인된 force 가 넘길 수 있는 blocker. 나머지는 대상이 틀렸다는 뜻이라 어떤 승인으로도 넘기지 않는다. */
export const FORCE_OVERRIDABLE = Object.freeze(['DIRTY', 'LOCKED']);

const ignoredFiles = (worktreePath) => {
  const r = git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: worktreePath });
  return r.code === 0 ? r.out.split('\0').filter(Boolean) : [];
};

/**
 * 미커밋 상태의 id. stage 된 index 항목 목록의 해시와 작업 트리 내용(추적 파일과 ignore 되지 않은 미추적 파일)의 tree 를 잇는다.
 * stage 된 내용이나 작업 트리 내용이 한 바이트만 바뀌어도 값이 달라진다.
 * 실제 index 의 사본으로 계산해서 index 는 바꾸지 않고, 바뀌지 않은 파일은 다시 해시하지 않는다.
 * 바뀐 파일의 blob 은 object DB 에 도달할 수 없는 객체로 남고 gc 가 치운다. 읽지 못하면 null 이다.
 */
function contentTree(worktreePath) {
  const index = git(['rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd: worktreePath });
  if (index.code !== 0) return null;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'samsara-tree-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
    if (existsSync(index.out)) copyFileSync(index.out, env.GIT_INDEX_FILE);
    else if (git(['read-tree', 'HEAD'], { cwd: worktreePath, env }).code !== 0) return null;
    // write-tree 는 충돌 항목이 있으면 실패하므로 stage 쪽은 stage 번호를 담은 index 목록으로 잰다.
    const staged = git(['ls-files', '-s', '-z'], { cwd: worktreePath, env });
    if (staged.code !== 0 || git(['add', '-A', '--', '.'], { cwd: worktreePath, env }).code !== 0) return null;
    const tree = git(['write-tree'], { cwd: worktreePath, env });
    return tree.code === 0 ? `${createHash('sha256').update(staged.out).digest('hex')}:${tree.out}` : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 제거를 시도한 뒤 경로에 남은 최상위 항목. 경로가 없으면 빈 배열이다. */
function remainingFiles(worktreePath) {
  if (!occupied(worktreePath)) return [];
  try {
    return readdirSync(worktreePath).sort();
  } catch {
    return [path.basename(worktreePath)];
  }
}

/**
 * 제거 가능 여부를 판정한다. 읽기만 한다. `blockers` 가 비어 있어야 remove 가 실행된다.
 * 대상은 요청 경로 문자열이 아니라 그 경로와 같은 디렉터리로 등록된 워크트리다. 요청 경로 자체가 symlink 면 따라가지 않는다.
 * `ignoredFiles` 는 제거하면 함께 지워지는 gitignore 대상이다. git 은 이것을 dirty 로 보지 않는다.
 * `contentTree` 는 미커밋 변경까지 담은 작업 트리 내용이다. remove 가 실행 직전에 다시 계산해 비교한다.
 */
function planRemoveWith(provider) {
  return ({
    repositoryRoot, worktreePath, expectedBranch, expectedHeadSha, preserveBranch = true, discardIssueData = false,
  }) => {
    const requestedPath = path.resolve(worktreePath);
    const entries = list({ repositoryRoot });
    const symlink = Boolean(lstatSync(requestedPath, { throwIfNoEntry: false })?.isSymbolicLink());
    const target = canonical(requestedPath);
    const found = symlink ? null : entries.find((e) => canonical(e.path) === target) ?? null;
    const entry = found && existsSync(found.path) ? inspect({ repositoryRoot, worktreePath: found.path }, { discardIssueData }) : null;
    const blockers = [];
    if (symlink) blockers.push('PATH_SYMLINK');
    else if (!entry) blockers.push('NOT_A_WORKTREE');
    else {
      if (entries[0] && canonical(entries[0].path) === target) blockers.push('MAIN_CHECKOUT');
      if (entries.some((e) => canonical(e.path) !== target && isWithin(target, canonical(e.path)))) blockers.push('NESTED_WORKTREE');
      if (expectedBranch && entry.branch !== expectedBranch) blockers.push('BRANCH_MISMATCH');
      if (expectedHeadSha && entry.head !== expectedHeadSha) blockers.push('HEAD_MISMATCH');
      if (entry.dirty) blockers.push('DIRTY');
      if (entry.locked) blockers.push('LOCKED');
      // .issue/ 는 gitignore 대상이라 dirty 로 잡히지 않는데 git worktree remove 와 wt remove(v0.83.0 실측)는 --force 없이도 지운다.
      if (!discardIssueData && existsSync(path.join(entry.path, WORKSPACE_DIR))) blockers.push('ISSUE_DATA');
      // detached 워크트리는 Native Git 영역이다(설계 14.10). Worktrunk 는 브랜치 이름으로만 지운다.
      if (provider === PROVIDER_WORKTRUNK && !entry.branch) blockers.push('DETACHED_UNSUPPORTED');
    }
    return {
      provider,
      repositoryRoot,
      requestedPath,
      worktreePath: entry?.path ?? requestedPath,
      branch: entry?.branch ?? null,
      headSha: entry?.head ?? null,
      dirty: entry?.dirty ?? null,
      workFiles: entry?.workFiles ?? [],
      locked: entry?.locked ?? null,
      contentTree: entry ? contentTree(entry.path) : null,
      ignoredFiles: entry ? ignoredFiles(entry.path) : [],
      preserveBranch,
      discardIssueData,
      blockers,
    };
  };
}

/**
 * 실행 직전에 대상과 미커밋 상태를 다시 확인한다. 승인된 Native Git force 만 DIRTY·LOCKED 를 넘길 수 있다.
 * 브랜치는 워크트리 제거와 분리된 단계로, preserveBranch 가 false 일 때만 `git branch -d` 로 지운다.
 * preserveBranch 면 제거 뒤에도 브랜치가 남아 있어야 성공이다.
 */
function removeWith(provider, drop) {
  return (plan, { force = false } = {}) => {
    const allowForce = provider === PROVIDER_NATIVE && force;
    const { repositoryRoot: root, worktreePath, branch, preserveBranch } = plan;
    const result = (fields) => ({
      provider,
      worktreeRemoved: false,
      branchDeleted: false,
      remainingFiles: [],
      verified: false,
      status: 'failed',
      errorCode: null,
      detail: null,
      recoveryRequired: false,
      warnings: [],
      ...fields,
    });
    const blocking = (blockers) => blockers.filter((code) => !allowForce || !FORCE_OVERRIDABLE.includes(code));
    const initialBlockers = blocking(plan.blockers);
    if (initialBlockers.length) return result({ errorCode: initialBlockers[0], detail: plan.blockers.join(',') });

    return withLocks([{ scope: 'git-admin' }], () => {
      const now = planRemoveWith(provider)({
        repositoryRoot: root, worktreePath: plan.requestedPath, expectedBranch: branch, expectedHeadSha: plan.headSha,
        discardIssueData: plan.discardIssueData,
      });
      const changed = blocking(now.blockers).length || now.worktreePath !== worktreePath || now.branch !== branch
        || now.headSha !== plan.headSha || now.dirty !== plan.dirty || now.locked !== plan.locked
        || !plan.contentTree || now.contentTree !== plan.contentTree;
      if (changed) {
        return result({ errorCode: 'PLAN_STALE', detail: `계획한 뒤 ${worktreePath} 의 상태가 바뀌었다` });
      }

      // git worktree remove·wt remove 는 untracked 가 있으면 --force 를 요구한다. 계획이 버리기로 한 작업 파일만 먼저 지운다.
      for (const file of plan.workFiles ?? []) {
        const target = path.join(worktreePath, file);
        if (isWithin(path.join(worktreePath, WORKSPACE_DIR), target)) rmSync(target, { force: true });
      }
      const expectedTree = plan.workFiles?.length ? contentTree(worktreePath) : plan.contentTree;
      const failure = drop(plan, { force: allowForce });
      const gone = () => !findEntry(root, worktreePath) && !occupied(worktreePath);
      const branchLost = () => Boolean(branch) && !refExists(root, `refs/heads/${branch}`);
      if (failure) {
        // 실패해도 일부가 바뀌었을 수 있다. 등록·경로·브랜치가 실행 전 그대로일 때만 복구가 필요 없다.
        // 시간 초과는 멈춘 뒤에도 하위 git 이 상태를 바꿀 수 있어 확정할 수 없다.
        const after = findEntry(root, worktreePath);
        const untouched = failure.errorCode !== 'PROVIDER_TIMEOUT'
          && after?.branch === branch && after?.head === plan.headSha && after?.locked === plan.locked
          && occupied(worktreePath) && !branchLost() && contentTree(worktreePath) === expectedTree;
        return result({
          ...failure, worktreeRemoved: gone(), remainingFiles: remainingFiles(worktreePath), recoveryRequired: !untouched,
        });
      }

      const warnings = [];
      let branchDeleted = false;
      if (!preserveBranch && branch) {
        const deleted = git(['branch', '-d', branch], { cwd: root });
        if (deleted.code === 0) branchDeleted = true;
        else warnings.push(`브랜치 ${branch} 를 지우지 않았다: ${deleted.err || deleted.out}`);
      }

      const removed = gone();
      const herdrWorkspace = removed ? closeHerdrWorkspace(root, worktreePath) : null;
      const lost = branchLost();
      const verified = removed && (preserveBranch ? !lost : (!branchDeleted || lost));
      return result({
        worktreeRemoved: removed,
        branchDeleted,
        remainingFiles: remainingFiles(worktreePath),
        verified,
        status: verified ? 'ok' : 'failed',
        errorCode: verified ? null : 'POSTCONDITION_FAILED',
        detail: verified ? null : `제거 뒤 상태가 기대와 다르다 (워크트리 제거 ${removed}, 브랜치 ${branch ?? '-'} ${lost ? '없음' : '있음'})`,
        recoveryRequired: !verified,
        warnings,
        herdrWorkspace,
      });
    }, { cwd: root, operation: `${provider} remove` });
  };
}

function nativeDrop({ repositoryRoot: root, worktreePath, dirty, locked }, { force }) {
  // git 은 dirty 면 --force 한 번, 잠겼으면 두 번을 요구한다.
  let forceFlags = [];
  if (force && locked) forceFlags = ['--force', '--force'];
  else if (force && dirty) forceFlags = ['--force'];
  const removed = git(['worktree', 'remove', ...forceFlags, '--', worktreePath], { cwd: root });
  return removed.code === 0 ? null : { errorCode: 'REMOVE_FAILED', detail: removed.err || removed.out };
}

/** 저장소와 워크트리 목록이 Provider 가 다룰 수 있는 상태인지 본다. */
function healthCheck({ repositoryRoot }) {
  const tool = detect();
  const gitCommonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: repositoryRoot });
  const listed = readWorktreeList(repositoryRoot, ['-z']);
  const problems = [];
  if (!tool.available) problems.push('GIT_UNAVAILABLE');
  if (gitCommonDir.code !== 0) problems.push('NOT_A_REPOSITORY');
  if (listed.code !== 0) problems.push('WORKTREE_LIST_FAILED');
  const entries = listed.code === 0 ? parseWorktreeList(listed.out) : [];
  return {
    provider: PROVIDER_NATIVE,
    ok: problems.length === 0,
    gitVersion: tool.version,
    gitCommonDir: gitCommonDir.code === 0 ? gitCommonDir.out : null,
    prunable: entries.filter((e) => e.prunable).map((e) => e.path),
    problems,
  };
}

export const nativeGitProvider = Object.freeze({
  id: PROVIDER_NATIVE,
  detect,
  capabilities,
  planCreate: planCreateWith(PROVIDER_NATIVE),
  create: createWith(PROVIDER_NATIVE, nativeAdd),
  list,
  inspect,
  planRemove: planRemoveWith(PROVIDER_NATIVE),
  remove: removeWith(PROVIDER_NATIVE, nativeDrop),
  healthCheck,
});

/* ------------------------------------------------------------------ Worktrunk */

/** `switch --path` 가 v0.81.0 에 들어왔다. SAMSARA layout 경로를 지키려면 이 플래그가 필요하다. */
export const WORKTRUNK_MIN_VERSION = '0.81.0';
/** 실측한 가장 높은 버전. 이보다 새 버전은 항목을 unknown 으로 돌려준다. */
export const WORKTRUNK_VERIFIED_THROUGH = '0.83.0';
export const WORKTRUNK_LIST_JSON_SCHEMA = 2;
const WORKTRUNK_TIMEOUT_MS = 120_000;
/** 테스트가 시간 초과 경로를 짧게 재현하는 자리. 양의 정수 밀리초만 받고 기본값보다 늘릴 수는 없다. */
const WORKTRUNK_TIMEOUT_ENV = 'SAMSARA_WORKTRUNK_TIMEOUT_MS';
const timeoutFrom = (env) => (/^[1-9]\d*$/.test(env[WORKTRUNK_TIMEOUT_ENV] ?? '')
  ? Math.min(Number(env[WORKTRUNK_TIMEOUT_ENV]), WORKTRUNK_TIMEOUT_MS)
  : WORKTRUNK_TIMEOUT_MS);
const WORKTRUNK_DEFAULT_COMMAND = process.platform === 'win32' ? 'git-wt' : 'wt';

/**
 * WORKTRUNK_MIN_VERSION ~ WORKTRUNK_VERIFIED_THROUGH 에서 실측한 판정. 세 버전(0.81.0·0.82.0·0.83.0)의 결과가 같다.
 *   supported    임시 저장소에서 기대대로 동작했다
 *   unsupported  플래그가 없거나(exit 2) 기대한 출력이 없다
 */
const WORKTRUNK_VERIFIED = Object.freeze({
  worktreeCreation: 'supported',
  existingBranchSwitch: 'supported',
  remoteBranchHandling: 'supported',
  customPath: 'supported',
  baseRef: 'supported',
  jsonOutput: 'supported',
  jsonSchemaVersion: 'supported',
  hookSuppression: 'supported',
  noDirectoryChange: 'supported',
  preserveBranch: 'supported',
  foregroundRemoval: 'supported',
  exitCodeSemantics: 'supported',
  dryRun: 'unsupported',
  detachedWorktree: 'unsupported',
  structuredError: 'unsupported',
});

export const WORKTRUNK_CAPABILITY_IDS = Object.freeze(Object.keys(WORKTRUNK_VERIFIED));

/** 작업마다 Worktrunk 에 맡기기 전에 supported 여야 하는 항목. 하나라도 아니면 그 작업에 Worktrunk 를 쓰지 않는다. */
export const WORKTRUNK_REQUIREMENTS = Object.freeze({
  create: Object.freeze([
    'worktreeCreation', 'existingBranchSwitch', 'remoteBranchHandling', 'customPath', 'baseRef',
    'jsonOutput', 'hookSuppression', 'noDirectoryChange', 'exitCodeSemantics',
  ]),
  remove: Object.freeze(['preserveBranch', 'foregroundRemoval', 'hookSuppression', 'jsonOutput', 'exitCodeSemantics']),
});

function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/**
 * 설치된 Worktrunk 를 찾고 버전을 판정한다. `<command> --version` 만 실행하므로 설정·저장소를 건드리지 않는다.
 * Windows 의 `wt` 는 Windows Terminal 이라 기본 명령이 `git-wt` 다.
 * installed 는 Worktrunk 로 볼 실행 파일이 있는지다. 실행 파일이 없거나 `--version` 이 Worktrunk 가 아닌 출력으로
 * 성공하면 false, `--version` 이 실패하면(0 이 아닌 exit, 시간 초과) 설치는 됐지만 쓸 수 없는 것으로 보고 true 다(#438).
 */
function detectWorktrunk({ command = WORKTRUNK_DEFAULT_COMMAND, env = process.env } = {}) {
  const r = run(command, ['--version'], { env, timeout: 5000 });
  const version = r.code === 0 ? r.out.match(/^(?:git-)?wt v?(\d+\.\d+\.\d+)\b/m)?.[1] ?? null : null;
  const result = (fields) => ({
    provider: PROVIDER_WORKTRUNK,
    command,
    available: false,
    installed: !r.missing && (r.code !== 0 || Boolean(version)),
    version,
    verified: false,
    status: 'failed',
    errorCode: null,
    detail: null,
    ...fields,
  });
  if (!version) {
    return result({
      errorCode: 'PROVIDER_UNAVAILABLE',
      detail: r.code === 0 ? `${command} --version 출력이 Worktrunk 형식이 아니다: ${r.out.split('\n')[0]}` : `${command} 를 실행하지 못했다`,
    });
  }
  if (compareVersions(version, WORKTRUNK_MIN_VERSION) < 0) {
    return result({
      available: true,
      errorCode: 'PROVIDER_VERSION_UNSUPPORTED',
      detail: `Worktrunk ${version} 은 최소 지원 버전 ${WORKTRUNK_MIN_VERSION} 보다 낮다`,
    });
  }
  return result({
    available: true,
    verified: compareVersions(version, WORKTRUNK_VERIFIED_THROUGH) <= 0,
    status: 'ok',
  });
}

/** detect 결과로 항목별 지원 여부를 돌려준다. 실측하지 않은 버전의 항목은 unknown 이고 지원으로 치지 않는다. */
function worktrunkCapabilities(detection) {
  const fill = (value) => Object.fromEntries(WORKTRUNK_CAPABILITY_IDS.map((id) => [id, value]));
  const items = detection.status !== 'ok' ? fill('unsupported') : detection.verified ? { ...WORKTRUNK_VERIFIED } : fill('unknown');
  return {
    provider: PROVIDER_WORKTRUNK,
    version: detection.version,
    minVersion: WORKTRUNK_MIN_VERSION,
    verifiedThrough: WORKTRUNK_VERIFIED_THROUGH,
    listJsonSchema: WORKTRUNK_LIST_JSON_SCHEMA,
    errorCode: detection.errorCode,
    items,
  };
}

const parseJson = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: undefined };
  }
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `wt list --format=json` 출력을 읽는다. 지원하는 스키마(2)의 envelope 만 정상으로 받는다.
 * 사용자 설정 `[list] json-schema = 1` 은 bare array 를 내므로 여기서 거른다.
 */
export function parseWorktrunkListJson(text) {
  const parsed = parseJson(text);
  if (!parsed.ok) return { status: 'failed', errorCode: 'JSON_PARSE_FAILED', schema: null, items: null };
  const value = parsed.value;
  const schema = isObject(value) ? value.schema ?? null : null;
  if (schema !== WORKTRUNK_LIST_JSON_SCHEMA || !Array.isArray(value.items)) {
    return { status: 'failed', errorCode: 'JSON_SCHEMA_UNSUPPORTED', schema, items: null };
  }
  return { status: 'ok', errorCode: null, schema, items: value.items };
}

/**
 * `wt switch --format=json` 출력. v0.81.0~v0.83.0 은 `schema` 필드 없이 `{ action, branch, path, ... }` 객체를 낸다.
 * 이 모양이 아니면 성공으로 보지 않는다. 사람이 읽는 출력은 해석하지 않는다.
 */
export function parseWorktrunkSwitchJson(text) {
  const parsed = parseJson(text);
  if (!parsed.ok) return { status: 'failed', errorCode: 'JSON_PARSE_FAILED', value: null };
  const v = parsed.value;
  const known = isObject(v) && !('schema' in v) && typeof v.action === 'string' && typeof v.branch === 'string' && typeof v.path === 'string';
  return known ? { status: 'ok', errorCode: null, value: v } : { status: 'failed', errorCode: 'JSON_SCHEMA_UNSUPPORTED', value: null };
}

/** `wt remove --format=json` 출력. 같은 버전 범위에서 `{ kind, branch, path, branch_outcome }` 배열이다. */
export function parseWorktrunkRemoveJson(text) {
  const parsed = parseJson(text);
  if (!parsed.ok) return { status: 'failed', errorCode: 'JSON_PARSE_FAILED', items: null };
  const v = parsed.value;
  const known = Array.isArray(v) && v.every((item) => isObject(item) && typeof item.kind === 'string' && typeof item.branch_outcome === 'string');
  return known ? { status: 'ok', errorCode: null, items: v } : { status: 'failed', errorCode: 'JSON_SCHEMA_UNSUPPORTED', items: null };
}

/**
 * 예측 가능한 실행 환경(설계 14.5). 사용자 설정 파일 대신 빈 설정 파일을 주고 `WORKTRUNK_*` 환경변수를 지운다.
 * 경로·hook·브랜치 삭제는 매 호출의 플래그(`--path`, `--no-hooks`, `--no-delete-branch`)로 고정한다.
 * 사용자의 Worktrunk 설정 파일은 읽지도 고치지도 않는다.
 */
function isolatedEnvironment(env) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'samsara-wt-'));
  const config = path.join(dir, 'config.toml');
  writeFileSync(config, '');
  return {
    dir,
    config,
    env: Object.fromEntries(Object.entries(env).filter(([key]) => !/^WORKTRUNK_/i.test(key))),
  };
}

/** 저장소 설정의 `worktrunk.*` 값. 키마다 값 배열이다. 읽지 못하면 null 이다. */
function readWorktrunkRepoConfig(cwd) {
  const r = git(['config', '--local', '--null', '--get-regexp', '^worktrunk\\.'], { cwd });
  if (r.code !== 0 && r.code !== 1) return null;
  const values = new Map();
  for (const entry of r.out.split('\0').filter(Boolean)) {
    const at = entry.indexOf('\n');
    const key = at < 0 ? entry : entry.slice(0, at);
    values.set(key, [...(values.get(key) ?? []), at < 0 ? 'true' : entry.slice(at + 1)]);
  }
  return values;
}

/** 실행 전과 달라진 키만 그때 값으로 되돌린다. */
function restoreWorktrunkRepoConfig(cwd, before) {
  const after = readWorktrunkRepoConfig(cwd);
  if (!after) return false;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(key) ?? [];
    if (JSON.stringify(was) === JSON.stringify(after.get(key) ?? [])) continue;
    const unset = git(['config', '--local', '--unset-all', key], { cwd });
    if (unset.code !== 0 && unset.code !== 5) return false;
    for (const value of was) if (git(['config', '--local', '--add', key, value], { cwd }).code !== 0) return false;
  }
  return true;
}

/**
 * wt 는 옵션과 무관하게 저장소 설정에 자기 상태를 쓴다(v0.83.0 실측: switch 는 worktrunk.history·history-path·hints.*,
 * list 는 worktrunk.default-branch). 사용자의 `wt switch -` 대상과 기본 브랜치 판정이 바뀌므로 실행 전 값으로 되돌린다(14.5).
 * 생성·제거는 git-admin lock 안에서 부르므로 이 되돌림이 다른 SAMSARA 생성·제거와 겹치지 않는다.
 * list 는 lock 밖이라 동시에 돈 생성의 쓰기를 옛 값으로 덮을 수 있다. 제품 코드의 조회는 native 로 하므로 Worktrunk list 를 부르지 않는다.
 */
function runWorktrunk(ctx, args, cwd) {
  const userConfig = readWorktrunkRepoConfig(cwd);
  if (!userConfig) return { errorCode: 'PROVIDER_ENV_UNPREDICTABLE', detail: `${cwd} 의 저장소 설정을 읽지 못했다` };
  const result = spawnWorktrunk(ctx, args, cwd);
  if (!restoreWorktrunkRepoConfig(cwd, userConfig)) {
    return { errorCode: 'PROVIDER_ENV_UNPREDICTABLE', detail: `wt ${args[0]} 가 바꾼 ${cwd} 의 worktrunk.* 설정을 되돌리지 못했다` };
  }
  return result;
}

function spawnWorktrunk({ command, env, timeout }, args, cwd) {
  let isolation;
  try {
    isolation = isolatedEnvironment(env);
  } catch (error) {
    return { errorCode: 'PROVIDER_ENV_UNPREDICTABLE', detail: `Worktrunk 격리 설정을 만들지 못했다: ${error.message}` };
  }
  try {
    const r = spawnSync(command, ['--config', isolation.config, ...args], {
      cwd, env: isolation.env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
    });
    const label = `${command} ${args.join(' ')}`;
    if (r.error?.code === 'ETIMEDOUT') return { errorCode: 'PROVIDER_TIMEOUT', detail: `${label} 이 ${timeout}ms 안에 끝나지 않았다` };
    if (r.error) return { errorCode: 'PROVIDER_EXEC_FAILED', detail: `${label} 실행 실패: ${r.error.message}` };
    if (r.status !== 0) return { errorCode: 'PROVIDER_COMMAND_FAILED', detail: `${label} exit ${r.status ?? r.signal}: ${redact((r.stderr || '').trim())}` };
    return { errorCode: null, out: r.stdout };
  } finally {
    rmSync(isolation.dir, { recursive: true, force: true });
  }
}

/**
 * Worktrunk Provider. 생성·제거 명령만 `wt` 로 실행하고 계획·차단 판정·postcondition 은 native 와 같다.
 * 신규 브랜치는 `--base <기대 SHA>` 로 만든다. 그래서 받아온 뒤 원격이 움직여도 다른 base 에서 만들지 않는다.
 * 기존 워크트리 재사용은 `wt` 를 부르지 않고 Native Git 으로 확인만 한다.
 */
export function createWorktrunkProvider({ command = WORKTRUNK_DEFAULT_COMMAND, env = process.env, timeout = timeoutFrom(env) } = {}) {
  const ctx = { command, env, timeout };
  const wt = (args, cwd) => runWorktrunk(ctx, args, cwd);

  const add = ({ repositoryRoot: root, branch, worktreePath, creationMode, expectedBaseSha }) => {
    const target = creationMode === 'new-branch' ? ['--create', branch, '--base', expectedBaseSha] : [branch];
    const r = wt(['switch', ...target, '--path', worktreePath, '--no-cd', '--no-hooks', '--format=json'], root);
    if (r.errorCode) return r;
    const parsed = parseWorktrunkSwitchJson(r.out);
    if (parsed.status !== 'ok') return { errorCode: parsed.errorCode, detail: `wt switch 출력을 해석하지 못했다: ${r.out.slice(0, 200)}` };
    const { action, branch: got, path: at } = parsed.value;
    if (action !== 'created' || got !== branch || canonical(at) !== canonical(worktreePath)) {
      return { errorCode: 'POSTCONDITION_FAILED', detail: `wt switch 가 다른 결과를 알렸다: action=${action} branch=${got} path=${at}` };
    }
    return null;
  };

  const drop = ({ repositoryRoot: root, worktreePath, branch }) => {
    const r = wt(['remove', branch, '--no-delete-branch', '--foreground', '--no-hooks', '--format=json'], root);
    if (r.errorCode) return r;
    const parsed = parseWorktrunkRemoveJson(r.out);
    if (parsed.status !== 'ok') return { errorCode: parsed.errorCode, detail: `wt remove 출력을 해석하지 못했다: ${r.out.slice(0, 200)}` };
    const item = parsed.items.find((i) => i.kind === 'worktree' && i.branch === branch && typeof i.path === 'string' && canonical(i.path) === canonical(worktreePath));
    if (!item) return { errorCode: 'POSTCONDITION_FAILED', detail: `wt remove 결과에 ${branch} (${worktreePath}) 가 없다` };
    if (item.branch_outcome !== 'not_attempted') {
      return { errorCode: 'POSTCONDITION_FAILED', detail: `wt remove 가 브랜치를 건드렸다: branch_outcome=${item.branch_outcome}` };
    }
    return null;
  };

  /** `wt list --format=json` 을 native 와 같은 항목 모양으로. 읽지 못하면 null 이다(빈 목록과 구분한다). 모르는 값은 null. */
  const listWorktrees = ({ repositoryRoot }) => {
    const r = wt(['list', '--format=json'], repositoryRoot);
    if (r.errorCode) return null;
    const parsed = parseWorktrunkListJson(r.out);
    if (parsed.status !== 'ok') return null;
    return parsed.items.filter((item) => isObject(item?.worktree)).map((item) => ({
      path: item.worktree.path ?? null,
      head: item.head?.sha ?? null,
      branch: item.branch ?? null,
      detached: typeof item.worktree.detached === 'boolean' ? item.worktree.detached : null,
      bare: null,
      locked: null,
      prunable: null,
    }));
  };

  const detectThis = () => detectWorktrunk({ command, env });

  return Object.freeze({
    id: PROVIDER_WORKTRUNK,
    detect: detectThis,
    capabilities: () => worktrunkCapabilities(detectThis()),
    planCreate: planCreateWith(PROVIDER_WORKTRUNK),
    create: createWith(PROVIDER_WORKTRUNK, add),
    list: listWorktrees,
    inspect,
    planRemove: planRemoveWith(PROVIDER_WORKTRUNK),
    remove: removeWith(PROVIDER_WORKTRUNK, drop),
    healthCheck: ({ repositoryRoot }) => {
      const base = healthCheck({ repositoryRoot });
      const found = detectThis();
      const problems = found.errorCode ? [...base.problems, found.errorCode] : base.problems;
      return { ...base, provider: PROVIDER_WORKTRUNK, providerVersion: found.version, ok: problems.length === 0, problems };
    },
  });
}

export const worktrunkDetection = Object.freeze({
  id: PROVIDER_WORKTRUNK,
  detect: detectWorktrunk,
  capabilities: worktrunkCapabilities,
});

/* ------------------------------------------------------------------ 선택 */

/**
 * 실행 전에 Provider 를 고른다(설계 14.8, ADR-010). 실행을 시작하기 전에만 부른다.
 *   native      Native Git 만 쓴다. Worktrunk 를 찾지도 않는다
 *   worktrunk   작업에 필요한 항목이 모두 supported 일 때만 Worktrunk. 아니면 held
 *   auto        같은 판정에서 맞으면 Worktrunk, 아니면 native 로 대체하고 그 사유를 남긴다
 * native 대체를 허용하는 명시적 정책은 auto 하나다. 같은 기능을 두 설정으로 나눠 제어하지 않는다(설계 22.3).
 * implicit 은 git.provider 가 어느 설정에도 없어 기본값 auto 를 쓰는 경우다. Worktrunk 가 아예 없으면(installed 가 false)
 * 대체가 아니라 조용한 native 선택으로 본다(#435). 설치됐지만 쓸 수 없으면 auto 와 같이 대체하고 사유를 남긴다(#438).
 * 실행이 시작된 뒤의 실패는 이 함수로 다시 고르지 않는다.
 */
export function selectProvider({ mode = PROVIDER_NATIVE, operation = 'create', command = WORKTRUNK_DEFAULT_COMMAND, env = process.env, implicit = false } = {}) {
  const selection = (fields) => ({
    mode, implicit, operation, command, provider: PROVIDER_NATIVE, status: 'selected', fellBack: false, errorCode: null, reason: null, version: null, missing: [], ...fields,
  });
  if (mode === PROVIDER_NATIVE) return selection({});

  const found = detectWorktrunk({ command, env });
  if (implicit && mode === 'auto' && !found.installed) return selection({});
  const { items } = worktrunkCapabilities(found);
  const missing = WORKTRUNK_REQUIREMENTS[operation].filter((id) => items[id] !== 'supported');
  let errorCode = found.errorCode ?? (missing.length ? 'PROVIDER_CAPABILITY_MISSING' : null);
  let reason = found.detail ?? (missing.length
    ? `Worktrunk ${found.version} 에서 ${operation} 에 필요한 기능이 확인되지 않았다: ${missing.join(', ')}`
    : null);
  if (!errorCode) {
    try {
      rmSync(isolatedEnvironment(env).dir, { recursive: true, force: true });
    } catch (error) {
      errorCode = 'PROVIDER_ENV_UNPREDICTABLE';
      reason = `Worktrunk 격리 설정을 만들 수 없다: ${error.message}`;
    }
  }
  if (!errorCode) return selection({ provider: PROVIDER_WORKTRUNK, version: found.version });
  if (mode === 'auto') return selection({ fellBack: true, errorCode, reason, version: found.version, missing });
  return selection({ provider: null, status: 'held', errorCode, reason, version: found.version, missing });
}

/** 선택 결과에 맞는 Provider. held 선택은 실행할 Provider 가 없다. */
export function providerFor(selection, { env = process.env } = {}) {
  if (selection.status !== 'selected') throw new Error(`Provider 가 선택되지 않았다: ${selection.errorCode}`);
  return selection.provider === PROVIDER_WORKTRUNK ? createWorktrunkProvider({ command: selection.command, env }) : nativeGitProvider;
}
