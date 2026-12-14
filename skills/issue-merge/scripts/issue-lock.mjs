// !!! SHARED MODULE — edit tools/shared/issue-lock.mjs only !!!
/**
 * issue-lock.mjs — 같은 기계에서 동시에 도는 SAMSARA 프로세스 사이의 파일 기반 lock.
 *
 * 로컬 lock 이다. GitHub 쪽 전역 lock 이 아니다. 다른 clone, 다른 머신, 사용자 터미널,
 * GitHub 웹 UI·Actions 는 이 lock 을 모른다. 원격 경쟁은 조건부 원격 연산이 막는다(ADR-007).
 *
 * 위치(ADR-006)
 *   repository · shared-settings · issue · worktree · agent · git-admin   <git-common-dir>/samsara/locks/
 *   global-user-settings                                                   <home>/.issue/locks/
 *
 * agent 는 herdr agent 이름 하나다. 같은 이름을 띄우는 확인-생성 구간을 묶는다(#257, issue-agent-launch.mjs).
 * herdr 이름은 서버 전체에서 하나지만 이 lock 은 저장소 안의 실행 주체끼리만 막는다.
 *
 * git-admin 은 가장 안쪽 lock 이다. Git 공용 디렉터리(.git/config, 워크트리 등록, fetch 가 훑는 ref)를 바꾸는
 * git 명령 구간만 잡는다. Git 은 이 구간이 겹치면 config lock 충돌이나 만드는 중인 워크트리 HEAD 로 실패한다(#263).
 * 안에 원격 fetch 가 들 수 있어 기다리는 기한이 다른 범위보다 길다.
 *
 * 쓰는 법은 withLocks 하나다. 콜백이 도는 동안만 잡고, 끝나면 놓는다.
 * 사용자 승인 대기나 에이전트 추론을 콜백 안에 넣지 않는다. 예외는 issue-merge 의 resolver 실행 하나다(#573).
 * 모델이 도는 동안 그 워크트리의 worktree lock 을 쥐어, 같은 워크트리의 후속 명령이 끝을 확인하기 전에 돌지 못하게 한다.
 *
 *   withLocks([{ scope: 'issue', id: 202 }, { scope: 'shared-settings' }], () => {
 *     ...짧은 공유 상태 변경...
 *   }, { operation: 'issue-start worktree' });
 *
 * brief: true 는 콜백이 짧고 자식 프로세스를 띄우지 않는다는 선언이다(설정 쓰기). token 을 자식에게 물려주지 않으므로
 * 소유자가 죽으면 자식 스캔 없이 회수한다. 자식 스캔이 없는 비 Linux 에서도 회수되는 이유다(#301).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { threadId } from 'node:worker_threads';
import { redact } from './issue-redact.mjs';

/**
 * git-admin 을 기다리는 기한. 안에서 git-admin 을 잡는 바깥 lock(issue·worktree)을 기다리는 쪽도 이 값을 넘긴다.
 * 바깥 lock 의 소유자가 git-admin 을 이만큼 기다릴 수 있기 때문이다.
 */
export const GIT_ADMIN_TIMEOUT_MS = 120_000;

/** 획득 순서. 순위가 낮은 것부터 잡는다. 범위끼리 포함 관계는 없다. */
const SCOPES = {
  'global-user-settings': { rank: 0, home: true, file: () => 'global-user-settings.lock' },
  repository: { rank: 1, file: () => 'repository.lock' },
  'shared-settings': { rank: 2, file: () => 'shared-settings.lock' },
  issue: { rank: 3, normalize: issueId, file: (id) => `issue-${id}.lock` },
  worktree: { rank: 4, normalize: worktreeId, file: (id) => `worktree-${createHash('sha256').update(id).digest('hex').slice(0, 16)}.lock` },
  agent: { rank: 5, normalize: agentName, file: (id) => `agent-${id}.lock` },
  'git-admin': { rank: 6, file: () => 'git-admin.lock', timeoutMs: GIT_ADMIN_TIMEOUT_MS },
};

const DEFAULT_TIMEOUT_MS = 10_000;

/** 자식 프로세스가 물려받는 환경변수. 지금 쥔 lock 들의 token 을 담아, 소유자가 죽은 뒤 남은 자식을 찾는 데 쓴다. */
export const OWNER_ENV = 'SAMSARA_LOCK_OWNERS';

const RECORD_VERSION = 2;
/** 지금 실행 흐름(동기 중첩·async 콜백)이 쥔 lock. 순서 검사에 쓴다. */
const heldInFlow = new AsyncLocalStorage();
/** 이 프로세스가 쥔 모든 lock. 종료 시 해제와 환경변수 정리에 쓴다. */
const live = new Set();
let exitHookInstalled = false;

/** LOCK_UNSAFE_PATH 의 사유별 [사유, 조치]. 한 줄 오류와 doctor 진단이 같은 문구를 쓴다. */
const UNSAFE_REASONS = {
  symlink: ['lock 폴더가 symlink 다', 'symlink 를 지우고 실제 디렉터리로 되돌린 뒤 다시 실행한다'],
  loop: ['lock 경로가 링크 루프다', '루프를 만드는 symlink 를 지운 뒤 다시 실행한다'],
  dangling: ['대상이 없는 symlink 다', '링크 대상 폴더를 만들거나 symlink 를 지운 뒤 다시 실행한다'],
  owner: ['lock 폴더가 다른 사용자 소유다', '현재 사용자 소유의 디렉터리로 바꾸거나 지운 뒤 다시 실행한다'],
  'not-directory': ['디렉터리가 아닌 파일이다', '그 파일을 옮기거나 지운 뒤 다시 실행한다'],
  permission: ['권한이 없어 lock 을 만들거나 읽을 수 없다', '폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다'],
  'read-only': ['읽기 전용 파일 시스템이라 lock 을 만들 수 없다', '쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다'],
  'symlink-file': ['lock 파일이 symlink 다', '그 lock 을 쥔 작업이 없는지 확인한 뒤 지운다'],
  'file-permission': ['lock 파일을 읽을 권한이 없다', '그 lock 을 쥔 작업이 없는지 확인한 뒤 권한을 되돌리거나(chmod u+rw) 지운다'],
  'directory-file': ['lock 파일 자리에 디렉터리가 있다', '그 lock 을 쥔 작업이 없는지 확인한 뒤 그 디렉터리를 지운다'],
};

/** LOCK_UNSAFE_PATH 밖의 코드별 사유와 조치. gh_env.py 의 같은 코드도 같은 문구를 쓴다. */
const ACTIONS = {
  LOCK_TIMEOUT: (d) => `다른 프로세스(${ownerLabel(d)})가 이 lock 을 쥐고 있어 기다리다 멈췄다. 그 작업이 끝난 뒤 다시 실행한다.`,
  LOCK_OWNER_UNKNOWN: (d) => `소유자(${ownerLabel(d)})를 확인할 수 없어 회수하지 않았다. 그 프로세스가 끝났다면 ${d.claim ?? d.path} 를 지우고 다시 실행한다.`,
  LOCK_HELD_IN_PROCESS: () => '같은 프로세스가 이미 쥔 lock 을 다시 잡으려 했다. 플러그인 결함이니 이 한 줄과 함께 이슈로 보고한다.',
  LOCK_ORDER_VIOLATION: (d) => `${d.heldScope}${d.heldId ? ` ${d.heldId}` : ''} lock 을 쥔 채 앞 순서의 lock 을 잡으려 했다. 플러그인 결함이니 이 한 줄과 함께 이슈로 보고한다.`,
  LOCK_NOT_OWNER: () => '놓으려던 lock 이 다른 프로세스에 의해 지워지거나 바뀌었다. lock 을 쥔 동안 한 작업은 이미 반영됐을 수 있으니 결과를 확인하고, 반영되지 않았을 때만 다시 실행한다.',
};

export class LockError extends Error {
  constructor(code, detail) {
    const unsafe = code === 'LOCK_UNSAFE_PATH' ? UNSAFE_REASONS[detail.reason] : null;
    const tail = unsafe ? `: ${unsafe[0]} — ${unsafe[1]}` : ACTIONS[code] ? ` — ${ACTIONS[code](detail)}` : '';
    super(`${code}: ${detail.scope}${detail.id ? ` ${detail.id}` : ''} (${detail.path})${tail}`);
    this.name = 'LockError';
    this.code = code;
    Object.assign(this, detail);
    if (unsafe) [this.why, this.suggestedAction] = unsafe;
  }
}

function ownerLabel({ owner, claim }) {
  return claim ? '회수 claim 을 잡은 프로세스' : owner ? `pid ${owner.pid} @ ${owner.host}` : '기록을 읽을 수 없는 소유자';
}

/** git 실행이 실패한 이유. 저장소가 아닌 경우와 git 이 시그널로 죽거나 실행되지 못한 경우를 오류에서 구분할 수 있게 한다. */
export function gitFailure(r) {
  const why = r.error?.code ?? (r.signal ? `signal ${r.signal}` : `exit ${r.status}`);
  const detail = redact((r.stderr || '').trim().split('\n')[0]);
  return detail ? `${why}: ${detail}` : why;
}

/** 로컬 저장소 식별자. linked worktree 는 같은 값, 다른 clone 은 다른 값이 나온다. */
export function repoIdentity(cwd = process.cwd()) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' });
  const out = (r.stdout || '').replace(/\n$/, '');
  if (r.status !== 0 || !out) throw new Error(`git 저장소가 아니다: ${cwd} (${gitFailure(r)})`);
  return fs.realpathSync(out);
}

/**
 * file 옆에 `.이름.<pid>.<난수>.tmp` 를 0600·O_EXCL 로 만들어 data 를 쓰고 fsync 한다. 최종 권한은 mode 다.
 * 실패하면 임시 파일을 지운다. 이름 규칙은 설정의 죽은 임시 파일 정리와 Journal 의 오래된 임시 파일 정리가 알아본다.
 */
export function writeTempFile(file, data, { mode = 0o600 } = {}) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeSync(fd, data);
    if (mode !== 0o600) fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  return temp;
}

/** 기록 파일을 통째로 바꾼다. 임시 파일 → rename → 디렉터리 fsync. 디렉터리는 호출자가 만든다. */
export function writeFileAtomic(file, data, opts) {
  const temp = writeTempFile(file, data, opts);
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  syncDir(path.dirname(file));
}

function syncDir(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // 디렉터리 fsync 를 지원하지 않는 플랫폼(Windows)에서는 rename 의 원자성까지만 보장한다.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** 기록마다 남기는 저장소 식별자. repoIdentity 가 돌려준 git 공용 디렉터리의 해시 앞 16자다. */
export function repositoryId(gitCommonDir) {
  return createHash('sha256').update(gitCommonDir).digest('hex').slice(0, 16);
}

/**
 * `git worktree list --porcelain [...extra]` 를 git-admin 밖에서 읽는다.
 * 다른 프로세스가 lock 안에서 워크트리를 만들거나 지우는 순간에는 반쯤 쓰거나 반쯤 지운 `.git/worktrees/<x>/` 를 읽다가
 * 명령 전체가 실패한다(`failed to read .git/worktrees/<x>/commondir`, #320 실측. 지우는 중이면
 * `Invalid path '.git/worktrees/<x>'`, #333 실측). 그 실패만 잠깐 뒤 다시 읽는다.
 * 다시 읽는 창은 1초, timeout 을 주면 재시도를 합친 전체 기한이다.
 */
export function readWorktreeList(cwd, extra = [], { timeout } = {}) {
  const deadline = Date.now() + (timeout ?? 1_000);
  for (;;) {
    const r = spawnSync('git', ['worktree', 'list', '--porcelain', ...extra], {
      cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeout && Math.max(1, deadline - Date.now()),
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    const result = { code: r.status ?? 1, out: (r.stdout || '').trim(), err: redact((r.stderr || '').trim()) };
    if (result.code === 0 || Date.now() + 50 >= deadline || !/(failed to read|Invalid path) .*worktrees\//.test(result.err)) {
      return { ...result, diagnostic: gitFailure(r) };
    }
    sleep(50);
  }
}

export function lockPath(key, opts = {}) {
  return resolveKey(key, opts).path;
}

/**
 * keys 를 고정 순서로 모두 잡고 fn 을 실행한 뒤 역순으로 놓는다.
 * fn 이 Promise 를 돌려주면 settle 된 뒤에 놓는다.
 *
 * opts: cwd, home, operation, timeoutMs(기본은 잡는 범위의 기한 중 가장 긴 값, 범위에 없으면 10000), pollMs(기본 50), brief,
 *       gitCommonDir(repoIdentity 가 돌려주는 값. 주면 git 을 부르지 않고 그 저장소의 lock 을 잡는다)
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
  const deadline = started + (opts.timeoutMs ?? Math.max(DEFAULT_TIMEOUT_MS, ...ordered.map((key) => SCOPES[key.scope].timeoutMs ?? 0)));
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

/**
 * 남은 lock 파일과 그 소유자 상태. 잡거나 회수하거나 지우지 않는다(#217 doctor).
 * kind: lock(`*.lock`) | claim(`*.lock.reclaim-<token>`, 회수 중) | pending(`*.lock.<token>.tmp`, 대기자의 소유자 기록)
 * reclaimable 은 다음 획득이 회수하는 상태(dead·reused-pid)다. unknown 은 자동으로 회수되지 않는다.
 * onUnsafe(error, scope) 를 주면 안전하지 않은 lock 폴더(그 범위 전체)나 symlink 인 lock 파일(그 파일만)을 넘기고 건너뛰어 나머지를 계속 읽는다.
 * checkWritable 이면 lock 을 잡고 쓸 폴더(없으면 만들어질 자리의 상위 폴더)에 권한이 없는 것도 onUnsafe 로 넘긴다.
 */
export function inspectLocks({ cwd, home, onUnsafe, checkWritable = false } = {}) {
  const found = [];
  for (const scope of ['global-user-settings', 'repository']) {
    const key = resolveKey({ scope }, { cwd, home });
    const guarded = lockDirectories(key);
    const dir = guarded.at(-1);
    let names = [];
    try {
      for (const part of guarded) checkLockDirectory(part, key);
      names = readLockDirectory(key, dir);
    } catch (error) {
      if (onUnsafe && error.code === 'LOCK_UNSAFE_PATH') {
        onUnsafe(error, scope);
        continue;
      }
      if (error.code !== 'ENOENT') throw error;
    }
    if (checkWritable && onUnsafe) {
      try {
        for (const usable of usableDirectories(key)) assertUsable(key, usable);
      } catch (error) {
        if (error.code !== 'LOCK_UNSAFE_PATH') throw error;
        onUnsafe(error, scope);
      }
    }
    for (const name of names) {
      const kind = name.endsWith('.lock') ? 'lock' : name.includes('.lock.reclaim-') ? 'claim' : /\.lock\..+\.tmp$/.test(name) ? 'pending' : null;
      if (!kind) continue;
      const file = path.join(dir, name);
      let owner;
      try {
        owner = readRecord(file);
      } catch (error) {
        if (onUnsafe && error.code === 'LOCK_UNSAFE_PATH') {
          onUnsafe(error, scope);
          continue;
        }
        throw error;
      }
      if (owner === MISSING) continue;
      const ownerState = judgeOwner(owner);
      const valid = !owner.corrupt;
      found.push({
        path: file,
        kind,
        scope: valid ? owner.scope ?? null : null,
        id: valid ? owner.id ?? null : null,
        operation: valid ? owner.operation ?? null : null,
        pid: valid ? owner.pid : null,
        host: valid ? owner.host : null,
        acquiredAt: valid ? owner.acquiredAt ?? null : null,
        ownerState,
        reclaimable: ownerState === 'dead' || ownerState === 'reused-pid',
      });
    }
  }
  return found;
}

/* ------------------------------------------------------------------ 키 */

/** herdr 의 agent 이름 규칙 `[a-z][a-z0-9_-]{0,31}`. 파일 이름에 그대로 쓴다. */
function agentName(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(value)) throw new TypeError(`agent lock id 는 herdr agent 이름이어야 한다: ${value}`);
  return value;
}

function issueId(value) {
  const n = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new TypeError(`issue lock id 는 양의 정수여야 한다: ${value}`);
  return String(n);
}

/** 아직 없는 워크트리 경로도 만들어진 뒤와 같은 값이 나오게, 존재하는 가장 가까운 조상을 realpath 로 푼다. worktree lock 의 id 다. */
export function worktreeId(value, opts = {}) {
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
  const repoDir = needsRepo ? opts.gitCommonDir ?? repoIdentity(opts.cwd) : undefined;
  const unique = new Map();
  for (const key of keys) {
    const resolved = resolveKey(key, opts, repoDir);
    unique.set(resolved.path, resolved);
  }
  return [...unique.values()].sort(compareKeys);
}

/* ------------------------------------------------------------------ 획득 */

function acquire(key, opts, started, deadline) {
  ensureLockDir(key);
  const record = {
    version: RECORD_VERSION,
    scope: key.scope,
    id: key.id ?? null,
    operation: opts.operation ?? path.basename(process.argv[1] ?? 'node'),
    pid: process.pid,
    thread: threadId,
    host: os.hostname(),
    startToken: processStart(process.pid)?.token ?? null,
    acquiredAt: new Date().toISOString(),
    token: randomUUID(),
    ...(opts.brief ? { brief: true } : {}),
  };
  const temp = `${key.path}.${record.token}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });

  try {
    for (;;) {
      if (tryLink(temp, key.path)) {
        try {
          // 기록은 대기 전에 썼다. 파일 시각을 잡은 순간으로 맞춰야 brief 대기자가 오래된 lock 을 가린다.
          fs.utimesSync(key.path, new Date(), new Date());
          removeLeftovers(key.path, temp);
        } catch (error) {
          removeIfExists(key.path);
          throw error;
        }
        markChildren(record.token, opts.brief);
        return { ...key, token: record.token };
      }

      const owner = readRecord(key.path);
      if (owner === MISSING) continue;
      let state = judgeOwner(owner);
      let claim = null;
      // 같은 이벤트 루프가 쥔 lock 은 그 루프가 돌아야 풀린다. 동기로 기다리면 timeout 까지 확실히 멈춘다.
      if (state === 'alive' && owner.pid === process.pid && owner.thread === threadId) {
        throw new LockError('LOCK_HELD_IN_PROCESS', {
          scope: key.scope, id: key.id, path: key.path, owner, ownerState: state, waitedMs: Date.now() - started,
        });
      }
      if (state === 'dead' || state === 'reused-pid') {
        const outcome = reclaim(key.path, owner, temp);
        if (outcome.reclaimed) continue;
        if (outcome.stuck) {
          state = 'unknown';
          claim = outcome.stuck;
        }
      }

      const now = Date.now();
      // brief lock 은 기한보다 오래 쥐지 않는다. 그보다 오래된 확인 불가 소유자는 기다려도 풀리지 않는다.
      // 기준은 요청 시점이 아니라 lock 파일 나이(소유자가 잡은 시각으로 맞춘 mtime)다. 방금 잡힌 lock 이면 나이가 기한을 넘을 때 멈춘다.
      if (now >= deadline || (state === 'unknown' && opts.brief && heldLongerThan(key.path, deadline - started))) {
        throw new LockError(state === 'unknown' ? 'LOCK_OWNER_UNKNOWN' : 'LOCK_TIMEOUT', {
          scope: key.scope, id: key.id, path: key.path, owner: owner.corrupt ? null : owner, ownerState: state, waitedMs: now - started, claim,
        });
      }
      sleep(Math.min(opts.pollMs ?? 50, deadline - now));
    }
  } finally {
    removeIfExists(temp);
  }
}

/**
 * lock 디렉터리(`samsara/`, `locks/`)가 symlink 거나 다른 사용자 소유면 다른 곳에 lock 을 만들게 되므로 멈춘다.
 * 사용자 범위는 `locks/` 만 본다. `~/.issue` 자체를 dotfiles 로 링크해 두는 설정은 그대로 따른다.
 */
function ensureLockDir(key) {
  const guarded = lockDirectories(key);
  const top = path.dirname(guarded[0]);
  try {
    fs.mkdirSync(top, { recursive: true, mode: 0o700 });
  } catch (error) {
    // 대상이 없는 symlink 위에서는 mkdir -p 가 ENOENT 로 끝난다.
    const dangling = error.code === 'ENOENT' && brokenLink(existingAncestor(top)) === 'dangling';
    throw dangling ? unsafeLockPath(key, existingAncestor(top), 'dangling') : lockPathError(key, top, error);
  }
  for (const part of guarded) {
    try {
      fs.mkdirSync(part, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw lockPathError(key, part, error);
    }
    checkLockDirectory(part, key);
  }
  for (const dir of usableDirectories(key)) assertUsable(key, dir);
}

function lockDirectories(key) {
  const dir = path.dirname(key.path);
  return SCOPES[key.scope].home ? [dir] : [path.dirname(dir), dir];
}

/** lock 을 쥔 동안 읽고 쓸 폴더. 사용자 범위 lock 은 설정 폴더(`~/.issue`)에 쓰려고 잡는다. */
function usableDirectories(key) {
  const dir = path.dirname(key.path);
  return SCOPES[key.scope].home ? [path.dirname(dir), dir] : [dir];
}

function checkLockDirectory(dir, key) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    throw lockPathError(key, dir, error);
  }
  if (stat.isSymbolicLink()) throw unsafeLockPath(key, dir, brokenLink(dir) ?? 'symlink');
  if (!stat.isDirectory()) throw unsafeLockPath(key, dir, 'not-directory');
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw unsafeLockPath(key, dir, 'owner');
}

/** dir 이 아직 없으면 만들어질 자리의 가장 가까운 상위 폴더를 본다. lock 정리는 폴더를 읽으므로 읽기 권한도 본다. */
function assertUsable(key, dir) {
  const target = existingAncestor(dir);
  try {
    fs.accessSync(target, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch (error) {
    // lstat 로 찾은 자리를 access 가 못 찾으면 대상이 없는 symlink 다.
    throw error.code === 'ENOENT' ? unsafeLockPath(key, target, 'dangling') : lockPathError(key, target, error);
  }
}

/** 읽은 이름으로 lock 파일을 열려면 폴더 검색(x) 권한도 있어야 한다. 없으면 파일 조치가 아니라 폴더 조치를 낸다. */
function readLockDirectory(key, dir) {
  try {
    const names = fs.readdirSync(dir).sort();
    fs.accessSync(dir, fs.constants.X_OK);
    return names;
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') throw unsafeLockPath(key, dir, 'permission');
    throw lockPathError(key, dir, error);
  }
}

/** lock 경로의 fs 오류를 사유가 붙은 LOCK_UNSAFE_PATH 로 바꾼다. ENOENT 처럼 경로 문제가 아닌 오류는 그대로 돌려준다. */
function lockPathError(key, dir, error) {
  switch (error.code) {
    case 'ELOOP': return unsafeLockPath(key, dir, 'loop');
    case 'ENOTDIR': case 'EEXIST': {
      const at = existingAncestor(dir);
      return unsafeLockPath(key, at, brokenLink(at) ?? 'not-directory');
    }
    case 'EACCES': case 'EPERM': return unsafeLockPath(key, existingAncestor(dir), 'permission');
    case 'EROFS': return unsafeLockPath(key, existingAncestor(dir), 'read-only');
    default: return error;
  }
}

function existingAncestor(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    try {
      fs.lstatSync(current);
      return current;
    } catch {
      if (path.dirname(current) === current) return current;
    }
  }
}

/** symlink 를 따라가지 못하면 그 사유(loop·dangling), 따라가지면 null. */
function brokenLink(file) {
  try {
    fs.statSync(file);
    return null;
  } catch (error) {
    return error.code === 'ELOOP' ? 'loop' : error.code === 'ENOENT' ? 'dangling' : null;
  }
}

function unsafeLockPath(key, dir, reason) {
  return new LockError('LOCK_UNSAFE_PATH', { scope: key.scope, id: key.id, path: dir, reason });
}

function heldLongerThan(file, ms) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs > ms;
  } catch {
    return false;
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
 * 죽은 소유자의 파일(lock 또는 claim)을 지운다. 같은 소유자 token 으로 claim 을 잡은 한 프로세스만 지울 수 있어서,
 * 두 회수자가 동시에 판정해도 그사이 새로 잡힌 파일을 지우지 않는다. claim 을 잡은 회수자가 죽었으면
 * 그 claim 도 같은 방법으로 회수한다.
 *
 * 돌려주는 값: { reclaimed: true } | { busy: true } | { stuck: <확인할 수 없는 claimant 의 claim 경로> }
 */
function reclaim(file, owner, temp) {
  const claim = `${file}.reclaim-${owner.token}`;
  for (;;) {
    if (tryLink(temp, claim)) break;
    const claimant = readRecord(claim);
    if (claimant === MISSING) return { busy: true };
    const state = judgeOwner(claimant);
    if (state === 'unknown') return { stuck: claim };
    if (state !== 'dead' && state !== 'reused-pid') return { busy: true };
    const nested = reclaim(claim, claimant, temp);
    if (!nested.reclaimed) return nested;
  }
  try {
    const current = readRecord(file);
    if (current !== MISSING && current.token === owner.token) removeIfExists(file);
    return { reclaimed: true };
  } finally {
    removeIfExists(claim);
  }
}

/**
 * 대기자는 `.tmp` 를 만들자마자 기록을 쓴다. JSON 으로 읽을 수 없는 `.tmp` 가 이보다 오래됐으면 기록을 쓰기 전에 죽은 것이다(#373).
 * 형식만 다른 기록(다른 버전의 대기자)은 살아 있을 수 있으므로 지우지 않는다.
 */
const UNREADABLE_TEMP_MS = 60_000;

/**
 * 막 잡은 lock 옆에 crash 로 남은 파일을 치운다. 대기자가 죽어 남은 `.tmp` 소유자 기록은 그 대기자만 쓰므로 바로 지우고,
 * 회수자가 죽어 남은 claim 은 reclaim 으로 지운다. 소유자를 확인할 수 없는 파일과 아직 쓰는 중일 수 있는 파일은 둔다.
 */
function removeLeftovers(file, temp) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  for (const name of fs.readdirSync(dir)) {
    const leftover = path.join(dir, name);
    if (!name.startsWith(prefix) || leftover === temp) continue;
    const owner = readRecord(leftover);
    if (owner === MISSING) continue;
    if (owner.corrupt) {
      if (owner.unparsable && name.endsWith('.tmp') && heldLongerThan(leftover, UNREADABLE_TEMP_MS)) removeIfExists(leftover);
      continue;
    }
    const state = judgeOwner(owner);
    if (state !== 'dead' && state !== 'reused-pid') continue;
    if (name.endsWith('.tmp')) removeIfExists(leftover);
    else reclaim(leftover, owner, temp);
  }
}

/* ------------------------------------------------------------------ 해제 */

function releaseAll(acquired) {
  const errors = [];
  for (const lock of [...acquired].reverse()) {
    live.delete(lock);
    unmarkChildren(lock.token);
    try {
      release(lock);
    } catch (error) {
      errors.push(error);
    }
  }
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

/** 이 lock 을 쥔 동안 띄운 자식이 lock token 을 물려받게 한다. brief lock 은 자식을 띄우지 않으므로 물려주지 않는다. */
function markChildren(token, brief) {
  if (!brief) {
    const owners = (process.env[OWNER_ENV] ?? '').split(',').filter(Boolean);
    process.env[OWNER_ENV] = [...owners, token].join(',');
  }
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => { releaseAll([...live]); });
}

/** 놓은 lock 의 token 을 다음에 띄울 자식이 물려받지 않게 한다. */
function unmarkChildren(token) {
  const owners = (process.env[OWNER_ENV] ?? '').split(',').filter((owner) => owner && owner !== token);
  if (owners.length > 0) process.env[OWNER_ENV] = owners.join(',');
  else delete process.env[OWNER_ENV];
}

/* ------------------------------------------------------------------ 소유자 판정 */

const MISSING = Symbol('missing');

/** lock·claim 파일이 symlink 면 따라가지 않는다. 링크 대상의 기록으로 소유자를 판정하거나 그 파일을 지우게 된다. */
function readRecord(file) {
  let text;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      text = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error.code === 'ENOENT') return MISSING;
    if (error.code === 'ELOOP') throw new LockError('LOCK_UNSAFE_PATH', { scope: 'symlink', path: file, reason: 'symlink-file' });
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new LockError('LOCK_UNSAFE_PATH', { scope: 'file', path: file, reason: 'file-permission' });
    if (error.code === 'EISDIR') throw new LockError('LOCK_UNSAFE_PATH', { scope: 'file', path: file, reason: 'directory-file' });
    throw error;
  }
  try {
    const record = JSON.parse(text);
    const valid = record?.version === RECORD_VERSION && Number.isInteger(record.pid) && record.pid > 0
      && typeof record.host === 'string' && typeof record.token === 'string';
    return valid ? record : { corrupt: true };
  } catch {
    return { corrupt: true, unparsable: true };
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
  if (owner.brief === true) return state;
  const children = childrenAlive(owner.token);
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
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
  const out = (r.stdout || '').trim();
  return r.status === 0 && out ? { token: out, zombie: false } : null;
}

/** token 별로 마지막에 찾은 자식. child-alive 대기 중 poll 마다 /proc 전체를 다시 훑지 않게 먼저 확인한다. */
const lastChild = new Map();

/**
 * lock token 을 물려받은 프로세스가 남았는지. 스캔할 수 없는 플랫폼이면 null.
 * 다른 프로세스의 환경변수를 읽는 방법은 Linux /proc 만 쓴다(ADR-007).
 */
function childrenAlive(token) {
  if (process.platform !== 'linux') return null;
  const hinted = lastChild.get(token);
  if (hinted && carriesToken(hinted, token)) return true;
  lastChild.delete(token);
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    if (carriesToken(name, token)) {
      lastChild.set(token, name);
      return true;
    }
  }
  return false;
}

function carriesToken(pid, token) {
  let environ;
  try {
    environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
  } catch {
    return false;
  }
  const entry = environ.split('\0').find((line) => line.startsWith(`${OWNER_ENV}=`));
  return Boolean(entry && entry.slice(OWNER_ENV.length + 1).split(',').includes(token));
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
