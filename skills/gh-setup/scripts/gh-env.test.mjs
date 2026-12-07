import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const DIR = import.meta.dirname;
const COMMON_URL = pathToFileURL(path.join(DIR, '..', '..', 'issue-start', 'scripts', 'issue-common.mjs')).href;
const ISSUE_KEYS = { worktree: { layout: 'sibling' }, provider: { type: 'github' }, merge: { autoProceed: false }, issue: { createMode: 'direct' } };
const PYTHON = ['python3', 'python'].find((cmd) => spawnSync(cmd, ['--version']).status === 0);
/** PATH 에 pwsh 가 없는 기계는 SAMSARA_TEST_PWSH 로 실행 파일 경로를 줄 수 있다. */
const PWSH = process.env.SAMSARA_TEST_PWSH
  || (spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0
    ? spawnSync('sh', ['-c', 'command -v pwsh'], { encoding: 'utf8' }).stdout.trim() : null);
const ROOT = process.getuid?.() === 0;

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gh-env-'));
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
  for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'ln', 'rm', 'date', 'sed', 'tr', 'head', 'dirname', 'chmod']) {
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

for (const [runtime, cmd] of [['node', [process.execPath, path.join(DIR, 'gh-env.mjs')]], ['python', PYTHON && [PYTHON, path.join(DIR, 'gh_env.py')]]]) {
  test(`${runtime}: 사용법 오류는 stdout 없이 exit 2 이고, 읽기 명령과 사용법 오류는 설정 파일을 만들지 않는다`, { skip: !cmd && 'python 없음' }, (t) => {
    const s = sandbox(t);
    const stub = (name, body) => {
      const bin = path.join(s.dir, name);
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return { ...s.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    };
    const missing = stub('gh-missing', 'exit 1');
    const installed = stub('gh-installed', 'case "$1" in --version) echo "gh version 2.0.0";; extension) echo "sudosubin/gh-attach";; esac; exit 0');
    const gh = (...args) => spawnSync(cmd[0], [...cmd.slice(1), ...args], { env: missing, encoding: 'utf8' });
    const ghInstalled = (...args) => spawnSync(cmd[0], [...cmd.slice(1), ...args], { env: installed, encoding: 'utf8' });
    for (const args of [['config', 'set'], ['config', 'set', 'terminals', ',']]) {
      const r = gh(...args);
      assert.equal(r.status, 2, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
      assert.match(r.stderr, /^✗ /, args.join(' '));
    }
    const nokey = gh('config', 'get', 'nokey');
    assert.equal(nokey.status, 0);
    assert.match(nokey.stdout, /^null\n/);
    for (const args of [['plan'], ['config', 'get'], ['install', '--dry-run'], ['install', '--os', 'windows', '--dry-run']]) {
      assert.equal(gh(...args).status, 0, args.join(' '));
    }
    const dryInstalled = ghInstalled('install', '--dry-run');
    assert.equal(dryInstalled.status, 0, dryInstalled.stderr);
    assert.match(dryInstalled.stdout, /이미 설치되어 있다/);
    assert.equal(fs.existsSync(s.file), false, '읽기 명령과 dry-run 은 설정 파일을 만들지 않는다');
    for (const [args, run] of [[['detect'], gh], [['status'], gh], [['install', '--os', 'windows'], gh], [['install'], ghInstalled], [['login'], gh], [['login'], ghInstalled], [['config', 'set', 'terminals', 'bash'], gh]]) {
      fs.rmSync(s.file, { force: true });
      assert.equal(run(...args).status, 0, args.join(' '));
      assert.equal(fs.existsSync(s.file), true, `${args.join(' ')} 는 설정을 저장한다`);
    }
    assert.deepEqual(json(s.file).terminals, ['bash']);
  });
}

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
  const env = { HOME: s.home, PATH: bin, SHELL: '/bin/zsh' };
  const original = JSON.stringify(ISSUE_KEYS);
  fs.writeFileSync(s.file, original);
  const kept = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env, encoding: 'utf8' });
  assert.equal(kept.status, 0, kept.stderr);
  assert.match(kept.stdout, /^RUNTIME=sh$/m);
  assert.match(kept.stdout, /^TERMINAL=zsh$/m);
  assert.equal(fs.readFileSync(s.file, 'utf8'), original);

  fs.rmSync(s.file);
  const created = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'status'], { env, encoding: 'utf8' });
  assert.equal(created.status, 0, created.stderr);
  assert.equal(json(s.file).runtime, 'sh');
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);
});

/* ------------------------------------------------------------------ #302 */

const SETTINGS_URL = pathToFileURL(path.join(DIR, 'issue-settings.mjs')).href;

test('gh_env.py 는 설정 lock 을 기다렸다가 다시 읽어, 그사이 node 가 쓴 키를 지우지 않는다', { skip: !PYTHON && 'python 없음' }, async (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const marker = path.join(s.dir, 'locked');
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    const { updateSettingsFile } = await import(${JSON.stringify(SETTINGS_URL)});
    updateSettingsFile(${JSON.stringify(s.file)}, (current) => {
      fs.writeFileSync(${JSON.stringify(marker)}, '');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      return { ...current, merge: { autoProceed: true } };
    }, [{ scope: 'global-user-settings' }]);`], { env: s.env, stdio: ['ignore', 'ignore', 'inherit'] });
  const holderExit = new Promise((resolve) => holder.on('exit', resolve));
  while (!fs.existsSync(marker)) await new Promise((resolve) => setTimeout(resolve, 20));

  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(await holderExit, 0);
  const after = json(s.file);
  assert.equal(after.merge.autoProceed, true);
  assert.equal(after.runtime, 'python');
  assert.deepEqual(after.worktree, ISSUE_KEYS.worktree);
});

test('gh_env.py 는 죽은 프로세스가 남긴 설정 lock 을 회수하고 쓴다', { skip: (!PYTHON && 'python 없음') || (process.platform !== 'linux' && '소유자 판정은 Linux 만') }, (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ version: 2, scope: 'global-user-settings', id: null, pid: Number(dead), thread: 0, host: os.hostname(), startToken: 'gone', token: 'dead-owner' }));
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(s.file).runtime, 'python');
  assert.equal(fs.existsSync(lock), false);
});

function lockRecord(token, extra = {}) {
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  return JSON.stringify({ version: 2, scope: 'global-user-settings', id: null, pid: Number(dead), thread: 0, host: os.hostname(), startToken: 'gone', token, brief: true, ...extra });
}

test('gh_env.py 는 회수 도중 죽은 프로세스가 남긴 claim 도 회수하고 바로 쓴다', { skip: (!PYTHON && 'python 없음') || (process.platform !== 'linux' && '소유자 판정은 Linux 만') }, (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, lockRecord('dead-owner'));
  fs.writeFileSync(`${lock}.reclaim-dead-owner`, lockRecord('dead-claimant'));
  const started = Date.now();
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8', timeout: 9000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started}ms`);
  assert.equal(json(s.file).runtime, 'python');
  assert.deepEqual(fs.readdirSync(path.dirname(lock)), []);
});

test('gh_env.py 는 lock 을 잡은 뒤 죽은 회수자의 claim 과 죽은 대기자의 .tmp 를 치운다', { skip: (!PYTHON && 'python 없음') || (process.platform !== 'linux' && '소유자 판정은 Linux 만') }, (t) => {
  const s = sandbox(t);
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(`${lock}.reclaim-gone-owner`, lockRecord('dead-claimant'));
  fs.writeFileSync(`${lock}.dead-waiter.tmp`, lockRecord('dead-waiter'));
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8', timeout: 9000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.dirname(lock)), []);
});

test('gh_env.py 는 확인할 수 없는 회수자의 claim 이 막으면 그 claim 경로를 알리고 지우지 않는다', { skip: (!PYTHON && 'python 없음') || (process.platform !== 'linux' && '소유자 판정은 Linux 만') }, (t) => {
  const s = sandbox(t);
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  const claim = `${lock}.reclaim-dead-owner`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, lockRecord('dead-owner'));
  fs.writeFileSync(claim, lockRecord('elsewhere', { host: 'another-machine.invalid' }));
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(lock, old, old);
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8', timeout: 9000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LOCK_OWNER_UNKNOWN/);
  assert.ok(r.stderr.includes(`${claim} 를 지우고`), r.stderr);
  assert.ok(fs.existsSync(lock) && fs.existsSync(claim));
});

test('Node 와 Python 은 비 Linux 에서 서로 남긴 brief 설정 lock 을 회수한다', {
  skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && 'POSIX 소유자 판정 필요'),
}, (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  const node = (body) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const { updateSettingsFile } = await import(${JSON.stringify(SETTINGS_URL)});
    updateSettingsFile(${JSON.stringify(s.file)}, ${body}, [{ scope: 'global-user-settings' }]);
  `], { env: s.env, encoding: 'utf8', timeout: 5000 });
  const python = (body) => spawnSync(PYTHON, ['-B', '-c', `
import os, sys
import gh_env
sys.platform = "darwin"
${body}
gh_env.write_settings({"runtime": "python"})
`], { cwd: DIR, env: s.env, encoding: 'utf8', timeout: 5000 });

  const stoppedNode = node('() => process.kill(process.pid, "SIGKILL")');
  assert.equal(stoppedNode.signal, 'SIGKILL', stoppedNode.stderr || String(stoppedNode.error));
  assert.equal(json(lock).brief, true);
  const nextPython = python('');
  assert.equal(nextPython.status, 0, nextPython.stderr || String(nextPython.error));
  assert.equal(json(s.file).runtime, 'python');
  assert.equal(fs.existsSync(lock), false);

  const stoppedPython = python('gh_env._write_atomic = lambda *args: os._exit(0)');
  assert.equal(stoppedPython.status, 0, stoppedPython.stderr);
  assert.equal(json(lock).brief, true);
  const nextNode = node('{ runtime: "node" }');
  assert.equal(nextNode.status, 0, nextNode.stderr || String(nextNode.error));
  assert.equal(json(s.file).runtime, 'node');
  assert.deepEqual(issueKeysOf(json(s.file)), ISSUE_KEYS);
  assert.equal(fs.existsSync(lock), false);
});

test('gh_env.py 와 gh-env.mjs 는 오래된 설정 lock 의 소유자를 확인할 수 없으면 같은 한 줄로 경로와 조치를 알리고 파일들을 보존한다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const settings = JSON.stringify(ISSUE_KEYS);
  fs.writeFileSync(s.file, settings);
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const unknown = JSON.stringify({ version: 2, pid: 1, host: 'another-machine.invalid', token: 'unknown-owner', brief: true });
  fs.writeFileSync(lock, unknown);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);

  const expected = `✗ LOCK_OWNER_UNKNOWN: global-user-settings (${lock}) — 소유자(pid 1 @ another-machine.invalid)를 확인할 수 없어 회수하지 않았다. 그 프로세스가 끝났다면 ${lock} 를 지우고 다시 실행한다.`;
  for (const command of [[PYTHON, path.join(DIR, 'gh_env.py')], [process.execPath, path.join(DIR, 'gh-env.mjs')]]) {
    const r = spawnSync(command[0], [command[1], 'config', 'set', 'terminals', 'bash'], { env: s.env, encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 1, r.stderr || String(r.error));
    assert.equal(r.stderr.split('\n').find((line) => line.startsWith('✗')), expected, command[1]);
    assert.equal(fs.readFileSync(lock, 'utf8'), unknown);
    assert.equal(fs.readFileSync(s.file, 'utf8'), settings);
  }
});

test('gh_env.py 는 이 플러그인보다 새 schemaVersion 설정을 덮지 않는다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const newer = JSON.stringify({ ...ISSUE_KEYS, schemaVersion: 2 });
  fs.writeFileSync(s.file, newer);
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SETTINGS_SCHEMA_NEWER/);
  assert.equal(fs.readFileSync(s.file, 'utf8'), newer);
});

/** mkdir 를 감싸, 폴백이 "없음" 을 확인한 뒤 쓰기 전에 다른 프로세스가 설정을 만든 상황을 만든다. */
function racingMkdir(bin, file, content) {
  const real = fs.readlinkSync(path.join(bin, 'mkdir'));
  fs.rmSync(path.join(bin, 'mkdir'));
  fs.writeFileSync(path.join(bin, 'mkdir'), `#!${fs.readlinkSync(path.join(bin, 'sh'))}\n"${real}" "$@"\n[ -f "${file}" ] || cat > "${file}" <<'EOF'\n${content}\nEOF\n`);
  fs.chmodSync(path.join(bin, 'mkdir'), 0o755);
}

test('gh-env.sh 폴백은 "없음" 확인 뒤 다른 프로세스가 만든 설정을 덮지 않는다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  const bin = fallbackPath(s.dir);
  const theirs = JSON.stringify(ISSUE_KEYS);
  racingMkdir(bin, s.file, theirs);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(s.file, 'utf8').trim(), theirs);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);
});

test('gh-env.sh 폴백의 legacy 이관도 그사이 생긴 설정을 덮지 않는다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  const legacy = path.join(s.home, '.issue-plugin', 'settings.json');
  fs.mkdirSync(path.dirname(legacy));
  fs.writeFileSync(legacy, JSON.stringify({ runtime: 'legacy' }));
  const bin = fallbackPath(s.dir);
  const theirs = JSON.stringify(ISSUE_KEYS);
  racingMkdir(bin, s.file, theirs);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(s.file, 'utf8').trim(), theirs);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);
});

test('gh-env.sh 폴백의 legacy 이관은 설정이 없으면 그대로 옮긴다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  const legacy = path.join(s.home, '.issue-plugin', 'settings.json');
  fs.mkdirSync(path.dirname(legacy));
  fs.writeFileSync(legacy, JSON.stringify(ISSUE_KEYS));
  const bin = fallbackPath(s.dir);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(s.file, 'utf8'), JSON.stringify(ISSUE_KEYS));
});

test('gh_env.py 는 설정 파일 링크 루프를 빈 설정으로 덮지 않고 SETTINGS_SYMLINK_LOOP 로 멈춘다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '심볼릭 링크 권한 필요') }, (t) => {
  const s = sandbox(t);
  fs.symlinkSync('b.json', s.file);
  fs.symlinkSync('settings.json', path.join(path.dirname(s.file), 'b.json'));
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(`SETTINGS_SYMLINK_LOOP: ${s.file} — `), r.stderr);
  assert.equal(fs.readlinkSync(s.file), 'b.json');
});

test('gh_env.py 는 설정 폴더가 링크 루프이고 구 설정이 있어도 이관 전에 SETTINGS_SYMLINK_LOOP 로 멈춘다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '심볼릭 링크 권한 필요') }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  fs.symlinkSync(path.join(s.dir, 'loop-b'), path.join(s.dir, 'loop-a'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), path.join(s.dir, 'loop-b'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), path.dirname(s.file));
  const legacy = path.join(s.home, '.issue-plugin', 'settings.json');
  fs.mkdirSync(path.dirname(legacy));
  fs.writeFileSync(legacy, JSON.stringify({ runtime: 'legacy' }));
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(`SETTINGS_SYMLINK_LOOP: ${s.file} — `), r.stderr);
  assert.doesNotMatch(r.stderr, /Traceback/);
});

test('#312 gh_env.py 는 설정 lock 폴더가 링크 루프면 스택 트레이스 없이 경로와 조치를 한 줄로 알린다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '심볼릭 링크 권한 필요') }, (t) => {
  const s = sandbox(t);
  fs.writeFileSync(s.file, JSON.stringify(ISSUE_KEYS));
  const locks = path.join(s.home, '.issue', 'locks');
  fs.symlinkSync(path.join(s.dir, 'loop-b'), path.join(s.dir, 'loop-a'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), path.join(s.dir, 'loop-b'));
  fs.symlinkSync(path.join(s.dir, 'loop-a'), locks);
  const before = fs.readFileSync(s.file, 'utf8');
  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'config', 'set', 'terminals', 'kitty'], { env: s.env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /Traceback/);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.ok(r.stderr.startsWith(`✗ LOCK_UNSAFE_PATH: global-user-settings (${locks}): lock 경로가 링크 루프다 — `), r.stderr);
  assert.equal(fs.readFileSync(s.file, 'utf8'), before);
});

test('gh-env.sh 폴백은 설정 파일을 만들지 못한 실패를 "이미 있음" 으로 알리지 않는다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  const bin = fallbackPath(s.dir);
  fs.rmSync(path.join(bin, 'ln'));
  fs.writeFileSync(path.join(bin, 'ln'), `#!${fs.readlinkSync(path.join(bin, 'sh'))}\necho "ln: failed to create hard link: Operation not permitted" >&2\nexit 1\n`);
  fs.chmodSync(path.join(bin, 'ln'), 0o755);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`! 설정 파일을 만들지 못했다: ${s.file} (ln: failed to create hard link: Operation not permitted)`), r.stdout);
  assert.doesNotMatch(r.stdout, /병합할 수 없다/);
  assert.equal(fs.existsSync(s.file), false);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((name) => name.endsWith('.tmp')), []);
});

test('gh-env.sh 폴백의 legacy 이관이 실패하면 사유를 알린다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  fs.rmSync(path.dirname(s.file), { recursive: true });
  const legacy = path.join(s.home, '.issue-plugin', 'settings.json');
  fs.mkdirSync(path.dirname(legacy));
  fs.writeFileSync(legacy, JSON.stringify({ runtime: 'legacy' }));
  const bin = fallbackPath(s.dir);
  fs.rmSync(path.join(bin, 'ln'));
  fs.writeFileSync(path.join(bin, 'ln'), `#!${fs.readlinkSync(path.join(bin, 'sh'))}\necho "ln: Operation not permitted" >&2\nexit 1\n`);
  fs.chmodSync(path.join(bin, 'ln'), 0o755);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stderr.includes(`에서 ${s.file} 로 옮기지 못했다: ln: Operation not permitted`), r.stderr);
});

test('gh-env.ps1 폴백은 설정 폴더 권한 때문에 파일을 만들지 못하면 "이미 있음" 이 아니라 실패 사유를 알린다', {
  skip: (!PWSH && 'pwsh 없음') || (ROOT && 'root 는 읽기 전용 폴더를 재현할 수 없다')
    || (process.platform === 'win32' && 'Windows pwsh 는 HOME 대신 USERPROFILE 을 써서 실제 사용자 설정을 건드린다'),
}, (t) => {
  const s = sandbox(t);
  const dir = path.dirname(s.file);
  fs.chmodSync(dir, 0o555);
  const r = spawnSync(PWSH, ['-NoProfile', '-File', path.join(DIR, 'gh-env.ps1'), 'detect'], {
    env: { HOME: s.home, PATH: path.dirname(PWSH), DOTNET_CLI_TELEMETRY_OPTOUT: '1' }, encoding: 'utf8', timeout: 60_000,
  });
  fs.chmodSync(dir, 0o755);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`! 설정 파일을 만들지 못했다: ${s.file} (`), r.stdout);
  assert.match(r.stdout, /만들지 못했다: .*\(.*denied/i);
  assert.doesNotMatch(r.stdout, /병합할 수 없다|Could not find file/);
  assert.equal(fs.existsSync(s.file), false);
});

test('gh_env.py 가 쥔 설정 lock 을 node 는 살아 있는 소유자로 보고 기다린다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '소유자 판정 불가') }, (t) => {
  const s = sandbox(t);
  const probe = `const { withLocks } = await import(${JSON.stringify(pathToFileURL(path.join(DIR, 'issue-lock.mjs')).href)});
try { withLocks([{ scope: 'global-user-settings' }], () => {}, { timeoutMs: 300 }); console.log('acquired'); } catch (e) { console.log(e.code, e.ownerState); }`;
  const r = spawnSync(PYTHON, ['-c', `
import subprocess, sys
sys.argv = ["gh_env.py"]
import gh_env
with gh_env.settings_lock():
    print(subprocess.run([${JSON.stringify(process.execPath)}, "--input-type=module", "-e", ${JSON.stringify(probe)}], capture_output=True, text=True).stdout.strip())
`], { cwd: DIR, env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'LOCK_TIMEOUT alive');
  assert.equal(fs.existsSync(path.join(s.home, '.issue', 'locks', 'global-user-settings.lock')), false);
});

test('LOCK_TIMEOUT 은 node·python 이 같은 한 줄로 쥔 프로세스와 조치를 알린다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '소유자 판정 불가') }, (t) => {
  const s = sandbox(t);
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  const probe = `const { withLocks } = await import(${JSON.stringify(pathToFileURL(path.join(DIR, 'issue-lock.mjs')).href)});
const { reportSettingsError } = await import(${JSON.stringify(SETTINGS_URL)});
reportSettingsError(() => withLocks([{ scope: 'global-user-settings' }], () => {}, { timeoutMs: 300, brief: true }));`;
  const waiter = 'import sys\nsys.argv = ["gh_env.py"]\nimport gh_env\ngh_env.LOCK_TIMEOUT_S = 0.3\nwith gh_env.settings_lock(brief=True):\n    pass';
  const r = spawnSync(PYTHON, ['-c', `
import json, os, socket, subprocess, sys
sys.argv = ["gh_env.py"]
import gh_env
with gh_env.settings_lock():
    node = subprocess.run([${JSON.stringify(process.execPath)}, "--input-type=module", "-e", ${JSON.stringify(probe)}], capture_output=True, text=True)
    py = subprocess.run([sys.executable, "-c", ${JSON.stringify(waiter)}], capture_output=True, text=True)
print(json.dumps({"pid": os.getpid(), "host": socket.gethostname(), "node": [node.returncode, node.stderr], "py": [py.returncode, py.stderr]}))
`], { cwd: DIR, env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const expected = `✗ LOCK_TIMEOUT: global-user-settings (${lock}) — 다른 프로세스(pid ${out.pid} @ ${out.host})가 이 lock 을 쥐고 있어 기다리다 멈췄다. 그 작업이 끝난 뒤 다시 실행한다.\n`;
  assert.deepEqual(out.node, [1, expected]);
  assert.deepEqual(out.py, [1, expected]);
});

test('gh_env.py 는 쥔 동안 lock 파일이 지워져도 놓을 때 예외 없이 끝난다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const r = spawnSync(PYTHON, ['-c', `
import sys
sys.argv = ["gh_env.py"]
import gh_env
with gh_env.settings_lock():
    gh_env.LOCK_PATH.unlink()
print("released")
`], { cwd: DIR, env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'released');
});

test('#356 gh-env.ps1 폴백은 node 와 같은 os·family 판정 표를 쓰고, 설정을 만들거나 옮길 때 0700/0600 을 건다', () => {
  const ps1 = fs.readFileSync(path.join(DIR, 'gh-env.ps1'), 'utf8');
  const mjs = fs.readFileSync(path.join(DIR, 'gh-env.mjs'), 'utf8');
  const families = [...mjs.matchAll(/\/\\b\(?([a-z|]+)\)?\\b\/\.test\(all\)\) return '([a-z]+)'/g)].map((m) => [m[1], m[2]]);
  assert.equal(families.length, 5, 'normalizeFamily 의 판정 줄을 찾지 못했다');
  for (const [pattern, family] of families) {
    assert.ok(ps1.includes(`'\\b${pattern.includes('|') ? `(${pattern})` : pattern}\\b') { '${family}' }`), `ps1 에 ${family} 판정(${pattern})이 없다`);
  }
  assert.match(ps1, /if \(\$IsMacOS\) \{ \$OsName = 'macos'/);
  assert.match(ps1, /elseif \(\$IsLinux\)/);
  assert.match(ps1, /'wsl' \} else \{ 'linux' \}/);
  assert.doesNotMatch(ps1, /family = 'windows'/, 'family 를 windows 로 고정하지 않는다');

  const body = ps1.replace(/^\s*#.*$/gm, '');
  assert.equal((body.match(/New-Item -ItemType Directory/g) ?? []).length, 1, '설정 폴더는 New-SettingsDir 한 곳에서만 만든다');
  assert.match(body, /New-Item -ItemType Directory -Force -Path \$SettingsDir \| Out-Null\s+Set-OwnerOnly \$SettingsDir '700'/);
  assert.match(body, /Copy-Item -Path \$LegacySettingsPath -Destination \$tmpPath -ErrorAction Stop\s+Set-OwnerOnly \$tmpPath '600'\s+\$moved = Move-IfAbsent \$tmpPath/,
    '구 경로에서 옮겨 온 설정도 옮기기 전에 0600');
  assert.match(body, /Set-Content -Path \$tmpPath[^\n]*\n\s+Set-OwnerOnly \$tmpPath '600'\s+\$moved = Move-IfAbsent \$tmpPath/, '새로 쓰는 설정은 옮기기 전에 0600');
  assert.equal((body.match(/Move-IfAbsent \$tmpPath/g) ?? []).length, 2, '설정 파일을 만드는 경로는 두 곳뿐이다');
});

test('#356 gh-env.ps1 폴백은 node 경로와 같은 platform 을 기록하고, 새로 만들거나 구 경로에서 옮긴 설정을 0700/0600 으로 둔다', {
  skip: (!PWSH && 'pwsh 없음 (SAMSARA_TEST_PWSH 로 경로를 줄 수 있다)') || (process.platform === 'win32' && 'POSIX 권한 비교'),
}, (t) => {
  const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
  const nodeSide = sandbox(t);
  fs.rmSync(path.dirname(nodeSide.file), { recursive: true });
  const n = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), 'detect'], { env: nodeSide.env, encoding: 'utf8' });
  assert.equal(n.status, 0, n.stderr);

  for (const legacy of [false, true]) {
    const s = sandbox(t);
    fs.rmSync(path.dirname(s.file), { recursive: true });
    if (legacy) {
      fs.mkdirSync(path.join(s.home, '.issue-plugin'));
      fs.writeFileSync(path.join(s.home, '.issue-plugin', 'settings.json'), `${JSON.stringify({ ...json(nodeSide.file), ...ISSUE_KEYS })}\n`, { mode: 0o644 });
    }
    // pwsh 가 node·python 과 같은 폴더에 있으면 ps1 이 그쪽으로 넘어가므로 pwsh 링크만 든 PATH 를 준다.
    const bin = path.join(s.dir, 'pwsh-only');
    fs.mkdirSync(bin);
    fs.symlinkSync(PWSH, path.join(bin, 'pwsh'));
    const r = spawnSync(path.join(bin, 'pwsh'), ['-NoProfile', '-File', path.join(DIR, 'gh-env.ps1'), 'detect'], {
      env: { HOME: s.home, PATH: bin, DOTNET_CLI_TELEMETRY_OPTOUT: '1' }, encoding: 'utf8', timeout: 60_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^RUNTIME=ps1$/m, '폴백을 탔다');
    assert.equal(mode(path.dirname(s.file)), '700', `legacy=${legacy}`);
    assert.equal(mode(s.file), '600', `legacy=${legacy}`);
    if (legacy) assert.deepEqual(issueKeysOf(json(s.file)), ISSUE_KEYS);
    else assert.deepEqual(json(s.file).platform, json(nodeSide.file).platform);
  }
});

test('#356 gh-env.sh 폴백은 모르는 명령을 ✗ 한 줄과 exit 2 로 거부한다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  const bin = fallbackPath(s.dir);
  const r = spawnSync(path.join(bin, 'sh'), [path.join(DIR, 'gh-env.sh'), 'bogus'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /^✗ 알 수 없는 명령: bogus /);
  assert.equal(r.stdout, '');
});

test('#356 node·python·sh 폴백은 umask 와 무관하게 새 ~/.issue 를 0700, 새로 쓰거나 옛 위치에서 옮긴 설정을 0600 으로 둔다', { skip: process.platform === 'win32' && 'POSIX 권한 비교' }, (t) => {
  const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
  const impls = { node: [process.execPath, path.join(DIR, 'gh-env.mjs')], sh: ['sh', path.join(DIR, 'gh-env.sh')] };
  if (PYTHON) impls.python = [PYTHON, '-I', path.join(DIR, 'gh_env.py')];
  for (const umask of ['000', '002', '022', '077']) {
    for (const [name, argv] of Object.entries(impls)) {
      for (const legacy of [false, true]) {
        const s = sandbox(t);
        fs.rmSync(path.dirname(s.file), { recursive: true });
        if (legacy) {
          fs.mkdirSync(path.join(s.home, '.issue-plugin'));
          fs.writeFileSync(path.join(s.home, '.issue-plugin', 'settings.json'), JSON.stringify(ISSUE_KEYS), { mode: 0o644 });
        }
        const env = name === 'sh' ? { HOME: s.home, PATH: fallbackPath(s.dir) } : s.env;
        const r = spawnSync('/bin/sh', ['-c', `umask ${umask} && exec "$@"`, 'sh', ...argv, 'detect'], { env, encoding: 'utf8' });
        const label = `${name} umask=${umask} legacy=${legacy}`;
        assert.equal(r.status, 0, `${label}: ${r.stderr}`);
        assert.equal(mode(path.dirname(s.file)), '700', label);
        assert.equal(mode(s.file), '600', label);
        if (legacy) assert.deepEqual(issueKeysOf(json(s.file)), ISSUE_KEYS, label);
      }
    }
  }
});

test('#356·#397 platform 이 없거나 객체가 아닌 설정에서 gh_env.py plan·status 는 node 와 같이 감지한 arch 로 계획한다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const run = (argv, ...args) => spawnSync(argv[0], [...argv.slice(1), ...args], { env: s.env, encoding: 'utf8' });
  const nodeCli = [process.execPath, path.join(DIR, 'gh-env.mjs')];
  const pyCli = [PYTHON, '-I', path.join(DIR, 'gh_env.py')];
  const platforms = [null, 'x', 5, true, ['x'], [], {}].map((platform) => ({ schemaVersion: 1, platform }));
  for (const settings of [{ schemaVersion: 1, terminals: ['bash'] }, ...platforms]) {
    const label = JSON.stringify(settings);
    fs.writeFileSync(s.file, label);
    const node = run(nodeCli, 'plan', '--os', 'macos');
    const py = run(pyCli, 'plan', '--os', 'macos');
    assert.equal(node.status, 0, `${label} node: ${node.stderr}`);
    assert.equal(py.status, 0, `${label} python: ${py.stderr}`);
    assert.doesNotMatch(py.stderr, /Traceback/, label);
    assert.match(node.stdout, /^ {2}대상: macos \/ (arm64|x64) \//m);
    assert.equal(py.stdout.match(/대상: .*/)?.[0], node.stdout.match(/대상: .*/)?.[0], label);
    const status = run(pyCli, 'status');
    assert.equal(status.status, run(nodeCli, 'status').status, `${label} status: ${status.stderr}`);
    assert.doesNotMatch(status.stderr, /Traceback/, label);
  }
});

test('#398 gh·downloaders·terminals·packageManagers 가 기대 타입이 아니면 node·python 이 기본값으로 읽어 plan·detect·status 결과가 같다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const nodeCli = [process.execPath, path.join(DIR, 'gh-env.mjs')];
  const pyCli = [PYTHON, '-I', path.join(DIR, 'gh_env.py')];
  const run = (argv, settings, args) => {
    fs.writeFileSync(s.file, settings);
    return spawnSync(argv[0], [...argv.slice(1), ...args], { env: s.env, encoding: 'utf8' });
  };
  const target = (r) => r.stdout.match(/대상: .*/)?.[0];
  for (const key of ['gh', 'downloaders', 'terminals', 'packageManagers']) {
    for (const value of ['x', 5, true, ['x'], [], null, {}, [5], [null], [true], [{}]]) {
      const settings = JSON.stringify({ schemaVersion: 1, [key]: value });
      for (const args of [['plan'], ['plan', '--os', 'macos'], ['detect'], ['status']]) {
        const label = `${settings} ${args.join(' ')}`;
        const node = run(nodeCli, settings, args);
        const py = run(pyCli, settings, args);
        assert.equal(node.status, 0, `${label} node: ${node.stderr}`);
        assert.equal(py.status, 0, `${label} python: ${py.stderr}`);
        assert.doesNotMatch(py.stderr, /Traceback/, label);
        assert.equal(target(py), target(node), label);
        for (const name of ['TERMINAL', 'DOWNLOADER']) {
          const line = (r) => r.stdout.match(new RegExp(`^${name}=.*$`, 'm'))?.[0];
          assert.equal(line(py), line(node), `${label} ${name}`);
        }
        if (args[0] === 'plan' && key === 'downloaders' && !Array.isArray(value)) assert.match(target(node), /다운로더 curl$/, label);
      }
    }
  }
});

test('#413 숫자 목록 원소는 plan·detect·status에서 Node와 Python 출력이 같다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const nodeCli = [process.execPath, path.join(DIR, 'gh-env.mjs')];
  const pyCli = [PYTHON, '-I', path.join(DIR, 'gh_env.py')];
  const values = ['1.0', '-0.0', '1e-7', '1e-6', '1e20', '1e21', '1.25e-8', '9007199254740993'];
  for (const value of values) {
    for (const args of [['plan', '--os', 'macos'], ['detect'], ['status']]) {
      const run = (argv) => {
        fs.writeFileSync(s.file, `{"schemaVersion":1,"downloaders":[${value}]}`);
        return spawnSync(argv[0], [...argv.slice(1), ...args], { env: s.env, encoding: 'utf8' });
      };
      const node = run(nodeCli);
      const py = run(pyCli);
      const lines = (result) => result.stdout.split('\n').filter((line) => /대상:|다운로더   :|^DOWNLOADER=/.test(line));
      assert.equal(node.status, 0, node.stderr);
      assert.equal(py.status, 0, py.stderr);
      assert.deepEqual(lines(py), lines(node), `${value} ${args.join(' ')}`);
    }
  }
});

test('#355 사용자 설정 lock 폴더가 링크 루프면 gh-env.mjs config set 이 스택 없이 LOCK_UNSAFE_PATH 한 줄로 끝난다', { skip: process.platform === 'win32' && 'POSIX 전용' }, (t) => {
  const s = sandbox(t);
  const locks = path.join(s.home, '.issue', 'locks');
  fs.symlinkSync(locks, locks);
  const r = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), 'config', 'set', 'terminals', 'ghostty'], { env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^✗ LOCK_UNSAFE_PATH: global-user-settings .*: lock 경로가 링크 루프다 — \S/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});

test('#355 ~/.issue 가 파일·대상 없는 symlink 거나 ~/.issue·lock 폴더 권한이 없으면 gh-env.mjs detect·status·config set 이 스택 없이 LOCK_UNSAFE_PATH 한 줄로 끝난다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    for (const [name, prepare, why] of [
      ['issue-is-file', (dot) => { fs.rmSync(dot, { recursive: true, force: true }); fs.writeFileSync(dot, 'hi'); }, '디렉터리가 아닌 파일이다'],
      ['nonwritable-issue', (dot) => { fs.mkdirSync(dot, { recursive: true }); fs.chmodSync(dot, 0o500); }, '권한이 없어'],
      ['nonwritable-issue-with-locks', (dot) => { fs.mkdirSync(path.join(dot, 'locks'), { recursive: true }); fs.chmodSync(dot, 0o500); }, '권한이 없어'],
      ['unreadable-issue-with-locks', (dot) => { fs.mkdirSync(path.join(dot, 'locks'), { recursive: true }); fs.chmodSync(dot, 0o300); }, '권한이 없어'],
      ['nonwritable-locks', (dot) => { fs.mkdirSync(path.join(dot, 'locks'), { recursive: true }); fs.chmodSync(path.join(dot, 'locks'), 0o500); }, '권한이 없어'],
      ['unreadable-locks', (dot) => { fs.mkdirSync(path.join(dot, 'locks'), { recursive: true }); fs.chmodSync(path.join(dot, 'locks'), 0o300); }, '권한이 없어'],
      ['dangling-issue', (dot) => { fs.rmSync(dot, { recursive: true, force: true }); fs.symlinkSync(`${dot}-missing`, dot); }, '대상이 없는 symlink 다'],
    ]) {
      const s = sandbox(t);
      const dot = path.join(s.home, '.issue');
      prepare(dot);
      try {
        for (const args of [['detect'], ['status'], ['config', 'set', 'terminals', 'bash']]) {
          const r = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), ...args], { env: s.env, encoding: 'utf8' });
          assert.equal(r.status, 1, `${name} ${args[0]}`);
          assert.equal(r.stderr.trim().split('\n').length, 1, `${name} ${args[0]}: ${r.stderr}`);
          assert.ok(r.stderr.startsWith('✗ LOCK_UNSAFE_PATH: global-user-settings (') && r.stderr.includes(why) && r.stderr.includes(' — '), r.stderr);
          assert.doesNotMatch(r.stderr, /ENOTDIR|EEXIST|EACCES/);
        }
      } finally {
        if (fs.lstatSync(dot).isDirectory()) fs.chmodSync(dot, 0o700);
        if (fs.existsSync(path.join(dot, 'locks'))) fs.chmodSync(path.join(dot, 'locks'), 0o700);
      }
    }
  });

test('#356 링크 루프 설정에서 읽기 명령은 감지값 대신 node·python 모두 SETTINGS_SYMLINK_LOOP 한 줄과 exit 1 로 멈춘다', { skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && '심볼릭 링크 권한 필요') }, (t) => {
  for (const kind of ['dir', 'file']) {
    const s = sandbox(t);
    if (kind === 'dir') {
      fs.rmSync(path.dirname(s.file), { recursive: true });
      fs.symlinkSync(path.dirname(s.file), path.dirname(s.file));
    } else {
      fs.symlinkSync(s.file, s.file);
    }
    for (const args of [['config', 'get', 'terminals'], ['plan'], ['install', '--dry-run']]) {
      const label = `${kind} ${args.join(' ')}`;
      const node = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), ...args], { env: s.env, encoding: 'utf8' });
      const py = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), ...args], { env: s.env, encoding: 'utf8' });
      assert.equal(node.status, 1, `${label}: ${node.stdout}${node.stderr}`);
      assert.equal(node.stdout, '', label);
      assert.equal(node.stderr, `✗ SETTINGS_SYMLINK_LOOP: ${s.file} — 심볼릭 링크가 순환하거나 40단계를 넘는다. 링크를 고친 뒤 다시 실행한다.\n`, label);
      assert.deepEqual([py.status, py.stdout, py.stderr], [node.status, node.stdout, node.stderr], `${label} python`);
    }
  }
});

for (const [runtime, cmd] of [['node', [process.execPath, path.join(DIR, 'gh-env.mjs')]], ['python', PYTHON && [PYTHON, path.join(DIR, 'gh_env.py')]]]) {
  test(`#356 ${runtime}: --downloader·--distro 는 허용값 밖이면 받은 값과 가능한 값, 사용법을 내고 exit 2 다`, { skip: !cmd && 'python 없음' }, (t) => {
    const s = sandbox(t);
    const gh = (...args) => spawnSync(cmd[0], [...cmd.slice(1), ...args], { env: s.env, encoding: 'utf8' });
    for (const [args, cause] of [
      [['plan', '--downloader', 'bogus'], '✗ --downloader 가 모르는 다운로더다: bogus (가능: curl|wget)'],
      [['install', '--dry-run', '--downloader', 'bogus'], '✗ --downloader 가 모르는 다운로더다: bogus (가능: curl|wget)'],
      [['plan', '--distro', 'bogus'], '✗ --distro 가 모르는 배포판이다: bogus (가능: ubuntu|debian|fedora|arch|alpine|opensuse)'],
      [['detect', '--distro', 'bogus'], '✗ --distro 가 모르는 배포판이다: bogus (가능: ubuntu|debian|fedora|arch|alpine|opensuse)'],
    ]) {
      const r = gh(...args);
      assert.equal(r.status, 2, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
      assert.deepEqual(r.stderr.split('\n').slice(0, 3), [cause, '', '사용법:'], args.join(' '));
    }
    assert.equal(fs.existsSync(s.file), false);
    fs.writeFileSync(s.file, JSON.stringify({ platform: { os: 'macos', family: 'macos' } }));
    const ok = gh('plan', '--distro', 'fedora', '--downloader', 'wget');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /대상: fedora \/ .* \/ 다운로더 wget/);
    const explicitOs = gh('plan', '--os', 'macos', '--distro', 'fedora');
    assert.equal(explicitOs.status, 0, explicitOs.stderr);
    assert.match(explicitOs.stdout, /대상: macos \/ /);
  });

  test(`#356 ${runtime}: 받은 값을 되돌려 보여 줄 때 토큰 모양 값은 한글 바로 뒤에 있어도 가린다`, { skip: !cmd && 'python 없음' }, (t) => {
    const s = sandbox(t);
    const token = ['ghp', `QAsecret${'x'.repeat(30)}`].join('_');
    for (const args of [['plan', '--distro', token], ['plan', '--distro', `한${token}`], ['config', 'set', token, 'a'], ['plan', '--os', token]]) {
      const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], { env: s.env, encoding: 'utf8' });
      const label = args.join(' ').replace(token, '<token>');
      assert.notEqual(r.status, 0, label);
      assert.ok(!(r.stdout + r.stderr).includes(token), `${label}: ${r.stderr}`);
      assert.match(r.stderr, /\[REDACTED\]/, label);
    }
  });

  test(`#356 ${runtime}: config set 은 토큰 모양 값을 SETTINGS_SECRET 로 거부하고 파일을 만들지 않는다`, { skip: !cmd && 'python 없음' }, (t) => {
    const s = sandbox(t);
    const token = ['ghp', `QAsecret${'x'.repeat(30)}`].join('_');
    const r = spawnSync(cmd[0], [...cmd.slice(1), 'config', 'set', 'terminals', `bash,${token}`], { env: s.env, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `✗ SETTINGS_SECRET: ${s.file} — terminals.1: GitHub 토큰으로 보이는 값은 설정 파일에 쓰지 않는다. 파일은 바꾸지 않았다. 값을 고친 뒤 다시 실행한다.\n`);
    assert.equal(fs.existsSync(s.file), false);
  });
}

test('#355 쓸 수 없는 ~/.issue·옛 위치 이관·읽을 수 없는 설정에서 node·python 이 스택 없이 같은 코드 한 줄과 exit 1 로 끝난다', {
  skip: (!PYTHON && 'python 없음') || (process.platform === 'win32' && 'POSIX 권한 필요') || (ROOT && 'root 는 권한 오류를 재현할 수 없다'),
}, (t) => {
  const cases = [
    ['~/.issue 500, locks 있음', (s) => { fs.mkdirSync(path.join(s.home, '.issue', 'locks')); fs.chmodSync(path.join(s.home, '.issue'), 0o500); },
      (s) => `✗ LOCK_UNSAFE_PATH: global-user-settings (${path.join(s.home, '.issue')}): 권한이 없어 lock 을 만들거나 읽을 수 없다 — 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다`],
    ['옛 위치에만 설정, ~/.issue 500', (s) => {
      fs.mkdirSync(path.join(s.home, '.issue-plugin'));
      fs.writeFileSync(path.join(s.home, '.issue-plugin', 'settings.json'), JSON.stringify({ terminals: ['bash'] }));
      fs.chmodSync(path.join(s.home, '.issue'), 0o500);
    }, (s) => `✗ SETTINGS_UNWRITABLE: ${path.join(s.home, '.issue')} — 쓰지 못했다(쓰기 권한이 없다). 폴더 권한을 되돌린 뒤(chmod u+rwx ${path.join(s.home, '.issue')}) 다시 실행한다`],
    ['settings.json 000', (s) => { fs.writeFileSync(s.file, '{}'); fs.chmodSync(s.file, 0o000); return 'settings.json'; },
      (s) => `✗ SETTINGS_UNREADABLE: ${s.file} — 읽지 못했다: 읽기 권한이 없다. — 파일 권한을 되돌린 뒤(chmod u+rw ${s.file}) 다시 실행한다`],
    ['~/.issue 에 검색(x) 권한 없음', (s) => { fs.writeFileSync(s.file, '{}'); fs.chmodSync(path.join(s.home, '.issue'), 0o600); return 'settings.json'; },
      (s) => `✗ SETTINGS_UNREADABLE: ${path.join(s.home, '.issue')} — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${s.file} — 폴더 권한을 되돌린 뒤(chmod u+rwx ${path.join(s.home, '.issue')}) 다시 실행한다`],
    ['~/.issue 가 가리키는 실제 폴더의 상위에 검색(x) 권한 없음', (s) => {
      fs.rmSync(path.join(s.home, '.issue'), { recursive: true });
      fs.mkdirSync(path.join(s.dir, 'real', 'p', 'd'), { recursive: true });
      fs.writeFileSync(path.join(s.dir, 'real', 'p', 'd', 'settings.json'), '{}');
      fs.symlinkSync(path.join(s.dir, 'real', 'p', 'd'), path.join(s.home, '.issue'));
      fs.chmodSync(path.join(s.dir, 'real', 'p'), 0o600);
      return 'settings.json';
    }, (s) => `✗ SETTINGS_UNREADABLE: ${path.join(s.dir, 'real', 'p')} — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${s.file} — 폴더 권한을 되돌린 뒤(chmod u+rwx ${path.join(s.dir, 'real', 'p')}) 다시 실행한다`],
    ['~/.issue 가 일반 파일', (s) => { fs.rmSync(path.join(s.home, '.issue'), { recursive: true }); fs.writeFileSync(path.join(s.home, '.issue'), ''); },
      (s) => `✗ LOCK_UNSAFE_PATH: global-user-settings (${path.join(s.home, '.issue')}): 디렉터리가 아닌 파일이다 — 그 파일을 옮기거나 지운 뒤 다시 실행한다`],
    ['옛 위치에만 설정, ~/.issue 가 대상 없는 symlink', (s) => {
      fs.rmSync(path.join(s.home, '.issue'), { recursive: true });
      fs.symlinkSync(path.join(s.dir, 'nowhere'), path.join(s.home, '.issue'));
      fs.mkdirSync(path.join(s.home, '.issue-plugin'));
      fs.writeFileSync(path.join(s.home, '.issue-plugin', 'settings.json'), JSON.stringify({ terminals: ['bash'] }));
    }, (s) => `✗ SETTINGS_UNWRITABLE: ${path.join(s.home, '.issue')} — 쓰지 못했다(대상이 없는 symlink 다). 링크 대상 폴더를 만들거나 symlink 를 지운 뒤 다시 실행한다`],
    ['옛 위치 폴더에 검색(x) 권한 없음', (s) => {
      fs.mkdirSync(path.join(s.home, '.issue-plugin'));
      fs.writeFileSync(path.join(s.home, '.issue-plugin', 'settings.json'), JSON.stringify({ terminals: ['bash'] }));
      fs.chmodSync(path.join(s.home, '.issue-plugin'), 0o600);
    }, (s) => `✗ SETTINGS_UNREADABLE: ${path.join(s.home, '.issue-plugin')} — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${path.join(s.home, '.issue-plugin', 'settings.json')} — 폴더 권한을 되돌린 뒤(chmod u+rwx ${path.join(s.home, '.issue-plugin')}) 다시 실행한다`],
    ['lock 파일 자리에 디렉터리', (s) => { fs.mkdirSync(path.join(s.home, '.issue', 'locks', 'global-user-settings.lock'), { recursive: true }); },
      (s) => `✗ LOCK_UNSAFE_PATH: file (${path.join(s.home, '.issue', 'locks', 'global-user-settings.lock')}): lock 파일 자리에 디렉터리가 있다 — 그 lock 을 쥔 작업이 없는지 확인한 뒤 그 디렉터리를 지운다`],
  ];
  for (const [name, arrange, expected] of cases) {
    for (const [runtime, cmd] of [['node', [process.execPath, path.join(DIR, 'gh-env.mjs')]], ['python', [PYTHON, path.join(DIR, 'gh_env.py')]]]) {
      for (const args of [['detect'], ['config', 'set', 'terminals', 'bash']]) {
        const s = sandbox(t);
        const kept = arrange(s);
        const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], { env: s.env, encoding: 'utf8' });
        for (const dir of ['../real/p', '.issue', '.issue-plugin']) {
          if (fs.statSync(path.join(s.home, dir), { throwIfNoEntry: false })?.isDirectory()) fs.chmodSync(path.join(s.home, dir), 0o700);
        }
        const label = `${name} / ${runtime} ${args.join(' ')}`;
        assert.equal(r.status, 1, `${label}: ${r.stderr}`);
        assert.doesNotMatch(r.stderr, /Traceback|PermissionError|OSError|^\s+at /m, label);
        assert.equal(r.stderr.trim(), expected(s), label);
        const left = fs.statSync(path.join(s.home, '.issue'), { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(path.join(s.home, '.issue')) : [];
        assert.deepEqual(left.filter((entry) => entry.endsWith('.tmp') || entry === 'settings.json'), kept ? [kept] : [], label);
      }
    }
  }
});

test('#355 손상 JSON·객체 아님·잘못된 schemaVersion 설정에서 읽기 명령은 node·python 모두 SETTINGS_CORRUPT 한 줄과 exit 1 로 멈추고 파일을 바꾸지 않는다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const NOT_JSON = 'JSON 이 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.';
  const NOT_OBJECT = 'JSON 객체가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.';
  const BAD_VERSION = 'schemaVersion 이 0 이상의 정수가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.';
  const cases = [
    ['JSON 아님', '{bad', NOT_JSON],
    ['잘린 JSON', '{"schemaVersion":1,"termin', NOT_JSON],
    ['빈 파일', '', NOT_JSON],
    ['NaN', '{"schemaVersion":NaN}', NOT_JSON],
    ['Infinity', '{"schemaVersion":Infinity}', NOT_JSON],
    ['UTF-8 아닌 바이트', Buffer.from([0xff, ...Buffer.from('{"schemaVersion":1}')]), NOT_JSON],
    ['배열', '[]', NOT_OBJECT],
    ['문자열', '"x"', NOT_OBJECT],
    ['schemaVersion -1', '{"schemaVersion":-1}', BAD_VERSION],
    ['schemaVersion "1"', '{"schemaVersion":"1"}', BAD_VERSION],
    ['schemaVersion true', '{"schemaVersion":true}', BAD_VERSION],
  ];
  for (const where of ['user', 'legacy']) {
    for (const [name, body, detail] of cases) {
      if (where === 'legacy' && detail === BAD_VERSION) continue;
      for (const args of [['plan'], ['config', 'get'], ['config', 'get', 'terminals'], ['install', '--dry-run']]) {
        const s = sandbox(t);
        const file = where === 'user' ? s.file : path.join(s.home, '.issue-plugin', 'settings.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
        const label = `${where} ${name} / ${args.join(' ')}`;
        const node = spawnSync(process.execPath, [path.join(DIR, 'gh-env.mjs'), ...args], { env: s.env, encoding: 'utf8' });
        const py = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), ...args], { env: s.env, encoding: 'utf8' });
        assert.deepEqual([node.status, node.stdout, node.stderr], [1, '', `✗ SETTINGS_CORRUPT: ${file} — ${detail}\n`], `${label} node`);
        assert.deepEqual([py.status, py.stdout, py.stderr], [node.status, node.stdout, node.stderr], `${label} python`);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(body), label);
        assert.deepEqual(fs.readdirSync(path.join(s.home, '.issue')).filter((entry) => entry !== 'locks'), where === 'user' ? ['settings.json'] : [], label);
      }
    }
  }
});

test('#355 schemaVersion 이 새 형식·1.0·null 이거나 문자열 값에만 UTF-8 아닌 바이트가 있는 설정은 node·python 모두 읽기 명령에서 exit 0 으로 읽는다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const bodies = [
    ['새 형식', '{"schemaVersion":99,"terminals":["bash"]}'],
    ['1.0', '{"schemaVersion":1.0,"terminals":["bash"]}'],
    ['null', '{"schemaVersion":null,"terminals":["bash"]}'],
    ['문자열 안 UTF-8 아닌 바이트', Buffer.concat([Buffer.from('{"schemaVersion":1,"terminals":["bash"],"x":"'), Buffer.from([0xff]), Buffer.from('"}')])],
  ];
  for (const [name, body] of bodies) {
    for (const [runtime, cmd] of [['node', [process.execPath, path.join(DIR, 'gh-env.mjs')]], ['python', [PYTHON, path.join(DIR, 'gh_env.py')]]]) {
      const s = sandbox(t);
      fs.writeFileSync(s.file, body);
      const r = spawnSync(cmd[0], [...cmd.slice(1), 'config', 'get', 'terminals'], { env: s.env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${name} / ${runtime}: ${r.stderr}`);
      assert.match(r.stdout, /bash/, `${name} / ${runtime}`);
    }
  }
});
