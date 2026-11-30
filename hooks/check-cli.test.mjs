import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #195. HOME 과 PATH 를 임시 폴더로 바꿔 hook 을 실제 진입점(sh)으로 돌린다.
 * PATH 에는 가짜 CLI 와 node 링크만 두어, 이 컴퓨터에 깔린 도구가 결과에 섞이지 않게 한다.
 */

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-cli.sh');

const HEALTHY = {
  git: 'git version 2.43.0',
  gh: 'gh version 2.102.0 (2026-10-01)',
  herdr: 'herdr 0.9.3',
  ocr: 'open-code-review v1.14.4',
};

function fixture(t, { tools = HEALTHY, settings = {}, attach = true, node = true } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  mkdirSync(bin);

  for (const [name, output] of Object.entries(tools)) {
    const file = path.join(bin, name);
    writeFileSync(file, output.startsWith('#!') ? output : `#!/bin/sh\necho "${output}"\n`);
    chmodSync(file, 0o755);
  }
  if (node) symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const util of ['dirname', 'uname']) {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${util}`], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(found, path.join(bin, util));
  }
  if (attach) {
    const ext = path.join(home, '.local', 'share', 'gh', 'extensions', 'gh-attach');
    mkdirSync(ext, { recursive: true });
    writeFileSync(path.join(ext, 'manifest.yml'), 'owner: sudosubin\nname: gh-attach\ntag: v0.4.3\n');
  }

  const settingsPath = path.join(home, '.issue', 'settings.json');
  const base = { worktree: { layout: 'sibling', decidedAt: '2026-10-29T07:25:05.340Z' }, platform: { os: 'linux', family: 'debian', arch: 'x64' }, packageManagers: ['apt-get'] };
  writeFileSync(settingsPath, typeof settings === 'string' ? settings : JSON.stringify({ ...base, ...settings }, null, 2));

  const runHook = (env = {}) => {
    const started = Date.now();
    const res = spawnSync('/bin/sh', [hook], {
      encoding: 'utf8',
      env: { HOME: home, PATH: bin, ...env },
      timeout: 30_000,
    });
    return { ...res, elapsed: Date.now() - started };
  };
  const read = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
  return { runHook, read, settingsPath, bin };
}

test('정상: 모든 CLI 가 있으면 출력 없이 끝나고 결과와 기존 키가 남는다', (t) => {
  const { runHook, read } = fixture(t);
  const res = runHook();
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');

  const saved = read();
  assert.deepEqual(saved.worktree, { layout: 'sibling', decidedAt: '2026-10-29T07:25:05.340Z' });
  assert.deepEqual(saved.platform, { os: 'linux', family: 'debian', arch: 'x64' });
  for (const name of ['git', 'node', 'gh', 'gh-attach', 'herdr', 'ocr']) {
    assert.equal(saved.cli[name].status, 'ok', name);
    assert.equal(saved.cli[name].name, name);
    assert.ok(saved.cli[name].path, `${name} path`);
    assert.ok(!Number.isNaN(Date.parse(saved.cli[name].checkedAt)), `${name} checkedAt`);
  }
  assert.equal(saved.cli.git.version, '2.43.0');
  assert.equal(saved.cli['gh-attach'].version, '0.4.3');
  assert.equal(saved.cli.node.version, process.versions.node);
});

test('wt 가 없고 provider 가 native 이면 가이드 없이 미설치로만 기록한다', (t) => {
  const { runHook, read } = fixture(t, { settings: { git: { provider: 'native' } } });
  const res = runHook();
  assert.equal(res.stdout, '');
  assert.equal(read().cli.wt.status, 'missing');
});

test('wt 가 없고 provider 가 worktrunk 면 wt 설치 가이드를 낸다', (t) => {
  const { runHook, read } = fixture(t, { settings: { git: { provider: 'worktrunk' } } });
  const res = runHook();
  assert.match(res.stdout, /✗ wt: 설치되어 있지 않습니다/);
  assert.match(res.stdout, /cargo install worktrunk/);
  assert.equal(read().cli.wt.status, 'missing');
});

test('미설치: git 이 없으면 git 설치 가이드를 내고 missing 으로 기록한다', (t) => {
  const { git: _git, ...rest } = HEALTHY;
  const { runHook, read } = fixture(t, { tools: rest });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ git: 설치되어 있지 않습니다 \(필수\)/);
  assert.match(res.stdout, /sudo apt-get install -y git/);
  assert.doesNotMatch(res.stdout, /✗ (gh|herdr|ocr|node)\b/);
  const saved = read();
  assert.equal(saved.cli.git.status, 'missing');
  assert.equal(saved.cli.git.path, null);
  assert.equal(saved.worktree.layout, 'sibling');
});

test('미설치: gh 가 없으면 gh-setup 의 설치 계획을 출력하고 gh-attach 가이드는 생략한다', (t) => {
  const { gh: _gh, ...rest } = HEALTHY;
  const { runHook } = fixture(t, { tools: rest, attach: false });
  const res = runHook();
  assert.match(res.stdout, /✗ gh: 설치되어 있지 않습니다 \(필수\)/);
  assert.match(res.stdout, /sudo apt update && sudo apt install gh -y/);
  assert.doesNotMatch(res.stdout, /gh extension install/);
});

test('구버전: git 이 최소 버전보다 낮으면 업데이트 가이드를 내고 outdated 로 기록한다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, git: 'git version 2.30.0' } });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ git 2\.30\.0: 최소 2\.41\.0 이상이 필요합니다 \(필수\)/);
  assert.match(res.stdout, /sudo apt-get install -y git/);
  const saved = read();
  assert.equal(saved.cli.git.status, 'outdated');
  assert.equal(saved.cli.git.version, '2.30.0');
});

test('node 가 없으면 sh 진입점이 node 가이드를 내고 정상 종료한다', (t) => {
  const { runHook, read } = fixture(t, { node: false });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ node: 설치되어 있지 않습니다 \(필수\)/);
  assert.match(res.stdout, /nodejs\.org/);
  assert.equal(read().cli, undefined);
});

test('node 가 18 미만이면 sh 진입점이 업데이트 가이드를 낸다', (t) => {
  const { runHook } = fixture(t, { node: false, tools: { ...HEALTHY, node: '#!/bin/sh\nprintf 16\n' } });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ node v16: 최소 18 이상이 필요합니다 \(필수\)/);
});

test('응답하지 않는 CLI 가 있어도 hook 은 제한 시간 안에 끝난다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, herdr: '#!/bin/sh\nexec /bin/sleep 20\n' } });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.ok(res.elapsed < 10_000, `elapsed ${res.elapsed}ms`);
  assert.equal(read().cli.herdr.version, null);
});

test('설정 파일 JSON 이 깨져 있으면 덮어쓰지 않는다', (t) => {
  const broken = '{ "worktree": { "layout": "sibling" ';
  const { runHook, settingsPath } = fixture(t, { settings: broken });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /JSON 이 깨져 있어 점검 결과를 기록하지 않았습니다/);
  assert.equal(readFileSync(settingsPath, 'utf8'), broken);
});

const GROK = { GROK_HOOK_EVENT: 'session_start' };

test('Grok: 모든 CLI 가 정상이면 stderr 없이 exit 0 으로 끝나 scrollback 에 아무것도 남지 않는다', (t) => {
  const { runHook } = fixture(t);
  const res = runHook(GROK);
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
});

test('Grok: 필수 CLI 가 없거나 낮으면 첫 stderr 줄에 요약과 수동 실행 명령을 내고 exit 1 로 끝난다', (t) => {
  const { gh: _gh, ...rest } = HEALTHY;
  const { runHook, read, settingsPath } = fixture(t, { tools: { ...rest, git: 'git version 2.30.0' }, attach: false });
  const res = runHook(GROK);
  assert.equal(res.status, 1);
  const [first] = res.stderr.split('\n');
  assert.match(first, /git 2\.30\.0 < 2\.41\.0/);
  assert.match(first, /gh 미설치/);
  assert.ok(first.includes(`sh "${hook}"`), first);
  assert.ok(first.includes(settingsPath), first);
  assert.equal(read().cli.gh.status, 'missing');
});

test('Grok: node 가 없으면 sh 진입점이 첫 stderr 줄로 알리고 exit 1 로 끝난다', (t) => {
  const { runHook } = fixture(t, { node: false });
  const res = runHook(GROK);
  assert.equal(res.status, 1);
  assert.match(res.stderr.split('\n')[0], /node 18 이상 필요/);
});
