import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { planWorktree } from './issue-start.mjs';
import {
  CREATION_MODES,
  createWorktrunkProvider,
  isWithin,
  nativeGitProvider as provider,
  parseWorktreeList,
  parseWorktrunkListJson,
  providerFor,
  selectProvider,
  WORKTRUNK_CAPABILITY_IDS,
  WORKTRUNK_REQUIREMENTS,
  worktrunkDetection as worktrunk,
} from './worktree-provider.mjs';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

const BRANCH = 'fix/7-demo';

function fixture(t) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'worktree-provider-'));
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

for (const setting of ['true', 'false', 'yes', '', '00', 'always', 'simple', 'inherit']) {
  test(`native 는 branch.autoSetupMerge=${setting} 일 때 Git 기본 upstream 동작을 따른다`, (t) => {
    const f = fixture(t);
    f.g('config', 'branch.autoSetupMerge', setting);
    f.g('branch', 'probe-branch', 'origin/main');
    const upstream = (branch) => ['remote', 'merge'].map((key) => spawnSync('git', ['config', '--get', `branch.${branch}.${key}`], { cwd: f.repo, encoding: 'utf8' }).stdout.trim());
    const expected = upstream('probe-branch');
    const result = provider.create(f.plan());
    assert.equal(result.status, 'ok', result.detail);
    assert.deepEqual(upstream(BRANCH), expected);
  });
}

test('native 신규 생성은 체크아웃 훅에서 일반 Git 생성과 같은 upstream 을 제공한다', (t) => {
  const f = fixture(t);
  const observed = path.join(f.dir, 'hook-upstreams');
  const hook = path.join(f.repo, '.git', 'hooks', 'post-checkout');
  writeFileSync(hook, `#!/bin/sh\ngit rev-parse --abbrev-ref '@{upstream}' >> '${observed}'\n`);
  chmodSync(hook, 0o755);
  f.g('worktree', 'add', '-b', 'control', path.join(f.dir, 'control'), 'origin/main');
  const result = provider.create(f.plan());
  assert.equal(result.status, 'ok', result.detail);
  assert.equal(result.creationMode, 'new-branch');
  assert.deepEqual(readFileSync(observed, 'utf8').trim().split('\n'), ['origin/main', 'origin/main']);
  assert.equal(f.gitIn(result.path, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main');
});

test('체크아웃 훅 자체가 실패하면 native 는 복구가 필요한 실패를 반환한다', (t) => {
  const f = fixture(t);
  const observed = path.join(f.dir, 'hook-ran');
  const hook = path.join(f.repo, '.git', 'hooks', 'post-checkout');
  writeFileSync(hook, `#!/bin/sh\ngit rev-parse --abbrev-ref '@{upstream}' > '${observed}' || exit 1\nexit 12\n`);
  chmodSync(hook, 0o755);
  const result = provider.create(f.plan());
  assert.deepEqual([result.status, result.errorCode, result.recoveryRequired], ['failed', 'ADD_FAILED', true]);
  assert.equal(readFileSync(observed, 'utf8').trim(), 'origin/main');
  assert.ok(provider.list({ repositoryRoot: f.repo }).some((entry) => entry.branch === BRANCH));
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

/* ------------------------------------------------------------------ Provider 선택 (ADR-010, 설계 14.8) */

test('native 모드는 Worktrunk 를 찾지 않는다', (t) => {
  const { env, calls } = fakeWt(t, 'wt v0.83.0');
  const s = selectProvider({ mode: 'native', command: 'wt', env });
  assert.deepEqual([s.status, s.provider, s.fellBack], ['selected', 'native', false]);
  assert.deepEqual(calls(), []);
  assert.equal(providerFor(s), provider);
});

test('worktrunk 모드는 필요한 기능을 확인하지 못하면 native 로 대체하지 않고 held 다', (t) => {
  const cases = [
    [null, 'PROVIDER_UNAVAILABLE', []],
    ['wt v0.80.0', 'PROVIDER_VERSION_UNSUPPORTED', [...WORKTRUNK_REQUIREMENTS.create]],
    ['wt v0.84.0', 'PROVIDER_CAPABILITY_MISSING', [...WORKTRUNK_REQUIREMENTS.create]],
  ];
  for (const [versionLine, errorCode, missing] of cases) {
    const { env } = fakeWt(t, versionLine);
    const s = selectProvider({ mode: 'worktrunk', command: 'wt', env });
    assert.deepEqual([s.status, s.provider, s.fellBack, s.errorCode], ['held', null, false, errorCode], versionLine);
    if (missing.length) assert.deepEqual(s.missing, missing, versionLine);
    assert.throws(() => providerFor(s), /선택되지 않았다/);
  }
  const { env } = fakeWt(t, 'wt v0.83.0');
  const ok = selectProvider({ mode: 'worktrunk', command: 'wt', env });
  assert.deepEqual([ok.status, ok.provider, ok.version, ok.errorCode], ['selected', 'worktrunk', '0.83.0', null]);
  assert.equal(providerFor(ok, { env }).id, 'worktrunk');
});

test('auto 모드는 실행 전 판정이 실패하면 native 로 대체하고 사유를 남긴다', (t) => {
  const missing = fakeWt(t, null);
  const fell = selectProvider({ mode: 'auto', command: 'wt', env: missing.env });
  assert.deepEqual([fell.status, fell.provider, fell.fellBack, fell.errorCode], ['selected', 'native', true, 'PROVIDER_UNAVAILABLE']);
  assert.match(fell.reason, /실행하지 못했다/);

  const ok = fakeWt(t, 'wt v0.82.0');
  const chosen = selectProvider({ mode: 'auto', command: 'wt', env: ok.env });
  assert.deepEqual([chosen.provider, chosen.fellBack], ['worktrunk', false]);
});

test('#438 미설정(implicit auto)은 wt 가 없거나 Worktrunk 가 아니면 조용히 native, --version 이 실패하면 사유를 남기고 대체한다', (t) => {
  const broken = mkdtempSync(path.join(tmpdir(), 'broken-wt-'));
  t.after(() => rmSync(broken, { recursive: true, force: true }));
  writeFileSync(path.join(broken, 'wt'), '#!/bin/sh\necho "error: broken install" >&2\nexit 1\n');
  chmodSync(path.join(broken, 'wt'), 0o755);
  const cases = [
    ['wt 없음', fakeWt(t, null).env, false, { fellBack: false, errorCode: null }],
    ['Worktrunk 아닌 wt', fakeWt(t, 'Windows Terminal 1.21').env, false, { fellBack: false, errorCode: null }],
    ['깨진 wt', { PATH: broken }, true, { fellBack: true, errorCode: 'PROVIDER_UNAVAILABLE' }],
  ];
  for (const [label, env, installed, expected] of cases) {
    assert.equal(worktrunk.detect({ command: 'wt', env }).installed, installed, label);
    const s = selectProvider({ mode: 'auto', implicit: true, command: 'wt', env });
    assert.deepEqual({ provider: s.provider, fellBack: s.fellBack, errorCode: s.errorCode }, { provider: 'native', ...expected }, label);
    // 명시한 auto 는 지금처럼 셋 다 사유를 남긴다.
    assert.equal(selectProvider({ mode: 'auto', command: 'wt', env }).fellBack, true, `${label}: 명시 auto`);
  }
  assert.equal(worktrunk.detect({ command: 'wt', env: fakeWt(t, 'wt v0.80.0').env }).installed, true, '버전 미달도 설치된 것');
});

/* ------------------------------------------------------------------ Worktrunk 실행 */

/**
 * 실제 Worktrunk. SAMSARA_TEST_WT 나 PATH 의 wt 를 쓴다. 없으면 이 테스트들은 skip(not-run) 으로 보고되고 통과로 세지 않는다.
 */
const REAL_WT = [process.env.SAMSARA_TEST_WT, 'wt'].filter(Boolean)
  .find((cmd) => /^wt v\d/m.test(spawnSync(cmd, ['--version'], { encoding: 'utf8' }).stdout ?? '')) ?? null;
const NEEDS_WT = REAL_WT ? false : 'not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다';

/** 사용자 설정을 건드리지 않도록 HOME 을 임시 폴더로 둔 환경. */
function wtHome(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'wt-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') } };
}

/**
 * Worktrunk 처럼 행동하는 가짜 wt. 실제 생성·제거는 git 으로 하고, 받은 인자·WORKTRUNK_* 환경변수·--config 내용을 기록한다.
 * FAKE_WT_MODE 로 실패를 흉내 낸다: fail-after-create, garbage, schema3, hang, delete-branch, silent-delete, drop-branch-fail.
 */
function scriptedWt(t, mode = 'ok') {
  const bin = mkdtempSync(path.join(tmpdir(), 'scripted-wt-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = path.join(bin, 'calls.jsonl');
  const command = path.join(bin, 'wt');
  writeFileSync(command, `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const mode = process.env.FAKE_WT_MODE || 'ok';
const at = args.indexOf('--config');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args, worktrunkEnv: Object.keys(process.env).filter((k) => /^WORKTRUNK_/i.test(k)),
  config: at >= 0 && fs.existsSync(args[at + 1]) ? fs.readFileSync(args[at + 1], 'utf8') : null,
}) + '\\n');
if (args.includes('--version')) { console.log('wt v0.83.0'); process.exit(0); }
const rest = at >= 0 ? args.filter((_, i) => i !== at && i !== at + 1) : args;
const opt = (name) => rest[rest.indexOf(name) + 1];
const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });
if (mode === 'hang') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); process.exit(0); }
// v0.83.0 실측: switch 는 저장소 설정에 history·hint 를, list 는 default-branch 를 쓴다(.issue/218/evidence/after/worktrunk-config-writes.txt).
const remember = (...pairs) => { for (let i = 0; i < pairs.length; i += 2) git('config', pairs[i], pairs[i + 1]); };
if (rest[0] === 'switch') {
  remember('worktrunk.history', 'main', 'worktrunk.history-path', process.cwd(), 'worktrunk.hints.worktree-path', '1');
  const p = opt('--path');
  const branch = rest.includes('--create') ? opt('--create') : rest[1];
  const local = git('show-ref', '--verify', '--quiet', 'refs/heads/' + branch).status === 0;
  const r = rest.includes('--create') ? git('worktree', 'add', '-b', branch, p, opt('--base'))
    : local ? git('worktree', 'add', p, branch) : git('worktree', 'add', '--track', '-b', branch, p, 'origin/' + branch);
  if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(1); }
  if (mode === 'fail-after-create') { process.stderr.write('✗ post-switch hook failed\\n'); process.exit(1); }
  if (mode === 'garbage') { process.stdout.write('✓ Created branch ' + branch + '\\n'); process.exit(0); }
  const out = { action: 'created', branch, path: p, created_branch: rest.includes('--create') };
  console.log(JSON.stringify(mode === 'schema3' ? { schema: 3, ...out } : out));
  process.exit(0);
}
if (rest[0] === 'remove') {
  const branch = rest[1];
  if (mode === 'drop-branch-fail') {
    git('update-ref', '-d', 'refs/heads/' + branch);
    process.stderr.write('✗ remove failed\\n');
    process.exit(1);
  }
  const blocks = git('worktree', 'list', '--porcelain').stdout.split('\\n\\n');
  const p = blocks.find((b) => b.includes('branch refs/heads/' + branch)).split('\\n')[0].slice('worktree '.length);
  const r = git('worktree', 'remove', p);
  if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(1); }
  if (mode === 'delete-branch' || mode === 'silent-delete') git('branch', '-D', branch);
  console.log(JSON.stringify([{ kind: 'worktree', branch, path: p, branch_outcome: mode === 'delete-branch' ? 'deleted' : 'not_attempted', branch_checked_out_at: null }]));
  process.exit(0);
}
if (rest[0] === 'list') {
  remember('worktrunk.default-branch', 'main');
  const items = git('worktree', 'list', '--porcelain').stdout.trim().split('\\n\\n').map((block) => {
    const field = (key) => block.split('\\n').find((l) => l.startsWith(key + ' '))?.slice(key.length + 1);
    return {
      branch: field('branch')?.replace('refs/heads/', '') ?? null,
      head: { sha: field('HEAD') },
      worktree: { path: field('worktree'), detached: block.split('\\n').includes('detached') },
    };
  });
  console.log(JSON.stringify({ schema: 2, repo: {}, items }));
  process.exit(0);
}
process.exit(2);
`);
  chmodSync(command, 0o755);
  const env = { ...process.env, FAKE_WT_MODE: mode, WORKTRUNK_WORKTREE_PATH: path.join(bin, 'from-env', '{{ branch }}') };
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { command, env, calls };
}

const WORKTRUNK_KINDS = [
  ['native', () => ({ make: () => provider, skip: false })],
  ['worktrunk(scripted)', (t) => {
    const fake = scriptedWt(t);
    return { make: () => createWorktrunkProvider({ command: fake.command, env: fake.env }), skip: false };
  }],
  ['worktrunk(real)', (t) => ({ make: () => createWorktrunkProvider({ command: REAL_WT, env: wtHome(t).env }), skip: NEEDS_WT })],
];

/**
 * 같은 계약 묶음(T02, T03). 로컬 main(B)은 origin/main(A)보다 한 커밋 앞서고, 원격에만 있는 브랜치는 R 이다.
 * 기대값은 요구사항에서 나온다: 신규는 A, 로컬 브랜치는 B, 원격 브랜치는 R 에서 시작하고 upstream 을 갖는다.
 */
function contractTranscript(t, p) {
  const f = fixture(t);
  writeFileSync(path.join(f.repo, 'local.txt'), 'b\n');
  f.g('add', '-A'); f.g('commit', '-m', 'local');
  const other = path.join(f.dir, 'other');
  f.gitIn(f.dir, 'clone', f.origin, other);
  f.gitIn(other, 'switch', '-c', 'fix/9-remote');
  writeFileSync(path.join(other, 'r.txt'), 'r\n');
  f.gitIn(other, 'add', '-A'); f.gitIn(other, 'commit', '-m', 'remote');
  f.gitIn(other, 'push', 'origin', 'fix/9-remote');
  f.g('fetch', 'origin');
  f.g('branch', 'fix/8-local', 'main');
  const label = { [f.g('rev-parse', 'origin/main')]: 'A', [f.g('rev-parse', 'main')]: 'B', [f.g('rev-parse', 'origin/fix/9-remote')]: 'R' };
  const rel = (p2) => path.relative(realpathSync(f.dir), realpathSync(p2));
  const created = (r) => ({
    status: r.status, errorCode: r.errorCode, creationMode: r.creationMode, created: r.created, reused: r.reused, verified: r.verified,
    head: label[r.headSha] ?? r.headSha, expectedBase: label[r.expectedBaseSha] ?? r.expectedBaseSha, path: rel(r.path), recoveryRequired: r.recoveryRequired,
  });
  const make = (branch, n) => p.create(p.planCreate({
    repositoryRoot: f.repo, remote: 'origin', branch, baseRef: 'main', worktreePath: path.join(f.dir, `repo-issue-${n}`),
  }));
  const out = {
    newBranch: created(make(BRANCH, 7)),
    reuse: created(make(BRANCH, 7)),
    local: created(make('fix/8-local', 8)),
    remote: created(make('fix/9-remote', 9)),
    remoteUpstream: f.g('rev-parse', '--abbrev-ref', 'fix/9-remote@{upstream}'),
  };
  out.list = p.list({ repositoryRoot: f.repo })
    .map((e) => ({ path: rel(e.path), branch: e.branch, head: label[e.head] ?? e.head, detached: e.detached }))
    .sort((a, b) => a.path.localeCompare(b.path));
  writeFileSync(path.join(f.dir, 'repo-issue-8', 'wip.txt'), 'wip\n');
  out.dirtyBlockers = p.planRemove({ repositoryRoot: f.repo, worktreePath: path.join(f.dir, 'repo-issue-8') }).blockers;
  const removed = p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: path.join(f.dir, 'repo-issue-7'), expectedBranch: BRANCH }));
  out.removed = { status: removed.status, worktreeRemoved: removed.worktreeRemoved, branchDeleted: removed.branchDeleted, verified: removed.verified };
  out.afterRemove = {
    branchKept: f.g('branch', '--list', BRANCH) !== '',
    registered: parseWorktreeList(f.g('worktree', 'list', '--porcelain', '-z')).map((e) => e.branch).sort(),
    pathExists: existsSync(path.join(f.dir, 'repo-issue-7')),
  };
  return out;
}

const ok = { status: 'ok', errorCode: null, verified: true, recoveryRequired: false };
const CONTRACT = {
  newBranch: { ...ok, creationMode: 'new-branch', created: true, reused: false, head: 'A', expectedBase: 'A', path: 'repo-issue-7' },
  reuse: { ...ok, creationMode: 'existing-worktree', created: false, reused: true, head: 'A', expectedBase: null, path: 'repo-issue-7' },
  local: { ...ok, creationMode: 'local-branch', created: true, reused: false, head: 'B', expectedBase: 'B', path: 'repo-issue-8' },
  remote: { ...ok, creationMode: 'remote-branch', created: true, reused: false, head: 'R', expectedBase: 'R', path: 'repo-issue-9' },
  remoteUpstream: 'origin/fix/9-remote',
  list: [
    { path: 'repo', branch: 'main', head: 'B', detached: false },
    { path: 'repo-issue-7', branch: BRANCH, head: 'A', detached: false },
    { path: 'repo-issue-8', branch: 'fix/8-local', head: 'B', detached: false },
    { path: 'repo-issue-9', branch: 'fix/9-remote', head: 'R', detached: false },
  ],
  dirtyBlockers: ['DIRTY'],
  removed: { status: 'ok', worktreeRemoved: true, branchDeleted: false, verified: true },
  afterRemove: { branchKept: true, registered: ['fix/8-local', 'fix/9-remote', 'main'], pathExists: false },
};

for (const [kind, setup] of WORKTRUNK_KINDS) {
  test(`T02·T03·T47 [${kind}] 생성·재사용·조회·브랜치 보존 제거가 같은 계약을 만족한다`, { skip: kind === 'worktrunk(real)' && NEEDS_WT }, (t) => {
    assert.deepEqual(contractTranscript(t, setup(t).make()), CONTRACT);
  });

  test(`[${kind}] 생성·조회·제거가 저장소의 worktrunk.* 설정을 바꾸지 않는다(설계 14.5)`, { skip: kind === 'worktrunk(real)' && NEEDS_WT }, (t) => {
    const f = fixture(t);
    const p = setup(t).make();
    f.g('config', 'worktrunk.history', 'mine');
    f.g('config', 'worktrunk.history-path', '/elsewhere');
    f.g('config', '--add', 'worktrunk.history-path', '/elsewhere-2');
    const userConfig = () => f.g('config', '--local', '--get-regexp', '^worktrunk\\.').split('\n').reduce((byKey, line) => {
      const [key, ...value] = line.split(' ');
      return { ...byKey, [key]: [...(byKey[key] ?? []), value.join(' ')] };
    }, {});
    const before = userConfig();
    const plan = p.planCreate({ repositoryRoot: f.repo, remote: 'origin', branch: BRANCH, baseRef: 'main', worktreePath: path.join(f.dir, 'repo-issue-7') });
    assert.equal(p.create(plan).status, 'ok');
    assert.ok(p.list({ repositoryRoot: f.repo }).some((e) => e.branch === BRANCH));
    assert.equal(p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: path.join(f.dir, 'repo-issue-7'), expectedBranch: BRANCH })).status, 'ok');
    assert.deepEqual(userConfig(), before);
  });

  test(`[${kind}] discardIssueData 면 issue-start 의 .issue/ 사본이 있는 워크트리도 브랜치를 남기고 지운다`, { skip: kind === 'worktrunk(real)' && NEEDS_WT }, (t) => {
    const p = setup(t).make();
    const f = fixture(t);
    assert.equal(provider.create(f.plan()).status, 'ok');
    writeFileSync(path.join(f.repo, '.git', 'info', 'exclude'), '.issue/\n');
    mkdirSync(path.join(f.wtPath, '.issue/7'), { recursive: true });
    writeFileSync(path.join(f.wtPath, '.issue/7/plan.md'), 'plan\n');
    assert.deepEqual(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath }).blockers, ['ISSUE_DATA'], '요청이 없으면 막는다');
    const removed = p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, discardIssueData: true }));
    assert.deepEqual([removed.status, removed.worktreeRemoved, removed.verified], ['ok', true, true]);
    assert.equal(existsSync(f.wtPath), false);
    assert.notEqual(f.g('branch', '--list', BRANCH), '', '브랜치는 남는다');
  });

  test(`T65 [${kind}] 받아온 뒤 원격이 움직여도 다른 base 에서 성공으로 만들지 않는다`, { skip: kind === 'worktrunk(real)' && NEEDS_WT }, (t) => {
    const p = setup(t).make();
    const f = fixture(t);
    const expected = f.g('rev-parse', 'origin/main');
    writeFileSync(path.join(f.repo, 'moved.txt'), 'm\n');
    f.g('add', '-A'); f.g('commit', '-m', 'moved');
    const moved = f.g('rev-parse', 'HEAD');
    const result = p.create(p.planCreate({
      repositoryRoot: f.repo, remote: 'origin', branch: BRANCH, baseRef: 'main', worktreePath: f.wtPath,
    }), { beforeCreate: () => f.g('update-ref', 'refs/remotes/origin/main', moved) });
    assert.equal(result.expectedBaseSha, expected);
    assert.deepEqual([result.status, result.headSha], ['ok', expected], '확인한 SHA 를 기준으로 만든다');
    if (p.id === 'native') assert.equal(f.gitIn(result.path, 'rev-parse', '--abbrev-ref', `${BRANCH}@{upstream}`), 'origin/main');
  });
}

test('T64 신규 브랜치의 upstream 은 Provider 마다 다르다: native 는 기준 원격 브랜치, Worktrunk 는 없음', { skip: NEEDS_WT }, (t) => {
  const upstreamOf = (p) => {
    const f = fixture(t);
    const result = p.create(f.plan());
    assert.equal(result.status, 'ok', result.detail);
    return ['remote', 'merge'].map((key) => spawnSync('git', ['config', '--get', `branch.${BRANCH}.${key}`], { cwd: f.repo, encoding: 'utf8' }).stdout.trim());
  };
  assert.deepEqual(upstreamOf(provider), ['origin', 'refs/heads/main']);
  assert.deepEqual(upstreamOf(createWorktrunkProvider({ command: REAL_WT, env: wtHome(t).env })), ['', '']);
});

test('T07·T38 실행 중 실패는 성공으로 보지 않고 native 로 다시 만들지 않는다', (t) => {
  const cases = [
    ['fail-after-create', 'PROVIDER_COMMAND_FAILED', true, true],
    ['garbage', 'JSON_PARSE_FAILED', true, true],
    ['schema3', 'JSON_SCHEMA_UNSUPPORTED', true, true],
    ['hang', 'PROVIDER_TIMEOUT', false, true],
  ];
  for (const [mode, errorCode, leftover, recovery] of cases) {
    const fake = scriptedWt(t, mode);
    const p = createWorktrunkProvider({ command: fake.command, env: fake.env, timeout: 1000 });
    const f = fixture(t);
    const result = p.create(f.plan());
    assert.deepEqual([result.status, result.verified, result.errorCode, result.recoveryRequired], ['failed', false, errorCode, recovery], mode);
    const registered = parseWorktreeList(f.g('worktree', 'list', '--porcelain', '-z')).filter((e) => e.branch === BRANCH);
    assert.equal(registered.length, leftover ? 1 : 0, `${mode}: 한 번만 만들었다`);
    assert.equal(fake.calls().filter((c) => c.args.includes('switch')).length, 1, `${mode}: wt switch 는 한 번만`);
  }
});

test('T47 Worktrunk 가 브랜치를 지웠다고 알리면 제거를 성공으로 보지 않는다', (t) => {
  const fake = scriptedWt(t, 'delete-branch');
  const p = createWorktrunkProvider({ command: fake.command, env: fake.env });
  const f = fixture(t);
  assert.equal(p.create(f.plan()).status, 'ok');
  const removed = p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath }));
  assert.deepEqual([removed.status, removed.errorCode, removed.recoveryRequired], ['failed', 'POSTCONDITION_FAILED', true]);
});

/** native 로 만든 워크트리를 mode 의 가짜 wt 로 지운다. 생성은 정상이어야 제거 경로만 볼 수 있다. */
function removeWith(t, mode, { preserveBranch = true } = {}) {
  const fake = scriptedWt(t, mode);
  const p = createWorktrunkProvider({ command: fake.command, env: fake.env, timeout: 1000 });
  const f = fixture(t);
  assert.equal(provider.create(f.plan()).status, 'ok');
  const removed = p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath, preserveBranch }));
  return { f, removed, branchLeft: f.g('branch', '--list', BRANCH) !== '', pathLeft: existsSync(f.wtPath) };
}

test('T47 wt 가 브랜치를 건드리지 않았다고 알려도 제거 뒤 브랜치가 없으면 성공이 아니다', (t) => {
  const { removed, branchLeft } = removeWith(t, 'silent-delete');
  assert.equal(branchLeft, false, '가짜 wt 가 브랜치를 지웠다');
  assert.deepEqual([removed.status, removed.errorCode, removed.verified, removed.recoveryRequired], ['failed', 'POSTCONDITION_FAILED', false, true]);
});

test('T47 제거가 실패하며 워크트리는 남기고 브랜치만 지웠으면 preserveBranch 와 무관하게 복구 대상이다', (t) => {
  for (const preserveBranch of [true, false]) {
    const { removed, branchLeft, pathLeft } = removeWith(t, 'drop-branch-fail', { preserveBranch });
    assert.deepEqual([branchLeft, pathLeft], [false, true], `preserveBranch=${preserveBranch}: 워크트리는 남고 브랜치만 없다`);
    assert.deepEqual([removed.status, removed.errorCode, removed.recoveryRequired], ['failed', 'PROVIDER_COMMAND_FAILED', true], `preserveBranch=${preserveBranch}`);
  }
});

test('T47 제거가 시간 초과면 상태가 그대로 보여도 복구 대상이고 브랜치는 남는다', (t) => {
  const { removed, branchLeft, pathLeft } = removeWith(t, 'hang');
  assert.deepEqual([branchLeft, pathLeft], [true, true]);
  assert.deepEqual([removed.status, removed.errorCode, removed.recoveryRequired], ['failed', 'PROVIDER_TIMEOUT', true]);
});

test('T15·T62 wt 호출은 격리 설정·hook 억제·SAMSARA 경로·브랜치 보존을 강제하고 일괄 승인을 쓰지 않는다', (t) => {
  const fake = scriptedWt(t);
  const p = createWorktrunkProvider({ command: fake.command, env: fake.env });
  const f = fixture(t);
  assert.equal(p.create(f.plan()).status, 'ok');
  assert.equal(p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath })).status, 'ok');
  const [sw, rm] = fake.calls();
  for (const call of [sw, rm]) {
    assert.deepEqual(call.worktrunkEnv, [], 'WORKTRUNK_* 환경변수를 넘기지 않는다');
    assert.equal(call.config, '', '사용자 설정 대신 빈 설정 파일을 준다');
    assert.ok(call.args.includes('--no-hooks'));
    assert.ok(!call.args.some((a) => ['--yes', '-y', '--force', '-f', '-D', '--force-delete'].includes(a)), call.args.join(' '));
  }
  assert.deepEqual(sw.args.slice(2), ['switch', '--create', BRANCH, '--base', f.g('rev-parse', 'origin/main'), '--path', f.wtPath, '--no-cd', '--no-hooks', '--format=json']);
  assert.deepEqual(rm.args.slice(2), ['remove', BRANCH, '--no-delete-branch', '--foreground', '--no-hooks', '--format=json']);
});

test('T15·T62 [real] 사용자·저장소 Worktrunk 설정과 hook 이 경로·hook·브랜치 정책을 바꾸지 못한다', { skip: NEEDS_WT }, (t) => {
  const { home, env } = wtHome(t);
  const f = fixture(t);
  const userHook = path.join(f.dir, 'user-hook');
  const projectHook = path.join(f.dir, 'project-hook');
  const elsewhere = path.join(f.dir, 'elsewhere');
  mkdirSync(path.join(home, '.config', 'worktrunk'), { recursive: true });
  writeFileSync(path.join(home, '.config', 'worktrunk', 'config.toml'),
    `worktree-path = "${elsewhere}/{{ branch | sanitize }}"\npre-start = "touch ${userHook}"\n[remove]\ndelete-branch = true\n[list]\njson-schema = 1\n`);
  mkdirSync(path.join(f.repo, '.config'));
  writeFileSync(path.join(f.repo, '.config', 'wt.toml'), `pre-start = "touch ${projectHook}"\n`);
  const hostile = { ...env, WORKTRUNK_WORKTREE_PATH: `${elsewhere}/env/{{ branch }}` };
  const approve = spawnSync(REAL_WT, ['config', 'approvals', 'add', '--yes'], { cwd: f.repo, env: hostile, encoding: 'utf8' });
  assert.equal(approve.status, 0, `저장소 hook 을 미리 승인해 둔다: ${approve.stderr}`);

  const control = spawnSync(REAL_WT, ['switch', '--create', 'fix/1-control', '--base', 'origin/main', '--no-cd', '--format=json'], { cwd: f.repo, env: hostile, encoding: 'utf8' });
  assert.equal(control.status, 0, control.stderr);
  assert.ok(existsSync(userHook), '대조군: 사용자 hook 은 원래 실행된다');
  assert.ok(existsSync(projectHook), '대조군: 승인된 저장소 hook 은 원래 실행된다');
  assert.ok(existsSync(elsewhere), '대조군: 설정이 경로를 바꾼다');
  rmSync(userHook);
  rmSync(projectHook);

  const p = createWorktrunkProvider({ command: REAL_WT, env: hostile });
  const created = p.create(f.plan());
  assert.deepEqual([created.status, created.path], ['ok', realpathSync(f.wtPath)]);
  const listed = p.list({ repositoryRoot: f.repo });
  assert.ok(Array.isArray(listed) && listed.some((e) => e.branch === BRANCH), '사용자 설정의 list.json-schema=1 이 조회를 바꾸지 못한다');
  const removed = p.remove(p.planRemove({ repositoryRoot: f.repo, worktreePath: f.wtPath }));
  assert.equal(removed.status, 'ok', removed.detail);
  assert.equal(existsSync(userHook), false, '사용자 hook 이 돌지 않았다');
  assert.equal(existsSync(projectHook), false, '저장소 hook 이 돌지 않았다');
  assert.notEqual(f.g('branch', '--list', BRANCH), '', 'delete-branch=true 설정에도 브랜치가 남는다');
});

test('T38·T46 [real] wt list 를 native 와 같은 항목으로 읽는다', { skip: NEEDS_WT }, (t) => {
  const f = fixture(t);
  provider.create(f.plan());
  const p = createWorktrunkProvider({ command: REAL_WT, env: wtHome(t).env });
  const pick = (entries) => entries.map((e) => ({ path: realpathSync(e.path), branch: e.branch, head: e.head, detached: e.detached }))
    .sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(pick(p.list({ repositoryRoot: f.repo })), pick(provider.list({ repositoryRoot: f.repo })));
});
