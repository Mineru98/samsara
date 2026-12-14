import '../../tests/isolate-git-env.mjs';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OWNER_ENV, inspectLocks, lockPath, readWorktreeList, repoIdentity, withLocks } from './issue-lock.mjs';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = os.tmpdir();

const LINUX_ONLY = process.platform !== 'linux' && 'child scan reads Linux /proc only; other platforms hold dead owners as LOCK_OWNER_UNKNOWN (ADR-007)';
const MODULE_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-lock.mjs')).href;

const WORKER = `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const args = JSON.parse(process.env.LOCK_WORKER);
const { withLocks } = await import(args.module);
const say = (value) => fs.writeSync(1, JSON.stringify(value) + '\\n');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
if (args.startAt) sleep(args.startAt - Date.now());
try {
  withLocks(args.keys, () => {
    if (args.spawnChild) {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      child.unref();
      say({ child: child.pid });
    }
    say({ acquired: true, pid: process.pid });
    if (args.exitInside) process.exit(0);
    if (args.holdMs) sleep(args.holdMs);
    if (args.releaseFile) while (!fs.existsSync(args.releaseFile)) sleep(20);
  }, { cwd: args.cwd, home: args.home, timeoutMs: args.timeoutMs ?? 0, operation: 'lock-test', brief: args.brief });
  say({ released: true });
} catch (error) {
  say({ error: error.code, ownerState: error.ownerState, ownerPid: error.owner?.pid });
}
`;

let root;
let home;

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'samsara-lock-')));
  home = path.join(root, 'home');
  fs.mkdirSync(home);
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=lock-test', '-c', 'user.email=lock@test', ...args], {
    cwd, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, HOME: home },
  }).trim();
}

function scratch(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 커밋 하나가 있는 주 체크아웃과 linked worktree 하나. */
function repoWithWorktree(name) {
  const main = scratch(`${name}/main`);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
  const linked = path.join(root, name, 'linked');
  git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
  return { main, linked };
}

/** 자식 스캔이 없는 플랫폼. Linux procps 의 `ps -o lstart=` 가 macOS 와 같은 시작 시각 경로를 탄다. */
const AS_DARWIN = ['--import', `data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})`];

function worker(args) {
  const proc = spawn(process.execPath, [...(args.darwin ? AS_DARWIN : []), '--input-type=module', '-e', WORKER], {
    env: { ...process.env, HOME: home, LOCK_WORKER: JSON.stringify({ module: MODULE_URL, home, ...args }) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const messages = [];
  const waiters = [];
  let buffer = '';
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines.filter(Boolean)) {
      messages.push(JSON.parse(line));
      for (const waiter of [...waiters]) waiter();
    }
  });
  const exited = new Promise((resolve) => proc.on('exit', resolve));
  const waitFor = (predicate) => new Promise((resolve, reject) => {
    const check = () => {
      const found = messages.find(predicate);
      if (found) { waiters.splice(waiters.indexOf(check), 1); resolve(found); }
    };
    waiters.push(check);
    exited.then(() => setImmediate(() => reject(new Error(`worker exited: ${JSON.stringify(messages)}`))));
    check();
  });
  return { proc, messages, exited, waitFor };
}

async function holder(cwd, keys, extra = {}) {
  const releaseFile = path.join(root, `release-${Math.random().toString(16).slice(2)}`);
  const w = worker({ cwd, keys, releaseFile, ...extra });
  await w.waitFor((m) => m.acquired);
  return {
    ...w,
    async release() {
      fs.writeFileSync(releaseFile, '');
      await w.exited;
    },
    async kill() {
      w.proc.kill('SIGKILL');
      await w.exited;
    },
  };
}

function attempt(keys, opts) {
  try {
    withLocks(keys, () => {}, opts);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

function readLock(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function exitedPid() {
  const proc = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await new Promise((resolve) => proc.on('exit', resolve));
  return proc.pid;
}

/** 지금 이 프로세스 이름으로 key 를 잠깐 잡아 만든 소유자 기록. 필드를 바꿔 다른 소유자를 흉내 낸다. */
function ownRecord(key, cwd) {
  let record;
  withLocks([key], () => { record = readLock(lockPath(key, { cwd })); }, { cwd });
  return record;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('repository identity', () => {
  test('linked worktree and subdirectory share the identity, a bare repo has its own', () => {
    const { main, linked } = repoWithWorktree('identity');
    const sub = scratch('identity/main/nested/dir');
    const bare = scratch('identity/bare.git');
    git(bare, 'init', '-q', '--bare');

    assert.equal(repoIdentity(main), path.join(main, '.git'));
    assert.equal(repoIdentity(linked), repoIdentity(main));
    assert.equal(repoIdentity(sub), repoIdentity(main));
    assert.equal(repoIdentity(bare), bare);
    assert.throws(() => repoIdentity(scratch('identity/not-a-repo')));
  });

  test('separate git directory with trailing whitespace keeps its identity and git-admin lock', () => {
    const main = scratch('identity-separate/main');
    const gitDir = path.join(root, 'identity-separate', 'git-dir ');
    git(main, 'init', '-q', '--separate-git-dir', gitDir);
    assert.equal(repoIdentity(main), gitDir);
    const key = { scope: 'git-admin' };
    const expected = path.join(gitDir, 'samsara', 'locks', 'git-admin.lock');
    withLocks([key], () => assert.equal(fs.existsSync(expected), true), { cwd: main });
    assert.equal(fs.existsSync(expected), false);
  });

  test('repository locks live under <git-common-dir>/samsara/locks, user settings lock under home', () => {
    const { main, linked } = repoWithWorktree('location');
    const expected = path.join(main, '.git', 'samsara', 'locks', 'issue-202.lock');
    assert.equal(lockPath({ scope: 'issue', id: 202 }, { cwd: main }), expected);
    assert.equal(lockPath({ scope: 'issue', id: '202' }, { cwd: linked }), expected);
    assert.equal(
      lockPath({ scope: 'global-user-settings' }, { home }),
      path.join(home, '.issue', 'locks', 'global-user-settings.lock'),
    );
  });

  test('issue lock id beyond the safe integer range or in non-decimal form is rejected', () => {
    const { main } = repoWithWorktree('unsafe-id');
    for (const id of ['99999999999999999999', '9007199254740992', '1e3', '0x10', ' 7', '0', 'abc']) {
      assert.throws(() => lockPath({ scope: 'issue', id }, { cwd: main }), /양의 정수/, id);
    }
    assert.equal(lockPath({ scope: 'issue', id: '9007199254740991' }, { cwd: main }),
      path.join(main, '.git', 'samsara', 'locks', 'issue-9007199254740991.lock'));
  });
});

describe('T52 same repository through linked worktrees', () => {
  test('simultaneous requests from two linked worktrees: exactly one acquires', async () => {
    const { main, linked } = repoWithWorktree('t52-race');
    const releaseFile = path.join(root, 't52-race-release');
    const startAt = Date.now() + 1500;
    const workers = Array.from({ length: 6 }, (_, i) => worker({
      cwd: i % 2 === 0 ? main : linked,
      keys: [{ scope: 'issue', id: 52 }],
      startAt,
      releaseFile,
      timeoutMs: 0,
    }));
    await Promise.all(workers.map((w) => w.waitFor((m) => m.acquired || m.error)));
    fs.writeFileSync(releaseFile, '');
    await Promise.all(workers.map((w) => w.exited));
    const results = workers.map((w) => w.messages.find((m) => m.acquired || m.error));

    assert.equal(results.filter((r) => r.acquired).length, 1, JSON.stringify(results));
    assert.deepEqual(results.filter((r) => r.error).map((r) => r.error), Array(5).fill('LOCK_TIMEOUT'));
  });

  test('a lock held from the main checkout blocks the same scope from the linked worktree', async () => {
    const { main, linked } = repoWithWorktree('t52-hold');
    const h = await holder(main, [{ scope: 'shared-settings' }]);
    const blocked = worker({ cwd: linked, keys: [{ scope: 'shared-settings' }], timeoutMs: 300 });
    await blocked.exited;
    const other = worker({ cwd: linked, keys: [{ scope: 'issue', id: 1 }], timeoutMs: 0 });
    await other.exited;
    await h.release();

    assert.deepEqual(blocked.messages.at(-1), { error: 'LOCK_TIMEOUT', ownerState: 'alive', ownerPid: h.proc.pid });
    assert.ok(other.messages.some((m) => m.acquired), 'a different scope is not blocked');
  });
});

describe('T69 separate clones', () => {
  test('two clones of one origin do not block each other', async () => {
    const origin = scratch('t69/origin');
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'init');
    const a = path.join(root, 't69', 'a');
    const b = path.join(root, 't69', 'b');
    git(root, 'clone', '-q', origin, a);
    git(root, 'clone', '-q', origin, b);
    const key = [{ scope: 'issue', id: 69 }];

    const h = await holder(a, key);
    const result = attempt(key, { cwd: b, timeoutMs: 0 });
    await h.release();

    assert.equal(result.ok, true, result.error?.message);
    assert.notEqual(lockPath(key[0], { cwd: a }), lockPath(key[0], { cwd: b }));
  });
});

describe('T27 T28 owner liveness', { skip: LINUX_ONLY }, () => {
  test('T27 a lock whose owner process was killed is reclaimed', async () => {
    const { main } = repoWithWorktree('t27');
    const key = [{ scope: 'issue', id: 27 }];
    const h = await holder(main, key);
    await h.kill();
    assert.ok(fs.existsSync(lockPath(key[0], { cwd: main })), 'killed owner leaves its lock file');

    let ownerPid;
    withLocks(key, () => { ownerPid = readLock(lockPath(key[0], { cwd: main })).pid; }, { cwd: main, timeoutMs: 2000 });
    assert.equal(ownerPid, process.pid);
    assert.equal(fs.existsSync(lockPath(key[0], { cwd: main })), false);
  });

  test('T27 several processes reclaiming the same dead lock: exactly one acquires', async () => {
    const { main, linked } = repoWithWorktree('t27-race');
    const key = [{ scope: 'issue', id: 270 }];
    const h = await holder(main, key);
    await h.kill();

    const releaseFile = path.join(root, 't27-race-release');
    const startAt = Date.now() + 1500;
    const workers = Array.from({ length: 6 }, (_, i) => worker({
      cwd: i % 2 === 0 ? main : linked, keys: key, startAt, releaseFile, timeoutMs: 0,
    }));
    await Promise.all(workers.map((w) => w.waitFor((m) => m.acquired || m.error)));
    fs.writeFileSync(releaseFile, '');
    await Promise.all(workers.map((w) => w.exited));
    const results = workers.map((w) => w.messages.find((m) => m.acquired || m.error));

    assert.equal(results.filter((r) => r.acquired).length, 1, JSON.stringify(results));
    assert.ok(results.filter((r) => r.error).every((r) => r.error === 'LOCK_TIMEOUT'), JSON.stringify(results));
  });

  test('T28 a lock held by a live owner is never force-released', async () => {
    const { main, linked } = repoWithWorktree('t28');
    const key = [{ scope: 'worktree', id: linked }];
    const file = lockPath(key[0], { cwd: main });
    const h = await holder(main, key);
    const before = fs.readFileSync(file);

    const result = attempt(key, { cwd: linked, timeoutMs: 300 });
    const during = fs.readFileSync(file);
    await h.release();

    assert.equal(result.error?.code, 'LOCK_TIMEOUT');
    assert.equal(result.error.ownerState, 'alive');
    assert.deepEqual(during, before);
    assert.equal(fs.existsSync(file), false, 'the owner released it itself');
  });

  test('an owner that exits inside the callback still releases', async () => {
    const { main } = repoWithWorktree('exit');
    const key = [{ scope: 'repository' }];
    const w = worker({ cwd: main, keys: key, exitInside: true });
    await w.exited;
    assert.ok(w.messages.some((m) => m.acquired));
    assert.equal(fs.existsSync(lockPath(key[0], { cwd: main })), false);
  });
});

describe('T53 PID reuse and surviving children', { skip: LINUX_ONLY }, () => {
  test('a live PID that started at a different time is treated as a reused PID and reclaimed', async () => {
    const { main } = repoWithWorktree('t53-reuse');
    const key = [{ scope: 'issue', id: 53 }];
    const file = lockPath(key[0], { cwd: main });
    const h = await holder(main, key);
    fs.writeFileSync(file, JSON.stringify({ ...readLock(file), startToken: 'an-earlier-process-with-this-pid' }));

    let ownerPid;
    const result = (() => {
      try {
        withLocks(key, () => { ownerPid = readLock(file).pid; }, { cwd: main, timeoutMs: 2000 });
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    })();
    await h.kill();

    assert.equal(pidAlive(h.proc.pid), false);
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(ownerPid, process.pid);
  });

  test('a dead owner whose child is still running is not reclaimed until the child ends', async () => {
    const { main } = repoWithWorktree('t53-child');
    const key = [{ scope: 'issue', id: 530 }];
    const file = lockPath(key[0], { cwd: main });
    const h = await holder(main, key, { spawnChild: true });
    const { child } = await h.waitFor((m) => m.child);
    await h.kill();

    try {
      assert.equal(pidAlive(child), true, 'child outlives its parent');
      const blocked = attempt(key, { cwd: main, timeoutMs: 300 });
      assert.equal(blocked.error?.code, 'LOCK_TIMEOUT');
      assert.equal(blocked.error.ownerState, 'child-alive');
      assert.ok(fs.existsSync(file));
    } finally {
      process.kill(child, 'SIGKILL');
    }
    const deadline = Date.now() + 5000;
    while (pidAlive(child) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));

    const result = attempt(key, { cwd: main, timeoutMs: 2000 });
    assert.equal(result.ok, true, result.error?.message);
  });
});

describe('same process', () => {
  test('a second async flow asking for a key this process holds fails at once instead of waiting out the timeout', async () => {
    const { main } = repoWithWorktree('same-process');
    const key = [{ scope: 'issue', id: 31 }];
    const first = withLocks(key, () => new Promise((r) => setTimeout(r, 100)), { cwd: main });
    const started = Date.now();
    const second = await new Promise((resolve) => setTimeout(() => resolve(attempt(key, { cwd: main, timeoutMs: 5000 })), 10));
    const elapsed = Date.now() - started;
    await first;

    assert.equal(second.error?.code, 'LOCK_HELD_IN_PROCESS');
    assert.equal(second.error.ownerState, 'alive');
    assert.equal(second.error.owner.pid, process.pid);
    assert.ok(elapsed < 1000, `returned after ${elapsed}ms`);
    assert.equal(attempt(key, { cwd: main, timeoutMs: 0 }).ok, true, 'the key is free once the first flow settles');
  });

  test('another copy of the module loaded in the same process also fails at once', async () => {
    const { main } = repoWithWorktree('same-process-copy');
    const copy = await import(`${MODULE_URL}?copy`);
    const key = [{ scope: 'issue', id: 32 }];
    const started = Date.now();
    let error;
    withLocks(key, () => {
      try {
        copy.withLocks(key, () => {}, { cwd: main, timeoutMs: 5000 });
      } catch (e) {
        error = e;
      }
    }, { cwd: main });

    assert.equal(error?.code, 'LOCK_HELD_IN_PROCESS');
    assert.ok(Date.now() - started < 1000);
  });

  test('a worker thread of the same process still waits for the main thread to release', async () => {
    const { main } = repoWithWorktree('same-process-thread');
    const key = [{ scope: 'issue', id: 33 }];
    const { Worker } = await import('node:worker_threads');
    const code = `
      const { workerData, parentPort } = require('node:worker_threads');
      import(workerData.module).then(({ withLocks }) => {
        parentPort.postMessage({ trying: true });
        const started = Date.now();
        try {
          withLocks(workerData.key, () => {}, { cwd: workerData.cwd, timeoutMs: 5000, pollMs: 20 });
          parentPort.postMessage({ acquired: true, waitedMs: Date.now() - started });
        } catch (error) {
          parentPort.postMessage({ error: error.code });
        }
      });
    `;
    const messages = [];
    let thread;
    let answered;
    await withLocks(key, async () => {
      thread = new Worker(code, { eval: true, workerData: { module: MODULE_URL, key, cwd: main } });
      const trying = new Promise((resolve) => {
        answered = new Promise((done) => thread.on('message', (m) => {
          messages.push(m);
          if (m.trying) resolve();
          else done(m);
        }));
      });
      await trying;
      await new Promise((r) => setTimeout(r, 200));
    }, { cwd: main });
    const answer = await answered;
    await thread.terminate();

    assert.equal(answer.acquired, true, JSON.stringify(messages));
    assert.ok(answer.waitedMs >= 150, `the worker waited ${answer.waitedMs}ms for the main thread`);
  });
});

describe('child marker per lock', { skip: LINUX_ONLY }, () => {
  test('a child started under lock A does not hold back reclaiming lock B', async () => {
    const { main } = repoWithWorktree('marker');
    const a = { scope: 'issue', id: 41 };
    const b = { scope: 'issue', id: 42 };
    let child;
    withLocks([a], () => {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      child.unref();
    }, { cwd: main });

    try {
      const record = ownRecord(b, main);
      const file = lockPath(b, { cwd: main });
      fs.writeFileSync(file, JSON.stringify({ ...record, pid: await exitedPid() }));
      const result = attempt([b], { cwd: main, timeoutMs: 300 });
      assert.equal(result.ok, true, result.error?.message);
    } finally {
      process.kill(child.pid, 'SIGKILL');
    }
  });
});

describe('leftover files after a crash', { skip: LINUX_ONLY }, () => {
  test('a claim left by a reclaimer that died is itself reclaimed, so the dead owner lock is taken', async () => {
    const { main } = repoWithWorktree('stale-claim');
    const key = { scope: 'issue', id: 61 };
    const file = lockPath(key, { cwd: main });
    const record = ownRecord(key, main);
    fs.writeFileSync(file, JSON.stringify({ ...record, pid: await exitedPid(), token: 'dead-owner' }));
    const claim = `${file}.reclaim-dead-owner`;
    fs.writeFileSync(claim, JSON.stringify({ ...record, pid: await exitedPid(), token: 'dead-claimant' }));

    const result = attempt([key], { cwd: main, timeoutMs: 300 });

    assert.equal(result.ok, true, result.error?.message);
    assert.equal(fs.existsSync(claim), false);
  });

  test('a claim whose claimant cannot be verified holds the lock as LOCK_OWNER_UNKNOWN and names the claim', async () => {
    const { main } = repoWithWorktree('unknown-claim');
    const key = { scope: 'issue', id: 62 };
    const file = lockPath(key, { cwd: main });
    const record = ownRecord(key, main);
    fs.writeFileSync(file, JSON.stringify({ ...record, pid: await exitedPid(), token: 'dead-owner' }));
    const claim = `${file}.reclaim-dead-owner`;
    fs.writeFileSync(claim, JSON.stringify({ ...record, host: 'another-machine.invalid', token: 'remote-claimant' }));

    const result = attempt([key], { cwd: main, timeoutMs: 200 });

    assert.equal(result.error?.code, 'LOCK_OWNER_UNKNOWN');
    assert.equal(result.error.claim, claim);
    assert.ok(fs.existsSync(file) && fs.existsSync(claim), 'nothing is removed');
  });

  test('taking a lock clears its leftover temp records and claims of dead processes, and keeps those of live ones', async () => {
    const { main } = repoWithWorktree('leftovers');
    const key = { scope: 'issue', id: 63 };
    const file = lockPath(key, { cwd: main });
    const record = ownRecord(key, main);
    const plant = (name, fields) => {
      fs.writeFileSync(`${file}.${name}`, JSON.stringify({ ...record, ...fields }));
      return `${file}.${name}`;
    };
    const deadTemp = plant('crashed-waiter.tmp', { pid: await exitedPid(), token: 'crashed-waiter' });
    const deadClaim = plant('reclaim-gone-owner', { pid: await exitedPid(), token: 'crashed-reclaimer' });
    const liveTemp = plant('live-waiter.tmp', { token: 'live-waiter' });
    const otherLockTemp = `${lockPath({ scope: 'issue', id: 630 }, { cwd: main })}.crashed.tmp`;
    fs.writeFileSync(otherLockTemp, JSON.stringify({ ...record, pid: await exitedPid(), token: 'other' }));
    const emptyStaleTemp = `${file}.killed-before-writing.tmp`;
    fs.writeFileSync(emptyStaleTemp, '');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(emptyStaleTemp, old, old);
    const emptyFreshTemp = `${file}.still-writing.tmp`;
    fs.writeFileSync(emptyFreshTemp, '');
    const otherVersionTemp = `${file}.other-version-waiter.tmp`;
    fs.writeFileSync(otherVersionTemp, JSON.stringify({ ...record, version: 99, token: 'other-version' }));
    fs.utimesSync(otherVersionTemp, old, old);

    const result = attempt([key], { cwd: main, timeoutMs: 0 });

    assert.equal(result.ok, true, result.error?.message);
    assert.equal(fs.existsSync(deadTemp), false);
    assert.equal(fs.existsSync(deadClaim), false);
    assert.equal(fs.existsSync(emptyStaleTemp), false, 'an old empty temp record of a waiter killed before writing is removed');
    assert.equal(fs.existsSync(emptyFreshTemp), true, 'an empty temp record that may still be written is kept');
    assert.equal(fs.existsSync(otherVersionTemp), true, 'an old temp record in another format may belong to a live waiter and is kept');
    assert.equal(fs.existsSync(liveTemp), true, 'a live waiter keeps its temp record');
    assert.equal(fs.existsSync(otherLockTemp), true, 'another lock is not touched');
  });
});

describe('owners that cannot be verified', { skip: LINUX_ONLY }, () => {
  test('a lock from another host is held as LOCK_OWNER_UNKNOWN even when its PID is gone', async () => {
    const { main } = repoWithWorktree('unknown-host');
    const key = [{ scope: 'issue', id: 77 }];
    const file = lockPath(key[0], { cwd: main });
    const h = await holder(main, key);
    await h.kill();
    fs.writeFileSync(file, JSON.stringify({ ...readLock(file), host: 'another-machine.invalid' }));
    const before = fs.readFileSync(file);

    const result = attempt(key, { cwd: main, timeoutMs: 200 });

    assert.equal(result.error?.code, 'LOCK_OWNER_UNKNOWN');
    assert.equal(result.error.ownerState, 'unknown');
    assert.deepEqual(fs.readFileSync(file), before);
  });

  test('an unreadable owner record is held as LOCK_OWNER_UNKNOWN and left in place', () => {
    const { main } = repoWithWorktree('unknown-corrupt');
    const key = [{ scope: 'shared-settings' }];
    const file = lockPath(key[0], { cwd: main });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{');

    const result = attempt(key, { cwd: main, timeoutMs: 100 });

    assert.equal(result.error?.code, 'LOCK_OWNER_UNKNOWN');
    assert.equal(result.error.owner, null);
    assert.equal(fs.readFileSync(file, 'utf8'), '{');
  });
});

describe('brief locks (#301)', () => {
  test('without a child scan, a brief lock whose owner was killed is reclaimed without waiting', async () => {
    const { main } = repoWithWorktree('brief-dead');
    const key = [{ scope: 'shared-settings' }];
    const h = await holder(main, key, { darwin: true, brief: true });
    await h.kill();
    assert.equal(readLock(lockPath(key[0], { cwd: main })).brief, true);

    const w = worker({ cwd: main, keys: key, darwin: true, brief: true, timeoutMs: 0 });
    await w.exited;

    assert.ok(w.messages.some((m) => m.acquired), JSON.stringify(w.messages));
    assert.equal(fs.existsSync(lockPath(key[0], { cwd: main })), false);
  });

  test('without a child scan, a plain lock whose owner was killed is still held as LOCK_OWNER_UNKNOWN', async () => {
    const { main } = repoWithWorktree('plain-dead-darwin');
    const key = [{ scope: 'issue', id: 301 }];
    const h = await holder(main, key, { darwin: true });
    await h.kill();

    const w = worker({ cwd: main, keys: key, darwin: true, brief: true, timeoutMs: 200 });
    await w.exited;

    assert.deepEqual(w.messages.map((m) => m.error), ['LOCK_OWNER_UNKNOWN']);
    assert.ok(fs.existsSync(lockPath(key[0], { cwd: main })), 'unverifiable owner lock is left in place');
  });

  test('a brief lock whose owner is alive is never reclaimed', async () => {
    const { main } = repoWithWorktree('brief-alive');
    const key = [{ scope: 'shared-settings' }];
    const h = await holder(main, key, { darwin: true, brief: true });

    const w = worker({ cwd: main, keys: key, darwin: true, brief: true, timeoutMs: 200 });
    await w.exited;
    await h.release();

    assert.deepEqual(w.messages.map((m) => [m.error, m.ownerState]), [['LOCK_TIMEOUT', 'alive']]);
  });

  test('a brief waiter stops at once on an unverifiable owner older than its timeout and names the file to delete', () => {
    const { main } = repoWithWorktree('brief-stale-unknown');
    const key = [{ scope: 'shared-settings' }];
    const file = lockPath(key[0], { cwd: main });
    fs.writeFileSync(file, JSON.stringify({ ...ownRecord(key[0], main), host: 'another-machine.invalid' }));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(file, old, old);
    const before = fs.readFileSync(file);

    const started = Date.now();
    const result = attempt(key, { cwd: main, timeoutMs: 5000, brief: true });

    assert.equal(result.error?.code, 'LOCK_OWNER_UNKNOWN');
    assert.ok(Date.now() - started < 2000, `waited ${Date.now() - started}ms`);
    assert.ok(result.error.message.includes(`${file} 를 지우고 다시 실행한다`), result.error.message);
    assert.deepEqual(fs.readFileSync(file), before);
  });

  // 기한은 요청 시점이 아니라 lock 파일 나이로 센다(구현과 같은 기준). lock 을 쓴 뒤 attempt 가 시작될 때까지의 틈은 기다림에서 빠진다.
  test('a brief waiter keeps waiting on an unverifiable owner that took the lock just now until the lock is older than its timeout', () => {
    const { main } = repoWithWorktree('brief-fresh-unknown');
    const key = [{ scope: 'shared-settings' }];
    const file = lockPath(key[0], { cwd: main });
    fs.writeFileSync(file, JSON.stringify({ ...ownRecord(key[0], main), host: 'another-machine.invalid' }));
    const taken = fs.statSync(file).mtimeMs;

    const result = attempt(key, { cwd: main, timeoutMs: 300, pollMs: 20, brief: true });
    const age = Date.now() - taken;

    assert.equal(result.error?.code, 'LOCK_OWNER_UNKNOWN');
    assert.ok(age >= 300, `gave up when the lock was ${age}ms old, after waiting ${result.error.waitedMs}ms`);
  });

  test('a lock taken after a wait is dated from when it was taken, not from when the wait began', async () => {
    const { main } = repoWithWorktree('brief-dated');
    const key = [{ scope: 'shared-settings' }];
    const w = worker({ cwd: main, keys: key, holdMs: 1500 });
    await w.waitFor((m) => m.acquired);
    const asked = Date.now();
    let dated;
    withLocks(key, () => { dated = fs.statSync(lockPath(key[0], { cwd: main })).mtimeMs; }, { cwd: main, brief: true, timeoutMs: 5000, pollMs: 20 });
    await w.exited;
    assert.ok(dated - asked >= 400, `lock dated ${dated - asked}ms after the request`);
  });

  test('a brief lock does not hand its token to child processes', () => {
    const { main } = repoWithWorktree('brief-no-marker');
    const before = process.env[OWNER_ENV];
    let inside;
    withLocks([{ scope: 'shared-settings' }], () => { inside = process.env[OWNER_ENV]; }, { cwd: main, brief: true });
    assert.equal(inside, before);
  });
});

describe('timeout, ordering and release', () => {
  test('timeout returns a structured LOCK_TIMEOUT error', async () => {
    const { main } = repoWithWorktree('timeout');
    const key = [{ scope: 'issue', id: 404 }];
    const h = await holder(main, key);
    const started = Date.now();
    const result = attempt(key, { cwd: main, timeoutMs: 250, pollMs: 20 });
    const elapsed = Date.now() - started;
    await h.release();

    const { error } = result;
    assert.equal(error?.name, 'LockError');
    assert.equal(error.code, 'LOCK_TIMEOUT');
    assert.equal(error.scope, 'issue');
    assert.equal(error.id, '404');
    assert.equal(error.path, lockPath(key[0], { cwd: main }));
    assert.equal(error.ownerState, 'alive');
    assert.equal(error.owner.pid, h.proc.pid);
    assert.equal(error.owner.operation, 'lock-test');
    assert.ok(error.waitedMs >= 250 && elapsed < 2000, `waited ${error.waitedMs}ms, elapsed ${elapsed}ms`);
  });

  test('nested acquisition must follow the canonical order', () => {
    const { main, linked } = repoWithWorktree('order');
    let inner = false;
    withLocks([{ scope: 'issue', id: 3 }, { scope: 'issue', id: '3' }], () => {
      assert.throws(
        () => withLocks([{ scope: 'repository' }], () => {}, { cwd: main }),
        { code: 'LOCK_ORDER_VIOLATION' },
      );
      assert.throws(
        () => withLocks([{ scope: 'issue', id: 3 }], () => {}, { cwd: main }),
        { code: 'LOCK_ORDER_VIOLATION' },
      );
      withLocks([{ scope: 'worktree', id: linked }], () => { inner = true; }, { cwd: main });
    }, { cwd: main });
    assert.equal(inner, true);
    assert.equal(attempt([{ scope: 'repository' }], { cwd: main, timeoutMs: 0 }).ok, true, 'violation leaks no lock');
  });

  test('git-admin is the innermost scope: it nests inside issue and worktree, never around them', () => {
    const { main, linked } = repoWithWorktree('git-admin');
    let inner = false;
    withLocks([{ scope: 'issue', id: 4 }, { scope: 'worktree', id: linked }], () => {
      withLocks([{ scope: 'git-admin' }], () => { inner = true; }, { cwd: main });
    }, { cwd: main });
    assert.equal(inner, true);
    withLocks([{ scope: 'git-admin' }], () => {
      assert.throws(() => withLocks([{ scope: 'worktree', id: linked }], () => {}, { cwd: main }), { code: 'LOCK_ORDER_VIOLATION' });
    }, { cwd: main });
  });

  test('issue ids are ordered numerically, so issue 10 nests inside issue 9', () => {
    const { main } = repoWithWorktree('numeric');
    let inner = false;
    withLocks([{ scope: 'issue', id: 9 }], () => {
      withLocks([{ scope: 'issue', id: 10 }], () => { inner = true; }, { cwd: main });
    }, { cwd: main });
    assert.equal(inner, true);
  });

  test('a timeout on a later key gives back the keys already taken', async () => {
    const { main } = repoWithWorktree('partial');
    const h = await holder(main, [{ scope: 'issue', id: 2 }]);
    const result = attempt([{ scope: 'issue', id: 2 }, { scope: 'repository' }], { cwd: main, timeoutMs: 200 });
    await h.release();

    assert.equal(result.error?.code, 'LOCK_TIMEOUT');
    assert.equal(result.error.scope, 'issue');
    assert.equal(fs.existsSync(lockPath({ scope: 'repository' }, { cwd: main })), false);
  });

  test('unrelated async callbacks running side by side are not ordering violations', async () => {
    const { main } = repoWithWorktree('async-parallel');
    const pause = () => new Promise((r) => setTimeout(r, 30));
    const results = await Promise.all([
      withLocks([{ scope: 'issue', id: 20 }], async () => { await pause(); return 'a'; }, { cwd: main }),
      withLocks([{ scope: 'repository' }], async () => { await pause(); return 'b'; }, { cwd: main }),
    ]);
    assert.deepEqual(results, ['a', 'b']);
  });

  test('a worktree path names one lock before and after it exists, through symlinks and relative to cwd', () => {
    const { main } = repoWithWorktree('wt-path');
    const real = scratch('wt-path/main/real');
    const alias = path.join(root, 'wt-path', 'alias');
    fs.symlinkSync(real, alias);
    const planned = (id, cwd = main) => lockPath({ scope: 'worktree', id }, { cwd });

    const before = planned(path.join(alias, 'issue-1'));
    assert.equal(before, planned(path.join(real, 'issue-1')));
    assert.equal(before, planned('issue-1', real));
    fs.mkdirSync(path.join(real, 'issue-1'));
    assert.equal(planned(path.join(alias, 'issue-1')), before);
  });

  test('the owner token is not handed to processes started after the last release', () => {
    const { main } = repoWithWorktree('env');
    const before = process.env[OWNER_ENV];
    let during;
    withLocks([{ scope: 'repository' }], () => { during = process.env[OWNER_ENV]; }, { cwd: main });
    assert.notEqual(during, before);
    assert.equal(process.env[OWNER_ENV], before);
  });

  test('release refuses to delete a lock someone else now owns', () => {
    const { main } = repoWithWorktree('not-owner');
    const key = [{ scope: 'issue', id: 9 }];
    const file = lockPath(key[0], { cwd: main });
    assert.throws(
      () => withLocks(key, () => {
        fs.writeFileSync(file, JSON.stringify({ ...readLock(file), token: 'someone-else' }));
      }, { cwd: main }),
      { code: 'LOCK_NOT_OWNER' },
    );
    assert.equal(readLock(file).token, 'someone-else');
  });

  test('global-user-settings lock lives under the given home and needs no repository', () => {
    const outside = scratch('no-repo');
    const file = path.join(home, '.issue', 'locks', 'global-user-settings.lock');
    let seen = false;
    withLocks([{ scope: 'global-user-settings' }], () => { seen = fs.existsSync(file); }, { cwd: outside, home });
    assert.equal(seen, true);
    assert.equal(fs.existsSync(file), false);
  });

  test('an async callback keeps the lock until it settles', async () => {
    const { main } = repoWithWorktree('async');
    const file = lockPath({ scope: 'repository' }, { cwd: main });
    let heldDuringAwait = false;
    await withLocks([{ scope: 'repository' }], async () => {
      await new Promise((r) => setTimeout(r, 20));
      heldDuringAwait = fs.existsSync(file);
    }, { cwd: main });
    assert.equal(heldDuringAwait, true);
    assert.equal(fs.existsSync(file), false);
  });
});

describe('unsafe lock paths', { skip: process.platform === 'win32' && 'symlink 권한 필요' }, () => {
  test('a symlinked locks or samsara directory is refused before any lock is written there (T37)', () => {
    for (const [name, link] of [['dir-locks', 'samsara/locks'], ['dir-samsara', 'samsara']]) {
      const { main } = repoWithWorktree(name);
      const elsewhere = scratch(`${name}/elsewhere`);
      const at = path.join(repoIdentity(main), link);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(elsewhere, at);
      assert.throws(() => withLocks([{ scope: 'issue', id: 1 }], () => {}, { cwd: main }), { code: 'LOCK_UNSAFE_PATH' });
      assert.deepEqual(fs.readdirSync(elsewhere), [], link);
    }
  });

  test('a lock file replaced by a symlink is neither followed nor deleted (T37)', () => {
    const { main } = repoWithWorktree('file-link');
    const file = lockPath({ scope: 'issue', id: 1 }, { cwd: main });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const victim = path.join(scratch('file-link/victim'), 'record.json');
    fs.writeFileSync(victim, JSON.stringify({ version: 2, pid: 999_999_999, host: os.hostname(), token: 'dead' }));
    fs.symlinkSync(victim, file);
    assert.throws(() => withLocks([{ scope: 'issue', id: 1 }], () => {}, { cwd: main, timeoutMs: 200 }), { code: 'LOCK_UNSAFE_PATH' });
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
    assert.equal(fs.existsSync(victim), true);
  });

  test('a user lock under a symlinked ~/.issue still works, but a symlinked ~/.issue/locks is refused', () => {
    const dotfiles = scratch('dotfiles/issue');
    const linkedHome = scratch('linked-home');
    fs.symlinkSync(dotfiles, path.join(linkedHome, '.issue'));
    let seen = false;
    withLocks([{ scope: 'global-user-settings' }], () => {
      seen = fs.existsSync(path.join(dotfiles, 'locks', 'global-user-settings.lock'));
    }, { cwd: scratch('no-repo-2'), home: linkedHome });
    assert.equal(seen, true);

    const otherHome = scratch('locks-link-home');
    fs.mkdirSync(path.join(otherHome, '.issue'));
    fs.symlinkSync(scratch('locks-target'), path.join(otherHome, '.issue', 'locks'));
    assert.throws(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { home: otherHome }), { code: 'LOCK_UNSAFE_PATH' });
  });

  test('a ~/.issue symlink loop is refused as LOCK_UNSAFE_PATH when locking and when inspecting', () => {
    const loopHome = scratch('loop-home');
    const dotIssue = path.join(loopHome, '.issue');
    fs.symlinkSync(dotIssue, dotIssue);
    assert.throws(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { home: loopHome }), { code: 'LOCK_UNSAFE_PATH', path: dotIssue });
    assert.throws(() => inspectLocks({ cwd: scratch('no-repo-loop'), home: loopHome }), { code: 'LOCK_UNSAFE_PATH', path: path.join(dotIssue, 'locks') });
  });

  test('a ~/.issue that is a file is refused as LOCK_UNSAFE_PATH naming that file when locking and when inspecting', () => {
    const fileHome = scratch('file-home');
    const dotIssue = path.join(fileHome, '.issue');
    fs.writeFileSync(dotIssue, 'hi');
    assert.throws(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { home: fileHome }),
      { code: 'LOCK_UNSAFE_PATH', path: dotIssue, reason: 'not-directory', message: `LOCK_UNSAFE_PATH: global-user-settings (${dotIssue}): 디렉터리가 아닌 파일이다 — 그 파일을 옮기거나 지운 뒤 다시 실행한다` });
    const unsafe = [];
    inspectLocks({ cwd: repoWithWorktree('file-home-repo').main, home: fileHome, onUnsafe: (error) => unsafe.push(error) });
    assert.deepEqual(unsafe.map((e) => [e.path, e.reason]), [[dotIssue, 'not-directory']]);
  });

  test('a dangling ~/.issue symlink is refused as LOCK_UNSAFE_PATH when locking and reported by checkWritable inspection', () => {
    const home = scratch('dangling-home');
    const dotIssue = path.join(home, '.issue');
    fs.symlinkSync(path.join(home, 'missing-target'), dotIssue);
    assert.throws(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { home }), { code: 'LOCK_UNSAFE_PATH', path: dotIssue, reason: 'dangling' });
    const cwd = repoWithWorktree('dangling-home-repo').main;
    const plain = [];
    inspectLocks({ cwd, home, onUnsafe: (error) => plain.push(error) });
    assert.deepEqual(plain, []);
    const checked = [];
    inspectLocks({ cwd, home, checkWritable: true, onUnsafe: (error) => checked.push(error) });
    assert.deepEqual(checked.map((e) => [e.path, e.reason]), [[dotIssue, 'dangling']]);
  });

  test('an unreadable lock folder is reported as LOCK_UNSAFE_PATH instead of a raw EACCES',
    { skip: process.getuid?.() === 0 && 'root 는 권한 검사를 건너뛴다' }, (t) => {
      const home = scratch('unreadable-home');
      const locks = path.join(home, '.issue', 'locks');
      fs.mkdirSync(locks, { recursive: true });
      fs.chmodSync(locks, 0o300);
      t.after(() => fs.chmodSync(locks, 0o700));
      const unsafe = [];
      inspectLocks({ cwd: repoWithWorktree('unreadable-home-repo').main, home, onUnsafe: (error) => unsafe.push(error) });
      assert.deepEqual(unsafe.map((e) => [e.path, e.reason]), [[locks, 'permission']]);
    });

  test('a lock folder that lists but cannot be searched points at the folder, not at the lock files inside',
    { skip: process.getuid?.() === 0 && 'root 는 권한 검사를 건너뛴다' }, (t) => {
      const home = scratch('unsearchable-home');
      const locks = path.join(home, '.issue', 'locks');
      fs.mkdirSync(locks, { recursive: true });
      fs.writeFileSync(path.join(locks, 'global-user-settings.lock'), '{}');
      fs.chmodSync(locks, 0o600);
      t.after(() => fs.chmodSync(locks, 0o700));
      const cwd = repoWithWorktree('unsearchable-home-repo').main;
      for (const checkWritable of [false, true]) {
        const unsafe = [];
        inspectLocks({ cwd, home, checkWritable, onUnsafe: (error) => unsafe.push(error) });
        assert.deepEqual(unsafe.map((e) => [e.path, e.reason, e.suggestedAction]),
          [[locks, 'permission', '폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다']], `checkWritable=${checkWritable}`);
      }
    });

  test('an unwritable lock folder or ~/.issue is refused as LOCK_UNSAFE_PATH, and only checkWritable inspection reports it',
    { skip: process.getuid?.() === 0 && 'root 는 권한 검사를 건너뛴다' }, (t) => {
      for (const [name, prepare] of [['locks', (dot) => fs.mkdirSync(path.join(dot, 'locks'))], ['dot', () => {}]]) {
        const home = scratch(`unwritable-${name}`);
        const dotIssue = path.join(home, '.issue');
        fs.mkdirSync(dotIssue);
        prepare(dotIssue);
        const target = name === 'locks' ? path.join(dotIssue, 'locks') : dotIssue;
        fs.chmodSync(target, 0o500);
        t.after(() => fs.chmodSync(target, 0o700));
        assert.throws(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { home }),
          { code: 'LOCK_UNSAFE_PATH', path: target, reason: 'permission', suggestedAction: '폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다' }, name);
        const cwd = repoWithWorktree(`unwritable-${name}-repo`).main;
        const plain = [];
        inspectLocks({ cwd, home, onUnsafe: (error) => plain.push(error) });
        assert.deepEqual(plain, [], name);
        const checked = [];
        inspectLocks({ cwd, home, checkWritable: true, onUnsafe: (error) => checked.push(error) });
        assert.deepEqual(checked.map((e) => [e.path, e.reason]), [[target, 'permission']], name);
      }
    });

  test('lock directories are private to the user and lock records hold no environment values', () => {
    const { main } = repoWithWorktree('perm');
    const file = lockPath({ scope: 'issue', id: 3 }, { cwd: main });
    let record;
    withLocks([{ scope: 'issue', id: 3 }], () => {
      record = fs.readFileSync(file, 'utf8');
      assert.equal(fs.statSync(file).mode & 0o077, 0);
    }, { cwd: main });
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0);
    assert.deepEqual(Object.keys(JSON.parse(record)).sort(),
      ['acquiredAt', 'host', 'id', 'operation', 'pid', 'scope', 'startToken', 'thread', 'token', 'version']);
  });
});

test('저장소 판정이 실패하면 git 이 알린 이유를 오류에 남긴다(#218, 진단 가능성)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-repo-'));
  try {
    assert.throws(() => repoIdentity(dir), (error) => error.message.startsWith(`git 저장소가 아니다: ${dir} (exit 128: `) && error.message.length > `git 저장소가 아니다: ${dir} (exit 128: `.length + 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#573 gitCommonDir 을 주면 git 을 부르지 않고 같은 저장소의 같은 lock 을 잡는다', () => {
  const { main, linked } = repoWithWorktree('common-dir-option');
  const gitCommonDir = repoIdentity(main);
  const key = { scope: 'worktree', id: linked };
  const file = lockPath(key, { cwd: main });
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.throws(() => withLocks([key], () => {}, { cwd: main }), /git 저장소가 아니다/, 'git 을 찾을 수 없으면 cwd 로는 잡지 못한다');
    withLocks([key], () => {
      assert.equal(readLock(file).id, fs.realpathSync(linked));
      process.env.PATH = saved;
      assert.throws(() => withLocks([key], () => {}, { cwd: main, timeoutMs: 100 }), (error) => error.code === 'LOCK_ORDER_VIOLATION' && error.path === file, 'git 으로 찾은 것과 같은 lock 이다');
    }, { gitCommonDir });
    assert.equal(fs.existsSync(file), false);
  } finally {
    process.env.PATH = saved;
  }
});

for (const transient of [
  "fatal: failed to read /r/.git/worktrees/w1/commondir: Success",
  "fatal: failed to read '/r/.git/worktrees/w1/locked': No such file or directory",
  "fatal: Invalid path '/r/.git/worktrees/w1': No such file or directory",
]) {
  test(`워크트리 목록은 다른 프로세스가 만들거나 지우는 중인 등록 항목에서 난 실패를 다시 읽는다(R-30): ${transient}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-list-retry-'));
    const savedPath = process.env.PATH;
    try {
      const calls = path.join(dir, 'calls');
      fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\necho x >> "${calls}"\nif [ "$(wc -l < "${calls}")" -lt 3 ]; then echo "${transient}" >&2; exit 128; fi\nprintf 'worktree /r\\nHEAD abc\\nbranch refs/heads/main\\n'\n`, { mode: 0o755 });
      process.env.PATH = `${dir}${path.delimiter}${savedPath}`;
      const r = readWorktreeList(dir);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out.split('\n')[0], 'worktree /r');
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
