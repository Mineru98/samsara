import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, existsSync, readdirSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const runner = resolve('scripts/release-check.sh');
const tempRoot = resolve(tmpdir());
function fixture(t) {
  const dir = mkdtempSync(join(tempRoot, 'release-check-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(runner, join(dir, 'scripts/release-check.sh'));
  copyFileSync(resolve('scripts/release-check-runner.mjs'), join(dir, 'scripts/release-check-runner.mjs'));
  copyFileSync(resolve('scripts/release-check-progress.mjs'), join(dir, 'scripts/release-check-progress.mjs'));
  writeFileSync(join(dir, 'sample.test.mjs'), "import { test } from 'node:test'; test.todo('later');\n");
  writeFileSync(join(dir, 'scripts/check-shared.sh'), 'exit 0\n');
  for (const name of ['build-phase-capability-bundle', 'platform-table', 'verify-distribution']) writeFileSync(join(dir, `scripts/${name}.mjs`), '');
  assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
  assert.equal(spawnSync('git', ['add', '.'], { cwd: dir }).status, 0);
  return dir;
}
function run(dir, args = [], cwd = dir, overrides = {}, options = {}) {
  const env = { ...process.env, TMPDIR: tempRoot, ...overrides };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync('sh', [join(dir, 'scripts/release-check.sh'), ...args], { cwd, encoding: 'utf8', env, ...options });
}

test('default test discovery runs actual tests without executing the release helper', t => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'sample.test.mjs'), "import { test } from 'node:test'; test('fixture actual test', () => {});\n");
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8', env });
  assert.match(result.stdout, /fixture actual test/);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('relative TAP output is resolved from the invocation directory and TODO is counted', t => {
  const dir = fixture(t);
  const subdir = join(dir, 'subdir'); mkdirSync(subdir);
  const cdpath = join(dir, 'cdpath');
  mkdirSync(join(cdpath, 'tap-output'), { recursive: true });
  const result = run(dir, ['tap-output'], subdir, { CDPATH: cdpath });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(subdir, 'tap-output/sample.test.mjs.tap')));
  assert.deepEqual(readdirSync(join(cdpath, 'tap-output')), []);
  assert.match(result.stdout, /TOTAL tests=1 pass=0 fail=0 skipped=0 todo=1/);
  assert.doesNotMatch(result.stdout, /TAP version 13|ok 1 - later/);
});

test('missing TAP summary keeps both diagnostic streams only in explicitly requested local TAP', t => {
  const dir = fixture(t);
  const tmp = join(dir, 'tmp'); mkdirSync(tmp);
  const secret = 'fixture-secret-not-a-real-token';
  const privatePath = '/private/fixture-only/tool';
  const stdout = `TAP version 13\nnot ok 1 - ${secret}\nok 2 # SKIP ${privatePath}\n# tests ${secret}\n`;
  const stderr = `# release-check-runner: signal=SIGABRT\nFATAL ERROR: fixture V8 failure\n  at ${privatePath}`;
  writeFileSync(join(dir, 'stop.cjs'), `if (process.execArgv.includes('--test')) {
    require('node:fs').writeSync(1, ${JSON.stringify(stdout)});
    require('node:fs').writeSync(2, ${JSON.stringify(stderr)});
    process.exit(134);
  }`);
  for (const args of [[], ['local-tap']]) {
    const result = run(dir, args, dir, {
      TMPDIR: tmp, NODE_OPTIONS: '--require=./stop.cjs', SAMSARA_TEST_WT: privatePath, SAMSARA_TEST_PWSH: privatePath,
    });
    const output = result.stdout + result.stderr;
    for (const diagnostic of [secret, privatePath, 'signal=SIGABRT', 'TAP version 13', 'FATAL ERROR']) {
      assert.ok(!output.includes(diagnostic), 'public output contained a private diagnostic');
    }
    assert.match(result.stdout, /exit=134 reason=missing-tap-summary\nTOTAL tests=0 pass=0 fail=0 skipped=0 todo=0\n/);
    assert.match(result.stdout, /^RELEASE_CHECK=fail sample\.test\.mjs$/m);
    assert.equal(result.status, 1);
    assert.deepEqual(readdirSync(tmp), []);
    if (args.length) assert.equal(readFileSync(join(dir, 'local-tap/sample.test.mjs.tap'), 'utf8'), stdout + stderr);
  }
});

for (const [name, stop, expectedExit, localDiagnostic] of [
  ['signal', "process.stderr.write('partial diagnostic'); process.kill(process.pid, 'SIGTERM')", 143, 'partial diagnostic'],
  ['nonzero exit without final newline', "process.stderr.write('fixture: interrupted before TAP'); process.exit(7)", 7, 'fixture: interrupted before TAP'],
  ['startup exception', "throw new Error('review fixture: test startup failed')", 1, 'Error: review fixture: test startup failed'],
  ['abort', 'AbortSignal.abort().throwIfAborted()', 1, 'DOMException [AbortError]: This operation was aborted'],
  ['timeout', "throw new DOMException('test startup deadline expired', 'TimeoutError')", 1, 'DOMException [TimeoutError]: test startup deadline expired'],
  ['zero exit', 'process.exit(0)', 0],
  ['partial summary', "console.log('# tests 1'); process.exit(0)", 0],
]) {
  test(`missing TAP summary: ${name} is reported as a release failure`, {
    skip: name === 'signal' && process.platform === 'win32',
  }, t => {
    const dir = fixture(t);
    writeFileSync(join(dir, 'stop.cjs'), `if (process.execArgv.includes('--test')) { ${stop}; }\n`);
    const result = run(dir, ['local-tap'], dir, { NODE_OPTIONS: '--require=./stop.cjs' });
    assert.match(result.stdout, new RegExp(`sample\\.test\\.mjs [^\\n]*exit=${expectedExit}\\b[^\\n]*reason=missing-tap-summary`));
    if (name === 'signal') assert.match(result.stdout, /signal=SIGTERM\b/);
    if (localDiagnostic) {
      const raw = readFileSync(join(dir, 'local-tap/sample.test.mjs.tap'), 'utf8');
      assert.ok(raw.includes(localDiagnostic));
      assert.ok(!(result.stdout + result.stderr).includes(localDiagnostic));
    }
    assert.match(result.stdout, /^TOTAL tests=/m);
    assert.match(result.stdout, /^RELEASE_CHECK=fail sample\.test\.mjs$/m);
    assert.equal(result.status, 1);
  });
}

for (const [name, body] of [
  // 러너가 끊지 못해도 남은 프로세스가 스스로 끝나도록 60초로 묶는다.
  ['async', 'await new Promise(resolve => setTimeout(resolve, 60000));'],
  ['sync', 'const end = Date.now() + 60000; while (Date.now() < end);'],
]) {
  test(`a test file over the time limit fails with the file and the stuck ${name} test name`, { timeout: 30000 }, t => {
    const dir = fixture(t);
    const tmp = join(dir, 'tmp'); mkdirSync(tmp);
    writeFileSync(join(dir, 'sample.test.mjs'), `import test from 'node:test';
import { spawnSync } from 'node:child_process';
test('finished first', () => { spawnSync(process.execPath, ['-e', '0']); });
test('stuck here', async () => { ${body} });
test('never reached', () => {});
`);
    const started = Date.now();
    const result = run(dir, [], dir, { TMPDIR: tmp, SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS: '3000' }, { timeout: 20000 });
    assert.ok(Date.now() - started < 20000, 'release-check did not stop at the time limit');
    assert.match(result.stdout, /^# release-check-runner: timeout=3000ms file=sample\.test\.mjs test=stuck here$/m);
    assert.match(result.stdout, /^sample\.test\.mjs [^\n]*exit=124 reason=missing-tap-summary$/m);
    assert.match(result.stdout, /^RELEASE_CHECK=fail sample\.test\.mjs$/m);
    assert.equal(result.status, 1);
    assert.deepEqual(readdirSync(tmp), []);
  });
}

test('an invalid time limit stops the file run instead of waiting without one', t => {
  const dir = fixture(t);
  const result = run(dir, [], dir, { SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS: 'soon' });
  assert.match(result.stdout, /^# release-check-runner: SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS /m);
  assert.match(result.stdout, /^sample\.test\.mjs [^\n]*exit=2 reason=missing-tap-summary$/m);
  assert.equal(result.status, 1);
});

test('relative TAP output follows symlinks and preserves directory names', { skip: process.platform === 'win32' && 'POSIX symlinks only' }, t => {
  const dir = fixture(t);
  const target = join(dir, 'nested', 'actual');
  mkdirSync(target, { recursive: true });
  symlinkSync(target, join(dir, 'link'), 'dir');
  const output = 'tap-output\n';
  const result = run(dir, [`link/../${output}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(dir, 'nested', output, 'sample.test.mjs.tap')));
});

test('relative TMPDIR is resolved and cleaned up when invoked from a subdirectory', {
  // Git for Windows 의 MSYS 셸은 상대 TMPDIR 을 프로세스가 뜰 때의 디렉터리 기준 절대 경로로 바꾼다.
  // 그래서 스크립트가 저장소 루트로 옮긴 뒤 mktemp 를 불러도 하위 디렉터리 경로로 해석된다.
  skip: process.platform === 'win32' && 'MSYS 셸이 상대 TMPDIR 을 미리 절대 경로로 바꾼다',
}, t => {
  const dir = fixture(t);
  const subdir = join(dir, 'subdir');
  const tempDir = join(dir, 'tmp');
  mkdirSync(subdir);
  mkdirSync(tempDir);
  const result = run(dir, [], subdir, { TMPDIR: 'tmp' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(subdir), []);
  assert.deepEqual(readdirSync(tempDir), []);
});

test('fails outside a git repository', t => {
  const dir = fixture(t);
  const outside = mkdtempSync(join(tempRoot, 'release-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const result = run(dir, [], outside, { GIT_CEILING_DIRECTORIES: dirname(outside) });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /RELEASE_CHECK=pass/);
  assert.doesNotMatch(result.stdout, /TOTAL tests=/);
});

test('interrupt removes the temporary TAP directory', {
  // 프로세스 그룹에 신호를 보내는 경로라 Windows 에는 대응하는 수단이 없다.
  // 스크립트 PID 에 직접 보내는 경로는 아래 SIGINT·SIGTERM 테스트가 맡는다(win32 에서는 둘 다 skip).
  skip: process.platform === 'win32' && 'win32 에는 프로세스 그룹 신호가 없다',
}, async t => {
  const dir = fixture(t);
  const tmp = join(dir, 'tmp'); mkdirSync(tmp);
  const bin = join(dir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nif [ "$1" = --version ]; then echo test; else exec sleep 30; fi\n', { mode: 0o755 });
  const child = spawn('sh', [join(dir, 'scripts/release-check.sh')], {
    cwd: dir, detached: true, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, TMPDIR: tmp },
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('error', reject);
  });
  const ended = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  process.kill(-child.pid, 'SIGINT');
  const result = await ended;
  assert.equal(result.code, 130);
  assert.deepEqual(readdirSync(tmp), []);
});

for (const [signal, expected] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`direct ${signal} stops the running test and removes temporary TAP output`, { timeout: 10000, skip: process.platform === 'win32' }, async t => {
    const dir = fixture(t);
    const tmp = join(dir, 'tmp'); mkdirSync(tmp);
    const ready = join(dir, 'ready');
    writeFileSync(join(dir, 'sample.test.mjs'), `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
writeFileSync(${JSON.stringify(ready)}, String(process.pid));
setInterval(() => {}, 1000);
`);
    const env = { ...process.env, TMPDIR: tmp }; delete env.NODE_TEST_CONTEXT;
    const child = spawn('sh', [join(dir, 'scripts/release-check.sh')], { cwd: dir, detached: true, env, stdio: 'ignore' });
    t.after(() => {
      if (existsSync(ready)) { try { process.kill(Number(readFileSync(ready, 'utf8')), 'SIGKILL'); } catch {} }
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    });
    const ended = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    for (let i = 0; i < 200 && !existsSync(ready); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(existsSync(ready), 'test process did not start');
    const testPid = Number(readFileSync(ready, 'utf8'));
    process.kill(child.pid, signal);
    const result = await Promise.race([ended, new Promise(resolve => setTimeout(() => resolve(null), 1500))]);
    assert.ok(result, 'script did not exit promptly');
    assert.equal(result.code, expected);
    assert.deepEqual(readdirSync(tmp), []);
    assert.throws(() => process.kill(testPid, 0), { code: 'ESRCH' });
  });
}

test('reports untracked test files instead of silently omitting them', t => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'untracked.test.mjs'), '');
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /untracked\.test\.mjs/);
});

test('fails when the tracked tree contains a symlink', { skip: process.platform === 'win32' && 'POSIX symlinks only' }, t => {
  const dir = fixture(t);
  mkdirSync(join(dir, 'evidence'));
  symlinkSync('/usr/bin/env', join(dir, 'evidence', 'shim'));
  assert.equal(spawnSync('git', ['add', 'evidence/shim'], { cwd: dir }).status, 0);
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /추적 트리의 symlink:\nevidence\/shim/);
  assert.doesNotMatch(result.stdout, /TOTAL tests=/);
});
