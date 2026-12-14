// !!! SHARED MODULE — edit tools/shared/issue-journal.mjs only !!!
/**
 * issue-journal.mjs — 변경 작업의 의도와 진행을 남기는 파일 기반 Operation Journal (ADR-005, ADR-006).
 *
 * Journal 은 정본이 아니다. 승인 여부를 정하지 않고, Git·GitHub 실제 상태보다 우선하지 않는다.
 * 무엇을 하려다 어디서 멈췄는지만 남긴다. `status` 는 기록한 상태, `observedState` 는 기록 시점에
 * 실제로 관측한 상태다. 둘이 어긋나면 실제 상태가 맞다.
 *
 * 위치   <git-common-dir>/samsara/journal/<operationId>.json   작업 하나에 파일 하나
 *
 * 작업 하나는 그 작업을 시작한 프로세스만 쓴다. 공유 쓰기 대상이 없으므로 lock 대신
 * 같은 디렉터리 임시 파일 → fsync → rename 으로 원자적으로 바꾼다. 본문 sha256 으로 잘림을 잡는다.
 *
 *   let op = beginOperation({ cwd, operationType: 'worktree-create', idempotencyKey, issueId, branch });
 *   op = transition(op, 'prepared');
 *   op = transition(op, 'running', { expectedBaseSha });
 *   op = transition(op, 'completed', { headAfter });
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { repoIdentity, repositoryId, writeFileAtomic } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';

export const SCHEMA_VERSION = 1;

/**
 * 상태 기계의 단일 원본. 표에 없는 전이는 거부한다.
 * failed 는 외부 변경이 없었다고 확인된 실패에만 쓴다. 확인하지 못하면 interrupted 나 recovery-required 다.
 */
export const TRANSITIONS = Object.freeze({
  requested: ['prepared', 'failed', 'cancelled'],
  prepared: ['running', 'failed', 'cancelled'],
  running: ['completed', 'failed', 'interrupted', 'recovery-required'],
  interrupted: ['running', 'completed', 'failed', 'recovery-required'],
  'recovery-required': ['compensating', 'completed', 'cancelled'],
  compensating: ['compensated', 'recovery-required'],
  completed: [],
  failed: [],
  compensated: [],
  cancelled: [],
});

export const OPERATION_STATUSES = Object.keys(TRANSITIONS);

const START_FIELDS = ['operationType', 'idempotencyKey', 'issueId', 'provider', 'providerSelection', 'branch', 'worktreePath', 'creationMode'];
const UPDATE_FIELDS = ['creationMode', 'expectedBaseSha', 'expectedHeadSha', 'headAfter', 'errorCode', 'errorSummary', 'recoveryAction', 'observedState'];

const RETENTION = { maxAgeMs: 30 * 24 * 60 * 60 * 1000, maxTerminal: 200, tempAgeMs: 60 * 60 * 1000 };

/** 이 프로세스가 열어 두고 아직 실행 단계를 벗어나지 않은 작업. process.exit 때 닫는다. */
const open = new Map();
let exitHookInstalled = false;

/** 코드별 기본 조치. 한 줄 오류와 doctor 진단이 같은 문구를 쓴다. 기록 파일 하나의 경로·권한 오류는 action 을 따로 넘긴다. */
const JOURNAL_ACTIONS = {
  JOURNAL_INVALID_TRANSITION: '다른 실행이 그 작업을 먼저 끝냈을 수 있다. 작업 결과를 확인하고, 반영되지 않았을 때만 다시 실행한다',
  JOURNAL_NOT_FOUND: '기록이 보존 정리로 지워졌거나 누가 지웠다. 작업 결과를 확인하고, 반영되지 않았을 때만 다시 실행한다',
  JOURNAL_CORRUPT: '그 기록을 쓰는 작업이 없는지 확인한 뒤 그 파일을 옮기거나 지우고 다시 실행한다',
  JOURNAL_UNSUPPORTED_SCHEMA: '새 플러그인이 쓴 기록이면 플러그인을 업데이트하고, 아니면 그 파일을 옮긴 뒤 다시 실행한다',
  JOURNAL_UNSAFE_PATH: 'samsara·journal 폴더를 실제 디렉터리로 되돌리거나 지운 뒤 다시 실행한다',
  JOURNAL_PERMISSION_DENIED: '권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다',
};

export class JournalError extends Error {
  constructor(code, detail, action = JOURNAL_ACTIONS[code]) {
    super(`${code}: ${detail}${action ? ` — ${action}` : ''}`);
    this.name = 'JournalError';
    this.code = code;
    this.detail = detail;
    this.suggestedAction = action ?? null;
  }
}

/** 읽기용 위치. 만들지 않는다. */
export function journalDir(cwd = process.cwd()) {
  return path.join(repoIdentity(cwd), 'samsara', 'journal');
}

/** gitCommonDir 을 주면 git 을 부르지 않고 그 저장소에 기록한다. */
export function beginOperation({ cwd, gitCommonDir = repoIdentity(cwd), ...fields }) {
  const unknown = Object.keys(fields).filter((key) => !START_FIELDS.includes(key));
  if (unknown.length > 0) throw new TypeError(`journal 에 기록하지 않는 필드: ${unknown.join(', ')}`);
  if (!fields.operationType || !fields.idempotencyKey) throw new TypeError('operationType 과 idempotencyKey 가 필요하다');

  const dir = ensureDir(gitCommonDir);
  const now = new Date().toISOString();
  prune(dir, Date.now());
  const record = {
    schemaVersion: SCHEMA_VERSION,
    operationId: `${now.replace(/[-:.]/g, '')}-${randomUUID().slice(0, 8)}`,
    idempotencyKey: fields.idempotencyKey,
    operationType: fields.operationType,
    repositoryId: repositoryId(gitCommonDir),
    gitCommonDir,
    issueId: fields.issueId ?? null,
    provider: fields.provider ?? null,
    providerSelection: fields.providerSelection ?? null,
    branch: fields.branch ?? null,
    worktreePath: fields.worktreePath ?? null,
    creationMode: fields.creationMode ?? null,
    expectedBaseSha: null,
    headAfter: null,
    status: 'requested',
    startedAt: now,
    updatedAt: now,
    completedAt: null,
    errorCode: null,
    errorSummary: null,
    recoveryRequired: false,
    recoveryAction: null,
    observedState: null,
    history: [{ status: 'requested', at: now, errorCode: null }],
  };
  return commit(dir, record);
}

/** 디스크의 현재 상태에서 전이한다. 넘겨받은 레코드가 낡았어도 기록된 상태를 기준으로 판정한다. */
export function transition(operation, status, update = {}) {
  const unknown = Object.keys(update).filter((key) => !UPDATE_FIELDS.includes(key));
  if (unknown.length > 0) throw new TypeError(`journal 에 기록하지 않는 필드: ${unknown.join(', ')}`);
  if (!TRANSITIONS[status]) throw new JournalError('JOURNAL_INVALID_TRANSITION', `알 수 없는 상태 ${status}`, '플러그인 결함이니 이 한 줄과 함께 이슈로 보고한다');

  const dir = ensureDir(operation.gitCommonDir);
  const current = readFile(path.join(dir, `${operation.operationId}.json`));
  if (!TRANSITIONS[current.status].includes(status)) {
    throw new JournalError('JOURNAL_INVALID_TRANSITION', `${current.operationId} ${current.status} -> ${status}`);
  }
  const now = new Date().toISOString();
  const next = {
    ...current,
    ...update,
    status,
    updatedAt: now,
    completedAt: TRANSITIONS[status].length === 0 ? now : null,
    recoveryRequired: status === 'recovery-required' || status === 'compensating',
    history: [...current.history, { status, at: now, errorCode: update.errorCode ?? null }],
  };
  return commit(dir, next);
}

/** 실행 중인 작업에 이미 한 외부 변경을 적는다. 상태는 그대로다. 죽은 뒤 재실행이 같은 변경을 되풀이하지 않게 한다. */
export function checkpoint(operation, update) {
  const unknown = Object.keys(update).filter((key) => !UPDATE_FIELDS.includes(key));
  if (unknown.length > 0) throw new TypeError(`journal 에 기록하지 않는 필드: ${unknown.join(', ')}`);
  const dir = ensureDir(operation.gitCommonDir);
  const current = readFile(path.join(dir, `${operation.operationId}.json`));
  if (current.status !== 'running') {
    throw new JournalError('JOURNAL_INVALID_TRANSITION', `${current.operationId} ${current.status} 는 running 이 아니다`);
  }
  return commit(dir, { ...current, ...update, updatedAt: new Date().toISOString() });
}

export function readOperation(cwd, operationId) {
  const dir = journalDir(cwd);
  assertSafeDirs(dir);
  return readFile(path.join(dir, `${operationId}.json`));
}

/**
 * 시작 순으로 돌려준다. 읽지 못한 파일은 { file, error } 로 남겨 손상을 숨기지 않는다.
 * gitCommonDir 을 주면 git 을 부르지 않고 그 저장소의 기록을 읽는다.
 */
export function listOperations(cwd, { gitCommonDir } = {}) {
  const dir = gitCommonDir ? path.join(gitCommonDir, 'samsara', 'journal') : journalDir(cwd);
  // existsSync 는 symlink 를 따라가 dangling symlink 를 "없음"으로 본다. symlink 면 assertSafeDirs 가 멈춘다.
  if (!fs.existsSync(dir) && !isSymlink(dir) && !isSymlink(path.dirname(dir))) return [];
  assertSafeDirs(dir);
  return readJournalDirectory(dir).filter((name) => name.endsWith('.json')).sort().map((name) => {
    try {
      return { record: readFile(path.join(dir, name)) };
    } catch (error) {
      if (!(error instanceof JournalError)) throw error;
      return { file: name, error: error.code };
    }
  });
}

/* ------------------------------------------------------------------ 저장 */

function commit(dir, record) {
  const sealed = { ...record, errorSummary: redact(record.errorSummary), observedState: redact(record.observedState) };
  const body = JSON.stringify(sealed);
  const text = `${JSON.stringify({ ...sealed, checksum: digest(body) })}\n`;
  writeFileAtomic(path.join(dir, `${record.operationId}.json`), text);
  track(sealed);
  return sealed;
}

function readFile(file) {
  let text;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      text = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw new JournalError('JOURNAL_NOT_FOUND', file);
    if (error.code === 'ELOOP') {
      throw new JournalError('JOURNAL_UNSAFE_PATH', `symlink 는 읽지 않는다: ${file}`, '그 기록을 쓰는 작업이 없는지 확인한 뒤 symlink 를 지우고 다시 실행한다');
    }
    if (isPermission(error)) {
      // 폴더에 들어갈 수 없어도 EACCES 다. 그때는 폴더 조치를 낸다.
      if (!canEnter(path.dirname(file))) throw new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${path.dirname(file)}`);
      throw new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${file}`, '기록 파일 권한을 되돌린 뒤(chmod u+rw) 다시 실행한다');
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new JournalError('JOURNAL_CORRUPT', `JSON 이 아니다(잘린 파일): ${file}`);
  }
  const { checksum, ...record } = parsed ?? {};
  if (typeof checksum !== 'string' || checksum !== digest(JSON.stringify(record))) {
    throw new JournalError('JOURNAL_CORRUPT', `checksum 불일치: ${file}`);
  }
  if (record.schemaVersion !== SCHEMA_VERSION) {
    throw new JournalError('JOURNAL_UNSUPPORTED_SCHEMA', `schemaVersion ${record.schemaVersion}: ${file}`);
  }
  if (!TRANSITIONS[record.status]) throw new JournalError('JOURNAL_CORRUPT', `알 수 없는 상태 ${record.status}: ${file}`);
  return record;
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

/* ------------------------------------------------------------------ 위치·권한 */

function ensureDir(gitCommonDir) {
  const dir = path.join(gitCommonDir, 'samsara', 'journal');
  for (const part of [path.dirname(dir), dir]) {
    try {
      fs.mkdirSync(part, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw writeDenied(error, path.dirname(part), '쓸 권한이 없다');
    }
  }
  assertSafeDirs(dir);
  assertWritableDirs(dir);
  if ((fs.statSync(dir).mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
  return dir;
}

/** 기록하려면 `samsara/` 는 들어갈 수만 있으면 되고 `journal/` 은 읽고 쓸 수 있어야 한다. */
function assertWritableDirs(dir) {
  for (const [part, mode] of [[path.dirname(dir), fs.constants.X_OK], [dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK]]) {
    try {
      fs.accessSync(part, mode);
    } catch (error) {
      throw writeDenied(error, part, '읽고 쓸 권한이 없다');
    }
  }
}

/** doctor 용. 기록 명령(`ensureDir`)과 같은 검사를 한다. 아직 없는 폴더는 만들어질 자리(`samsara/`, 그것도 없으면 git 폴더)에 만들 수 있는지 본다. */
export function checkJournalWritable(cwd) {
  const dir = journalDir(cwd);
  const samsara = path.dirname(dir);
  if (lexists(dir)) {
    assertSafeDirs(dir);
    return assertWritableDirs(dir);
  }
  const parent = lexists(samsara) ? samsara : path.dirname(samsara);
  if (parent === samsara) assertSafeDir(samsara);
  try {
    fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
  } catch (error) {
    throw writeDenied(error, parent, '쓸 권한이 없다');
  }
  return undefined;
}

function lexists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw writeDenied(error, path.dirname(file), '읽고 쓸 권한이 없다');
  }
}

/** 쓰기 확인 실패를 JOURNAL_PERMISSION_DENIED 로 바꾼다. 읽기 전용 파일 시스템은 권한이 아니라 마운트를 안내한다. 그 밖의 오류는 그대로 돌려준다. */
function writeDenied(error, dir, reason) {
  if (error.code === 'EROFS') {
    return new JournalError('JOURNAL_PERMISSION_DENIED', `읽기 전용 파일 시스템이다: ${dir}`, '쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다');
  }
  return isPermission(error) ? new JournalError('JOURNAL_PERMISSION_DENIED', `${reason}: ${dir}`) : error;
}

function canEnter(dir) {
  try {
    fs.accessSync(dir, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isPermission(error) {
  return error.code === 'EACCES' || error.code === 'EPERM';
}

function readJournalDirectory(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    if (isPermission(error)) throw new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${dir}`);
    throw error;
  }
}

function isSymlink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    if (isPermission(error)) throw new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${path.dirname(file)}`);
    // 상위 경로가 링크 루프면 그 경로도 symlink 로 보고 assertSafeDirs 가 멈추게 한다.
    if (error.code === 'ELOOP') return true;
    throw error;
  }
}

/** `samsara/`, `journal/` 이 symlink 거나 다른 사용자 소유면 다른 곳에 쓰게 될 수 있으므로 멈춘다. */
function assertSafeDirs(dir) {
  for (const part of [path.dirname(dir), dir]) assertSafeDir(part);
}

function assertSafeDir(part) {
  const stat = fs.lstatSync(part);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new JournalError('JOURNAL_UNSAFE_PATH', `디렉터리가 아니거나 symlink 다: ${part}`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new JournalError('JOURNAL_UNSAFE_PATH', `다른 사용자 소유: ${part}`);
  }
}

/* ------------------------------------------------------------------ 보존 */

/**
 * 끝난 작업(completed·failed·compensated·cancelled)만 지운다. 30일이 지났거나 최근 200개 밖이면 지운다.
 * 진행 중·복구 대기 작업과 읽지 못한 파일은 남긴다. 죽은 쓰기가 남긴 임시 파일은 1시간 뒤에 지운다.
 */
function prune(dir, now) {
  const terminal = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (name.endsWith('.tmp')) {
      let stat;
      try {
        stat = fs.lstatSync(file);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (now - stat.mtimeMs > RETENTION.tempAgeMs) fs.rmSync(file, { force: true });
      continue;
    }
    if (!name.endsWith('.json')) continue;
    try {
      const record = readFile(file);
      if (TRANSITIONS[record.status]?.length === 0) terminal.push({ file, at: Date.parse(record.completedAt ?? record.updatedAt) });
    } catch (error) {
      if (!(error instanceof JournalError)) throw error;
    }
  }
  terminal.sort((a, b) => b.at - a.at);
  terminal.forEach(({ file, at }, index) => {
    if (index >= RETENTION.maxTerminal || now - at > RETENTION.maxAgeMs) fs.rmSync(file, { force: true });
  });
}

/* ------------------------------------------------------------------ 프로세스 종료 */

/**
 * 실행 단계를 벗어나기 전에 process.exit(또는 잡히지 않은 예외)로 끝나면 이 자리에서 닫는다.
 * running 은 실제 상태를 확인하지 않았으므로 interrupted, 그 전 단계는 아무것도 바꾸지 않았으므로 failed.
 * SIGKILL·SIGINT·SIGTERM 은 exit 이벤트를 거치지 않아 running 으로 남는다. 그 판정은 재조정(issue-recovery.mjs)의 몫이다.
 */
function track(record) {
  if (['requested', 'prepared', 'running'].includes(record.status)) open.set(record.operationId, record);
  else open.delete(record.operationId);
  if (exitHookInstalled || open.size === 0) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    for (const record of [...open.values()]) {
      try {
        transition(record, record.status === 'running' ? 'interrupted' : 'failed', { errorCode: 'PROCESS_EXITED' });
      } catch {
        // 종료 중에는 더 할 수 있는 일이 없다. 레코드는 마지막으로 쓴 상태로 남는다.
      }
    }
  });
}
