import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const DIR = import.meta.dirname;
const COMMON_URL = pathToFileURL(path.join(DIR, '..', '..', 'issue-start', 'scripts', 'issue-common.mjs')).href;
const ISSUE_KEYS = { worktree: { layout: 'sibling' }, provider: { type: 'github' }, merge: { autoProceed: false }, issue: { createMode: 'direct' } };
const PYTHON = ['python3', 'python'].find((cmd) => spawnSync(cmd, ['--version']).status === 0);

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.issue'), { recursive: true });
  return { dir, home, env: { ...process.env, HOME: home, USERPROFILE: home }, file: path.join(home, '.issue', 'settings.json') };
}

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const issueKeysOf = (settings) => ({ worktree: settings.worktree, provider: settings.provider, merge: settings.merge, issue: settings.issue });

/** node·python 이 없는 PATH. gh-env.sh 가 자체 폴백으로 떨어진다. */
function fallbackPath(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'rm', 'date', 'sed', 'tr', 'head', 'dirname']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found) fs.symlinkSync(found, path.join(bin, tool));
  }
  return bin;
}

test('gh-env.mjs detect 는 issue-* 키를 남기고, issue-common 쓰기는 gh-setup 키를 남긴다', (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const r = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const afterGh = json(s.file);
  assert.deepEqual(issueKeysOf(afterGh), ISSUE_KEYS);
  assert.equal(afterGh.runtime, 'node');

  const w = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(COMMON_URL)}); m.setWorktreeLayout('children');`], { env: s.env, encoding: 'utf8' });
  assert.equal(w.status, 0, w.stderr);
  const afterIssue = json(s.file);
  for (const key of ['version', 'platform', 'runtime', 'terminals', 'downloaders', 'packageManagers', 'gh']) {
    assert.deepEqual(afterIssue[key], afterGh[key], key);
  }
  assert.equal(afterIssue.worktree.layout, 'children');
});

test('gh-env.mjs 는 자기 키(gh 등)를 통째로 바꿔 이전 값이 섞이지 않는다', (t) => {
  const s = sandbox(t);
  const bin = path.join(s.dir, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(s.file, JSON.stringify({ ...ISSUE_KEYS, gh: { installed: true, version: '2.0.0', attachExtension: true, stale: 1 } }));
  const r = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), 'status'], { env: { ...s.env, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const after = json(s.file);
  assert.deepEqual(after.gh, { installed: false, version: null, authenticated: false, account: null, attachExtension: false });
  assert.deepEqual(issueKeysOf(after), ISSUE_KEYS);
});

test('gh-env.mjs 는 손상된 설정을 새로 만들지 않고 오류로 멈춘다', (t) => {
  const s = sandbox(t);
  const broken = '{"worktree":{"layout":"sib';
  fs.writeFileSync(s.file, broken);
  for (const mode of ['detect', 'status']) {
    const r = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), mode], { env: s.env, encoding: 'utf8' });
    assert.equal(r.status, 1, mode);
    assert.match(r.stderr, /SETTINGS_CORRUPT/);
    assert.equal(fs.readFileSync(s.file, 'utf8'), broken);
  }
});

test('gh_env.py detect 는 issue-* 키를 남기고 손상된 설정은 덮지 않는다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(issueKeysOf(json(s.file)), ISSUE_KEYS);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);

  const broken = '{"provider":';
  fs.writeFileSync(s.file, broken);
  const c = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(c.status, 1);
  assert.equal(fs.readFileSync(s.file, 'utf8'), broken);
});

test('gh_env.py 는 BOM 붙은 설정(ps1 폴백)을 읽고 심볼릭 링크 설정은 대상 파일을 갱신한다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '심볼릭 링크 권한 필요') }, (t) => {
  const s = sandbox(t);
  const real = path.join(s.dir, 'dotfiles', 'settings.json');
  fs.mkdirSync(path.dirname(real));
  fs.writeFileSync(real, `\uFEFF${JSON.stringify(ISSUE_KEYS)}`);
  fs.symlinkSync(real, s.file);
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.lstatSync(s.file).isSymbolicLink(), true);
  assert.deepEqual(issueKeysOf(json(real)), ISSUE_KEYS);
  assert.equal(json(real).runtime, 'python');
});

test('R-07 gh-env.sh 폴백은 기존 설정을 덮지 않고, 없을 때만 만든다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  const bin = fallbackPath(s.dir);
  const env = { HOME: s.home, PATH: bin };
  const original = JSON.stringify(ISSUE_KEYS);
  fs.writeFileSync(s.file, original);
  const kept = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env, encoding: 'utf8' });
  assert.equal(kept.status, 0, kept.stderr);
  assert.match(kept.stdout, /^RUNTIME=sh$/m);
  assert.equal(fs.readFileSync(s.file, 'utf8'), original);

  fs.rmSync(s.file);
  const created = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'status'], { env, encoding: 'utf8' });
  assert.equal(created.status, 0, created.stderr);
  assert.equal(json(s.file).runtime, 'sh');
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);
});
