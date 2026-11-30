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
  for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'ln', 'rm', 'date', 'sed', 'tr', 'head', 'dirname']) {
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

test('gh_env.py 는 오래된 설정 lock 의 소유자를 확인할 수 없으면 경로를 알리고 파일들을 보존한다', { skip: !PYTHON && 'python 없음' }, (t) => {
  const s = sandbox(t);
  const settings = JSON.stringify(ISSUE_KEYS);
  fs.writeFileSync(s.file, settings);
  const lock = path.join(s.home, '.issue', 'locks', 'global-user-settings.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const unknown = JSON.stringify({ version: 2, pid: 1, host: 'another-machine.invalid', token: 'unknown-owner', brief: true });
  fs.writeFileSync(lock, unknown);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);

  const r = spawnSync(PYTHON, [path.join(DIR, 'gh_env.py'), 'detect'], { env: s.env, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 1, r.stderr || String(r.error));
  assert.ok(r.stderr.includes(`LOCK_OWNER_UNKNOWN: ${lock}`), r.stderr);
  assert.equal(fs.readFileSync(lock, 'utf8'), unknown);
  assert.equal(fs.readFileSync(s.file, 'utf8'), settings);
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
