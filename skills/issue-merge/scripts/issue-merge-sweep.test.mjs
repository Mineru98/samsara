import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { repoIdentity, repositoryId } from './issue-lock.mjs';
import { storeFileName } from './issue-scheduler-store.mjs';

/*
 * 이슈 #617. `cleanup-merged` 가 merge 한 주체와 상관없이 merge 된 워크트리를 정리하고, 나머지는 사유와 함께 남기는지
 * bare origin 과 가짜 gh 로 확인한다. merge 는 다른 clone 에서 하므로 저장소는 `gh pr merge` 뒤와 같은 상태다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');

function world(t, settings = {}) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-merge-sweep-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const [bin, origin, repo, merger] = ['bin', 'origin.git', 'repo', 'merger'].map((name) => path.join(tmp, name));
  const env = {
    ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(bin);
  mkdirSync(path.join(tmp, '.issue'));
  writeFileSync(path.join(tmp, '.issue', 'settings.json'), JSON.stringify({ git: { provider: 'native' }, ...settings }));
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(tmp, 'clone', '-q', origin, merger);

  const prs = {};
  const wt = (n) => path.join(tmp, `repo-issue-${n}`);
  const commit = (cwd, file) => {
    writeFileSync(path.join(cwd, file), `${file}\n`);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', file);
  };
  const saveGh = () => writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const a = process.argv.slice(2);
const prs = ${JSON.stringify(prs)};
const out = (v) => console.log(JSON.stringify(v));
const pr = (match) => Object.values(prs).find(match);
if (a[0] === 'issue') out({ number: Number(a[2]), state: pr((p) => p.number === 100 + Number(a[2]))?.issue ?? 'CLOSED', title: 'x', body: '', labels: [], comments: [] });
else if (a[1] === 'list') {
  const p = prs[a[a.indexOf('--head') + 1]];
  if (p?.fails) { console.error('HTTP 502'); process.exit(1); }
  out(p ? [p] : []);
} else if (a[1] === 'view') out({ ...pr((p) => String(p.number) === a[2]), body: '', comments: [] });
`, { mode: 0o755 });
  /** 워크트리를 만들고 push 한다. pr 이 null 이면 PR 이 없다. */
  const work = (n, pr = {}) => {
    const branch = `feat/${n}-x`;
    git(repo, 'worktree', 'add', '-q', '--no-track', '-b', branch, wt(n), 'origin/main');
    commit(wt(n), `f${n}.txt`);
    git(wt(n), 'push', '-q', 'origin', branch);
    if (pr) prs[branch] = { number: 100 + n, state: 'MERGED', headRefOid: git(wt(n), 'rev-parse', 'HEAD'), ...pr };
    saveGh();
    return branch;
  };
  /** 다른 clone 에서 merge 한다. squash 면 `gh pr merge --squash --delete-branch` 처럼 원격 브랜치도 지운다. */
  const merge = (branch, how = 'merge') => {
    git(merger, 'fetch', '-q');
    if (how === 'squash') {
      git(merger, 'merge', '-q', '--squash', `origin/${branch}`);
      git(merger, 'commit', '-q', '-m', `squash ${branch}`);
      git(merger, 'push', '-q', 'origin', '--delete', branch);
    } else git(merger, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`);
    git(merger, 'push', '-q', 'origin', 'main');
    git(repo, 'fetch', '-q', '--prune');
  };
  const cli = (args, cwd = repo) => {
    const r = spawnSync('node', [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    return { code: r.status, json, stderr: r.stderr };
  };
  const sweep = (...args) => {
    const r = cli(['cleanup-merged', ...args]);
    assert.ok(r.json, r.stderr);
    const by = Object.fromEntries(r.json.items.map((i) => [i.branch ?? path.basename(i.path), i]));
    return { ...r, by, result: Object.fromEntries(Object.entries(by).map(([k, i]) => [k, i.result])) };
  };
  const snapshot = () => [
    git(repo, 'worktree', 'list', '--porcelain'), git(repo, 'for-each-ref'), git(repo, 'ls-remote', 'origin'),
    existsSync(path.join(repo, '.issue')), existsSync(path.join(repo, '.git', 'samsara')),
  ];
  const has = (branch) => [
    spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo }).status === 0,
    git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`) !== '',
  ];
  const registered = (target) => git(repo, 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${target}`);
  saveGh();
  return { tmp, bin, env, repo, wt, git, commit, work, merge, cli, sweep, snapshot, has, registered };
}

test('merge commit·squash 로 밖에서 merge 된 워크트리를 정리하고 나머지는 사유와 함께 남긴다. dry-run 은 아무것도 바꾸지 않는다', (t) => {
  const w = world(t);
  w.merge(w.work(1));
  w.merge(w.work(2), 'squash');
  w.work(3, { state: 'OPEN' });
  w.work(4, null);
  w.merge(w.work(5));
  writeFileSync(path.join(w.wt(5), 'wip.txt'), 'wip\n');
  w.merge(w.work(6));
  w.commit(w.wt(6), 'pushed-later.txt');
  w.git(w.wt(6), 'push', '-q', 'origin', 'feat/6-x');
  w.merge(w.work(7), 'squash');
  w.commit(w.wt(7), 'local-later.txt');
  w.work(8, { fails: true });
  w.merge(w.work(9, { issue: 'OPEN' }));

  const expected = (done) => ({
    'feat/1-x': done, 'feat/2-x': done, 'feat/3-x': 'kept', 'feat/4-x': 'kept', 'feat/5-x': 'kept', 'feat/6-x': 'kept',
    'feat/7-x': 'kept', 'feat/8-x': 'kept', 'feat/9-x': 'kept',
  });
  const before = w.snapshot();
  const dry = w.sweep('--dry-run');
  assert.equal(dry.code, 0, dry.stderr);
  assert.deepEqual(dry.result, expected('would-remove'));
  assert.deepEqual(w.snapshot(), before);

  const r = w.sweep();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.result, expected('removed'));
  const reasons = Object.fromEntries(Object.entries(r.by).filter(([, i]) => i.result === 'kept').map(([k, i]) => [k, i.reasons]));
  assert.deepEqual(reasons, {
    'feat/3-x': ['PR 이 merge 되지 않음(OPEN)'],
    'feat/4-x': ['PR 이 없음'],
    'feat/5-x': ['미커밋 변경 있음'],
    'feat/6-x': ['원격 브랜치 HEAD 가 merge 된 head 와 다름'],
    'feat/7-x': ['push 했는지 확인되지 않은 커밋 있음'],
    'feat/8-x': ['PR 을 조회하지 못함(QUERY_FAILED)'],
    'feat/9-x': ['이슈가 열려 있음'],
  });
  for (const n of [1, 2]) {
    assert.equal(existsSync(w.wt(n)), false);
    assert.deepEqual(w.has(`feat/${n}-x`), [false, false], `#${n} 로컬·원격 브랜치`);
  }
  for (const n of [3, 4, 5, 6, 7, 8, 9]) assert.ok(existsSync(w.wt(n)) && w.has(`feat/${n}-x`)[0], `#${n} 은 남는다`);
  assert.match(r.stderr, /\| feat\/1-x \| #101 \| 정리함 \| - \|/);
  assert.match(r.stderr, /\| feat\/3-x \| #103 \| 남김 \| PR 이 merge 되지 않음\(OPEN\) \|/);
});

test('한 건의 제거가 실패해도 나머지를 계속하고 표에 실패를 남긴 뒤 exit 1 이다', (t) => {
  const w = world(t);
  for (const n of [1, 2, 3]) w.merge(w.work(n));
  writeFileSync(path.join(w.bin, 'git'), `#!/bin/sh
export PATH="\${PATH#*:}"
case "$*" in "worktree remove"*repo-issue-1) echo 'removal denied' >&2; exit 1;; esac
exec git "$@"
`, { mode: 0o755 });
  const r = w.sweep();
  assert.equal(r.code, 1);
  assert.deepEqual(r.result, { 'feat/1-x': 'failed', 'feat/2-x': 'removed', 'feat/3-x': 'removed' });
  assert.match(r.stderr, /\| feat\/1-x \| #101 \| 실패 \| .*removal denied/);
  assert.ok(existsSync(w.wt(1)) && w.has('feat/1-x').every(Boolean));
});

test('경로를 읽을 수 없는 워크트리가 있어도 나머지를 정리한다', { skip: process.getuid?.() === 0 && 'root 는 권한 검사를 받지 않는다' }, (t) => {
  const w = world(t);
  w.merge(w.work(1));
  const closed = path.join(w.tmp, 'closed');
  mkdirSync(closed);
  w.git(w.repo, 'worktree', 'add', '-q', '-b', 'feat/2-x', path.join(closed, 'wt'), 'main');
  chmodSync(closed, 0o000);
  const r = w.sweep();
  const one = w.cli(['cleanup', '--worktree', path.join(closed, 'wt'), '--dry-run']);
  chmodSync(closed, 0o755);
  assert.deepEqual([one.code, one.stderr.split('\n')[0]], [1, `✗ 워크트리를 찾을 수 없다: ${path.join(closed, 'wt')}`]);
  assert.deepEqual(r.result, { 'feat/1-x': 'removed', 'feat/2-x': 'kept' }, r.stderr);
  assert.deepEqual(r.by['feat/2-x'].reasons, ['경로를 읽지 못함(EACCES)']);
});

test('dry-run 은 함께 지워질 gitignore 대상을 알린다', (t) => {
  const w = world(t);
  w.merge(w.work(1));
  writeFileSync(path.join(w.repo, '.git', 'info', 'exclude'), '.env\n.issue/\n');
  writeFileSync(path.join(w.wt(1), '.env'), 'X=1\n');
  mkdirSync(path.join(w.wt(1), '.issue'));
  writeFileSync(path.join(w.wt(1), '.issue', 'plan.md'), 'x\n');
  assert.deepEqual(w.sweep('--dry-run').by['feat/1-x'].reasons, ['git 이 무시하는 파일도 함께 지움: .env']);
});

test('번호를 주면 그 이슈의 워크트리만 본다', (t) => {
  const w = world(t);
  for (const n of [1, 2]) w.merge(w.work(n));
  assert.deepEqual(w.sweep('#2').result, { 'feat/2-x': 'removed' });
  assert.ok(existsSync(w.wt(1)));
  const bad = w.cli(['cleanup-merged', 'abc']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /이슈 번호만 받는다: abc/);
});

test('폴더가 없는 등록은 merge 됐으면 브랜치까지, 아니면 등록만 정리하고 잠겼거나 유일한 커밋이면 남긴다', (t) => {
  const w = world(t);
  w.merge(w.work(1), 'squash');
  w.work(2, { state: 'OPEN' });
  w.work(3, null);
  w.git(w.repo, 'worktree', 'lock', w.wt(3));
  const lost = path.join(w.tmp, 'lost');
  const safe = path.join(w.tmp, 'safe');
  for (const dir of [lost, safe]) w.git(w.repo, 'worktree', 'add', '-q', '--detach', dir, 'main');
  w.commit(lost, 'only-here.txt');
  for (const dir of [w.wt(1), w.wt(2), w.wt(3), lost, safe]) rmSync(dir, { recursive: true });

  const before = w.snapshot();
  assert.deepEqual(w.sweep('--dry-run').result, {
    'feat/1-x': 'would-remove', 'feat/2-x': 'would-remove', 'feat/3-x': 'kept', lost: 'kept', safe: 'would-remove',
  });
  assert.deepEqual(w.snapshot(), before);

  const r = w.sweep();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.result, { 'feat/1-x': 'removed', 'feat/2-x': 'removed', 'feat/3-x': 'kept', lost: 'kept', safe: 'removed' });
  assert.deepEqual([w.wt(1), w.wt(2), w.wt(3), lost, safe].map(w.registered), [false, false, true, true, false]);
  assert.deepEqual(w.has('feat/1-x'), [false, false]);
  assert.deepEqual(w.has('feat/2-x'), [true, true]);
  assert.deepEqual(r.by['feat/2-x'].reasons, ['등록만 정리하고 브랜치를 남김: PR 이 merge 되지 않음(OPEN)']);
});

test('폴더가 없어도 stage 된 변경이 등록에 남아 있으면 PR 상태와 상관없이 일괄·단건 정리 모두 지우지 않는다', (t) => {
  const w = world(t);
  w.merge(w.work(1));
  w.work(2, { state: 'OPEN' });
  for (const n of [1, 2]) {
    writeFileSync(path.join(w.wt(n), 'staged.txt'), 'only in index\n');
    w.git(w.wt(n), 'add', 'staged.txt');
    rmSync(w.wt(n), { recursive: true });
  }
  assert.deepEqual(w.sweep('--dry-run').result, { 'feat/1-x': 'kept', 'feat/2-x': 'kept' });
  const r = w.sweep();
  assert.deepEqual(r.result, { 'feat/1-x': 'kept', 'feat/2-x': 'kept' }, r.stderr);
  assert.deepEqual(r.by['feat/1-x'].reasons, ['stage 된 변경이 있거나 확인하지 못함']);
  const one = w.cli(['cleanup', '--worktree', w.wt(1), '--branch', 'feat/1-x']);
  assert.deepEqual([one.code, one.json.askReasons], [3, ['미커밋 변경 있음']]);
  assert.ok(w.registered(w.wt(1)) && w.registered(w.wt(2)));
});

test('폴더가 없는 등록에 서브모듈 저장소가 남아 있으면 일괄·단건 정리 모두 지우지 않는다', (t) => {
  const w = world(t);
  const sub = path.join(w.tmp, 'sub');
  w.git(w.tmp, 'init', '-q', '-b', 'main', sub);
  w.commit(sub, 'lib.txt');
  w.work(1);
  w.git(w.wt(1), '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'lib');
  w.git(w.wt(1), 'commit', '-q', '-m', 'submodule');
  w.git(w.wt(1), 'push', '-q', 'origin', 'feat/1-x');
  w.merge('feat/1-x');
  w.commit(path.join(w.wt(1), 'lib'), 'only-here.txt');
  const lost = w.git(path.join(w.wt(1), 'lib'), 'rev-parse', 'HEAD');
  const modules = w.git(path.join(w.wt(1), 'lib'), 'rev-parse', '--absolute-git-dir');
  rmSync(w.wt(1), { recursive: true });
  for (const args of [['--dry-run'], []]) {
    assert.deepEqual(w.sweep(...args).by['feat/1-x'].reasons, ['등록에 서브모듈 저장소가 남아 있음']);
  }
  const one = w.cli(['cleanup', '--worktree', w.wt(1), '--branch', 'feat/1-x']);
  assert.equal(one.code, 3);
  assert.ok(one.json.askReasons.includes('등록에 서브모듈 저장소가 남아 있음'), JSON.stringify(one.json.askReasons));
  assert.ok(existsSync(path.join(modules, 'objects', lost.slice(0, 2), lost.slice(2))), 'push 안 한 서브모듈 커밋이 남는다');
});

test('base-tree 에 서브모듈 저장소가 있으면 다른 로컬 브랜치의 커밋을 잃지 않게 남긴다', (t) => {
  const w = world(t);
  const sub = path.join(w.tmp, 'sub');
  w.git(w.tmp, 'init', '-q', '-b', 'main', sub);
  w.commit(sub, 'lib.txt');
  w.git(w.repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'lib');
  w.git(w.repo, 'commit', '-q', '-m', 'submodule');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  assert.equal(w.cli(['base-tree']).code, 0);
  const base = path.join(w.repo, '.issue', 'merge', 'base');
  const lib = path.join(base, 'lib');
  w.git(base, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
  const pinned = w.git(lib, 'rev-parse', 'HEAD');
  w.git(lib, 'checkout', '-q', '-b', 'side');
  w.commit(lib, 'only-here.txt');
  w.git(lib, 'checkout', '-q', '--detach', pinned);
  assert.equal(w.git(base, 'status', '--porcelain'), '');
  for (const args of [['--dry-run'], []]) assert.deepEqual(w.sweep(...args).by.base.reasons, ['등록에 서브모듈 저장소가 남아 있음']);
  assert.equal(w.git(lib, 'log', '-1', '--format=%s', 'side'), 'only-here.txt');
});

test('base-tree 의 gitlink 경로에 직접 clone 한 저장소의 미푸시 커밋을 보존한다', (t) => {
  const w = world(t);
  const sub = path.join(w.tmp, 'sub');
  w.git(w.tmp, 'init', '-q', '-b', 'main', sub);
  w.commit(sub, 'lib.txt');
  const pinned = w.git(sub, 'rev-parse', 'HEAD');
  const gitlink = 'local lib';
  w.git(w.repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, gitlink);
  w.git(w.repo, 'commit', '-q', '-m', 'submodule');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  assert.equal(w.cli(['base-tree']).code, 0);
  const base = path.join(w.repo, '.issue', 'merge', 'base');
  const lib = path.join(base, gitlink);
  assert.equal(w.git(base, 'ls-files', '--stage', '--', gitlink), `160000 ${pinned} 0\t${gitlink}`);
  assert.equal(w.sweep('--dry-run').result.base, 'would-remove', '비어 있는 gitlink 경로는 정리할 수 있다');

  w.git(base, 'clone', '-q', sub, lib);
  w.git(lib, 'checkout', '-q', '-b', 'side');
  w.commit(lib, 'only-here.txt');
  const local = w.git(lib, 'rev-parse', 'HEAD');
  w.git(lib, 'checkout', '-q', '--detach', pinned);
  assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');
  assert.equal(existsSync(w.git(base, 'rev-parse', '--path-format=absolute', '--git-path', 'modules')), false);
  assert.equal(w.git(lib, 'ls-remote', 'origin', 'refs/heads/side'), '');

  const check = (...args) => {
    const { code, by, stderr } = w.sweep(...args);
    assert.equal(code, 0, stderr);
    const commit = existsSync(path.join(lib, '.git')) ? w.git(lib, 'rev-parse', 'refs/heads/side^{commit}') : null;
    return { result: by.base.result, reasons: by.base.reasons, registered: w.registered(base), commit };
  };
  const kept = { result: 'kept', reasons: ['base-tree 안에 다른 Git 저장소가 있음'], registered: true, commit: local };
  assert.deepEqual({ dryRun: check('--dry-run'), run: check() }, { dryRun: kept, run: kept });
});

test('base-tree 갱신에서 gitlink 가 사라지고 무시된 clone 의 미푸시 커밋을 보존한다', (t) => {
  const w = world(t);
  const sub = path.join(w.tmp, 'sub');
  w.git(w.tmp, 'init', '-q', '-b', 'main', sub);
  w.commit(sub, 'lib.txt');
  const pinned = w.git(sub, 'rev-parse', 'HEAD');
  w.git(w.repo, 'update-index', '--add', '--cacheinfo', `160000,${pinned},lib`);
  w.git(w.repo, 'commit', '-q', '-m', 'add gitlink');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  const base = path.join(w.repo, '.issue', 'merge', 'base');
  const lib = path.join(base, 'lib');
  const created = w.cli(['base-tree']);
  assert.equal(created.code, 0, created.stderr);
  assert.equal(created.json.created, true);
  assert.equal(w.git(base, 'ls-files', '--stage', '--', 'lib'), `160000 ${pinned} 0\tlib`);

  w.git(base, 'clone', '-q', '--no-local', sub, lib);
  w.git(lib, 'checkout', '-q', '-b', 'side');
  w.commit(lib, 'only-here.txt');
  const local = w.git(lib, 'rev-parse', 'HEAD');
  w.git(lib, 'checkout', '-q', '--detach', pinned);
  assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');

  w.git(w.repo, 'update-index', '--force-remove', '--', 'lib');
  writeFileSync(path.join(w.repo, '.gitignore'), 'lib/\n');
  w.git(w.repo, 'add', '--', '.gitignore');
  w.git(w.repo, 'commit', '-q', '-m', 'ignore the optional local clone');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  const refreshed = w.cli(['base-tree']);
  assert.equal(refreshed.code, 0, refreshed.stderr);
  assert.deepEqual(refreshed.json, { path: base, created: false, base: 'main', refreshed: true });
  assert.equal(w.git(base, 'rev-parse', 'HEAD'), w.git(w.repo, 'rev-parse', 'main'));
  assert.equal(w.git(base, 'ls-files', '--stage', '--', 'lib'), '');
  assert.equal(w.git(base, 'check-ignore', 'lib'), 'lib');
  assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');
  assert.equal(existsSync(w.git(base, 'rev-parse', '--path-format=absolute', '--git-path', 'modules')), false);
  assert.equal(w.git(lib, 'rev-parse', 'refs/heads/side^{commit}'), local);
  assert.equal(spawnSync('git', ['cat-file', '-t', local], { cwd: sub, env: w.env }).status, 128);

  const check = (...args) => {
    const { code, by, stderr } = w.sweep(...args);
    assert.equal(code, 0, stderr);
    const dotGit = existsSync(path.join(lib, '.git'));
    const commit = dotGit ? w.git(lib, 'rev-parse', 'refs/heads/side^{commit}') : null;
    return { result: by.base.result, reasons: by.base.reasons, registered: w.registered(base), dotGit, commit };
  };
  const kept = { result: 'kept', reasons: ['base-tree 안에 다른 Git 저장소가 있음'], registered: true, dotGit: true, commit: local };
  assert.deepEqual({ dryRun: check('--dry-run'), run: check() }, { dryRun: kept, run: kept });
});

function baseWithIgnoredFiles(w) {
  writeFileSync(path.join(w.repo, '.git', 'info', 'exclude'), 'node_modules/\n');
  const created = w.cli(['base-tree']);
  assert.equal(created.code, 0, created.stderr);
  const modules = path.join(created.json.path, 'node_modules');
  mkdirSync(modules);
  return { base: created.json.path, modules };
}

test('base-tree 에 일반 무시 폴더만 있으면 정리한다', (t) => {
  const w = world(t);
  const { base, modules } = baseWithIgnoredFiles(w);
  const pkg = path.join(modules, 'pkg');
  mkdirSync(pkg);
  writeFileSync(path.join(pkg, 'index.js'), 'ordinary ignored file\n');
  assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');
  assert.equal(w.sweep('--dry-run').result.base, 'would-remove');
  assert.ok(existsSync(pkg));
  assert.equal(w.sweep().result.base, 'removed');
  assert.deepEqual([existsSync(base), w.registered(base)], [false, false]);
});

test('base-tree 의 무시 폴더 아래에 중첩 .git 파일 또는 bare 저장소가 있으면 각각 보존한다', (t) => {
  const w = world(t);
  const { base, modules } = baseWithIgnoredFiles(w);
  const pkg = path.join(modules, 'pkg');
  w.git(modules, 'init', '-q', '-b', 'main', '--separate-git-dir', path.join(w.tmp, 'pkg.git'), pkg);
  assert.match(readFileSync(path.join(pkg, '.git'), 'utf8'), /^gitdir: /);
  const kept = () => {
    for (const args of [['--dry-run'], []]) {
      const { code, by, stderr } = w.sweep(...args);
      assert.equal(code, 0, stderr);
      assert.deepEqual([by.base.result, by.base.reasons], ['kept', ['base-tree 안에 다른 Git 저장소가 있음']]);
      assert.ok(w.registered(base) && existsSync(pkg));
    }
  };
  kept();
  rmSync(pkg, { recursive: true });
  w.git(modules, 'init', '-q', '--bare', '-b', 'main', pkg);
  assert.equal(w.git(pkg, 'rev-parse', '--is-bare-repository'), 'true');
  kept();
});

test('base-tree 최상위의 별도 bare 저장소에만 있는 커밋을 보존한다', (t) => {
  const w = world(t);
  writeFileSync(path.join(w.repo, '.git', 'info', 'exclude'), '/HEAD\n/config\n/objects/\n/refs/\n');
  const created = w.cli(['base-tree']);
  assert.equal(created.code, 0, created.stderr);
  const base = created.json.path;
  const dotGit = path.join(base, '.git');
  const registration = readFileSync(dotGit, 'utf8');
  w.git(w.tmp, 'init', '-q', '--bare', '--template=', '-b', 'main', base);
  const bare = (...args) => w.git(base, `--git-dir=${base}`, ...args);
  const tree = bare('mktree');
  const local = bare('commit-tree', tree, '-m', 'only in the bare repository');
  bare('update-ref', 'refs/heads/main', local);
  assert.equal(bare('rev-parse', '--is-bare-repository'), 'true');
  assert.equal(readFileSync(dotGit, 'utf8'), registration);
  assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');
  assert.equal(spawnSync('git', ['cat-file', '-t', local], { cwd: w.repo, env: w.env }).status, 128);

  for (const args of [['--dry-run'], []]) {
    const { code, by, stderr } = w.sweep(...args);
    assert.equal(code, 0, stderr);
    assert.deepEqual([by.base.result, by.base.reasons], ['kept', ['base-tree 안에 다른 Git 저장소가 있음']]);
    assert.ok(w.registered(base));
    assert.equal(readFileSync(dotGit, 'utf8'), registration);
    assert.equal(bare('rev-parse', 'refs/heads/main^{commit}'), local);
    assert.equal(bare('cat-file', '-t', local), 'commit');
  }
});

test('base-tree 정리는 무시 폴더의 symlink 를 따라가지 않는다', { skip: process.platform === 'win32' && 'POSIX symlink 전용' }, (t) => {
  const w = world(t);
  const { base, modules } = baseWithIgnoredFiles(w);
  const outside = path.join(w.tmp, 'outside');
  w.git(w.tmp, 'clone', '-q', w.repo, outside);
  const head = w.git(outside, 'rev-parse', 'HEAD');
  symlinkSync(outside, path.join(modules, 'link'), 'dir');
  symlinkSync(modules, path.join(modules, 'loop'), 'dir');
  assert.equal(w.sweep('--dry-run').result.base, 'would-remove');
  assert.equal(w.sweep().result.base, 'removed');
  assert.equal(existsSync(base), false);
  assert.equal(w.git(outside, 'rev-parse', 'HEAD'), head);
});

test('base-tree 의 무시 폴더를 읽을 수 없으면 사유와 함께 보존한다', {
  skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용',
}, (t) => {
  const w = world(t);
  const { base, modules } = baseWithIgnoredFiles(w);
  chmodSync(modules, 0o000);
  try {
    assert.equal(w.git(base, 'status', '--porcelain', '-uall'), '');
    for (const args of [['--dry-run'], []]) {
      const { code, by, stderr } = w.sweep(...args);
      assert.equal(code, 0, stderr);
      assert.deepEqual([by.base.result, by.base.reasons], ['kept', ['base-tree 폴더를 읽지 못함(EACCES)']]);
      assert.ok(w.registered(base));
    }
  } finally {
    chmodSync(modules, 0o755);
  }
});

test('보호 브랜치와 이슈 번호를 읽을 수 없는 워크트리는 건드리지 않는다', (t) => {
  const w = world(t);
  for (const branch of ['dev', 'release/v1.2.3', 'evidence/issue-5', 'spike']) {
    w.git(w.repo, 'worktree', 'add', '-q', '-b', branch, path.join(w.tmp, branch.replace('/', '-')), 'main');
  }
  const r = w.sweep();
  assert.deepEqual(r.result, { dev: 'kept', 'release/v1.2.3': 'kept', 'evidence/issue-5': 'kept', spike: 'kept' });
  assert.deepEqual(r.by.dev.reasons, ['정리 대상에서 빼는 브랜치']);
  assert.deepEqual(r.by.spike.reasons, ['브랜치에서 이슈 번호를 읽을 수 없음']);
});

test('남은 base-tree 는 정리하되 미커밋 변경이나 진행 중인 merge 가 있으면 남긴다', (t) => {
  const w = world(t);
  assert.equal(w.cli(['base-tree']).code, 0);
  const base = path.join(w.repo, '.issue', 'merge', 'base');
  // 기본 브랜치가 아닌 base 의 merge 도 같은 base-tree 를 쓴다.
  const store = path.join(w.repo, '.git', 'samsara', 'scheduler', storeFileName('dev'));
  mkdirSync(path.dirname(store), { recursive: true });
  const save = (status) => writeFileSync(store, JSON.stringify({
    schemaVersion: 1, repositoryId: repositoryId(repoIdentity(w.repo)), baseBranch: 'dev',
    entries: { 5: { prNumber: 5, issueId: 1, status, retryCount: 0, history: [], settledOperations: [] } },
  }));

  for (const status of ['reviewing', 'recovery-required']) {
    save(status);
    assert.match(w.sweep().by.base.reasons[0], /^merge 진행 중\(PR #5\)/, status);
  }
  writeFileSync(store, '{');
  assert.deepEqual(w.sweep().by.base.reasons, ['merge 진행 상태를 읽지 못함']);
  save('completed');
  w.commit(base, 'revert.txt');
  assert.deepEqual(w.sweep().by.base.reasons, ['어느 브랜치에도 없는 커밋을 가리킴']);
  w.git(base, 'checkout', '-q', '--detach', 'origin/main');
  w.git(w.repo, 'config', 'status.showUntrackedFiles', 'no');
  writeFileSync(path.join(base, 'wip.txt'), 'wip\n');
  assert.deepEqual(w.sweep().by.base.reasons, ['미커밋 변경 있음']);
  rmSync(path.join(base, 'wip.txt'));
  assert.equal(w.sweep('--dry-run').result.base, 'would-remove');
  assert.ok(existsSync(base));
  assert.equal(w.sweep('1').result.base, 'removed', '번호로 한정해도 base-tree 는 본다');
  assert.deepEqual([existsSync(base), w.registered(base)], [false, false]);

  assert.equal(w.cli(['base-tree']).code, 0);
  writeFileSync(path.join(base, 'staged.txt'), 'only in index\n');
  w.git(base, 'add', 'staged.txt');
  rmSync(base, { recursive: true });
  assert.deepEqual(w.sweep().by.base.reasons, ['stage 된 변경이 있거나 확인하지 못함']);
  w.git(w.repo, 'worktree', 'prune');
  assert.equal(w.cli(['base-tree']).code, 0);
  rmSync(base, { recursive: true });
  assert.equal(w.sweep().result.base, 'removed', '폴더만 사라진 base-tree 등록도 정리한다');
});

test('base-tree 를 안에 품은 워크트리는 dry-run 과 실제 실행에서 똑같이 남고 base-tree 만 지운다', (t) => {
  const w = world(t);
  w.merge(w.work(1));
  assert.equal(w.cli(['base-tree'], w.wt(1)).code, 0);
  assert.deepEqual(w.sweep('--dry-run').result, { 'feat/1-x': 'kept', base: 'would-remove' });
  assert.deepEqual(w.sweep().result, { 'feat/1-x': 'kept', base: 'removed' });
  assert.deepEqual(w.sweep().result, { 'feat/1-x': 'removed' });
});

test('base-tree 안에 다른 워크트리가 있으면 바깥 base-tree 를 지우지 않아 안쪽의 미커밋 변경이 남는다', (t) => {
  const w = world(t);
  writeFileSync(path.join(w.repo, '.git', 'info', 'exclude'), '.issue/\n');
  assert.equal(w.cli(['base-tree']).code, 0);
  const outer = path.join(w.repo, '.issue', 'merge', 'base');
  assert.equal(w.cli(['base-tree'], outer).code, 0);
  const inner = path.join(outer, '.issue', 'merge', 'base');
  writeFileSync(path.join(inner, 'wip.txt'), 'wip\n');
  const reasons = () => Object.fromEntries(w.cli(['cleanup-merged']).json.items.map((i) => [i.path, i.reasons]));
  const expected = { [outer]: ['다른 워크트리를 안에 품고 있음'], [inner]: ['미커밋 변경 있음'] };
  assert.deepEqual(reasons(), expected);
  assert.ok(existsSync(path.join(inner, 'wip.txt')));
});

test('연결된 herdr workspace 에서 agent 가 작업 중이면 워크트리를 지우지 않는다', (t) => {
  const w = world(t);
  for (const n of [1, 2]) w.merge(w.work(n));
  w.work(3, { state: 'OPEN' });
  rmSync(w.wt(3), { recursive: true });
  w.merge(w.work(4));
  const log = path.join(w.tmp, 'herdr.log');
  const workspaces = [1, 2, 3].map((n) => ({ workspace_id: `w${n}`, worktree: { is_linked_worktree: true, checkout_path: w.wt(n), repo_key: path.join(w.repo, '.git') } }));
  writeFileSync(path.join(w.bin, 'herdr'), `#!/bin/sh
echo "$@" >> '${log}'
case "$1 $2" in
  "status --json") [ -e '${log}.down' ] && exit 1; echo '{"server":{"running":true}}';;
  "workspace list") echo '${JSON.stringify({ result: { workspaces } })}';;
  "agent list") echo '{"result":{"agents":[{"workspace_id":"w1","agent_status":"working"},{"workspace_id":"w2","agent_status":"idle"},{"workspace_id":"w3","agent_status":"blocked"},{"workspace_id":"w9","agent_status":"working","cwd":"${w.repo}","foreground_cwd":"${w.wt(4)}/src"}]}}';;
esac
`, { mode: 0o755 });
  for (const key of ['SAMSARA_DISABLE_HERDR', 'NODE_TEST_CONTEXT', 'HERDR_WORKSPACE_ID']) delete w.env[key];
  writeFileSync(`${log}.down`, '');
  assert.deepEqual(w.sweep('2').by['feat/2-x'].reasons, ['herdr workspace: herdr 상태를 읽지 못함']);
  rmSync(`${log}.down`);
  const r = w.sweep();
  assert.deepEqual(r.result, { 'feat/1-x': 'kept', 'feat/2-x': 'removed', 'feat/3-x': 'kept', 'feat/4-x': 'kept' }, r.stderr);
  assert.deepEqual(r.by['feat/4-x'].reasons, ['herdr workspace: 이 워크트리에서 작업 중인 agent 가 있음(working)']);
  assert.ok(w.registered(w.wt(3)), '폴더가 없는 등록도 agent 가 끝나지 않았으면 남긴다');
  assert.deepEqual(r.by['feat/1-x'].reasons, ['herdr workspace: 작업 중인 agent 가 있음(working)']);
  assert.ok(existsSync(w.wt(1)));
  assert.deepEqual(readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('workspace close')), ['workspace close w2']);
});

test('전에 끊긴 정리로 폴더만 사라진 등록은 등록을 지우고, 브랜치는 cleanup --recover 로 잇는다', (t) => {
  const w = world(t);
  w.merge(w.work(1));
  const real = path.join(w.bin, 'git');
  // 폴더만 지우고 등록을 남긴 채 실패한다.
  writeFileSync(real, `#!/bin/sh
export PATH="\${PATH#*:}"
case "$*" in "worktree remove"*repo-issue-1) rm -rf '${w.wt(1)}'; exit 1;; esac
exec git "$@"
`, { mode: 0o755 });
  assert.equal(w.sweep().result['feat/1-x'], 'failed');
  rmSync(real);
  const r = w.sweep();
  assert.deepEqual([r.code, r.result['feat/1-x'], w.registered(w.wt(1))], [0, 'removed', false], r.stderr);
  assert.match(r.by['feat/1-x'].reasons[0], /cleanup --recover/);
  const recovered = w.cli(['cleanup', '--worktree', w.wt(1), '--branch', 'feat/1-x', '--recover']);
  assert.equal(recovered.code, 0, JSON.stringify(recovered.json));
  assert.deepEqual(w.has('feat/1-x'), [false, false]);
});

test('merge.autoProceed 가 false 면 전부 남긴다', (t) => {
  const w = world(t, { merge: { autoProceed: false } });
  w.merge(w.work(1));
  w.merge(w.work(2));
  rmSync(w.wt(2), { recursive: true });
  const r = w.sweep();
  assert.deepEqual(r.result, { 'feat/1-x': 'kept', 'feat/2-x': 'kept' });
  assert.deepEqual(r.by['feat/1-x'].reasons, ['merge.autoProceed 가 false']);
  assert.ok(w.registered(w.wt(2)));
});
