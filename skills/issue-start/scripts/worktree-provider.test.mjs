import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { planWorktree } from './issue-start.mjs';
import {
  CREATION_MODES,
  isWithin,
  nativeGitProvider as provider,
  parseWorktreeList,
  parseWorktrunkListJson,
  WORKTRUNK_CAPABILITY_IDS,
  worktrunkDetection as worktrunk,
} from './worktree-provider.mjs';

const BRANCH = 'fix/7-demo';

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'worktree-provider-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const origin = path.join(dir, 'origin.git');
  const gitIn = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const g = (...args) => gitIn(repo, ...args);
  gitIn(dir, 'init', '--bare', '-b', 'main', origin);
  gitIn(dir, 'init', '-b', 'main', repo);
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  g('add', '-A'); g('commit', '-m', 'init');
  g('remote', 'add', 'origin', origin);
  g('push', 'origin', 'main'); g('fetch', 'origin');
  mkdirSync(path.join(repo, '.issue/7'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/7/issue.json'), JSON.stringify({ number: 7, labels: [{ name: 'bug' }] }));

  const wtPath = path.join(dir, 'repo-issue-7');
  const plan = () => provider.planCreate({
    repositoryRoot: repo, remote: 'origin', branch: BRANCH, baseRef: 'main', worktreePath: wtPath,
  });
  return { dir, repo, origin, wtPath, g, gitIn, plan };
}

test('detect·capabilities·healthCheck 는 구조화된 결과를 돌려준다', (t) => {
  const f = fixture(t);
  const found = provider.detect();
  assert.equal(found.provider, 'native');
  assert.equal(found.available, true);
  assert.match(found.version, /^\d+\.\d+/);
  assert.deepEqual(provider.capabilities().creationModes, CREATION_MODES);
  const health = provider.healthCheck({ repositoryRoot: f.repo });
  assert.equal(health.ok, true);
  assert.deepEqual(health.problems, []);
  assert.equal(health.gitCommonDir, path.join(f.repo, '.git'));
  assert.equal(provider.healthCheck({ repositoryRoot: f.dir }).ok, false);
});

test('planWorktree 와 dry-run 계획의 경로·브랜치·생성 모드가 실제 생성 결과와 같다', (t) => {
  const f = fixture(t);
  const policy = planWorktree(7, f.repo, { dryRun: true, slug: 'demo', layout: 'sibling', base: 'main' });
  assert.deepEqual(
    { branch: policy.branch, worktreePath: policy.worktreePath, remote: policy.remote, base: policy.base },
    { branch: BRANCH, worktreePath: f.wtPath, remote: 'origin', base: 'main' },
  );
  const plan = provider.planCreate({
    repositoryRoot: f.repo, remote: policy.remote, branch: policy.branch, baseRef: policy.base, worktreePath: policy.worktreePath,
  });
  const result = provider.create(plan);
  assert.equal(result.status, 'ok', result.detail);
  assert.deepEqual(
    { path: result.path, branch: result.branch, creationMode: result.creationMode },
    { path: plan.worktreePath, branch: plan.branch, creationMode: plan.creationMode },
  );
  assert.equal(result.creationMode, 'new-branch');
  assert.equal(result.created, true);
  assert.equal(result.verified, true);
  assert.equal(result.headSha, f.g('rev-parse', 'origin/main'));
  assert.equal(result.requestedBaseRef, 'origin/main');
});

test('기존 워크트리·로컬 브랜치·원격 브랜치·신규 생성을 결과에서 구분한다', (t) => {
  const f = fixture(t);
  assert.equal(f.plan().creationMode, 'new-branch');

  const other = path.join(f.dir, 'other');
  f.gitIn(f.dir, 'clone', f.origin, other);
  f.gitIn(other, 'switch', '-c', BRANCH);
  f.gitIn(other, 'push', 'origin', BRANCH);
  f.g('fetch', 'origin');
  assert.equal(f.plan().creationMode, 'remote-branch');

  f.g('branch', BRANCH, 'main');
  assert.equal(f.plan().creationMode, 'local-branch');
  const created = provider.create(f.plan());
  assert.equal(created.creationMode, 'local-branch');
  assert.deepEqual([created.created, created.reused], [true, false]);

  const again = f.plan();
  assert.equal(again.creationMode, 'existing-worktree');
  assert.equal(again.existingPath, created.path);
  const reused = provider.create(again);
  assert.equal(reused.status, 'ok');
  assert.deepEqual([reused.created, reused.reused, reused.verified], [false, true, true]);
  assert.equal(provider.list({ repositoryRoot: f.repo }).length, 2);
});

test('원격 브랜치를 쓰면 추적 브랜치를 만든다', (t) => {
  const f = fixture(t);
  const other = path.join(f.dir, 'other');
  f.gitIn(f.dir, 'clone', f.origin, other);
  f.gitIn(other, 'switch', '-c', BRANCH);
  f.gitIn(other, 'push', 'origin', BRANCH);
  f.g('fetch', 'origin');
  const result = provider.create(f.plan());
  assert.equal(result.creationMode, 'remote-branch');
  assert.equal(result.verified, true);
  assert.equal(f.gitIn(result.path, 'rev-parse', '--abbrev-ref', `${BRANCH}@{upstream}`), `origin/${BRANCH}`);
});

test('postcondition 을 확인하지 못하면 성공으로 처리하지 않는다', (t) => {
  const f = fixture(t);
  const fake = path.join(f.dir, 'not-a-worktree');
  mkdirSync(fake);
  const result = provider.create({ ...f.plan(), creationMode: 'existing-worktree', existingPath: fake });
  assert.equal(result.status, 'failed');
  assert.equal(result.verified, false);
  assert.equal(result.errorCode, 'POSTCONDITION_FAILED');
});

test('실패는 예외 대신 errorCode 로 알리고 beforeCreate 는 만들기 직전에 한 번 불린다', (t) => {
  const f = fixture(t);
  assert.equal(f.plan().pathExists, false);
  mkdirSync(f.wtPath);
  assert.equal(f.plan().pathExists, true);
  assert.equal(provider.create(f.plan()).errorCode, 'PATH_EXISTS');
  rmSync(f.wtPath, { recursive: true });

  f.g('remote', 'set-url', 'origin', path.join(f.dir, 'missing.git'));
  const seen = [];
  const offline = provider.create(f.plan(), { beforeCreate: (p) => seen.push(p.creationMode) });
  assert.equal(offline.errorCode, 'FETCH_FAILED');
  assert.deepEqual(seen, []);
  assert.equal(existsSync(f.wtPath), false);

  f.g('remote', 'set-url', 'origin', f.origin);
  const ok = provider.create(f.plan(), { beforeCreate: (p) => seen.push(p.creationMode) });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(seen, ['new-branch']);
});

test('원격에 닿지 않으면 로컬 브랜치만 경고와 함께 만들고 나머지 모드는 FETCH_FAILED 다', (t) => {
  const f = fixture(t);
  f.g('branch', BRANCH, 'main');
  f.g('remote', 'set-url', 'origin', path.join(f.dir, 'missing.git'));
  const r = provider.create(f.plan());
  assert.equal(r.status, 'ok');
  assert.equal(r.creationMode, 'local-branch');
  assert.equal(r.verified, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /git fetch origin main --prune 실패/);

  const other = 'fix/8-other';
  f.g('update-ref', `refs/remotes/origin/${other}`, 'main');
  const remoteOnly = provider.create(provider.planCreate({
    repositoryRoot: f.repo, remote: 'origin', branch: other, baseRef: 'main', worktreePath: path.join(f.dir, 'repo-issue-8'),
  }));
  assert.equal(remoteOnly.errorCode, 'FETCH_FAILED');
  assert.equal(existsSync(path.join(f.dir, 'repo-issue-8')), false);
});

test('inspect 와 planRemove 는 dirty·주 체크아웃·브랜치 불일치를 막는다', (t) => {
  const f = fixture(t);
  const created = provider.create(f.plan());
  assert.equal(provider.inspect({ repositoryRoot: f.repo, worktreePath: f.wtPath }).dirty, false);

  writeFileSync(path.join(f.wtPath, 'wip.txt'), 'wip\n');
  const dirty = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, expectedBranch: BRANCH });
  assert.deepEqual(dirty.blockers, ['DIRTY']);
  const refused = provider.remove(dirty);
  assert.equal(refused.errorCode, 'DIRTY');
  assert.equal(existsSync(path.join(f.wtPath, 'wip.txt')), true);

  assert.deepEqual(
    provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.repo }).blockers.includes('MAIN_CHECKOUT'),
    true,
  );
  assert.deepEqual(
    provider.planRemove({ repositoryRoot: f.repo, worktreePath: created.path, expectedBranch: 'fix/8-x' }).blockers,
    ['BRANCH_MISMATCH', 'DIRTY'],
  );
  assert.deepEqual(
    provider.planRemove({ repositoryRoot: f.repo, worktreePath: path.join(f.dir, 'nope') }).blockers,
    ['NOT_A_WORKTREE'],
  );
});

test('planRemove 는 gitignore 된 .issue/ 자료가 남은 워크트리를 지우지 않는다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  mkdirSync(path.join(f.wtPath, '.issue/7/evidence'), { recursive: true });
  writeFileSync(path.join(f.wtPath, '.issue/7/evidence/a.txt'), 'evidence\n');
  const plan = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  assert.deepEqual(plan.blockers, ['ISSUE_DATA']);
  assert.equal(provider.remove(plan).errorCode, 'ISSUE_DATA');
  assert.equal(existsSync(path.join(f.wtPath, '.issue/7/evidence/a.txt')), true);
});

test('remove 는 깨끗한 워크트리를 지우고 브랜치는 preserveBranch 에 따른다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const kept = provider.remove(provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath }));
  assert.deepEqual([kept.status, kept.worktreeRemoved, kept.branchDeleted, kept.verified], ['ok', true, false, true]);
  assert.equal(f.g('branch', '--list', BRANCH).includes(BRANCH), true);

  provider.create(f.plan());
  const dropped = provider.remove(provider.planRemove({
    repositoryRoot: f.repo, worktreePath: f.wtPath, expectedBranch: BRANCH, preserveBranch: false,
  }));
  assert.deepEqual([dropped.status, dropped.branchDeleted, dropped.verified], ['ok', true, true]);
  assert.equal(f.g('branch', '--list', BRANCH), '');
});

test('T37 planRemove 는 symlink 경로와 등록되지 않은 경로를 지우지 않는다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const link = path.join(f.dir, 'link');
  symlinkSync(f.wtPath, link);
  const viaLink = provider.planRemove({ repositoryRoot: f.repo, worktreePath: link });
  assert.deepEqual(viaLink.blockers, ['PATH_SYMLINK']);
  assert.equal(provider.remove(viaLink).errorCode, 'PATH_SYMLINK');

  const outside = path.join(f.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'keep.txt'), 'keep\n');
  const escaped = provider.planRemove({ repositoryRoot: f.repo, worktreePath: path.join(f.wtPath, '..', 'outside') });
  assert.equal(escaped.requestedPath, outside, '.. 는 경로 구간으로 풀린다');
  assert.deepEqual(escaped.blockers, ['NOT_A_WORKTREE']);
  assert.equal(provider.remove(escaped, { force: true }).errorCode, 'NOT_A_WORKTREE', 'force 도 대상 무효는 넘기지 않는다');
  assert.equal(existsSync(path.join(outside, 'keep.txt')), true);
  assert.equal(existsSync(f.wtPath), true);
});

test('isWithin 은 문자열 prefix 가 아니라 경로 구간으로 포함을 본다', () => {
  assert.equal(isWithin('/r/wt', '/r/wt'), true);
  assert.equal(isWithin('/r/wt', '/r/wt/src'), true);
  assert.equal(isWithin('/r/wt', '/r/wt-2'), false);
  assert.equal(isWithin('/r/wt', '/r/wt/../x'), false);
});

test('planRemove 는 기대 HEAD 불일치·잠금·중첩 워크트리를 막는다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const head = f.g('rev-parse', 'HEAD');
  assert.deepEqual(provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, expectedHeadSha: head }).blockers, []);
  assert.deepEqual(
    provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, expectedHeadSha: '0'.repeat(40) }).blockers,
    ['HEAD_MISMATCH'],
  );

  const inner = path.join(f.wtPath, 'inner');
  f.g('worktree', 'add', '-b', 'fix/9-inner', inner);
  const nested = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  assert.ok(nested.blockers.includes('NESTED_WORKTREE'), nested.blockers.join(','));
  f.g('worktree', 'remove', '--force', inner);

  f.g('worktree', 'lock', f.wtPath);
  const locked = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  assert.deepEqual(locked.blockers, ['LOCKED']);
  assert.equal(provider.remove(locked).errorCode, 'LOCKED');
  const forced = provider.remove(locked, { force: true });
  assert.deepEqual([forced.status, forced.worktreeRemoved, forced.remainingFiles], ['ok', true, []]);
});

test('T08 force 는 계획한 미커밋 상태만 버리고, 계획 뒤 상태가 바뀌면 PLAN_STALE 로 멈춘다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  writeFileSync(path.join(f.wtPath, 'wip.txt'), 'wip\n');
  const plan = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  assert.deepEqual(plan.blockers, ['DIRTY']);
  assert.equal(provider.remove(plan).errorCode, 'DIRTY', 'force 없이는 dirty 를 지우지 않는다');

  writeFileSync(path.join(f.wtPath, 'wip.txt'), 'wip changed\n');
  assert.equal(provider.remove(plan, { force: true }).errorCode, 'PLAN_STALE', '계획 뒤 바뀐 미커밋 내용은 버리지 않는다');
  writeFileSync(path.join(f.wtPath, 'wip.txt'), 'wip\n');
  writeFileSync(path.join(f.wtPath, 'README.md'), 'staged only\n');
  f.g('-C', f.wtPath, 'add', 'README.md');
  writeFileSync(path.join(f.wtPath, 'README.md'), 'x\n');
  const stagedPlan = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  f.g('-C', f.wtPath, 'reset', '-q', 'README.md');
  assert.equal(provider.remove(stagedPlan, { force: true }).errorCode, 'PLAN_STALE', 'stage 된 내용만 바뀌어도 멈춘다');
  f.g('-C', f.wtPath, 'commit', '--allow-empty', '-m', 'moved');
  const stale = provider.remove(plan, { force: true });
  assert.equal(stale.errorCode, 'PLAN_STALE');
  assert.equal(existsSync(path.join(f.wtPath, 'wip.txt')), true);

  const fresh = provider.remove(provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath }), { force: true });
  assert.deepEqual([fresh.status, fresh.worktreeRemoved, fresh.verified], ['ok', true, true]);
});

test('remove 가 중간에 실패해 일부만 지웠으면 recoveryRequired 로 알린다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const stuck = path.join(f.wtPath, '.issue', 'stuck');
  mkdirSync(stuck, { recursive: true });
  writeFileSync(path.join(stuck, 'x'), 'x\n');
  chmodSync(stuck, 0o555);
  let r;
  try {
    r = provider.remove(provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, discardIssueData: true }));
  } finally {
    chmodSync(stuck, 0o755);
  }
  assert.equal(r.errorCode, 'REMOVE_FAILED');
  assert.equal(r.worktreeRemoved, false);
  assert.equal(r.recoveryRequired, true, JSON.stringify(r));
  assert.ok(r.remainingFiles.length > 0);
});

test('충돌이 남은 워크트리도 계획할 수 있고 승인된 force 로 지운다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const commitIn = (cwd, branchArgs, text) => {
    if (branchArgs) f.gitIn(cwd, ...branchArgs);
    writeFileSync(path.join(cwd, 'README.md'), text);
    f.gitIn(cwd, 'commit', '-qam', text.trim());
  };
  commitIn(f.repo, ['checkout', '-q', '-b', 'side'], 'side\n');
  f.gitIn(f.repo, 'checkout', '-q', 'main');
  commitIn(f.wtPath, null, 'work\n');
  const merge = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', 'side'], { cwd: f.wtPath, encoding: 'utf8' });
  assert.notEqual(merge.status, 0, 'README.md 가 충돌한다');

  const plan = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath });
  assert.deepEqual(plan.blockers, ['DIRTY']);
  assert.match(plan.contentTree, /^[0-9a-f]{64}:[0-9a-f]{40}$/);
  const r = provider.remove(plan, { force: true });
  assert.deepEqual([r.status, r.worktreeRemoved], ['ok', true], JSON.stringify(r));
});

test('discardIssueData 는 .issue/ 차단만 풀고 지워질 ignored 파일을 보고한다', (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  mkdirSync(path.join(f.wtPath, '.issue/7'), { recursive: true });
  writeFileSync(path.join(f.wtPath, '.issue/7/plan.md'), 'plan\n');
  const plan = provider.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, discardIssueData: true });
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.ignoredFiles.includes('.issue/7/'), plan.ignoredFiles.join(','));
  assert.equal(provider.remove(plan).worktreeRemoved, true);
});

test('parseWorktreeList 는 -z 출력을 경로의 개행까지 그대로 읽는다', () => {
  const raw = [
    'worktree /r', 'HEAD aaa', 'branch refs/heads/main', '',
    'worktree /r-issue\n7', 'HEAD bbb', 'detached', 'locked', 'prunable gitdir file points to non-existent location', '',
  ].join('\0');
  assert.deepEqual(parseWorktreeList(raw), [
    { path: '/r', head: 'aaa', branch: 'main', detached: false, bare: false, locked: false, prunable: false },
    { path: '/r-issue\n7', head: 'bbb', branch: null, detached: true, bare: false, locked: true, prunable: true },
  ]);
});

/** PATH 에 가짜 wt 하나만 둔다. 가짜 wt 는 받은 인자를 기록하고 `versionLine` 을 출력한다. */
function fakeWt(t, versionLine) {
  const bin = mkdtempSync(path.join(tmpdir(), 'fake-wt-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const calls = path.join(bin, 'calls.log');
  if (versionLine !== null) {
    writeFileSync(path.join(bin, 'wt'), `#!/bin/sh\necho "$*" >> "${calls}"\necho "${versionLine}"\n`);
    chmodSync(path.join(bin, 'wt'), 0o755);
  }
  const env = { PATH: bin };
  return { env, calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []) };
}

test('Worktrunk 미설치면 PROVIDER_UNAVAILABLE 을 구조화 결과로 돌려주고 모든 항목을 지원하지 않는다', (t) => {
  const { env } = fakeWt(t, null);
  const found = worktrunk.detect({ command: 'wt', env });
  assert.equal(found.status, 'failed');
  assert.equal(found.errorCode, 'PROVIDER_UNAVAILABLE');
  assert.equal(found.available, false);
  const caps = worktrunk.capabilities(found);
  assert.deepEqual(new Set(Object.values(caps.items)), new Set(['unsupported']));
});

test('Worktrunk 가 최소 지원 버전보다 낮으면 PROVIDER_VERSION_UNSUPPORTED 다', (t) => {
  const { env } = fakeWt(t, 'wt v0.80.0');
  const found = worktrunk.detect({ command: 'wt', env });
  assert.equal(found.errorCode, 'PROVIDER_VERSION_UNSUPPORTED');
  assert.equal(found.version, '0.80.0');
  assert.equal(found.available, true);
  assert.equal(worktrunk.capabilities(found).items.customPath, 'unsupported');
});

test('실측한 지원 버전이면 ok 이고 실측 결과대로 항목을 돌려준다', (t) => {
  const { env, calls } = fakeWt(t, 'wt v0.81.0');
  const found = worktrunk.detect({ command: 'wt', env });
  assert.equal(found.status, 'ok');
  assert.equal(found.errorCode, null);
  assert.equal(found.verified, true);
  const { items } = worktrunk.capabilities(found);
  assert.deepEqual(Object.keys(items).sort(), [...WORKTRUNK_CAPABILITY_IDS].sort());
  for (const id of ['worktreeCreation', 'customPath', 'baseRef', 'preserveBranch', 'foregroundRemoval', 'hookSuppression']) {
    assert.equal(items[id], 'supported', id);
  }
  for (const id of ['dryRun', 'detachedWorktree', 'structuredError']) assert.equal(items[id], 'unsupported', id);
  assert.deepEqual(calls(), ['--version'], '판정은 --version 만 실행한다');
});

test('실측 범위보다 새 버전은 동작하되 항목을 unknown 으로 두고 지원으로 치지 않는다', (t) => {
  const { env } = fakeWt(t, 'wt v0.84.0');
  const found = worktrunk.detect({ command: 'wt', env });
  assert.equal(found.status, 'ok');
  assert.equal(found.verified, false);
  assert.deepEqual(new Set(Object.values(worktrunk.capabilities(found).items)), new Set(['unknown']));
});

test('같은 이름의 다른 프로그램은 Worktrunk 로 보지 않는다', (t) => {
  const { env } = fakeWt(t, 'Windows Terminal 1.21');
  assert.equal(worktrunk.detect({ command: 'wt', env }).errorCode, 'PROVIDER_UNAVAILABLE');
});

test('T46: list JSON 은 스키마 2 envelope 만 정상으로 받는다', () => {
  const ok = parseWorktrunkListJson(JSON.stringify({ schema: 2, repo: {}, items: [{ branch: 'main' }] }));
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.items, [{ branch: 'main' }]);

  const rejected = [
    ['schema 1 bare array', JSON.stringify([{ branch: 'main' }])],
    ['unknown schema 3', JSON.stringify({ schema: 3, items: [] })],
    ['missing schema', JSON.stringify({ items: [] })],
    ['schema 2 without items', JSON.stringify({ schema: 2 })],
  ];
  for (const [name, text] of rejected) {
    const r = parseWorktrunkListJson(text);
    assert.equal(r.status, 'failed', name);
    assert.equal(r.errorCode, 'JSON_SCHEMA_UNSUPPORTED', name);
    assert.equal(r.items, null, name);
  }
  assert.equal(parseWorktrunkListJson('✓ Created worktree').errorCode, 'JSON_PARSE_FAILED');
});
