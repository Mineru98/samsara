import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
 * codex 와 git 은 호출을 한 파일에 순서대로 남기는 테스트 더블이다. 실제 인증·모델·샌드박스는 쓰지 않는다.
 */
const DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(DIR, 'issue-merge.mjs');
const { codexGuard, nestedRepo, singlePath, trustChange, trustFingerprint } = await import(pathToFileURL(path.join(DIR, 'issue-merge-codex-guard.mjs')));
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
