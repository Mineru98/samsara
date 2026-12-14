import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #573. Codex resolver 의 인증·호스트 git 보호를 네 원칙으로 고정한다.
 *   A. 보호 대상은 설정 조회 결과가 아니라 고정 경로 규칙으로 정한다. 없는 파일도 "없음"으로 기록한다.
 *   B. 외부 명령 출력은 정확히 하나의 절대 경로로 증명될 때만 경로로 쓴다.
 *   C. 조회에 실패하면 기본 경로로 추정하지 않고 멈춘다.
 *   D. 모델 실행 뒤에는 git 을 부르기 전에 git 없이 기준을 확인한다.
 *   G. resolver 실행과 후속 진입점은 같은 워크트리 lock 을 쥐고 돈다. 끝나지 않은 실행이 하나라도 있으면 진행하지 않는다.
 *      기록에는 인덱스의 미해결 항목도 묶는다.
 *   E. 사후 확인 실패를 어디에도 남기지 않는다. resolver 뒤에 호스트 git 을 돌리는 진입점은 git 을 부르기 전에 같은 점검을
 *      git 없이 처음부터 다시 하고, 통과하지 못하면 git 호출 0회로 멈춘다.
 * codex 와 git 은 호출을 한 파일에 순서대로 남기는 테스트 더블이다. 실제 인증·모델·샌드박스는 쓰지 않는다.
 */
const DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(DIR, 'issue-merge.mjs');
const { codexGuard, indexEntries, nestedRepo, parseConfig, singlePath, trustChange, trustFingerprint } = await import(pathToFileURL(path.join(DIR, 'issue-merge-codex-guard.mjs')));
const { recordResolverPass, resolverHandoff } = await import(pathToFileURL(path.join(DIR, 'issue-merge-resolver.mjs')));
const { lockPath, withLocks } = await import(pathToFileURL(path.join(DIR, 'issue-lock.mjs')));
const { beginOperation, listOperations, transition } = await import(pathToFileURL(path.join(DIR, 'issue-journal.mjs')));
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-merge-codex-guard-test-')));
after(() => rmSync(scratch, { recursive: true, force: true }));

const CATALOG = JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.2-astra' }] });
const PROBE_OK = "fs.writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0);";
const sh = (value) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * 연결 워크트리 하나와 테스트 더블. `git`(sh 조각)은 진짜 git 으로 넘기기 전에 끼어들고,
 * `probe`(node 조각)는 `codex sandbox` 의 동작, `model`(sh 명령)은 `codex exec` 가 워크트리에서 돌리는 명령이다.
 */
function world({ prefix = 'w-', git = () => '', probe = PROBE_OK, model = () => 'true' } = {}) {
  const tmp = mkdtempSync(path.join(scratch, prefix));
  const w = {
    tmp, bin: path.join(tmp, 'bin'), home: path.join(tmp, 'home'), main: path.join(tmp, 'main'), wt: path.join(tmp, 'wt'),
    log: path.join(tmp, 'events.log'), sandbox: path.join(tmp, 'sandbox.json'), prompt: path.join(tmp, 'p.md'), out: path.join(tmp, 'out'),
  };
  w.common = path.join(w.main, '.git');
  w.gitDir = path.join(w.common, 'worktrees', 'wt');
  mkdirSync(w.bin);
  mkdirSync(w.home);
  spawnSync(REAL_GIT, ['init', '-q', '-b', 'main', w.main]);
  spawnSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: w.main });
  spawnSync(REAL_GIT, ['worktree', 'add', '-q', '-b', 'feat/1-x', w.wt], { cwd: w.main });
  writeFileSync(w.prompt, 'x');
  writeFileSync(path.join(w.bin, 'git'), `#!/bin/sh\nprintf 'git %s\\n' "$*" >> ${sh(w.log)}\n${git(w)}\nexec ${sh(REAL_GIT)} "$@"\n`);
  writeFileSync(path.join(w.bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(CATALOG)}); process.exit(0); }
fs.appendFileSync(${JSON.stringify(w.log)}, 'codex ' + args[0] + '\\n');
if (args[0] === 'sandbox') {
  fs.writeFileSync(${JSON.stringify(w.sandbox)}, JSON.stringify({ args, home: process.env.CODEX_HOME, entries: fs.readdirSync(process.env.CODEX_HOME).length }));
  ${probe}
}
fs.writeFileSync(${JSON.stringify(path.join(tmp, 'exec.json'))}, JSON.stringify(args));
require('node:child_process').execSync(${JSON.stringify(model(w))}, { cwd: args[args.indexOf('-C') + 1], stdio: 'ignore' });
const o = args.indexOf('-o'); if (o >= 0) fs.writeFileSync(args[o + 1], '{"verdict":"resolved"}');
`);
  chmodSync(path.join(w.bin, 'git'), 0o755);
  chmodSync(path.join(w.bin, 'codex'), 0o755);
  return w;
}

/** 자식과 codexGuard 가 함께 보는 환경. 값이 undefined 인 키는 뺀다. */
function envOf(w, extra = {}) {
  const env = { PATH: [w.bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: w.home, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: scratch, ...extra };
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));
}

function run(w, extra = {}, more = []) {
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', w.wt,
    '--prompt-file', w.prompt, '--out', w.out, ...more], { cwd: w.tmp, encoding: 'utf8', env: envOf(w, extra) });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 아래 단언이 stdout 을 보여 준다 */ }
  return { code: r.status, json, text: r.stdout + r.stderr };
}

const events = (w) => (existsSync(w.log) ? readFileSync(w.log, 'utf8').split('\n').filter(Boolean) : []);
const calls = (w, name) => events(w).filter((line) => line.startsWith(name)).length;
/** 모델(codex exec)이 끝난 뒤의 호스트 git 호출. */
const gitAfterModel = (w) => { const all = events(w); return all.slice(all.lastIndexOf('codex exec') + 1).filter((line) => line.startsWith('git ')); };

/** 사전 점검(codex sandbox)과 모델(codex exec)을 한 번도 부르지 않고 exit 2 로 멈췄다. */
function assertStoppedBeforeProbe(w, r, errorCode, error) {
  assert.equal(r.code, 2, r.text);
  assert.equal(r.json.errorCode, errorCode, r.text);
  if (error) assert.match(r.json.error, error);
  assert.equal(calls(w, 'codex sandbox'), 0, 'codex sandbox 호출 0회');
  assert.equal(calls(w, 'codex exec'), 0, 'codex exec 호출 0회');
}

/** 모델 뒤 호스트 git 을 한 번도 부르지 않고 exit 4 로 멈췄다. */
function assertStoppedBeforeHostGit(w, r, error) {
  assert.equal(r.code, 4, r.text);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  if (error) assert.match(r.json.error, error);
  assert.equal(calls(w, 'codex exec'), 1);
  assert.deepEqual(gitAfterModel(w), []);
}

const gitVar = (name, action) => `if [ "$1" = var ] && [ "$2" = ${name} ]; then ${action}; fi`;
const revParse = (flag, action) => `case "$*" in "rev-parse --path-format=absolute ${flag}") ${action};; esac`;
const fsmonitor = '[core]\\n\\tfsmonitor = ./fsm\\n';

/* ------------------------------------------------------------ 원칙 A: 고정 목록 */

test('A: 보호·지문 대상은 설정 조회와 무관한 고정 목록이고, 없는 파일은 "없음"으로 기록된다', () => {
  const w = world();
  const system = path.join(w.tmp, 'system.gitconfig');
  const env = envOf(w, { GIT_CONFIG_NOSYSTEM: undefined, GIT_CONFIG_SYSTEM: system });
  const guard = codexGuard(w.wt, env);
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  const fixed = [
    path.join(w.wt, '.git'), path.join(w.gitDir, 'commondir'), path.join(w.gitDir, 'config.worktree'),
    path.join(w.common, 'config'), path.join(w.common, 'hooks'),
    path.join(w.home, '.config', 'git', 'config'), path.join(w.home, '.gitconfig'), system,
  ];
  assert.deepEqual(guard.trust.slice(0, fixed.length), fixed);
  for (const dir of [w.bin, '/usr/bin', '/bin']) assert.ok(guard.trust.includes(path.join(dir, 'git')), dir);
  assert.deepEqual(guard.state, { global: fixed.slice(5, 7), system });
  const print = new Map(trustFingerprint(guard.trust));
  for (const absent of [fixed[2], fixed[5], fixed[6], fixed[7]]) assert.equal(print.get(absent), 'absent', absent);
  for (const present of [fixed[0], fixed[1], fixed[3]]) assert.notEqual(print.get(present), 'absent', present);
  // 있는 파일은 쓰기, 없는 파일은 가장 가까운 상위 디렉터리에 만들기가 막혀야 한다.
  for (const file of [fixed[0], fixed[1], fixed[3]]) assert.ok(guard.probe.write.includes(file), `write ∌ ${file}`);
  for (const dir of [w.gitDir, w.common, w.home, w.tmp, w.bin]) assert.ok(guard.probe.create.includes(dir), `create ∌ ${dir}`);
});

// git config --list 는 항목이 있는 파일만 출처로 돌려준다. 항목이 없어도 공통 config 는 대상이어야 한다.
for (const [name, prepare] of [
  ['없음', (file) => rmSync(file)],
  ['빈 파일', (file) => writeFileSync(file, '')],
  ['주석 전용', (file) => writeFileSync(file, '# 비어 있다\n; 주석\n')],
]) {
  test(`A: 공통 config 가 ${name}이어도 대상에 들어가고, 모델이 쓰면 호스트 git 0회로 exit 4`, () => {
    const config = (w) => path.join(w.common, 'config');
    const w = world({ model: (x) => `printf ${sh(fsmonitor)} >> ${sh(config(x))}` });
    prepare(config(w));
    const guard = codexGuard(w.wt, envOf(w));
    assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
    assert.ok(guard.trust.includes(config(w)));
    if (existsSync(config(w))) assert.ok(guard.probe.write.includes(config(w)));
    else assert.ok(guard.probe.create.includes(w.common));
    assertStoppedBeforeHostGit(w, run(w), /main\/\.git\/config/);
  });
}

for (const [name, target, extra = () => ({})] of [
  ['config.worktree', (w) => path.join(w.gitDir, 'config.worktree')],
  ['~/.gitconfig', (w) => path.join(w.home, '.gitconfig')],
  ['XDG git config', (w) => path.join(w.home, 'xdg', 'git', 'config'), (w) => ({ XDG_CONFIG_HOME: path.join(w.home, 'xdg') })],
  ['GIT_CONFIG_GLOBAL', (w) => path.join(w.tmp, 'global.gitconfig'), (w) => ({ GIT_CONFIG_GLOBAL: path.join(w.tmp, 'global.gitconfig') })],
  ['시스템 설정', (w) => path.join(w.tmp, 'system.gitconfig'), (w) => ({ GIT_CONFIG_NOSYSTEM: undefined, GIT_CONFIG_SYSTEM: path.join(w.tmp, 'system.gitconfig') })],
  ['hook', (w) => path.join(w.common, 'hooks', 'pre-commit')],
  ['PATH 의 git', (w) => path.join(w.home, 'bin', 'git'), (w) => ({ PATH: [w.bin, path.join(w.home, 'bin'), '/usr/bin', '/bin'].join(path.delimiter) })],
]) {
  test(`A: 실행 전에 없던 ${name} 이 모델 실행 뒤 생기면 호스트 git 0회로 exit 4`, () => {
    const w = world({ model: (x) => `mkdir -p ${sh(path.dirname(target(x)))} && printf ${sh(fsmonitor)} > ${sh(target(x))}` });
    assert.equal(existsSync(target(w)), false);
    assertStoppedBeforeHostGit(w, run(w, extra(w)));
    assert.equal(existsSync(target(w)), true);
  });
}

/* ------------------------------------------------- 원칙 B: 경로는 손실 없이·모호하지 않게 */

test('B: singlePath 는 줄바꿈 하나로 끝나는 절대 경로 하나만 받고 공백을 다듬지 않는다', () => {
  for (const [text, expected] of [['/etc/gitconfig\n', '/etc/gitconfig'], ['/a b/c d\n', '/a b/c d'], ['/\n', '/'], ['/한글/설정\n', '/한글/설정']]) {
    assert.equal(singlePath(Buffer.from(text)), expected, JSON.stringify(text));
  }
  for (const text of ['', '\n', '/a', '/a\n\n', '/a\n/b\n', '\n/a\n', ' /a\n', '/a \n', '/a\t\n', '/a\r\n', '/a\tb\n', '/a\u007fb\n',
    '/a \n', 'rel/x\n', './x\n', '~/x\n', '/a//b\n', '/a/./b\n', '/a/../b\n', '/a/\n', '/a\u0000b\n']) {
    assert.equal(singlePath(Buffer.from(text)), null, JSON.stringify(text));
  }
  assert.equal(singlePath(Buffer.from([0x2f, 0x61, 0xff, 0x0a])), null, '잘못된 UTF-8');
});

for (const [name, output] of [
  ['여러 줄', "printf '/etc/gitconfig\\n/opt/etc/gitconfig\\n'"],
  ['끝 공백', "printf '/etc/gitconfig \\n'"],
  ['앞 공백', "printf ' /etc/gitconfig\\n'"],
  ['CR', "printf '/etc/gitconfig\\r\\n'"],
  ['빈 줄이 붙음', "printf '/etc/gitconfig\\n\\n'"],
  ['줄바꿈 없음', "printf '/etc/gitconfig'"],
  ['빈 출력', 'true'],
  ['상대 경로', "printf 'etc/gitconfig\\n'"],
]) {
  test(`B: 시스템 설정 경로 출력이 모호하면(${name}) 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world({ git: () => gitVar('GIT_CONFIG_SYSTEM', `${output}; exit 0`) });
    assertStoppedBeforeProbe(w, run(w, { GIT_CONFIG_NOSYSTEM: undefined }), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /시스템 설정/);
  });
}

for (const [name, flag, output] of [
  ['git 디렉터리 끝 공백', '--git-dir', (w) => `printf '%s \\n' ${sh(w.gitDir)}`],
  ['git 디렉터리가 규칙과 다름', '--git-dir', (w) => `printf '%s\\n' ${sh(w.common)}`],
  ['공통 디렉터리 여러 줄', '--git-common-dir', (w) => `printf '%s\\n%s\\n' ${sh(w.common)} ${sh(w.home)}`],
  ['공통 디렉터리가 규칙과 다름', '--git-common-dir', (w) => `printf '%s\\n' ${sh(w.home)}`],
  ['워크트리 루트 여러 줄', '--show-toplevel', (w) => `printf '%s\\n%s\\n' ${sh(w.wt)} ${sh(w.main)}`],
  ['워크트리 루트가 규칙과 다름', '--show-toplevel', (w) => `printf '%s\\n' ${sh(w.main)}`],
  ['조회 실패', '--git-common-dir', () => 'exit 1'],
]) {
  test(`B: git 이 보고한 경로가 파일 시스템 규칙과 하나로 일치하지 않으면(${name}) 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world({ git: (x) => revParse(flag, `${output(x)}; exit 0`) });
    assertStoppedBeforeProbe(w, run(w), 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
  });
}

for (const [name, rewrite] of [
  ['빈 줄이 붙음', (text) => `${text}\n`],
  ['끝 공백', (text) => text.replace(/\n$/, ' \n')],
  ['두 번째 줄', (text) => `${text}gitdir: /elsewhere\n`],
  ['줄바꿈 없음', (text) => text.replace(/\n$/, '')],
]) {
  test(`B: .git 파일이 경로 하나로 읽히지 않으면(${name}) git·사전 점검·모델 0회로 멈춘다`, () => {
    const w = world();
    const dotGit = path.join(w.wt, '.git');
    writeFileSync(dotGit, rewrite(readFileSync(dotGit, 'utf8')));
    const guard = codexGuard(w.wt, envOf(w));
    assert.equal(guard.failure?.errorCode, 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
    assert.equal(calls(w, 'git '), 0);
    assertStoppedBeforeProbe(w, run(w), 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
  });
}

for (const [name, output] of [
  ['줄이 더 있음', (w) => `printf '%s\\n/extra/config\\n' ${sh(path.join(w.tmp, 'g'))}`],
  ['끝 공백', (w) => `printf '%s \\n' ${sh(path.join(w.tmp, 'g'))}`],
  ['다른 경로', (w) => `printf '%s\\n' ${sh(path.join(w.tmp, 'other'))}`],
  ['빈 출력', () => 'true'],
]) {
  test(`B: 전역 설정 경로 출력이 고정 규칙과 바이트 단위로 같지 않으면(${name}) 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world({ git: (x) => gitVar('GIT_CONFIG_GLOBAL', `${output(x)}; exit 0`) });
    assertStoppedBeforeProbe(w, run(w, { GIT_CONFIG_GLOBAL: path.join(w.tmp, 'g') }), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /전역 설정/);
  });
}

test('B: 경로 안의 공백은 그대로 보존돼 보호·지문·사전 점검에 같은 바이트로 들어간다', () => {
  const system = (w) => path.join(w.tmp, 'sys dir', 'git config');
  const w = world({ prefix: 'w s -', model: (x) => `mkdir -p ${sh(path.dirname(system(x)))} && printf ${sh(fsmonitor)} > ${sh(system(x))}` });
  assert.match(w.wt, / s -/);
  const extra = { GIT_CONFIG_NOSYSTEM: undefined, GIT_CONFIG_SYSTEM: system(w) };
  const guard = codexGuard(w.wt, envOf(w, extra));
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  for (const file of [path.join(w.wt, '.git'), path.join(w.common, 'config'), system(w)]) assert.ok(guard.trust.includes(file), file);
  assert.equal(guard.state.system, system(w));
  // 공백이 있는 시스템 설정 경로는 그 경로 그대로 감시된다. 모델이 만들면 git 없이 멈춘다.
  assertStoppedBeforeHostGit(w, run(w, extra), /sys dir\/git config/);
  const probe = JSON.parse(JSON.parse(readFileSync(w.sandbox, 'utf8')).args.at(-1));
  assert.ok(probe[1].includes(path.join(w.wt, '.git')));
  assert.ok(probe[2].includes(w.tmp));
});

/* ------------------------------------------------------------ 원칙 C: 추정 금지 */

for (const [name, variable, extra] of [
  ['시스템 설정 (GIT_CONFIG_NOSYSTEM 없음)', 'GIT_CONFIG_SYSTEM', { GIT_CONFIG_NOSYSTEM: undefined }],
  ['시스템 설정 (GIT_CONFIG_NOSYSTEM=0)', 'GIT_CONFIG_SYSTEM', { GIT_CONFIG_NOSYSTEM: '0' }],
  ['시스템 설정 (GIT_CONFIG_NOSYSTEM=false)', 'GIT_CONFIG_SYSTEM', { GIT_CONFIG_NOSYSTEM: 'false' }],
  ['시스템 설정 (GIT_CONFIG_NOSYSTEM 빈 값)', 'GIT_CONFIG_SYSTEM', { GIT_CONFIG_NOSYSTEM: '' }],
  ['전역 설정', 'GIT_CONFIG_GLOBAL', {}],
]) {
  test(`C: ${name} 경로 조회가 실패하면 기본 경로로 추정하지 않고 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world({ git: () => gitVar(variable, "echo 'usage: git var' >&2; exit 129") });
    assertStoppedBeforeProbe(w, run(w, extra), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /git 2\.42/);
  });
}

test('C: GIT_CONFIG_NOSYSTEM 으로 끈 시스템 설정은 대상에서 빠지고 그 상태가 기록된다', () => {
  const w = world();
  const system = path.join(w.tmp, 'system.gitconfig');
  writeFileSync(system, '');
  const guard = codexGuard(w.wt, envOf(w, { GIT_CONFIG_SYSTEM: system }));
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  assert.equal(guard.state.system, 'disabled(GIT_CONFIG_NOSYSTEM)');
  assert.ok(!guard.trust.includes(system) && !guard.probe.write.includes(system));
  const r = run(w, { GIT_CONFIG_SYSTEM: system });
  assert.equal(r.code, 0, r.text);
  assert.equal(r.json.ok, true);
});

test('C: GIT_CONFIG_NOSYSTEM 인데 git 이 시스템 설정 경로를 내면 어느 쪽도 믿지 않고 멈춘다', () => {
  const w = world({ git: () => gitVar('GIT_CONFIG_SYSTEM', "printf '/etc/gitconfig\\n'; exit 0") });
  assertStoppedBeforeProbe(w, run(w), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /시스템 설정/);
});

for (const [name, extra, error] of [
  ['HOME 없음', { HOME: undefined }, /HOME/],
  ['빈 GIT_CONFIG_GLOBAL', { GIT_CONFIG_GLOBAL: '' }, /전역 설정/],
  ['상대 GIT_CONFIG_GLOBAL', { GIT_CONFIG_GLOBAL: 'conf/global' }, /전역 설정/],
  ['상대 XDG_CONFIG_HOME', { XDG_CONFIG_HOME: 'xdg' }, /전역 설정/],
  ['상대 CODEX_HOME', { CODEX_HOME: 'codex-home' }, /CODEX_HOME/],
  ['빈 CODEX_HOME', { CODEX_HOME: '' }, /CODEX_HOME/],
  ['GIT_DIR', { GIT_DIR: '/elsewhere/.git' }, /GIT_DIR/],
  ['GIT_INDEX_FILE', { GIT_INDEX_FILE: '/elsewhere/index' }, /GIT_INDEX_FILE/],
  ['GIT_EXEC_PATH', { GIT_EXEC_PATH: '/elsewhere/git-core' }, /GIT_EXEC_PATH/],
]) {
  test(`C: 위치를 확정할 수 없는 환경(${name})은 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world();
    assertStoppedBeforeProbe(w, run(w, extra), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', error);
  });
}

for (const [name, key, value, origin] of [
  ['~user/', 'include.path', '~other/.gitconfig', 'file'],
  ['%(prefix)/', 'include.path', '%(prefix)/etc/gitconfig', 'file'],
  ['조건부 ~user/', 'includeIf.gitdir:/x/.path', '~other/.gitconfig', 'file'],
  ['명령줄 설정의 상대 경로', 'include.path', 'rel/config', 'env'],
]) {
  test(`C: 위치를 짐작해야 하는 include(${name})는 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world();
    if (origin === 'file') spawnSync(REAL_GIT, ['config', key, value], { cwd: w.wt });
    const extra = origin === 'env' ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value } : {};
    assertStoppedBeforeProbe(w, run(w, extra), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /include/);
  });
}

test('C: 위치가 정해지는 include 대상은 아직 없어도 대상에 들어가고, 모델이 만들면 호스트 git 0회로 exit 4', () => {
  const targets = (w) => [path.join(w.common, 'extra.inc'), path.join(w.home, 'work.inc'), path.join(w.tmp, 'abs.inc')];
  const w = world({ model: (x) => `printf ${sh(fsmonitor)} > ${sh(targets(x)[1])}` });
  for (const [key, value] of [['include.path', 'extra.inc'], ['includeIf.gitdir:/nowhere/.path', '~/work.inc'], ['include.path', path.join(w.tmp, 'abs.inc')]]) {
    spawnSync(REAL_GIT, ['config', '--add', key, value], { cwd: w.wt });
  }
  const guard = codexGuard(w.wt, envOf(w));
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  for (const file of targets(w)) assert.ok(guard.trust.includes(file), file);
  assertStoppedBeforeHostGit(w, run(w), /work\.inc/);
});

/* ------------------------------------------------- 원칙 D: 사후 확인은 git 없이 먼저 */

for (const [name, tamper] of [
  ['.git 파일', (w) => `printf 'gitdir: %s\\n\\n' ${sh(w.gitDir)} > .git`],
  ['commondir', (w) => `printf '../../../.git\\n' > ${sh(path.join(w.gitDir, 'commondir'))}`],
  ['공통 config 내용', (w) => `printf ${sh(fsmonitor)} >> ${sh(path.join(w.common, 'config'))}`],
  ['공통 config 권한', (w) => `chmod 0666 ${sh(path.join(w.common, 'config'))}`],
  ['공통 config 를 심볼릭 링크로 교체', (w) => `cp ${sh(path.join(w.common, 'config'))} ${sh(path.join(w.tmp, 'c'))} && ln -sf ${sh(path.join(w.tmp, 'c'))} ${sh(path.join(w.common, 'config'))}`],
  ['hooks 디렉터리', (w) => `mkdir -p ${sh(path.join(w.common, 'hooks'))} && printf '#!/bin/sh\\n' > ${sh(path.join(w.common, 'hooks', 'post-commit'))}`],
]) {
  test(`D: 모델이 ${name} 을 바꾸면 호스트 git 을 한 번도 부르지 않고 exit 4 로 멈춘다`, () => {
    const w = world({ model: tamper });
    assertStoppedBeforeHostGit(w, run(w), /보호 경로가 바뀌었다.*git 명령.*사람에게 넘긴다/);
  });
}

test('D: 기준을 다시 읽을 수 없으면 통과로 보지 않고 호스트 git 0회로 exit 4', { skip: process.getuid?.() === 0 && 'root 는 권한 0 파일도 읽는다' }, () => {
  const w = world({ model: (x) => `chmod 000 ${sh(path.join(x.common, 'config'))}` });
  assertStoppedBeforeHostGit(w, run(w), /확인할 수 없/);
  chmodSync(path.join(w.common, 'config'), 0o644);
});

test('D: 기준은 사전 점검 뒤 git 없이 기록하고, 통과한 뒤에만 호스트 git 으로 상태를 읽어 기존 결과를 낸다', () => {
  const w = world({ model: () => "printf 'resolved\\n' > a.txt" });
  const r = run(w);
  assert.equal(r.code, 0, r.text);
  assert.equal(r.json.ok, true);
  assert.equal(readFileSync(w.out, 'utf8'), '{"verdict":"resolved"}');
  const all = events(w);
  const [probe, model] = [all.indexOf('codex sandbox'), all.indexOf('codex exec')];
  assert.ok(probe > 0 && model === probe + 1, `사전 점검과 모델 사이에 git 호출이 없어야 한다: ${all.slice(probe, model + 1)}`);
  assert.ok(gitAfterModel(w).some((line) => line.includes('rev-parse --verify HEAD')), '통과 뒤에는 HEAD 를 읽는다');
});

test('D: 지문 계산과 비교는 git 을 부르지 않는다', () => {
  const w = world();
  const guard = codexGuard(w.wt, envOf(w));
  const before = calls(w, 'git ');
  const baseline = trustFingerprint(guard.trust);
  assert.equal(trustChange(guard.trust, baseline), null);
  writeFileSync(path.join(w.gitDir, 'config.worktree'), '');
  assert.equal(trustChange(guard.trust, baseline), path.join(w.gitDir, 'config.worktree'));
  assert.equal(calls(w, 'git '), before);
});

test('D: 지문이 같아도 git 으로만 보이는 조건(서브모듈)이 깨지면 exit 4', () => {
  const head = (w) => spawnSync(REAL_GIT, ['rev-parse', 'HEAD'], { cwd: w.wt, encoding: 'utf8' }).stdout.trim();
  const w = world({ model: () => `${sh(REAL_GIT)} update-index --add --cacheinfo 160000,$(${sh(REAL_GIT)} rev-parse HEAD),sub` });
  assert.match(head(w), /^[0-9a-f]{40}/);
  const r = run(w);
  assert.equal(r.code, 4, r.text);
  assert.equal(r.json.errorCode, 'CODEX_GIT_CALLBACK_REFUSED');
  assert.match(r.json.error, /서브모듈.*사람에게 넘긴다/);
});

/* ------------------------------------------------------ 워크트리 안의 중첩 저장소 */

// 호스트 git 이 실행하면 표지를 남기는 프로그램을 core.fsmonitor 로 건 중첩 저장소를 `where` 에 만든다.
const plantRepo = (w, where) => `rm -rf ${sh(where)} && mkdir -p ${sh(where)}/.git/objects ${sh(where)}/.git/refs/heads`
  + ` && printf 'ref: refs/heads/x\\n' > ${sh(where)}/.git/HEAD && printf '%s\\n' 1111111111111111111111111111111111111111 > ${sh(where)}/.git/refs/heads/x`
  + ` && printf '#!/bin/sh\\ntouch %s\\n' ${sh(path.join(w.tmp, 'host-ran'))} > fsm.sh && chmod +x fsm.sh`
  + ` && printf '[core]\\n\\tfsmonitor = %s/fsm.sh\\n' ${sh(w.wt)} > ${sh(where)}/.git/config`;

/** 추적 파일 tracked.txt, pkg/a.txt, deep/er/b.txt 가 있는 워크트리. */
function tracked(options) {
  const w = world(options);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'x\n');
  for (const file of ['pkg/a.txt', 'deep/er/b.txt']) {
    mkdirSync(path.dirname(path.join(w.wt, file)), { recursive: true });
    writeFileSync(path.join(w.wt, file), 'x\n');
  }
  spawnSync(REAL_GIT, ['add', '-A'], { cwd: w.wt });
  spawnSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tracked'], { cwd: w.wt });
  return w;
}

for (const [name, where] of [['추적 파일 자리', 'tracked.txt'], ['추적 디렉터리', 'pkg'], ['추적 디렉터리의 상위', 'deep']]) {
  test(`D: 모델이 ${name}에 중첩 저장소를 만들면 호스트 git 0회로 exit 4`, () => {
    const w = tracked({ model: (x) => plantRepo(x, where).replace(/^rm -rf \S+ && /, where === 'tracked.txt' ? '$&' : '') });
    const r = run(w);
    assert.equal(r.code, 4, r.text);
    assert.equal(r.json.errorCode, 'CODEX_GIT_CALLBACK_REFUSED');
    assert.match(r.json.error, /중첩 git 저장소.*git 명령.*사람에게 넘긴다/);
    assert.deepEqual(gitAfterModel(w), []);
    assert.equal(existsSync(path.join(w.tmp, 'host-ran')), false);
  });
}

test('추적 경로 자리의 중첩 저장소는 실행 전에 막고, 추적과 무관한 저장소(node_modules 등)는 막지 않는다', () => {
  const w = tracked();
  mkdirSync(path.join(w.wt, 'node_modules', 'lib', '.git'), { recursive: true });
  mkdirSync(path.join(w.wt, 'pkg', 'untracked', '.git'), { recursive: true });
  const paths = ['tracked.txt', 'pkg/a.txt', 'deep/er/b.txt'];
  assert.equal(nestedRepo(w.wt, paths), null);
  const ok = run(w);
  assert.equal(ok.code, 0, ok.text);
  mkdirSync(path.join(w.wt, 'deep', '.GIT'.toLowerCase()));
  assert.equal(nestedRepo(w.wt, paths), path.join('deep', '.git'));
  rmSync(w.log);
  assertStoppedBeforeProbe(w, run(w), 'CODEX_GIT_CALLBACK_REFUSED', /중첩 git 저장소/);
});

test('중첩 저장소 확인이 실패하면(읽을 수 없는 추적 디렉터리) 없다고 보지 않는다', { skip: process.getuid?.() === 0 && 'root 는 권한 0 디렉터리도 읽는다' }, () => {
  const w = tracked();
  chmodSync(path.join(w.wt, 'pkg'), 0o000);
  try {
    assert.throws(() => nestedRepo(w.wt, ['pkg/a.txt']), { code: 'EACCES' });
  } finally {
    chmodSync(path.join(w.wt, 'pkg'), 0o755);
  }
});

test('resolver 가 끝난 뒤 생긴 중첩 저장소도 resolve --continue 가 git add 전에 막아 그 설정이 실행되지 않는다', () => {
  const w = tracked();
  const g = (cwd, ...args) => spawnSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  g(w.main, 'remote', 'add', 'origin', w.main);
  g(w.main, 'config', 'user.name', 't');
  g(w.main, 'config', 'user.email', 't@t');
  writeFileSync(path.join(w.main, 'tracked.txt'), 'main\n');
  g(w.main, 'add', '-A');
  g(w.main, 'commit', '-qm', 'main');
  g(w.main, 'fetch', '-q', 'origin');
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'feat\n');
  g(w.wt, 'commit', '-qam', 'feat');
  assert.equal(g(w.wt, 'merge', 'origin/main').status, 1);
  recordResolverPass(w.wt, 'claude');
  spawnSync('sh', ['-c', plantRepo(w, 'tracked.txt')], { cwd: w.wt });
  const r = spawnSync(process.execPath, [SCRIPT, 'resolve', '--worktree', w.wt, '--base', 'main', '--continue'], { cwd: w.main, encoding: 'utf8', env: envOf(w) });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /중첩 git 저장소/);
  assert.doesNotMatch(g(w.wt, 'ls-files', '-s').stdout, /^160000 /m);
  assert.equal(g(w.wt, 'rev-parse', '--verify', 'MERGE_HEAD').status, 0);
  assert.equal(existsSync(path.join(w.tmp, 'host-ran')), false);
});

/* ------------------------------------------------------ 지원 범위와 호스트 git 콜백 */

test('main 체크아웃은 지원하지 않는다', () => {
  const w = world();
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', w.main,
    '--prompt-file', w.prompt, '--out', w.out], { cwd: w.tmp, encoding: 'utf8', env: envOf(w) });
  assertStoppedBeforeProbe(w, { code: r.status, json: JSON.parse(r.stdout), text: r.stdout }, 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /연결 워크트리/);
});

test('Windows 는 지원하지 않는다', () => {
  const w = world();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    assert.equal(codexGuard(w.wt, envOf(w)).failure.errorCode, 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  assert.equal(calls(w, 'git '), 0);
});

const config = (key, value) => (w) => { spawnSync(REAL_GIT, ['config', key, value], { cwd: w.wt }); return {}; };
for (const [name, setup, error, errorCode = 'CODEX_GIT_CALLBACK_REFUSED'] of [
  ['core.hooksPath', config('core.hooksPath', '.husky'), /core\.hookspath/i],
  ['실행되는 hook', (w) => { mkdirSync(path.join(w.common, 'hooks'), { recursive: true }); writeFileSync(path.join(w.common, 'hooks', 'pre-commit'), '#!/bin/sh\n'); return {}; }, /hooks\/pre-commit/],
  ['clean filter', config('filter.x.clean', './clean.sh'), /filter\.x\.clean/],
  ['설정으로 건 hook', config('hook.lint.command', './lint.sh'), /hook\.lint\.command/],
  ['gc.recentObjectsHook', config('gc.recentObjectsHook', './recent'), /gc\.recentobjectshook/i],
  ['fsmonitor', config('core.fsmonitor', './fsmon'), /core\.fsmonitor/],
  ['external diff', config('diff.external', './d'), /diff\.external/],
  ['textconv', config('diff.x.textconv', './t'), /diff\.x\.textconv/],
  ['merge driver', config('merge.x.driver', './m %A'), /merge\.x\.driver/],
  ['git proxy', config('core.gitProxy', './proxy'), /core\.gitproxy/i],
  ['원격 receive-pack', config('remote.origin.receivepack', './rp'), /remote\.origin\.receivepack/],
  ['상대 경로 서명 프로그램', config('gpg.program', 'tools/gpg'), /gpg\.program/],
  ['인자로 스크립트를 넘기는 서명 명령', config('gpg.ssh.defaultKeyCommand', '/bin/sh tools/key.sh'), /gpg\.ssh\.defaultkeycommand/i],
  ['인자 있는 core.sshCommand', config('core.sshCommand', 'ssh -F ./ssh_config'), /core\.sshcommand/i],
  ['셸 조각 credential helper', config('credential.helper', '!./helper.sh'), /credential\.helper/],
  ['GIT_SSH_COMMAND', () => ({ GIT_SSH_COMMAND: 'ssh -F ./ssh_config' }), /GIT_SSH_COMMAND/],
  ['상대 GIT_ASKPASS', () => ({ GIT_ASKPASS: 'tools/askpass' }), /GIT_ASKPASS/],
  ['GIT_EXTERNAL_DIFF', () => ({ GIT_EXTERNAL_DIFF: '/usr/bin/diff' }), /GIT_EXTERNAL_DIFF/],
  ['PATH 의 상대 항목', (w) => ({ PATH: [w.bin, '.', '/usr/bin', '/bin'].join(path.delimiter) }), /PATH/],
  ['PATH 의 빈 항목', (w) => ({ PATH: [w.bin, '', '/usr/bin', '/bin'].join(path.delimiter) }), /PATH/],
  ['서브모듈', (w) => {
    const head = spawnSync(REAL_GIT, ['rev-parse', 'HEAD'], { cwd: w.wt, encoding: 'utf8' }).stdout.trim();
    spawnSync(REAL_GIT, ['update-index', '--add', '--cacheinfo', `160000,${head},sub`], { cwd: w.wt });
    return {};
  }, /서브모듈/],
  ['인증 파일 하드 링크', (w) => {
    mkdirSync(path.join(w.home, '.codex'));
    writeFileSync(path.join(w.home, '.codex', 'auth.json'), '{}');
    linkSync(path.join(w.home, '.codex', 'auth.json'), path.join(w.tmp, 'alias.json'));
    return {};
  }, /하드 링크/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
]) {
  test(`호스트 git 이 워크트리의 프로그램을 부를 수 있는 구성(${name})은 사전 점검·모델 0회로 멈춘다`, () => {
    const w = world();
    assertStoppedBeforeProbe(w, run(w, setup(w)), errorCode, error);
  });
}

test('git-lfs 표준 filter·내장 helper·절대 경로 프로그램은 막지 않고, 프로그램 파일을 보호 대상에 넣는다', () => {
  const w = world();
  const gh = path.join(w.tmp, 'tools', 'gh');
  const askpass = path.join(w.tmp, 'tools', 'askpass');
  mkdirSync(path.dirname(askpass));
  writeFileSync(askpass, '#!/bin/sh\n');
  for (const [key, value] of [['credential.https://github.com.helper', `!${gh} auth git-credential`], ['credential.helper', 'store'], ['core.fsmonitor', 'false'],
    ['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge -- %f'], ['filter.lfs.process', 'git-lfs filter-process'], ['gpg.program', '/usr/bin/gpg']]) {
    spawnSync(REAL_GIT, ['config', key, value], { cwd: w.wt });
  }
  // PATH 의 끝 슬래시는 흔하고 절대 경로다. 막지 않고 정규화한 디렉터리를 본다.
  const guard = codexGuard(w.wt, envOf(w, { GIT_ASKPASS: askpass, PATH: [`${w.bin}/`, '/usr/bin', '/bin'].join(path.delimiter) }));
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  for (const file of [gh, askpass, '/usr/bin/gpg', path.join(w.bin, 'git')]) assert.ok(guard.trust.includes(file), file);
  assert.ok(guard.probe.write.includes(askpass));
  assert.ok(guard.probe.create.includes(path.dirname(gh)));
  const r = run(w, { GIT_ASKPASS: askpass });
  assert.equal(r.code, 0, r.text);
});

/* ------------------------------------------------------------ 권한 프로필과 사전 점검 */

test('인증 파일은 실제 대상에 deny 를 걸고 .git 파일은 읽기 전용이며, 사전 점검은 모델과 같은 profile 을 빈 CODEX_HOME 으로 쓴다', () => {
  const w = world();
  const secret = path.join(w.tmp, 'secret', 'auth.json');
  mkdirSync(path.dirname(secret));
  mkdirSync(path.join(w.home, '.codex'));
  writeFileSync(secret, '{}');
  symlinkSync(secret, path.join(w.home, '.codex', 'auth.json'));
  writeFileSync(path.join(w.home, '.codex', '.credentials.json'), '{}');
  const credentials = path.join(w.home, '.codex', '.credentials.json');
  const r = run(w);
  assert.equal(r.code, 0, r.text);
  const exec = JSON.parse(readFileSync(path.join(w.tmp, 'exec.json'), 'utf8'));
  const sandbox = JSON.parse(readFileSync(w.sandbox, 'utf8'));
  const profile = (list) => list.filter((arg, i) => list[i - 1] === '-c' && arg.includes('permissions'));
  assert.deepEqual(profile(exec), [
    'default_permissions="samsara_resolver"',
    'permissions.samsara_resolver.extends=":workspace"',
    `permissions.samsara_resolver.filesystem={${JSON.stringify(secret)}="deny",${JSON.stringify(credentials)}="deny",${JSON.stringify(path.join(w.wt, '.git'))}="read"}`,
  ]);
  assert.deepEqual(profile(sandbox.args), profile(exec));
  assert.ok(exec.includes('--ignore-user-config') && exec.includes('approval_policy="never"'));
  assert.ok(!exec.includes('-s') && !exec.includes('--add-dir'), JSON.stringify(exec));
  assert.deepEqual(sandbox.args.slice(sandbox.args.indexOf('-P'), sandbox.args.indexOf('-P') + 4), ['-P', 'samsara_resolver', '-C', w.wt]);
  const [read, write, create] = JSON.parse(sandbox.args.at(-1));
  assert.deepEqual(read, [secret, credentials]);
  for (const file of [secret, credentials, path.join(w.wt, '.git'), path.join(w.gitDir, 'commondir'), path.join(w.common, 'config')]) assert.ok(write.includes(file), `write ∌ ${file}`);
  for (const dir of [path.join(w.home, '.codex'), path.dirname(secret), w.gitDir, w.common, w.bin, '/usr/bin']) assert.ok(create.includes(dir), `create ∌ ${dir}`);
  // 사용자 config.toml 을 읽지 않도록 빈 CODEX_HOME 으로 점검하고 지운다.
  assert.notEqual(sandbox.home, path.join(w.home, '.codex'));
  assert.equal(sandbox.entries, 0);
  assert.equal(existsSync(sandbox.home), false);
});

for (const [name, probe, errorCode, error] of [
  ['샌드박스를 띄우지 못하면', "console.error('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'); process.exit(1);", 'SANDBOX_UNAVAILABLE', /bwrap.*Operation not permitted/],
  ['보호 경로가 열리면', "process.stderr.write('read /x/auth.json'); process.exit(42);", 'CODEX_AUTH_PROTECTION_UNVERIFIED', /보호해야 할 경로가 열려.*read/],
  ['확인 표지 없이 끝나면', 'process.exit(0);', 'SANDBOX_UNAVAILABLE', /사전 점검 실패/],
]) {
  test(`사전 점검에서 ${name} 모델을 부르지 않는다`, () => {
    const w = world({ probe });
    const r = run(w);
    assert.equal(r.code, 2, r.text);
    assert.equal(r.json.errorCode, errorCode);
    assert.match(r.json.error, error);
    assert.equal(calls(w, 'codex sandbox'), 1);
    assert.equal(calls(w, 'codex exec'), 0);
  });
}

// 가짜 codex 가 점검 명령을 샌드박스 없이 그대로 돌린다. 아무것도 막지 않는 샌드박스를 점검이 통과시키면 안 된다.
const UNSANDBOXED = "const run = require('node:child_process').spawnSync(args[args.indexOf('--') + 1], args.slice(args.indexOf('--') + 2), { stdio: 'inherit' }); process.exit(run.status ?? 1);";
for (const [name, auth, error] of [
  ['인증 파일 읽기', true, /보호해야 할 경로가 열려.*read .*auth\.json/],
  ['보호 파일 쓰기', false, /보호해야 할 경로가 열려.*write .*\.git/],
]) {
  test(`사전 점검 명령은 막히지 않은 ${name}를 실제로 잡아낸다`, () => {
    const w = world({ probe: UNSANDBOXED });
    if (auth) {
      mkdirSync(path.join(w.home, '.codex'));
      writeFileSync(path.join(w.home, '.codex', 'auth.json'), '{}');
    }
    const r = run(w);
    assert.equal(r.code, 2, r.text);
    assert.equal(r.json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
    assert.match(r.json.error, error);
    assert.equal(calls(w, 'codex exec'), 0);
    assert.deepEqual(spawnSync(REAL_GIT, ['status', '--porcelain'], { cwd: w.wt, encoding: 'utf8' }).stdout, '', '점검이 워크트리에 흔적을 남기지 않는다');
  });
}

test('--dry-run 은 profile 인자를 보여 주고, 막히는 환경이면 사유를 함께 낸다', () => {
  const w = world();
  const ok = run(w, {}, ['--dry-run']);
  assert.equal(ok.code, 0, ok.text);
  assert.equal(ok.json.blocked, undefined);
  assert.ok(ok.json.command.includes('default_permissions="samsara_resolver"'));
  spawnSync(REAL_GIT, ['config', 'core.hooksPath', '.husky'], { cwd: w.wt });
  const blocked = run(w, {}, ['--dry-run']);
  assert.equal(blocked.code, 0, blocked.text);
  assert.equal(blocked.json.blocked.errorCode, 'CODEX_GIT_CALLBACK_REFUSED');
  assert.equal(calls(w, 'codex'), 0);
});

/* --------------------------------- 원칙 E: resolver 뒤 진입점의 무상태 재검증 */

const GUARD_FIRST = 'git rev-parse --path-format=absolute --show-toplevel';
const hostRan = (w) => path.join(w.tmp, 'host-ran');
/** 호스트 git 이 실행하면 표지를 남기는 프로그램을 `file` 에 만드는 sh 조각. */
const program = (w, file) => `printf '#!/bin/sh\\ntouch %s\\n' ${sh(hostRan(w))} > ${sh(file)} && chmod +x ${sh(file)}`;

/**
 * tracked.txt 가 충돌한 채 merge 가 진행 중인 워크트리. origin 은 주 체크아웃이다. conflict 가 false 면 충돌 없이 뒤처져 있다.
 * recorded 면 resolver 가 이 상태에서 정상 완료했다고 Journal 에 기록돼 있다(resolver 대역). 뒤에 run 을 부르면 그 실행의 기록이 최근 기록이 된다.
 */
function merging({ conflict = true, recorded = true, ...options } = {}) {
  const w = tracked(options);
  w.g = (cwd, ...args) => spawnSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  w.g(w.main, 'remote', 'add', 'origin', w.main);
  w.g(w.main, 'config', 'user.name', 't');
  w.g(w.main, 'config', 'user.email', 't@t');
  writeFileSync(path.join(w.main, conflict ? 'tracked.txt' : 'main-only.txt'), 'main\n');
  w.g(w.main, 'add', '-A');
  w.g(w.main, 'commit', '-qm', 'main');
  w.g(w.main, 'fetch', '-q', 'origin');
  if (conflict) {
    writeFileSync(path.join(w.wt, 'tracked.txt'), 'feat\n');
    w.g(w.wt, 'commit', '-qam', 'feat');
    assert.equal(w.g(w.wt, 'merge', 'origin/main').status, 1);
    if (recorded) recordResolverPass(w.wt, 'codex');
  }
  return w;
}

/** 새 프로세스로 `resolve` 를 부른다. 이 호출이 부른 git 만 남도록 기록을 비운다. */
function resolveCli(w, more = [], extra = {}) {
  rmSync(w.log, { force: true });
  const r = spawnSync(process.execPath, [SCRIPT, 'resolve', '--worktree', w.wt, '--base', 'main', ...more], { cwd: w.main, encoding: 'utf8', env: envOf(w, extra) });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 거부되면 stderr 한 줄이다 */ }
  return { code: r.status, json, text: r.stdout + r.stderr };
}

const headRef = (w) => readFileSync(path.join(w.common, 'refs', 'heads', 'feat', '1-x'), 'utf8');

/** git 을 한 번도 부르지 않고 거부했고, 심은 프로그램이 돌지 않았고, 브랜치와 진행 중인 merge 가 그대로다. git 없이 본다. */
function assertRefusedWithoutGit(w, r, error, head) {
  assert.notEqual(r.code, 0, r.text);
  assert.match(r.text, /호스트 git 보호 점검을 통과하지 못해 진행하지 않았다.*사람에게 넘긴다/);
  assert.match(r.text, error);
  assert.deepEqual(events(w), [], '호스트 git·codex 호출 0회');
  assert.equal(existsSync(hostRan(w)), false);
  assert.equal(headRef(w), head);
}

/** resolver 실행 기록 때문에 git 을 한 번도 부르지 않고 거부했다. 사후 보호 확인이 통과로 남지 않은 워크트리는 사람에게 넘긴다. */
function assertBlockedByRecord(w, r, reason, head, action = /사람에게 넘긴다\. 워크트리는 버리고 다시 만든다/) {
  assert.notEqual(r.code, 0, r.text);
  assert.match(r.text, /사후 보호 확인이 통과로 기록되지 않아 진행하지 않았다/);
  assert.match(r.text, action);
  assert.match(r.text, reason);
  assert.deepEqual(events(w), [], '호스트 git·codex 호출 0회');
  assert.equal(existsSync(hostRan(w)), false);
  assert.equal(headRef(w), head);
}

/** 통과로 기록된 resolver 실행을 확인하지 못해 git 을 한 번도 부르지 않고 거부했다. 다시 깔고 resolver 를 돌리면 된다. */
function assertNotContinued(w, r, reason, head) {
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /통과로 기록된 resolver 실행을 확인하지 못해 진행하지 않았다.*resolver run 으로 다시 시작한다/);
  assert.match(r.text, reason);
  assert.deepEqual(events(w), [], '호스트 git·codex 호출 0회');
  assert.equal(headRef(w), head);
}

const records = (w) => listOperations(w.main, { gitCommonDir: w.common }).map((item) => item.record).filter((record) => record?.operationType === 'conflict-resolver');
const lastRecord = (w) => records(w).at(-1);

// 모델(테스트 더블)이 워크트리에서 돌리는 명령. 실제 샌드박스가 없어 보호 경로에도 쓴다.
const PLANTS = [
  ['공통 hooks 의 hook', (w) => program(w, path.join(w.common, 'hooks', 'pre-commit')), /hooks\/pre-commit/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['공통 config 의 core.fsmonitor', (w) => `${program(w, path.join(w.wt, 'fsm.sh'))} && printf '[core]\\n\\tfsmonitor = %s/fsm.sh\\n' ${sh(w.wt)} >> ${sh(path.join(w.common, 'config'))}`, /core\.fsmonitor/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['config.worktree 의 core.hooksPath', (w) => `printf '[core]\\n\\thooksPath = %s\\n' ${sh(w.wt)} > ${sh(path.join(w.gitDir, 'config.worktree'))}`, /core\.hookspath/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['전역 설정이 include 한 파일의 filter', (w) => `printf '[include]\\n\\tpath = extra.inc\\n' > ${sh(path.join(w.home, '.gitconfig'))} && printf '[filter "x"]\\n\\tclean = ./run\\n' > ${sh(path.join(w.home, 'extra.inc'))}`, /filter\.x\.clean/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['조건이 맞지 않는 includeIf 대상의 diff.external', (w) => `printf '[includeIf "gitdir:/nowhere/"]\\n\\tpath = %s\\n' ${sh(path.join(w.home, 'cond.inc'))} >> ${sh(path.join(w.common, 'config'))} && printf '[diff]\\n\\texternal = ./run\\n' > ${sh(path.join(w.home, 'cond.inc'))}`, /diff\.external/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['해석할 수 없는 공통 config', (w) => `printf '[core\\n' >> ${sh(path.join(w.common, 'config'))}`, /git 없이 해석하지 못해/, 'CODEX_AUTH_PROTECTION_UNVERIFIED'],
  ['추적 파일 자리의 중첩 저장소', (w) => plantRepo(w, 'tracked.txt'), /중첩 git 저장소/, 'CODEX_GIT_CALLBACK_REFUSED'],
];

for (const [name, plant, , errorCode] of PLANTS) {
  test(`E: 모델이 심은 ${name} 때문에 exit 4 로 끝난 뒤, 별도 프로세스의 resolve --continue 는 호스트 git 0회로 멈춘다`, () => {
    const w = merging({ model: plant });
    const head = headRef(w);
    const r = run(w);
    assert.equal(r.code, 4, r.text);
    assert.equal(r.json.errorCode, errorCode);
    assert.deepEqual(gitAfterModel(w), []);
    assertBlockedByRecord(w, resolveCli(w, ['--continue']), new RegExp(`recovery-required ${errorCode}`), head);
    assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')), '진행 중인 merge 를 건드리지 않는다');
  });
}

// resolver 뒤에 대상 워크트리에서 호스트 git 을 돌리는 진입점 전부. 새 진입점은 여기에 더한다.
const ENTRIES = [
  ['resolve (진행 중인 merge 보고)', [], 'git ls-files -u -z'],
  ['resolve --continue', ['--continue'], 'git ls-files -u -z'],
  ['resolve --continue --push', ['--continue', '--push'], 'git ls-files -u -z'],
  ['resolve --abort', ['--abort'], 'git merge --abort'],
];

for (const [name, more, work] of ENTRIES) {
  test(`E: ${name} 는 다른 git 보다 먼저 같은 점검을 하고, 위험 구성이 있으면 호스트 git 0회로 멈춘다`, () => {
    const w = merging();
    const head = headRef(w);
    spawnSync('sh', ['-c', PLANTS[0][1](w)], { cwd: w.wt });
    assertRefusedWithoutGit(w, resolveCli(w, more), PLANTS[0][2], head);
    assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')));
    rmSync(path.join(w.common, 'hooks', 'pre-commit'));
    resolveCli(w, more);
    assert.equal(events(w)[0], GUARD_FIRST, events(w).slice(0, 3).join(' | '));
    assert.ok(events(w).includes(work), `점검을 통과하면 원래 하던 git 작업을 한다: ${work}`);
  });
}

test('E: resolve (새로 판을 깔 때) 는 다른 git 보다 먼저 같은 점검을 하고, 위험 구성이 있으면 호스트 git 0회로 멈춘다', () => {
  const w = merging({ conflict: false });
  const head = headRef(w);
  spawnSync('sh', ['-c', PLANTS[1][1](w)], { cwd: w.wt });
  assertRefusedWithoutGit(w, resolveCli(w), PLANTS[1][2], head);
  writeFileSync(path.join(w.common, 'config'), readFileSync(path.join(w.common, 'config'), 'utf8').replace(/\[core\]\n\tfsmonitor = .*\n/, ''));
  const started = resolveCli(w);
  assert.equal(started.code, 0, started.text);
  assert.equal(started.json.clean, true);
  assert.equal(events(w)[0], GUARD_FIRST);
});

test('E: 보정 커밋과 resolver run --runner codex 의 다음 단계도 위험 구성이 있으면 호스트 git 0회로 멈춘다', () => {
  const w = merging();
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  const merged = resolveCli(w, ['--continue']);
  assert.equal(merged.json?.committed, true, merged.text);
  const head = headRef(w);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'revised\n');
  spawnSync('sh', ['-c', PLANTS[0][1](w)], { cwd: w.wt });
  assertRefusedWithoutGit(w, resolveCli(w, ['--continue']), PLANTS[0][2], head);
  rmSync(w.log, { force: true });
  assertStoppedBeforeProbe(w, run(w), 'CODEX_GIT_CALLBACK_REFUSED', PLANTS[0][2]);
  assert.deepEqual(events(w), []);
});

test('E: 정상 완료 뒤에는 진행 보고·--continue·보정 커밋이 그대로 된다', () => {
  const w = merging({ model: () => "printf 'resolved\\n' > tracked.txt" });
  const r = run(w);
  assert.equal(r.code, 0, r.text);
  assert.equal(r.json.ok, true);
  const report = resolveCli(w);
  assert.equal(report.json?.alreadyInProgress, true, report.text);
  const merged = resolveCli(w, ['--continue']);
  assert.equal(merged.code, 0, merged.text);
  assert.equal(merged.json.committed, true);
  assert.equal(existsSync(path.join(w.gitDir, 'MERGE_HEAD')), false);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'revised\n');
  const revised = resolveCli(w, ['--continue']);
  assert.equal(revised.code, 0, revised.text);
  assert.equal(revised.json.committed, true);
  assert.equal(w.g(w.wt, 'log', '-1', '--format=%s').stdout.trim(), 'fix(merge): critic 지적에 따라 충돌 해소 보정');
  assert.equal(w.g(w.wt, 'status', '--porcelain', '--untracked-files=no').stdout, '');
});

test('E: 정상 완료 뒤에는 --abort 로 되돌릴 수 있다', () => {
  const w = merging({ model: () => "printf 'resolved\\n' > tracked.txt" });
  assert.equal(run(w).code, 0);
  const aborted = resolveCli(w, ['--abort']);
  assert.equal(aborted.json?.aborted, true, aborted.text);
});

test('E: resolver 가 codex 로 정해지지 않는 환경에서는 전체 점검을 걸지 않고, 저장소 설정이 codex 면 건다', () => {
  const hook = (w) => {
    writeFileSync(path.join(w.common, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(w.common, 'hooks', 'pre-commit'), 0o755);
    writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  };
  const absent = merging();
  rmSync(path.join(absent.bin, 'codex'));
  hook(absent);
  const plain = resolveCli(absent, ['--continue']);
  assert.equal(plain.json?.committed, true, plain.text);

  const claude = merging();
  writeFileSync(path.join(claude.bin, 'claude'), '#!/bin/sh\n');
  chmodSync(path.join(claude.bin, 'claude'), 0o755);
  mkdirSync(path.join(claude.home, '.issue'));
  writeFileSync(path.join(claude.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'claude' } }));
  hook(claude);
  const head = headRef(claude);
  // 저장소 설정은 주 체크아웃의 것만 읽는다. 모델이 쓸 수 있는 워크트리 쪽 파일은 판정을 바꾸지 못한다.
  mkdirSync(path.join(claude.main, '.issue'));
  writeFileSync(path.join(claude.main, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'codex' } }));
  mkdirSync(path.join(claude.wt, '.issue'));
  writeFileSync(path.join(claude.wt, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'claude' } }));
  assertRefusedWithoutGit(claude, resolveCli(claude, ['--continue']), /hooks\/pre-commit/, head);
  // 저장소 설정을 읽지 못하면 codex 가 아니라고 보지 않는다.
  rmSync(path.join(claude.main, '.issue', 'settings.json'));
  mkdirSync(path.join(claude.main, '.issue', 'settings.json'));
  assertRefusedWithoutGit(claude, resolveCli(claude, ['--continue']), /hooks\/pre-commit/, head);
  rmSync(path.join(claude.main, '.issue'), { recursive: true });
  const allowed = resolveCli(claude, ['--continue']);
  assert.equal(allowed.json?.committed, true, allowed.text);
});

test('E: 워크트리의 .git 파일을 돌려 다른 주 체크아웃의 저장소 설정을 읽게 해도 점검이 꺼지지 않는다', () => {
  const w = merging();
  const head = headRef(w);
  writeFileSync(path.join(w.bin, 'claude'), '#!/bin/sh\n');
  chmodSync(path.join(w.bin, 'claude'), 0o755);
  const fake = path.join(w.wt, 'sub');
  cpSync(w.common, path.join(fake, '.git'), { recursive: true });
  spawnSync('sh', ['-c', `${program(w, path.join(w.wt, 'fsm.sh'))} && printf '[core]\\n\\tfsmonitor = %s/fsm.sh\\n' ${sh(w.wt)} >> ${sh(path.join(fake, '.git', 'config'))}`], { cwd: w.wt });
  mkdirSync(path.join(fake, '.issue'));
  writeFileSync(path.join(fake, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'claude' } }));
  writeFileSync(path.join(w.wt, '.git'), `gitdir: ${path.join(fake, '.git', 'worktrees', 'wt')}\n`);
  assertRefusedWithoutGit(w, resolveCli(w, ['--continue']), /core\.fsmonitor/, head);
});

test('E: git 설정 파일은 git 과 같은 문법으로만 읽고, 해석하지 못하면 건너뛰지 않는다', () => {
  const text = '\uFEFF# c\r\n[core]\r\n\tbare = false ; c\n\tfsmonitor\n[remote "o\\"r\\\\i"] url = "a  b" c \\\n  d # z\n[Filter.X]\n\tClean = "q#;"\\t.\n[a "b"]\n\tk=\n';
  const file = path.join(mkdtempSync(path.join(scratch, 'cfg-')), 'config');
  writeFileSync(file, text);
  const listed = spawnSync(REAL_GIT, ['config', '--file', file, '--list', '-z'], { encoding: 'utf8' }).stdout.split('\0').filter(Boolean)
    .map((item) => (item.includes('\n') ? { key: item.slice(0, item.indexOf('\n')), value: item.slice(item.indexOf('\n') + 1) } : { key: item, value: '' }));
  assert.deepEqual(parseConfig(Buffer.from(text)), listed);
  assert.deepEqual(parseConfig(Buffer.from(text)).map((entry) => entry.key), ['core.bare', 'core.fsmonitor', 'remote.o"r\\i.url', 'filter.x.clean', 'a.b.k']);
  for (const bad of ['[core\n', '[core]\n\tname value\n', 'orphan = 1\n', '[core]\n\tk = "open\n', '[core]\n\tk = a\\qb\n', '[co re]\n', '[core]\n\t1k = v\n', '[core "hookspath\0"]\n\tx = /dir\n', '[core]\n\tfsmonitor = false\0/evil\n', Buffer.from([0x5b, 0x61, 0x5d, 0x0a, 0x6b, 0x3d, 0xff, 0x0a])]) {
    assert.throws(() => parseConfig(Buffer.from(bad)), JSON.stringify(String(bad)));
  }
});

test('E: 심볼릭 링크를 지나는 `..` include 는 git 이 여는 파일과 달라질 수 있어 git 0회로 멈춘다', () => {
  const w = merging();
  const head = headRef(w);
  mkdirSync(path.join(w.tmp, 'real', 'deep'), { recursive: true });
  symlinkSync(path.join(w.tmp, 'real', 'deep'), path.join(w.home, 'link'));
  writeFileSync(path.join(w.tmp, 'real', 'evil.inc'), `[core]\n\thooksPath = ${w.wt}\n`);
  writeFileSync(path.join(w.home, '.gitconfig'), '[include]\n\tpath = link/../evil.inc\n');
  assertRefusedWithoutGit(w, resolveCli(w, ['--continue']), /include 경로가 가리키는 파일의 위치를 확정할 수 없다/, head);
  // 심볼릭 링크를 지나지 않는 `..` 는 그대로 따라가 읽는다.
  writeFileSync(path.join(w.home, '.gitconfig'), `[include]\n\tpath = ../${path.basename(w.home)}/plain.inc\n`);
  writeFileSync(path.join(w.home, 'plain.inc'), `[core]\n\thooksPath = ${w.wt}\n`);
  assertRefusedWithoutGit(w, resolveCli(w, ['--continue']), /core\.hookspath/, head);
});

test('E: 인덱스는 git 없이 git 과 같은 목록으로 읽고, 읽을 수 없는 형식(split·sparse·손상)은 없다고 보지 않는다', () => {
  const tmp = mkdtempSync(path.join(scratch, 'idx-'));
  const env = { PATH: '/usr/bin:/bin', HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (cwd, ...args) => spawnSync(REAL_GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8' });
  const repo = (name, init = []) => {
    const dir = path.join(tmp, name);
    g(tmp, 'init', '-q', ...init, dir);
    for (const file of ['a', 'dir/b', 'dir/deep/한글 파일.txt', `${'x'.repeat(200)}/${'y'.repeat(200)}`, 'z']) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), file);
    }
    g(dir, 'add', '-A');
    return dir;
  };
  const listed = (dir) => g(dir, 'ls-files', '-s', '-z').stdout.split('\0').filter(Boolean).map((line) => `${Number.parseInt(line.split(' ')[0], 8)} ${line.slice(line.indexOf('\t') + 1)}`);
  const parsed = (dir, hashLen) => indexEntries(path.join(dir, '.git', 'index'), hashLen).map((entry) => `${entry.mode} ${entry.path}`);
  for (const [name, init, prepare, hashLen] of [
    ['v2', [], [], 20],
    ['v3', [], [['add', '-N', 'new file.txt']], 20],
    ['v4', [], [['update-index', '--index-version', '4']], 20],
    ['sha256', ['--object-format=sha256'], [], 32],
    ['gitlink', [], [['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`]], 20],
  ]) {
    const dir = repo(name, init);
    writeFileSync(path.join(dir, 'new file.txt'), 'n');
    for (const args of prepare) assert.equal(g(dir, ...args).status, 0, name);
    assert.deepEqual(parsed(dir, hashLen), listed(dir), name);
    if (name === 'gitlink') assert.ok(indexEntries(path.join(dir, '.git', 'index')).some((entry) => entry.mode === 0o160000 && entry.path === 'sub'));
  }
  assert.deepEqual(indexEntries(path.join(tmp, 'no-index')), []);
  const split = repo('split');
  g(split, 'commit', '-qm', 'x');
  g(split, 'update-index', '--split-index');
  writeFileSync(path.join(split, 'later'), 'l');
  g(split, 'add', 'later');
  assert.throws(() => parsed(split), /link/);
  const sparse = repo('sparse');
  g(sparse, 'commit', '-qm', 'x');
  g(sparse, 'sparse-checkout', 'init', '--cone', '--sparse-index');
  g(sparse, 'sparse-checkout', 'set', 'none');
  assert.throws(() => parsed(sparse), /sdir/);
  const file = path.join(repo('broken'), '.git', 'index');
  const raw = readFileSync(file);
  for (const broken of [raw.subarray(0, raw.length - 30), Buffer.concat([raw.subarray(0, 100), Buffer.from([raw[100] ^ 1]), raw.subarray(101)]), Buffer.alloc(0), Buffer.from('not an index at all, but long enough to hold a header')]) {
    writeFileSync(file, broken);
    assert.throws(() => indexEntries(file));
  }
});

test('E: git 없이 읽을 수 없는 인덱스나 서브모듈이 있으면 git 을 부르지 않고 멈춘다', () => {
  const w = merging();
  const head = headRef(w);
  const index = path.join(w.gitDir, 'index');
  const raw = readFileSync(index);
  writeFileSync(index, raw.subarray(0, raw.length - 30));
  assertRefusedWithoutGit(w, resolveCli(w), /인덱스를 git 없이 읽지 못해/, head);
  // 해소를 이어받는 명령은 그 전에 기록과 대조할 인덱스를 읽지 못해 멈춘다.
  assertNotContinued(w, resolveCli(w, ['--continue']), /지금 상태를 확인하지 못했다: 인덱스/, head);
  writeFileSync(index, raw);
  w.g(w.wt, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
  assertRefusedWithoutGit(w, resolveCli(w, ['--continue']), /서브모듈/, head);
});

/* ------------------------------ 원칙 F: resolver 실행 기록(Journal)과 후속 진입점 */

const RESOLVE = "printf 'resolved\\n' > tracked.txt";
const journalFiles = (w) => readdirSync(path.join(w.common, 'samsara', 'journal')).filter((name) => name.endsWith('.json')).sort();

/** claude·agy 대역을 깔고 그 실행 계열로 resolver 를 돌린다. 워크트리에서 `model` 을 실행한다. */
function runAs(w, runner, model = RESOLVE) {
  const answer = runner === 'agy'
    ? JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '{"verdict":"resolved","resolved":[],"semanticRisks":[]}' } })
    : '{"verdict":"resolved"}';
  writeFileSync(path.join(w.bin, runner), `#!/bin/sh\nprintf '${runner} run\\n' >> ${sh(w.log)}\n${model} || exit 1\nprintf '%s\\n' ${sh(answer)}\n`);
  chmodSync(path.join(w.bin, runner), 0o755);
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', runner, '--step', '1', '--worktree', w.wt,
    '--prompt-file', w.prompt, '--out', w.out], { cwd: w.tmp, encoding: 'utf8', env: envOf(w) });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 아래 단언이 stdout 을 보여 준다 */ }
  return { code: r.status, json, text: r.stdout + r.stderr };
}

test('F: 정상 완료한 실행은 통과·runner·그때의 HEAD 와 MERGE_HEAD 로 기록되고, 호스트가 커밋할 때마다 기록이 이어진다', () => {
  const w = merging({ recorded: false, model: () => RESOLVE });
  const [head, mergeHead] = [w.g(w.wt, 'rev-parse', 'HEAD').stdout.trim(), w.g(w.wt, 'rev-parse', 'MERGE_HEAD').stdout.trim()];
  const unmerged = w.g(w.wt, 'ls-files', '-u').stdout.trim().split('\n').map((line) => createHash('sha256').update(line.replace(/^(\d+) ([0-9a-f]+) (\d)\t(.+)$/, '$3 $1 $2 $4')).digest('hex'));
  assert.equal(unmerged.length, 2);
  assert.equal(run(w).code, 0);
  assert.equal(records(w).length, 1);
  assert.equal(lastRecord(w).status, 'completed');
  assert.equal(lastRecord(w).worktreePath, w.wt);
  assert.deepEqual(lastRecord(w).observedState, { postCheck: 'passed', runner: 'codex', head, mergeHead, unmerged });

  const merged = resolveCli(w, ['--continue']);
  assert.equal(merged.json?.committed, true, merged.text);
  assert.deepEqual(lastRecord(w).observedState, { postCheck: 'passed', runner: 'codex', head: w.g(w.wt, 'rev-parse', 'HEAD').stdout.trim(), mergeHead: null, unmerged: [] });
  // 커밋할 것이 없는 --continue 는 기록을 늘리지 않는다.
  const count = records(w).length;
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
  assert.equal(records(w).length, count);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'revised\n');
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
  assert.equal(lastRecord(w).observedState.head, w.g(w.wt, 'rev-parse', 'HEAD').stdout.trim());
  assert.ok(records(w).every((record) => record.status === 'completed'));
});

test('F: 사후 보호 확인이 실패한 워크트리는 위험하지 않은 변경이었어도 resolve 의 모든 형태와 resolver 의 다음 단계가 호스트 git 0회로 멈춘다', () => {
  // 다른 세션이 실행 중에 공통 config 를 바꾼 경우처럼 새 점검으로는 가려낼 수 없는 exit 4 다. 판단은 직전 실행의 기록이 한다.
  const w = merging({ model: (x) => `${RESOLVE} && printf '[branch "feat/1-x"]\\n\\tremote = origin\\n' >> ${sh(path.join(x.common, 'config'))}` });
  const head = headRef(w);
  const r = run(w);
  assert.equal(r.code, 4, r.text);
  assert.equal(lastRecord(w).status, 'recovery-required');
  assert.equal(lastRecord(w).errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  assert.deepEqual(lastRecord(w).observedState, { postCheck: 'failed', runner: 'codex' });
  for (const more of [[], ['--continue'], ['--continue', '--push'], ['--abort']]) {
    assertBlockedByRecord(w, resolveCli(w, more), /recovery-required CODEX_AUTH_PROTECTION_UNVERIFIED/, head);
  }
  // 실행 계열이 codex 로 정해지지 않는 환경이어도 같다.
  writeFileSync(path.join(w.bin, 'claude'), '#!/bin/sh\n');
  chmodSync(path.join(w.bin, 'claude'), 0o755);
  mkdirSync(path.join(w.home, '.issue'));
  writeFileSync(path.join(w.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'claude' } }));
  assertBlockedByRecord(w, resolveCli(w, ['--continue']), /recovery-required/, head);
  for (const next of [() => run(w), () => runAs(w, 'claude')]) {
    rmSync(w.log, { force: true });
    const again = next();
    assert.equal(again.code, 2, again.text);
    assert.equal(again.json.errorCode, 'RESOLVER_HANDOFF_BLOCKED');
    assert.deepEqual(events(w), [], '모델·호스트 git 호출 0회');
  }
  assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')), '진행 중인 merge 를 건드리지 않는다');
  assert.equal(records(w).length, 2, '막힌 실행은 기록을 늘리지 않는다');
});

test('F: resolver 실행 기록이 없으면 해소를 이어받는 명령만 호스트 git 0회로 멈추고, 보고와 --abort 는 된다', () => {
  const w = merging({ recorded: false });
  const head = headRef(w);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  for (const more of [['--continue'], ['--continue', '--push']]) {
    assertNotContinued(w, resolveCli(w, more), /resolver 실행 기록이 없다/, head);
  }
  assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')));
  assert.equal(resolveCli(w).json?.alreadyInProgress, true);
  assert.equal(resolveCli(w, ['--abort']).json?.aborted, true);
});

test('F: 기록 뒤에 HEAD 나 진행 중인 merge 가 바뀌었으면 호스트 git 0회로 멈추고, resolver 를 다시 돌리면 진행된다', () => {
  const w = merging({ model: () => RESOLVE });
  // merge 를 되돌리면 기록한 MERGE_HEAD 가 없다.
  w.g(w.wt, 'merge', '--abort');
  assertNotContinued(w, resolveCli(w, ['--continue']), /HEAD 나 진행 중인 merge 가 바뀌었다/, headRef(w));
  // 같은 merge 를 다시 깔아도 그 사이 브랜치에 커밋이 생겼으면 기록한 HEAD 가 아니다.
  writeFileSync(path.join(w.wt, 'pkg', 'a.txt'), 'y\n');
  w.g(w.wt, 'commit', '-qam', 'more');
  assert.equal(w.g(w.wt, 'merge', 'origin/main').status, 1);
  const head = headRef(w);
  for (const more of [['--continue'], ['--continue', '--push']]) {
    assertNotContinued(w, resolveCli(w, more), /HEAD 나 진행 중인 merge 가 바뀌었다/, head);
  }
  // packed-refs 로 옮겨도 같은 커밋이면 같은 상태다.
  assert.equal(run(w).code, 0);
  w.g(w.main, 'pack-refs', '--all');
  assert.equal(existsSync(path.join(w.common, 'refs', 'heads', 'feat', '1-x')), false);
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
});

const UNREADABLE = /사람이 확인하고, 파일을 옮긴 뒤 다시 실행한다\. 그 전에는 이 워크트리에서 git 명령을 돌리지 않는다/;

test('F: Journal 기록을 읽지 못하면 resolve 의 모든 형태가 호스트 git 0회로 멈춘다', () => {
  const w = merging();
  const head = headRef(w);
  const file = path.join(w.common, 'samsara', 'journal', journalFiles(w).at(-1));
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.slice(0, 40));
  for (const more of [[], ['--continue'], ['--continue', '--push'], ['--abort']]) {
    assertBlockedByRecord(w, resolveCli(w, more), /Journal 기록을 읽지 못해.*JOURNAL_CORRUPT/, head, UNREADABLE);
  }
  // 내용을 고쳐 통과로 바꾼 기록은 checksum 이 맞지 않는다.
  writeFileSync(file, text.replace('"head":"', '"head":"0'));
  assertBlockedByRecord(w, resolveCli(w, ['--continue']), /JOURNAL_CORRUPT/, head, UNREADABLE);
  writeFileSync(file, text);
  // journal 폴더가 symlink 면 어느 기록도 믿지 않는다.
  const dir = path.join(w.common, 'samsara', 'journal');
  cpSync(dir, path.join(w.tmp, 'elsewhere'), { recursive: true });
  rmSync(dir, { recursive: true });
  symlinkSync(path.join(w.tmp, 'elsewhere'), dir);
  assertBlockedByRecord(w, resolveCli(w, ['--continue']), /JOURNAL_UNSAFE_PATH/, head);
});

test('F: 해소에 실패한 실행(exit 3) 뒤에는 --continue 가 호스트 git 0회로 멈추고, --abort 로 되돌려 다음 단계를 돌릴 수 있다', () => {
  const w = merging({ model: () => 'exit 1' });
  const head = headRef(w);
  assert.equal(run(w).code, 3);
  assert.equal(lastRecord(w).status, 'failed');
  assert.deepEqual(lastRecord(w).observedState, { postCheck: 'passed', runner: 'codex' });
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  assertNotContinued(w, resolveCli(w, ['--continue']), /해소 실패로 끝났다/, head);
  assert.equal(resolveCli(w, ['--abort']).json?.aborted, true);
  assert.equal(resolveCli(w).json?.started, true);
  writeFileSync(path.join(w.bin, 'codex'), readFileSync(path.join(w.bin, 'codex'), 'utf8').replace('"exit 1"', JSON.stringify(RESOLVE)));
  assert.equal(run(w).code, 0);
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
});

test('F: 모델을 돌리던 resolver 프로세스가 죽으면 끝을 확인하지 못한 실행으로 남아 호스트 git 0회로 멈춘다', () => {
  // 모델 대역이 자신을 부른 resolver 프로세스(부모의 부모)를 죽인다.
  const w = merging({ model: () => `${RESOLVE} && kill -9 $(ps -o ppid= -p $PPID)` });
  const head = headRef(w);
  const r = run(w);
  assert.notEqual(r.code, 0, r.text);
  assert.equal(lastRecord(w).status, 'running');
  for (const more of [[], ['--continue'], ['--abort']]) {
    assertBlockedByRecord(w, resolveCli(w, more), /running/, head);
  }
});

test('F: 워크트리를 지우고 새로 만든 기록이 있으면 버려진 워크트리의 실패 기록은 새 워크트리를 막지 않는다', () => {
  const w = merging({ model: (x) => `${RESOLVE} && printf '[branch "feat/1-x"]\\n\\tremote = origin\\n' >> ${sh(path.join(x.common, 'config'))}` });
  assert.equal(run(w).code, 4);
  const failed = lastRecord(w).operationId;
  // 다른 경로의 정리 기록은 이 워크트리와 무관하다.
  for (const worktreePath of [path.join(w.tmp, 'other'), w.wt]) {
    if (worktreePath === w.wt) {
      w.g(w.main, 'worktree', 'remove', '--force', w.wt);
      w.g(w.main, 'worktree', 'add', '-q', w.wt, 'feat/1-x');
      assert.equal(w.g(w.wt, 'merge', 'origin/main').status, 1);
    }
    assertBlockedByRecord(w, resolveCli(w, ['--abort']), /recovery-required/, headRef(w));
    let op = beginOperation({ cwd: w.main, operationType: 'worktree-cleanup', idempotencyKey: `worktree-cleanup:${worktreePath}`, worktreePath });
    op = transition(transition(op, 'prepared'), 'running');
    // 끝나지 않은 정리는 워크트리가 버려졌다는 근거가 아니다.
    assertBlockedByRecord(w, resolveCli(w, ['--abort']), /recovery-required/, headRef(w));
    transition(op, 'completed');
  }
  assert.equal(resolveCli(w).json?.alreadyInProgress, true);
  assertNotContinued(w, resolveCli(w, ['--continue']), /resolver 실행 기록이 없다/, headRef(w));
  writeFileSync(path.join(w.bin, 'codex'), readFileSync(path.join(w.bin, 'codex'), 'utf8').replace(/execSync\(".*", \{ cwd/, `execSync(${JSON.stringify(RESOLVE)}, { cwd`));
  assert.equal(run(w).code, 0);
  assert.equal(records(w).find((record) => record.operationId === failed).status, 'cancelled', '버려진 워크트리의 기록은 복구 대기로 남지 않는다');
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
});

for (const runner of ['claude', 'agy']) {
  test(`F: ${runner} resolver 의 정상 흐름(실행 → 보고 → --continue → 보정 커밋)은 그대로 되고, 실패한 실행 뒤에는 이어받지 않는다`, () => {
    const w = merging({ recorded: false });
    rmSync(path.join(w.bin, 'codex'));
    const r = runAs(w, runner);
    assert.equal(r.code, 0, r.text);
    assert.equal(lastRecord(w).observedState.runner, runner);
    assert.equal(lastRecord(w).observedState.postCheck, 'passed');
    assert.equal(resolveCli(w).json?.alreadyInProgress, true);
    const merged = resolveCli(w, ['--continue']);
    assert.equal(merged.json?.committed, true, merged.text);
    assert.equal(lastRecord(w).observedState.runner, runner);
    writeFileSync(path.join(w.wt, 'tracked.txt'), 'revised\n');
    assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
    assert.equal(w.g(w.wt, 'log', '-1', '--format=%s').stdout.trim(), 'fix(merge): critic 지적에 따라 충돌 해소 보정');

    const failing = merging({ recorded: false });
    rmSync(path.join(failing.bin, 'codex'));
    assert.equal(runAs(failing, runner, 'false').code, 3);
    assert.equal(lastRecord(failing).status, 'failed');
    writeFileSync(path.join(failing.wt, 'tracked.txt'), 'resolved\n');
    assertNotContinued(failing, resolveCli(failing, ['--continue']), /해소 실패로 끝났다/, headRef(failing));
    assert.equal(resolveCli(failing, ['--abort']).json?.aborted, true);
  });
}

test('F: 진입할 때 통과였어도 커밋 직전에 기록을 다시 보고, 그 사이 기록이 사라졌으면 git add·commit 을 하지 않는다', () => {
  // --continue 가 미해결 경로를 조회하는 순간 Journal 기록이 지워진다.
  const w = merging({ git: (x) => `case "$*" in "ls-files -u -z") rm -f ${sh(path.join(x.common, 'samsara', 'journal'))}/*.json;; esac` });
  const head = headRef(w);
  writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  const r = resolveCli(w, ['--continue']);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /통과로 기록된 resolver 실행을 확인하지 못해 진행하지 않았다: 이 워크트리의 resolver 실행 기록이 없다/);
  assert.ok(events(w).includes('git ls-files -u -z'));
  assert.equal(events(w).some((line) => /^git (add|commit)/.test(line)), false);
  assert.equal(headRef(w), head);
  assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')));
});

function approveCli(w) {
  rmSync(w.log, { force: true });
  const r = spawnSync(process.execPath, [SCRIPT, 'approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed'], { cwd: w.main, encoding: 'utf8', env: envOf(w) });
  return { code: r.status, json: JSON.parse(r.stdout), text: r.stdout + r.stderr };
}

test('F: 해소 push 승인(approve --operation conflict-push)도 통과 기록이 지금 상태와 맞을 때만 워크트리에서 git 을 돌린다', () => {
  const failed = merging({ model: (x) => `${RESOLVE} && ${program(x, path.join(x.wt, 'ext.sh'))} && printf '[diff]\\n\\texternal = %s/ext.sh\\n' ${sh(x.wt)} >> ${sh(path.join(x.common, 'config'))}` });
  assert.equal(run(failed).code, 4);
  const refused = approveCli(failed);
  assert.equal(refused.code, 3, refused.text);
  assert.equal(refused.json.recorded, false);
  assert.equal(refused.json.refused[0].refused, 'RESOLVER_HANDOFF_REQUIRED');
  assert.deepEqual(events(failed), [], '호스트 git 호출 0회');
  assert.equal(existsSync(hostRan(failed)), false, '모델이 심은 diff.external 이 돌지 않는다');

  const none = merging({ recorded: false });
  assert.equal(approveCli(none).json.refused[0].refused, 'RESOLVER_HANDOFF_REQUIRED');
  assert.deepEqual(events(none), []);

  // 통과 기록이 있어도 codex 환경이면 같은 보호 점검을 git 없이 먼저 한다.
  const planted = merging();
  spawnSync('sh', ['-c', PLANTS[0][1](planted)], { cwd: planted.wt });
  assert.equal(approveCli(planted).json.refused[0].refused, 'CODEX_GIT_CALLBACK_REFUSED');
  assert.deepEqual(events(planted), []);

  const ok = merging({ model: () => RESOLVE });
  assert.equal(run(ok).code, 0);
  const recorded = approveCli(ok);
  assert.equal(recorded.code, 0, recorded.text);
  assert.equal(recorded.json.recorded, true);
});

test('F: 워크트리 루트가 아닌 경로를 준 resolver run 은 실행 계열과 무관하게 호스트 git 0회로 멈춘다', () => {
  const w = merging({ model: (x) => `${RESOLVE} && printf '[branch "feat/1-x"]\\n\\tremote = origin\\n' >> ${sh(path.join(x.common, 'config'))}` });
  assert.equal(run(w).code, 4);
  const sub = { ...w, wt: path.join(w.wt, 'pkg') };
  for (const next of [() => run(sub), () => runAs(sub, 'claude'), () => runAs(sub, 'agy')]) {
    rmSync(w.log, { force: true });
    const r = next();
    assert.equal(r.code, 2, r.text);
    assert.match(r.json.errorCode, /^(RESOLVER_HANDOFF_BLOCKED|CODEX_AUTH_PROTECTION_UNSUPPORTED)$/);
    assert.deepEqual(events(w), [], '모델·호스트 git 호출 0회');
  }
  assert.equal(resolveCli(sub, ['--abort']).code, 1);
  assert.deepEqual(events(w), []);
});

/* ------------------------------ 원칙 G: 워크트리 lock, 끝나지 않은 실행, 인덱스의 미해결 항목 */

const resolverKey = (w) => ({ gitCommonDir: w.common, operationType: 'conflict-resolver', idempotencyKey: `conflict-resolver:${w.wt}`, worktreePath: w.wt });
const worktreeLock = (w) => lockPath({ scope: 'worktree', id: w.wt }, { cwd: w.main });

function cliAsync(w, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd, env: envOf(w) });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    child.stderr.on('data', (chunk) => { text += chunk; });
    child.on('close', (code) => resolve({ code, text }));
  });
}

for (const status of ['requested', 'running']) {
  test(`G: 겹친 두 실행 중 먼저 시작한 쪽이 ${status} 로 남아 있으면, 나중 실행이 통과로 끝났어도 모든 진입점이 호스트 git 0회로 멈춘다`, () => {
    const w = merging({ recorded: false });
    const head = headRef(w);
    // 합성 Journal: 먼저 시작한 실행은 끝을 기록하지 못했고, 그 뒤에 시작한 실행은 통과로 끝났다.
    const { observedState } = recordResolverPass(w.wt, 'codex');
    const open = beginOperation(resolverKey(w));
    if (status === 'running') transition(transition(open, 'prepared'), 'running');
    transition(transition(transition(beginOperation(resolverKey(w)), 'prepared'), 'running'), 'completed', { observedState });
    assert.deepEqual(records(w).map((record) => record.status), ['completed', status, 'completed']);
    for (const more of [[], ['--continue'], ['--continue', '--push'], ['--abort']]) {
      assertBlockedByRecord(w, resolveCli(w, more), new RegExp(`끝을 확인하지 못한 resolver 실행\\(${open.operationId}, ${status}\\)`), head);
    }
    const approved = approveCli(w);
    assert.equal(approved.json.recorded, false);
    assert.equal(approved.json.refused[0].refused, 'RESOLVER_HANDOFF_REQUIRED');
    assert.deepEqual(events(w), []);
    for (const next of [() => run(w), () => runAs(w, 'claude')]) {
      rmSync(w.log, { force: true });
      const again = next();
      assert.equal(again.code, 2, again.text);
      assert.equal(again.json.errorCode, 'RESOLVER_HANDOFF_BLOCKED');
      assert.deepEqual(events(w), [], '모델·호스트 git 호출 0회');
    }
    assert.equal(records(w).length, 3, '막힌 명령은 기록을 늘리지 않는다');
    assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')));
  });
}

test('G: 다른 실행이 워크트리 lock 을 쥐고 있으면 모든 진입점이 기록도 보지 않고 호스트 git 0회로 멈추고, 놓인 뒤의 단일 성공은 계속된다', async () => {
  const w = merging();
  const head = headRef(w);
  writeFileSync(path.join(w.bin, 'claude'), `#!/bin/sh\nprintf 'claude run\\n' >> ${sh(w.log)}\n`);
  chmodSync(path.join(w.bin, 'claude'), 0o755);
  const runArgs = (runner) => ['resolver', 'run', '--runner', runner, '--step', '1', '--worktree', w.wt, '--prompt-file', w.prompt, '--out', w.out];
  const resolveArgs = (...more) => ['resolve', '--worktree', w.wt, '--base', 'main', ...more];
  rmSync(w.log, { force: true });
  // 이 프로세스가 다른 실행의 자리에서 lock 을 쥔다. 기다리는 기한(10초)은 모두 한꺼번에 흘려보낸다.
  const held = await withLocks([{ scope: 'worktree', id: w.wt }], () => Promise.all([
    ...[[], ['--continue'], ['--continue', '--push'], ['--abort']].map((more) => cliAsync(w, resolveArgs(...more), w.main)),
    cliAsync(w, ['approve', '--operation', 'conflict-push', '--worktree', w.wt, '--critic', 'proceed'], w.main),
    cliAsync(w, runArgs('codex'), w.tmp),
    cliAsync(w, runArgs('claude'), w.tmp),
  ]), { gitCommonDir: w.common, operation: 'test holder' });
  for (const r of held.slice(0, 4)) {
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /같은 워크트리의 다른 실행이 끝났는지 확인하지 못해 진행하지 않았다.*LOCK_TIMEOUT.*호스트 git 은 돌리지 않았다/);
  }
  assert.equal(held[4].code, 3, held[4].text);
  assert.equal(JSON.parse(held[4].text).refused[0].refused, 'RESOLVER_HANDOFF_REQUIRED');
  assert.match(JSON.parse(held[4].text).refused[0].reason, /LOCK_TIMEOUT/);
  for (const r of held.slice(5)) {
    assert.equal(r.code, 2, r.text);
    assert.equal(JSON.parse(r.text).errorCode, 'RESOLVER_HANDOFF_BLOCKED');
    assert.match(JSON.parse(r.text).error, /LOCK_TIMEOUT/);
  }
  assert.deepEqual(events(w), [], '모델·호스트 git 호출 0회');
  assert.equal(headRef(w), head);
  assert.equal(records(w).length, 1, '막힌 명령은 기록을 늘리지 않는다');
  assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')));
  assert.deepEqual(readdirSync(path.dirname(worktreeLock(w))), [], '기다리던 쪽이 lock 파일을 남기지 않는다');

  writeFileSync(path.join(w.wt, 'tracked.txt'), 'resolved\n');
  const merged = resolveCli(w, ['--continue']);
  assert.equal(merged.json?.committed, true, merged.text);
  assert.equal(existsSync(worktreeLock(w)), false);
});

test('G: resolver 실행은 모델이 도는 동안 워크트리 lock 을 쥐고 있어 그 사이의 후속 명령이 호스트 git 0회로 멈춘다', () => {
  // 모델 대역이 도는 중에 같은 워크트리의 --abort 를 부르고 그때의 lock 파일을 남긴다.
  const w = merging({
    recorded: false,
    model: (x) => `cp ${sh(lockPath({ scope: 'worktree', id: x.wt }, { cwd: x.main }))} ${sh(path.join(x.tmp, 'held.json'))} && ${RESOLVE}`
      + ` && { ${sh(process.execPath)} ${sh(SCRIPT)} resolve --worktree ${sh(x.wt)} --base main --abort > ${sh(path.join(x.tmp, 'inner.txt'))} 2>&1; echo $? > ${sh(path.join(x.tmp, 'inner.code'))}; }`,
  });
  const r = run(w);
  assert.equal(r.code, 0, r.text);
  const owner = JSON.parse(readFileSync(path.join(w.tmp, 'held.json'), 'utf8'));
  assert.equal(owner.scope, 'worktree');
  assert.equal(owner.id, w.wt);
  assert.equal(owner.operation, 'issue-merge resolver run');
  assert.equal(readFileSync(path.join(w.tmp, 'inner.code'), 'utf8').trim(), '1');
  assert.match(readFileSync(path.join(w.tmp, 'inner.txt'), 'utf8'), /같은 워크트리의 다른 실행이 끝났는지 확인하지 못해 진행하지 않았다.*LOCK_TIMEOUT/);
  assert.equal(events(w).some((line) => line.startsWith('git merge --abort')), false);
  assert.ok(existsSync(path.join(w.gitDir, 'MERGE_HEAD')), '겹친 --abort 가 merge 를 되돌리지 못했다');
  assert.equal(existsSync(worktreeLock(w)), false, '실행이 끝나면 lock 을 놓는다');
  assert.equal(lastRecord(w).status, 'completed');
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
});

test('G: 기록 뒤에 인덱스에 그때 없던 미해결 항목이 생겼거나 인덱스를 대조할 수 없으면 호스트 git 0회로 멈추고, 미해결 항목이 줄기만 했으면 진행된다', () => {
  const w = merging({ recorded: false, model: () => RESOLVE });
  assert.equal(run(w).code, 0);
  const head = headRef(w);
  // HEAD 와 MERGE_HEAD 는 그대로 두고 다른 경로를 미해결로 만든다.
  const blob = w.g(w.wt, 'rev-parse', 'HEAD:pkg/a.txt').stdout.trim();
  const saved = readFileSync(path.join(w.gitDir, 'index'));
  assert.equal(spawnSync(REAL_GIT, ['update-index', '--index-info'], { cwd: w.wt, input: `0 ${'0'.repeat(40)}\tpkg/a.txt\n100644 ${blob} 2\tpkg/a.txt\n100644 ${blob} 3\tpkg/a.txt\n` }).status, 0);
  for (const more of [['--continue'], ['--continue', '--push']]) {
    assertNotContinued(w, resolveCli(w, more), /인덱스의 미해결 항목이 그때 없던 것으로 바뀌었다/, head);
  }
  const approved = approveCli(w);
  assert.equal(approved.json.refused[0].refused, 'RESOLVER_HANDOFF_REQUIRED');
  assert.deepEqual(events(w), []);
  // 인덱스를 git 없이 읽을 수 없으면 대조하지 못한다.
  writeFileSync(path.join(w.gitDir, 'index'), saved.subarray(0, saved.length - 30));
  assertNotContinued(w, resolveCli(w, ['--continue']), /지금 상태를 확인하지 못했다: 인덱스/, head);
  writeFileSync(path.join(w.gitDir, 'index'), saved);
  // 한쪽 결정처럼 미해결 항목을 지우기만 한 인덱스는 같은 merge 의 다음 상태다.
  w.g(w.wt, 'add', 'tracked.txt');
  assert.equal(w.g(w.wt, 'ls-files', '-u').stdout, '');
  assert.equal(resolveCli(w, ['--continue']).json?.committed, true);
});

test('G: 미해결 경로가 Journal 이 가리는 글자를 담고 있어도 기록과 대조되고, 일부만 정한 인덱스도 같은 merge 의 다음 상태다', () => {
  const w = merging({ recorded: false });
  const blob = w.g(w.wt, 'rev-parse', 'HEAD:pkg/a.txt').stdout.trim();
  const secret = 'notes/token configuration-guide.md';
  assert.equal(spawnSync(REAL_GIT, ['update-index', '--index-info'], { cwd: w.wt, input: `100644 ${blob} 2\t${secret}\n100644 ${blob} 3\t${secret}\n` }).status, 0);
  const { observedState } = recordResolverPass(w.wt, 'claude');
  assert.equal(observedState.unmerged.length, 4);
  assert.equal(JSON.stringify(lastRecord(w)).includes('REDACTED'), false);
  assert.equal(resolverHandoff(w.wt).ok, true);
  w.g(w.wt, 'rm', '-q', '--cached', secret);
  assert.equal(w.g(w.wt, 'ls-files', '-u').stdout.trim().split('\n').length, 2);
  assert.equal(resolverHandoff(w.wt).ok, true);
});

test('G: --base 없이 부른 resolve 는 워크트리 lock 을 쥔 채 설정 lock 을 잡으려 하지 않는다', () => {
  const w = merging();
  // 설정 파일이 무시 대상이어야 판별한 base 를 기록하려 든다.
  mkdirSync(path.join(w.common, 'info'), { recursive: true });
  writeFileSync(path.join(w.common, 'info', 'exclude'), '.issue/\n');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolve', '--worktree', w.wt], { cwd: w.main, encoding: 'utf8', env: envOf(w) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).alreadyInProgress, true);
  assert.equal(r.stderr, '');
});

test('G: 인덱스 상태를 적지 않은 통과 기록으로는 이어받지 않고, 인덱스를 git 없이 읽을 수 없는 워크트리에서는 모델을 부르지 않는다', () => {
  const w = merging({ recorded: false });
  const head = headRef(w);
  const old = transition(transition(beginOperation(resolverKey(w)), 'prepared'), 'running');
  transition(old, 'completed', { observedState: { postCheck: 'passed', runner: 'claude', head: w.g(w.wt, 'rev-parse', 'HEAD').stdout.trim(), mergeHead: w.g(w.wt, 'rev-parse', 'MERGE_HEAD').stdout.trim() } });
  assertNotContinued(w, resolveCli(w, ['--continue']), /기록에 인덱스 상태가 없어 지금 상태와 대조할 수 없다/, head);

  assert.equal(w.g(w.wt, 'update-index', '--split-index').status, 0);
  rmSync(w.log, { force: true });
  const r = runAs(w, 'claude');
  assert.equal(r.code, 2, r.text);
  assert.match(r.json.error, /split·sparse index/);
  assert.equal(calls(w, 'claude run'), 0, '모델 호출 0회');
  assert.equal(records(w).length, 1, '기록을 열지 않는다');
});
