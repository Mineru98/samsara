import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

/*
 * 이슈 #186. CI 없는 저장소는 PR check 가 0개다. `merge.noCi` 설정이 켜져 있으면 check 0개를
 * "검사 없음" 으로 통과시키고, 실패한 check 와 조회 실패는 설정과 무관하게 막는다.
 * gh 는 가짜로 바꿔 끼운다. check 0개일 때 진짜 gh 는 stderr 에 "no checks reported" 를 쓰고 exit 1 한다.
 */
const DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(DIR, 'issue-merge.mjs');

const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr list") echo '[{"number":42,"state":"OPEN","url":"u","isDraft":false,"mergeable":"MERGEABLE"}]' ;;
  "pr checks")
    case "$FAKE_CHECKS" in
      zero) echo "no checks reported on the 'feat/7-x' branch" >&2; exit 1 ;;
      fail) echo '[{"state":"FAILURE","bucket":"fail"},{"state":"SUCCESS","bucket":"pass"}]' ;;
      timeout) echo '[{"state":"TIMED_OUT","bucket":"fail"}]' ;;
      cancel) echo '[{"state":"CANCELLED","bucket":"cancel"}]' ;;
      pending) echo '[{"state":"QUEUED","bucket":"pending"},{"state":"SUCCESS","bucket":"pass"}]' ;;
      pass) echo '[{"state":"SUCCESS","bucket":"pass"},{"state":"SKIPPED","bucket":"skipping"}]' ;;
      error) echo "error connecting to api.github.com" >&2; exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`;

function sh(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

function setup() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-ci-'));
  const bin = path.join(tmp, 'bin');
  const root = path.join(tmp, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  sh(tmp, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  sh(tmp, 'clone', '-q', 'origin.git', 'repo');
  sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  sh(root, 'push', '-q', 'origin', 'main');
  sh(root, 'worktree', 'add', '-q', '-b', 'feat/7-x', path.join(tmp, 'wt'));
  sh(path.join(tmp, 'wt'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  return { tmp, bin, root, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

function cli(ctx, args, checks = 'zero') {
  const r = spawnSync('node', [SCRIPT, ...args], {
    cwd: ctx.root,
    encoding: 'utf8',
    env: { ...process.env, HOME: ctx.tmp, PATH: `${ctx.bin}${path.delimiter}${process.env.PATH}`, FAKE_CHECKS: checks },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function candidate(ctx, checks) {
  const inv = cli(ctx, ['inventory'], checks);
  const item = inv.worktrees.find((c) => c.branch === 'feat/7-x');
  assert.ok(item, `feat/7-x 가 후보에 있어야 한다: ${JSON.stringify(inv)}`);
  return { noCi: inv.noCi, ...item };
}

test('설정이 없으면 check 0개는 ask 로 한 번 묻게 한다', () => {
  const ctx = setup();
  try {
    const c = candidate(ctx, 'zero');
    assert.equal(c.noCi, null);
    assert.equal(c.checks, 'none');
    assert.equal(c.ciGate, 'ask');
  } finally { ctx.cleanup(); }
});

test('#618 inventory 는 후보마다 정한 진행 범위를 싣고, 없으면 null 이다', () => {
  const ctx = setup();
  try {
    assert.equal(candidate(ctx).flow, null);
    const flows = path.join(ctx.root, '.git', 'samsara', 'flows');
    mkdirSync(flows, { recursive: true });
    writeFileSync(path.join(flows, '7.json'), JSON.stringify({ schemaVersion: 1, issue: 7, until: 'merge', source: 'option', recordedAt: 't' }));
    assert.deepEqual(candidate(ctx).flow, { until: 'merge', source: 'option', recordedAt: 't' });
  } finally { ctx.cleanup(); }
});

test('ci --set none 을 기록하면 check 0개 PR 은 검사 없음으로 후보에 남는다', () => {
  const ctx = setup();
  try {
    assert.deepEqual(cli(ctx, ['ci', '--set', 'none']), { noCi: true });
    const saved = JSON.parse(readFileSync(path.join(ctx.root, '.issue', 'settings.json'), 'utf8'));
    assert.equal(saved.merge.noCi, true);
    const c = candidate(ctx, 'zero');
    assert.equal(c.noCi, true);
    assert.equal(c.ciGate, 'no-checks');
  } finally { ctx.cleanup(); }
});

test('ci --set 이 저장소 설정을 기록하지 못하면 실제 설정 파일 경로를 알린다', () => {
  const ctx = setup();
  try {
    writeFileSync(path.join(ctx.root, '.gitignore'), '# issue-* workspace — evidence only stays committed so issue comments render\n');
    const r = spawnSync('node', [SCRIPT, 'ci', '--set', 'none'], { cwd: ctx.root, encoding: 'utf8', env: { ...process.env, HOME: ctx.tmp } });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes(`${path.join(ctx.root, '.issue', 'settings.json')} 에 기록하지 못했다.`), r.stderr);
  } finally { ctx.cleanup(); }
});

test('CI 있음으로 기록한 저장소에서 check 0개는 보류한다', () => {
  const ctx = setup();
  try {
    cli(ctx, ['ci', '--set', 'present']);
    assert.equal(candidate(ctx, 'zero').ciGate, 'hold');
  } finally { ctx.cleanup(); }
});

test('CI 없음 설정이어도 실패한 check 와 조회 실패는 막고, 통과한 check 는 통과시킨다', () => {
  const ctx = setup();
  try {
    cli(ctx, ['ci', '--set', 'none']);
    for (const checks of ['fail', 'timeout', 'cancel', 'pending']) {
      assert.equal(candidate(ctx, checks).ciGate, 'hold', checks);
    }
    const err = candidate(ctx, 'error');
    assert.equal(err.checks, null);
    assert.equal(err.ciGate, 'hold');
    assert.equal(candidate(ctx, 'pass').ciGate, 'pass');
  } finally { ctx.cleanup(); }
});

test('ci --set 은 모르는 값을 기록하지 않는다', () => {
  const ctx = setup();
  try {
    for (const value of ['yes', 'constructor', '__proto__']) {
      const r = spawnSync('node', [SCRIPT, 'ci', '--set', value], {
        cwd: ctx.root, encoding: 'utf8', env: { ...process.env, HOME: ctx.tmp },
      });
      assert.notEqual(r.status, 0, value);
    }
    assert.deepEqual(cli(ctx, ['ci']), { noCi: null });
  } finally { ctx.cleanup(); }
});

test('inventory 는 체크아웃마다의 .issue/merge 보조 트리만 빼고, 저장소 밖 경로에 .issue/merge 가 들어 있어도 후보로 남긴다', () => {
  const ctx = setup();
  try {
    const outside = path.join(ctx.tmp, 'other', '.issue', 'merge', '8', 'wt');
    const helper = path.join(ctx.root, '.issue', 'merge', 'base');
    const linkedHelper = path.join(ctx.tmp, 'wt', '.issue', 'merge', '10');
    for (const [branch, dir] of [['feat/8-y', outside], ['feat/9-z', helper], ['feat/10-w', linkedHelper]]) {
      sh(ctx.root, 'worktree', 'add', '-q', '-b', branch, dir);
      sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', branch);
    }
    const inv = cli(ctx, ['inventory']);
    const listed = [...inv.worktrees, ...inv.excluded].map((w) => w.branch);
    assert.ok(listed.includes('feat/8-y'), JSON.stringify(inv));
    assert.ok(!listed.includes('feat/9-z'), JSON.stringify(inv));
    assert.ok(!listed.includes('feat/10-w'), JSON.stringify(inv));
  } finally {
    ctx.cleanup();
  }
});
