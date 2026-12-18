import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { IGNORE_BLOCK, IGNORE_MARKER } from './issue-common.mjs';

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const BRANCH = 'fix/7-demo';
/**
 * wt·git-wt 만 숨긴 PATH. 이 둘이 든 폴더는 빼고, 그 자리에 나머지 항목을 심볼릭 링크로 둔 임시 폴더를 넣는다.
 * wt 가 git·gh 와 같은 폴더(/usr/bin, /opt/homebrew/bin)에 있어도 git·gh 는 그대로 찾는다(#437).
 */
function pathWithoutWt() {
  const hidden = ['wt', 'git-wt', 'herdr'];
  let shadowRoot = null;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => {
    if (!hidden.some((name) => existsSync(path.join(dir, name)))) return dir;
    if (!shadowRoot) {
      shadowRoot = mkdtempSync(path.join(tmpdir(), 'path-without-wt-'));
      process.on('exit', () => rmSync(shadowRoot, { recursive: true, force: true }));
    }
    const shadow = mkdtempSync(path.join(shadowRoot, 'dir-'));
    for (const name of readdirSync(dir)) {
      if (!hidden.includes(name)) symlinkSync(path.join(dir, name), path.join(shadow, name));
    }
    return shadow;
  });
  return dirs.join(path.delimiter);
}

// git.provider 미설정은 wt 가 있으면 Worktrunk 를 쓴다(#435). 장비의 wt 와 무관하게 native 흐름을 보도록 기본 PATH 에서 뺀다.
const PATH_WITHOUT_WT = pathWithoutWt();

/**
 * #471: worktree 는 착수 게이트를 트래커에 실시간으로 묻는다. `issue view` 만 열린 이슈·빈 관계(관계 필드를 물으면)로 답하고
 * 나머지 명령은 실제 gh 로 넘기는 가짜 gh 를 basePath 앞에 둔 PATH. 게이트와 무관한 테스트가 네트워크 없이 ready 를 받는다.
 */
function gateGhPath(basePath = process.env.PATH) {
  const bin = mkdtempSync(path.join(tmpdir(), 'gate-gh-'));
  process.on('exit', () => rmSync(bin, { recursive: true, force: true }));
  const real = spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8', env: { ...process.env, PATH: basePath } }).stdout.trim();
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "api --hostname" ] && exit 0',
    'if [ "$1 $2" = "issue view" ]; then',
    '  case "$*" in',
    '    *blockedBy*) printf \'{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n\' "$3" ;;',
    '    *) printf \'{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/o/r/issues/%s"}\\n\' "$3" "$3" ;;',
    '  esac',
    '  exit 0',
    'fi',
    real ? `exec "${real}" "$@"` : 'exit 1',
  ].join('\n'), { mode: 0o755 });
  return `${bin}${path.delimiter}${basePath}`;
}
const GATE_PATH = gateGhPath(PATH_WITHOUT_WT);
const GATE_BIN = GATE_PATH.split(path.delimiter)[0];

function sh(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** stdout 의 KEY=VALUE 줄만 모은다. */
function keys(out) {
  return Object.fromEntries(out.split('\n')
    .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v]));
}

/** 원격·origin/HEAD·가짜 HOME 을 가진 격리 저장소. 이슈 #7 은 bug 라벨이라 브랜치 prefix 가 fix 다. */
function fixture(t, { layout = 'sibling', git = null, env: extraEnv = {} } = {}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-worktree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  const settings = { ...(layout ? { worktree: { layout } } : {}), ...(git ? { git } : {}) };
  writeFileSync(path.join(home, '.issue', 'settings.json'), `${JSON.stringify(settings)}\n`);
  const env = {
    ...process.env, HOME: home, PATH: GATE_PATH, ...extraEnv,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const origin = path.join(dir, 'origin.git');
  const gitIn = (cwd, ...args) => {
    const r = sh(cwd, 'git', args, env);
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`);
    return r.out.trim();
  };
  const g = (...args) => gitIn(repo, ...args);
  sh(dir, 'git', ['init', '--bare', '-b', 'main', origin], env);
  sh(dir, 'git', ['init', '-b', 'main', repo], env);
  writeFileSync(path.join(repo, '.gitignore'), `${IGNORE_BLOCK.join('\n')}\n`);
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  g('add', '-A'); g('commit', '-m', 'init');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git');
  g('push', 'origin', 'main'); g('fetch', 'origin'); g('remote', 'set-head', 'origin', 'main');

  mkdirSync(path.join(repo, '.issue/7'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/7/issue.json'), JSON.stringify({ number: 7, labels: [{ name: 'bug' }], body: '' }));

  const run = (...args) => sh(repo, process.execPath, [SCRIPT, ...args], env);
  const worktreeCount = () => g('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
  return { dir, repo, origin, env, g, gitIn, run, worktreeCount };
}

function stubHerdr(f, { running = true, fail = false, enable = true } = {}) {
  const bin = path.join(f.dir, 'herdr-bin');
  const log = path.join(f.dir, 'herdr-calls');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), `#!/bin/sh
printf '%s\\n' "$*" >> "$HERDR_TEST_LOG"
if [ "$1" = status ]; then printf '{"server":{"running":${running}}}\\n'; exit 0; fi
${fail ? 'printf "open failed\\n" >&2; exit 1' : 'printf "{}\\n"; exit 0'}
`, { mode: 0o755 });
  f.env.PATH = `${bin}${path.delimiter}${f.env.PATH}`;
  f.env.HERDR_TEST_LOG = log;
  if (enable) {
    delete f.env.NODE_TEST_CONTEXT;
    delete f.env.SAMSARA_DISABLE_HERDR;
  }
  return () => existsSync(log) ? readFileSync(log, 'utf8') : '';
}

test('NODE_TEST_CONTEXT 없이도 일반 테스트의 자식 CLI는 Herdr를 호출하지 않는다', (t) => {
  const f = fixture(t);
  const calls = stubHerdr(f, { enable: false });
  delete f.env.NODE_TEST_CONTEXT;
  const result = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(result.code, 0, result.err);
  assert.equal(f.worktreeCount(), 2);
  assert.equal(calls(), '');
});

test('Herdr 서버가 실행 중이면 children 생성과 재사용 시 실제 경로를 연다', (t) => {
  const f = fixture(t, { layout: 'children' });
  const calls = stubHerdr(f);
  const wt = path.join(f.repo, '.issue/worktrees/7-demo');
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const again = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(f.dir, 'other'), '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(calls().split('\n').filter((line) => line === `worktree open --cwd ${f.repo} --path ${wt} --no-focus`).length, 2);
});

test('dry-run과 중지된 Herdr 서버는 workspace를 열지 않는다', (t) => {
  const f = fixture(t);
  const calls = stubHerdr(f, { running: false });
  const dry = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  assert.equal(dry.code, 0, dry.err);
  assert.equal(calls(), '');
  const result = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(result.code, 0, result.err);
  assert.equal(calls(), 'status --json\n');
});

test('worktree 생성이 실패하면 Herdr를 호출하지 않는다', (t) => {
  const f = fixture(t);
  const calls = stubHerdr(f);
  writeFileSync(path.join(f.dir, 'repo-issue-7'), 'occupied');
  const result = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.notEqual(result.code, 0);
  assert.equal(calls(), '');
});

test('Herdr 열기 실패는 경고하고 생성된 worktree를 유지한다', (t) => {
  const f = fixture(t);
  const calls = stubHerdr(f, { fail: true });
  const result = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /Herdr workspace를 자동으로 열지 못했다/);
  assert.match(calls(), /worktree open/);
  assert.equal(f.worktreeCount(), 2);
});

test('T10 sibling: 저장소 옆에 <repo>-issue-<n> 을 만들고 세 키를 출력한다', (t) => {
  const f = fixture(t);
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-7');
  assert.deepEqual(keys(r.out), { WORKTREE_PATH: wt, WORKTREE_DISPLAY: wt, BRANCH });
  assert.match(r.out, /브랜치 : fix\/7-demo \(신규, origin\/main 기준\)/);
  assert.match(r.out, /✓ 워크트리 준비 완료/);
  assert.equal(f.gitIn(wt, 'branch', '--show-current'), BRANCH);
  assert.equal(f.gitIn(wt, 'rev-parse', 'HEAD'), f.g('rev-parse', 'origin/main'));
});

test('T10 children: .issue/worktrees/<n>-<slug> 에 만들고 표시 경로는 상대 경로다', (t) => {
  const f = fixture(t, { layout: 'children' });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.repo, '.issue/worktrees/7-demo');
  assert.deepEqual(keys(r.out), { WORKTREE_PATH: wt, WORKTREE_DISPLAY: '.issue/worktrees/7-demo', BRANCH });
  assert.equal(f.gitIn(wt, 'branch', '--show-current'), BRANCH);
  assert.equal(f.g('status', '--porcelain'), '');
});

test('T09 사용자 지정 경로: --path 를 그대로 쓰고 설정과 다르면 경고만 한다', (t) => {
  const f = fixture(t);
  const custom = path.join(f.dir, 'elsewhere');
  const r = f.run('worktree', '7', '--slug', 'demo', '--path', custom, '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(keys(r.out), { WORKTREE_PATH: custom, WORKTREE_DISPLAY: custom, BRANCH });
  assert.match(r.err, /설정\(layout=sibling\)과 다른 경로를 강제한다/);
  assert.equal(f.gitIn(custom, 'branch', '--show-current'), BRANCH);
});

test('T04 같은 이슈를 다시 요청하면 기존 워크트리를 재사용하고 새로 만들지 않는다', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const count = f.worktreeCount();

  const again = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(keys(again.out), keys(first.out));
  assert.match(again.out, /✓ 이미 워크트리가 있다/);
  assert.equal(f.worktreeCount(), count);

  const moved = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(f.dir, 'other'), '--no-status');
  assert.equal(moved.code, 0, moved.err);
  assert.equal(keys(moved.out).WORKTREE_PATH, path.join(f.dir, 'repo-issue-7'));
  assert.equal(existsSync(path.join(f.dir, 'other')), false);
  assert.equal(f.worktreeCount(), count);
});

test('T04b 이 이슈의 워크트리 안에서 다시 부르면 slug 가 달라도 그 워크트리를 재사용한다 (#590)', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const wt = keys(first.out).WORKTREE_PATH;
  const count = f.worktreeCount();

  const inside = sh(wt, process.execPath, [SCRIPT, 'worktree', '7', '--slug', 'other', '--no-status'], f.env);
  assert.equal(inside.code, 0, inside.err);
  assert.match(inside.err, /이슈 #7 의 워크트리 안에서 실행했다\. 새로 만들지 않고 이 워크트리\(fix\/7-demo\)를 재사용한다/);
  assert.deepEqual(keys(inside.out), keys(first.out));
  assert.match(inside.out, /✓ 이미 워크트리가 있다/);
  assert.equal(f.worktreeCount(), count);
  assert.equal(existsSync(`${wt}-issue-7`), false, '워크트리 안에 기준을 둔 중첩 경로를 만들지 않는다');

  // 다른 이슈 번호면 재사용하지 않는다. 이 워크트리의 브랜치는 #7 소유라 #8 착수로 쓰지 않는다.
  const otherIssue = sh(wt, process.execPath, [SCRIPT, 'worktree', '8', '--slug', 'x', '--no-status', '--dry-run'], f.env);
  assert.doesNotMatch(otherIssue.err, /워크트리 안에서 실행했다/);
});

test('T11 로컬 브랜치가 있으면 그 브랜치를 그대로 체크아웃한다', (t) => {
  const f = fixture(t);
  f.g('branch', BRANCH, 'main');
  writeFileSync(path.join(f.repo, 'local.txt'), 'local\n');
  f.g('add', 'local.txt'); f.g('commit', '-m', 'main moves on');
  const branchSha = f.g('rev-parse', BRANCH);

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /브랜치 : fix\/7-demo \(기존 재사용\)/);
  const wt = keys(r.out).WORKTREE_PATH;
  assert.equal(f.gitIn(wt, 'rev-parse', 'HEAD'), branchSha);
  assert.equal(f.gitIn(wt, 'branch', '--show-current'), BRANCH);
});

test('T11 원격 브랜치만 있으면 추적 브랜치를 만들어 체크아웃한다', (t) => {
  const f = fixture(t);
  const other = path.join(f.dir, 'other');
  f.gitIn(f.dir, 'clone', f.origin, other);
  f.gitIn(other, 'switch', '-c', BRANCH);
  writeFileSync(path.join(other, 'remote.txt'), 'remote\n');
  f.gitIn(other, 'add', 'remote.txt'); f.gitIn(other, 'commit', '-m', 'remote work');
  f.gitIn(other, 'push', 'origin', BRANCH);
  const remoteSha = f.gitIn(other, 'rev-parse', 'HEAD');
  f.g('fetch', 'origin');

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = keys(r.out).WORKTREE_PATH;
  assert.equal(f.gitIn(wt, 'rev-parse', 'HEAD'), remoteSha);
  assert.equal(f.gitIn(wt, 'rev-parse', '--abbrev-ref', `${BRANCH}@{upstream}`), `origin/${BRANCH}`);
  assert.match(r.out, /브랜치 : fix\/7-demo \(원격 브랜치 재사용, origin\/fix\/7-demo 추적\)/);
});

test('#350 다른 이슈 번호가 든 --branch 는 그 이슈의 워크트리를 돌려주지 않고 dry-run 과 실제 실행 모두 거부한다', (t) => {
  const f = fixture(t);
  assert.equal(f.run('worktree', '7', '--slug', 'demo', '--no-status').code, 0);
  const before = f.worktreeCount();
  for (const extra of [['--dry-run'], []]) {
    const r = f.run('worktree', '8', '--branch', BRANCH, '--no-status', ...extra);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /이슈 #7 의 브랜치다/);
    assert.doesNotMatch(r.out, /WORKTREE_PATH=/);
  }
  assert.equal(f.worktreeCount(), before);
});

for (const name of ['bad branch', 'a..b', 'a.lock', '-x']) {
  test(`#350 git 이 받지 않는 브랜치 이름 "${name}" 은 dry-run 과 실제 실행이 같은 이유로 거부한다`, (t) => {
    const f = fixture(t);
    const runs = [['--dry-run'], []].map((extra) => f.run('worktree', '7', '--branch', name, '--no-status', ...extra));
    for (const r of runs) {
      assert.equal(r.code, 1, r.out);
      assert.match(r.err, /올바른 브랜치 이름이 아니다/);
      assert.doesNotMatch(r.err, /unknown switch|usage:/);
    }
    assert.equal(f.worktreeCount(), 1);
  });
}

test('#350 원격에 없는 기준 브랜치는 dry-run 도 실제 실행처럼 exit 1 이다', (t) => {
  const f = fixture(t);
  const dry = f.run('worktree', '7', '--base', 'nope', '--no-status', '--dry-run');
  const real = f.run('worktree', '7', '--base', 'nope', '--no-status');
  assert.equal(dry.code, 1, dry.out);
  assert.match(dry.err, /기준 브랜치 origin\/nope 가 원격에 없다/);
  assert.equal(real.code, 1, real.out);
  assert.equal(f.worktreeCount(), 1);
});

test('#350 원격 브랜치를 재사용해도 원격에 없는 기준이면 dry-run 이 실제 실행처럼 exit 1 이다', (t) => {
  const f = fixture(t);
  f.g('push', 'origin', `main:${BRANCH}`);
  f.g('fetch', 'origin');
  const dry = f.run('worktree', '7', '--slug', 'demo', '--base', 'nope', '--no-status', '--dry-run');
  assert.match(dry.out, /원격 브랜치 재사용/);
  assert.equal(dry.code, 1, dry.out);
  assert.equal(f.run('worktree', '7', '--slug', 'demo', '--base', 'nope', '--no-status').code, 1);
});

for (const command of ['fetch', 'worktree']) {
  for (const [gate, reason, changeRemote] of [
    ['blocked', '원격 브랜치 fix/7-existing', (f) => f.gitIn(f.origin, 'branch', 'fix/7-existing', 'main')],
    ['unverified', '원격 브랜치 조회 실패', (f) => renameSync(f.origin, `${f.origin}.offline`)],
    ['blocked', '열린 PR #31', (f) => { f.env.FAKE_GH_PULL = JSON.stringify([31, 'fix/other', 'Refs #7', '']); }],
    ['unverified', '열린 PR 조회 실패', (f) => { f.env.FAKE_GH_PULL_STATUS = '1'; }],
  ]) {
    test(`#554 ${command}: ${reason} 보류 뒤 gate를 다시 실행해도 생성과 편집을 거부한다`, (t) => {
      const gh = fakeGh(t, { 7: { number: 7, state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' } });
      const f = fixture(t, { env: gh });
      const record = () => readFileSync(path.join(f.repo, '.git/samsara/gates/7.json'), 'utf8');
      const decisions = () => [
        ['Bash', { command: `git worktree add -b ${BRANCH} ../new` }],
        ['Edit', { file_path: path.join(f.repo, 'README.md'), old_string: 'x', new_string: 'y' }],
      ].map(([tool_name, tool_input]) => {
        const hook = fileURLToPath(new URL('../../../hooks/start-gate.mjs', import.meta.url));
        const r = spawnSync(process.execPath, [hook], { cwd: f.repo, env: f.env, encoding: 'utf8',
          input: JSON.stringify({ cwd: f.repo, tool_name, tool_input }),
        });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow';
      });
      f.g('switch', '-c', 'fix/7-edit');
      const ready = f.run('gate', '7');
      assert.equal(ready.code, 0, ready.err);
      assert.deepEqual(decisions(), ['allow', 'allow']);
      const before = record();
      changeRemote(f);
      const args = [command, '7', '--no-status', ...(command === 'worktree' ? ['--branch', BRANCH] : [])];
      for (const extra of [['--dry-run'], []]) {
        const held = f.run(...args, ...extra);
        assert.equal(held.code, 10, held.err);
        assert.ok(held.err.split('\n').includes(`DUPLICATE_START_HOLD=${reason}`), held.err);
        if (extra.length) assert.equal(record(), before);
      }
      assert.deepEqual(decisions(), ['deny', 'deny']);
      assert.equal(JSON.parse(record()).gate, gate);
      f.g('switch', '-c', 'fix/7-existing');
      const retry = f.run('gate', '7', '--allow-pending-predecessors');
      assert.equal(retry.code, 2, retry.out);
      assert.equal(keys(retry.out).GATE, gate);
      assert.equal(JSON.parse(record()).gate, gate);
      assert.deepEqual(decisions(), ['deny', 'deny']);
    });
  }
}

test('#554 관계 gate는 기존 PR이 있어도 재진입을 허용하고, 착수 보류가 생긴 뒤에는 해소를 확인한다', (t) => {
  const gh = fakeGh(t, { 7: { number: 7, state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' } });
  const f = fixture(t, { env: gh });
  f.g('switch', '-c', BRANCH);
  f.env.FAKE_GH_PULL = JSON.stringify([31, BRANCH, 'Refs #7', '']);
  const gate = () => f.run('gate', '7');
  assert.equal(gate().code, 0);
  assert.equal(f.run('fetch', '7', '--no-status').code, 10);
  gh.setRelations(7, { subIssues: { nodes: [{ number: 8, state: 'OPEN' }], totalCount: 1 } });
  assert.match(gate().out, /HAS_OPEN_SUB_ISSUES/);
  gh.setRelations(7, NO_RELATIONS);
  assert.equal(gate().code, 2);
  delete f.env.FAKE_GH_PULL;
  const cleared = gate();
  assert.equal(cleared.code, 0, cleared.err);
  assert.deepEqual(keys(cleared.out), { GATE: 'ready', GATE_REASONS: '' });
});

test('#554 PR 조회와 관계 보류가 해소되면 gate는 생성하려던 원격 브랜치를 중복으로 보지 않는다', (t) => {
  const gh = fakeGh(t, { 7: { number: 7, state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' } });
  const f = fixture(t, { env: gh });
  f.gitIn(f.origin, 'branch', BRANCH, 'main');
  f.env.FAKE_GH_PULL_STATUS = '1';
  const held = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(held.code, 10, held.err);
  assert.match(held.err, /DUPLICATE_START_HOLD=열린 PR 조회 실패/);
  gh.setRelations(7, { subIssues: { nodes: [{ number: 8, state: 'OPEN' }], totalCount: 1 } });
  assert.match(f.run('gate', '7').out, /HAS_OPEN_SUB_ISSUES/);
  gh.setRelations(7, NO_RELATIONS);
  delete f.env.FAKE_GH_PULL_STATUS;
  const cleared = f.run('gate', '7');
  assert.equal(cleared.code, 0, cleared.err);
  assert.equal(keys(cleared.out).GATE, 'ready');
});

test('#554 보류를 해소한 fetch --dry-run은 판정과 이슈 파일을 쓰지 않는다', (t) => {
  const f = fixture(t, { env: fakeGh(t, { 7: { number: 7, state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' } }) });
  f.env.FAKE_GH_PULL_STATUS = '1';
  assert.equal(f.run('fetch', '7', '--no-status').code, 10);
  const file = path.join(f.repo, '.git/samsara/gates/7.json');
  const before = readFileSync(file, 'utf8');
  const issueDir = path.join(f.repo, '.issue/7');
  rmSync(issueDir, { recursive: true });
  delete f.env.FAKE_GH_PULL_STATUS;
  const dry = f.run('fetch', '7', '--dry-run');
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(dry.err.match(/^GATE_RECORDED=.*$/gm), ['GATE_RECORDED=false']);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(existsSync(issueDir), false);
});

test('#350 영문·숫자가 없는 slug 는 issue-<n> 으로 대신해 브랜치와 children 경로가 - 로 끝나지 않는다', (t) => {
  const f = fixture(t, { layout: 'children' });
  const r = f.run('worktree', '7', '--slug', '한글', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /issue-7 로 대신한다/);
  assert.equal(keys(r.out).BRANCH, 'fix/7-issue-7');
  assert.equal(keys(r.out).WORKTREE_DISPLAY, '.issue/worktrees/7');
});

test('#350 기준 브랜치를 --branch 로 주면 주 체크아웃을 돌려주지 않고 dry-run 과 실제 실행 모두 거부한다', (t) => {
  const f = fixture(t);
  for (const extra of [['--dry-run'], []]) {
    const r = f.run('worktree', '7', '--branch', 'main', '--no-status', ...extra);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /기준 브랜치 main 를 작업 브랜치로 쓰지 않는다/);
    assert.doesNotMatch(r.out, /WORKTREE_PATH=/);
  }
  assert.equal(f.worktreeCount(), 1);
});

const NO_RELATIONS = {
  parent: null, subIssues: { nodes: [], totalCount: 0 }, blockedBy: { nodes: [], totalCount: 0 }, blocking: { nodes: [], totalCount: 0 },
};

/**
 * issue view 에 대해 이슈 번호별로 응답하는 가짜 gh. 표에 없는 번호는 조회 실패(exit 1)다.
 * 관계 필드(blockedBy 등)를 물으면 이슈의 relations(없으면 빈 관계)로 답한다. setRelations 로 나중에 바꿀 수 있다.
 */
function fakeGh(t, issues) {
  const bin = mkdtempSync(path.join(tmpdir(), 'issue-start-fake-gh-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const setRelations = (number, relations) => writeFileSync(path.join(bin, `${number}.rel.json`), JSON.stringify({
    url: `https://github.com/o/r/issues/${number}`, ...NO_RELATIONS, ...relations,
  }));
  for (const [number, { relations, ...issue }] of Object.entries(issues)) {
    writeFileSync(path.join(bin, `${number}.json`), JSON.stringify(issue));
    setRelations(number, relations);
  }
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "auth status" ] && exit 0',
    'case "$1 $4" in "api repos/o/r/pulls?"*) printf "%s" "$FAKE_GH_PULL"; exit "${FAKE_GH_PULL_STATUS:-0}";; esac',
    '[ "$1 $2" = "api --hostname" ] && exit 0',
    `if [ "$1 $2" = "issue view" ]; then case "$*" in *blockedBy*) f="${bin}/$3.rel.json";; *) f="${bin}/$3.json";; esac; [ -e "$f" ] && exec cat "$f"; fi`,
    'exit 1',
  ].join('\n'), { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${PATH_WITHOUT_WT}`, setRelations };
}

test('게이트 기록 플래그는 원판정 저장 여부를 나타낸다', (t) => {
  const gh = fakeGh(t, {
    7: { number: 7, title: 't', state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' },
  });
  const f = fixture(t, { env: gh });
  const file = path.join(f.repo, '.git/samsara/gates/7.json');
  const recorded = (r) => r.err.match(/^GATE_RECORDED=.*$/gm);

  const ready = f.run('gate', '7');
  assert.equal(ready.code, 0, ready.err);
  assert.deepEqual(recorded(ready), ['GATE_RECORDED=true']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).gate, 'ready');

  gh.setRelations(7, { subIssues: { nodes: [{ number: 0, state: 'OPEN' }], totalCount: 1 } });
  const fallback = f.run('gate', '7');
  assert.notEqual(fallback.code, 0);
  assert.match(fallback.err, /착수 게이트 기록 검증에 실패/);
  assert.deepEqual(recorded(fallback), ['GATE_RECORDED=false']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).gate, 'unverified');

  gh.setRelations(7, NO_RELATIONS);
  rmSync(file);
  mkdirSync(file);
  const failed = f.run('gate', '7');
  assert.notEqual(failed.code, 0);
  assert.deepEqual(recorded(failed), ['GATE_RECORDED=false']);
  assert.match(failed.err, /착수 게이트 기록 쓰기에 실패/);
});

test('#350 issue.json 없이 트래커에서 이슈를 읽지 못하면 선행을 확인하지 못했다고 멈추고, 판정 대상을 모르므로 병행 착수 옵션으로도 넘기지 못한다(#518)', (t) => {
  const f = fixture(t, { env: fakeGh(t, {}) });
  rmSync(path.join(f.repo, '.issue/7/issue.json'));
  for (const extra of [['--dry-run'], []]) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status', ...extra);
    assert.equal(r.code, 2, r.out);
    assert.match(r.err, /착수 게이트를 확인하지 못해 워크트리를 만들지 않았다\. \(GATE=unverified GATE_REASONS=UNVERIFIED\)/);
    assert.match(r.err, /다음 행동: .*--allow-pending-predecessors/);
  }
  assert.equal(f.worktreeCount(), 1);
  const bypass = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--allow-pending-predecessors');
  assert.equal(bypass.code, 2, bypass.out);
  assert.match(bypass.err, /판정 대상 확인 실패/);
  assert.equal(f.worktreeCount(), 1);
});

test('#350 이미 착수한 이슈에 다시 들어갈 때(기존 워크트리 재사용, 끝나지 않은 기록의 --recover)는 선행을 다시 막지 않는다', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const pending = '## 선행 이슈\n\n- #5\n';
  const env = fakeGh(t, {
    5: { number: 5, title: 't', state: 'OPEN', body: '', labels: [], url: url(5) },
    7: { number: 7, title: 't', state: 'OPEN', body: pending, labels: [], url: url(7) },
  });
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = env.PATH.split(path.delimiter)[0];
  // 브랜치 생성 직후 부모(issue-start)를 SIGKILL 해 끝나지 않은 생성 기록을 남긴다.
  writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'if [ -n "$KILL_AFTER_BRANCH" ] && [ "$1" = branch ] && [ "$2" = --no-track ]; then',
    `  "${realGit}" "$@" || exit $?`,
    '  kill -9 $PPID',
    '  exit 137',
    'fi',
    `exec "${realGit}" "$@"`,
  ].join('\n'), { mode: 0o755 });
  const seed = (f) => writeFileSync(path.join(f.repo, '.issue/7/issue.json'), JSON.stringify({ number: 7, labels: [{ name: 'bug' }], body: pending }));

  const f = fixture(t, { env });
  seed(f);
  assert.equal(f.run('worktree', '7', '--slug', 'demo', '--no-status', '--allow-pending-predecessors').code, 0);
  const reuse = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(reuse.code, 0, reuse.err);
  assert.match(reuse.out, /✓ 이미 워크트리가 있다/);

  const g = fixture(t, { env });
  seed(g);
  const killed = spawnSync(process.execPath, [SCRIPT, 'worktree', '7', '--slug', 'demo', '--no-status', '--allow-pending-predecessors'], {
    cwd: g.repo, env: { ...g.env, KILL_AFTER_BRANCH: '1' }, encoding: 'utf8',
  });
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  if (process.platform !== 'linux') {
    for (const name of ['issue-7.lock', 'git-admin.lock']) rmSync(path.join(g.repo, '.git', 'samsara', 'locks', name), { force: true });
  }
  const file = path.join(g.repo, '.git/samsara/gates/7.json');
  const before = readFileSync(file, 'utf8');
  const recover = g.run('worktree', '7', '--slug', 'demo', '--no-status', '--recover');
  assert.equal(recover.code, 0, recover.err);
  assert.deepEqual(recover.err.match(/^GATE_RECORDED=.*$/gm), ['GATE_RECORDED=false']);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.doesNotMatch(recover.err, /선행/);
  assert.equal(g.worktreeCount(), 2);
});

test('#350 끝나지 않은 기록이 없으면 --recover·--dismiss 를 붙여도 선행 확인을 건너뛰지 않는다', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const f = fixture(t, { env: fakeGh(t, {
    5: { number: 5, title: 't', state: 'OPEN', body: '', labels: [], url: url(5) },
    7: { number: 7, title: 't', state: 'OPEN', body: '## 선행 이슈\n\n- #5\n', labels: [], url: url(7) },
  }) });
  for (const extra of [['--recover'], ['--recover', '--dry-run'], ['--dismiss', 'op-unknown']]) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status', ...extra);
    assert.equal(r.code, 2, `${extra.join(' ')}: ${r.out}`);
    assert.match(r.err, /착수 게이트가 막혀 워크트리를 만들지 않았다\. \(GATE=blocked GATE_REASONS=BLOCKED_BY\)/);
  }
  assert.equal(f.worktreeCount(), 1);
});

test('#350 트래커 본문에 선행이 없으면 만들고, 선행 이슈를 조회하지 못하면 멈춘다', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const f = fixture(t, { env: fakeGh(t, {
    7: { number: 7, title: 't', state: 'OPEN', body: '## 선행 이슈\n\n- #5\n', labels: [], url: url(7) },
  }) });
  rmSync(path.join(f.repo, '.issue/7/issue.json'));
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 2, r.out);
  assert.match(r.err, /UNVERIFIED: 선행 확인 실패: #5 조회 실패/);
  assert.match(r.err, /착수 게이트를 확인하지 못해 워크트리를 만들지 않았다/);
  assert.equal(f.worktreeCount(), 1);

  const g = fixture(t, { env: fakeGh(t, { 7: { number: 7, title: 't', state: 'OPEN', body: '본문\n', labels: [], url: url(7) } }) });
  rmSync(path.join(g.repo, '.issue/7/issue.json'));
  assert.equal(g.run('worktree', '7', '--slug', 'demo', '--no-status').code, 0);
});

test('#350 선행 이슈가 끝나지 않았으면 worktree 직접 호출도 만들지 않고, 병행 착수 옵션이면 만든다', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const f = fixture(t, { env: fakeGh(t, {
    5: { number: 5, title: 't', state: 'OPEN', body: '', labels: [], url: url(5) },
    7: { number: 7, title: 't', state: 'OPEN', body: '## 선행 이슈\n\n- #5\n', labels: [], url: url(7) },
  }) });

  for (const extra of [['--dry-run'], []]) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status', ...extra);
    assert.equal(r.code, 2, r.out);
    assert.match(r.err, /BLOCKED_BY: 끝나지 않은 선행: #5/);
    assert.match(r.err, /착수 게이트가 막혀 워크트리를 만들지 않았다/);
    assert.match(r.err, /다음 행동: .*--allow-pending-predecessors/);
  }
  assert.equal(f.worktreeCount(), 1);

  const parallel = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--allow-pending-predecessors');
  assert.equal(parallel.code, 0, parallel.err);
  assert.match(parallel.err, /--allow-pending-predecessors 로 넘김 — BLOCKED_BY/);
  assert.equal(f.worktreeCount(), 2);
  // 넘긴 사실은 git common dir 의 gate 기록에 남는다.
  const record = JSON.parse(readFileSync(path.join(f.repo, '.git', 'samsara', 'gates', '7.json'), 'utf8'));
  assert.equal(record.command, 'worktree');
  assert.equal(record.gate, 'ready');
  assert.deepEqual(record.bypassed.map((r) => r.code), ['BLOCKED_BY']);
});

test('#471 선행·관계 조회가 실패하면 fetch 는 통과하지 않고 exit 2 로 멈추며 이슈를 저장하지 않는다', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const gh = fakeGh(t, {
    7: { number: 7, title: 't', state: 'OPEN', body: '## 선행 이슈\n\n- #5\n', labels: [], url: url(7) },
    8: { number: 8, title: 't', state: 'OPEN', body: '', labels: [], url: url(8) },
  });
  const f = fixture(t, { env: gh });
  rmSync(path.join(f.repo, '.issue/7/issue.json'));
  const pred = f.run('fetch', '7', '--no-status');
  assert.equal(pred.code, 2, pred.out);
  assert.match(pred.err, /UNVERIFIED: 선행 확인 실패: #5 조회 실패/);
  assert.match(pred.err, /GATE=unverified/);
  assert.ok(!existsSync(path.join(f.repo, '.issue/7/issue.json')), '게이트를 통과하지 못하면 수집하지 않는다');

  rmSync(path.join(gh.PATH.split(path.delimiter)[0], '8.rel.json'));
  const rel = f.run('fetch', '8', '--no-status');
  assert.equal(rel.code, 2, rel.out);
  assert.match(rel.err, /UNVERIFIED: #8 관계 조회 실패/);

  const bypass = f.run('fetch', '7', '--no-status', '--allow-pending-predecessors');
  assert.equal(bypass.code, 0, bypass.err);
  assert.match(bypass.err, /--allow-pending-predecessors 로 넘김 — UNVERIFIED/);
});

test('#471 fetch 뒤에 건 Blocked by 를 worktree 가 실시간 조회로 잡는다(저장된 issue.json 본문을 다시 쓰지 않는다)', (t) => {
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const gh = fakeGh(t, {
    5: { number: 5, title: 't', state: 'OPEN', body: '', labels: [], url: url(5) },
    7: { number: 7, title: 't', state: 'OPEN', body: '', labels: [{ name: 'bug' }], url: url(7) },
  });
  const f = fixture(t, { env: gh });
  rmSync(path.join(f.repo, '.issue/7/issue.json'));
  const fetched = f.run('fetch', '7', '--no-status');
  assert.equal(fetched.code, 0, fetched.err);
  assert.ok(existsSync(path.join(f.repo, '.issue/7/issue.json')), 'fetch 는 선행 없는 본문을 저장했다');

  gh.setRelations(7, { blockedBy: { nodes: [{ number: 5, state: 'OPEN', url: url(5) }], totalCount: 1 } });
  for (const extra of [['--dry-run'], []]) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status', ...extra);
    assert.equal(r.code, 2, r.out);
    assert.match(r.err, /GATE=blocked GATE_REASONS=BLOCKED_BY/);
    assert.match(r.err, /끝나지 않은 선행: #5/);
  }
  assert.equal(f.worktreeCount(), 1);

  const gate = f.run('gate', '7');
  assert.equal(gate.code, 2);
  assert.deepEqual(keys(gate.out), { GATE: 'blocked', GATE_REASONS: 'BLOCKED_BY' });

  gh.setRelations(7, { blockedBy: { nodes: [{ number: 5, state: 'CLOSED', url: url(5) }], totalCount: 1 } });
  writeFileSync(path.join(gh.PATH.split(path.delimiter)[0], '5.json'), JSON.stringify({ number: 5, title: 't', state: 'CLOSED', body: '', labels: [], url: url(5) }));
  assert.deepEqual(keys(f.run('gate', '7').out), { GATE: 'ready', GATE_REASONS: '' });
  assert.equal(f.run('worktree', '7', '--slug', 'demo', '--no-status').code, 0);
  assert.equal(f.worktreeCount(), 2);
});

test('T12 .issue/<n>/ 를 복사하되 evidence·pure-tree 는 빼고 기존 파일은 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const src = path.join(f.repo, '.issue/7');
  f.g('switch', '-c', BRANCH);
  writeFileSync(path.join(src, 'plan.md'), 'branch plan\n');
  f.g('add', '-f', '.issue/7/plan.md');
  f.g('commit', '-m', 'branch plan');
  f.g('switch', 'main');

  writeFileSync(path.join(src, 'plan.md'), 'main plan\n');
  mkdirSync(path.join(src, 'evidence/before'), { recursive: true });
  writeFileSync(path.join(src, 'evidence/before/a.txt'), 'old evidence\n');
  mkdirSync(path.join(src, 'pure-tree'));
  writeFileSync(path.join(src, 'pure-tree/x'), 'x\n');
  mkdirSync(path.join(src, 'images'));
  writeFileSync(path.join(src, 'images/1.png'), 'png');

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const dest = path.join(keys(r.out).WORKTREE_PATH, '.issue/7');
  assert.match(r.out, /\.issue\/7\/ 를 워크트리로 복사했다 \(2개 파일\)/);
  assert.equal(readFileSync(path.join(dest, 'issue.json'), 'utf8'), readFileSync(path.join(src, 'issue.json'), 'utf8'));
  assert.equal(readFileSync(path.join(dest, 'images/1.png'), 'utf8'), 'png');
  assert.equal(readFileSync(path.join(dest, 'plan.md'), 'utf8'), 'branch plan\n');
  assert.equal(existsSync(path.join(dest, 'evidence')), false);
  assert.equal(existsSync(path.join(dest, 'pure-tree')), false);
});

test('배치가 정해지지 않으면 exit 2 와 선택지를 출력하고 아무것도 만들지 않는다', (t) => {
  const f = fixture(t, { layout: null });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 2, r.err);
  assert.deepEqual(keys(r.out), { WORKTREE_LAYOUT_UNSET: '1', WORKTREE_LAYOUT_CHOICES: 'sibling,children' });
  assert.equal(f.worktreeCount(), 1);
  assert.notEqual(sh(f.repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${BRANCH}`]).code, 0);
});

test('워크트리가 아닌 경로가 이미 있으면 exit 1 로 멈추고 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const wt = path.join(f.dir, 'repo-issue-7');
  mkdirSync(wt);
  writeFileSync(path.join(wt, 'keep.txt'), 'keep\n');
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 1);
  assert.match(r.err, /경로가 이미 존재한다/);
  assert.equal(readFileSync(path.join(wt, 'keep.txt'), 'utf8'), 'keep\n');
  assert.notEqual(sh(f.repo, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${BRANCH}`]).code, 0);
});

test('dry-run 이 내는 세 키는 실제 생성 결과와 같다', (t) => {
  const f = fixture(t);
  const plan = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  assert.equal(plan.code, 0, plan.err);
  assert.deepEqual(plan.err.match(/^GATE_RECORDED=.*$/gm), ['GATE_RECORDED=false']);
  assert.equal(existsSync(path.join(f.repo, '.git/samsara/gates/7.json')), false);
  assert.match(plan.out, /\(dry-run\) 아무것도 생성하지 않았다/);
  const real = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(real.code, 0, real.err);
  assert.deepEqual(keys(plan.out), keys(real.out));
});

test('T01 Worktrunk(wt) 가 PATH 에 없어도 기존 흐름이 그대로 동작한다', (t) => {
  const f = fixture(t);
  const bin = path.join(f.dir, 'bin');
  mkdirSync(bin);
  const gitPath = sh(f.dir, 'sh', ['-c', 'command -v git']).out.trim();
  symlinkSync(gitPath, path.join(bin, 'git'));
  symlinkSync(path.join(GATE_PATH.split(path.delimiter)[0], 'gh'), path.join(bin, 'gh'));
  const env = { ...f.env, PATH: bin };
  assert.notEqual(spawnSync('sh', ['-c', 'command -v wt'], { env }).status, 0);

  const r = sh(f.repo, process.execPath, [SCRIPT, 'worktree', '7', '--slug', 'demo', '--no-status'], env);
  assert.equal(r.code, 0, r.err);
  assert.equal(keys(r.out).BRANCH, BRANCH);
  assert.equal(f.worktreeCount(), 2);
});

test('#286 --path 가 저장소 안이면 children 안전장치를 똑같이 적용한다', (t) => {
  const f = fixture(t);
  const inside = path.join(f.repo, 'inside');
  const refused = f.run('worktree', '7', '--slug', 'demo', '--path', inside, '--no-status');
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.err, /inside\/ 가 무시되지 않는다/);
  assert.equal(existsSync(inside), false);
  assert.equal(f.worktreeCount(), 1);

  const link = path.join(f.dir, 'link');
  symlinkSync(f.repo, link);
  const viaLink = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(link, 'inside'), '--no-status');
  assert.equal(viaLink.code, 1, viaLink.out);
  assert.equal(existsSync(inside), false);

  const dotted = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(f.repo, '..cache/wt'), '--no-status');
  assert.equal(dotted.code, 1, dotted.out);
  assert.equal(existsSync(path.join(f.repo, '..cache/wt')), false);

  writeFileSync(path.join(f.repo, '.gitignore'), 'node_modules\n');
  f.g('add', '.gitignore'); f.g('commit', '-m', 'drop issue block');
  const wt = path.join(f.repo, '.issue/worktrees/7-demo');
  const r = f.run('worktree', '7', '--slug', 'demo', '--path', wt, '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.ok(readFileSync(path.join(f.repo, '.gitignore'), 'utf8').includes(IGNORE_MARKER));
  assert.equal(f.g('check-ignore', '.issue/worktrees/7-demo/.git'), '.issue/worktrees/7-demo/.git');
});

test('#286 기존 워크트리를 재사용해도 .issue/<n>/ 를 덮어쓰지 않고 복사한다', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const dest = path.join(keys(first.out).WORKTREE_PATH, '.issue/7');
  writeFileSync(path.join(dest, 'issue.json'), 'edited in worktree\n');
  writeFileSync(path.join(f.repo, '.issue/7/plan.md'), 'plan written after\n');

  const again = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /✓ 이미 워크트리가 있다/);
  assert.equal(readFileSync(path.join(dest, 'plan.md'), 'utf8'), 'plan written after\n');
  assert.equal(readFileSync(path.join(dest, 'issue.json'), 'utf8'), 'edited in worktree\n');
});

test('#286 원격에 닿지 않으면 로컬 브랜치도 신규 워크트리에 연결하지 않는다', (t) => {
  const f = fixture(t);
  f.g('branch', BRANCH, 'main');
  f.g('config', '--unset', `url.${f.origin}.insteadOf`);
  f.g('config', `url.${path.join(f.dir, 'missing.git')}.insteadOf`, 'https://github.com/o/r.git');

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 10, r.err);
  assert.match(r.err, /DUPLICATE_START_HOLD/);
  assert.equal(keys(r.out).WORKTREE_PATH, undefined);

  mkdirSync(path.join(f.repo, '.issue/8'), { recursive: true });
  writeFileSync(path.join(f.repo, '.issue/8/issue.json'), JSON.stringify({ number: 8, labels: [{ name: 'bug' }], body: '' }));
  const fresh = f.run('worktree', '8', '--slug', 'other', '--branch', 'fix/8-other', '--no-status');
  assert.equal(fresh.code, 10, fresh.out);
  assert.match(fresh.err, /DUPLICATE_START_HOLD/);
  assert.notEqual(sh(f.repo, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/8-other']).code, 0);
});

test('#286 저장소 밖 기존 워크트리를 재사용하면 요청한 저장소 안 경로로 안전장치를 판정하지 않는다', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const gitignore = readFileSync(path.join(f.repo, '.gitignore'), 'utf8');

  const again = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(f.repo, 'inside'), '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(keys(again.out).WORKTREE_PATH, keys(first.out).WORKTREE_PATH);
  assert.equal(existsSync(path.join(f.repo, 'inside')), false);
  assert.equal(readFileSync(path.join(f.repo, '.gitignore'), 'utf8'), gitignore);
});

test('#286 저장소 안 기존 워크트리를 재사용하면 요청 경로가 밖이어도 안전장치를 건다', (t) => {
  const f = fixture(t, { layout: 'children' });
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  writeFileSync(path.join(f.repo, '.gitignore'), 'node_modules\n');
  f.g('add', '.gitignore'); f.g('commit', '-m', 'drop issue block');

  const again = f.run('worktree', '7', '--slug', 'demo', '--path', path.join(f.dir, 'outside'), '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(keys(again.out).WORKTREE_PATH, keys(first.out).WORKTREE_PATH);
  assert.ok(readFileSync(path.join(f.repo, '.gitignore'), 'utf8').includes(IGNORE_MARKER));
});

test('디렉터리 전용 ignore 패턴으로 무시된 기존 워크트리는 dry-run 에서도 재사용한다', (t) => {
  const f = fixture(t);
  const gitignore = path.join(f.repo, '.gitignore');
  writeFileSync(gitignore, 'inside/\n');
  f.g('add', '.gitignore'); f.g('commit', '-m', 'ignore inside worktree');
  const wt = path.join(f.repo, 'inside');
  f.g('worktree', 'add', '-b', BRANCH, wt);

  const plan = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  assert.equal(plan.code, 0, plan.err);
  assert.equal(readFileSync(gitignore, 'utf8'), 'inside/\n');

  const real = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(real.code, 0, real.err);
  assert.deepEqual(keys(plan.out), keys(real.out));
  assert.equal(keys(plan.out).WORKTREE_PATH, wt);
});

test('#294 재사용할 때 이미 있는 폴더 안의 새 파일도 채우고 기존 파일은 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const src = path.join(f.repo, '.issue/7');
  mkdirSync(path.join(src, 'images'));
  writeFileSync(path.join(src, 'images/a.png'), 'main a');
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const dest = path.join(keys(first.out).WORKTREE_PATH, '.issue/7');
  writeFileSync(path.join(dest, 'images/a.png'), 'worktree a');
  writeFileSync(path.join(src, 'images/b.png'), 'main b');
  mkdirSync(path.join(src, 'evidence'));
  writeFileSync(path.join(src, 'evidence/old.txt'), 'old\n');

  const again = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(readFileSync(path.join(dest, 'images/b.png'), 'utf8'), 'main b');
  assert.equal(readFileSync(path.join(dest, 'images/a.png'), 'utf8'), 'worktree a');
  assert.equal(existsSync(path.join(dest, 'evidence')), false);
});

test('#294 기존 워크트리를 재사용할 때 dry-run 의 세 키는 실제 실행과 같다', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const other = path.join(f.dir, 'other');

  const plan = f.run('worktree', '7', '--slug', 'demo', '--path', other, '--no-status', '--dry-run');
  assert.equal(plan.code, 0, plan.err);
  const real = f.run('worktree', '7', '--slug', 'demo', '--path', other, '--no-status');
  assert.equal(real.code, 0, real.err);
  for (const result of [plan, real]) {
    assert.deepEqual(result.err.match(/^GATE_RECORDED=.*$/gm), ['GATE_RECORDED=false']);
    assert.deepEqual(keys(result.out), keys(first.out));
  }
});

test('#294 재사용 복사는 폴더 심볼릭 링크와 폴더·파일 이름 충돌에서 멈추지 않는다', (t) => {
  const f = fixture(t);
  const src = path.join(f.repo, '.issue/7');
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const dest = path.join(keys(first.out).WORKTREE_PATH, '.issue/7');

  mkdirSync(path.join(f.dir, 'shared'));
  writeFileSync(path.join(f.dir, 'shared/s.txt'), 's\n');
  symlinkSync(path.join(f.dir, 'shared'), path.join(src, 'linked'));
  mkdirSync(path.join(src, 'notes'));
  writeFileSync(path.join(src, 'notes/n.md'), 'n\n');
  writeFileSync(path.join(dest, 'notes'), 'worktree file\n');
  mkdirSync(path.join(src, 'links'));
  symlinkSync('target.md', path.join(src, 'links/alias.md'));

  const again = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(keys(again.out).WORKTREE_PATH, keys(first.out).WORKTREE_PATH);
  assert.equal(readFileSync(path.join(dest, 'linked/s.txt'), 'utf8'), 's\n');
  assert.equal(readFileSync(path.join(dest, 'notes'), 'utf8'), 'worktree file\n');
  assert.equal(readlinkSync(path.join(dest, 'links/alias.md')), 'target.md');
});

test('#286 .issue 블록이 없을 때 블록이 무시하지 않을 저장소 안 경로(.issue 밖, evidence 아래)는 dry-run 도 실제 실행도 거부하고 .gitignore 를 바꾸지 않는다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.repo, '.gitignore'), 'node_modules\n');
  f.g('add', '.gitignore'); f.g('commit', '-m', 'drop issue block');
  const foo = path.join(f.repo, 'foo');

  const plan = f.run('worktree', '7', '--slug', 'demo', '--path', foo, '--no-status', '--dry-run');
  const real = f.run('worktree', '7', '--slug', 'demo', '--path', foo, '--no-status');
  assert.equal(plan.code, 1, plan.out);
  assert.equal(real.code, 1, real.out);
  assert.equal(readFileSync(path.join(f.repo, '.gitignore'), 'utf8'), 'node_modules\n');
  assert.equal(existsSync(foo), false);

  for (const rel of ['.issue/7/evidence/wt', '.issue/worktrees/evidence']) {
    const target = path.join(f.repo, rel);
    const planned = f.run('worktree', '7', '--slug', 'demo', '--path', target, '--no-status', '--dry-run');
    const ran = f.run('worktree', '7', '--slug', 'demo', '--path', target, '--no-status');
    assert.equal(planned.code, 1, `${rel}: ${planned.out}`);
    assert.equal(ran.code, 1, `${rel}: ${ran.out}`);
    assert.equal(readFileSync(path.join(f.repo, '.gitignore'), 'utf8'), 'node_modules\n');
  }
});

test('#286 .issue 바로 아래 폴더는 블록이 폴더 자체를 무시하지 않으므로 워크트리 자리로 거부한다', (t) => {
  const f = fixture(t);
  const slot = path.join(f.repo, '.issue/8');
  const plan = f.run('worktree', '7', '--slug', 'demo', '--path', slot, '--no-status', '--dry-run');
  const real = f.run('worktree', '7', '--slug', 'demo', '--path', slot, '--no-status');
  assert.equal(plan.code, 1, plan.out);
  assert.equal(real.code, 1, real.out);
  assert.equal(f.worktreeCount(), 1);
  assert.equal(f.g('status', '--porcelain'), '');
});

test('#294 재사용 복사는 워크트리 쪽 심볼릭 링크를 따라가거나 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  const src = path.join(f.repo, '.issue/7');
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const dest = path.join(keys(first.out).WORKTREE_PATH, '.issue/7');

  const outside = path.join(f.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, path.join(dest, 'images'));
  symlinkSync(path.join(f.dir, 'missing.md'), path.join(dest, 'plan.md'));
  mkdirSync(path.join(src, 'images'));
  writeFileSync(path.join(src, 'images/x.png'), 'x');
  writeFileSync(path.join(src, 'plan.md'), 'main plan\n');

  const again = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(again.code, 0, again.err);
  assert.equal(existsSync(path.join(outside, 'x.png')), false);
  assert.equal(existsSync(path.join(f.dir, 'missing.md')), false);
});

test('#294 워크트리 쪽 .issue 나 .issue/<n> 가 링크·파일이면 따라가지 않고 복사를 건너뛴다', (t) => {
  const f = fixture(t);
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 0, first.err);
  const dest = path.join(keys(first.out).WORKTREE_PATH, '.issue/7');
  rmSync(dest, { recursive: true });
  const outside = path.join(f.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, dest);

  const viaLink = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(viaLink.code, 0, viaLink.err);
  assert.equal(existsSync(path.join(outside, 'issue.json')), false);

  rmSync(dest);
  symlinkSync(path.join(f.dir, 'missing'), dest);
  const broken = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(broken.code, 0, broken.err);
  assert.equal(existsSync(path.join(f.dir, 'missing')), false);

  rmSync(dest);
  writeFileSync(dest, 'plain file\n');
  const asFile = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(asFile.code, 0, asFile.err);
  assert.equal(readFileSync(dest, 'utf8'), 'plain file\n');

  const workspace = path.dirname(dest);
  rmSync(workspace, { recursive: true });
  symlinkSync(outside, workspace);
  const workspaceLink = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(workspaceLink.code, 0, workspaceLink.err);
  assert.equal(existsSync(path.join(outside, '7')), false);

  rmSync(workspace);
  writeFileSync(workspace, 'plain file\n');
  const workspaceFile = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(workspaceFile.code, 0, workspaceFile.err);
  assert.equal(readFileSync(workspace, 'utf8'), 'plain file\n');
});

test('#294 원본의 빈 하위 폴더도 워크트리로 옮긴다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.repo, '.issue/7/notes/empty'), { recursive: true });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(path.join(keys(r.out).WORKTREE_PATH, '.issue/7/notes/empty')), true);
});

/* ------------------------------------------------------------------ git.provider (#210) */

const REAL_WT = [process.env.SAMSARA_TEST_WT, 'wt'].filter(Boolean)
  .find((cmd) => /^wt v\d/m.test(spawnSync(cmd, ['--version'], { encoding: 'utf8' }).stdout ?? '')) ?? null;
const NEEDS_WT = REAL_WT ? false : 'not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다';

/** PATH 에 둘 wt. 받은 인자를 기록하고, mode 가 fail-after-create 면 git 으로 만든 뒤 exit 1 로 끝난다. */
function wtShim(t, mode) {
  const bin = mkdtempSync(path.join(tmpdir(), 'wt-shim-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = path.join(bin, 'calls.log');
  writeFileSync(path.join(bin, 'wt'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
if (args.includes('--version')) { console.log('wt v0.83.0'); process.exit(0); }
if (${JSON.stringify(mode)} === 'hang') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); process.exit(0); }
const opt = (name) => args[args.indexOf(name) + 1];
if (${JSON.stringify(mode)} === 'fail-after-create' && args.includes('switch')) {
  spawnSync('git', ['worktree', 'add', '-b', opt('--create'), opt('--path'), opt('--base')]);
  process.stderr.write('✗ post-switch hook failed\\n');
  process.exit(1);
}
process.exit(2);
`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${GATE_PATH}`, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
}

const journalRecords = (f) => {
  const dir = path.join(f.repo, '.git', 'samsara', 'journal');
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(path.join(dir, n), 'utf8'))) : [];
};

test('T01·T67 git.provider 가 native 면 wt 가 있어도 wt 없는 장비의 미설정과 같은 출력이고 wt 를 부르지 않는다', (t) => {
  const shim = wtShim(t, 'record');
  const outputs = [[null, GATE_PATH], [{ provider: 'native' }, shim.PATH]].map(([gitSettings, PATH]) => {
    const f = fixture(t, { git: gitSettings, env: { PATH } });
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
    assert.equal(r.code, 0, r.err);
    return { out: r.out.replaceAll(f.dir, '<dir>'), err: r.err.replaceAll(f.dir, '<dir>'), keys: Object.keys(keys(r.out)) };
  });
  assert.deepEqual(outputs[1], outputs[0]);
  assert.deepEqual(outputs[0].keys, ['WORKTREE_PATH', 'WORKTREE_DISPLAY', 'BRANCH']);
  assert.deepEqual(shim.calls(), []);
});

test('#435 git.provider 미설정이면 쓸 수 있는 wt 를 고르고, 버전 미달 wt 는 한 줄 사유와 함께 native 로 대체한다', (t) => {
  const shim = wtShim(t, 'record');
  const ready = fixture(t, { env: { PATH: shim.PATH } }).run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  assert.equal(ready.code, 0, ready.err);
  assert.equal(keys(ready.out).PROVIDER, 'worktrunk');
  assert.doesNotMatch(ready.err, /Worktrunk 를 쓸 수 없어/);

  const old = mkdtempSync(path.join(tmpdir(), 'wt-old-'));
  t.after(() => rmSync(old, { recursive: true, force: true }));
  writeFileSync(path.join(old, 'wt'), '#!/bin/sh\necho "wt v0.80.0"\n', { mode: 0o755 });
  const f = fixture(t, { env: { PATH: `${old}${path.delimiter}${GATE_PATH}` } });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.equal(keys(r.out).PROVIDER, 'native');
  const warnings = r.err.split('\n').filter((line) => /Worktrunk/.test(line));
  assert.deepEqual(warnings.length, 1, r.err);
  assert.match(warnings[0], /git\.provider 미설정\(기본 auto\): Worktrunk 를 쓸 수 없어 native 로 실행한다\(PROVIDER_VERSION_UNSUPPORTED\)/);
  assert.equal(f.worktreeCount(), 2);
});

test('#438 git.provider 미설정에서 --version 이 실패하는 wt 는 사유 한 줄과 함께 native, Worktrunk 아닌 wt 는 출력 없이 native', (t) => {
  const run = (script) => {
    const bin = mkdtempSync(path.join(tmpdir(), 'wt-438-'));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    writeFileSync(path.join(bin, 'wt'), script, { mode: 0o755 });
    return fixture(t, { env: { PATH: `${bin}${path.delimiter}${GATE_PATH}` } }).run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  };
  const broken = run('#!/bin/sh\necho "error: broken install" >&2\nexit 1\n');
  assert.equal(broken.code, 0, broken.err);
  assert.equal(keys(broken.out).PROVIDER, 'native');
  const warnings = broken.err.split('\n').filter((line) => /Worktrunk/.test(line));
  assert.equal(warnings.length, 1, broken.err);
  assert.match(warnings[0], /git\.provider 미설정\(기본 auto\): Worktrunk 를 쓸 수 없어 native 로 실행한다\(PROVIDER_UNAVAILABLE\)/);

  const foreign = run('#!/bin/sh\necho "Windows Terminal 1.21"\n');
  assert.equal(foreign.code, 0, foreign.err);
  assert.equal(keys(foreign.out).PROVIDER, undefined);
  assert.doesNotMatch(foreign.err, /Worktrunk/);
});

test('git.provider=worktrunk 인데 wt 가 없으면 아무것도 만들지 않고 PROVIDER_HOLD · exit 8 로 멈춘다', (t) => {
  const f = fixture(t, { git: { provider: 'worktrunk' }, env: { PATH: GATE_PATH } });
  for (const args of [['--dry-run'], []]) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status', ...args);
    assert.equal(r.code, 8, r.err);
    assert.deepEqual(keys(r.out), { PROVIDER_HOLD: 'PROVIDER_UNAVAILABLE' });
    assert.match(r.err, /git\.provider 를 auto 로/);
  }
  assert.equal(f.worktreeCount(), 1);
  assert.equal(f.g('branch', '--list', BRANCH), '');
  assert.deepEqual(journalRecords(f), []);
});

test('git.provider=auto 는 실행 전에만 native 로 대체하고 그 사실을 출력과 Journal 에 남긴다', (t) => {
  const f = fixture(t, { git: { provider: 'auto' }, env: { PATH: GATE_PATH } });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.equal(keys(r.out).PROVIDER, 'native');
  assert.match(r.err, /Worktrunk 를 쓸 수 없어 native 로 실행한다\(PROVIDER_UNAVAILABLE\)/);
  const [record] = journalRecords(f);
  assert.equal(record.provider, 'native');
  assert.equal(record.status, 'completed');
  assert.deepEqual(
    { mode: record.providerSelection.mode, fellBack: record.providerSelection.fellBack, errorCode: record.providerSelection.errorCode },
    { mode: 'auto', fellBack: true, errorCode: 'PROVIDER_UNAVAILABLE' },
  );
});

test('T07 Worktrunk 실행 중 실패는 native 로 다시 만들지 않고, 재실행은 재조정으로 넘어가 중복 생성이 없다', (t) => {
  const shim = wtShim(t, 'fail-after-create');
  const f = fixture(t, { git: { provider: 'worktrunk' }, env: { PATH: shim.PATH } });
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 1, first.err);
  assert.match(first.err, /다른 Provider 로 다시 시도하지 않았다/);
  assert.equal(f.worktreeCount(), 2);
  assert.equal(journalRecords(f)[0].status, 'recovery-required');

  const second = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(second.code, 7, second.err);
  assert.equal(keys(second.out).RECOVERY_HOLD, '1');
  const third = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--recover');
  assert.equal(third.code, 0, third.err);
  assert.equal(f.worktreeCount(), 2);
  assert.equal(shim.calls().filter((c) => c.includes(' switch ')).length, 1);
  assert.ok(existsSync(path.join(f.dir, 'repo-issue-7', '.issue/7/issue.json')));
});

test('T07 Worktrunk 생성이 시간 초과면 남은 흔적이 없어도 Journal 을 recovery-required 로 남기고 재조정이 분류한다', (t) => {
  const shim = wtShim(t, 'hang');
  const f = fixture(t, { git: { provider: 'worktrunk' }, env: { PATH: shim.PATH, SAMSARA_WORKTRUNK_TIMEOUT_MS: '1000' } });
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(first.code, 1, first.err);
  assert.match(first.err, /1000ms 안에 끝나지 않았다/);
  assert.match(first.err, /다른 Provider 로 다시 시도하지 않았다/);
  assert.equal(f.worktreeCount(), 1);
  const [record] = journalRecords(f);
  assert.deepEqual([record.status, record.errorCode, record.provider], ['recovery-required', 'PROVIDER_TIMEOUT', 'worktrunk']);

  const preview = f.run('worktree', '7', '--slug', 'demo', '--no-status', '--dry-run');
  assert.equal(preview.code, 0, preview.err);
  assert.match(preview.out, new RegExp(`RECOVERY=${record.operationId} not-executed`));
});

test('T02 [real] git.provider=worktrunk 면 같은 계획을 Worktrunk 로 만들고 같은 키를 출력한다', { skip: NEEDS_WT }, (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'wt-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.dirname(path.resolve(REAL_WT === 'wt' ? spawnSync('sh', ['-c', 'command -v wt'], { encoding: 'utf8' }).stdout.trim() : REAL_WT));
  const f = fixture(t, { git: { provider: 'worktrunk' }, env: { PATH: [GATE_BIN, bin, PATH_WITHOUT_WT].join(path.delimiter), XDG_CONFIG_HOME: home } });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-7');
  assert.deepEqual(keys(r.out), { PROVIDER: 'worktrunk', WORKTREE_PATH: wt, WORKTREE_DISPLAY: wt, BRANCH });
  assert.equal(f.gitIn(wt, 'rev-parse', 'HEAD'), f.g('rev-parse', 'origin/main'));
  assert.ok(existsSync(path.join(wt, '.issue/7/issue.json')));
  const [record] = journalRecords(f);
  assert.deepEqual([record.provider, record.status, record.expectedBaseSha], ['worktrunk', 'completed', f.g('rev-parse', 'origin/main')]);
});

/* ------------------------------------------------------------ #211 환경 준비 */

/** 원격 main 에 파일을 커밋해 새 워크트리가 그 상태에서 시작하게 한다. */
function commitToOrigin(f, files) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(f.repo, rel)), { recursive: true });
    writeFileSync(path.join(f.repo, rel), body);
  }
  f.g('add', '-A');
  f.g('commit', '-m', 'project files');
  f.g('push', 'origin', 'main');
  f.g('fetch', 'origin');
}

const runIn = (f, cwd, ...args) => sh(cwd, process.execPath, [SCRIPT, ...args], f.env);

test('#211 기본값(꺼짐)에서는 wt.toml hook 이 있어도 아무것도 실행하지 않고 출력·guard·before 가 그대로다', (t) => {
  const f = fixture(t);
  const marker = path.join(f.dir, 'hook-ran');
  commitToOrigin(f, { '.config/wt.toml': `pre-start = "touch ${marker}"\n` });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-7');
  assert.deepEqual(keys(r.out), { WORKTREE_PATH: wt, WORKTREE_DISPLAY: wt, BRANCH });
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(wt, '.issue/7/environment.json')), false);

  const guard = runIn(f, wt, 'guard');
  assert.equal(guard.code, 0, guard.out + guard.err);
  assert.deepEqual(Object.keys(JSON.parse(guard.out).checks), ['isLinkedWorktree', 'notOnBaseBranch', 'branchHasIssueNumber']);
  const check = runIn(f, wt, 'environment', '7', '--check');
  assert.equal(check.code, 0, check.err);
  assert.deepEqual(keys(check.out), { BEFORE_GATE: 'ok' });
});

test('#211 environment 준비 실행과 --approve-hook 은 주 체크아웃에서 거부한다', (t) => {
  const f = fixture(t, { git: { worktrunk: { hooksEnabled: true } } });
  commitToOrigin(f, { '.config/wt.toml': 'pre-start = "true"\n' });
  for (const args of [[], ['--approve-hook', 'pre-start']]) {
    const r = runIn(f, f.repo, 'environment', '7', ...args);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, /이슈 워크트리 안에서만/);
  }
  assert.equal(existsSync(path.join(f.repo, '.issue/7/environment.json')), false);
  assert.equal(runIn(f, f.repo, 'environment', '7', '--check').code, 0);
});

test('#211 guard 는 깨진 environment.json 에서 예외로 끝나지 않고 SETUP_UNKNOWN 으로 사유를 남기고 막는다', (t) => {
  const f = fixture(t);
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-7');
  writeFileSync(path.join(wt, '.issue/7/environment.json'), '{broken');
  const guard = runIn(f, wt, 'guard');
  assert.equal(guard.code, 3, guard.err);
  const out = JSON.parse(guard.out);
  assert.equal(out.checks.environmentReady, false);
  assert.match(out.reason, /SETUP_UNKNOWN/);
  assert.doesNotMatch(guard.err, /\n\s+at /, '스택이 아니라 보고다');
  const capture = sh(wt, process.execPath, [fileURLToPath(new URL('./capture.mjs', import.meta.url)), '--url', 'http://127.0.0.1:9/', '--out', '.issue/7/evidence/before/a.webp'], f.env);
  assert.equal(capture.code, 9);
  assert.match(capture.out, /BEFORE_BLOCKED=SETUP_UNKNOWN/);
});

test('#211 environment 는 서로 배타인 옵션을 함께 받으면 충돌하는 옵션을 알리고 아무것도 하지 않는다', (t) => {
  const f = fixture(t, { git: { worktrunk: { autoSetup: true } } });
  mkdirSync(path.join(f.repo, 'node_modules'));
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-7');
  const record = readFileSync(path.join(wt, '.issue/7/environment.json'), 'utf8');
  for (const [args, flags] of [
    [['--check', '--teardown'], /--teardown, --check/],
    [['--approve-cache', 'node_modules', '--teardown'], /--approve-cache, --teardown/],
    [['--approve-hook', 'pre-start', '--check'], /--approve-hook, --check/],
    [['--timeout', '30'], /--timeout 은 --approve-hook 과 함께만/],
    [['--check', '--timeout', '30'], /--timeout 은 --approve-hook 과 함께만/],
    [['--approve-hook'], /--approve-hook 에 값이 필요하다/],
    [['--approve-cache', ''], /--approve-cache 에 값이 필요하다/],
    [['--approve-hook', '--check'], /--approve-hook 에 값이 필요하다/],
    [['--approve-hook', 'pre-start', '--timeout'], /--timeout 에 값이 필요하다/],
    [['--revoke-hook', '--approve-hook', 'pre-start'], /--revoke-hook 에 값이 필요하다/],
    [['--approve-cache', '-x'], /--approve-cache 에 값이 필요하다/],
    [['--approve-hook', 'pre-start', '--timeout', '86401'], /--timeout 은 1~86400 사이 정수\(초\)다: 86401/],
  ]) {
    const c = runIn(f, wt, 'environment', '7', ...args);
    assert.equal(c.code, 2, `${args.join(' ')}: ${c.out}${c.err}`);
    assert.match(c.err, /^✗ (environment 옵션이 충돌한다|--[a-z-]+ 에 값이 필요하다|--timeout 은 ).*\n\n사용법:/);
    assert.match(c.err, flags);
    assert.doesNotMatch(c.out, /BEFORE_GATE|ENVIRONMENT=|APPROVED_/);
  }
  assert.equal(readFileSync(path.join(wt, '.issue/7/environment.json'), 'utf8'), record, '기록이 바뀌지 않았다');
  assert.equal(existsSync(path.join(f.repo, '.git/samsara/environment-approvals.json')), false, '승인이 생기지 않았다');
});

test('#211 T15·T14 autoSetup 이면 메타데이터 복사 뒤 setup 을 기다리고, 승인 없는 hook 은 ENVIRONMENT_HOLD · exit 9 로 구현 전에 멈춘다', (t) => {
  const f = fixture(t, { git: { worktrunk: { hooksEnabled: true, autoSetup: true } } });
  const marker = path.join(f.dir, 'hook-ran');
  commitToOrigin(f, { '.config/wt.toml': `pre-start = "test -f .issue/7/issue.json && touch ${marker}"\n` });
  const wt = path.join(f.dir, 'repo-issue-7');

  const held = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(held.code, 9, held.err);
  assert.equal(keys(held.out).ENVIRONMENT_HOLD, 'HOOK_NOT_APPROVED');
  assert.match(held.out, /HOOK=pre-start not-approved/);
  assert.equal(existsSync(marker), false);
  assert.equal(f.worktreeCount(), 2, '워크트리는 남는다');

  const guard = runIn(f, wt, 'guard');
  assert.equal(guard.code, 3);
  assert.equal(JSON.parse(guard.out).checks.environmentReady, false);
  const blocked = runIn(f, wt, 'environment', '7', '--check');
  assert.equal(blocked.code, 9);
  assert.deepEqual(keys(blocked.out), { BEFORE_GATE: 'HOOK_NOT_APPROVED' });

  const approved = runIn(f, wt, 'environment', '7', '--approve-hook', 'pre-start');
  assert.equal(approved.code, 0, approved.err);
  assert.match(approved.out, /APPROVED_HOOK=pre-start sha256=[0-9a-f]{64} timeoutMs=600000/);
  // 실패한 기록은 다시 실행하면 처음부터 다시 준비한다. 메타데이터가 먼저 있어야 hook 이 성공한다.
  const ready = runIn(f, wt, 'environment', '7');
  assert.equal(ready.code, 0, ready.out + ready.err);
  assert.match(ready.out, /HOOK=pre-start ran log=\.issue\/7\/environment\/pre-start\.log/);
  assert.match(ready.out, /ENVIRONMENT=completed/);
  assert.equal(existsSync(marker), true);
  assert.deepEqual(keys(runIn(f, wt, 'environment', '7', '--check').out), { BEFORE_GATE: 'ok' });
  assert.equal(JSON.parse(runIn(f, wt, 'guard').out).checks.environmentReady, true);
});

test('#211 T14 승인된 hook 이 실패하면 worktree 가 HOOK_FAILED · exit 9 로 멈추고 재실행해도 completed 로 바뀌지 않는다', (t) => {
  const f = fixture(t, { git: { worktrunk: { hooksEnabled: true, autoSetup: true } } });
  commitToOrigin(f, { '.config/wt.toml': 'pre-start = "exit 4"\n' });
  const first = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(keys(first.out).ENVIRONMENT_HOLD, 'HOOK_NOT_APPROVED');
  const wt = path.join(f.dir, 'repo-issue-7');
  runIn(f, wt, 'environment', '7', '--approve-hook', 'pre-start');
  for (let i = 0; i < 2; i += 1) {
    const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
    assert.equal(r.code, 9, r.err);
    assert.equal(keys(r.out).ENVIRONMENT_HOLD, 'HOOK_FAILED');
    assert.match(r.out, /HOOK=pre-start failed \(exit-code\)/);
  }
});

test('#211 T63 native git hook(core.hooksPath post-checkout)과 smudge filter 는 SAMSARA 가 끄지 않고 생성 중에 돈다. 추적 파일을 바꾸면 무결성 검사가 막는다', (t) => {
  const f = fixture(t, { git: { worktrunk: { hooksEnabled: true, autoSetup: true } } });
  const hooks = path.join(f.dir, 'githooks');
  mkdirSync(hooks);
  const hookMarker = path.join(f.dir, 'post-checkout-ran');
  const filterMarker = path.join(f.dir, 'smudge-ran');
  writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch ${hookMarker}\necho hooked >> README.md\n`, { mode: 0o755 });
  commitToOrigin(f, { '.gitattributes': 'data.txt filter=mark\n', 'data.txt': 'payload\n' });
  f.g('config', 'core.hooksPath', hooks);
  f.g('config', 'filter.mark.smudge', `sh -c 'touch ${filterMarker}; cat'`);
  f.g('config', 'filter.mark.clean', 'cat');

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(existsSync(hookMarker), true, 'post-checkout 이 돌았다');
  assert.equal(existsSync(filterMarker), true, 'smudge filter 가 돌았다');
  assert.equal(f.g('config', 'core.hooksPath'), hooks, 'SAMSARA 는 core.hooksPath 를 바꾸지 않았다');
  assert.equal(r.code, 9, r.err);
  assert.equal(keys(r.out).ENVIRONMENT_HOLD, 'SOURCE_TREE_CHANGED');
});

test('#211 T49 autoSetup 은 승인된 cache 만 원본 체크아웃에서 복사하고 .issue 와 secret 은 옮기지 않는다', (t) => {
  const f = fixture(t, { git: { worktrunk: { autoSetup: true } } });
  commitToOrigin(f, { '.gitignore': `${IGNORE_BLOCK.join('\n')}\nnode_modules/\n` });
  mkdirSync(path.join(f.repo, 'node_modules/pkg'), { recursive: true });
  writeFileSync(path.join(f.repo, 'node_modules/pkg/index.js'), '1\n');
  writeFileSync(path.join(f.repo, 'node_modules/pkg/.env'), 'SECRET=1\n');
  mkdirSync(path.join(f.repo, 'node_modules/.issue/7/evidence'), { recursive: true });
  writeFileSync(path.join(f.repo, 'node_modules/.issue/7/evidence/old.txt'), 'x\n');
  const approve = runIn(f, f.repo, 'environment', '7', '--approve-cache', 'node_modules');
  assert.equal(approve.code, 0, approve.err);
  const denied = runIn(f, f.repo, 'environment', '7', '--approve-cache', '.issue');
  assert.equal(denied.code, 1);

  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /CACHE=node_modules copied files=1 bytes=2/);
  const wt = path.join(f.dir, 'repo-issue-7');
  assert.equal(readFileSync(path.join(wt, 'node_modules/pkg/index.js'), 'utf8'), '1\n');
  assert.equal(existsSync(path.join(wt, 'node_modules/pkg/.env')), false);
  assert.equal(existsSync(path.join(wt, 'node_modules/.issue')), false);
  assert.deepEqual(readdirSync(path.join(wt, '.issue/7')).sort(), ['environment.json', 'issue.json']);

  const down = runIn(f, wt, 'environment', '7', '--teardown');
  assert.equal(down.code, 0, down.err);
  assert.deepEqual(keys(down.out), { ENVIRONMENT: 'torn-down', REMOVED: 'node_modules' });
  assert.equal(existsSync(path.join(wt, 'node_modules')), false);
  assert.equal(existsSync(path.join(f.repo, 'node_modules/pkg/index.js')), true);
});

test('#351 environment --approve-cache 는 추적 파일·없는 경로를 거부하고 --revoke-cache·--revoke-hook 으로 잘못 승인한 것을 지운다', (t) => {
  const f = fixture(t, { git: { worktrunk: { autoSetup: true } } });
  commitToOrigin(f, { '.gitignore': `${IGNORE_BLOCK.join('\n')}\nnode_modules/\n` });
  mkdirSync(path.join(f.repo, 'node_modules'));
  writeFileSync(path.join(f.repo, 'node_modules/a.js'), '1\n');
  const approvals = path.join(f.repo, '.git', 'samsara', 'environment-approvals.json');
  for (const [bad, reason] of [['README.md', 'tracked-or-not-ignored'], ['does-not-exist', 'missing']]) {
    const r = runIn(f, f.repo, 'environment', '7', '--approve-cache', bad);
    assert.equal(r.code, 1, bad);
    assert.match(r.err, new RegExp(`승인할 수 없다\\(${reason}\\): ${bad}`));
    assert.doesNotMatch(r.out, /APPROVED_CACHE/);
  }
  assert.equal(existsSync(approvals), false, '거부한 승인은 기록 파일도 만들지 않는다');
  assert.equal(runIn(f, f.repo, 'environment', '7', '--approve-cache', 'node_modules').code, 0);

  const legacy = JSON.parse(readFileSync(approvals, 'utf8'));
  legacy.cache.push({ path: 'README.md', approvedAt: '2026-01-01T00:00:00.000Z' });
  legacy.hooks.push({ type: 'pre-start', name: null, command: 'true', commandSha256: 'x', timeoutMs: 1000, approvedAt: '2026-01-01T00:00:00.000Z' });
  writeFileSync(approvals, JSON.stringify(legacy));
  const held = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(held.code, 9, held.err);
  assert.equal(keys(held.out).ENVIRONMENT_HOLD, 'CACHE_DENIED');
  assert.match(held.err, /environment 7 --revoke-cache README\.md/);

  const revoked = runIn(f, f.repo, 'environment', '7', '--revoke-cache', 'README.md');
  assert.equal(revoked.code, 0, revoked.err);
  assert.deepEqual(keys(revoked.out), { REVOKED_CACHE: 'README.md removed=1' });
  assert.deepEqual(keys(runIn(f, f.repo, 'environment', '7', '--revoke-hook', 'pre-start').out), { REVOKED_HOOK: 'pre-start removed=1' });
  const missHook = runIn(f, f.repo, 'environment', '7', '--revoke-hook', 'pre-start');
  assert.equal(missHook.code, 1);
  assert.equal(missHook.out, '', '실패한 철회는 REVOKED_* 를 내지 않는다');
  assert.match(missHook.err, /해당 승인 없음: pre-start \(지금 승인된 것: 없음\)/);
  const missCache = runIn(f, f.repo, 'environment', '7', '--revoke-cache', 'node_module');
  assert.equal(missCache.code, 1);
  assert.match(missCache.err, /해당 승인 없음: node_module \(지금 승인된 것: node_modules\)/);
  const conflict = runIn(f, f.repo, 'environment', '7', '--revoke-cache', 'x', '--check');
  assert.equal(conflict.code, 2);
  assert.match(conflict.err, /--revoke-cache, --check/);

  const wt = path.join(f.dir, 'repo-issue-7');
  const again = runIn(f, wt, 'environment', '7');
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /CACHE=node_modules copied/);
  assert.equal(keys(again.out).ENVIRONMENT, 'completed');
});

test('#351 저장소 설정에만 hooksEnabled·autoSetup 을 켜 두면 반영하지 않고 한 번 알린다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.repo, '.issue'), { recursive: true });
  writeFileSync(path.join(f.repo, '.issue', 'settings.json'), JSON.stringify({ git: { worktrunk: { hooksEnabled: true, autoSetup: true } } }));
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.equal(keys(r.out).ENVIRONMENT, undefined, '환경 준비를 돌리지 않는다');
  const warnings = r.err.split('\n').filter((line) => line.includes('반영하지 않는다'));
  assert.equal(warnings.length, 1, r.err);
  assert.match(warnings[0], /git\.worktrunk\.hooksEnabled, git\.worktrunk\.autoSetup = true .*사용자 설정/);

  writeFileSync(path.join(f.dir, 'home', '.issue', 'settings.json'), JSON.stringify({ worktree: { layout: 'sibling' }, git: { worktrunk: { autoSetup: true } } }));
  const check = runIn(f, path.join(f.dir, 'repo-issue-7'), 'environment', '7', '--check');
  assert.doesNotMatch(check.err, /autoSetup = true/, '사용자 설정이 켠 키는 알리지 않는다');
  assert.match(check.err, /git\.worktrunk\.hooksEnabled = true .*반영하지 않는다/);

  writeFileSync(path.join(f.dir, 'home', '.issue', 'settings.json'), JSON.stringify({ worktree: { layout: 'sibling' }, git: { worktrunk: { hooksEnabled: false, autoSetup: false } } }));
  const off = runIn(f, path.join(f.dir, 'repo-issue-7'), 'environment', '7', '--check');
  assert.doesNotMatch(off.err, /반영하지 않는다/, '사용자 설정이 직접 끈 키는 알리지 않는다');
});

test('#211 [real] git.provider=worktrunk 는 hooksEnabled 와 무관하게 Worktrunk 프로젝트 hook 을 돌리지 않는다(ADR-011)', { skip: NEEDS_WT }, (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'wt-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.dirname(path.resolve(REAL_WT === 'wt' ? spawnSync('sh', ['-c', 'command -v wt'], { encoding: 'utf8' }).stdout.trim() : REAL_WT));
  const f = fixture(t, { git: { provider: 'worktrunk' }, env: { PATH: [GATE_BIN, bin, PATH_WITHOUT_WT].join(path.delimiter), XDG_CONFIG_HOME: home } });
  const marker = path.join(f.dir, 'hook-ran');
  commitToOrigin(f, { '.config/wt.toml': `pre-start = "touch ${marker}"\n` });
  const r = f.run('worktree', '7', '--slug', 'demo', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(marker), false);
});
