import '../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  SETTINGS_SCHEMA_VERSION, SettingsError, checkSettings, copySettingsIfAbsent, readSettingsFile, updateSettingsFile,
} from './issue-settings.mjs';

const SETTINGS_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-settings.mjs')).href;
const COMMON_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-common.mjs')).href;

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'issue-settings-'));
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

test('저장소 설정 위치 조회가 실패하면 Git 종료 코드와 오류를 알린다', (t) => {
  const s = sandbox(t);
  const r = nodeIn({ ...s.env, GIT_CEILING_DIRECTORIES: s.dir }, `
    const { repoSettingsLocation } = await import(${JSON.stringify(SETTINGS_URL)});
    repoSettingsLocation(${JSON.stringify(s.home)});
  `);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git 저장소가 아니다: .* \(exit 128: fatal: /);
});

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

/* ------------------------------------------------------------------ #302 */

const SKILLS = path.join(import.meta.dirname, '..', '..', 'skills');
const LOCK_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-lock.mjs')).href;
const VERSION_URL = pathToFileURL(path.join(SKILLS, 'issue-version', 'scripts', 'issue-version.mjs')).href;
const cli = (skill, file) => path.join(SKILLS, skill, 'scripts', file);

/** issue-common·issue-review·issue-version 이 cwd 에서 읽는 저장소 설정의 git.baseBranch. */
function baseSeenBy(env, cwd) {
  const opts = { cwd, env, encoding: 'utf8' };
  const location = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(SETTINGS_URL)}); console.log(m.repoSettingsLocation().file)`], opts);
  const common = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(COMMON_URL)}); console.log(m.readProjectSettings(process.cwd()).git?.baseBranch ?? '')`], opts);
  const review = spawnSync(process.execPath, [cli('issue-review', 'issue-review.mjs'), 'target'], opts);
  const version = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(VERSION_URL)}); console.log(m.baseBranch(m.repoRoot()))`], opts);
  return {
    file: location.stdout.trim() || location.stderr,
    common: common.stdout.trim() || common.stderr,
    review: review.stdout.match(/^BASE=(.*)$/m)?.[1] ?? review.stderr.trim(),
    version: version.stdout.trim() || version.stderr,
  };
}

const git = (cwd, env, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};

test('R-14 주 체크아웃·linked worktree·하위 폴더에서 세 스킬이 같은 저장소 설정 파일을 읽는다', (t) => {
  const s = sandbox(t);
  git(s.repo, s.env, 'branch', 'trunk');
  const wt = path.join(s.dir, 'wt');
  git(s.repo, s.env, 'worktree', 'add', '-q', '-b', 'feature', wt);
  fs.mkdirSync(path.join(wt, 'sub'));
  const w = nodeIn({ ...s.env }, `const m = await import(${JSON.stringify(COMMON_URL)});
    process.chdir(${JSON.stringify(wt)}); m.writeProjectSettings(process.cwd(), { git: { baseBranch: 'trunk' } });`);
  assert.equal(w.status, 0, w.stderr);

  for (const cwd of [s.repo, wt, path.join(wt, 'sub')]) {
    assert.deepEqual(baseSeenBy(s.env, cwd), { file: s.project, common: 'trunk', review: 'trunk', version: 'trunk' }, cwd);
  }
});

test('R-14 bare 주 저장소의 워크트리들은 git common dir 아래 한 파일을 읽고 쓴다', (t) => {
  const s = sandbox(t);
  git(s.repo, s.env, 'branch', 'trunk');
  const bare = path.join(s.dir, 'bare.git');
  git(s.dir, s.env, 'clone', '-q', '--bare', s.repo, bare);
  const [w1, w2] = [path.join(s.dir, 'w1'), path.join(s.dir, 'w2')];
  git(bare, s.env, 'worktree', 'add', '-q', w1, 'trunk');
  git(bare, s.env, 'worktree', 'add', '-q', w2, 'main');
  fs.mkdirSync(path.join(w2, 'sub'));
  const w = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)});
    m.writeProjectSettings(${JSON.stringify(w1)}, { git: { baseBranch: 'trunk' } });`);
  assert.equal(w.status, 0, w.stderr);

  const file = path.join(fs.realpathSync(bare), 'samsara', 'settings.json');
  assert.equal(json(file).git.baseBranch, 'trunk');
  for (const cwd of [w1, w2, path.join(w2, 'sub')]) {
    assert.deepEqual(baseSeenBy(s.env, cwd), { file, common: 'trunk', review: 'trunk', version: 'trunk' }, cwd);
  }
});

test('손상 설정에서 issue-* CLI 는 스택 트레이스 없이 경로와 조치를 한 줄로 알린다', (t) => {
  const s = sandbox(t);
  const cases = [
    { name: 'issue-create mode', args: [cli('issue-create', 'issue-create.mjs'), 'mode'], broken: s.user },
    { name: 'issue-start base', args: [cli('issue-start', 'issue-start.mjs'), 'base'], broken: s.project },
    { name: 'issue-merge ci', args: [cli('issue-merge', 'issue-merge.mjs'), 'ci'], broken: s.project },
    { name: 'issue-end context', args: [cli('issue-end', 'issue-end.mjs'), 'context'], broken: s.project },
    { name: 'issue-review target', args: [cli('issue-review', 'issue-review.mjs'), 'target'], broken: s.project },
    { name: 'issue-version current', args: [cli('issue-version', 'issue-version.mjs'), 'current'], broken: s.project },
  ];
  for (const { name, args, broken } of cases) {
    fs.rmSync(s.user, { force: true });
    fs.rmSync(s.project, { force: true });
    put(broken, '{"git":');
    const r = spawnSync(process.execPath, args, { cwd: s.repo, env: s.env, encoding: 'utf8' });
    assert.equal(r.status, 1, `${name}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /^\s+at /m, name);
    assert.equal(r.stderr.trim().split('\n').length, 1, `${name}: ${r.stderr}`);
    assert.ok(r.stderr.includes(`SETTINGS_CORRUPT: ${broken} — `), `${name}: ${r.stderr}`);
    assert.match(r.stderr, /고치거나 지운 뒤 다시 실행한다\.$/m, name);
    assert.equal(fs.readFileSync(broken, 'utf8'), '{"git":', name);
  }
});

test('detectBase 는 판별한 기준 브랜치를 기록하다 lock 오류가 나도 판별 값을 돌려주고 경고만 남긴다', (t) => {
  const s = sandbox(t);
  git(s.repo, s.env, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    const { withLocks } = await import(${JSON.stringify(LOCK_URL)});
    const root = ${JSON.stringify(s.repo)};
    withLocks([{ scope: 'shared-settings' }], () => console.log(m.detectBase(root)), { cwd: root });`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'main');
  assert.match(r.stderr, /기준 브랜치 main 를 판별했지만 기록하지 못했다.*LOCK_ORDER_VIOLATION/);
  assert.equal(fs.existsSync(s.project), false);
});

test('detectBase 는 기록을 마친 뒤 lock 이 바뀌어 있으면(LOCK_NOT_OWNER) 기록하지 못했다고 하지 않는다', (t) => {
  const s = sandbox(t);
  git(s.repo, s.env, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const locks = path.join(s.repo, '.git', 'samsara', 'locks');
  const r = nodeIn(s.env, `
    const fs = (await import('node:fs')).default;
    const rename = fs.renameSync;
    fs.renameSync = (from, to, ...rest) => {
      rename(from, to, ...rest);
      if (String(to).endsWith('settings.json')) fs.rmSync(${JSON.stringify(path.join(locks, 'shared-settings.lock'))});
    };
    const m = await import(${JSON.stringify(COMMON_URL)});
    console.log(m.detectBase(${JSON.stringify(s.repo)}));`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'main');
  assert.equal(json(s.project).git.baseBranch, 'main');
  assert.ok(r.stderr.includes(`기준 브랜치 main 를 ${s.project} 에 기록했지만`), r.stderr);
  assert.match(r.stderr, /LOCK_NOT_OWNER/);
  assert.doesNotMatch(r.stderr, /기록하지 못했다/);
});

test('설정 파일 링크 루프는 원시 ELOOP 대신 SETTINGS_SYMLINK_LOOP 로 멈춘다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  const dir = path.join(s.home, '.issue');
  fs.mkdirSync(dir);
  fs.symlinkSync('b.json', s.user);
  fs.symlinkSync('settings.json', path.join(dir, 'b.json'));
  const loop = (e) => e instanceof SettingsError && e.code === 'SETTINGS_SYMLINK_LOOP' && e.file === s.user;
  assert.throws(() => readSettingsFile(s.user), loop);
  assert.throws(() => updateSettingsFile(s.user, { git: { defaultBaseBranch: 'main' } }, ...s.userLock), loop);
  assert.equal(fs.readlinkSync(s.user), 'b.json');
});

test('디렉터리 링크 루프 안의 설정 파일도 SETTINGS_SYMLINK_LOOP 로 멈춘다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  fs.symlinkSync(path.join(s.dir, 'loop-b'), path.join(s.dir, 'loop-a'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), path.join(s.dir, 'loop-b'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), path.join(s.home, '.issue'));
  const loop = (e) => e instanceof SettingsError && e.code === 'SETTINGS_SYMLINK_LOOP';
  assert.throws(() => readSettingsFile(s.user), loop);
  assert.throws(() => updateSettingsFile(s.user, { git: { defaultBaseBranch: 'main' } }, ...s.userLock), loop);
});

test('설정 링크 루프에서 issue-* CLI 는 스택 트레이스 없이 SETTINGS_SYMLINK_LOOP 한 줄로 알린다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  fs.mkdirSync(path.dirname(s.project));
  fs.symlinkSync('b.json', s.project);
  fs.symlinkSync('settings.json', path.join(path.dirname(s.project), 'b.json'));
  const r = spawnSync(process.execPath, [cli('issue-start', 'issue-start.mjs'), 'base'], { cwd: s.repo, env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.ok(r.stderr.includes(`SETTINGS_SYMLINK_LOOP: ${s.project} — `), r.stderr);
  assert.doesNotMatch(r.stderr, /ELOOP|^\s+at /m);
});

test('함수 patch 가 일반 객체가 아닌 값을 돌려주면 쓰지 않고 멈춘다', (t) => {
  const s = sandbox(t);
  const original = JSON.stringify({ git: { defaultBaseBranch: 'main' } });
  put(s.user, original);
  for (const value of [null, undefined, [], 'x', 1]) {
    assert.throws(() => updateSettingsFile(s.user, () => value, ...s.userLock), TypeError, String(value));
    assert.equal(fs.readFileSync(s.user, 'utf8'), original);
  }
});

test('대상이 아직 없는 심볼릭 링크도 링크를 남기고 대상 파일을 만든다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  const real = path.join(s.dir, 'dotfiles', 'issue', 'settings.json');
  fs.mkdirSync(path.join(s.home, '.issue'), { recursive: true });
  fs.symlinkSync(path.relative(path.join(s.home, '.issue'), real), s.user);
  updateSettingsFile(s.user, { worktree: { layout: 'sibling' } }, ...s.userLock);
  assert.equal(fs.lstatSync(s.user).isSymbolicLink(), true);
  assert.equal(json(real).worktree.layout, 'sibling');
});

test('디렉터리 링크 안의 상대 파일 링크도 실제 대상 파일을 갱신한다', { skip: process.platform === 'win32' && '심볼릭 링크 권한 필요' }, (t) => {
  const s = sandbox(t);
  const conf = path.join(s.dir, 'dotfiles', 'conf');
  const real = path.join(s.dir, 'dotfiles', 'data', 'settings.json');
  fs.mkdirSync(conf, { recursive: true });
  put(real, { worktree: { layout: 'children' } });
  fs.symlinkSync(conf, path.join(s.home, '.issue'));
  fs.symlinkSync('../data/settings.json', path.join(conf, 'settings.json'));
  updateSettingsFile(s.user, { git: { defaultBaseBranch: 'main' } }, ...s.userLock);
  assert.deepEqual([json(real).worktree.layout, json(real).git.defaultBaseBranch], ['children', 'main']);
  assert.equal(fs.lstatSync(path.join(conf, 'settings.json')).isSymbolicLink(), true);
});

test('허용되지 않는 값은 SETTINGS_INVALID 로 거부하고 파일을 바꾸지 않는다', (t) => {
  const s = sandbox(t);
  put(s.user, { git: { provider: 'native' }, merge: { autoProceed: false } });
  const before = fs.readFileSync(s.user, 'utf8');
  for (const patch of [{ git: { provider: 'foo' } }, { merge: { autoProceed: 'false' } }, { worktree: 'children' }]) {
    assert.throws(() => updateSettingsFile(s.user, patch, ...s.userLock),
      (e) => e instanceof SettingsError && e.code === 'SETTINGS_INVALID' && e.message.includes(s.user));
  }
  assert.equal(fs.readFileSync(s.user, 'utf8'), before);
});

test('함수 patch 가 받은 설정을 직접 바꿔도 새 오류를 거부한다', (t) => {
  const s = sandbox(t);
  put(s.user, { git: { provider: 'native' } });
  const before = fs.readFileSync(s.user, 'utf8');
  assert.throws(() => updateSettingsFile(s.user, (current) => {
    current.git.provider = 'foo';
    return current;
  }, ...s.userLock), (e) => e.code === 'SETTINGS_INVALID');
  assert.equal(fs.readFileSync(s.user, 'utf8'), before);
});

test('이미 들어 있던 잘못된 값은 다른 키의 기록을 막지 않고 그대로 남는다', (t) => {
  const s = sandbox(t);
  put(s.user, { worktree: { layout: 'nested' } });
  updateSettingsFile(s.user, { cli: { git: { status: 'ok' } } }, ...s.userLock);
  assert.deepEqual([json(s.user).worktree.layout, json(s.user).cli.git.status], ['nested', 'ok']);
});

test('미지 필드는 저장 뒤에도 남고, 새로 생긴 미지 필드는 경고한다', (t) => {
  const s = sandbox(t);
  put(s.user, { custom: { keep: [1] }, merge: { future: 1 } });
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(SETTINGS_URL)});
    m.updateSettingsFile(${JSON.stringify(s.user)}, { merge: { autoProceeed: true } }, [{ scope: 'global-user-settings' }]);`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /merge\.autoProceeed/);
  assert.doesNotMatch(r.stderr, /custom|merge\.future/);
  const after = json(s.user);
  assert.deepEqual([after.custom, after.merge.future, after.merge.autoProceeed], [{ keep: [1] }, 1, true]);
});

test('credential 은 설정 파일에 쓰지 않고, 토큰 환경변수 이름은 쓴다', (t) => {
  const s = sandbox(t);
  updateSettingsFile(s.user, { provider: { type: 'jira', jira: { tokenEnv: 'JIRA_API_TOKEN' } } }, ...s.userLock);
  const before = fs.readFileSync(s.user, 'utf8');
  const leaks = [
    { provider: { jira: { token: 'abc' } } },
    { docs: { confluence: { apiKey: 'abc' } } },
    { gh: { note: `ghp_${'a'.repeat(36)}` } },
  ];
  for (const patch of leaks) {
    assert.throws(() => updateSettingsFile(s.user, patch, ...s.userLock), (e) => e.code === 'SETTINGS_SECRET');
  }
  assert.equal(fs.readFileSync(s.user, 'utf8'), before);
  assert.equal(json(s.user).provider.jira.tokenEnv, 'JIRA_API_TOKEN');
  updateSettingsFile(s.user, { gh: { storeToken: false } }, ...s.userLock);
  assert.equal(json(s.user).gh.storeToken, false);
});

test('같은 자리에 이미 잘못된 값이나 credential 이 있어도 새 값으로 바꾸는 쓰기는 거부한다', (t) => {
  const s = sandbox(t);
  put(s.user, { git: { provider: 'bar' }, provider: { jira: { token: 'old' } } });
  const before = fs.readFileSync(s.user, 'utf8');
  assert.throws(() => updateSettingsFile(s.user, { git: { provider: 'foo' } }, ...s.userLock), (e) => e.code === 'SETTINGS_INVALID');
  assert.throws(() => updateSettingsFile(s.user, { provider: { jira: { token: 'new' } } }, ...s.userLock), (e) => e.code === 'SETTINGS_SECRET');
  for (const patch of [
    { terminals: [`ghp_${'b'.repeat(36)}`] },
    { hosts: [{ token: 'abc' }] },
    { provider: { jira: { password: 123456 } } },
    { docs: { confluence: { token: ['plain'] } } },
    { downloaders: [[`github_pat_${'c'.repeat(30)}`]] },
    { provider: { jira: { token: { value: 'plain' } } } },
  ]) {
    assert.throws(() => updateSettingsFile(s.user, patch, ...s.userLock), (e) => e.code === 'SETTINGS_SECRET', JSON.stringify(patch));
  }
  assert.equal(fs.readFileSync(s.user, 'utf8'), before);
});

const V0315_USER = {
  version: 1, platform: { os: 'linux', distro: 'ubuntu', family: 'debian', arch: 'x64' }, runtime: 'node',
  terminals: ['bash', 'tmux'], downloaders: ['curl'], packageManagers: ['apt'],
  gh: { installed: true, version: '2.95.0', authenticated: true, account: 'octocat', attachExtension: true },
  cli: { git: { name: 'git', path: '/usr/bin/git', version: '2.43.0', checkedAt: 't', status: 'ok', tier: 'required' } },
  worktree: { layout: 'children', decidedAt: 't' }, git: { defaultBaseBranch: 'main', decidedAt: 't' },
  merge: { autoProceed: false, resolverRunner: 'codex', decidedAt: 't' },
  issue: { createMode: 'direct', subagentModel: { claude: 'haiku', codex: 'gpt-5.6-luna' } },
  provider: { type: 'jira', github: {}, jira: { baseUrl: 'https://x.atlassian.net', projectKey: 'P', email: 'a@b.c', tokenEnv: 'JIRA_API_TOKEN' } },
  docs: { type: 'confluence', confluence: { baseUrl: 'https://x', spaceKey: 'S', parentPageId: '1', email: 'a@b.c', tokenEnv: 'CONFLUENCE_API_TOKEN' } },
  updatedAt: 't',
};
const V0315_PROJECT = { git: { baseBranch: 'main', detectedAt: 't' }, merge: { noCi: true } };

test('0.3.15 형식 사용자·저장소 설정은 스키마 오류·미지 필드 없이 그대로 읽힌다', (t) => {
  const s = sandbox(t);
  put(s.user, V0315_USER);
  put(s.project, V0315_PROJECT);
  assert.deepEqual(checkSettings(V0315_USER), { errors: [], unknown: [] });
  assert.deepEqual(checkSettings(V0315_PROJECT), { errors: [], unknown: [] });
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    const at = (key) => m.resolveSetting(key, { root: ${JSON.stringify(s.repo)} });
    console.log(JSON.stringify([m.readIssueSettings({ persist: false }), m.readProjectSettings(${JSON.stringify(s.repo)}),
      at('merge.autoProceed'), at('issue.createMode'), at('merge.noCi')]));`);
  const [user, project, autoProceed, createMode, noCi] = JSON.parse(r.stdout || 'null') ?? [];
  assert.deepEqual([user, project], [V0315_USER, V0315_PROJECT], r.stderr);
  assert.deepEqual([autoProceed.value, createMode.value, noCi.value], [false, 'direct', true]);
  updateSettingsFile(s.user, { worktree: { decidedAt: 'u' } }, ...s.userLock);
  assert.deepEqual(json(s.user).provider, V0315_USER.provider);
});

test('0.3.15 의 legacy 경로(~/.issue-plugin)도 옮기지 않고 같은 우선순위로 읽힌다', (t) => {
  const s = sandbox(t);
  put(path.join(s.home, '.issue-plugin', 'settings.json'), V0315_USER);
  const r = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)}); console.log(JSON.stringify(m.resolveSetting('worktree.layout')));`);
  assert.deepEqual(JSON.parse(r.stdout || 'null'), { value: 'children', source: 'user', file: path.join(s.home, '.issue-plugin', 'settings.json') }, r.stderr);
  assert.equal(fs.existsSync(s.user), false);
});

function resolveIn(s, key, opts = {}) {
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(COMMON_URL)});
    try { console.log(JSON.stringify(m.resolveSetting(${JSON.stringify(key)}, { root: ${JSON.stringify(s.repo)}, ...${JSON.stringify(opts)} }))); }
    catch (e) { console.log(JSON.stringify({ error: e.code })); }`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('우선순위: 명시적 override → 저장소 설정 → 사용자 설정 → 기본값', (t) => {
  const s = sandbox(t);
  const pick = (opts) => { const v = resolveIn(s, 'git.provider', opts); return `${v.source}:${v.value}`; };
  assert.equal(pick(), 'default:auto');
  put(s.user, { git: { provider: 'auto' } });
  assert.equal(pick(), 'user:auto');
  put(s.project, { git: { provider: 'worktrunk' } });
  assert.equal(pick(), 'repo:worktrunk');
  assert.equal(pick({ override: 'native' }), 'override:native');
  assert.deepEqual(resolveIn(s, 'git.provider', { override: 'foo' }), { error: 'SETTINGS_INVALID' });
  put(s.project, { git: { provider: 'foo' } });
  assert.deepEqual(resolveIn(s, 'git.provider'), { error: 'SETTINGS_INVALID' });
});

const TRACKER_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-tracker.mjs')).href;
const DOCS_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-docs.mjs')).href;

/** 임시 HOME 에서 모듈 하나를 불러 expr 의 값을 JSON 으로 받는다. 던지면 { error: code, message }. */
function readerIn(s, moduleUrl, expr) {
  const r = nodeIn(s.env, `
    const m = await import(${JSON.stringify(moduleUrl)});
    const root = ${JSON.stringify(s.repo)};
    try { console.log(JSON.stringify(${expr})); }
    catch (e) { console.log(JSON.stringify({ error: e.code, message: e.message })); }`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('provider.type 은 저장소 설정을 먼저 보고, 허용되지 않는 provider.type 이면 다른 트래커로 가지 않고 멈춘다', (t) => {
  const s = sandbox(t);
  const config = () => readerIn(s, TRACKER_URL, 'm.resolveProviderConfig(undefined, { root })');
  assert.deepEqual(config(), { type: 'github', github: {}, jira: {} });
  put(s.user, { provider: { type: 'github', jira: { baseUrl: 'https://acme.atlassian.net', projectKey: 'ACME' } } });
  put(s.project, { provider: { type: 'jira', jira: { projectKey: 'OTHER' } } });
  assert.deepEqual(config(), { type: 'jira', github: {}, jira: { baseUrl: 'https://acme.atlassian.net', projectKey: 'ACME' } },
    '저장소의 일부 하위 설정이 사용자 접속 설정을 가리지 않는다');
  assert.equal(readerIn(s, TRACKER_URL, 'm.createTracker(root).provider'), 'jira');
  put(s.project, { provider: { type: 'jria' } });
  const bad = readerIn(s, TRACKER_URL, 'm.createTracker(root).provider');
  assert.equal(bad.error, 'SETTINGS_INVALID');
  assert.match(bad.message, /provider\.type: "jria"/);
});

test('docs.type 은 저장소 설정을 먼저 보고, 허용되지 않는 docs.type 이면 조용히 건너뛰지 않고 경고로 돌린다', (t) => {
  const s = sandbox(t);
  const publish = () => readerIn(s, DOCS_URL, "m.publishDocumentation({ root, key: '1', reportFile: '/nonexistent/report.md' })");
  assert.deepEqual(publish(), { ok: true, skipped: true, url: null });
  put(s.user, { docs: { type: 'none' } });
  put(s.project, { docs: { type: 'confluence' } });
  assert.match(publish().warning, /리포트 파일이 없다/);
  put(s.project, { docs: { type: 'confluense' } });
  const bad = publish();
  assert.equal(bad.ok, false);
  assert.match(bad.warning, /SETTINGS_INVALID.*docs\.type: "confluense"/);
});

test('worktree.layout 은 override → 저장소 → 사용자 순서로 읽고, 허용되지 않는 값이면 다시 묻도록 null 이다', (t) => {
  const s = sandbox(t);
  const layout = (opts = '{}') => readerIn(s, COMMON_URL, `m.getWorktreeLayout({ root, ...${opts} })`);
  assert.equal(layout(), null);
  put(s.user, { worktree: { layout: 'sibling' } });
  assert.equal(layout(), 'sibling');
  put(s.project, { worktree: { layout: 'children' } });
  assert.equal(layout(), 'children');
  assert.equal(layout("{ override: 'sibling' }"), 'sibling');
  put(s.project, { worktree: { layout: 'nested' } });
  assert.equal(layout(), null);
  const r = nodeIn(s.env, `const m = await import(${JSON.stringify(COMMON_URL)}); m.getWorktreeLayout({ root: ${JSON.stringify(s.repo)} });`);
  assert.ok(r.stderr.includes(`${s.project} — worktree.layout: "nested"`), r.stderr);
});

test('명시적 override 가 있으면 손상되거나 읽을 수 없는 설정 파일에 막히지 않는다', (t) => {
  const s = sandbox(t);
  put(s.user, '{ broken');
  fs.mkdirSync(s.project, { recursive: true });
  assert.deepEqual(resolveIn(s, 'worktree.layout', { override: 'sibling' }), { value: 'sibling', source: 'override' });
  assert.equal(readerIn(s, COMMON_URL, "m.getWorktreeLayout({ root, override: 'children' })"), 'children');
  assert.deepEqual(resolveIn(s, 'merge.autoProceed', { override: true }), { error: 'SETTINGS_POLICY_OVERRIDE' });
  assert.deepEqual(resolveIn(s, 'worktree.layout'), { error: 'SETTINGS_CORRUPT' });
});

test('docs 게시는 손상·읽을 수 없는 설정에서도 던지지 않고 경고로 돌린다', (t) => {
  const s = sandbox(t);
  const publish = () => readerIn(s, DOCS_URL, "m.publishDocumentation({ root, key: '1', reportFile: '/nonexistent/report.md' })");
  put(s.user, '{ broken');
  assert.match(publish().warning, /SETTINGS_CORRUPT/);
  fs.rmSync(s.user);
  fs.mkdirSync(s.project, { recursive: true });
  assert.match(publish().warning, /SETTINGS_UNREADABLE.*파일이 아니라 디렉터리다/);
});

test('저장소 설정의 접속 설정은 읽지 않는다고 경고하고, 사용자 접속 설정을 가리지 않는다', (t) => {
  const s = sandbox(t);
  put(s.user, { docs: { type: 'confluence', confluence: { baseUrl: 'https://acme.atlassian.net' } }, provider: { jira: { projectKey: 'ACME' } } });
  put(s.project, { docs: { confluence: { spaceKey: 'X' } }, provider: { jira: { projectKey: 'OTHER' } } });
  const docs = nodeIn(s.env, `const m = await import(${JSON.stringify(DOCS_URL)}); console.log(JSON.stringify(m.resolveDocsConfig(undefined, { root: ${JSON.stringify(s.repo)} })));`);
  assert.deepEqual(JSON.parse(docs.stdout), { type: 'confluence', confluence: { baseUrl: 'https://acme.atlassian.net' } }, docs.stderr);
  assert.match(docs.stderr, /docs\.confluence.*사용자 설정/);
  const tracker = nodeIn(s.env, `const m = await import(${JSON.stringify(TRACKER_URL)}); console.log(JSON.stringify(m.resolveProviderConfig(undefined, { root: ${JSON.stringify(s.repo)} }).jira));`);
  assert.deepEqual(JSON.parse(tracker.stdout), { projectKey: 'ACME' }, tracker.stderr);
  assert.match(tracker.stderr, /provider\.jira.*사용자 설정/);
});

test('승인 정책 키는 override 로 끌 수 없고, 저장소·사용자 중 한 곳이라도 안전한 값이면 그 값이다', (t) => {
  const s = sandbox(t);
  assert.equal(resolveIn(s, 'merge.autoProceed').value, true);
  put(s.user, { merge: { autoProceed: false } });
  assert.deepEqual(resolveIn(s, 'merge.autoProceed', { override: true }), { error: 'SETTINGS_POLICY_OVERRIDE' });
  assert.equal(resolveIn(s, 'merge.autoProceed', { override: false }).value, false);
  put(s.project, { merge: { autoProceed: true, noCi: true } });
  assert.deepEqual([resolveIn(s, 'merge.autoProceed').value, resolveIn(s, 'merge.autoProceed').source], [false, 'user']);
  assert.deepEqual(resolveIn(s, 'merge.noCi', { override: true }), { error: 'SETTINGS_POLICY_OVERRIDE' });
  put(s.user, { merge: { autoProceed: true } });
  assert.deepEqual([resolveIn(s, 'merge.autoProceed').value, resolveIn(s, 'merge.autoProceed').source], [true, 'repo']);
});

test('#351 저장소 설정은 정책 키를 켜지 못한다: git.worktrunk.hooksEnabled·autoSetup 의 true 는 사용자 설정에서만 받는다', (t) => {
  const s = sandbox(t);
  const pick = (key) => { const v = resolveIn(s, key); return `${v.source}:${v.value}`; };
  put(s.project, { git: { worktrunk: { hooksEnabled: true, autoSetup: true } } });
  assert.deepEqual([pick('git.worktrunk.hooksEnabled'), pick('git.worktrunk.autoSetup')], ['default:false', 'default:false']);
  put(s.user, { git: { worktrunk: { hooksEnabled: true, autoSetup: true } } });
  assert.deepEqual([pick('git.worktrunk.hooksEnabled'), pick('git.worktrunk.autoSetup')], ['user:true', 'user:true']);
  put(s.project, { git: { worktrunk: { hooksEnabled: false } } });
  assert.deepEqual([pick('git.worktrunk.hooksEnabled'), pick('git.worktrunk.autoSetup')], ['repo:false', 'user:true'], '저장소의 false 는 그대로 끈다');
  put(s.user, {});
  put(s.project, { merge: { noCi: true } });
  assert.equal(pick('merge.noCi'), 'repo:true', 'merge.noCi 는 저장소 설정이 정본이다');
});

test('#259 T50 쓰기 경로를 모두 거쳐도 merge.noCi·merge.autoProceed·issue.createMode·git.* 가 남는다', (t) => {
  const s = sandbox(t);
  const kept = {
    git: { provider: 'auto', worktrunk: { hooksEnabled: true, autoSetup: true }, defaultBaseBranch: 'main' },
    merge: { autoProceed: false, noCi: false },
    issue: { createMode: 'direct' },
  };
  put(s.user, kept);
  put(s.project, { ...kept, git: { ...kept.git, baseBranch: 'main', detectedAt: 'd' }, merge: { autoProceed: false } });
  const opts = { cwd: s.repo, env: s.env, encoding: 'utf8' };
  const ci = spawnSync(process.execPath, [cli('issue-merge', 'issue-merge.mjs'), 'ci', '--set', 'none'], opts);
  assert.equal(ci.status, 0, ci.stderr);
  const gh = spawnSync(process.execPath, [cli('gh-setup', 'gh-env.mjs'), 'detect', '--os', 'linux'], opts);
  assert.equal(gh.status, 0, gh.stderr);
  const r = nodeIn({ ...s.env }, `
    process.chdir(${JSON.stringify(s.repo)});
    const m = await import(${JSON.stringify(COMMON_URL)});
    m.setWorktreeLayout('children');
    m.setDefaultBaseBranch('main');
    m.writeIssueSettings({ merge: { resolverRunner: 'codex' } });
    m.writeProjectSettings(${JSON.stringify(s.repo)}, { git: { baseBranch: 'main' } });`);
  assert.equal(r.status, 0, r.stderr);

  const user = json(s.user);
  const { decidedAt, ...userGit } = user.git;
  assert.deepEqual(userGit, kept.git);
  assert.match(decidedAt, /^\d{4}-/, 'setDefaultBaseBranch 는 결정 시각만 더한다');
  assert.deepEqual(user.merge, { ...kept.merge, resolverRunner: 'codex' });
  assert.deepEqual(user.issue, kept.issue);
  assert.equal(user.worktree.layout, 'children');
  assert.ok(user.platform, 'gh-setup 의 키도 함께 남는다');
  const project = json(s.project);
  assert.deepEqual(project.git, { ...kept.git, baseBranch: 'main', detectedAt: 'd' });
  assert.deepEqual(project.merge, { autoProceed: false, noCi: true }, 'ci --set 은 merge.noCi 만 바꾼다');
  assert.deepEqual(project.issue, kept.issue);
});

test('#355 상위 키가 객체가 아니면 미설정이 아니라 SETTINGS_INVALID 다', (t) => {
  const s = sandbox(t);
  put(s.user, { worktree: 'sibling' });
  const r = nodeIn(s.env, `
    const { getWorktreeLayout, resolveSetting } = await import(${JSON.stringify(COMMON_URL)});
    console.log(JSON.stringify(getWorktreeLayout({ root: ${JSON.stringify(s.repo)} })));
    try { resolveSetting('worktree.layout', { root: ${JSON.stringify(s.repo)} }); } catch (e) { console.log(e.code); }
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), ['null', 'SETTINGS_INVALID']);
  assert.match(r.stderr, /! SETTINGS_INVALID: .*settings\.json — worktree\.layout: 상위 키 worktree 는 객체여야 한다/);
});

test('#355 설정 파일이 디렉터리·권한 없음이면 SETTINGS_UNREADABLE 로 멈추고 CLI 는 한 줄로 끝낸다', (t) => {
  const s = sandbox(t);
  fs.mkdirSync(s.user, { recursive: true });
  assert.throws(() => readSettingsFile(s.user), (e) => e instanceof SettingsError && e.code === 'SETTINGS_UNREADABLE' && /디렉터리다/.test(e.message));
  const r = nodeIn(s.env, `
    const { reportSettingsError, readSettingsFile } = await import(${JSON.stringify(SETTINGS_URL)});
    reportSettingsError(() => readSettingsFile(${JSON.stringify(s.user)}));
  `);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^✗ SETTINGS_UNREADABLE: .*settings\.json — 읽지 못했다: 파일이 아니라 디렉터리다\. — 그 디렉터리를 옮기거나 지운 뒤 다시 실행한다$/m);
  assert.doesNotMatch(r.stderr, /\n\s+at /, '스택을 내지 않는다');
});

test('#355 설정 폴더에 검색(x) 권한이 없으면 파일이 아니라 그 폴더의 권한 복원을 안내한다', {
  skip: (process.platform === 'win32' && 'POSIX 권한 필요') || (process.getuid?.() === 0 && 'root 는 권한 오류를 재현할 수 없다'),
}, (t) => {
  const s = sandbox(t);
  put(s.user, { worktree: { layout: 'sibling' } });
  const dir = path.dirname(s.user);
  fs.chmodSync(dir, 0o600);
  try {
    assertFolderGuidance(s, dir);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

function assertFolderGuidance(s, dir) {
  const expected = `SETTINGS_UNREADABLE: ${dir} — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${s.user} — 폴더 권한을 되돌린 뒤(chmod u+rwx ${dir}) 다시 실행한다`;
  assert.throws(() => readSettingsFile(s.user), (e) => e instanceof SettingsError && e.message === expected);
  const r = nodeIn(s.env, `
    const { reportSettingsError, readSettingsFile } = await import(${JSON.stringify(SETTINGS_URL)});
    reportSettingsError(() => readSettingsFile(${JSON.stringify(s.user)}));
  `);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `✗ ${expected}\n`);
  const recovery = nodeIn(s.env, `
    const { reconcileSettingsUpdate } = await import(${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'issue-recovery.mjs')).href)});
    const v = reconcileSettingsUpdate(${JSON.stringify(s.user)}, { worktree: { layout: 'sibling' } });
    console.log(JSON.stringify([v.classification, v.reasons, v.suggestedAction]));
  `);
  assert.equal(recovery.status, 0, recovery.stderr);
  assert.deepEqual(JSON.parse(recovery.stdout), ['unknown-state', [expected.replace(/ — 폴더 권한을 되돌린 뒤.*$/, '')], `폴더 권한을 되돌린 뒤(chmod u+rwx ${dir}) 다시 실행한다`]);
}

test('#355 CLI 진입점은 Journal·lock 경로 오류를 스택 없이 코드와 조치 한 줄로 끝낸다', (t) => {
  const s = sandbox(t);
  const lockUrl = pathToFileURL(path.join(import.meta.dirname, 'issue-lock.mjs')).href;
  const r = nodeIn(s.env, `
    const { reportSettingsError } = await import(${JSON.stringify(SETTINGS_URL)});
    const { LockError } = await import(${JSON.stringify(lockUrl)});
    reportSettingsError(() => { throw new LockError('LOCK_UNSAFE_PATH', { scope: 'global-user-settings', path: '/x/locks', reason: 'loop' }); });
  `);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.equal(r.stderr, '✗ LOCK_UNSAFE_PATH: global-user-settings (/x/locks): lock 경로가 링크 루프다 — 루프를 만드는 symlink 를 지운 뒤 다시 실행한다\n');
  const other = nodeIn(s.env, `
    const { reportSettingsError } = await import(${JSON.stringify(SETTINGS_URL)});
    reportSettingsError(() => { throw new TypeError('bug'); });
  `);
  assert.match(other.stderr, /TypeError: bug\n\s+at /, '모르는 예외는 그대로 던진다');
});

test('#355 저장소 설정의 접속 키 무시 경고는 한 프로세스에서 한 번만 낸다', (t) => {
  const s = sandbox(t);
  put(s.project, { provider: { github: { host: 'x' } } });
  const r = nodeIn(s.env, `
    const { warnRepoOnlyKeys } = await import(${JSON.stringify(COMMON_URL)});
    warnRepoOnlyKeys(${JSON.stringify(s.repo)}, 'provider', ['github', 'jira']);
    warnRepoOnlyKeys(${JSON.stringify(s.repo)}, 'provider', ['github', 'jira']);
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr.match(/provider\.github 는 읽지 않는다/g)?.length, 1, r.stderr);
  assert.match(r.stderr, /^! \S+settings\.json 의 provider\.github 는 읽지 않는다\. 접속 설정은 사용자 설정\(\S+\)에 둔다\.$/m);
  assert.doesNotMatch(r.stderr, /습니다|합니다/, 'CLI 출력 규칙: 해라체로 끝내고 합니다체를 섞지 않는다');
});

test('#355 저장소 git.baseBranch 가 문자열이 아니면 경고하고 그 값을 쓰거나 덮지 않는다', (t) => {
  const s = sandbox(t);
  spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: s.repo, env: s.env });
  for (const bad of [{ git: { baseBranch: 123 } }, { git: 'main' }]) {
    put(s.project, bad);
    const r = nodeIn(s.env, `
      process.chdir(${JSON.stringify(s.repo)});
      const { detectBase } = await import(${JSON.stringify(COMMON_URL)});
      console.log(JSON.stringify(detectBase(${JSON.stringify(s.repo)})));
    `);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout.trim()), 'main', '원격 ref 로 판별한다');
    assert.match(r.stderr, /! SETTINGS_INVALID: .*git(\.baseBranch)?: (string 이어야|객체여야) 한다 — /);
    assert.deepEqual(json(s.project), bad, '잘못 쓴 값을 판별 결과로 덮지 않는다');
  }
});

test('#355 M05 설정·Journal·lock 한 줄 오류는 모두 조치로 끝나고, 경고 뒤 계속하는 reader 의 오류에는 재실행 조치가 없다', async (t) => {
  const { JournalError } = await import('./issue-journal.mjs');
  const { LockError } = await import('./issue-lock.mjs');
  const { resolveSettingValue } = await import('./issue-settings.mjs');
  const { resolveSettingOrInvalid } = await import(COMMON_URL);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'm05-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const thrown = (fn) => {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('오류가 나지 않았다');
  };
  const { reportSettingsError } = await import('./issue-settings.mjs');
  const { continueError } = await import(COMMON_URL);
  const key = { scope: 'global-user-settings', path: path.join(dir, 'global-user-settings.lock') };
  const errors = [
    thrown(() => { fs.writeFileSync(file, '{"schemaVersion":-1}'); readSettingsFile(file); }),
    thrown(() => { fs.writeFileSync(file, '{"schemaVersion":99}'); updateSettingsFile(file, { terminals: ['bash'] }, []); }),
    thrown(() => { fs.writeFileSync(file, '{"schemaVersion":1}'); updateSettingsFile(file, { terminals: [`gh${'p'}_${'a'.repeat(24)}`] }, []); }),
    thrown(() => resolveSettingValue('worktree.layout', { override: 'bogus' })),
    thrown(() => resolveSettingValue('worktree.layout', { sources: [{ source: 'user', file, settings: { worktree: 'x' } }] })),
    thrown(() => resolveSettingValue('worktree.layout', { sources: [{ source: 'user', file, settings: { worktree: { layout: 'bogus' } } }] })),
    thrown(() => resolveSettingValue('git.worktrunk.hooksEnabled', { override: true })),
    thrown(() => { const a = path.join(dir, 'loop-a'); const b = path.join(dir, 'loop-b'); fs.symlinkSync(b, a); fs.symlinkSync(a, b); readSettingsFile(a); }),
    thrown(() => { fs.chmodSync(dir, 0o500); try { copySettingsIfAbsent(file, path.join(dir, 'migrated.json')); } finally { fs.chmodSync(dir, 0o700); } }),
    ...['JOURNAL_INVALID_TRANSITION', 'JOURNAL_NOT_FOUND', 'JOURNAL_CORRUPT', 'JOURNAL_UNSUPPORTED_SCHEMA'].map((code) => new JournalError(code, 'x')),
    ...['LOCK_TIMEOUT', 'LOCK_OWNER_UNKNOWN', 'LOCK_HELD_IN_PROCESS', 'LOCK_NOT_OWNER'].map((code) => new LockError(code, { ...key, owner: { pid: 1, host: 'h' } })),
    new LockError('LOCK_ORDER_VIOLATION', { ...key, heldScope: 'issue', heldId: '1' }),
    new LockError('LOCK_UNSAFE_PATH', { ...key, reason: 'symlink' }),
  ];
  const codes = new Set();
  // 메시지뿐 아니라 reportSettingsError 가 내는 실제 한 줄로 본다.
  const lines = errors.map((error) => {
    codes.add(error.code);
    const written = [];
    const { error: log } = console;
    const exit = process.exit;
    console.error = (line) => written.push(line);
    process.exit = () => { throw new Error('exit'); };
    try {
      reportSettingsError(() => { throw error; });
    } catch (e) { if (written.length === 0) throw e; } finally {
      console.error = log;
      process.exit = exit;
    }
    assert.equal(written.length, 1, error.code);
    return written[0];
  });
  for (const line of lines) {
    assert.match(line, /^✗ [A-Z_]+:/, line);
    assert.match(line, /(실행한다|지운다|업데이트한다|바꾼다|고친다|보고한다)\.?$/, line);
  }
  for (const code of ['SETTINGS_UNWRITABLE', 'SETTINGS_SYMLINK_LOOP', 'SETTINGS_SCHEMA_NEWER', 'SETTINGS_POLICY_OVERRIDE']) assert.ok(codes.has(code), code);

  const invalid = resolveSettingOrInvalid('worktree.layout', { settings: { worktree: { layout: 'bogus' } } });
  assert.equal(invalid.error.code, 'SETTINGS_INVALID');
  assert.doesNotMatch(invalid.error.message, /다시 실행한다/, invalid.error.message);
  assert.equal(continueError(invalid.error).message, invalid.error.message);
  assert.match(continueError(new JournalError('JOURNAL_CORRUPT', 'x')).message, /다시 실행한다/);
});


test('하네스는 설치 경로를 먼저 판별하고 모르면 agy 환경 변수를 확인한다', async () => {
  const { detectHarness } = await import('./issue-settings.mjs');
  assert.equal(detectHarness('/home/u/.gemini/config/plugins/x/skills/issue-start', {}), 'agy');
  assert.equal(detectHarness('/home/u/.codex/skills/issue-start', { ANTIGRAVITY_AGENT: '1' }), 'codex');
  assert.equal(detectHarness('/home/u/.claude/skills/issue-start', { ANTIGRAVITY_AGENT: '1' }), 'claude');
  assert.equal(detectHarness('/project/skills/issue-start', { ANTIGRAVITY_AGENT: '1' }), 'agy');
  assert.equal(detectHarness('/project/skills/issue-start', {}), null);
});

test('#620 release.commands·skills 는 보이는 문자열 배열만 받는다', () => {
  const problems = (release) => checkSettings({ release }).errors.map((e) => e.path);
  assert.deepEqual(problems({ commands: ['make deploy'], skills: ['/deploy x'] }), []);
  for (const bad of ['x', [1], [null], [''], ['  '], ['a\nb'], ['a\u202eb'], ['a\u200bb']]) {
    assert.deepEqual(problems({ commands: bad }), ['release.commands'], JSON.stringify(bad));
  }
});
