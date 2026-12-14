import '../../../tests/isolate-git-env.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = join(dirname(fileURLToPath(import.meta.url)), 'review-trust.mjs');
const created = [];
after(() => { for (const path of created) rmSync(path, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'review-trust-'));
  created.push(dir);
  assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
  assert.equal(spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/owner/repo.git']).status, 0);
  writeFileSync(join(dir, '.gitignore'), '.issue/\n');
  mkdirSync(join(dir, '.issue'));
  writeFileSync(join(dir, 'gh'), `#!/usr/bin/env node
require('fs').appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + '\\n');
const endpoint = process.argv[3];
if (endpoint === 'repos/{owner}/{repo}') console.log(JSON.stringify({full_name: process.env.REPO}));
else if (endpoint === 'users/selected-user') console.log(JSON.stringify({login: 'selected-user', id: Number(process.env.USER_ID)}));
else process.exit(1);
`, { mode: 0o755 });
  const file = join(dir, '.issue', 'review-trust.json');
  const calls = join(dir, 'calls');
  const run = (args = ['owner/repo', 'selected-user'], env = {}, cwd = dir) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_REPO: '', REPO: 'owner/repo', USER_ID: '42', CALLS: calls, ...env } });
  return { dir, file, calls, run };
}

test('explicit selection creates an ignored repository-local trust file', () => {
  const { file, run } = setup();
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(file)), { repo: 'owner/repo', trustedAuthorId: 42 });
});

test('no explicit selection, different repository, or unverifiable account never creates trust', () => {
  for (const [args, env] of [[[], {}], [['other/repo', 'selected-user'], {}], [['owner/repo', 'missing-user'], {}], [['owner/repo', 'selected-user'], { USER_ID: '0' }], [['owner/repo', 'selected-user'], { GH_REPO: 'other/repo' }]]) {
    const { file, run } = setup();
    assert.notEqual(run(args, env).status, 0);
    assert.equal(existsSync(file), false);
  }
});

test('GH_REPO accepts either GitHub repository form without overwriting trust', () => {
  for (const GH_REPO of ['owner/repo', 'github.com/owner/repo']) {
    const { file, run } = setup();
    const result = run(undefined, { GH_REPO });
    assert.equal(result.status, 0, `${GH_REPO}: ${result.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(file)), { repo: 'owner/repo', trustedAuthorId: 42 });
    const previous = readFileSync(file, 'utf8');
    assert.notEqual(run(undefined, { GH_REPO }).status, 0);
    assert.equal(readFileSync(file, 'utf8'), previous);
  }
});

test('GH_REPO rejects another host or repository before any request', () => {
  for (const GH_REPO of ['other/repo', 'github.com/other/repo', 'github.example/owner/repo', 'github.com/']) {
    const { file, calls, run } = setup();
    const result = run(undefined, { GH_REPO });
    assert.notEqual(result.status, 0, GH_REPO);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(calls), false);
  }
});

test('GH_REPO cannot redirect the main checkout trust to another repository or host', () => {
  for (const remote of ['https://github.com/owner/repo.git', 'https://github.example/other/repo.git']) {
    const { dir, file, calls, run } = setup();
    assert.equal(spawnSync('git', ['-C', dir, 'remote', 'set-url', 'origin', remote]).status, 0);
    const result = run(['other/repo', 'selected-user'], { GH_REPO: 'other/repo', REPO: 'other/repo' });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /메인 체크아웃 origin 저장소 불일치/);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(calls), false);
  }
});

test('main checkout origin must be a matching GitHub remote', () => {
  for (const [remote, allowed] of [
    ['git@github.com:owner/repo.git', true],
    ['ssh://git@github.com/owner/repo.git', true],
    ['https://github.example/owner/repo.git', false],
    ['https://github.com/other/repo.git', false],
  ]) {
    const { dir, file, run } = setup();
    assert.equal(spawnSync('git', ['-C', dir, 'remote', 'set-url', 'origin', remote]).status, 0);
    const result = run();
    assert.equal(result.status === 0, allowed, `${remote}: ${result.stderr}`);
    assert.equal(existsSync(file), allowed);
  }
});

test('an existing trust file is never overwritten, even if invalid', () => {
  for (const previous of ['not json', JSON.stringify({ repo: 'other/repo', trustedAuthorId: 55, extra: true })]) {
    const { file, run } = setup();
    writeFileSync(file, previous);
    assert.notEqual(run().status, 0);
    assert.equal(readFileSync(file, 'utf8'), previous);
  }
});

test('a linked worktree writes to the main checkout', () => {
  const { dir, file, run } = setup();
  assert.equal(spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial']).status, 0);
  const linked = `${dir}-linked`;
  created.push(linked);
  assert.equal(spawnSync('git', ['-C', dir, 'worktree', 'add', '-qb', 'linked', linked]).status, 0);
  const result = run(undefined, {}, linked);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(file)), { repo: 'owner/repo', trustedAuthorId: 42 });
  assert.equal(existsSync(join(linked, '.issue', 'review-trust.json')), false);
});

test('an unignored trust file is never created', () => {
  const { dir, file, run } = setup();
  writeFileSync(join(dir, '.gitignore'), '');
  assert.notEqual(run().status, 0);
  assert.equal(existsSync(file), false);
});
