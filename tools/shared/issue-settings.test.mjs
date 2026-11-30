import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  SETTINGS_SCHEMA_VERSION, SettingsError, copySettingsIfAbsent, readSettingsFile, updateSettingsFile,
} from './issue-settings.mjs';

const SETTINGS_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-settings.mjs')).href;
const COMMON_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-common.mjs')).href;

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
  fs.writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  spawnSync('git', ['add', '-A'], { cwd: repo, env });
  spawnSync('git', ['commit', '-qm', 'init'], { cwd: repo, env });
  return {
    dir, home, repo, env,
    user: path.join(home, '.issue', 'settings.json'),
    project: path.join(repo, '.issue', 'settings.json'),
    userLock: [[{ scope: 'global-user-settings' }], { home }],
  };
}

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};

function nodeIn(env, code) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
}

function spawnNode(env, code) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return new Promise((resolve) => child.on('exit', (code) => resolve({ code, stderr })));
}

test('T50 같은 최상위 키 아래 다른 중첩 키를 써도 기존 중첩 키가 남는다', (t) => {
  const s = sandbox(t);
  put(s.user, { git: { defaultBaseBranch: 'main' }, merge: { autoProceed: false, nested: { a: 1 } }, unknown: [1, 2] });
  updateSettingsFile(s.user, { git: { decidedAt: 'x' }, merge: { nested: { b: 2 } } }, ...s.userLock);
  const after = json(s.user);
  assert.deepEqual(after.git, { defaultBaseBranch: 'main', decidedAt: 'x' });
  assert.deepEqual(after.merge, { autoProceed: false, nested: { a: 1, b: 2 } });
  assert.deepEqual(after.unknown, [1, 2]);
});

test('배열·원시값·null 은 병합하지 않고 바꾼다', (t) => {
  const s = sandbox(t);
  put(s.user, { terminals: ['zsh', 'tmux'], gh: { account: 'a' }, note: 'x' });
  updateSettingsFile(s.user, { terminals: ['bash'], gh: null, note: undefined }, ...s.userLock);
  const after = json(s.user);
  assert.deepEqual(after.terminals, ['bash']);
  assert.equal(after.gh, null);
  assert.equal(after.note, 'x');
});

test('patch 가 함수면 병합하지 않고 그 결과로 바꾼다', (t) => {
  const s = sandbox(t);
  put(s.user, { gh: { installed: true, attachExtension: true }, worktree: { layout: 'sibling' } });
  updateSettingsFile(s.user, (current) => ({ ...current, gh: { installed: false } }), ...s.userLock);
  const after = json(s.user);
  assert.deepEqual(after.gh, { installed: false });
  assert.deepEqual(after.worktree, { layout: 'sibling' });
});

test('T51 여러 프로세스가 병렬로 서로 다른 키를 N 회 써도 모든 값이 남는다', async (t) => {
  const s = sandbox(t);
  const writers = 6;
  const each = 25;
  const results = await Promise.all(Array.from({ length: writers }, (_, i) => spawnNode(s.env, `
    const m = await import(${JSON.stringify(SETTINGS_URL)});
    for (let j = 0; j < ${each}; j++) {
      m.updateSettingsFile(${JSON.stringify(s.user)}, { w${i}: { ['k' + j]: j } }, [{ scope: 'global-user-settings' }], { home: ${JSON.stringify(s.home)}, timeoutMs: 30000 });
    }`)));
  for (const r of results) assert.equal(r.code, 0, r.stderr);
  const after = json(s.user);
  for (let i = 0; i < writers; i++) assert.equal(Object.keys(after[`w${i}`]).length, each, `w${i}`);
});

test('T51 저장소 설정도 주 체크아웃과 linked worktree 에서 병렬로 써도 모든 값이 주 체크아웃 파일에 남는다', async (t) => {
  const s = sandbox(t);
  const linked = path.join(s.dir, 'linked');
  assert.equal(spawnSync('git', ['worktree', 'add', '-q', '-b', 'side', linked], { cwd: s.repo, env: s.env }).status, 0);
  const writers = 4;
  const each = 20;
  const results = await Promise.all(Array.from({ length: writers }, (_, i) => spawnNode(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    for (let j = 0; j < ${each}; j++) m.writeProjectSettings(${JSON.stringify(i % 2 ? linked : s.repo)}, { w${i}: { ['k' + j]: j } });`)));
  for (const r of results) assert.equal(r.code, 0, r.stderr);
  const after = json(s.project);
  for (let i = 0; i < writers; i++) assert.equal(Object.keys(after[`w${i}`]).length, each, `w${i}`);
});

test('손상된 파일은 읽기·쓰기 모두 SettingsError 로 멈추고 원본을 그대로 둔다', (t) => {
  const s = sandbox(t);
  for (const broken of ['{"worktree":{"layout":"sib', '[]', '"text"', '{"schemaVersion":"1"}']) {
    put(s.user, broken);
    assert.throws(() => readSettingsFile(s.user), (e) => e instanceof SettingsError && e.code === 'SETTINGS_CORRUPT' && e.file === s.user);
    assert.throws(() => updateSettingsFile(s.user, { a: 1 }, ...s.userLock), SettingsError);
    assert.equal(fs.readFileSync(s.user, 'utf8'), broken);
  }
});

test('issue-common 의 쓰기 함수도 손상된 파일을 덮지 않는다', (t) => {
  const s = sandbox(t);
  const broken = '{"provider":{"type":"gi';
  put(s.user, broken);
  put(s.project, broken);
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    const codes = [];
    for (const f of [() => m.setWorktreeLayout('sibling'), () => m.writeProjectSettings(${JSON.stringify(s.repo)}, { merge: { noCi: true } }), () => m.readIssueSettings()]) {
      try { f(); codes.push('ok'); } catch (e) { codes.push(e.code); }
    }
    console.log(codes.join(','));`);
  assert.equal(r.stdout.trim(), 'SETTINGS_CORRUPT,SETTINGS_CORRUPT,SETTINGS_CORRUPT', r.stderr);
  assert.equal(fs.readFileSync(s.user, 'utf8'), broken);
  assert.equal(fs.readFileSync(s.project, 'utf8'), broken);
});

test('자식 스캔이 없는 플랫폼에서도 설정 쓰기 도중 죽은 프로세스의 lock 은 다음 쓰기가 바로 회수한다', async (t) => {
  const s = sandbox(t);
  const asDarwin = ['--import', `data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})`];
  const inside = path.join(s.dir, 'inside');
  const child = spawn(process.execPath, [...asDarwin, '--input-type=module', '-e', `
    const fs = await import('node:fs');
    const m = await import(${JSON.stringify(SETTINGS_URL)});
    m.updateSettingsFile(${JSON.stringify(s.user)}, () => {
      fs.writeFileSync(${JSON.stringify(inside)}, '');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
      return {};
    }, [{ scope: 'global-user-settings' }], { home: ${JSON.stringify(s.home)} });`], { env: s.env, stdio: 'ignore' });
  while (!fs.existsSync(inside)) await new Promise((resolve) => setTimeout(resolve, 20));
  child.kill('SIGKILL');
  await new Promise((resolve) => child.on('exit', resolve));

  const r = spawnSync(process.execPath, [...asDarwin, '--input-type=module', '-e', `
    const m = await import(${JSON.stringify(SETTINGS_URL)});
    m.updateSettingsFile(${JSON.stringify(s.user)}, { after: 'crash' }, [{ scope: 'global-user-settings' }], { home: ${JSON.stringify(s.home)}, timeoutMs: 0 });`], { env: s.env, encoding: 'utf8' });

  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(s.user).after, 'crash');
  assert.deepEqual(fs.readdirSync(path.join(s.home, '.issue', 'locks')), []);
});

test('쓰기 도중 프로세스를 죽여도 파일은 이전 내용 또는 새 내용이고, 남은 임시 파일은 다음 쓰기가 치운다', async (t) => {
  const s = sandbox(t);
  const size = 8 * 1024 * 1024;
  for (let trial = 0; trial < 15; trial++) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const m = await import(${JSON.stringify(SETTINGS_URL)});
      for (let j = 0; ; j++) m.updateSettingsFile(${JSON.stringify(s.user)}, { blob: 'x'.repeat(${size}) + j }, [{ scope: 'global-user-settings' }], { home: ${JSON.stringify(s.home)} });`], { env: s.env, stdio: 'ignore' });
    await new Promise((resolve) => setTimeout(resolve, 100 + trial * 20));
    child.kill('SIGKILL');
    await new Promise((resolve) => child.on('exit', resolve));
    if (fs.existsSync(s.user)) assert.match(json(s.user).blob, /^x+\d+$/, `trial ${trial}`);
  }
  updateSettingsFile(s.user, { done: true }, [{ scope: 'global-user-settings' }], { home: s.home, timeoutMs: 30000 });
  assert.deepEqual(fs.readdirSync(path.dirname(s.user)).filter((name) => name.endsWith('.tmp')), []);
});

test('BOM 이 붙은 파일(Windows PowerShell 5.1 Set-Content -Encoding UTF8)도 그대로 읽는다', (t) => {
  const s = sandbox(t);
  put(s.user, '\uFEFF{"runtime":"ps1","platform":{"os":"windows"}}');
  assert.deepEqual(readSettingsFile(s.user), { runtime: 'ps1', platform: { os: 'windows' } });
  updateSettingsFile(s.user, { worktree: { layout: 'sibling' } }, ...s.userLock);
  assert.equal(json(s.user).runtime, 'ps1');
});

test('심볼릭 링크로 둔 설정 파일은 링크를 남기고 대상 파일을 갱신한다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  const real = path.join(s.dir, 'dotfiles', 'settings.json');
  put(real, { a: 1 });
  fs.mkdirSync(path.dirname(s.user), { recursive: true });
  fs.symlinkSync(real, s.user);
  updateSettingsFile(s.user, { b: 2 }, ...s.userLock);
  assert.equal(fs.lstatSync(s.user).isSymbolicLink(), true);
  assert.deepEqual([json(real).a, json(real).b], [1, 2]);
  assert.deepEqual(fs.readdirSync(path.dirname(real)).filter((name) => name.endsWith('.tmp')), []);
});

test('schemaVersion 없는 기존 형식은 현재 버전으로 쓰고, 더 새 버전 파일은 읽기만 하고 쓰지 않는다', (t) => {
  const s = sandbox(t);
  put(s.user, { worktree: { layout: 'sibling' } });
  assert.equal(readSettingsFile(s.user).worktree.layout, 'sibling');
  updateSettingsFile(s.user, { a: 1 }, ...s.userLock);
  assert.equal(json(s.user).schemaVersion, SETTINGS_SCHEMA_VERSION);

  const newer = JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION + 1, future: { x: 1 } });
  put(s.user, newer);
  assert.deepEqual(readSettingsFile(s.user).future, { x: 1 });
  assert.throws(() => updateSettingsFile(s.user, { a: 1 }, ...s.userLock), (e) => e.code === 'SETTINGS_SCHEMA_NEWER');
  assert.equal(fs.readFileSync(s.user, 'utf8'), newer);
});

test('copySettingsIfAbsent 는 대상이 이미 있으면 덮지 않는다', (t) => {
  const s = sandbox(t);
  const from = path.join(s.home, 'legacy.json');
  put(from, { a: 1 });
  assert.equal(copySettingsIfAbsent(from, s.user), true);
  assert.deepEqual(json(s.user), { a: 1 });
  put(from, { a: 2 });
  assert.equal(copySettingsIfAbsent(from, s.user), false);
  assert.deepEqual(json(s.user), { a: 1 });
});

test('기존 설정 파일(현재 형식·legacy 형식)을 그대로 읽고, legacy 는 한 번 옮긴다', (t) => {
  const s = sandbox(t);
  const legacy = path.join(s.home, '.issue-plugin', 'settings.json');
  put(legacy, { worktree: { layout: 'children' }, git: { defaultBaseBranch: 'master' } });
  const dry = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)}); console.log(JSON.stringify(m.readIssueSettings({ persist: false })));`);
  assert.equal(JSON.parse(dry.stdout).worktree.layout, 'children', dry.stderr);
  assert.equal(fs.existsSync(s.user), false);

  const r = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)}); console.log(m.getWorktreeLayout(), m.getDefaultBaseBranch());`);
  assert.equal(r.stdout.trim(), 'children master', r.stderr);
  assert.deepEqual(json(s.user), json(legacy));

  const current = { version: 1, platform: { os: 'linux' }, worktree: { layout: 'sibling' }, provider: { type: 'github' }, merge: { autoProceed: false }, issue: { createMode: 'direct' } };
  put(s.user, current);
  const c = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)}); console.log(JSON.stringify(m.readIssueSettings()));`);
  assert.deepEqual(JSON.parse(c.stdout), current, c.stderr);
});

test('setter 와 기준 브랜치 기록은 형제 키를 지우지 않는다', (t) => {
  const s = sandbox(t);
  put(s.user, { git: { defaultBaseBranch: 'main' }, worktree: { custom: 1 } });
  put(s.project, { git: { baseBranch: 'main', detectedAt: 'd', extra: 1 } });
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    m.setWorktreeLayout('sibling');
    m.setDefaultBaseBranch('trunk');
    m.writeProjectSettings(${JSON.stringify(s.repo)}, { git: { baseBranch: 'dev' } });`);
  assert.equal(r.status, 0, r.stderr);
  const user = json(s.user);
  assert.equal(user.worktree.layout, 'sibling');
  assert.equal(user.worktree.custom, 1);
  assert.equal(user.git.defaultBaseBranch, 'trunk');
  const project = json(s.project);
  assert.deepEqual([project.git.baseBranch, project.git.detectedAt, project.git.extra], ['dev', 'd', 1]);
});
