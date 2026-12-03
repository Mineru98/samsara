import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const runner = resolve('scripts/release-check.sh');
const tempRoot = resolve(tmpdir());
function fixture(t) {
  const dir = mkdtempSync(join(tempRoot, 'release-check-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(runner, join(dir, 'scripts/release-check.sh'));
  writeFileSync(join(dir, 'sample.test.mjs'), "import { test } from 'node:test'; test.todo('later');\n");
  writeFileSync(join(dir, 'scripts/check-shared.sh'), 'exit 0\n');
  for (const name of ['build-phase-capability-bundle', 'platform-table', 'verify-distribution']) writeFileSync(join(dir, `scripts/${name}.mjs`), '');
  assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
  assert.equal(spawnSync('git', ['add', '.'], { cwd: dir }).status, 0);
  return dir;
}
function run(dir, args = [], cwd = dir, overrides = {}) {
  const env = { ...process.env, TMPDIR: tempRoot, ...overrides };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync('sh', [join(dir, 'scripts/release-check.sh'), ...args], { cwd, encoding: 'utf8', env });
}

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

test('relative TMPDIR is resolved and cleaned up when invoked from a subdirectory', t => {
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

test('interrupt removes the temporary TAP directory', async t => {
  const dir = fixture(t);
  const tmp = join(dir, 'tmp'); mkdirSync(tmp);
  const bin = join(dir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nif [ "$1" = --version ]; then echo test; else exec sleep 30; fi\n', { mode: 0o755 });
  const child = spawn('sh', [join(dir, 'scripts/release-check.sh')], {
    cwd: dir, detached: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp },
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

test('reports untracked test files instead of silently omitting them', t => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'untracked.test.mjs'), '');
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /untracked\.test\.mjs/);
});
