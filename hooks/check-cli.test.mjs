import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #195. HOME 과 PATH 를 임시 폴더로 바꿔 hook 을 실제 진입점(sh)으로 돌린다.
 * PATH 에는 가짜 CLI 와 node 링크만 두어, 이 컴퓨터에 깔린 도구가 결과에 섞이지 않게 한다.
 */

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-cli.sh');

/*
 * hook 은 node 가 없을 때 OS 별 설치 안내를 낸다(check-cli.sh 의 guide). macOS 는 brew,
 * Windows(MINGW·MSYS·CYGWIN)는 winget, 그 밖에는 nodejs.org 다. Linux 문구만 보면
 * macOS·Windows 실행이 실제로 맞게 동작해도 실패한다.
 */
const NODE_GUIDE = process.platform === 'darwin' ? /brew install node/
  : process.platform === 'win32' ? /winget install --id OpenJS\.NodeJS\.LTS/
    : /nodejs\.org/;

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
    // hook 이 git rev-parse 로 세션 저장소를 찾는다. 가짜 git 은 --version 밖에서는 저장소 밖처럼 실패한다.
    const body = output.startsWith('#!') ? output
      : name === 'git' ? `#!/bin/sh\n[ "$1" = --version ] || exit 128\necho "${output}"\n`
        : `#!/bin/sh\necho "${output}"\n`;
    writeFileSync(file, body);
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
  return { runHook, read, settingsPath, bin, home, root };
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

test('#435 git.provider 미설정이면 wt 가 없어도 안내하지 않고, 설치된 wt 가 최소 버전보다 낮을 때만 안내한다', (t) => {
  const missing = fixture(t, { settings: {} });
  assert.equal(missing.runHook().stdout, '');
  assert.equal(missing.read().cli.wt.status, 'missing');

  const outdated = fixture(t, { tools: { ...HEALTHY, wt: 'wt v0.80.0' }, settings: {} });
  assert.match(outdated.runHook().stdout, /✗ wt 0\.80\.0: 최소 0\.81\.0 이상이 필요합니다/);
  assert.equal(outdated.read().cli.wt.status, 'outdated');
});

test('#438 git.provider 미설정에서 --version 이 실패하는 wt 는 unknown 으로 기록만 하고 안내하지 않는다', (t) => {
  const broken = fixture(t, { tools: { ...HEALTHY, wt: '#!/bin/sh\necho "error: broken install" >&2\nexit 1\n' }, settings: {} });
  assert.doesNotMatch(broken.runHook().stdout, /✗ wt/);
  assert.equal(broken.read().cli.wt.status, 'unknown');
});

test('wt 가 없고 provider 가 worktrunk 면 wt 설치 가이드를 낸다', (t) => {
  const { runHook, read } = fixture(t, { settings: { git: { provider: 'worktrunk' } } });
  const res = runHook();
  assert.match(res.stdout, /✗ wt: 설치되어 있지 않습니다/);
  assert.match(res.stdout, /cargo install worktrunk/);
  assert.equal(read().cli.wt.status, 'missing');
});

// Antigravity 플러그인 hook 이 받는 환경이다.
const AGY = { PLUGIN_ROOT: '/plugins/samsara', ANTIGRAVITY_CONVERSATION_ID: 'c1' };
const TOP = { conversationId: 'c1', rootConversationId: 'c1' };

/**
 * 세션을 연 저장소에서 hook 을 돌린다. 가짜 git 은 --version 만 흉내 내고 나머지는 실제 git 에 넘긴다.
 * antigravity 이면 Antigravity 처럼 저장소 밖에서 실행하고 저장소는 stdin 의 cwd 로 알려 준다.
 */
function hookInRepo(t, { user, repo, antigravity = false }) {
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const git = `#!/bin/sh\nif [ "$1" = --version ]; then echo "git version 2.43.0"; else exec ${realGit} "$@"; fi\n`;
  const { home, bin, root, read } = fixture(t, { tools: { ...HEALTHY, git }, settings: user });
  const dir = path.join(root, 'repo');
  const init = spawnSync(realGit, ['init', '-q', dir], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  mkdirSync(path.join(dir, '.issue'));
  if (repo === null) mkdirSync(path.join(dir, '.issue', 'settings.json'));
  else writeFileSync(path.join(dir, '.issue', 'settings.json'), JSON.stringify(repo));
  const session = antigravity ? { cwd: home, input: JSON.stringify({ ...TOP, cwd: dir }) } : { cwd: dir };
  const res = spawnSync('/bin/sh', [hook], { ...session, encoding: 'utf8', env: { HOME: home, PATH: bin, ...(antigravity ? AGY : {}) }, timeout: 30_000 });
  return { res, read };
}

test('wt 가 없으면 사용자 설정보다 저장소 설정의 git.provider 로 가이드 여부를 정한다', (t) => {
  const worktrunk = hookInRepo(t, { user: { git: { provider: 'native' } }, repo: { git: { provider: 'worktrunk' } } });
  assert.match(worktrunk.res.stdout, /cargo install worktrunk/);
  const native = hookInRepo(t, { user: { git: { provider: 'worktrunk' } }, repo: { git: { provider: 'native' } } });
  assert.equal(native.res.stdout, '');
});

test('허용되지 않는 git.provider 는 미설정 기본값(auto)으로 보고 wt 가 없어도 안내 없이 점검을 계속한다', (t) => {
  const { res, read } = hookInRepo(t, { user: {}, repo: { git: { provider: 'wortkrunk' } } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, '');
  assert.equal(read().cli.wt.status, 'missing');
});

test('세션 저장소의 설정 파일을 읽을 수 없어도 미설정 기본값으로 점검을 계속한다', (t) => {
  const { res } = hookInRepo(t, { user: { git: { provider: 'worktrunk' } }, repo: {} });
  assert.match(res.stdout, /cargo install worktrunk/, '정상 저장소 설정이면 사용자 값을 쓴다');
  const broken = hookInRepo(t, { user: { git: { provider: 'worktrunk' } }, repo: null });
  assert.equal(broken.res.status, 0, broken.res.stderr);
  assert.equal(broken.res.stdout, '');
  assert.equal(broken.read().cli.wt.status, 'missing');
});

test('사용자 설정 파일을 읽을 수 없어도 hook 은 멈추지 않고 git.provider 를 미설정 기본값으로 본다', (t) => {
  const { runHook, settingsPath } = fixture(t, { settings: { git: { provider: 'worktrunk' } } });
  rmSync(settingsPath);
  mkdirSync(settingsPath);
  const res = runHook();
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /at .*check-cli\.mjs/, '스택 트레이스 없이 끝난다');
  assert.doesNotMatch(res.stdout, /cargo install worktrunk/);
  assert.match(res.stdout, /설정을 읽지 못해/);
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
  assert.match(res.stdout, NODE_GUIDE);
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
  assert.equal(read().cli.herdr.status, 'unknown');
});

test('버전을 알 수 없는 CLI 는 unknown 으로 기록하고 설치 가이드는 내지 않는다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, ocr: '#!/bin/sh\nexit 1\n' } });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
  const { ocr } = read().cli;
  assert.equal(ocr.status, 'unknown');
  assert.equal(ocr.version, null);
  assert.ok(ocr.path.endsWith('/ocr'), ocr.path);
});

test('미설치: herdr·ocr 가 없으면 기능별 가이드를 내고 필수 CLI 는 안내하지 않는다', (t) => {
  const { herdr: _herdr, ocr: _ocr, ...rest } = HEALTHY;
  const { runHook, read } = fixture(t, { tools: rest });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ herdr: 설치되어 있지 않습니다 \(기능별: herdr-orch·issue-watch\)/);
  assert.match(res.stdout, /curl -fsSL https:\/\/herdr\.dev\/install\.sh \| sh/);
  assert.match(res.stdout, /✗ ocr: 설치되어 있지 않습니다 \(기능별: issue-review 코드 리뷰\)/);
  assert.match(res.stdout, /npm install -g @alibaba-group\/open-code-review/);
  assert.doesNotMatch(res.stdout, /✗ (git|gh|gh-attach|node)\b/);
  assert.equal(read().cli.herdr.status, 'missing');
  assert.equal(read().cli.ocr.status, 'missing');
});

test('미설치: gh 는 있고 gh-attach 만 없으면 확장 설치 가이드만 낸다', (t) => {
  const { runHook, read } = fixture(t, { attach: false });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /✗ gh-attach: 설치되어 있지 않습니다 \(기능별: private 저장소 증거 이미지 업로드\)/);
  assert.match(res.stdout, /gh extension install sudosubin\/gh-attach/);
  assert.equal(res.stdout.match(/^✗/gm).length, 1);
  assert.equal(read().cli['gh-attach'].status, 'missing');
});

test('wt 가 없고 provider 가 auto 면 wt 설치 가이드를 낸다', (t) => {
  const { runHook, read } = fixture(t, { settings: { git: { provider: 'auto' } } });
  const res = runHook();
  assert.match(res.stdout, /✗ wt: 설치되어 있지 않습니다/);
  assert.match(res.stdout, /cargo install worktrunk/);
  assert.equal(read().cli.wt.status, 'missing');
});

test('wt 가 Worktrunk 최소 지원 버전보다 낮고 provider 가 worktrunk 면 업데이트 안내를 낸다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, wt: 'wt v0.80.0' }, settings: { git: { provider: 'worktrunk' } } });
  const res = runHook();
  assert.match(res.stdout, /✗ wt 0\.80\.0: 최소 0\.81\.0 이상이 필요합니다/);
  assert.equal(read().cli.wt.status, 'outdated');
});

test('wt 가 최소 지원 버전 이상이면 안내 없이 ok 로 기록한다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, wt: 'wt v0.81.0' }, settings: { git: { provider: 'worktrunk' } } });
  assert.equal(runHook().stdout, '');
  assert.equal(read().cli.wt.status, 'ok');
});

const WINDOWS = { platform: { os: 'windows', family: 'windows', arch: 'x64' }, packageManagers: ['winget'], git: { provider: 'worktrunk' } };

test('Windows: Worktrunk 가 git-wt 로 설치돼 있으면 wt 설치로 기록하고 안내하지 않는다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, 'git-wt': 'wt v0.83.0' }, settings: WINDOWS });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
  const { wt } = read().cli;
  assert.equal(wt.status, 'ok');
  assert.equal(wt.version, '0.83.0');
  assert.ok(wt.path.endsWith('/git-wt'), wt.path);
});

test('Windows: wt 이름의 실행 파일(Windows Terminal)만 있으면 Worktrunk 미설치로 본다', (t) => {
  const { runHook, read } = fixture(t, { tools: { ...HEALTHY, wt: 'Windows Terminal 1.21' }, settings: WINDOWS });
  const res = runHook();
  assert.match(res.stdout, /✗ wt: 설치되어 있지 않습니다/);
  assert.match(res.stdout, /winget install max-sixty\.worktrunk/);
  assert.equal(read().cli.wt.status, 'missing');
});

test('gh-attach: gh 처럼 XDG_DATA_HOME 의 gh 폴더에서 찾고 gh 가 읽지 않는 GH_DATA_DIR 는 무시한다', (t) => {
  const { runHook, read, home, root } = fixture(t);
  const xdg = path.join(root, 'xdg');
  renameSync(path.join(home, '.local', 'share'), xdg);

  assert.equal(runHook({ XDG_DATA_HOME: xdg }).stdout, '');
  assert.equal(read().cli['gh-attach'].path, path.join(xdg, 'gh', 'extensions', 'gh-attach'));

  const res = runHook({ GH_DATA_DIR: path.join(xdg, 'gh') });
  assert.match(res.stdout, /✗ gh-attach: 설치되어 있지 않습니다/);
  assert.equal(read().cli['gh-attach'].status, 'missing');
});

const ROOT = process.getuid?.() === 0;

/**
 * Windows 잠금처럼 `.tmp` 를 대상으로 한 fs 호출이 실패하게 만드는 preload 를 NODE_OPTIONS 로 건다.
 * Linux 에서는 잠금을 그대로 만들 수 없고, 권한과 무관해서 root 에서도 같은 경로를 탄다.
 */
function lockTmp(root, calls) {
  const file = path.join(root, 'lock-tmp.mjs');
  writeFileSync(
    file,
    [
      "import fs from 'node:fs';",
      "import { syncBuiltinESMExports } from 'node:module';",
      `for (const name of ${JSON.stringify(calls)}) {`,
      '  const real = fs[name];',
      '  fs[name] = (target, ...rest) => {',
      "    if (String(target).endsWith('.tmp')) throw Object.assign(new Error(`EBUSY: resource busy or locked, ${name}`), { code: 'EBUSY' });",
      '    return real(target, ...rest);',
      '  };',
      '}',
      'syncBuiltinESMExports();',
    ].join('\n'),
  );
  return { NODE_OPTIONS: `--import ${pathToFileURL(file).href}` };
}

const UNWRITABLE = /^! .*쓸 수 없어 점검 결과를 기록하지 않았습니다\.$/m;

test(
  '설정 폴더가 읽기 전용이어도 가이드를 내고 경고 한 줄을 남긴 뒤 exit 0 으로 끝난다',
  { skip: ROOT && 'root 는 chmod 로 막은 쓰기를 무시해 읽기 전용 폴더를 재현할 수 없다. 같은 실패 경로는 아래 ENOTDIR·잠금 주입 테스트가 root 에서도 확인한다' },
  (t) => {
    const { gh: _gh, ...rest } = HEALTHY;
    const { runHook, settingsPath, home } = fixture(t, { tools: rest, attach: false });
    const dir = path.join(home, '.issue');
    const before = readFileSync(settingsPath, 'utf8');
    chmodSync(dir, 0o555);
    const res = runHook();
    chmodSync(dir, 0o755);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    assert.match(res.stdout, /✗ gh: 설치되어 있지 않습니다 \(필수\)/);
    assert.match(res.stdout, /sudo apt update && sudo apt install gh -y/);
    assert.equal(res.stdout.match(/^! .*$/gm).length, 1);
    assert.match(res.stdout, UNWRITABLE);
    assert.doesNotMatch(res.stdout, /기록했습니다/);
    assert.equal(readFileSync(settingsPath, 'utf8'), before);
    assert.deepEqual(readdirSync(dir), ['settings.json']);
  },
);

test('설정 폴더 자리에 파일이 있어 폴더를 만들 수 없어도 모든 CLI 가 정상이면 경고 한 줄만 낸다', (t) => {
  const { runHook, home } = fixture(t);
  const dir = path.join(home, '.issue');
  rmSync(dir, { recursive: true });
  writeFileSync(dir, '');
  const res = runHook();
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout.trim().split('\n').length, 1);
  assert.match(res.stdout, UNWRITABLE);
});

test('설정 파일이 잠겨 rename 이 실패해도 가이드와 경고 한 줄을 내고 남은 .tmp 를 지운다', (t) => {
  const { gh: _gh, ...rest } = HEALTHY;
  const { runHook, settingsPath, home, root } = fixture(t, { tools: rest, attach: false });
  const before = readFileSync(settingsPath, 'utf8');
  const res = runHook(lockTmp(root, ['renameSync']));
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  assert.match(res.stdout, /✗ gh: 설치되어 있지 않습니다 \(필수\)/);
  assert.equal(res.stdout.match(/^! .*$/gm).length, 1);
  assert.match(res.stdout, UNWRITABLE);
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
  assert.deepEqual(readdirSync(path.join(home, '.issue')).filter((name) => name.endsWith('.tmp')), []);
});

test('확인할 수 없는 소유자가 오래전에 남긴 설정 lock 이 있으면 기다리지 않고 경고 한 줄에 지울 lock 경로를 알린다', (t) => {
  const { runHook, settingsPath, home } = fixture(t);
  const lock = path.join(home, '.issue', 'locks', 'global-user-settings.lock');
  mkdirSync(path.dirname(lock), { recursive: true });
  writeFileSync(lock, JSON.stringify({
    version: 2, scope: 'global-user-settings', id: null, operation: 'settings .issue/settings.json', pid: 1, thread: 0,
    host: 'another-machine.invalid', startToken: null, acquiredAt: '2026-01-01T00:00:00.000Z', token: 'stale', brief: true,
  }));
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  const before = readFileSync(settingsPath, 'utf8');

  const res = runHook();

  assert.equal(res.status, 0);
  assert.ok(res.elapsed < 5000, `hook took ${res.elapsed}ms`);
  assert.equal(res.stdout.trim().split('\n').length, 1);
  assert.ok(res.stdout.includes(`${lock} 를 지우세요`), res.stdout);
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
  assert.ok(readdirSync(path.dirname(lock)).includes('global-user-settings.lock'), 'unverifiable lock is left in place');
});

test('기록을 마친 뒤 설정 lock 이 바뀌어 있으면(LOCK_NOT_OWNER) 기록하지 않았다고 하지 않는다', (t) => {
  const { runHook, read, home, root } = fixture(t);
  const lock = path.join(home, '.issue', 'locks', 'global-user-settings.lock');
  const preload = path.join(root, 'lose-lock.mjs');
  writeFileSync(preload, [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const real = fs.renameSync;',
    'fs.renameSync = (from, to, ...rest) => {',
    '  real(from, to, ...rest);',
    `  if (String(to).endsWith('settings.json')) fs.rmSync(${JSON.stringify(lock)});`,
    '};',
    'syncBuiltinESMExports();',
  ].join('\n'));

  const res = runHook({ NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });

  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim().split('\n').length, 1, res.stdout);
  assert.match(res.stdout, /^! 점검 결과는 .* cli 키에 기록했지만, 기록하는 동안 설정 lock\(.*\) 이 다른 프로세스에 의해 지워지거나 바뀌었습니다 \(LOCK_NOT_OWNER\)\.$/m);
  assert.doesNotMatch(res.stdout, /기록하지 않았습니다/);
  assert.equal(read().cli.git.status, 'ok');
});

test('잠금으로 남은 .tmp 마저 지우지 못해도 가이드를 내고 경고 한 줄에 그 파일을 알린 뒤 exit 0 으로 끝난다', (t) => {
  const { gh: _gh, ...rest } = HEALTHY;
  const { runHook, home, root } = fixture(t, { tools: rest, attach: false });
  const dir = path.join(home, '.issue');
  const res = runHook(lockTmp(root, ['renameSync', 'rmSync']));
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  assert.match(res.stdout, /✗ gh: 설치되어 있지 않습니다 \(필수\)/);
  const warnings = res.stdout.match(/^! .*$/gm);
  assert.equal(warnings.length, 1);
  const leftover = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
  assert.equal(leftover.length, 1);
  assert.ok(warnings[0].includes(`임시 파일 ${path.join(dir, leftover[0])} 도 지우지 못했습니다`), warnings[0]);
});

const CLAUDE = { CLAUDE_PLUGIN_ROOT: '/plugins/samsara' };

function hookJson(stdout) {
  const out = JSON.parse(stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.equal(out.hookSpecificOutput.additionalContext, out.systemMessage);
  return out.systemMessage;
}

test('Claude Code·Codex hook: 가이드를 사용자 화면용 systemMessage 와 모델 컨텍스트에 함께 담는다', (t) => {
  const { gh: _gh, ...rest } = HEALTHY;
  const { runHook } = fixture(t, { tools: rest, attach: false });
  const res = runHook(CLAUDE);
  assert.equal(res.status, 0);
  const message = hookJson(res.stdout);
  assert.match(message, /✗ gh: 설치되어 있지 않습니다 \(필수\)/);
  assert.match(message, /sudo apt update && sudo apt install gh -y/);
  assert.match(message, /cli 키에 기록했습니다/);
  assert.equal(message, runHook().stdout.replace(/\n$/, ''));
});

test('Claude Code·Codex hook: 모든 CLI 가 정상이면 아무것도 출력하지 않는다', (t) => {
  const { runHook } = fixture(t);
  const res = runHook(CLAUDE);
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
});

test('Claude Code·Codex hook: node 가 없으면 sh 진입점도 systemMessage 로 node 가이드를 낸다', (t) => {
  const { runHook } = fixture(t, { node: false });
  const res = runHook(CLAUDE);
  assert.equal(res.status, 0);
  const message = hookJson(res.stdout);
  assert.match(message, /✗ node: 설치되어 있지 않습니다 \(필수\)/);
  assert.match(message, NODE_GUIDE);
  assert.equal(message, runHook().stdout.replace(/\n$/, ''));
});

test('설정 파일 JSON 이 깨져 있으면 덮어쓰지 않는다', (t) => {
  const broken = '{ "worktree": { "layout": "sibling" ';
  const { runHook, settingsPath } = fixture(t, { settings: broken });
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /JSON 이 깨져 있어 점검 결과를 기록하지 않았습니다/);
  assert.equal(readFileSync(settingsPath, 'utf8'), broken);
});

test('cli 키는 통째로 바꿔 점검 대상에서 빠진 도구의 기록을 남기지 않는다', (t) => {
  const { runHook, read } = fixture(t, { settings: { cli: { retired: { name: 'retired', status: 'ok' } } } });
  assert.equal(runHook().status, 0);
  assert.equal(read().cli.retired, undefined);
  assert.equal(read().cli.git.status, 'ok');
});

test('설정이 더 새 schemaVersion 이면 쓰기 불가가 아니라 플러그인 업데이트를 알리고 덮지 않는다', (t) => {
  const { runHook, settingsPath } = fixture(t, { settings: { schemaVersion: 2 } });
  const before = readFileSync(settingsPath, 'utf8');
  const res = runHook();
  assert.equal(res.status, 0);
  assert.match(res.stdout, /^! .*새 schemaVersion 이라 점검 결과를 기록하지 않았습니다\. 플러그인을 업데이트하세요\.$/m);
  assert.doesNotMatch(res.stdout, UNWRITABLE);
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
});

test('설정 lock 을 확인할 수 없는 소유자가 쥐고 있으면 lock 경로를 담아 알린다', (t) => {
  const { runHook, home } = fixture(t);
  const lock = path.join(home, '.issue', 'locks', 'global-user-settings.lock');
  mkdirSync(path.dirname(lock), { recursive: true });
  writeFileSync(lock, '{}');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  const res = runHook();
  assert.equal(res.status, 0);
  assert.ok(res.stdout.includes(`설정 lock 을 잡은 프로세스를 확인할 수 없어 점검 결과를 기록하지 않았습니다. 그 프로세스가 끝났다면 ${lock} 를 지우세요.`), res.stdout);
  assert.doesNotMatch(res.stdout, UNWRITABLE);
});

const missingHerdr = { git: HEALTHY.git, gh: HEALTHY.gh, ocr: HEALTHY.ocr };

function runAgy(fx, input) {
  const stdin = typeof input === 'string' ? input : JSON.stringify(input);
  return spawnSync('/bin/sh', [hook], { cwd: fx.home, encoding: 'utf8', input: stdin, env: { HOME: fx.home, PATH: fx.bin, ...AGY }, timeout: 30_000 });
}

const injected = (stdout) => JSON.parse(stdout).injectSteps[0].systemMessage.systemMessage;

test('Antigravity hook: 안내를 injectSteps JSON 으로 낸다', (t) => {
  const res = runAgy(fixture(t, { tools: missingHerdr }), TOP);
  assert.equal(res.status, 0);
  assert.match(injected(res.stdout), /herdr: 설치되어 있지 않습니다/);
});

test('Antigravity hook: subagent 대화에서는 점검도 출력도 하지 않는다', (t) => {
  const fx = fixture(t, { tools: missingHerdr });
  const res = runAgy(fx, { conversationId: 'c2', rootConversationId: 'c1' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
  assert.equal(fx.read().cli, undefined);
});

test('Antigravity hook: 모든 CLI 가 정상이면 아무것도 출력하지 않는다', (t) => {
  assert.equal(runAgy(fixture(t), TOP).stdout, '');
});

test('Antigravity hook: stdin 이 늦게 도착해도 subagent 를 거른다', async (t) => {
  const fx = fixture(t, { tools: missingHerdr });
  const child = spawn('/bin/sh', [hook], { cwd: fx.home, env: { HOME: fx.home, PATH: fx.bin, ...AGY }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30_000 });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  setTimeout(() => child.stdin.end(JSON.stringify({ conversationId: 'c2', rootConversationId: 'c1' })), 500);
  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(stdout, '');
});

test('Antigravity hook: git.provider 는 hook 작업 폴더가 아니라 입력 cwd 의 저장소 설정을 따른다', (t) => {
  const worktrunk = hookInRepo(t, { user: { git: { provider: 'native' } }, repo: { git: { provider: 'worktrunk' } }, antigravity: true });
  assert.match(injected(worktrunk.res.stdout), /cargo install worktrunk/);
  const native = hookInRepo(t, { user: { git: { provider: 'worktrunk' } }, repo: { git: { provider: 'native' } }, antigravity: true });
  assert.equal(native.res.stdout, '');
});

// node 가 있으면 check-cli.mjs 가, 없거나 18 미만이면 check-cli.sh 가 같은 입력으로 subagent 를 판정한다.
const SUBAGENT_INPUTS = [
  ['subagent', true, '{"conversationId":"c2","cwd":"/w","rootConversationId":"c1"}'],
  ['최상위', false, '{"conversationId":"c1","cwd":"/w","rootConversationId":"c1"}'],
  ['키 순서 반대', true, '{"rootConversationId":"c1","workspacePaths":["/w"],"conversationId":"c2"}'],
  ['여러 줄·탭·CRLF·콜론 앞뒤 공백', true, '{\r\n\t"conversationId" :\r\n\t"c2" ,\r\n\t"rootConversationId"\r\n:\t"c1"\r\n}\r\n'],
  ['사용자 입력 속의 키 모양 글', false, JSON.stringify({ conversationId: 'c1', lastUserInput: '{"conversationId":"zz","rootConversationId":"yy"} \\', rootConversationId: 'c1' })],
  ['사용자 입력 속의 따옴표·역슬래시·괄호', true, JSON.stringify({ conversationId: 'c2', lastUserInput: 'a "b" \\"c\\" C:\\ }]{[ :', rootConversationId: 'c1' })],
  ['홀수 개의 따옴표가 든 사용자 입력', true, JSON.stringify({ conversationId: 'c2', lastUserInput: '12" {', rootConversationId: 'c1' })],
  ['역슬래시로 끝나는 값', true, JSON.stringify({ conversationId: 'c2', lastUserInput: 'C:\\', rootConversationId: 'c1' })],
  ['중첩 객체의 같은 키', false, JSON.stringify({ conversationId: 'c1', meta: { conversationId: 'zz', list: [{ rootConversationId: 'yy' }] }, rootConversationId: 'c1' })],
  ['rootConversationId 없음', false, '{"conversationId":"c2"}'],
  ['conversationId 없음', false, '{"rootConversationId":"c1"}'],
  ['빈 값', false, '{"conversationId":"","rootConversationId":"c1"}'],
  ['null 값', false, '{"conversationId":"c2","rootConversationId":null}'],
  ['끊긴 입력', false, '{"conversationId":"c2","rootConversationId":"c1"'],
  ['빈 stdin', false, ''],
  ['JSON 아님', false, 'not json'],
];

/**
 * 지원 범위 밖 입력: 두 키 이름이나 두 값에 JSON 유니코드 이스케이프가 있는 경우. agy 가 이렇게 보내는 사례는 확인하지 못했다.
 * node 경로는 JSON.parse 로 풀어 정확히 판정한다. sh 경로는 이스케이프를 풀지 않으므로 판정하지 않고 최상위로 보아 안내를 낸다.
 * [이름, node 경로에서 subagent 인가, sh 경로에서 subagent 인가, 입력]
 */
const ESCAPED_INPUTS = [
  ['값 이스케이프: 같은 ID(c\\u0031 = c1)', false, false, '{"conversationId":"c\\u0031","rootConversationId":"c1"}'],
  ['값 이스케이프: 다른 ID(c\\u0032 ≠ c1)', true, false, '{"conversationId":"c\\u0032","rootConversationId":"c1"}'],
  ['키 이스케이프(conversation\\u0049d)', true, false, '{"conversation\\u0049d":"c2","rootConversationId":"c1"}'],
];

for (const [runtime, options, sh] of [
  ['node 있음', { tools: missingHerdr }, false],
  ['node 없음', { node: false }, true],
  ['node 18 미만', { node: false, tools: { ...HEALTHY, node: '#!/bin/sh\nprintf 16\n' } }, true],
]) {
  test(`Antigravity hook(${runtime}): 유니코드 이스케이프 입력은 ${sh ? '판정하지 않고 최상위로 보아 안내한다' : 'JSON 을 풀어 판정한다'}`, (t) => {
    const fx = fixture(t, options);
    for (const [name, nodeSubagent, shSubagent, input] of ESCAPED_INPUTS) {
      const res = runAgy(fx, input);
      assert.equal(res.status, 0, name);
      assert.equal(res.stderr, '', name);
      if (sh ? shSubagent : nodeSubagent) assert.equal(res.stdout, '', name);
      else assert.match(injected(res.stdout), /설치되어 있지 않습니다|최소 18 이상/, name);
    }
  });
}

for (const [runtime, options] of [
  ['node 있음', { tools: missingHerdr }],
  ['node 없음', { node: false }],
  ['node 18 미만', { node: false, tools: { ...HEALTHY, node: '#!/bin/sh\nprintf 16\n' } }],
]) {
  test(`Antigravity hook(${runtime}): 입력 형태가 달라도 subagent 대화만 거른다`, (t) => {
    const fx = fixture(t, options);
    for (const [name, subagent, input] of SUBAGENT_INPUTS) {
      const res = runAgy(fx, input);
      assert.equal(res.status, 0, name);
      assert.equal(res.stderr, '', name);
      if (subagent) assert.equal(res.stdout, '', name);
      else assert.match(injected(res.stdout), /설치되어 있지 않습니다|최소 18 이상/, name);
    }
  });
}
