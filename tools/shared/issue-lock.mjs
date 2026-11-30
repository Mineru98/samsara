// !!! SHARED MODULE — edit tools/shared/issue-lock.mjs only !!!
/**
 * issue-lock.mjs — 같은 기계에서 동시에 도는 SAMSARA 프로세스 사이의 파일 기반 lock.
 *
 * 로컬 lock 이다. GitHub 쪽 전역 lock 이 아니다. 다른 clone, 다른 머신, 사용자 터미널,
 * GitHub 웹 UI·Actions 는 이 lock 을 모른다. 원격 경쟁은 조건부 원격 연산이 막는다(ADR-007).
 *
 * 위치(ADR-006)
 *   repository · shared-settings · issue · worktree   <git-common-dir>/samsara/locks/
 *   global-user-settings                               <home>/.issue/locks/
 *
 * 쓰는 법은 withLocks 하나다. 콜백이 도는 동안만 잡고, 끝나면 놓는다.
 * 사용자 승인 대기나 에이전트 추론을 콜백 안에 넣지 않는다.
 *
 *   withLocks([{ scope: 'issue', id: 202 }, { scope: 'shared-settings' }], () => {
 *     ...짧은 공유 상태 변경...
 *   }, { operation: 'issue-start worktree' });
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { git, run } from './issue-common.mjs';

/** 획득 순서. 순위가 낮은 것부터 잡는다. 범위끼리 포함 관계는 없다. */
const SCOPES = {
  'global-user-settings': { rank: 0, home: true, file: () => 'global-user-settings.lock' },
  repository: { rank: 1, file: () => 'repository.lock' },
  'shared-settings': { rank: 2, file: () => 'shared-settings.lock' },
  issue: { rank: 3, normalize: issueId, file: (id) => `issue-${id}.lock` },
  worktree: { rank: 4, normalize: worktreeId, file: (id) => `worktree-${createHash('sha256').update(id).digest('hex').slice(0, 16)}.lock` },
};

export const LOCK_SCOPES = Object.keys(SCOPES);

/** 자식 프로세스가 물려받는 환경변수. 소유자가 죽은 뒤 남은 자식을 찾는 데 쓴다. */
export const OWNER_ENV = 'SAMSARA_LOCK_OWNERS';

const RECORD_VERSION = 1;
const PROCESS_TOKEN = randomUUID();
/** 지금 실행 흐름(동기 중첩·async 콜백)이 쥔 lock. 순서 검사에 쓴다. */
const heldInFlow = new AsyncLocalStorage();
/** 이 프로세스가 쥔 모든 lock. 종료 시 해제와 환경변수 정리에 쓴다. */
const live = new Set();
let exitHookInstalled = false;

export class LockError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail.scope}${detail.id ? ` ${detail.id}` : ''} (${detail.path})`);
    this.name = 'LockError';
    this.code = code;
    Object.assign(this, detail);
  }
}

/** 로컬 저장소 식별자. linked worktree 는 같은 값, 다른 clone 은 다른 값이 나온다. */
export function repoIdentity(cwd = process.cwd()) {
  const r = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
  if (r.code !== 0 || !r.out) throw new Error(`git 저장소가 아니다: ${cwd}`);
  return fs.realpathSync(r.out);
}

export function lockPath(key, opts = {}) {
  return resolveKey(key, opts).path;
}

/**
 * keys 를 고정 순서로 모두 잡고 fn 을 실행한 뒤 역순으로 놓는다.
 * fn 이 Promise 를 돌려주면 settle 된 뒤에 놓는다.
 *
 * opts: cwd, home, operation, timeoutMs(기본 10000), pollMs(기본 50)
 */
export function withLocks(keys, fn, opts = {}) {
  const ordered = orderKeys(keys, opts);
  const outer = heldInFlow.getStore() ?? [];
  const last = outer.at(-1);
  if (last && ordered.length > 0 && compareKeys(ordered[0], last) <= 0) {
    throw new LockError('LOCK_ORDER_VIOLATION', {
      scope: ordered[0].scope, id: ordered[0].id, path: ordered[0].path, heldScope: last.scope, heldId: last.id,
    });
  }

  const started = Date.now();
  const deadline = started + (opts.timeoutMs ?? 10_000);
  const acquired = [];
  try {
    for (const key of ordered) {
      acquired.push(acquire(key, opts, started, deadline));
      live.add(acquired.at(-1));
    }
  } catch (error) {
    releaseAll(acquired);
    throw error;
  }

  let result;
  try {
    result = heldInFlow.run([...outer, ...acquired], fn);
  } catch (error) {
    releaseAll(acquired);
    throw error;
  }
  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).then(
      (value) => { throwFirst(releaseAll(acquired)); return value; },
      (error) => { releaseAll(acquired); throw error; },
    );
  }
  throwFirst(releaseAll(acquired));
  return result;
}

/* ------------------------------------------------------------------ 키 */

function issueId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new TypeError(`issue lock id 는 양의 정수여야 한다: ${value}`);
  return String(n);
}

/** 아직 없는 워크트리 경로도 만들어진 뒤와 같은 값이 나오게, 존재하는 가장 가까운 조상을 realpath 로 푼다. */
function worktreeId(value, opts) {
  if (typeof value !== 'string' || !value) throw new TypeError('worktree lock id 는 워크트리 경로여야 한다');
  let existing = path.resolve(opts.cwd ?? process.cwd(), value);
  const missing = [];
  while (!fs.existsSync(existing)) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync(existing), ...missing);
}

function resolveKey(key, opts, repoDir) {
  const spec = SCOPES[key?.scope];
  if (!spec) throw new TypeError(`알 수 없는 lock scope: ${key?.scope}`);
  const id = spec.normalize ? spec.normalize(key.id, opts) : undefined;
  const dir = spec.home
    ? path.join(opts.home ?? os.homedir(), '.issue', 'locks')
    : path.join(repoDir ?? repoIdentity(opts.cwd), 'samsara', 'locks');
  return { scope: key.scope, id, rank: spec.rank, path: path.join(dir, spec.file(id)) };
}

function compareKeys(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.scope === 'issue') return Number(a.id) - Number(b.id);
  const x = a.id ?? '';
  const y = b.id ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

function orderKeys(keys, opts) {
  const needsRepo = keys.some((key) => SCOPES[key?.scope] && !SCOPES[key.scope].home);
  const repoDir = needsRepo ? repoIdentity(opts.cwd) : undefined;
  const unique = new Map();
  for (const key of keys) {
    const resolved = resolveKey(key, opts, repoDir);
    unique.set(resolved.path, resolved);
  }
  return [...unique.values()].sort(compareKeys);
}

/* ------------------------------------------------------------------ 획득 */

function acquire(key, opts, started, deadline) {
  markChildren();
  fs.mkdirSync(path.dirname(key.path), { recursive: true, mode: 0o700 });
  const record = {
    version: RECORD_VERSION,
    scope: key.scope,
    id: key.id ?? null,
    operation: opts.operation ?? path.basename(process.argv[1] ?? 'node'),
    pid: process.pid,
    host: os.hostname(),
    startToken: processStart(process.pid)?.token ?? null,
    processToken: PROCESS_TOKEN,
    acquiredAt: new Date().toISOString(),
    token: randomUUID(),
  };
  const temp = `${key.path}.${record.token}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });

  try {
    for (;;) {
      if (tryLink(temp, key.path)) return { ...key, token: record.token };

      const owner = readRecord(key.path);
      if (owner === MISSING) continue;
      let state = judgeOwner(owner);
      if (state === 'dead' || state === 'reused-pid') {
        const outcome = reclaim(key.path, owner, temp);
        if (outcome === 'reclaimed') continue;
        if (outcome === 'stuck') state = 'unknown';
      }

      const now = Date.now();
      if (now >= deadline) {
        throw new LockError(state === 'unknown' ? 'LOCK_OWNER_UNKNOWN' : 'LOCK_TIMEOUT', {
          scope: key.scope, id: key.id, path: key.path, owner: owner.corrupt ? null : owner, ownerState: state, waitedMs: now - started,
        });
      }
      sleep(Math.min(opts.pollMs ?? 50, deadline - now));
    }
  } finally {
    removeIfExists(temp);
  }
}

function tryLink(from, to) {
  try {
    fs.linkSync(from, to);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

/**
 * 죽은 소유자의 lock 을 지운다. 같은 소유자 token 으로 claim 을 잡은 한 프로세스만 지울 수 있어서,
 * 두 회수자가 동시에 판정해도 그사이 새로 잡힌 lock 을 지우지 않는다.
 */
function reclaim(file, owner, temp) {
  const claim = `${file}.reclaim-${owner.token}`;
  if (!tryLink(temp, claim)) {
    const claimant = readRecord(claim);
    if (claimant === MISSING) return 'busy';
    return judgeOwner(claimant) === 'alive' ? 'busy' : 'stuck';
  }
  try {
    const current = readRecord(file);
    if (current !== MISSING && current.token === owner.token) removeIfExists(file);
    return 'reclaimed';
  } finally {
    removeIfExists(claim);
  }
}

/* ------------------------------------------------------------------ 해제 */

function releaseAll(acquired) {
  const errors = [];
  for (const lock of [...acquired].reverse()) {
    live.delete(lock);
    try {
      release(lock);
    } catch (error) {
      errors.push(error);
    }
  }
  if (live.size === 0) unmarkChildren();
  return errors;
}

function release(lock) {
  const current = readRecord(lock.path);
  if (current === MISSING || current.token !== lock.token) {
    throw new LockError('LOCK_NOT_OWNER', {
      scope: lock.scope, id: lock.id, path: lock.path, owner: current === MISSING || current.corrupt ? null : current,
    });
  }
  fs.unlinkSync(lock.path);
}

function throwFirst(errors) {
  if (errors.length > 0) throw errors[0];
}

function markChildren() {
  const owners = (process.env[OWNER_ENV] ?? '').split(',').filter(Boolean);
  if (!owners.includes(PROCESS_TOKEN)) process.env[OWNER_ENV] = [...owners, PROCESS_TOKEN].join(',');
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => { releaseAll([...live]); });
}

/** 다음에 띄울 자식이 lock 과 무관하게 소유자 토큰을 물려받지 않게 한다. */
function unmarkChildren() {
  const owners = (process.env[OWNER_ENV] ?? '').split(',').filter((token) => token && token !== PROCESS_TOKEN);
  if (owners.length > 0) process.env[OWNER_ENV] = owners.join(',');
  else delete process.env[OWNER_ENV];
}

/* ------------------------------------------------------------------ 소유자 판정 */

const MISSING = Symbol('missing');

function readRecord(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return MISSING;
    throw error;
  }
  try {
    const record = JSON.parse(text);
    const valid = record?.version === RECORD_VERSION && Number.isInteger(record.pid) && record.pid > 0
      && typeof record.host === 'string' && typeof record.token === 'string' && typeof record.processToken === 'string';
    return valid ? record : { corrupt: true };
  } catch {
    return { corrupt: true };
  }
}

/**
 * 'alive'       소유 프로세스가 살아 있다
 * 'dead'        소유 프로세스가 없고 남은 자식도 없다
 * 'reused-pid'  같은 PID 에 다른 프로세스가 떠 있고 남은 자식도 없다
 * 'child-alive' 소유 프로세스는 없지만 그 자식이 아직 돈다
 * 'unknown'     확인할 수 없다 — 회수하지 않는다
 */
function judgeOwner(owner) {
  if (owner.corrupt || owner.host !== os.hostname()) return 'unknown';
  if (!pidExists(owner.pid)) return afterOwnerGone(owner, 'dead');
  const current = processStart(owner.pid);
  if (!current || !owner.startToken) return 'unknown';
  if (current.zombie) return afterOwnerGone(owner, 'dead');
  if (current.token !== owner.startToken) return afterOwnerGone(owner, 'reused-pid');
  return 'alive';
}

function afterOwnerGone(owner, state) {
  const children = childrenAlive(owner.processToken);
  if (children === null) return 'unknown';
  return children ? 'child-alive' : state;
}

function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

let bootId;

/** 프로세스 시작 시점 토큰. PID 가 재사용됐는지 가리는 데 쓴다. 읽을 수 없으면 null. */
function processStart(pid) {
  if (process.platform === 'linux') {
    try {
      bootId ??= fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return { token: `${bootId}:${fields[19]}`, zombie: fields[0] === 'Z' };
    } catch {
      return null;
    }
  }
  const r = run('ps', ['-o', 'lstart=', '-p', String(pid)]);
  return r.code === 0 && r.out ? { token: r.out, zombie: false } : null;
}

/** 소유자의 프로세스 토큰을 물려받은 프로세스가 남았는지. 스캔할 수 없는 플랫폼이면 null. */
function childrenAlive(processToken) {
  if (process.platform !== 'linux') return null;
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    let environ;
    try {
      environ = fs.readFileSync(`/proc/${name}/environ`, 'utf8');
    } catch {
      continue;
    }
    const entry = environ.split('\0').find((line) => line.startsWith(`${OWNER_ENV}=`));
    if (entry && entry.slice(OWNER_ENV.length + 1).split(',').includes(processToken)) return true;
  }
  return false;
}

function removeIfExists(file) {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
}
