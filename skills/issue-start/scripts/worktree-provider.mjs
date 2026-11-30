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
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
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
