import '../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  REVALIDATE, REWRITE_REVALIDATE, classifyCommits, historyRelation, leasePush, pushBranch, remoteBranchHead, revalidateFor,
} from './issue-history.mjs';

const COMMON_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-common.mjs')).href;
const HISTORY_URL = pathToFileURL(path.join(import.meta.dirname, 'issue-history.mjs')).href;
const CHECK_URL = pathToFileURL(path.join(import.meta.dirname, 'commit-check.mjs')).href;
const BRANCH = 'feat/7-x';

function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-history-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = {
    ...process.env, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const remote = path.join(tmp, 'remote.git');
  const repo = path.join(tmp, 'repo');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const write = (cwd, file, content) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), content);
  };
  const commit = (cwd, file, content, message) => {
    write(cwd, file, content);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const remoteHead = (branch = BRANCH) => git(tmp, 'ls-remote', remote, `refs/heads/${branch}`).split('\t')[0] || null;
  git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  git(tmp, 'init', '-q', '-b', 'main', repo);
  git(repo, 'remote', 'add', 'origin', remote);
  const base = commit(repo, 'a.js', '1\n', 'base');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', BRANCH);
  const impl = commit(repo, 'a.js', '2\n', 'impl');
  return { tmp, env, remote, repo, git, write, commit, remoteHead, base, impl };
}

test('historyRelation 은 추가 커밋과 rebase·amend 를 구분한다', (t) => {
  const f = fixture(t);
  assert.equal(historyRelation(f.repo, f.impl, f.impl), 'same');
  const next = f.commit(f.repo, 'b.js', '1\n', 'next');
  assert.equal(historyRelation(f.repo, f.impl, next), 'appended');

  f.git(f.repo, 'commit', '-q', '--amend', '-m', 'next (amended)');
  assert.equal(historyRelation(f.repo, next, f.git(f.repo, 'rev-parse', 'HEAD')), 'rewritten');

  f.git(f.repo, 'checkout', '-q', 'main');
  f.commit(f.repo, 'c.js', '1\n', 'main moved');
  f.git(f.repo, 'checkout', '-q', BRANCH);
  const before = f.git(f.repo, 'rev-parse', 'HEAD');
  f.git(f.repo, 'rebase', '-q', 'main');
  assert.equal(historyRelation(f.repo, before, f.git(f.repo, 'rev-parse', 'HEAD')), 'rewritten');
});

test('historyRelation 은 찾을 수 없는 커밋과 SHA 가 아닌 값을 unknown 으로 둔다', (t) => {
  const f = fixture(t);
  assert.equal(historyRelation(f.repo, 'f'.repeat(40), f.impl), 'unknown');
  assert.equal(historyRelation(f.repo, '--all', f.impl), 'unknown');
});

test('remoteBranchHead 는 원격을 직접 읽고 없는 브랜치는 null 이다', (t) => {
  const f = fixture(t);
  assert.equal(remoteBranchHead(f.repo, BRANCH), null);
  f.git(f.repo, 'push', '-q', 'origin', BRANCH);
  f.git(f.repo, 'update-ref', `refs/remotes/origin/${BRANCH}`, f.base);
  assert.equal(remoteBranchHead(f.repo, BRANCH), f.impl);
  assert.throws(() => remoteBranchHead(f.repo, BRANCH, 'nowhere'), /조회하지 못했다/);
});

test('branch push 는 새 브랜치와 추가 커밋을 force 없이 올리고 upstream 을 건다', (t) => {
  const f = fixture(t);
  const first = pushBranch(f.repo);
  assert.equal(first.pushed, true, first.error);
  assert.equal(first.remoteShaBefore, null);
  assert.equal(first.remoteShaAfter, f.impl);
  assert.equal(f.remoteHead(), f.impl);
  assert.equal(f.git(f.repo, 'rev-parse', '--abbrev-ref', '@{u}'), `origin/${BRANCH}`);

  const next = f.commit(f.repo, 'b.js', '1\n', 'next');
  const second = pushBranch(f.repo);
  assert.equal(second.pushed, true, second.error);
  assert.equal(second.remoteShaBefore, f.impl);
  assert.equal(second.remoteShaAfter, next);
  assert.equal(f.remoteHead(), next);
});

test('기본 브랜치에서는 branch push 하지 않고 CLI 가 0 아닌 exit 로 끝난다', (t) => {
  const f = fixture(t);
  f.git(f.repo, 'checkout', '-q', 'main');
  f.commit(f.repo, 'local.js', '1\n', 'local on main');
  const result = pushBranch(f.repo, { base: 'main' });
  assert.equal(result.pushed, false);
  assert.equal(result.errorCode, 'BASE_BRANCH');
  assert.equal(f.remoteHead('main'), f.base, 'remote untouched');

  const cli = spawnSync(process.execPath, [
    '--input-type=module', '-e', `import(${JSON.stringify(HISTORY_URL)}).then((m) => m.runBranchPushCli(process.cwd(), { base: 'main' }))`,
  ], { cwd: f.repo, env: f.env, encoding: 'utf8' });
  assert.equal(cli.status, 1, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).errorCode, 'BASE_BRANCH');
  assert.equal(f.remoteHead('main'), f.base, 'remote untouched');
});

test('T31: amend 뒤 branch push 는 held 로 멈추고 원격 history 를 바꾸지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(pushBranch(f.repo).pushed, true);
  f.write(f.repo, 'a.js', '2 amended\n');
  f.git(f.repo, 'commit', '-q', '-a', '--amend', '-m', 'impl (amended)');

  const result = pushBranch(f.repo);
  assert.equal(result.held, true);
  assert.equal(result.pushed, false);
  assert.equal(result.holdCode, 'REMOTE_HISTORY_REWRITE');
  assert.equal(result.remoteShaBefore, f.impl);
  assert.deepEqual(result.revalidate, [...REWRITE_REVALIDATE]);
  assert.equal(result.forcePushCommand, `'git' 'push' '--force-with-lease=refs/heads/${BRANCH}:${f.impl}' 'origin' 'HEAD:refs/heads/${BRANCH}'`);
  assert.deepEqual(result.remoteOnlyCommits.map((line) => line.split(' ')[0]), [f.impl]);
  assert.equal(f.remoteHead(), f.impl, 'remote untouched');
});

test('다른 작업자가 올린 커밋을 덮어쓰게 되는 push 도 held 다', (t) => {
  const f = fixture(t);
  assert.equal(pushBranch(f.repo).pushed, true);
  const other = path.join(f.tmp, 'other');
  f.git(f.tmp, 'clone', '-q', '-b', BRANCH, f.remote, other);
  const theirs = f.commit(other, 'theirs.js', '1\n', 'theirs');
  f.git(other, 'push', '-q', 'origin', BRANCH);
  f.commit(f.repo, 'mine.js', '1\n', 'mine');

  const result = pushBranch(f.repo);
  assert.equal(result.holdCode, 'REMOTE_HISTORY_REWRITE');
  assert.deepEqual(result.remoteOnlyCommits.map((line) => line.split(' ')[0]), [theirs]);
  assert.equal(f.remoteHead(), theirs, 'remote untouched');
});

test('원격이 앞서 있기만 하면 force 명령 없이 REMOTE_AHEAD 로 멈춘다', (t) => {
  const f = fixture(t);
  assert.equal(pushBranch(f.repo).pushed, true);
  const other = path.join(f.tmp, 'other');
  f.git(f.tmp, 'clone', '-q', '-b', BRANCH, f.remote, other);
  const theirs = f.commit(other, 'theirs.js', '1\n', 'theirs');
  f.git(other, 'push', '-q', 'origin', BRANCH);

  const result = pushBranch(f.repo);
  assert.equal(result.held, true);
  assert.equal(result.holdCode, 'REMOTE_AHEAD');
  assert.equal(result.forcePushCommand, undefined);
  assert.equal(f.remoteHead(), theirs, 'remote untouched');
});

test('branch-push CLI 는 held 를 exit 3, push 성공을 exit 0 으로 낸다', (t) => {
  const f = fixture(t);
  const cli = () => spawnSync(process.execPath, [
    '--input-type=module', '-e', `import(${JSON.stringify(HISTORY_URL)}).then((m) => m.runBranchPushCli(process.cwd()))`,
  ], { cwd: f.repo, env: f.env, encoding: 'utf8' });
  const ok = cli();
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).pushed, true);
  f.git(f.repo, 'commit', '-q', '--amend', '-m', 'impl (amended)');
  const held = cli();
  assert.equal(held.status, 3, held.stderr);
  assert.equal(JSON.parse(held.stdout).holdCode, 'REMOTE_HISTORY_REWRITE');
});

test('lease push 는 직접 확인한 원격 SHA 와 다르면 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  f.git(f.repo, 'push', '-q', 'origin', BRANCH);
  f.git(f.repo, 'commit', '-q', '--amend', '-m', 'impl (amended)');
  const amended = f.git(f.repo, 'rev-parse', 'HEAD');

  assert.notEqual(leasePush(f.repo, BRANCH, f.base).code, 0, 'stale expected sha');
  assert.notEqual(leasePush(f.repo, BRANCH, null).code, 0, 'expected absent but exists');
  assert.equal(f.remoteHead(), f.impl);

  assert.equal(leasePush(f.repo, BRANCH, f.impl).code, 0);
  assert.equal(f.remoteHead(), amended);
});

function mirror(f, file, content = `${file}\n`) {
  f.write(f.repo, `.issue/7/evidence/after/${file}`, content);
  const code = `Promise.all([import(${JSON.stringify(COMMON_URL)}), import(${JSON.stringify(CHECK_URL)})]).then(([m, c]) => {
    const r = m.mirrorEvidence({ root: process.cwd(), key: '7', issue: '7', push: true, base: 'main', secretCheck: c.scanMirror });
    console.log(JSON.stringify(r));
  })`;
  const trace = path.join(f.tmp, `trace-${file}.log`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: f.repo, env: { ...f.env, GIT_TRACE: trace }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const pushes = fs.readFileSync(trace, 'utf8').split('\n').filter((l) => /built-in: git push /.test(l));
  return { ...JSON.parse(r.stdout.trim().split('\n').at(-1)), pushes };
}

function protectMain(f) {
  fs.writeFileSync(path.join(f.remote, 'hooks/pre-receive'),
    '#!/bin/sh\nwhile read o n r; do [ "$r" = refs/heads/main ] && exit 1; done\nexit 0\n', { mode: 0o755 });
}

test('증거 미러는 base 에 올라가면 evidence 브랜치를 건드리지 않는다', (t) => {
  const f = fixture(t);
  const r = mirror(f, 'one.txt');
  assert.equal(r.mirrorRef, 'main');
  assert.equal(r.fallback, false);
  assert.equal(f.remoteHead('evidence/issue-7'), null);
  assert.equal(f.git(f.tmp, '--git-dir', f.remote, 'show', 'main:.issue/7/evidence/after/one.txt'), 'one.txt');
});

test('증거 브랜치 폴백은 기대 SHA lease 로 push 하고 이전 증거 커밋을 지우지 않는다', (t) => {
  const f = fixture(t);
  protectMain(f);
  const first = mirror(f, 'one.txt');
  assert.equal(first.mirrorRef, 'evidence/issue-7');
  assert.equal(first.fallback, true);
  const firstHead = f.remoteHead('evidence/issue-7');
  assert.ok(first.pushes.some((l) => l.includes('--force-with-lease=refs/heads/evidence/issue-7:')), first.pushes.join('\n'));

  const second = mirror(f, 'two.txt');
  assert.equal(second.mirrorRef, 'evidence/issue-7');
  assert.ok(second.pushes.some((l) => l.includes(`--force-with-lease=refs/heads/evidence/issue-7:${firstHead}`)), second.pushes.join('\n'));
  const secondHead = f.remoteHead('evidence/issue-7');
  assert.equal(spawnSync('git', ['--git-dir', f.remote, 'merge-base', '--is-ancestor', firstHead, secondHead]).status, 0,
    'first evidence commit kept');
  for (const file of ['one.txt', 'two.txt']) {
    assert.equal(f.git(f.tmp, '--git-dir', f.remote, 'show', `${secondHead}:.issue/7/evidence/after/${file}`), file);
  }
});

test('증거 미러는 secret 이 든 증거를 push 하지 않고 SUSPECTED_SECRET 로 보류한다', (t) => {
  const cases = [
    ['env-dump.txt', `GH_TOKEN=ghp_${'a'.repeat(36)}\n`, 'github-token'],
    ['private.pem', 'not a key\n', 'sensitive-file'],
  ];
  for (const [file, content, rule] of cases) {
    const f = fixture(t);
    const r = mirror(f, file, content);
    assert.equal(r.held, true, file);
    assert.equal(r.holdCode, 'SUSPECTED_SECRET', file);
    assert.equal(r.pushed, false, file);
    assert.deepEqual(r.secrets.findings.map((x) => [x.path, x.rule]), [[`.issue/7/evidence/after/${file}`, rule]]);
    assert.deepEqual(r.pushes, [], `${file}: push not attempted`);
    assert.equal(f.remoteHead('main'), f.base, `${file}: remote untouched`);
    assert.equal(f.remoteHead('evidence/issue-7'), null, `${file}: no fallback branch`);
  }
});

test('증거 미러 push 는 secret 검사 없이 부르면 실패한다', (t) => {
  const f = fixture(t);
  f.write(f.repo, '.issue/7/evidence/after/one.txt', 'one\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(COMMON_URL)}).then((m) => {
    m.mirrorEvidence({ root: process.cwd(), key: '7', issue: '7', push: true, base: 'main' });
  })`], { cwd: f.repo, env: f.env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /secretCheck/);
  assert.equal(f.remoteHead('main'), f.base);
});

test('#213 변경 유형별 무효화 표는 설계 17.3 대로 다시 검증할 상태를 낸다', () => {
  assert.deepEqual(revalidateFor(['code']), ['review', 'evidence', 'pr-head', 'merge-approval', 'ci']);
  assert.deepEqual(revalidateFor(['evidence']), ['evidence', 'pr-head', 'merge-approval']);
  assert.deepEqual(revalidateFor(['base']), ['merge-preflight']);
  assert.deepEqual(revalidateFor(['conflict-resolution']),
    ['review', 'evidence', 'pr-head', 'merge-approval', 'ci', 'merge-preflight']);
  assert.deepEqual(revalidateFor(['pr-body']), ['merge-approval', 'auto-close-trigger']);
  assert.deepEqual(revalidateFor(['ci']), ['merge-approval', 'ci']);
  assert.deepEqual(revalidateFor(['evidence', 'base']), ['evidence', 'pr-head', 'merge-approval', 'merge-preflight']);
  assert.deepEqual(revalidateFor([]), []);
  assert.deepEqual(revalidateFor(['not-a-change']), revalidateFor(['code']), '모르는 유형은 코드 변경으로 본다');
  assert.equal(REWRITE_REVALIDATE, REVALIDATE.rewrite);
});

test('#213 base 가 아닌 브랜치를 합친 merge 커밋은 충돌이 없어도 코드 변경이다', (t) => {
  const f = fixture(t);
  const reviewed = f.git(f.repo, 'rev-parse', 'HEAD');
  f.git(f.repo, 'checkout', '-q', '-b', 'other', 'main');
  f.commit(f.repo, 'other.js', 'x\n', 'other work');
  f.git(f.repo, 'checkout', '-q', BRANCH);
  f.git(f.repo, 'merge', '-q', '--no-edit', 'other');
  const [merge] = classifyCommits(f.repo, reviewed, 'HEAD', { baseRef: 'main' });
  assert.equal(merge.change, 'code');
  assert.equal(merge.parents.length, 2);
});

test('#213 표식이 남지 않는 코드 충돌(modify/delete, 바이너리)을 해소한 base merge 는 base 가 아니라 충돌 해소다', (t) => {
  const cases = [
    { name: 'modify/delete', base: (f) => { f.write(f.repo, 'c.js', 'c\n'); fs.rmSync(path.join(f.repo, 'a.js')); }, branch: (f) => f.write(f.repo, 'a.js', 'branch\n') },
    {
      name: 'binary', base: (f) => { f.write(f.repo, 'c.js', 'c\n'); f.write(f.repo, 'bin.dat', Buffer.from([0, 9, 9, 0])); },
      branch: (f) => f.write(f.repo, 'bin.dat', Buffer.from([0, 5, 5, 0])), resolve: (f) => f.git(f.repo, 'checkout', '--ours', 'bin.dat'),
    },
  ];
  for (const c of cases) {
    const f = fixture(t);
    f.write(f.repo, 'bin.dat', Buffer.from([0, 1, 2, 0]));
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'binary');
    c.branch(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'branch change');
    const reviewed = f.git(f.repo, 'rev-parse', 'HEAD');
    f.git(f.repo, 'checkout', '-q', 'main');
    c.base(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'base change');
    f.git(f.repo, 'checkout', '-q', BRANCH);
    spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: f.repo, env: f.env });
    c.resolve?.(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '--no-edit');
    const changes = classifyCommits(f.repo, reviewed, 'HEAD', { baseRef: 'main' }).map((x) => x.change);
    assert.deepEqual(changes, ['conflict-resolution'], c.name);
  }
});

test('#213 base merge 충돌 판정은 실행 위치와 경로 인용(core.quotePath)에 따라 바뀌지 않는다', (t) => {
  const merged = (setup) => {
    const f = fixture(t);
    setup.init(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'init');
    setup.branch(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'branch');
    const reviewed = f.git(f.repo, 'rev-parse', 'HEAD');
    f.git(f.repo, 'checkout', '-q', 'main');
    setup.base(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '-m', 'base');
    f.git(f.repo, 'checkout', '-q', BRANCH);
    spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: f.repo, env: f.env });
    setup.resolve(f);
    f.git(f.repo, 'add', '-A');
    f.git(f.repo, 'commit', '-q', '--no-edit');
    const classify = (sub = '') => classifyCommits(path.join(f.repo, sub), reviewed, 'HEAD', { baseRef: 'main' }).map((c) => c.change);
    return { f, classify };
  };

  const nested = merged({
    init: (f) => f.write(f.repo, 'pkg/.issue/data.bin', Buffer.from([0, 1, 0])),
    branch: (f) => f.write(f.repo, 'pkg/.issue/data.bin', Buffer.from([0, 2, 0])),
    base: (f) => { f.write(f.repo, 'pkg/.issue/data.bin', Buffer.from([0, 3, 0])); f.write(f.repo, 'c.js', 'c\n'); },
    resolve: (f) => f.git(f.repo, 'checkout', '--ours', 'pkg/.issue/data.bin'),
  });
  assert.deepEqual(nested.classify(), ['conflict-resolution'], '루트');
  assert.deepEqual(nested.classify('pkg'), ['conflict-resolution'], '하위 폴더에서도 pkg/.issue 는 코드다');

  const evidence = merged({
    init: (f) => f.write(f.repo, '.issue/7/평가.md', 'e\n'),
    branch: (f) => f.write(f.repo, '.issue/7/평가.md', 'branch\n'),
    base: (f) => { f.write(f.repo, '.issue/7/평가.md', 'mirror\n'); f.write(f.repo, 'c.js', 'c\n'); },
    resolve: (f) => f.write(f.repo, '.issue/7/평가.md', 'branch\n'),
  });
  fs.mkdirSync(path.join(evidence.f.repo, 'sub'));
  assert.deepEqual(evidence.classify(), ['base'], '한글 이름 증거 충돌은 루트에서 base');
  assert.deepEqual(evidence.classify('sub'), ['base'], '하위 폴더에서도 base');
  evidence.f.git(evidence.f.repo, 'config', 'core.quotePath', 'false');
  assert.deepEqual(evidence.classify(), ['base'], 'quotePath 설정과 무관');
});
