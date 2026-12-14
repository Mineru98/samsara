import '../../tests/isolate-git-env.mjs';
import { after, before, describe, test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  JournalError, OPERATION_STATUSES, TRANSITIONS, beginOperation, checkJournalWritable, journalDir, listOperations, readOperation, transition,
} from './issue-journal.mjs';

const MODULE_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-journal.mjs')).href;

let root;

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'samsara-journal-')));
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=journal-test', '-c', 'user.email=journal@test', ...args], {
    cwd, stdio: 'pipe', encoding: 'utf8',
  }).trim();
}

let repos = 0;
function repo() {
  const main = path.join(root, `repo-${repos += 1}`, 'main');
  fs.mkdirSync(main, { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
  return main;
}

function begin(cwd, extra = {}) {
  return beginOperation({ cwd, operationType: 'worktree-create', idempotencyKey: `k-${Math.random()}`, ...extra });
}

/** requested 에서 target 까지 허용된 전이만 밟아 간다. */
function reach(cwd, target) {
  const route = new Map([['requested', []]]);
  const queue = ['requested'];
  while (queue.length > 0) {
    const from = queue.shift();
    for (const to of TRANSITIONS[from]) {
      if (route.has(to)) continue;
      route.set(to, [...route.get(from), to]);
      queue.push(to);
    }
  }
  let op = begin(cwd);
  for (const status of route.get(target)) op = transition(op, status);
  return op;
}

function rejects(fn, code) {
  assert.throws(fn, (error) => error instanceof JournalError && error.code === code);
}

function runWorker(source, env) {
  return spawn(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, JOURNAL_MODULE: MODULE_URL, ...env }, stdio: ['ignore', 'pipe', 'inherit'],
  });
}

describe('state machine', () => {
  test('every transition outside the table is rejected and leaves the record as it was', () => {
    const cwd = repo();
    for (const from of OPERATION_STATUSES) {
      for (const to of OPERATION_STATUSES.filter((s) => !TRANSITIONS[from].includes(s))) {
        const op = reach(cwd, from);
        rejects(() => transition(op, to), 'JOURNAL_INVALID_TRANSITION');
        assert.deepEqual(readOperation(cwd, op.operationId), op, `${from} -> ${to}`);
      }
    }
    rejects(() => transition(begin(cwd), 'reconciling'), 'JOURNAL_INVALID_TRANSITION');
  });

  test('a stale record cannot replay a transition already taken', () => {
    const cwd = repo();
    const requested = begin(cwd);
    const prepared = transition(requested, 'prepared');
    transition(prepared, 'running');
    rejects(() => transition(requested, 'prepared'), 'JOURNAL_INVALID_TRANSITION');
  });

  test('completed path keeps history, completion time and the recovery flag', () => {
    const cwd = repo();
    let op = begin(cwd, { issueId: 7, branch: 'feat/7-x' });
    for (const status of ['prepared', 'running', 'recovery-required']) op = transition(op, status);
    assert.equal(op.recoveryRequired, true);
    assert.equal(op.completedAt, null);
    op = transition(op, 'compensating');
    op = transition(op, 'compensated');
    assert.equal(op.recoveryRequired, false);
    assert.ok(op.completedAt);
    assert.deepEqual(op.history.map((h) => h.status),
      ['requested', 'prepared', 'running', 'recovery-required', 'compensating', 'compensated']);
  });

  test('fields outside the record schema are refused', () => {
    const cwd = repo();
    assert.throws(() => begin(cwd, { env: process.env }), TypeError);
    assert.throws(() => transition(begin(cwd), 'prepared', { token: 'x' }), TypeError);
  });
});

describe('process exit', () => {
  const WORKER = `
    const { beginOperation, transition } = await import(process.env.JOURNAL_MODULE);
    let op = beginOperation({ cwd: process.env.CWD, operationType: 'worktree-create', idempotencyKey: 'exit' });
    for (const status of JSON.parse(process.env.STEPS)) op = transition(op, status);
    process.stdout.write(op.operationId);
    if (process.env.HOW === 'throw') throw new Error('boom');
    process.exit(3);
  `;

  for (const [steps, how, expected] of [
    [['prepared', 'running'], 'exit', 'interrupted'],
    [['prepared', 'running'], 'throw', 'interrupted'],
    [['prepared'], 'exit', 'failed'],
  ]) {
    test(`${how} while ${steps.at(-1)} is recorded as ${expected}`, () => {
      const cwd = repo();
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', WORKER], {
        env: { ...process.env, JOURNAL_MODULE: MODULE_URL, CWD: cwd, STEPS: JSON.stringify(steps), HOW: how },
        encoding: 'utf8',
      });
      assert.notEqual(r.status, 0);
      const op = readOperation(cwd, r.stdout);
      assert.equal(op.status, expected);
      assert.equal(op.errorCode, 'PROCESS_EXITED');
    });
  }
});

describe('persistence (T54)', () => {
  test('SIGKILL during writes never damages the stored record', async () => {
    const cwd = repo();
    const op = transition(transition(begin(cwd), 'prepared'), 'running');
    const WRITER = `
      const { readOperation, transition } = await import(process.env.JOURNAL_MODULE);
      const op = JSON.parse(process.env.OP);
      const big = 'x'.repeat(2 * 1024 * 1024);
      let { status } = readOperation(process.env.CWD, op.operationId);
      for (let i = 0; ; i += 1) {
        ({ status } = transition(op, status === 'running' ? 'interrupted' : 'running', { errorSummary: big + i }));
        if (i === 0) process.stdout.write('writing\\n');
      }
    `;
    let midWrite = 0;
    for (let round = 0; round < 15; round += 1) {
      const proc = runWorker(WRITER, {
        CWD: cwd, OP: JSON.stringify({ gitCommonDir: op.gitCommonDir, operationId: op.operationId }),
      });
      const exited = new Promise((resolve) => proc.on('exit', resolve));
      const started = await Promise.race([
        new Promise((resolve) => proc.stdout.once('data', () => resolve(true))),
        exited.then(() => false),
      ]);
      assert.ok(started, 'writer died before its first write');
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !fs.readdirSync(journalDir(cwd)).some((name) => name.endsWith('.tmp'))) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      proc.kill('SIGKILL');
      await exited;

      const leftovers = fs.readdirSync(journalDir(cwd)).filter((name) => name.endsWith('.tmp'));
      if (leftovers.length > 0) midWrite += 1;
      for (const name of leftovers) fs.rmSync(path.join(journalDir(cwd), name));
      const stored = readOperation(cwd, op.operationId);
      assert.ok(['running', 'interrupted'].includes(stored.status));
      assert.deepEqual(listOperations(cwd).map((entry) => entry.error), [undefined]);
    }
    assert.ok(midWrite > 0, 'at least one kill landed between temp write and rename');
  });

  test('a truncated or edited record is reported as corrupt, not read', () => {
    const cwd = repo();
    const truncated = begin(cwd);
    const edited = begin(cwd);
    const healthy = begin(cwd);
    const file = (op) => path.join(journalDir(cwd), `${op.operationId}.json`);
    const text = fs.readFileSync(file(truncated), 'utf8');
    fs.writeFileSync(file(truncated), text.slice(0, Math.floor(text.length / 2)));
    fs.writeFileSync(file(edited), fs.readFileSync(file(edited), 'utf8').replace('"requested"', '"completed"'));

    rejects(() => readOperation(cwd, truncated.operationId), 'JOURNAL_CORRUPT');
    rejects(() => readOperation(cwd, edited.operationId), 'JOURNAL_CORRUPT');
    rejects(() => transition(truncated, 'prepared'), 'JOURNAL_CORRUPT');
    const listed = Object.fromEntries(listOperations(cwd).map((e) => [e.record?.operationId ?? e.file, e.error ?? 'ok']));
    assert.deepEqual(listed, {
      [`${truncated.operationId}.json`]: 'JOURNAL_CORRUPT',
      [`${edited.operationId}.json`]: 'JOURNAL_CORRUPT',
      [healthy.operationId]: 'ok',
    });
  });

  test('an unknown schema version is not mistaken for damage', () => {
    const cwd = repo();
    const op = begin(cwd);
    const file = path.join(journalDir(cwd), `${op.operationId}.json`);
    const { checksum, ...record } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const future = { ...record, schemaVersion: 2 };
    const sum = createHash('sha256').update(JSON.stringify(future)).digest('hex');
    fs.writeFileSync(file, JSON.stringify({ ...future, checksum: sum }));
    assert.ok(checksum);
    rejects(() => readOperation(cwd, op.operationId), 'JOURNAL_UNSUPPORTED_SCHEMA');
  });
});

describe('location', () => {
  test('two linked worktrees read and write the same journal', () => {
    const main = repo();
    const linkedA = path.join(path.dirname(main), 'a');
    const linkedB = path.join(path.dirname(main), 'b');
    git(main, 'worktree', 'add', '-q', '-b', 'a', linkedA);
    git(main, 'worktree', 'add', '-q', '-b', 'b', linkedB);
    fs.mkdirSync(path.join(linkedA, 'deep', 'dir'), { recursive: true });

    const op = begin(path.join(linkedA, 'deep', 'dir'));
    transition(readOperation(linkedB, op.operationId), 'prepared');

    assert.equal(journalDir(linkedA), journalDir(linkedB));
    assert.equal(journalDir(main), path.join(fs.realpathSync(path.join(main, '.git')), 'samsara', 'journal'));
    for (const cwd of [main, linkedA, linkedB]) {
      assert.deepEqual(listOperations(cwd).map((e) => [e.record.operationId, e.record.status]), [[op.operationId, 'prepared']]);
    }
  });

  test('reading an empty repository does not create the directory', () => {
    const cwd = repo();
    assert.deepEqual(listOperations(cwd), []);
    assert.equal(fs.existsSync(path.join(cwd, '.git', 'samsara')), false);
  });

  test('directories and records are private to the owner', () => {
    const cwd = repo();
    const op = begin(cwd);
    const mode = (p) => fs.statSync(p).mode & 0o777;
    assert.equal(mode(journalDir(cwd)), 0o700);
    assert.equal(mode(path.dirname(journalDir(cwd))), 0o700);
    assert.equal(mode(path.join(journalDir(cwd), `${op.operationId}.json`)), 0o600);
  });

  test('symlinked journal directory or record is refused', () => {
    const cwd = repo();
    const elsewhere = path.join(root, `elsewhere-${repos}`);
    fs.mkdirSync(elsewhere);
    fs.mkdirSync(path.join(cwd, '.git', 'samsara'), { mode: 0o700 });
    fs.symlinkSync(elsewhere, path.join(cwd, '.git', 'samsara', 'journal'));
    rejects(() => begin(cwd), 'JOURNAL_UNSAFE_PATH');
    rejects(() => listOperations(cwd), 'JOURNAL_UNSAFE_PATH');
    assert.deepEqual(fs.readdirSync(elsewhere), []);

    const other = repo();
    const op = begin(other);
    const file = path.join(journalDir(other), `${op.operationId}.json`);
    const real = path.join(root, `real-${repos}.json`);
    fs.renameSync(file, real);
    fs.symlinkSync(real, file);
    rejects(() => readOperation(other, op.operationId), 'JOURNAL_UNSAFE_PATH');
  });
});

describe('secrets', () => {
  test('tokens, credentials and sensitive environment values never reach the file', () => {
    const cwd = repo();
    const saved = { ...process.env };
    process.env.GH_TOKEN = 'plain-value-without-known-prefix-1234';
    process.env.SAMSARA_DB_PASSWORD = 'hunter2hunter2';
    try {
      let op = begin(cwd, { branch: 'feat/1-x' });
      op = transition(op, 'failed', {
        errorCode: 'ADD_FAILED',
        errorSummary: [
          'fatal: https://bot:s3cr3t-pass@github.com/o/r.git',
          `token ${'a'.repeat(40)}`,
          `${'ghp'}_0123456789abcdefghijABCDEFGHIJ012345 ${'github_pat'}_11AAAAAAA0123456789_abcdefghij`,
          process.env.GH_TOKEN,
          `PASSWORD=${process.env.SAMSARA_DB_PASSWORD}`,
        ].join('\n'),
        observedState: { note: process.env.GH_TOKEN },
      });
      const raw = fs.readFileSync(path.join(journalDir(cwd), `${op.operationId}.json`), 'utf8');
      for (const secret of ['s3cr3t-pass', 'a'.repeat(40), 'ghp_0123', 'github_pat_11', process.env.GH_TOKEN, 'hunter2hunter2']) {
        assert.equal(raw.includes(secret), false, secret);
      }
      assert.match(raw, /REDACTED/);
      assert.equal(readOperation(cwd, op.operationId).branch, 'feat/1-x');
    } finally {
      process.env = saved;
    }
  });

  test('a sensitive value that also appears in the repository path does not break later writes', () => {
    const cwd = repo();
    const saved = process.env.SAMSARA_TEST_AUTH_HINT;
    process.env.SAMSARA_TEST_AUTH_HINT = path.basename(root);
    try {
      const op = transition(begin(cwd), 'prepared');
      assert.equal(op.gitCommonDir, fs.realpathSync(path.join(cwd, '.git')));
      assert.equal(transition(op, 'running').status, 'running');
    } finally {
      if (saved === undefined) delete process.env.SAMSARA_TEST_AUTH_HINT;
      else process.env.SAMSARA_TEST_AUTH_HINT = saved;
    }
  });
});

describe('retention', () => {
  test('old and excess finished records go, unfinished records and fresh writes stay', (t) => {
    const cwd = repo();
    const realNow = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now: realNow - 40 * 24 * 60 * 60 * 1000 });
    const oldDone = transition(begin(cwd), 'cancelled');
    const oldStuck = transition(transition(transition(begin(cwd), 'prepared'), 'running'), 'recovery-required');
    t.mock.timers.setTime(realNow);
    const freshDone = transition(begin(cwd), 'cancelled');
    const stale = path.join(journalDir(cwd), '.dead.writer.tmp');
    const fresh = path.join(journalDir(cwd), '.live.writer.tmp');
    fs.writeFileSync(stale, '{');
    fs.writeFileSync(fresh, '{');
    const twoHoursAgo = new Date(realNow - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);

    const latest = begin(cwd);
    const kept = listOperations(cwd).map((e) => e.record.operationId).sort();
    assert.deepEqual(kept, [oldStuck.operationId, freshDone.operationId, latest.operationId].sort());
    assert.equal(kept.includes(oldDone.operationId), false);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
  });
});

test('#355 Journal 디렉터리가 대상 없는 symlink 면 listOperations 가 "없음" 대신 JOURNAL_UNSAFE_PATH 로 멈춘다', () => {
  const main = repo();
  const dir = journalDir(main);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.symlinkSync(path.join(root, 'nowhere-355'), dir);
  rejects(() => listOperations(main), 'JOURNAL_UNSAFE_PATH');
  fs.rmSync(dir);
  assert.deepEqual(listOperations(main), [], 'symlink 가 없으면 기록 없음이다');
});

test('#355 Journal·samsara 폴더에 쓸 수 없으면 기록 명령은 원문 대신 JOURNAL_PERMISSION_DENIED 와 조치로 멈춘다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    const main = repo();
    const dir = journalDir(main);
    const op = begin(main);
    for (const [target, mode] of [[dir, 0o500], [dir, 0], [path.dirname(dir), 0]]) {
      fs.chmodSync(target, mode);
      t.after(() => fs.chmodSync(target, 0o700));
      for (const write of [() => begin(main), () => transition(op, 'prepared')]) {
        assert.throws(write, (error) => error instanceof JournalError && error.code === 'JOURNAL_PERMISSION_DENIED'
          && error.message.includes(target) && error.message.endsWith(' — 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다'), `${target} ${mode.toString(8)}`);
      }
      fs.chmodSync(target, 0o700);
    }
    assert.equal(transition(op, 'prepared').status, 'prepared', '권한을 되돌리면 이어서 기록한다');
  });

test('#355 doctor 의 Journal 쓰기 검사는 기록 명령이 실제로 쓸 수 있을 때만 통과한다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    const fresh = repo();
    checkJournalWritable(fresh);
    assert.ok(begin(fresh).operationId, '만들 수 있는 저장소는 통과하고 실제로 기록된다');
    for (const [name, prepare, code] of [
      ['.git 0555', (gitDir) => { fs.chmodSync(gitDir, 0o555); t.after(() => fs.chmodSync(gitDir, 0o755)); }, 'JOURNAL_PERMISSION_DENIED'],
      ['samsara 가 일반 파일', (gitDir) => { fs.writeFileSync(path.join(gitDir, 'samsara'), ''); fs.chmodSync(path.join(gitDir, 'samsara'), 0o755); }, 'JOURNAL_UNSAFE_PATH'],
      ['journal 이 대상 없는 symlink', (gitDir) => { fs.mkdirSync(path.join(gitDir, 'samsara')); fs.symlinkSync(path.join(root, 'nowhere-qa5'), path.join(gitDir, 'samsara', 'journal')); }, 'JOURNAL_UNSAFE_PATH'],
      ['journal 이 다른 폴더로 가는 symlink', (gitDir) => { fs.mkdirSync(path.join(gitDir, 'samsara')); fs.symlinkSync(fs.mkdtempSync(path.join(root, 'elsewhere-')), path.join(gitDir, 'samsara', 'journal')); }, 'JOURNAL_UNSAFE_PATH'],
    ]) {
      const main = repo();
      prepare(path.join(main, '.git'));
      assert.throws(() => begin(main), undefined, `${name}: 기록 명령은 실패한다`);
      assert.throws(() => checkJournalWritable(main), (error) => error instanceof JournalError && error.code === code, `${name}: doctor 도 알린다`);
    }
  });

test('#355 기록 파일 하나가 symlink 거나 읽기 불가면 그 파일에 맞는 조치를 안내한다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    const main = repo();
    const op = begin(main);
    const file = path.join(journalDir(main), `${op.operationId}.json`);
    fs.chmodSync(file, 0);
    t.after(() => fs.chmodSync(file, 0o600));
    assert.throws(() => transition(op, 'prepared'), (error) => error.code === 'JOURNAL_PERMISSION_DENIED'
      && error.suggestedAction === '기록 파일 권한을 되돌린 뒤(chmod u+rw) 다시 실행한다' && error.message.endsWith(error.suggestedAction));
    fs.chmodSync(file, 0o600);
    const moved = `${file}.real`;
    fs.renameSync(file, moved);
    fs.symlinkSync(moved, file);
    assert.throws(() => transition(op, 'prepared'), (error) => error.code === 'JOURNAL_UNSAFE_PATH'
      && error.suggestedAction === '그 기록을 쓰는 작업이 없는지 확인한 뒤 symlink 를 지우고 다시 실행한다');
    fs.rmSync(file);
    fs.renameSync(moved, file);
    const dir = path.dirname(file);
    fs.chmodSync(dir, 0o600);
    t.after(() => fs.chmodSync(dir, 0o700));
    assert.throws(() => readOperation(main, op.operationId), (error) => error.code === 'JOURNAL_PERMISSION_DENIED'
      && error.message === `JOURNAL_PERMISSION_DENIED: 읽을 권한이 없다: ${dir} — 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다`, '폴더에 들어갈 수 없으면 폴더 조치');
    fs.chmodSync(dir, 0o700);
  });

test('#573 gitCommonDir 을 주면 git 을 부르지 않고 같은 저장소의 기록을 쓰고 읽는다', (t) => {
  const main = repo();
  const gitCommonDir = fs.realpathSync(path.join(main, '.git'));
  const viaGit = begin(main);
  const saved = process.env.PATH;
  process.env.PATH = '';
  t.after(() => { process.env.PATH = saved; });
  assert.throws(() => begin(main), /git 저장소가 아니다/, 'git 을 찾을 수 없으면 cwd 로는 기록하지 못한다');
  const op = beginOperation({ gitCommonDir, operationType: 'conflict-resolver', idempotencyKey: 'k', worktreePath: main });
  assert.equal(op.gitCommonDir, viaGit.gitCommonDir);
  assert.equal(op.repositoryId, viaGit.repositoryId);
  assert.equal(transition(transition(op, 'prepared'), 'running').status, 'running');
  assert.deepEqual(listOperations(main, { gitCommonDir }).map((item) => item.record.operationId), [viaGit.operationId, op.operationId].sort());
  process.env.PATH = saved;
  assert.deepEqual(listOperations(main).map((item) => item.record.operationId), [viaGit.operationId, op.operationId].sort());
});
