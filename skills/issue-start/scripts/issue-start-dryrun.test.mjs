import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { IGNORE_BLOCK, IGNORE_MARKER } from './issue-common.mjs';

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));

function sh(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** 디렉터리 아래 모든 경로와 파일 내용. skip 에 든 절대 경로는 건너뛴다. */
function contents(dir, skip = []) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (skip.includes(p)) continue;
      const rel = path.relative(dir, p);
      if (statSync(p).isDirectory()) { out[`${rel}/`] = null; walk(p); }
      else out[rel] = readFileSync(p, 'utf8');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

/**
 * 원격·clone·가짜 HOME 을 가진 격리 저장소. 기본 브랜치 기록(.issue/settings.json)은 없다.
 * layout: 홈 설정의 worktree.layout, legacy: 홈 설정을 ~/.issue-plugin 에만 둔다, block: .gitignore 에 .issue 블록을 커밋한다.
 * negation: .issue/worktrees/.gitignore 에 블록을 되돌리는 `!*` 규칙을 커밋한다.
 * linkedIgnore: 루트 .gitignore 를 cfg/gi 를 가리키는 심볼릭 링크로 커밋한다.
 * linkedWorkspace: .issue 를 저장소 밖 디렉터리를 가리키는 심볼릭 링크로 커밋한다.
 * ignoreDir: .issue/worktrees/.gitignore 를 파일이 아닌 디렉터리로 커밋한다.
 */
function fixture(t, {
  layout, legacy = false, block = true, negation = false, linkedIgnore = false, linkedWorkspace = false, ignoreDir = false,
}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-dryrun-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const settingsDir = path.join(home, legacy ? '.issue-plugin' : '.issue');
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(path.join(settingsDir, 'settings.json'), `${JSON.stringify({ worktree: { layout } })}\n`);
  // worktree 는 착수 게이트를 트래커에 실시간으로 묻는다(#471). 실제 gh 대신 열린 이슈와 빈 관계를 돌려준다.
  const bin = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-dryrun-gh-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "api --hostname" ] && exit 0',
    '[ "$1 $2" = "issue view" ] || exit 1',
    'case "$*" in',
    '  *blockedBy*) printf \'{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n\' "$3" ;;',
    '  *) printf \'{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/o/r/issues/%s"}\\n\' "$3" "$3" ;;',
    'esac',
  ].join('\n'), { mode: 0o755 });
  const env = {
    ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const g = (...args) => assert.equal(sh(repo, 'git', args, env).code, 0, args.join(' '));
  sh(dir, 'git', ['init', '--bare', '-b', 'main', path.join(dir, 'origin.git')], env);
  sh(dir, 'git', ['init', '-b', 'main', repo], env);
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  if (block) writeFileSync(path.join(repo, '.gitignore'), `${IGNORE_BLOCK.join('\n')}\n`);
  if (negation) {
    mkdirSync(path.join(repo, '.issue/worktrees'), { recursive: true });
    writeFileSync(path.join(repo, '.issue/worktrees/.gitignore'), '!*\n');
  }
  if (linkedIgnore) {
    mkdirSync(path.join(repo, 'cfg'));
    writeFileSync(path.join(repo, 'cfg/gi'), 'node_modules\n');
    symlinkSync('cfg/gi', path.join(repo, '.gitignore'));
  }
  if (ignoreDir) {
    mkdirSync(path.join(repo, '.issue/worktrees/.gitignore'), { recursive: true });
    writeFileSync(path.join(repo, '.issue/worktrees/.gitignore/keep'), 'x\n');
  }
  if (linkedWorkspace) {
    mkdirSync(path.join(dir, 'workspace'));
    symlinkSync(path.join(dir, 'workspace'), path.join(repo, '.issue'));
  }
  g('add', '-A'); g('commit', '-m', 'init');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', 'origin', 'main'); g('fetch', 'origin'); g('remote', 'set-head', 'origin', 'main');

  const snapshot = () => ({
    dir: readdirSync(dir).sort(),
    repo: contents(repo, [path.join(repo, '.git')]),
    refs: sh(repo, 'git', ['for-each-ref'], env).out,
    worktrees: sh(repo, 'git', ['worktree', 'list', '--porcelain'], env).out,
    home: contents(home),
  });
  const worktree = (...extra) => sh(repo, process.execPath, [SCRIPT, 'worktree', '902', '--slug', 'x', '--no-status', ...extra], env);
  return { dir, repo, home, snapshot, worktree };
}

const SIBLING = (f) => path.join(f.dir, 'repo-issue-902');
const CHILDREN = (f) => path.join(f.repo, '.issue/worktrees/902-x');
const STATES = [
  ['기본 브랜치가 기록되지 않은 저장소', { layout: 'sibling' }, SIBLING],
  ['children 배치이고 .gitignore 에 .issue 블록이 없는 저장소', { layout: 'children', block: false }, CHILDREN],
  ['legacy 설정만 있는 홈 디렉터리', { layout: 'sibling', legacy: true }, SIBLING],
];

for (const [name, state, expectedPath] of STATES) {
  test(`dry-run 은 ${name}에서 파일·ref·홈 설정을 바꾸지 않는다`, (t) => {
    const f = fixture(t, state);
    const before = f.snapshot();
    const r = f.worktree('--dry-run');
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.split('\n').includes(`WORKTREE_PATH=${expectedPath(f)}`), r.out);
    assert.match(r.out, /^WORKTREE_DISPLAY=.+$/m);
    assert.match(r.out, /^BRANCH=fix\/902-x$/m);
    assert.deepEqual(f.snapshot(), before);

    const again = f.worktree('--dry-run');
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(f.snapshot(), before);
  });
}

test('블록 없는 children 배치에서 하위 .gitignore negation 이 있으면 dry-run 도 실제 실행처럼 실패한다', (t) => {
  const f = fixture(t, { layout: 'children', block: false, negation: true });
  const before = f.snapshot();
  const plan = f.worktree('--dry-run');
  assert.deepEqual(f.snapshot(), before);
  const real = f.worktree();
  assert.notEqual(real.code, 0, real.out);
  assert.equal(plan.code, real.code, plan.out);
  assert.match(plan.err, /\.issue\/worktrees\/902-x\/\.git 가 무시되지 않는다/);
});

test('루트 .gitignore 가 심볼릭 링크면 dry-run 은 링크 대상을 고치지 않고 실제 실행과 같은 판정을 낸다', (t) => {
  const f = fixture(t, { layout: 'children', block: false, linkedIgnore: true });
  const before = f.snapshot();
  const plan = f.worktree('--dry-run');
  assert.deepEqual(f.snapshot(), before);
  const real = f.worktree();
  assert.notEqual(real.code, 0, real.out);
  assert.equal(plan.code, real.code, `${plan.err}\n${real.err}`);
});

test('경로상의 하위 .gitignore 가 디렉터리면 dry-run 도 실제 실행처럼 성공한다', (t) => {
  const f = fixture(t, { layout: 'children', block: false, ignoreDir: true });
  const before = f.snapshot();
  const plan = f.worktree('--dry-run');
  assert.deepEqual(f.snapshot(), before);
  assert.equal(plan.code, 0, plan.err);
  const real = f.worktree();
  assert.equal(real.code, 0, real.err);
});

for (const [name, occupy] of [
  ['디렉터리가', (p) => mkdirSync(p)],
  ['깨진 심볼릭 링크가', (p) => symlinkSync(`${p}-missing`, p)],
]) {
  test(`워크트리 경로에 ${name} 있으면 dry-run 도 실제 실행처럼 PATH_EXISTS 로 실패한다`, (t) => {
    const f = fixture(t, { layout: 'sibling' });
    occupy(SIBLING(f));
    const before = f.snapshot();
    const plan = f.worktree('--dry-run');
    assert.deepEqual(f.snapshot(), before);
    const real = f.worktree();
    assert.notEqual(real.code, 0, real.out);
    assert.equal(plan.code, real.code, `${plan.err}\n${real.err}`);
    assert.match(plan.err, /경로가 이미 존재한다/);
    assert.match(real.err, /경로가 이미 존재한다/);
  });
}

test('블록 없는 children 경로를 일반 파일이 차지하면 dry-run 도 PATH_EXISTS 로 실패한다', (t) => {
  for (const explicit of [false, true]) {
    const f = fixture(t, { layout: 'children', block: false });
    const target = CHILDREN(f);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, 'occupied\n');
    const args = explicit ? ['--path', target] : [];
    const before = f.snapshot();

    const plan = f.worktree(...args, '--dry-run');
    assert.deepEqual(f.snapshot(), before);
    const real = f.worktree(...args);
    assert.equal(plan.code, 1, plan.err);
    assert.equal(real.code, 1, real.err);
    assert.match(plan.err, /경로가 이미 존재한다/);
    assert.match(real.err, /경로가 이미 존재한다/);
  }
});

test('.issue 가 저장소 밖을 가리키는 심볼릭 링크면 dry-run 도 실제 실행처럼 실패한다', (t) => {
  const f = fixture(t, { layout: 'children', block: false, linkedWorkspace: true });
  const before = f.snapshot();
  const plan = f.worktree('--dry-run');
  assert.deepEqual(f.snapshot(), before);
  const real = f.worktree();
  assert.notEqual(real.code, 0, real.out);
  assert.equal(plan.code, real.code, `${plan.err}\n${real.err}`);
});

test('실제 실행은 기본 브랜치를 .issue/settings.json 에 기록한다', (t) => {
  const f = fixture(t, { layout: 'sibling' });
  const r = f.worktree();
  assert.equal(r.code, 0, r.err);
  const settings = JSON.parse(readFileSync(path.join(f.repo, '.issue/settings.json'), 'utf8'));
  assert.equal(settings.git.baseBranch, 'main');
  assert.equal(existsSync(path.join(f.dir, 'repo-issue-902')), true);
});

test('실제 실행은 children 배치에서 .gitignore 에 .issue 블록을 추가한다', (t) => {
  const f = fixture(t, { layout: 'children', block: false });
  const r = f.worktree();
  assert.equal(r.code, 0, r.err);
  assert.ok(readFileSync(path.join(f.repo, '.gitignore'), 'utf8').includes(IGNORE_MARKER));
  assert.equal(existsSync(path.join(f.repo, '.issue/worktrees/902-x')), true);
});

test('실제 실행은 legacy 홈 설정을 ~/.issue 로 옮긴다', (t) => {
  const f = fixture(t, { layout: 'sibling', legacy: true });
  const r = f.worktree();
  assert.equal(r.code, 0, r.err);
  const moved = JSON.parse(readFileSync(path.join(f.home, '.issue/settings.json'), 'utf8'));
  assert.equal(moved.worktree.layout, 'sibling');
});

test('dry-run 이 알려 준 경로·브랜치로 실제 실행이 워크트리를 만든다', (t) => {
  const f = fixture(t, { layout: 'children', block: false });
  const plan = f.worktree('--dry-run');
  const real = f.worktree();
  assert.equal(real.code, 0, real.err);
  const keys = (out) => out.split('\n').filter((l) => /^(WORKTREE_PATH|WORKTREE_DISPLAY|BRANCH)=/.test(l));
  assert.deepEqual(keys(real.out), keys(plan.out));
});
