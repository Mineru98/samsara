/**
 * worktree-provider.mjs — Worktree Provider 계약과 Native Git 구현.
 *
 * Provider 는 승인된 계획을 실행하고 구조화된 결과를 돌려준다. 브랜치 이름·경로·배치 같은
 * 정책 결정, 사람이 읽는 출력, exit code 는 스킬 경계(issue-start.mjs)의 몫이다.
 * 실패는 throw 나 process.exit 대신 결과의 `status`·`errorCode` 로 알린다.
 *
 *   creationMode   existing-worktree | local-branch | remote-branch | new-branch
 *   status         ok | failed
 *
 * Worktrunk(`wt`)는 아직 판정부만 있다. 어떤 버전이 무엇을 지원하는지는
 * docs/architecture/0.4.0/04-worktrunk-capability-matrix.md 와 scripts/probe-worktrunk.mjs 실측이 근거다.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, run, WORKSPACE_DIR } from './issue-common.mjs';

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
 * 받아오기 실패는 로컬 브랜치를 쓸 때만 `warnings` 로 낮춘다. 나머지 모드는 원격 기준이 필요하다.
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
  const creationMode = resolveMode(root, remote, branch);
  if (fetchError && creationMode !== 'local-branch') {
    return result({ errorCode: 'FETCH_FAILED', detail: fetchError });
  }
  const warnings = fetchError ? [fetchError] : [];

  beforeCreate?.({ ...plan, creationMode });
  mkdirSync(path.dirname(plan.worktreePath), { recursive: true });

  const wt = plan.worktreePath;
  const addArgs = {
    'local-branch': ['worktree', 'add', wt, branch],
    'remote-branch': ['worktree', 'add', '--track', '-b', branch, wt, `${remote}/${branch}`],
    'new-branch': ['worktree', 'add', '-b', branch, wt, requestedBaseRef],
  }[creationMode];
  const addError = step(addArgs);
  if (addError) return result({ creationMode, errorCode: 'ADD_FAILED', detail: addError, warnings });

  return verify(wt, { creationMode, created: true, warnings });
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
  const dir = mkdtempSync(path.join(tmpdir(), 'samsara-tree-'));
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
function planRemove({
  repositoryRoot, worktreePath, expectedBranch, expectedHeadSha, preserveBranch = true, discardIssueData = false,
}) {
  const requestedPath = path.resolve(worktreePath);
  const entries = list({ repositoryRoot });
  const symlink = Boolean(lstatSync(requestedPath, { throwIfNoEntry: false })?.isSymbolicLink());
  const target = canonical(requestedPath);
  const found = symlink ? null : entries.find((e) => canonical(e.path) === target) ?? null;
  const entry = found && existsSync(found.path) ? inspect({ repositoryRoot, worktreePath: found.path }) : null;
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
    // .issue/ 는 gitignore 대상이라 dirty 로 잡히지 않는데 git worktree remove 는 --force 없이도 지운다.
    if (!discardIssueData && existsSync(path.join(entry.path, WORKSPACE_DIR))) blockers.push('ISSUE_DATA');
  }
  return {
    provider: PROVIDER_NATIVE,
    repositoryRoot,
    requestedPath,
    worktreePath: entry?.path ?? requestedPath,
    branch: entry?.branch ?? null,
    headSha: entry?.head ?? null,
    dirty: entry?.dirty ?? null,
    locked: entry?.locked ?? null,
    contentTree: entry ? contentTree(entry.path) : null,
    ignoredFiles: entry ? ignoredFiles(entry.path) : [],
    preserveBranch,
    blockers,
  };
}

/**
 * 계획을 실행한다. `force` 는 FORCE_OVERRIDABLE 만 넘기고, 그때만 `git worktree remove --force` 를 붙인다(lock 은 두 번).
 * 실행 직전에 등록 상태와 작업 트리 내용을 다시 읽어 계획 뒤에 브랜치·HEAD·미커밋 내용·잠금이 바뀌었으면 PLAN_STALE 로 멈춘다.
 * 브랜치는 preserveBranch 가 false 일 때만 `-d` 로 지운다.
 */
function remove(plan, { force = false } = {}) {
  const { repositoryRoot: root, worktreePath, branch, preserveBranch } = plan;
  const result = (fields) => ({
    provider: PROVIDER_NATIVE,
    worktreeRemoved: false,
    branchDeleted: false,
    remainingFiles: [],
    verified: false,
    recoveryRequired: false,
    status: 'failed',
    errorCode: null,
    detail: null,
    warnings: [],
    ...fields,
  });
  const blocking = plan.blockers.filter((b) => !force || !FORCE_OVERRIDABLE.includes(b));
  if (blocking.length) return result({ errorCode: blocking[0], detail: plan.blockers.join(',') });

  const now = inspect({ repositoryRoot: root, worktreePath });
  const changed = !now || now.branch !== branch || now.head !== plan.headSha || now.dirty !== plan.dirty
    || now.locked !== plan.locked || !plan.contentTree || contentTree(worktreePath) !== plan.contentTree;
  if (changed) {
    return result({ errorCode: 'PLAN_STALE', detail: `계획한 뒤 ${worktreePath} 의 상태가 바뀌었습니다` });
  }
  // git 은 dirty 면 --force 한 번, 잠겼으면 두 번을 요구한다.
  let forceFlags = [];
  if (force && plan.locked) forceFlags = ['--force', '--force'];
  else if (force && plan.dirty) forceFlags = ['--force'];
  const removed = git(['worktree', 'remove', ...forceFlags, '--', worktreePath], { cwd: root });
  if (removed.code !== 0) {
    // git 은 파일을 지우다 실패해도 지운 것을 되살리지 않고, 등록을 먼저 지우기도 한다. 실패 뒤 실제 상태로 판정한다.
    const after = inspect({ repositoryRoot: root, worktreePath });
    const untouched = Boolean(after) && occupied(worktreePath) && contentTree(worktreePath) === plan.contentTree;
    return result({
      errorCode: 'REMOVE_FAILED',
      detail: removed.err || removed.out,
      remainingFiles: remainingFiles(worktreePath),
      recoveryRequired: !untouched,
    });
  }

  const warnings = [];
  let branchDeleted = false;
  if (!preserveBranch && branch) {
    const deleted = git(['branch', '-d', branch], { cwd: root });
    if (deleted.code === 0) branchDeleted = true;
    else warnings.push(`브랜치 ${branch} 를 지우지 않았습니다: ${deleted.err || deleted.out}`);
  }

  const gone = !inspect({ repositoryRoot: root, worktreePath }) && !occupied(worktreePath);
  const verified = gone && (!branchDeleted || !refExists(root, `refs/heads/${branch}`));
  return result({
    worktreeRemoved: gone,
    branchDeleted,
    remainingFiles: remainingFiles(worktreePath),
    verified,
    recoveryRequired: !gone,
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

export const PROVIDER_WORKTRUNK = 'worktrunk';

/** `switch --path` 가 v0.81.0 에 들어왔다. SAMSARA layout 경로를 지키려면 이 플래그가 필요하다. */
export const WORKTRUNK_MIN_VERSION = '0.81.0';
/** 실측한 가장 높은 버전. 이보다 새 버전은 항목을 unknown 으로 돌려준다. */
export const WORKTRUNK_VERIFIED_THROUGH = '0.83.0';
export const WORKTRUNK_LIST_JSON_SCHEMA = 2;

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

function compareVersions(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/**
 * 설치된 Worktrunk 를 찾고 버전을 판정한다. `<command> --version` 만 실행하므로 설정·저장소를 건드리지 않는다.
 * Windows 의 `wt` 는 Windows Terminal 이라 기본 명령이 `git-wt` 다.
 */
function detectWorktrunk({ command = process.platform === 'win32' ? 'git-wt' : 'wt', env = process.env } = {}) {
  const r = run(command, ['--version'], { env, timeout: 5000 });
  const version = r.code === 0 ? r.out.match(/^(?:git-)?wt v?(\d+\.\d+\.\d+)\b/m)?.[1] ?? null : null;
  const result = (fields) => ({
    provider: PROVIDER_WORKTRUNK,
    command,
    available: false,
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

/**
 * `wt list --format=json` 출력을 읽는다. 지원하는 스키마(2)의 envelope 만 정상으로 받는다.
 * 사용자 설정 `[list] json-schema = 1` 은 bare array 를 내므로 여기서 거른다.
 */
export function parseWorktrunkListJson(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { status: 'failed', errorCode: 'JSON_PARSE_FAILED', schema: null, items: null };
  }
  const schema = value !== null && typeof value === 'object' && !Array.isArray(value) ? value.schema ?? null : null;
  if (schema !== WORKTRUNK_LIST_JSON_SCHEMA || !Array.isArray(value.items)) {
    return { status: 'failed', errorCode: 'JSON_SCHEMA_UNSUPPORTED', schema, items: null };
  }
  return { status: 'ok', errorCode: null, schema, items: value.items };
}

export const worktrunkDetection = Object.freeze({
  id: PROVIDER_WORKTRUNK,
  detect: detectWorktrunk,
  capabilities: worktrunkCapabilities,
});
