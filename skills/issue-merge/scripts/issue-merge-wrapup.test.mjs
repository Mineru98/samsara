import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync,
  truncateSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { syncBaseCheckout } from './issue-common.mjs';
import { beginOperation, transition } from './issue-journal.mjs';
import { openCriteria } from './issue-merge-wrapup.mjs';
import { readFlowRecord, writeFlowRecord } from './issue-settings.mjs';

/*
 * 이슈 #619. merge·close 뒤의 메인 최신화, Parent 닫기, 밖에서 merge 된 이슈 보정을
 * bare origin 과 상태를 가진 가짜 gh 로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const url = (n) => `https://github.com/o/r/issues/${n}`;
/** `external-merged --close` 에 넘기는 `<이슈 URL> <PR URL>` 짝. */
const pair = (issue, pr) => [url(issue), `https://github.com/o/r/pull/${pr}`];

function world(t) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-merge-wrapup-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const [bin, origin, repo, other] = ['bin', 'origin.git', 'repo', 'other'].map((n) => path.join(tmp, n));
  const file = path.join(tmp, 'gh.json');
  const env = {
    ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_REPO: 'o/r',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(bin);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(tmp, 'clone', '-q', origin, other);
  const advance = () => {
    writeFileSync(path.join(other, 'a.txt'), 'merged\n');
    git(other, 'commit', '-qam', 'merged');
    git(other, 'push', '-q', 'origin', 'main');
    return git(other, 'rev-parse', 'HEAD');
  };
  const state = { issues: {}, prs: [], fail: [], writes: [], targets: [], others: {} };
  const save = () => writeFileSync(file, JSON.stringify(state));
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  // fail 의 문자열로 시작하는 gh 호출은 실패한다. 관계 조회는 'relations <n>', 응답은 성공인데 닫히지 않는 것은 'stuck <n>' 이다.
  // others 는 o/r 이 아닌 저장소의 이슈와 PR 이다. targets 에는 쓰기에 쓴 --repo 값이 쌓인다.
  // rest 면 gh pr list 를 rate limit 으로 거부하고 REST 로만 답한다. old 는 전체 목록의 한도 밖에 있는 PR 이다.
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const all = (flag) => a.flatMap((v, i) => (v === flag ? [a[i + 1]] : []));
const db = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const repo = (all('--repo')[0] ?? process.env.GH_REPO).replace(/^github[.]com[/]/, '');
const s = repo === 'o/r' || a[0] === 'api' ? db : { ...db, ...db.others[repo] };
const relations = a[1] === 'view' && a.at(-1).includes('subIssues');
const call = (relations ? ['relations', a[2]] : a).join(' ');
if (s.fail.some((f) => (call + ' ').startsWith(f + ' '))) { console.error('HTTP 502'); process.exit(1); }
if (s.rest && a[0] === 'pr' && a[1] === 'list' && !a.includes('--head')) { console.error('API rate limit exceeded'); process.exit(1); }
const out = (v) => console.log(JSON.stringify(v));
const pulls = (state) => s.prs.filter((p) => (state === 'open' ? p.state === 'OPEN' : !p.old)).sort((x, y) => y.number - x.number);
const limited = (rows) => rows.slice(0, Number(all('--limit')[0] ?? 30));
const url = (n) => 'https://github.com/' + repo + '/issues/' + n;
const node = (n) => (typeof n === 'object' ? n : { number: Number(n), state: s.issues[n].relationState ?? s.issues[n].state, url: url(n), title: 't' + n });
const list = (nodes, totalCount = nodes.length) => ({ nodes, totalCount });
const view = (n) => ({ stateReason: '', body: '', ...s.issues[n], number: Number(n), title: 't' + n, url: url(n),
  labels: s.issues[n].labels.map((name) => ({ name })), comments: s.issues[n].comments.map((body) => ({ body })) });
const it = s.issues[a[2]];
if (['edit', 'comment', 'close'].includes(a[1])) { s.writes.push(a.slice(0, 3).join(' ')); s.targets.push(all('--repo')[0] ?? null); }
if (relations) out({ url: url(a[2]), parent: it.parent ? node(it.parent) : null, blockedBy: list([]), blocking: list([]),
  subIssues: list([...Object.keys(s.issues).filter((n) => String(s.issues[n].parent) === a[2]).map(node), ...(it.extraSubs ?? [])], it.total) });
else if (a[0] === 'issue' && a[1] === 'view') out(view(a[2]));
else if (a[0] === 'issue' && a[1] === 'list') out(limited(Object.keys(s.issues).reverse().filter((n) => s.issues[n].state === all('--state')[0].toUpperCase())).map(view));
else if (a[0] === 'issue' && a[1] === 'edit') {
  if (!s.fail.includes('labels ' + a[2])) it.labels = it.labels.filter((l) => !all('--remove-label').includes(l)).concat(all('--add-label'));
}
else if (a[0] === 'issue' && a[1] === 'comment') it.comments.push(fs.readFileSync(a[a.indexOf('--body-file') + 1], 'utf8'));
else if (a[0] === 'issue' && a[1] === 'close') { if (!s.fail.includes('stuck ' + a[2])) it.state = 'CLOSED'; }
else if (a[0] === 'pr' && a[1] === 'list') out(a.includes('--head') ? s.prs.filter((p) => p.headRefName === a[a.indexOf('--head') + 1]) : limited(pulls(a[a.indexOf('--state') + 1])));
else if (a[0] === 'pr' && a[1] === 'view') out(s.prs.find((p) => String(p.number) === a[2]));
else if (a[0] === 'api' && a[1] === 'repos/o/r') out({ full_name: 'o/r' });
else if (a[0] === 'api' && a[1].startsWith('repos/o/r/pulls?')) {
  const query = new URLSearchParams(a[1].split('?')[1]);
  const at = (query.get('page') - 1) * 100;
  out(pulls(query.get('state')).slice(at, at + 100).map((p) => ({ number: p.number, state: p.state === 'OPEN' ? 'open' : 'closed',
    merged_at: p.state === 'MERGED' ? 'm' : null, html_url: p.url, draft: false, head: { ref: p.headRefName } })));
}
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(db));
`, { mode: 0o755 });
  const issue = (n, fields = {}) => {
    state.issues[n] = { state: 'OPEN', labels: ['status:review'], comments: [], ...fields };
  };
  const pr = (number, headRefName, fields = {}) => state.prs.push({
    number, state: 'MERGED', url: `https://github.com/o/r/pull/${number}`, isDraft: false, headRefName, headRefOid: 'b'.repeat(40),
    baseRefName: 'main', baseRefOid: 'a'.repeat(40), body: '', mergeCommit: { oid: 'c'.repeat(40) }, ...fields,
  });
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { json = null; }
    const by = Object.fromEntries((json?.items ?? []).map((i) => [i.issue, i]));
    return { code: r.status, json, by, stderr: r.stderr };
  };
  save();
  return { tmp, bin, env, repo, other, git, advance, state, save, load, issue, pr, cli };
}

const results = (r) => Object.fromEntries(Object.entries(r.by).map(([n, i]) => [n, i.result]));

test('sync-base: 깨끗한 메인 체크아웃은 원격 기본 브랜치와 같아진다', (t) => {
  const w = world(t);
  const head = w.advance();
  const r = w.cli('sync-base');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.json.ok, r.json.received], [true, 1]);
  assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), head);
});

test('sync-base: 미커밋 변경이 있거나 다른 브랜치거나 받아오지 못하면 바꾸지 않고 사유를 낸다', (t) => {
  const w = world(t);
  w.advance();
  const before = w.git(w.repo, 'rev-parse', 'HEAD');
  const skipped = (reason) => {
    const r = w.cli('sync-base');
    assert.deepEqual([r.code, r.json.ok, r.json.skipped], [0, false, reason], r.stderr);
    assert.match(r.stderr, /바꾸지 않았다/);
    assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), before);
  };
  writeFileSync(path.join(w.repo, 'a.txt'), 'mine\n');
  skipped('dirty');
  assert.equal(readFileSync(path.join(w.repo, 'a.txt'), 'utf8'), 'mine\n');
  w.git(w.repo, 'checkout', '-q', '--', 'a.txt');
  w.git(w.repo, 'switch', '-q', '-c', 'mine');
  skipped('other-branch');
  assert.equal(w.git(w.repo, 'branch', '--show-current'), 'mine');
  w.git(w.repo, 'switch', '-q', 'main');
  w.git(w.repo, 'remote', 'set-url', 'origin', path.join(w.repo, 'none'));
  skipped('error');
});

/** 원격은 a.txt·b.txt 를 고치고 sub/new.txt·link.txt 를 더했다. 로컬은 local() 로 만든 상태에서 sync-base 를 부른다. */
function diverged(t, local, unset = []) {
  const w = world(t);
  const put = (dir) => (file, text) => writeFileSync(path.join(dir, file), text);
  const [mine, theirs] = [put(w.repo), put(w.other)];
  mine('b.txt', 'base\n');
  w.git(w.repo, 'add', '-A');
  w.git(w.repo, 'commit', '-qm', 'b');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  w.git(w.other, 'pull', '-q');
  mkdirSync(path.join(w.other, 'sub'));
  for (const file of ['a.txt', 'b.txt', 'sub/new.txt']) theirs(file, 'merged\n');
  symlinkSync('a.txt', path.join(w.other, 'link.txt'));
  w.git(w.other, 'add', '-A');
  w.git(w.other, 'commit', '-qm', 'merged');
  w.git(w.other, 'push', '-q', 'origin', 'main');
  local({ ...w, mine });
  const snapshot = () => ({
    head: w.git(w.repo, 'rev-parse', 'HEAD'),
    status: w.git(w.repo, 'status', '--porcelain', '-uall'),
    index: w.git(w.repo, 'ls-files', '-s'),
    files: ['a.txt', 'b.txt', 'sub/new.txt', 'link.txt'].map((file) => {
      const at = path.join(w.repo, file);
      const stat = lstatSync(at, { throwIfNoEntry: false });
      if (!stat) return [file, null];
      return [file, stat.mode, stat.isSymbolicLink() ? readlinkSync(at) : readFileSync(at, 'utf8')];
    }),
  });
  const before = snapshot();
  for (const key of unset) delete w.env[key];
  return { ...w, before, snapshot, r: w.cli('sync-base') };
}

test('sync-base: stage 내용과 작업 내용이 달라 최신화하지 못하면 HEAD·index·작업 트리가 그대로다', (t) => {
  const { r, before, snapshot } = diverged(t, ({ repo, git, mine }) => {
    mine('a.txt', 'staged\n');
    git(repo, 'add', 'a.txt');
    mine('a.txt', 'merged\n');
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.discarded], [false, 'error', []], r.stderr);
  assert.match(r.json.reason, /stage 된 변경이 있다: a\.txt/);
  assert.deepEqual(snapshot(), before);
});

test('sync-base: 로컬 커밋이 충돌하면 받아올 내용과 같아 치웠던 파일을 권한·링크까지 되돌린다', (t) => {
  const { r, before, snapshot } = diverged(t, ({ repo, git, mine }) => {
    mine('b.txt', 'local\n');
    git(repo, 'commit', '-qam', 'local');
    mine('a.txt', 'merged\n');
    chmodSync(path.join(repo, 'a.txt'), 0o755);
    mkdirSync(path.join(repo, 'sub'));
    mine('sub/new.txt', 'merged\n');
    chmodSync(path.join(repo, 'sub/new.txt'), 0o700);
    symlinkSync('a.txt', path.join(repo, 'link.txt'));
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored, r.json.discarded, r.json.unrestored],
    [false, 'conflict', true, [], undefined], r.stderr);
  assert.deepEqual(snapshot(), before);
});

test('sync-base: 바뀌지 않은 파일은 되돌릴 때 다시 쓰지 않아 hard link 가 남는다', (t) => {
  const { r, repo, before, snapshot } = diverged(t, ({ repo: at, git, mine }) => {
    mine('a.txt', 'merged\n');
    git(at, 'add', 'a.txt');
    linkSync(path.join(at, 'a.txt'), path.join(at, '..', 'a.link'));
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.discarded], [false, 'error', []], r.stderr);
  assert.deepEqual(snapshot(), before);
  assert.equal(lstatSync(path.join(repo, 'a.txt')).ino, lstatSync(path.join(repo, '..', 'a.link')).ino);
});

/** main 을 옮기는 것을 거부하는 훅을 건다. */
function refuseMain(repo) {
  writeFileSync(path.join(repo, '.git', 'hooks', 'reference-transaction'), "#!/bin/sh\n[ \"$1\" = prepared ] || exit 0\n! grep -q ' refs/heads/main$'\n", { mode: 0o755 });
}

/** file 을 쓸 차례가 되면 then 을 실행하고 실패하는 필터를 건다. 그 앞의 파일은 이미 쓴 뒤다. */
function failOn(repo, file, then = 'true') {
  writeFileSync(path.join(repo, '.git', 'info', 'attributes'), `${file} filter=stop\n`);
  for (const [key, value] of [['clean', 'cat'], ['smudge', `${then}; exit 1`], ['required', 'true']]) assert.equal(spawnSync('git', ['config', `filter.stop.${key}`, value], { cwd: repo }).status, 0);
}

const isRoot = process.getuid?.() === 0;

test('sync-base: 옮기지 못하면 깨끗하던 파일까지 실행 전으로 되돌리고 error 로 끝난다', (t) => {
  const cases = {
    'ref 갱신 거부': refuseMain,
    '필터 실패': (repo) => failOn(repo, 'sub/new.txt'),
    // root 는 권한에 막히지 않아 이 경우를 만들 수 없다.
    ...(isRoot ? {} : {
      '쓰기 실패': (repo) => {
        mkdirSync(path.join(repo, 'sub'));
        writeFileSync(path.join(repo, 'sub', 'mine.txt'), 'mine\n');
        chmodSync(path.join(repo, 'sub'), 0o500);
      },
      'HEAD 의 reflog 에 쓸 수 없음': (repo) => chmodSync(path.join(repo, '.git', 'logs', 'HEAD'), 0o444),
    }),
  };
  for (const [name, block] of Object.entries(cases)) {
    const { r, repo, before, snapshot } = diverged(t, ({ repo: at, mine }) => {
      mine('a.txt', 'merged\n');
      block(at);
    });
    if (existsSync(path.join(repo, 'sub'))) chmodSync(path.join(repo, 'sub'), 0o755);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored, r.json.discarded, r.json.unrestored], [false, 'error', true, [], undefined], `${name}: ${r.stderr}`);
    assert.ok(r.json.reason, name);
    assert.deepEqual(snapshot(), before, name);
    assert.equal(existsSync(path.join(repo, '.git', 'index.lock')), false, name);
  }
});

test('sync-base: 되돌리지 못한 파일이 있으면 바꾸지 않았다고 하지 않는다', (t) => {
  if (isRoot) return t.skip('root 는 권한에 막히지 않아 되돌리기 실패를 만들 수 없다');
  const { r, repo } = diverged(t, ({ repo: at }) => failOn(at, 'sub/new.txt', 'chmod 500 .'));
  chmodSync(repo, 0o755);
  assert.deepEqual([r.json.ok, r.json.restored, r.json.discarded, r.json.unrestored], [false, false, [], ['a.txt', 'b.txt', 'link.txt']], r.stderr);
  assert.doesNotMatch(r.stderr, /바꾸지 않았다/);
  assert.match(r.stderr, /되돌리지 못했다: a\.txt b\.txt link\.txt/);
});

test('sync-base: 받아올 내용과 같은 파일만 있거나 로컬 커밋이 충돌 없이 얹히면 최신화한다', (t) => {
  const { r, repo, git } = diverged(t, ({ repo: at, git: g, mine }) => {
    mine('mine.txt', 'local\n');
    g(at, 'add', 'mine.txt');
    g(at, 'commit', '-qm', 'local');
    mine('a.txt', 'merged\n');
    symlinkSync('a.txt', path.join(at, 'link.txt'));
  });
  assert.equal(r.json.ok, true, r.stderr);
  assert.deepEqual(r.json.discarded.sort(), ['a.txt', 'link.txt']);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  assert.equal(git(repo, 'rev-list', '--count', 'origin/main..HEAD'), '1');
});

/** 원격은 notes.txt·crlf.txt 의 내용을 바꾸고 new.txt 를 더했다. ident·eol 속성은 전부터 있었다. */
function filtered(t) {
  const w = world(t);
  const put = (dir, text) => {
    writeFileSync(path.join(dir, 'notes.txt'), `$Id$\n${text}\n`);
    writeFileSync(path.join(dir, 'crlf.txt'), `${text}\r\n`);
  };
  writeFileSync(path.join(w.repo, '.gitattributes'), 'notes.txt ident\nnew.txt ident\ncrlf.txt text eol=crlf\n');
  put(w.repo, 'base');
  w.git(w.repo, 'add', '-A');
  w.git(w.repo, 'commit', '-qm', 'attributes');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  w.git(w.other, 'pull', '-q');
  put(w.other, 'merged');
  writeFileSync(path.join(w.other, 'new.txt'), '$Id$\nmerged\n');
  w.git(w.other, 'add', '-A');
  w.git(w.other, 'commit', '-qm', 'merged');
  w.git(w.other, 'push', '-q', 'origin', 'main');
  // 새로 clone 해 checkout 이 실제로 쓰는 바이트를 얻는다.
  w.git(w.tmp, 'clone', '-q', path.join(w.tmp, 'origin.git'), 'fresh');
  const fresh = (file) => readFileSync(path.join(w.tmp, 'fresh', file));
  return { ...w, fresh };
}

test('sync-base: 정규화한 해시만 같고 바이트가 다른 파일은 덮어쓰지 않고 dirty 로 멈춘다', (t) => {
  const memo = '$Id: 내가 적은 메모 $\nmerged\n';
  const cases = { 'notes.txt': memo, 'new.txt': memo, 'crlf.txt': 'one\r\ntwo\n' };
  for (const [file, text] of Object.entries(cases)) {
    const w = filtered(t);
    const at = path.join(w.repo, file);
    if (file === 'crlf.txt') {
      // 줄바꿈이 섞인 파일. 정규화하면 원격의 one\ntwo\n 과 해시가 같다.
      writeFileSync(path.join(w.other, file), 'one\ntwo\n');
      w.git(w.other, 'commit', '-qam', 'two lines');
      w.git(w.other, 'push', '-q', 'origin', 'main');
    }
    writeFileSync(at, text);
    const snapshot = () => [w.git(w.repo, 'rev-parse', 'HEAD'), w.git(w.repo, 'ls-files', '-s'), readFileSync(at).toString('hex')];
    const before = snapshot();
    const r = w.cli('sync-base');
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.dirtyPaths], [false, 'dirty', [file]], `${file}: ${r.stderr}`);
    assert.deepEqual(snapshot(), before, file);
  }
});

test('sync-base: ident·eol 파일이 checkout 한 그대로거나 받아올 blob 그대로면 최신화하고 바이트를 바꾸지 않는다', (t) => {
  for (const raw of [false, true]) {
    const w = filtered(t);
    for (const file of ['notes.txt', 'crlf.txt', 'new.txt']) {
      const blob = spawnSync('git', ['show', `HEAD:${file}`], { cwd: w.other, env: w.env }).stdout;
      assert.notDeepEqual(w.fresh(file), blob, `${file} 은 checkout 할 때 바이트가 바뀐다`);
      writeFileSync(path.join(w.repo, file), raw ? blob : w.fresh(file));
    }
    const files = ['crlf.txt', 'new.txt', 'notes.txt'];
    const before = files.map((file) => readFileSync(path.join(w.repo, file)));
    const r = w.cli('sync-base');
    assert.deepEqual([r.json.ok, r.json.discarded.sort(), r.json.kept?.sort()], raw ? [true, [], files] : [true, files, undefined], r.stderr);
    assert.equal(w.git(w.repo, 'status', '--porcelain'), '');
    assert.equal(w.git(w.repo, 'diff', 'HEAD', '--name-only'), '');
    assert.deepEqual(files.map((file) => readFileSync(path.join(w.repo, file))), before);
  }
});

test('sync-base: 1 MiB 가 넘는 같은 파일도 최신화하고, 링크 대상이 다른 심볼릭 링크는 남긴다', (t) => {
  const big = Buffer.alloc(3 * 1024 * 1024, 'ab\n');
  for (const [target, expected] of [['a.txt', true], ['b.txt', false]]) {
    const { r, repo } = diverged(t, ({ repo: at, other, git }) => {
      writeFileSync(path.join(other, 'big.bin'), big);
      git(other, 'add', '-A');
      git(other, 'commit', '-qm', 'big');
      git(other, 'push', '-q', 'origin', 'main');
      writeFileSync(path.join(at, 'big.bin'), big);
      symlinkSync(target, path.join(at, 'link.txt'));
    });
    assert.equal(r.json.ok, expected, r.stderr);
    if (!expected) assert.deepEqual([r.json.skipped, r.json.dirtyPaths], ['dirty', ['link.txt']]);
    assert.equal(readlinkSync(path.join(repo, 'link.txt')), target);
  }
});

/** diverged 의 원격 link.txt 를 put() 이 만든 것으로 바꿔 push 한다. */
function pushLink({ other, git }, put) {
  rmSync(path.join(other, 'link.txt'));
  put(path.join(other, 'link.txt'));
  git(other, 'add', '-A');
  git(other, 'commit', '-qm', 'link');
  git(other, 'push', '-q', 'origin', 'main');
}

test('sync-base: 대상이 UTF-8 이 아닌 링크도 바이트 그대로 되돌린다', (t) => {
  const target = Buffer.from([0x61, 0xff, 0x62]);
  const raw = diverged(t, (w) => {
    pushLink(w, (at) => symlinkSync(target, at));
    w.mine('b.txt', 'local\n');
    w.git(w.repo, 'commit', '-qam', 'local');
    symlinkSync(target, path.join(w.repo, 'link.txt'));
  });
  assert.deepEqual([raw.r.json.skipped, raw.r.json.unrestored], ['conflict', undefined], raw.r.stderr);
  assert.deepEqual(readlinkSync(path.join(raw.repo, 'link.txt'), { encoding: 'buffer' }), target);
});

test('sync-base: 대상과 내용이 같은 링크와 일반 파일을 서로 바꾸지 않는다', (t) => {
  const kind = diverged(t, (w) => {
    pushLink(w, (at) => writeFileSync(at, 'a.txt'));
    symlinkSync('a.txt', path.join(w.repo, 'link.txt'));
  });
  assert.deepEqual([kind.r.json.skipped, kind.r.json.dirtyPaths], ['dirty', ['link.txt']], kind.r.stderr);
  assert.deepEqual(kind.snapshot(), kind.before);

  const reverse = diverged(t, ({ mine }) => mine('link.txt', 'a.txt'));
  assert.deepEqual([reverse.r.json.skipped, reverse.r.json.dirtyPaths], ['dirty', ['link.txt']], reverse.r.stderr);
  assert.deepEqual(reverse.snapshot(), reverse.before);
});

test('sync-base: 로컬 커밋이 바꾼 링크를 작업 트리에서만 되돌린 변경은 최신화한 뒤에도 남는다', (t) => {
  const w = world(t);
  const at = path.join(w.repo, 'current.conf');
  const point = (target) => { rmSync(at, { force: true }); symlinkSync(target, at); };
  point('primary.conf');
  w.git(w.repo, 'add', '-A');
  w.git(w.repo, 'commit', '-qm', 'link');
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  w.git(w.other, 'pull', '-q');
  const head = w.advance();
  point('staging.conf');
  w.git(w.repo, 'commit', '-qam', 'local');
  point('primary.conf');
  const r = w.cli('sync-base');
  assert.equal(readlinkSync(at), 'primary.conf');
  assert.deepEqual([r.json.ok, r.json.discarded, r.json.kept, r.json.unrestored], [true, [], ['current.conf'], undefined], r.stderr);
  assert.match(r.stderr, /실행 전 상태로 남긴 파일: current\.conf/);
  assert.equal(w.git(w.repo, 'status', '--porcelain'), 'M current.conf');
  assert.equal(w.git(w.repo, 'merge-base', 'HEAD', 'origin/main'), head);
});

test('sync-base: 훅은 주 체크아웃에서 pre-rebase 와 post-checkout 만 부르고, pre-rebase 가 거부하면 바꾸지 않는다', (t) => {
  for (const [local, refuse] of [[false, false], [true, false], [true, true]]) {
    const { r, repo, before, snapshot, git } = diverged(t, ({ repo: at, git: g, mine }) => {
      if (local) {
        mine('mine.txt', 'local\n');
        g(at, 'add', 'mine.txt');
        g(at, 'commit', '-qm', 'local');
      }
      for (const name of ['pre-rebase', 'post-checkout', 'pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-rewrite']) {
        writeFileSync(path.join(at, '.git', 'hooks', name), `#!/bin/sh\necho "$(pwd) ${name} $*" >> .git/hooks.log\nexit ${name === 'post-checkout' || refuse ? 1 : 0}\n`, { mode: 0o755 });
      }
    });
    const log = existsSync(path.join(repo, '.git/hooks.log')) ? readFileSync(path.join(repo, '.git/hooks.log'), 'utf8').trim().split('\n') : [];
    const moved = `${repo} post-checkout ${before.head} ${git(repo, 'rev-parse', 'HEAD')} 1`;
    assert.deepEqual(log, [...(local ? [`${repo} pre-rebase origin/main`] : []), ...(refuse ? [] : [moved])]);
    assert.equal(r.json.ok, !refuse, r.stderr);
    if (refuse) assert.deepEqual(snapshot(), before);
  }
});

test('sync-base: rebase.autoStash 를 켜 두어도 stage 된 변경이 있으면 최신화하지 않고 파일·index·HEAD 를 그대로 둔다', (t) => {
  const { r, before, snapshot, git, repo } = diverged(t, ({ repo: at, other, git: g, mine }) => {
    const lines = (first, last) => `${[first, 2, 3, 4, 5, 6, 7, last].join('\n')}\n`;
    writeFileSync(path.join(other, 'a.txt'), lines(1, 8));
    g(other, 'commit', '-qam', 'lines');
    g(other, 'push', '-q', 'origin', 'main');
    g(at, 'pull', '-q');
    writeFileSync(path.join(other, 'a.txt'), lines(1, 'theirs'));
    g(other, 'commit', '-qam', 'theirs');
    g(other, 'push', '-q', 'origin', 'main');
    g(at, 'config', 'rebase.autoStash', 'true');
    mine('a.txt', lines('my staged edit', 8));
    g(at, 'add', 'a.txt');
    mine('a.txt', lines(1, 'theirs'));
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored, r.json.discarded], [false, 'error', true, []], r.stderr);
  assert.deepEqual(snapshot(), before);
  assert.match(git(repo, 'show', ':a.txt'), /^my staged edit$/m);
});

/*
 * 불변식: 실행 전 git status 에 나온 파일은 성공하든 실패하든 작업 트리의 내용·권한·링크 대상이 그대로다.
 * stage 된 변경도 index 에 그대로 남는다. rebase.autoStash 를 켜도 같다.
 * 파일 p 하나를 조합마다 다른 상태로 두고 같은 저장소에서 되풀이한다.
 * 빼는 조합은 둘이다. origin 에 p 가 없으면 origin 과 같을 수 없고, HEAD 와 같으면 git status 에 나오지 않는다.
 */
for (const autoStash of [false, true]) test(`sync-base: 어떤 조합에서도 미커밋 파일이 실행 전과 같고, 실패하면 HEAD 와 index 도 같다(rebase.autoStash=${autoStash})`, (t) => {
  const w = world(t);
  const git = (...args) => w.git(w.repo, ...args);
  git('config', 'rebase.autoStash', String(autoStash));
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  const at = path.join(w.repo, 'p');
  const text = (first, last, mode = 0o644) => ({ content: `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`, mode });
  const put = (value) => {
    rmSync(at, { force: true });
    if (value?.link) symlinkSync(value.link, at);
    else if (value) {
      writeFileSync(at, value.content);
      chmodSync(at, value.mode);
    }
  };
  const commit = (value, message) => {
    put(value);
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const snapshot = () => {
    const stat = lstatSync(at);
    return {
      file: [stat.mode, stat.isSymbolicLink() ? readlinkSync(at) : readFileSync(at, 'utf8')],
      repo: [git('rev-parse', 'HEAD'), git('ls-files', '-s')],
      index: git('ls-files', '-s', 'p'),
    };
  };
  // 일반 파일은 로컬과 원격이 다른 줄을 바꿔 충돌 없이 합쳐지고, 링크는 충돌한다.
  const text0 = { base: text('1', '9'), local: text('L', '9'), remote: text('1', 'R'), other: text('W', 'W'), index: text('I', 'I') };
  const kinds = {
    file: text0,
    mode: { ...text0, local: text('1', '9', 0o755) },
    link: Object.fromEntries(Object.keys(text0).map((key) => [key, { link: key }])),
  };
  const root = git('rev-parse', 'HEAD');
  const cross = (...axes) => axes.reduce((rows, axis) => rows.flatMap((row) => axis.map((value) => [...row, value])), [[]]);
  const count = { ran: 0, ok: 0 };
  for (const [kind, tracked, local, remote] of cross(Object.keys(kinds), [true, false], ['none', 'change', 'add-remove'], ['same path', 'other path'])) {
    // add-remove 는 로컬 커밋이 p 를 더했다 지운 것이라 HEAD 에 p 가 없을 때만 있다. 추적 안 함의 change 는 로컬 커밋이 p 를 지운 것이다.
    if (tracked && local === 'add-remove') continue;
    const value = kinds[kind];
    git('reset', '-q', '--hard', root);
    const inBase = tracked || local === 'change' ? value.base : null;
    const base = commit(inBase, 'base');
    writeFileSync(path.join(w.repo, 'remote.txt'), 'remote\n');
    const inOrigin = remote === 'same path' ? value.remote : inBase;
    git('push', '-qf', 'origin', `${commit(inOrigin, 'remote')}:refs/heads/main`);
    git('reset', '-q', '--hard', base);
    let inHead = inBase;
    if (local === 'change') {
      inHead = tracked ? value.local : null;
      commit(inHead, 'local');
    } else if (local === 'add-remove') {
      commit(value.local, 'add');
      commit(null, 'remove');
    }
    const head = git('rev-parse', 'HEAD');
    for (const [stage, work] of cross(['unstaged', 'staged', 'differ'], ['same', 'different'])) {
      if (work === 'same' && !inOrigin) continue;
      const name = [kind, tracked ? 'tracked' : 'untracked', `local ${local}`, `remote ${remote}`, stage, `work ${work}`].join(' / ');
      // reflog 까지 지워 --fork-point 가 앞 조합의 origin/main 을 보지 않게 한다.
      git('update-ref', '-d', 'refs/remotes/origin/main');
      git('update-ref', 'refs/remotes/origin/main', base);
      git('reset', '-q', '--hard', head);
      git('clean', '-fdq');
      if (stage === 'differ') {
        put(value.index);
        git('add', 'p');
      }
      const now = work === 'same' ? inOrigin : value.other;
      put(kind === 'mode' ? { ...now, mode: inHead?.mode === 0o755 ? 0o644 : 0o755 } : now);
      if (stage === 'staged') git('add', 'p');
      if (!/ p$/m.test(git('status', '--porcelain', '-uall'))) continue;
      const before = snapshot();
      const staged = git('diff', '--cached', '--name-only') !== '';
      const r = syncBaseCheckout({ root: w.repo, base: 'main' });
      const after = snapshot();
      assert.deepEqual(after.file, before.file, `${name}: ${JSON.stringify(r)}`);
      if (!r.ok) assert.deepEqual(after.repo, before.repo, `${name}: ${JSON.stringify(r)}`);
      if (staged) assert.equal(after.index, before.index, `${name}: ${JSON.stringify(r)}`);
      count.ran += 1;
      count.ok += r.ok ? 1 : 0;
    }
  }
  assert.deepEqual(count, { ran: 158, ok: 24 });
});

/*
 * 이슈 #632. 무시 규칙이 바뀌거나 중첩 저장소와 겹쳐도 실행 전 git status 에 나온 파일은 그대로다.
 * 경우마다 [상태, 결과] 를 적는다. 결과는 'ok', 'conflict' 또는 dirty 로 막은 경로 배열이다.
 * 상태는 base → local(커밋마다 하나) → nested(push 하지 않은 커밋이 있는 저장소) → remote → sparse(checkout 할 패턴) → work 순서로 만든다.
 * embedded 는 nested 를 base 부터 두어 `.git` 폴더를 품은 채 서브모듈처럼 커밋된 저장소이고, bare 면 nested 를 bare 저장소로 만든다.
 * 값은 파일 내용이고 null 은 지움이다. { text } 는 줄바꿈을 붙이지 않은 내용, { symlink } 는 링크 대상, { mode } 는 권한, { size } 는 빈 채로 늘린 크기,
 * { submodule } 은 원격이 더한 서브모듈의 커밋이다.
 * rule 은 "규칙 조건" 이다. HEAD 의 .gitignore 가 그 이름을 무시하고, 원격이 그 규칙을 없앴고, 작업 트리의 .gitignore 는 받아올 내용과 같다.
 */
const OTHER = '1'.repeat(40);
const lines = (first) => ({ text: `${[first, 2, 3, 4, 5, 6, 7, 8, 9].join('\n')}\n` });
const dirOf = (files) => Object.fromEntries(['1', '2', '3'].map((n) => [`${files}/${n}`, `${n} 번 파일\n`.repeat(9)]));
const KEEPS = {
  '재현 1: 원격도 더한 `a b.txt`, 내용이 다름': [{ rule: 'a b.txt', remote: { 'a b.txt': 'theirs' }, work: { 'a b.txt': 'mine' } }, ['a b.txt']],
  '재현 1: 내 p/x, 원격은 파일 p': [{ rule: 'p', remote: { p: 'theirs' }, work: { 'p/x': 'mine' } }, ['p/x']],
  '재현 1: 내 p, 원격은 p/x': [{ rule: 'p', remote: { 'p/x': 'theirs' }, work: { p: 'mine' } }, ['p']],
  '재현 1: 로컬 커밋이 지운 뒤 다시 만든 p': [{ rule: 'p', base: { p: 'base' }, local: [{ p: null }], work: { p: 'mine' } }, 'ok'],
  '재현 2: 받아온 규칙이 p 를 무시, 로컬 커밋이 p 를 더했다 지움': [{ local: [{ p: 'local' }, { p: null }], remote: { '.gitignore': 'p' }, work: { p: 'mine' } }, 'ok'],
  '재현 2: 같은 상태에서 다른 파일이 충돌': [{ base: { c: 'base' }, local: [{ p: 'local' }, { p: null }, { c: 'local' }], remote: { '.gitignore': 'p', c: 'theirs' }, work: { p: 'mine' } }, 'conflict'],
  '재현 2: p 를 더한 뒤 지우기 전에 충돌': [{ base: { c: 'base' }, local: [{ p: 'local' }, { c: 'local' }, { p: null }], remote: { '.gitignore': 'p', c: 'theirs' }, work: { p: 'mine' } }, 'conflict'],
  '재현 3: 저장소 n/, 원격은 파일 n': [{ rule: 'n', nested: 'n', remote: { n: 'theirs' } }, ['n/']],
  '재현 3: 저장소 a/n/, 원격은 파일 a': [{ rule: 'a', nested: 'a/n', remote: { a: 'theirs' } }, ['a/n/']],
  '재현 3: 저장소 n/, 원격은 링크 n': [{ rule: 'n', nested: 'n', remote: { n: { symlink: 'a.txt' } } }, ['n/']],
  '재현 3: 원격이 내용이 다른 n/own 을 더함': [{ rule: 'n', nested: 'n', remote: { 'n/own': 'theirs' } }, ['n/']],
  '재현 3: 받아온 규칙이 n 을 무시, 로컬 커밋이 파일 n 을 더했다 지움': [{ local: [{ n: 'local' }, { n: null }], nested: 'n', remote: { '.gitignore': 'n' } }, 'ok'],
  '재현 3: 받아온 규칙이 n 을 무시, 로컬 커밋이 n/own 을 더했다 지움': [{ local: [{ 'n/own': 'local' }, { n: null }], nested: 'n', remote: { '.gitignore': 'n' } }, 'ok'],
  '회귀: 저장소가 같은 커밋의 서브모듈이 됨': [{ nested: 'n', remote: { n: { submodule: 'same' } } }, 'ok'],
  '회귀: 저장소가 다른 커밋의 서브모듈이 됨': [{ nested: 'n', remote: { n: { submodule: OTHER } } }, 'ok'],
  '회귀: 규칙 조건에서 저장소가 서브모듈이 됨': [{ rule: 'n', nested: 'n', remote: { n: { submodule: OTHER } } }, 'ok'],
  '회귀: submodule.recurse 를 켠 저장소에서 서브모듈이 됨': [{ config: { 'submodule.recurse': 'true', 'submodule.n.active': 'true', 'submodule.n.url': './n' }, nested: 'n',
    remote: { '.gitmodules': '[submodule "n"]\n\tpath = n\n\turl = ./n', n: { submodule: OTHER } } }, 'ok'],
  '회귀: 저장소 안에 새 파일과 새 폴더가 더해짐': [{ nested: 'n', remote: { 'n/new': 'theirs', 'n/d/new': 'theirs' } }, 'ok'],
  '회귀: 읽을 수 없는 파일, 받아올 것 없음': [{ work: { secret: { mode: 0o000 } } }, 'ok'],
  '회귀: 읽을 수 없는 파일, 로컬 커밋을 다시 얹음': [{ local: [{ l: 'local' }], remote: { r: 'theirs' }, work: { secret: { mode: 0o000 } } }, 'ok'],
  '회귀: 2 GiB 가 넘는 파일, 로컬 커밋을 다시 얹음': [{ local: [{ l: 'local' }], remote: { r: 'theirs' }, work: { huge: { size: 2 ** 31 + 1 } } }, 'ok'],
  '회귀: 저장소 안의 파일과 내용까지 같은 파일이 옴': [{ rule: 'n', nested: 'n', remote: { 'n/own': 'mine' } }, 'ok'],
  '회귀: 저장소 안의 파일 자리에 폴더가 옴': [{ rule: 'n', nested: 'n', remote: { 'n/own/x': 'theirs' } }, ['n/']],
  '회귀: 저장소 안의 파일 자리에 서브모듈이 옴': [{ rule: 'n', nested: 'n', remote: { 'n/own': { submodule: OTHER } } }, ['n/']],
  '저장소 안의 무시 대상 파일도 덮지 않음': [{ nested: 'n', work: { 'n/.gitignore': 'out', 'n/out': 'mine' }, remote: { 'n/out': 'theirs' } }, ['n/']],
  '저장소 안의 폴더 자리에 파일이 옴': [{ nested: 'n', work: { 'n/d/f': 'mine' }, remote: { 'n/d': 'theirs' } }, ['n/']],
  '저장소 안의 끊긴 링크 아래에 파일이 옴': [{ nested: 'n', work: { 'n/l': { symlink: 'none' } }, remote: { 'n/l/x': 'theirs' } }, ['n/']],
  '서브모듈 자리의 폴더에 있는 내 파일': [{ rule: 's', remote: { s: { submodule: OTHER } }, work: { 's/x': 'mine' } }, 'ok'],
  '서브모듈 자리를 링크로 바꿔 둠, 원격은 다른 파일을 바꿈': [{ base: { n: { submodule: OTHER } }, remote: { r: 'theirs' }, work: { n: { symlink: 'a.txt' } } }, 'ok'],
  '서브모듈 자리를 링크로 바꿔 둠, 원격도 그 서브모듈을 올림': [{ base: { n: { submodule: OTHER } }, remote: { n: { submodule: '2'.repeat(40) } }, work: { n: { symlink: 'a.txt' } } }, ['n']],
  '서브모듈 자리를 링크로 바꿔 둠, 원격이 그 서브모듈을 지움': [{ base: { n: { submodule: OTHER } }, remote: { n: null }, work: { n: { symlink: 'a.txt' } } }, 'ok'],
  '원격이 지운 폴더에 있는 내 파일': [{ base: { 'd/x': 'base' }, remote: { d: null }, work: { 'd/mine': 'mine' } }, 'ok'],
  '원격이 파일로 바꾼 폴더에 있는 내 파일': [{ base: { 'd/x': 'base' }, remote: { d: 'theirs' }, work: { 'd/mine': 'mine' } }, ['d/mine']],
  '추적하는 변경과 추적하지 않는 파일이 함께 막음': [{ base: { x: 'base' }, remote: { x: 'theirs', y: 'theirs' }, work: { x: 'mine', y: 'mine' } }, ['x', 'y']],
  '무시 대상 저장소 자리에 파일이 옴': [{ base: { '.gitignore': 'v' }, nested: 'v', remote: { v: 'theirs' }, work: { u: 'mine' } }, ['v/']],
  '무시 대상 폴더 안쪽에 저장소가 있고 그 폴더 자리에 파일이 옴': [{ base: { '.gitignore': 'v' }, nested: 'v/deep/n', remote: { v: 'theirs' }, work: { u: 'mine' } }, ['v/deep/n/']],
  '바깥 저장소가 파일을 추적하는 저장소 자리에 파일이 옴': [{ base: { 'n/t': 'base' }, nested: 'n', remote: { n: 'theirs' } }, ['n/', 'n/own']],
  '무시 대상 폴더 안의 bare 저장소 자리에 파일이 옴': [{ base: { '.gitignore': 'v' }, nested: 'v/r.git', bare: true, remote: { v: 'theirs' }, work: { u: 'mine' } }, ['v/r.git/']],
  '`.git` 폴더를 품은 서브모듈 자리에 파일이 옴': [{ embedded: 'n', remote: { n: 'theirs' }, work: { u: 'mine' } }, ['n/']],
  '`.git` 폴더를 품은 서브모듈의 상위 폴더 자리에 파일이 옴': [{ embedded: 'd/n', remote: { d: 'theirs' }, work: { u: 'mine' } }, ['d/n/']],
  '`.git` 폴더를 품은 서브모듈을 원격이 지우기만 함': [{ embedded: 'n', remote: { n: null }, work: { u: 'mine' } }, 'ok'],
  'sparse checkout 이 폴더로만 고른 이름 n 에 파일이 옴': [{ base: { 'src/a': 'base' }, nested: 'n', sparse: ['--no-cone', '/src/', '/n/'], remote: { n: 'theirs' } }, ['n/']],
  'sparse checkout 이 쓰지 않을 자리의 내용이 다른 내 파일': [{ base: { 'src/a': 'base' }, sparse: ['--cone', 'src'], remote: { 'out/e': 'theirs' }, work: { 'out/e': 'mine' } }, 'ok'],
  'sparse checkout 이 치운 폴더 자리에 만든 내 파일이 받아올 내용과 같음': [{ base: { 'src/a': 'base', 'd/x': 'base' }, sparse: ['--cone', 'src'], remote: { d: 'same' }, work: { d: 'same' } }, 'ok'],
  '깨진 `.git` 파일이 든 폴더가 서브모듈이 됨': [{ remote: { n: { submodule: OTHER } }, work: { 'n/.git': 'gitdir: /nowhere', 'n/f': 'mine' } }, 'ok'],
  'sparse checkout 패턴 밖의 새 파일이 받아올 내용과 같음': [{ base: { 'src/a': 'base' }, sparse: ['--cone', 'src'], remote: { 'out/e': 'same' }, work: { 'out/e': 'same' } }, 'ok'],
  'sparse checkout(--no-cone) + 로컬 커밋': [{ base: { 'src/a': 'base' }, local: [{ 'src/l': 'local' }], sparse: ['--no-cone', '/src/'], remote: { 'out/e': 'same' }, work: { 'out/e': 'same' } }, 'ok'],
  'sparse checkout 패턴 밖의 추적 파일을 꺼내 받아올 내용과 같게 고침': [{ base: { 'src/a': 'base', 'out/b': 'base' }, sparse: ['--cone', 'src'], remote: { 'out/b': 'same' }, work: { 'out/b': 'same' } }, 'ok'],
  'sparse checkout 이 쓰지 않을 a/n 은 내 파일 a 를 막지 않음': [{ base: { 'src/a': 'base' }, sparse: ['--cone', 'src'], remote: { 'a/n': 'theirs' }, work: { a: 'mine' } }, 'ok'],
  'sparse checkout 이 쓰지 않을 파일 n 은 저장소 n/ 을 막지 않음': [{ base: { 'src/a': 'base' }, nested: 'n', sparse: ['--no-cone', '/src/'], remote: { n: 'theirs' } }, 'ok'],
  '규칙 파일이 없는 sparse checkout 도 전처럼 최신화됨': [{ config: { 'core.sparseCheckout': 'true' }, remote: { r: 'theirs' }, work: { u: 'mine' } }, 'ok'],
  '규칙 파일이 없으면 git 이 모든 파일을 쓰므로 겹치는 내 파일을 막음': [{ config: { 'core.sparseCheckout': 'true' }, remote: { p: 'theirs' }, work: { p: 'mine' } }, ['p']],
  'sparse checkout 패턴 안에서는 그대로 막음': [{ base: { 'src/a': 'base' }, sparse: ['--no-cone', '/src/', '/p'], remote: { 'p/x': 'theirs' }, work: { p: 'mine' } }, ['p']],
  '원격이 이름을 바꾼 파일을 로컬 커밋이 고침, 내 파일은 원격과 같음': [{ base: { 'notes.md': lines(1) }, local: [{ 'notes.md': lines('local') }], remote: { 'notes.md': null, 'docs.md': lines(1) }, work: { 'docs.md': lines(1) } }, 'ok'],
  'origin/main 이라는 추적 파일': [{ base: { 'origin/main': 'x' }, local: [{ l: 'local' }], remote: { r: 'theirs' }, work: { u: 'mine' } }, 'ok'],
  'origin/main 이라는 추적하지 않는 폴더': [{ remote: { r: 'theirs' }, work: { 'origin/main/u': 'mine' } }, 'ok'],
  '무시 대상 파일은 겹쳐도 막지 않음': [{ base: { '.gitignore': 'ig' }, remote: { ig: 'theirs' }, work: { ig: 'mine', u: 'mine' } }, 'ok'],
  '이름 변경 감지: 원격이 폴더 이름을 바꾸고 그 자리를 무시': [{ base: dirOf('old'), local: [{ 'old/f': 'local' }, { 'old/f': null }], remote: { old: null, ...dirOf('new'), '.gitignore': 'new/f' }, work: { 'new/f': 'mine' } }, 'conflict'],
  '이름 변경 감지: 로컬 커밋이 폴더 이름을 바꾸고 원격이 옛 폴더에 더함': [{ base: dirOf('old'), local: [{ old: null, ...dirOf('new') }], remote: { 'old/f': 'theirs', '.gitignore': 'new/f' }, work: { 'new/f': 'mine' } }, 'conflict'],
  '충돌할 때 git 이 만드는 이름 p~HEAD': [{ local: [{ 'p/x': 'local' }], remote: { p: 'theirs', '.gitignore': 'p~*' }, work: { 'p~HEAD': 'mine' } }, 'conflict'],
  '추적하던 폴더를 바꾼 링크, 너머의 파일이 받아올 내용과 같음': [{ base: { 'd/x': 'base' }, remote: { 'd/x': 'same' }, work: { '../ext/x': 'same', d: { symlink: '../ext' } } }, ['d']],
  '파일을 링크로 바꾼 변경이 받아올 내용과 같음': [{ base: { x: 'base' }, remote: { x: { symlink: 'a.txt' } }, work: { x: { symlink: 'a.txt' } } }, 'ok'],
  '파일을 링크로 바꾼 변경이 받아올 내용에 없음': [{ base: { x: 'base' }, remote: { r: 'theirs' }, work: { x: { symlink: 'a.txt' } } }, ['x']],
  'core.symlinks=false 에서 checkout 한 그대로인 링크 파일': [{ config: { 'core.symlinks': 'false' }, remote: { x: { symlink: 'a.txt' } }, work: { x: { text: 'a.txt' } } }, 'ok'],
};

function keepsFiles(t, { rule, config = {}, base = {}, local = [], embedded, nested = embedded, bare, remote = {}, sparse, work = {} }, want) {
  const w = world(t);
  const git = (...args) => w.git(w.repo, ...args);
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  let oid = '';
  const write = (dir, files) => {
    for (const [rel, value] of Object.entries(files)) {
      const at = path.join(dir, rel);
      rmSync(at, { recursive: true, force: true });
      if (value === null || value.submodule) continue;
      mkdirSync(path.dirname(at), { recursive: true });
      if (value.symlink) symlinkSync(value.symlink, at);
      else {
        writeFileSync(at, value.text ?? (typeof value === 'string' ? `${value}\n` : ''));
        if (value.size) truncateSync(at, value.size);
        chmodSync(at, value.mode ?? 0o644);
      }
    }
  };
  const commit = (dir, files) => {
    write(dir, files);
    w.git(dir, 'add', '-Af');
    for (const [rel, value] of Object.entries(files)) {
      if (value?.submodule) w.git(dir, 'update-index', '--add', '--cacheinfo', `160000,${value.submodule === 'same' ? oid : value.submodule},${rel}`);
    }
    w.git(dir, 'commit', '-q', '--allow-empty', '-m', 'c');
  };
  const nest = () => {
    const dir = path.join(w.repo, nested);
    mkdirSync(dir, { recursive: true });
    w.git(dir, 'init', '-q', '-b', 'main', ...(bare ? ['--bare'] : []));
    if (bare) return;
    commit(dir, { own: 'mine' });
    oid = w.git(dir, 'rev-parse', 'HEAD');
  };
  if (embedded) nest();
  commit(w.repo, { ...(rule && { '.gitignore': rule }), ...base });
  git('push', '-q', 'origin', 'main');
  w.git(w.other, 'pull', '-q');
  for (const files of local) commit(w.repo, files);
  if (nested && !embedded) nest();
  commit(w.other, { ...(rule && { '.gitignore': '# 없음' }), ...remote });
  w.git(w.other, 'push', '-q', 'origin', 'main');
  for (const [key, value] of Object.entries(config)) git('config', key, value);
  if (sparse) git('sparse-checkout', 'set', ...sparse);
  write(w.repo, { ...(rule && { '.gitignore': '# 없음' }), ...work });

  /** 파일의 권한과 내용. 폴더는 안의 파일을 모두 담는다. */
  const read = (rel) => {
    const at = path.join(w.repo, rel);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return readdirSync(at).flatMap((name) => read(`${rel}/${name}`));
    if (!stat || stat.isSymbolicLink()) return [[rel, stat ? readlinkSync(at) : null]];
    return [[rel, stat.mode, stat.size, stat.mode & 0o400 && stat.size < 2 ** 20 ? readFileSync(at, 'latin1') : null]];
  };
  const status = spawnSync('git', ['status', '--porcelain=v2', '-z', '--no-renames', '-uall'], { cwd: w.repo, env: w.env, encoding: 'utf8' });
  // 서브모듈 자리가 링크면 보안 수정이 든 git(2.45.1 등)은 git status 부터 거부한다. 그때는 이유를 알리고 멈춘다.
  const refused = /not to be a symbolic link/.test(status.stderr);
  assert.ok(refused || status.status === 0, status.stderr);
  const listed = refused ? Object.keys(work) : status.stdout.split('\0').filter(Boolean)
    .map((row) => (row.startsWith('? ') ? row.slice(2).replace(/\/$/, '') : row.split(' ').slice(8).join(' ')));
  assert.ok(listed.length, '실행 전 git status 에 나온 파일이 있어야 한다');
  const state = () => [git('rev-parse', 'HEAD'), git('ls-files', '-s')];
  const [files, was] = [[...new Set([...listed, ...(nested ? [nested] : [])])].flatMap(read), state()];
  const r = syncBaseCheckout({ root: w.repo, base: 'main' });
  assert.deepEqual(files.flatMap(([rel]) => read(rel)), files, JSON.stringify(r));
  assert.deepEqual([r.ok ? 'ok' : r.skipped, r.dirtyPaths], Array.isArray(want) && !refused ? ['dirty', want] : [refused ? 'error' : want, undefined], JSON.stringify(r));
  if (r.ok) assert.deepEqual([git('rev-list', '--count', 'HEAD..origin/main'), git('diff', '--cached', '--name-status')], ['0', '']);
  else assert.deepEqual(state(), was);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(existsSync(path.join(w.repo, '.git', 'index.lock')), false);
}

for (const [name, [state, want]] of Object.entries(KEEPS)) test(`sync-base #632: ${name}`, (t) => keepsFiles(t, state, want));

test('sync-base #632: 이름에 공백·한글·따옴표가 있어도 받아올 내용과 같으면 최신화하고, 다르면 그 이름으로 막는다', (t) => {
  const names = ['a b.txt', '전후 비교.txt', 'q"uote\'s', 'back\\slash', 'tab\tname', 'line\nname', ' lead', 'trail ', ':colon', '*', '[a]', '!x', '#x']
    .flatMap((name) => [name, `.issue/7/evidence/${name}`]).sort();
  for (const tracked of [false, true]) {
    const w = world(t);
    const put = (dir, text) => {
      mkdirSync(path.join(dir, '.issue/7/evidence'), { recursive: true });
      for (const name of names) writeFileSync(path.join(dir, name), `${text}\n`);
    };
    if (tracked) {
      put(w.repo, 'base');
      w.git(w.repo, 'add', '-A');
      w.git(w.repo, 'commit', '-qm', 'names');
      w.git(w.repo, 'push', '-q', 'origin', 'main');
      w.git(w.other, 'pull', '-q');
    }
    put(w.other, 'same');
    w.git(w.other, 'add', '-A');
    w.git(w.other, 'commit', '-qm', 'same');
    w.git(w.other, 'push', '-q', 'origin', 'main');
    put(w.repo, 'mine');
    const r = w.cli('sync-base');
    assert.deepEqual([r.json.skipped, r.json.dirtyPaths?.sort()], ['dirty', names], r.stderr);
    put(w.repo, 'same');
    const again = w.cli('sync-base');
    assert.deepEqual([again.json.ok, again.json.discarded.sort(), again.json.kept], [true, names, undefined], again.stderr);
    assert.equal(w.git(w.repo, 'status', '--porcelain'), '');
  }
});

test('sync-base #632: 이름이 UTF-8 이 아닌 파일도 지키고, 겹치면 내용으로 가린다', (t) => {
  if (process.platform !== 'linux') return t.skip('이 파일 시스템은 UTF-8 이 아닌 이름을 만들지 못할 수 있다');
  const w = world(t);
  const at = (dir, last) => Buffer.concat([Buffer.from(`${dir}/a`), Buffer.from([last])]);
  writeFileSync(at(w.other, 0xff), 'theirs\n');
  w.git(w.other, 'add', '-A');
  w.git(w.other, 'commit', '-qm', 'raw');
  w.git(w.other, 'push', '-q', 'origin', 'main');
  // 문자열로 바꾸면 둘 다 a\ufffd 라 같은 이름으로 보인다.
  writeFileSync(at(w.repo, 0xfe), 'mine\n');
  writeFileSync(at(w.repo, 0xff), 'mine\n');
  assert.equal(w.cli('sync-base').json.skipped, 'dirty');
  assert.equal(readFileSync(at(w.repo, 0xff), 'utf8'), 'mine\n');
  writeFileSync(at(w.repo, 0xff), 'theirs\n');
  assert.equal(w.cli('sync-base').json.ok, true);
  assert.equal(readFileSync(at(w.repo, 0xfe), 'utf8'), 'mine\n');
});

test('sync-base #632: 받아올 내용과 같은 파일은 다시 쓰지 않는다', (t) => {
  const { r, repo } = diverged(t, ({ repo: at, mine }) => {
    mine('a.txt', 'merged\n');
    linkSync(path.join(at, 'a.txt'), path.join(at, '..', 'a.link'));
  });
  assert.deepEqual([r.json.ok, r.json.discarded], [true, ['a.txt']], r.stderr);
  assert.equal(lstatSync(path.join(repo, 'a.txt')).ino, lstatSync(path.join(repo, '..', 'a.link')).ino);
});

test('sync-base #632: 다른 git 이 index lock 을 쥐고 있으면 바꾸지 않고, 그 lock 도 지우지 않는다', (t) => {
  const { r, repo, before, snapshot } = diverged(t, ({ repo: at, mine }) => {
    mine('a.txt', 'merged\n');
    writeFileSync(path.join(at, '.git', 'index.lock'), '');
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.match(r.json.reason, /index\.lock/);
  assert.ok(existsSync(path.join(repo, '.git', 'index.lock')));
  rmSync(path.join(repo, '.git', 'index.lock'));
  assert.deepEqual(snapshot(), before);
});

test('sync-base #632: git status 에 숨긴 수정이 막아도 되돌리는 과정에서 덮지 않는다', (t) => {
  const { r, repo, before, snapshot } = diverged(t, ({ repo: at, git, mine }) => {
    git(at, 'update-index', '--assume-unchanged', 'b.txt');
    mine('b.txt', 'hidden\n');
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.equal(readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'hidden\n');
  assert.deepEqual(snapshot(), before);
});

test('sync-base #632: 옮기지 못하면 무시 대상 파일도 그대로이고, 이미 덮은 뒤면 되돌리지 못했다고 알린다', (t) => {
  for (const [block, text, unrestored] of [[refuseMain, 'ignored\n', undefined], [(repo) => failOn(repo, 'sub/new.txt'), null, ['sub/new.txt']]]) {
    const { r, repo } = diverged(t, ({ repo: at, mine }) => {
      writeFileSync(path.join(at, '.git', 'info', 'exclude'), 'sub/\n');
      mkdirSync(path.join(at, 'sub'));
      mine('sub/new.txt', 'ignored\n');
      block(at);
    });
    const file = path.join(repo, 'sub/new.txt');
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored, r.json.unrestored], [false, 'error', !unrestored, unrestored], r.stderr);
    assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : null, text);
  }
});

test('sync-base #632: 커밋을 다시 얹는 사이 main 에 올라온 커밋을 덮지 않는다', (t) => {
  const { r, repo, git, before, snapshot } = diverged(t, ({ repo: at, git: g, mine }) => {
    mine('mine.txt', 'local\n');
    g(at, 'add', 'mine.txt');
    g(at, 'commit', '-qm', 'local');
    mine('a.txt', 'merged\n');
    writeFileSync(path.join(at, '.git', 'hooks', 'pre-rebase'),
      '#!/bin/sh\ngit update-ref refs/heads/main "$(git commit-tree -p refs/heads/main -m meanwhile "refs/heads/main^{tree}")"\n', { mode: 0o755 });
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.equal(git(repo, 'log', '--format=%s', 'origin/main..HEAD'), 'meanwhile\nlocal');
  assert.deepEqual({ ...snapshot(), head: before.head }, before);
});

/** 로컬 커밋을 하나 두고, 살핀 뒤 옮기기 전에 도는 pre-rebase 훅에서 command 를 실행한다. */
const meanwhile = (command, more = () => {}) => (w) => {
  w.mine('mine.txt', 'local\n');
  w.git(w.repo, 'add', 'mine.txt');
  w.git(w.repo, 'commit', '-qm', 'local');
  writeFileSync(path.join(w.repo, '.git', 'hooks', 'pre-rebase'), `#!/bin/sh\n${command}\n`, { mode: 0o755 });
  more(w);
};

test('sync-base #632: 실행하는 사이 사용자가 stage 하거나 브랜치를 바꾸면 그 파일을 지우지 않고 멈춘다', (t) => {
  {
    const { r, repo, git } = diverged(t, meanwhile('git add -N work.txt', ({ mine }) => mine('work.txt', 'mine\n')));
    assert.deepEqual([r.json.ok, readFileSync(path.join(repo, 'work.txt'), 'utf8'), git(repo, 'status', '--porcelain')], [true, 'mine\n', 'A work.txt'], r.stderr);
  }
  for (const [command, status] of [['git add work.txt', 'A  work.txt'], ['echo edited > b.txt; git add b.txt', 'M  b.txt\n?? work.txt'], ['git switch -qc other', '?? work.txt']]) {
    const { r, repo, git, before } = diverged(t, meanwhile(command, ({ mine }) => mine('work.txt', 'mine\n')));
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.unrestored], [false, 'error', undefined], `${command}: ${r.stderr}`);
    assert.equal(readFileSync(path.join(repo, 'work.txt'), 'utf8'), 'mine\n', command);
    assert.deepEqual([git(repo, 'rev-parse', 'main'), git(repo, 'status', '--porcelain', '-uall')], [before.head, status], command);
  }
  {
    // ignore=all 인 서브모듈의 stage 는 git status 에 나오지 않는다.
    const { r, repo, git } = diverged(t, meanwhile(`git update-index --cacheinfo 160000,${'2'.repeat(40)},n`, ({ repo: at, git: g }) => {
      g(at, 'config', 'submodule.n.ignore', 'all');
      g(at, 'config', '-f', '.gitmodules', 'submodule.n.path', 'n');
      mkdirSync(path.join(at, 'n'));
      g(at, 'update-index', '--add', '--cacheinfo', `160000,${OTHER},n`);
      g(at, 'add', '.gitmodules');
      g(at, 'commit', '-qm', 'submodule');
    }));
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.reason], [false, 'error', 'stage 된 변경이 있다: n'], r.stderr);
    assert.match(git(repo, 'ls-files', '-s', 'n'), /^160000 2{40} /);
  }
  // `git switch -c` 는 index lock 을 잡지 않아 옮기는 도중에도 끝난다.
  const { r, repo, git, before } = diverged(t, ({ repo: at }) => writeFileSync(path.join(at, '.git', 'hooks', 'reference-transaction'),
    '#!/bin/sh\n[ "$1" = aborted ] && git switch -qc other\nexit 0\n', { mode: 0o755 }));
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.deepEqual([git(repo, 'branch', '--show-current'), git(repo, 'rev-parse', 'main'), git(repo, 'status', '--porcelain', '-uall')], ['other', before.head, '']);
});

test('sync-base #632: 되돌릴 때 그사이 사용자가 고치거나 만든 파일을 덮거나 지우지 않는다', (t) => {
  const text = (repo) => ['a.txt', 'b.txt', 'link.txt', 'sub/new.txt', 'sub/mine.txt'].map((file) => {
    const at = path.join(repo, file);
    return existsSync(at) ? readFileSync(at, 'utf8') : null;
  });
  {
    // 확인한 뒤 옮기기 직전에 저장했다. git 은 아무것도 쓰지 않고 거부한다. 무시 대상인 sub/new.txt 의 내용은 받아올 파일의 앞부분과 같다.
    const { r, repo } = diverged(t, ({ repo: at, mine }) => {
      writeFileSync(path.join(at, '.git', 'info', 'exclude'), 'sub/\n');
      mkdirSync(path.join(at, 'sub'));
      mine('sub/new.txt', 'mer');
      writeFileSync(path.join(at, '.git', 'hooks', 'reference-transaction'), '#!/bin/sh\n[ "$1" = prepared ] && grep -q refs/heads/main && echo mine > b.txt\nexit 0\n', { mode: 0o755 });
    });
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.unrestored], [false, 'error', ['b.txt']], r.stderr);
    assert.deepEqual(text(repo), ['base\n', 'mine\n', null, 'mer', null]);
  }
  {
    // git 이 b.txt 와 link.txt 까지 쓴 뒤 sub/new.txt 에서 막히기 전에 저장했다.
    const { r, repo } = diverged(t, ({ repo: at }) => failOn(at, 'sub/new.txt', 'echo mine > b.txt; mkdir -p sub; echo mine > sub/mine.txt'));
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.unrestored], [false, 'error', ['b.txt', 'sub/mine.txt']], r.stderr);
    assert.deepEqual(text(repo), ['base\n', 'mine\n', null, null, 'mine\n']);
  }
});

test('sync-base #632: 쓰다 만 파일, 종류가 바뀐 파일, 필터가 실패한 파일 뒤에 있는 파일도 되돌린다', (t) => {
  // b.txt 는 옛 내용도 checkout 하지 못한다. a.txt 는 공간이 모자랄 때처럼 쓰다 만 상태로 만든다.
  const { r, before, snapshot, repo } = diverged(t, ({ repo: at, other, git }) => {
    const push = (files, submodule) => {
      for (const [file, value] of Object.entries(files)) {
        rmSync(path.join(other, file), { recursive: true, force: true });
        if (value === null) continue;
        mkdirSync(path.dirname(path.join(other, file)), { recursive: true });
        writeFileSync(path.join(other, file), value);
      }
      git(other, 'add', '-A');
      if (submodule) git(other, 'update-index', '--add', '--cacheinfo', `160000,${OTHER},${submodule}`);
      git(other, 'commit', '-qm', 'more');
      git(other, 'push', '-q', 'origin', 'main');
    };
    push({ aa: 'aa\n', 'ad/x': 'x\n', ax: 'x\n', 'z.txt': 'z\n' });
    git(at, 'pull', '-q');
    push({ '.gitattributes': 'ax text eol=crlf\n', 'a.txt': 'again\n', 'a/new/x': 'x\n', aa: null, ad: 'file\n', ax: 'again\n', 'b.txt': 'again\n', 'z.txt': null }, 'aa');
    failOn(at, 'b.txt', '[ -e .git/once ] || printf ag > a.txt; : > .git/once');
    git(at, 'update-index', '--skip-worktree', 'ax', 'b.txt');
  });
  assert.equal(readFileSync(path.join(repo, 'ax'), 'utf8'), 'x\n');
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.unrestored], [false, 'error', ['b.txt']], r.stderr);
  assert.deepEqual([before.status, snapshot().status, existsSync(path.join(repo, 'a')), existsSync(path.join(repo, 'b.txt'))], ['', '', false, false]);
});

test('sync-base #632: 브랜치를 옮긴 뒤에는 index 를 제자리에 놓는 일만 남는다', (t) => {
  // 그 사이에 강제로 끝나면 받아온 커밋을 되돌리는 변경이 stage 된 채 남으므로, git 을 더 부르지 않는다.
  const { r, tmp } = diverged(t, ({ repo: at, bin, tmp: dir }) => {
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nPATH='${process.env.PATH}'\necho "$1 $2" >> '${dir}/calls'\nexec git "$@"\n`, { mode: 0o755 });
    writeFileSync(path.join(at, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\n[ "$1" = committed ] && grep -q refs/heads/main && echo moved >> '${dir}/calls'\nexit 0\n`, { mode: 0o755 });
  });
  assert.equal(r.json.ok, true, r.stderr);
  const calls = readFileSync(path.join(tmp, 'calls'), 'utf8').trim().split('\n');
  assert.doesNotMatch(calls.slice(calls.lastIndexOf('moved')).join('\n'), /^update-index/m);
});

test('sync-base #632: 추적하는 파일을 아무도 건드리지 않았으면 옛 트리나 전에 죽은 git 의 lock 때문에 멈추지 않는다', (t) => {
  const { r, repo, git } = diverged(t, ({ repo: at, env, git: g }) => {
    // 옛 git 이 쓰던 100664 모드의 파일. index 에는 100644 로만 적혀 트리의 oid 가 달라진다.
    const tree = (rows) => spawnSync('git', ['mktree'], { cwd: at, env, input: rows, encoding: 'utf8' }).stdout.trim();
    const blob = g(at, 'rev-parse', 'HEAD:a.txt');
    const root = tree(`${g(at, 'ls-tree', 'HEAD')}\n040000 tree ${tree(`100664 blob ${blob}\tf\n`)}\told\n`);
    g(at, 'reset', '-q', '--hard', g(at, 'commit-tree', '-p', 'HEAD', '-m', 'old', root));
    g(at, 'update-index', '--force-remove', 'old/f');
    g(at, 'update-index', '--add', '--cacheinfo', `100644,${blob},old/f`);
    assert.notEqual(g(at, 'write-tree'), root);
    writeFileSync(path.join(at, '.git', 'index.lock.lock'), '');
  });
  assert.equal(r.json.ok, true, r.stderr);
  assert.deepEqual([git(repo, 'rev-list', '--count', 'HEAD..origin/main'), git(repo, 'status', '--porcelain')], ['0', '']);
});

test('sync-base #632: 브랜치까지 옮긴 뒤 index 를 제자리에 놓지 못하면 브랜치와 파일을 모두 되돌린다', (t) => {
  const { r, before, snapshot } = diverged(t, ({ repo: at, mine }) => {
    mine('a.txt', 'merged\n');
    writeFileSync(path.join(at, '.git', 'hooks', 'reference-transaction'), '#!/bin/sh\n[ "$1" = committed ] && grep -q refs/heads/main && rm -f .git/index.lock\nexit 0\n', { mode: 0o755 });
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.deepEqual(snapshot(), before);
});

test('sync-base #632: merge driver 가 작업 트리의 파일(%P)과 stdout 에 무엇을 쓰든 결과와 파일이 그대로다', (t) => {
  const [mine, theirs, merged] = [[1, 'local'], ['theirs', 9], ['theirs', 'local']].map(([first, last]) => lines(first).text.replace('9', last));
  const copies = 'echo 합치는 중; git merge-file -q %A %O %B; code=$?; cat %A > %P; exit $code';
  const block = (w) => w.mine('link.txt', 'mine\n');
  const rename = ({ other, git }) => {
    git(other, 'mv', 'lock', "new 'lock'");
    git(other, 'commit', '-qm', 'rename');
    git(other, 'push', '-q', 'origin', 'main');
  };
  const cases = [
    ['ok', copies, () => {}, { lock: merged }],
    ['ok', copies, (w) => w.mine('lock', theirs), { lock: theirs }], // 실행 전 git status 에 나온 파일
    ['dirty', copies, block, { lock: mine }],
    ['conflict', copies, (w) => { w.mine('b.txt', 'local\n'); w.git(w.repo, 'commit', '-qm', 'b', 'b.txt'); }, { lock: mine }],
    ['conflict', "echo '<<<<<<<' > %P; exit 1", () => {}, { lock: mine }],
    ['conflict', "echo '<<<<<<<' > %P; exit 1", (w) => w.mine('lock', theirs), { lock: theirs }],
    ['ok', 'git merge-file -q %A %O %B && cat %A > %P && echo 더 >> %P', () => {}, { lock: merged }],
    ['dirty', 'git merge-file -q %A %O %B && cp %A left && chmod 600 left && mv left ./%P', block, { lock: mine }],
    ['dirty', copies, (w) => { rename(w); block(w); }, { lock: mine, "new 'lock'": null }],
    ['dirty', copies, (w) => { rename(w); block(w); w.mine("new 'lock'", theirs); }, { lock: mine, "new 'lock'": theirs }],
    ['ok', 'echo saved > notes; git merge-file -q %A %O %B', () => {}, { lock: merged, notes: 'saved\n' }], // driver 가 도는 사이 사용자가 저장한 파일
  ];
  for (const [want, driver, more, files] of [...cases, ['dirty', copies, block, { '-lock': mine }]]) {
    const { r, repo, before, snapshot, git } = diverged(t, (w) => {
      const { repo: at, other, git: g } = w;
      g(at, 'config', 'merge.lock.driver', driver);
      writeFileSync(path.join(at, '.git', 'info', 'attributes'), '*lock* merge=lock\n');
      for (const file of ['lock', '-lock', 'notes']) w.mine(file, lines(1).text);
      g(at, 'add', '-A');
      g(at, 'commit', '-qm', 'files');
      g(other, 'pull', '-q', '--no-rebase', '--no-edit', at, 'main');
      for (const file of ['lock', '-lock']) writeFileSync(path.join(other, file), theirs);
      g(other, 'commit', '-qam', 'lock');
      g(other, 'push', '-q', 'origin', 'main');
      for (const file of ['lock', '-lock', 'notes']) w.mine(file, mine);
      g(at, 'commit', '-qam', 'local');
      more(w);
    });
    const label = `${want}: ${driver} ${more}`;
    assert.deepEqual([r.json.ok ? 'ok' : r.json.skipped, r.json.unrestored], [want, undefined], `${label}\n${r.stderr}`);
    assert.deepEqual(Object.keys(files).map((file) => {
      const at = path.join(repo, file);
      return existsSync(at) ? [readFileSync(at, 'utf8'), statSync(at).mode & 0o777] : [null];
    }), Object.values(files).map((text) => (text === null ? [null] : [text, statSync(path.join(repo, 'notes')).mode & 0o777])), label);
    if (r.json.ok) assert.equal(git(repo, 'show', 'HEAD:lock'), merged.trim(), label);
    else assert.deepEqual(snapshot(), before, label);
  }
});

test('sync-base #632: --attr-source 를 받은 merge-tree 가 죽는 git(2.41, 2.42)에서도 합치고, 합치는 방식을 알 수 없으면 알린다', (t) => {
  const last = (first, text) => lines(first).text.replace('9', text);
  // shared 는 함께 쓰던 속성, incoming 과 added 는 받아올 커밋과 로컬 커밋이 더한 속성, theirsAt 과 mineAt 은 그 커밋이 바꾼 파일 이름이다.
  for (const { want, shared = '', incoming = '', added = '', mine = lines('mine').text, merged, theirsAt, mineAt } of [
    { want: 'ok', mine: last(1, 'mine'), merged: last('theirs', 'mine') },
    { want: 'ok', shared: 'lines merge=union\n', merged: lines('theirs\nmine').text },
    { want: 'ok', incoming: '*.bin binary\n', mine: last(1, 'mine'), merged: last('theirs', 'mine') },
    { want: 'ok', added: '*.bin binary\n', mine: last(1, 'mine'), merged: last('theirs', 'mine') },
    { want: 'conflict' },
    { want: 'error', incoming: 'lines merge=union\n' },
    { want: 'error', incoming: 'moved merge=union\n', theirsAt: 'moved' },
    { want: 'error', incoming: 'moved merge=union\n', mineAt: 'moved' },
  ]) {
    const { r, before, snapshot, git, repo } = diverged(t, ({ repo: at, other, bin, git: g }) => {
      const put = (dir, text, rules, file = 'lines') => {
        rmSync(path.join(dir, 'lines'), { force: true });
        writeFileSync(path.join(dir, file), text);
        writeFileSync(path.join(dir, '.gitattributes'), rules);
        g(dir, 'add', '-A');
        g(dir, 'commit', '-qm', 'lines');
      };
      put(at, lines(1).text, shared);
      g(other, 'pull', '-q', '--no-rebase', '--no-edit', at, 'main');
      put(other, lines('theirs').text, shared + incoming, theirsAt);
      g(other, 'push', '-q', 'origin', 'main');
      put(at, mine, shared + added, mineAt);
      writeFileSync(path.join(bin, 'git'), `#!/bin/sh
PATH='${process.env.PATH}'
case " $*" in
  ' --version') echo 'git version 2.42.4'; exit ;;
  *' --attr-source='*' merge-tree '*) kill -SEGV $$ ;;
esac
exec git "$@"
`, { mode: 0o755 });
    });
    const label = `${want} ${shared}/${incoming}/${added} ${theirsAt} ${mineAt}: ${r.stderr}`;
    assert.equal(r.json.ok ? 'ok' : r.json.skipped, want, label);
    if (r.json.ok) assert.equal(`${git(repo, 'show', 'HEAD:lines')}\n`, merged, label);
    else assert.deepEqual(snapshot(), before, label);
    if (want === 'error') assert.match(r.json.reason, /git 을 2\.43 이상으로/, label);
  }
});

test('sync-base #632: 멈춰 있던 다른 브랜치의 rebase 와 다른 브랜치의 위치를 건드리지 않는다', (t) => {
  const w = world(t);
  const git = (...args) => w.git(w.repo, ...args);
  const commit = (file, text) => {
    writeFileSync(path.join(w.repo, file), text);
    git('add', '-A');
    git('commit', '-qm', text);
  };
  git('switch', '-qc', 'topic');
  commit('c', 'topic');
  git('switch', '-qc', 'onto', 'main');
  commit('c', 'onto');
  assert.equal(spawnSync('git', ['rebase', 'onto', 'topic'], { cwd: w.repo, env: w.env }).status, 1);
  git('checkout', '-qf', 'main');
  commit('l1', 'local 1');
  git('branch', 'side');
  commit('l2', 'local 2');
  git('config', 'rebase.updateRefs', 'true');
  const refs = () => ['topic', 'onto', 'side'].map((name) => git('rev-parse', name));
  const before = refs();
  w.advance();
  assert.equal(w.cli('sync-base').json.ok, true);
  assert.equal(git('rev-list', '--count', 'origin/main..HEAD'), '2');
  assert.ok(existsSync(path.join(w.repo, '.git', 'rebase-merge', 'head-name')));
  assert.deepEqual(refs(), before);
});

test('sync-base #632: 원격이 서브모듈이 든 폴더를 파일로 바꾸면 전처럼 최신화하고, 덮은 뒤에 막히면 서브모듈을 되돌리지 못했다고 알린다', (t) => {
  for (const [sub, file, fail, left] of [['d/sub', 'd', false], ['d/sub', 'd', true, 'd/sub/.git'], ['sub', 'sub', true, 'sub/.git'], ['sub', 'sub', true, 'sub/mine.c']]) {
    const w = world(t);
    const lib = path.join(w.tmp, 'lib');
    mkdirSync(lib);
    w.git(lib, 'init', '-q', '-b', 'main');
    w.git(lib, 'commit', '-q', '--allow-empty', '-m', 'lib');
    w.git(w.repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, sub);
    w.git(w.repo, 'commit', '-qm', 'submodule');
    w.git(w.repo, 'push', '-q', 'origin', 'main');
    w.git(w.other, 'pull', '-q');
    w.git(w.other, 'rm', '-q', sub);
    rmSync(path.join(w.other, file), { recursive: true, force: true });
    writeFileSync(path.join(w.other, file), 'theirs\n');
    writeFileSync(path.join(w.other, 'z'), 'theirs\n');
    w.git(w.other, 'add', '-A');
    w.git(w.other, 'commit', '-qm', 'file');
    w.git(w.other, 'push', '-q', 'origin', 'main');
    if (fail) failOn(w.repo, 'z');
    w.git(w.repo, 'config', `submodule.${sub}.ignore`, 'all');
    assert.ok(existsSync(path.join(w.repo, sub, '.git')));
    if (left === 'sub/mine.c') {
      // 받지 않은 서브모듈의 폴더에 넣어 둔 파일. git status 에는 나오지 않는다.
      rmSync(path.join(w.repo, sub, '.git'));
      writeFileSync(path.join(w.repo, left), 'mine\n');
    }
    const r = w.cli('sync-base');
    assert.deepEqual([r.json.ok, r.json.unrestored], fail ? [false, [left]] : [true, undefined], r.stderr);
    if (fail) assert.deepEqual([w.git(w.repo, 'status', '--porcelain'), readdirSync(path.join(w.repo, sub))], ['', []]);
    else assert.equal(readFileSync(path.join(w.repo, file), 'utf8'), 'theirs\n');
  }
});

test('sync-base #632: 서브모듈 안의 수정은 git 이 그 폴더를 없앨 때만 막고, 남긴 파일로 세지 않는다', (t) => {
  const cases = {
    '원격은 다른 파일만 바꿈': [() => {}, null],
    '원격이 그 서브모듈을 올림': [({ tmp, other, git }) => {
      git(other, 'update-index', '--add', '--cacheinfo', `160000,${git(path.join(tmp, 'lib'), 'rev-parse', 'HEAD')},lib`);
      git(other, 'commit', '-qm', 'link');
      git(other, 'push', '-q', 'origin', 'main');
    }, null],
    '원격이 그 서브모듈을 지움': [({ other, git }) => { git(other, 'rm', '-q', 'lib'); git(other, 'commit', '-qm', 'rm'); git(other, 'push', '-q', 'origin', 'main'); }, null],
    '원격이 그 자리에 파일을 둠': [({ other, git }) => {
      git(other, 'rm', '-q', 'lib');
      writeFileSync(path.join(other, 'lib'), 'file\n');
      git(other, 'add', '-A');
      git(other, 'commit', '-qm', 'file');
      git(other, 'push', '-q', 'origin', 'main');
    }, ['lib']],
  };
  // ignore=all 이면 git status 에는 나오지 않지만 안의 수정은 똑같이 지킨다.
  for (const [name, [remote, blocked]] of Object.entries(cases)) for (const ignore of ['none', 'all']) {
    const { r, repo } = diverged(t, (w) => {
      const { tmp, repo: at, other, git: g } = w;
      const lib = path.join(tmp, 'lib');
      mkdirSync(lib);
      g(lib, 'init', '-q', '-b', 'main');
      for (const message of ['old', 'new']) g(lib, 'commit', '-q', '--allow-empty', '-m', message);
      g(at, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'lib');
      g(path.join(at, 'lib'), 'checkout', '-q', 'HEAD^');
      g(at, 'add', 'lib');
      g(at, 'commit', '-qm', 'submodule');
      g(other, 'pull', '-q', '--no-rebase', '--no-edit', at, 'main');
      g(other, 'push', '-q', 'origin', 'main');
      remote(w);
      g(at, 'config', 'submodule.lib.ignore', ignore);
      writeFileSync(path.join(at, 'lib', 'mine.c'), 'mine\n');
    });
    assert.deepEqual([r.json.ok, r.json.dirtyPaths, r.json.kept], [!blocked, blocked ?? undefined, undefined], `${name}, ignore=${ignore}: ${r.stderr}`);
    assert.equal(readFileSync(path.join(repo, 'lib', 'mine.c'), 'utf8'), 'mine\n', name);
  }
});

test('sync-base #632: 양쪽이 올린 서브모듈도 앞뒤 관계면 최신화하고, 물려받은 GIT_DIR 에 흔들리지 않는다', (t) => {
  // [로컬이 차례로 올린 커밋, 원격이 올린 커밋, 서브모듈 폴더를 비웠는지]. 번호는 서브모듈 커밋의 순서다.
  for (const [ours, theirs, deinit] of [[[3], 2, false], [[2, 3], 3, false], [[3], 2, true]]) {
    const w = world(t);
    const lib = path.join(w.tmp, 'lib');
    mkdirSync(lib);
    w.git(lib, 'init', '-q', '-b', 'main');
    const oids = [0, 1, 2, 3].map((n) => {
      w.git(lib, 'commit', '-q', '--allow-empty', '-m', String(n));
      return w.git(lib, 'rev-parse', 'HEAD');
    });
    const bump = (dir, n) => {
      w.git(path.join(dir, '하위'), 'checkout', '-q', oids[n]);
      w.git(dir, 'commit', '-qam', `bump ${n}`);
    };
    w.git(w.repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, '하위');
    bump(w.repo, 1);
    w.git(w.repo, 'push', '-q', 'origin', 'main');
    w.git(w.other, 'pull', '-q');
    w.git(w.other, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
    bump(w.other, theirs);
    w.git(w.other, 'push', '-q', 'origin', 'main');
    for (const n of ours) bump(w.repo, n);
    if (deinit) w.git(w.repo, 'submodule', '--quiet', 'deinit', '-f', '하위');
    const r = spawnSync(process.execPath, [SCRIPT, 'sync-base'], { cwd: w.repo, env: { ...w.env, GIT_DIR: path.join(w.repo, '.git') }, encoding: 'utf8' });
    const label = `${ours}/${theirs}/${deinit}: ${r.stdout}`;
    assert.equal(JSON.parse(r.stdout).ok, true, label);
    assert.equal(w.git(w.repo, 'rev-list', '--count', 'HEAD..origin/main'), '0', label);
    assert.equal(w.git(w.repo, 'rev-parse', 'HEAD:하위'), oids[3], label);
    assert.equal(w.git(w.repo, 'status', '--porcelain'), '', label);
  }
});

/** 다시 얹은 커밋을 사본에서 돌린 `git rebase --fork-point` 의 결과와 비교한다. */
function likeRebase(w, label) {
  const copy = path.join(w.tmp, 'copy');
  cpSync(w.repo, copy, { recursive: true });
  w.git(copy, 'fetch', '-q', 'origin');
  w.git(copy, 'rebase', '-q', '--fork-point', 'origin/main');
  const log = (dir) => w.git(dir, 'log', '--date=raw', '--format=%T%n%an <%ae> %ad%n%B', 'origin/main..HEAD');
  writeFileSync(path.join(w.repo, 'untracked'), 'mine\n');
  const r = w.cli('sync-base');
  assert.equal(r.json.ok, true, `${label}: ${r.stderr}`);
  assert.equal(log(w.repo), log(copy), label);
  assert.equal(w.git(w.repo, 'status', '--porcelain'), '?? untracked', label);
}

test('sync-base #632: 다시 얹은 커밋은 git rebase --fork-point 의 결과와 같다', (t) => {
  const setup = () => {
    const w = world(t);
    const make = (dir) => (message, files, env = {}) => {
      for (const [rel, text] of Object.entries(files)) {
        rmSync(path.join(dir, rel), { recursive: true, force: true });
        if (text === null) continue;
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        writeFileSync(path.join(dir, rel), text);
      }
      w.git(dir, 'add', '-A');
      const r = spawnSync('git', ['commit', '-q', '--allow-empty', '--cleanup=verbatim', '-F', '-'], { cwd: dir, env: { ...w.env, ...env }, input: message, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    return { w, local: make(w.repo), remote: make(w.other) };
  };
  {
    const { w, local, remote } = setup();
    local('base', { notes: lines(1).text, c: 'base\n', log: 'base\n', 'old/1': '1\n'.repeat(9), 'old/2': '2\n'.repeat(9) });
    w.git(w.repo, 'push', '-q', 'origin', 'main');
    w.git(w.other, 'pull', '-q');
    w.git(w.repo, 'config', 'merge.directoryRenames', 'true');
    local('# 제목\n\n본문  \n# 주석처럼 보이는 줄\n\n\n', { notes: lines('local').text }, { GIT_AUTHOR_NAME: 'Jr. 김.', GIT_AUTHOR_EMAIL: 'a@b', GIT_AUTHOR_DATE: '1500000000 -0330' });
    local('처음부터 빈 커밋', {});
    local('원격에 들어 있어 비게 되는 커밋', { c: 'same\n' });
    local('원격이 가져갔다가 되돌린 커밋', { picked: 'x\n' });
    const picked = w.git(w.repo, 'rev-parse', 'HEAD');
    w.git(w.repo, 'switch', '-qc', 'side');
    local('옆 가지', { side: 'x\n' });
    w.git(w.repo, 'switch', '-q', 'main');
    local('이름이 바뀐 폴더에 더함', { 'old/3': '3\n' });
    w.git(w.repo, 'merge', '-q', '--no-edit', 'side');
    local('원격이 더한 속성으로 합쳐짐', { log: 'base\nlocal\n' });
    remote('원격의 빈 커밋', {});
    remote('원격', { notes: null, docs: lines(1).text, c: 'same\n', y: 'y\n', old: null, 'new/1': '1\n'.repeat(9), 'new/2': '2\n'.repeat(9),
      ...(/ 2\.4[12]\./.test(w.git(w.repo, '--version')) ? {} : { '.gitattributes': 'log merge=union\n', log: 'base\ntheirs\n' }) }); // 2.41 과 2.42 는 합치는 방식이 바뀌면 합치지 못한다
    w.git(w.other, 'fetch', '-q', w.repo, 'side');
    w.git(w.other, 'cherry-pick', picked);
    w.git(w.other, 'revert', '--no-edit', 'HEAD');
    w.git(w.other, 'push', '-q', 'origin', 'main');
    likeRebase(w, '이름 변경·빈 커밋·merge·속성');
  }
  {
    const { w, local, remote } = setup();
    remote('버려질 커밋', { old: 'x\n' });
    w.git(w.other, 'push', '-q', 'origin', 'main');
    w.git(w.repo, 'pull', '-q');
    local('로컬', { l: 'x\n' });
    w.git(w.other, 'reset', '-q', '--hard', 'HEAD^');
    remote('다시 쓴 커밋', { new: 'x\n' });
    w.git(w.other, 'push', '-qf', 'origin', 'main');
    likeRebase(w, '원격이 이력을 다시 씀');
  }
  {
    const { w, local } = setup();
    w.git(w.repo, 'checkout', '-q', '--orphan', 'fresh');
    w.git(w.repo, 'rm', '-rfq', '.');
    local('뿌리', { r: 'x\n' });
    local('둘째', { s: 'x\n' });
    w.git(w.repo, 'branch', '-M', 'fresh', 'main');
    likeRebase(w, '공통 조상 없음');
    assert.equal(w.git(w.repo, 'log', '--format=%s', 'origin/main..HEAD'), '둘째\n뿌리');
  }
});

test('sync-base #632: 다시 얹은 커밋에 commit.gpgSign 과 저장소별 신원을 적용하고 UTF-8 이 아닌 글과 메모도 옮긴다', (t) => {
  for (const [sign, header, encoding, who] of [[false, 'CP949', '', '일터'], [true, 'CP949', '', '일터'], [false, 'EUC-KR', 'EUC-KR', 'work'], [true, 'EUC-KR', 'EUC-KR', 'work']]) {
    const { r, repo, git } = diverged(t, ({ tmp, env, repo: at, git: g, mine }) => {
      mine('mine.txt', 'local\n');
      g(at, 'add', 'mine.txt');
      // 작성자와 메시지가 EUC-KR 의 "김" 인 커밋.
      const commit = `tree ${g(at, 'write-tree')}\nparent ${g(at, 'rev-parse', 'HEAD')}\nauthor \xb1\xe8 <a@b> 1500000000 +0900\ncommitter t <t@t> 1500000000 +0900\nencoding ${header}\n\n\xb1\xe8\n`;
      const made = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: at, env, input: Buffer.from(commit, 'latin1'), encoding: 'utf8' });
      assert.equal(made.status, 0, made.stderr);
      g(at, 'update-ref', 'refs/heads/main', made.stdout.trim());
      g(at, 'config', 'notes.rewriteRef', 'refs/notes/commits');
      g(at, '-c', 'user.name=t', '-c', 'user.email=t@t', 'notes', 'add', '-m', '메모');
      if (encoding) g(at, 'config', 'i18n.commitEncoding', encoding);
      writeFileSync(path.join(tmp, 'work.cfg'), `[user]\n\tname = ${who}\n\temail = me@work\n`);
      g(at, 'config', `includeIf.gitdir:${at}/.git.path`, path.join(tmp, 'work.cfg'));
      g(at, 'config', 'commit.gpgSign', String(sign));
      g(at, 'config', 'gpg.program', path.join(tmp, 'gpg.sh'));
      writeFileSync(path.join(tmp, 'gpg.sh'), "#!/bin/sh\ncat > /dev/null\nprintf '\\n[GNUPG:] SIG_CREATED \\n' >&2\necho '-----BEGIN PGP SIGNATURE-----'\n", { mode: 0o755 });
    }, ['GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL']);
    assert.equal(r.json.ok, true, r.stderr);
    assert.equal(git(repo, 'log', '-1', '--encoding=UTF-8', '--date=raw', '--format=%s / %an <%ae> %ad / %cn <%ce> / %e / %N'), `김 / 김 <a@b> 1500000000 +0900 / ${who} <me@work> / ${sign ? '' : encoding} / 메모`);
    const raw = spawnSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: repo, encoding: 'latin1' }).stdout;
    assert.equal(/^gpgsig -----BEGIN PGP/m.test(raw), sign);
    assert.equal(raw.slice(raw.indexOf('\n\n') + 2), sign || !encoding ? Buffer.from('김\n').toString('latin1') : '\xb1\xe8\n');
  }
});

/** 작성자 줄을 그대로 적은 로컬 커밋을 만든다. git commit 으로는 만들 수 없는 것도 된다. */
const authored = (author) => ({ repo, env, git, mine }) => {
  mine('mine.txt', 'local\n');
  git(repo, 'add', 'mine.txt');
  const commit = `tree ${git(repo, 'write-tree')}\nparent ${git(repo, 'rev-parse', 'HEAD')}\nauthor ${author}\ncommitter t <t@t> 1500000000 +0000\n\nlocal\n`;
  const made = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], { cwd: repo, env, input: commit, encoding: 'utf8' });
  git(repo, 'update-ref', 'refs/heads/main', made.stdout.trim());
};

test('sync-base #632: git 이 새로 만들어 주지 않는 작성자 줄도 그대로 옮긴다', (t) => {
  for (const author of ['"따옴표" <a@b> 1500000000 -0000', 't <t@t> 1500000000 +051800']) {
    const { r, repo, git } = diverged(t, authored(author));
    assert.equal(r.json.ok, true, r.stderr);
    assert.match(git(repo, 'cat-file', 'commit', 'HEAD'), new RegExp(`^author ${author.replace('+', '\\+')}$`, 'm'));
    assert.equal(git(repo, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  }
});

test('sync-base #632: 받아올 커밋과 무관한 파일의 속성과 필터는 최신화를 막지 않는다', (t) => {
  const { r, repo, git } = diverged(t, ({ repo: at, git: g, mine }) => {
    // CRLF 로 커밋한 뒤 정규화하지 않고 속성만 더했다. 새로 checkout 하면 곧바로 수정된 것으로 보인다. 시각은 index 보다 앞서게 고정한다.
    writeFileSync(path.join(at, 'run.bat'), 'a\r\nb\r\n');
    utimesSync(path.join(at, 'run.bat'), 1e9, 1e9);
    mine('big.bin', 'pointer\n');
    g(at, 'add', 'run.bat', 'big.bin');
    g(at, 'commit', '-qm', 'files');
    mine('.gitattributes', '*.bat text eol=crlf\n*.bin filter=lfs\n');
    g(at, 'add', '.gitattributes');
    g(at, 'commit', '-qm', 'attributes');
    for (const [key, value] of [['clean', 'cat'], ['smudge', 'false'], ['required', 'true']]) g(at, 'config', `filter.lfs.${key}`, value);
  });
  assert.equal(r.json.ok, true, r.stderr);
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  assert.equal(readFileSync(path.join(repo, 'big.bin'), 'utf8'), 'pointer\n');
});

test('sync-base #632: 다시 얹을 수 없는 상태면 바꾸지 않고 이유를 알린다', (t) => {
  const cases = {
    'git am 이 멈춰 있음': [({ tmp, env, repo, other, git, mine }) => {
      git(other, 'format-patch', '-q', '-1', '-o', path.join(tmp, 'patches'));
      mine('a.txt', 'local\n');
      git(repo, 'commit', '-qam', 'local');
      assert.notEqual(spawnSync('git', ['am', '-q', path.join(tmp, 'patches', readdirSync(path.join(tmp, 'patches'))[0])], { cwd: repo, env }).status, 0);
      assert.ok(existsSync(path.join(repo, '.git/rebase-apply/applying')));
      git(repo, 'reset', '-q', '--hard', 'HEAD^');
    }, /git am/],
    '서명하면 작성자 이름의 따옴표가 떨어짐': [(w) => {
      authored('"따옴표" <a@b> 1500000000 +0000')(w);
      w.git(w.repo, 'config', 'commit.gpgSign', 'true');
      w.git(w.repo, 'config', 'gpg.program', path.join(w.tmp, 'gpg.sh'));
      writeFileSync(path.join(w.tmp, 'gpg.sh'), "#!/bin/sh\ncat > /dev/null\nprintf '\\n[GNUPG:] SIG_CREATED \\n' >&2\necho '-----BEGIN PGP SIGNATURE-----'\n", { mode: 0o755 });
    }, /작성자/],
    '서명 실패': [(w) => {
      authored('t <t@t> 1500000000 +0000')(w);
      w.git(w.repo, 'config', 'commit.gpgSign', 'true');
      w.git(w.repo, 'config', 'gpg.program', 'false');
    }, /^git commit-tree 실패/],
    ...Object.fromEntries(['rebaseMerges', 'rebaseMerges = rebase-cousins'].map((setting) => [`rebase.${setting} 와 로컬 merge 커밋`, [({ repo, git, mine }) => {
      git(repo, 'switch', '-qc', 'side');
      mine('side.txt', 'x\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'side');
      git(repo, 'switch', '-q', 'main');
      git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
      writeFileSync(path.join(repo, '.git', 'config'), `[rebase]\n\t${setting}\n`, { flag: 'a' }); // 값이 없으면 true 다
    }, /rebase\.rebaseMerges/]])),
  };
  for (const [name, [local, reason]] of Object.entries(cases)) {
    const { r, before, snapshot } = diverged(t, local);
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], `${name}: ${r.stderr}`);
    assert.match(r.json.reason, reason);
    assert.deepEqual(snapshot(), before, name);
  }
});

test('sync-base #632: git 이 항목을 빠뜨린 index 를 쓰면 놓지 않고 실행 전으로 되돌린다', (t) => {
  // git 2.43 은 split index 와 sparse index 를 함께 켠 저장소에서 성공이라면서 항목을 빠뜨린다. 그 모양을 흉내 낸다.
  const { r, before, snapshot } = diverged(t, ({ bin }) => writeFileSync(path.join(bin, 'git'), `#!/bin/sh
PATH='${process.env.PATH}'
git "$@" || exit
case " $* " in *' -n '*) ;; *' read-tree '*) git update-index --force-remove a.txt ;; esac
`, { mode: 0o755 }));
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored], [false, 'error', true], r.stderr);
  assert.match(r.json.reason, /a\.txt/);
  assert.deepEqual(snapshot(), before);
});

test('sync-base #632: 저장소가 다른 저장소의 서브모듈이어도 작업 폴더를 기준으로 막는다', (t) => {
  const w = world(t);
  const top = path.join(w.tmp, 'super');
  w.git(w.tmp, 'init', '-q', '-b', 'main', top);
  w.git(top, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', path.join(w.tmp, 'origin.git'), 'sub');
  const repo = path.join(top, 'sub');
  writeFileSync(path.join(w.other, 'new.txt'), 'theirs\n');
  writeFileSync(path.join(w.other, 'same.txt'), 'same\n');
  w.git(w.other, 'add', '-A');
  w.git(w.other, 'commit', '-qm', 'remote');
  w.git(w.other, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(repo, 'new.txt'), 'mine\n');
  writeFileSync(path.join(repo, 'same.txt'), 'same\n');
  const run = () => JSON.parse(spawnSync(process.execPath, [SCRIPT, 'sync-base'], { cwd: repo, env: w.env, encoding: 'utf8' }).stdout);
  const blocked = run();
  assert.deepEqual([blocked.path, blocked.skipped, blocked.dirtyPaths], [repo, 'dirty', ['new.txt']]);
  rmSync(path.join(repo, 'new.txt'));
  const moved = run();
  assert.deepEqual([moved.ok, moved.discarded], [true, ['same.txt']], JSON.stringify(moved));
  assert.equal(w.git(repo, 'status', '--porcelain'), '');
});

test('openCriteria: 체크 안 된 항목은 본문 어디에 있어도 남은 것으로 보고, 연결된 하위 이슈와 선행·후행 이슈 목록만 뺀다', () => {
  const linked = [[3, '로그인'], [4, '결제'], [5], [6]].map(([number, title]) => ({ number, title, url: url(number) }));
  const cases = [
    ['- [ ] 밖\n## 완료 기준\n- [x] a\n### 세부\n1. [ ] b\n* [ ] c\n## 선행 이슈\n- [ ] #3\n', ['밖', 'b', 'c']],
    ['## 완료 기준\n- [x] a\n## 할 일\n- [ ] 배포\n', ['배포']],
    ['## 하위 이슈\n- [ ] #3 로그인\n- [ ] [#4](https://github.com/o/r/issues/4) 결제\n- [ ] https://github.com/o/r/issues/5\n- [ ] O/R#6\n', []],
    ['## 하위 이슈\n- [ ] #3\n- [ ] [#4](https://github.com/o/r/issues/4)\n- [ ] [#4 결제](https://github.com/o/r/issues/4)\n', []],
    ['## 할 일\n- [ ] #3 결과를 운영에서 확인\n- [ ] #3 로그인 운영 확인\n- [ ] [#4](https://github.com/o/r/issues/4) 배포\n',
      ['#3 결과를 운영에서 확인', '#3 로그인 운영 확인', '[#4](https://github.com/o/r/issues/4) 배포']],
    ['- [ ] #5 제목을 모르는 이슈\n- [ ] #3 #4\n- [ ] #3 [운영 확인](https://x.y/z)\n- [ ] #3 `npm run deploy`\n- [ ] #3 https://x.y/z\n- [ ] [#3](https://github.com/o/r/issues/99)\n',
      ['#5 제목을 모르는 이슈', '#3 #4', '#3 [운영 확인](https://x.y/z)', '#3 `npm run deploy`', '#3 https://x.y/z', '[#3](https://github.com/o/r/issues/99)']],
    ['- [ ] #3\n  결과를 운영에서 확인\n- [ ] #4\n\n  배포 확인\n- [ ] #5\n- [x] #6\n  확인함\n', ['#3', '#4']],
    ['- [ ] #3\n  - [x] 개발\n\n  결과를 운영에서 확인\n- [ ] #4\n  - [x] 개발\n- [ ] #5\n', ['#3']],
    ['- [ ] #3\n  ### 운영 확인\n- [ ] #4\n## 참고\n글\n', ['#3']],
    ['> - [ ] #3\n>   - [x] 개발\n>\n>   운영 확인\n> - [ ] #4\n>\n> 설명 문단\n', ['#3', '#4']],
    ['- [ ] #3\n\n  > 운영에서 확인\n- [ ] #4\n  > - 운영에서 확인\n- [ ] #5\n> - [ ] #6\n', ['#3', '#4', '#5']],
    ['- [ ] #3\n  - [ ] #4\n\n    확인\n- [ ] #5\n\n      npm run deploy\n- [ ] #6\n```\n확인\n```\n', ['#3', '#4', '#5', '#6']],
    ['- [ ] #3\n  - [ ] #4\n- [ ] #5\n', []],
    ['- [ ] #3\n  <!-- 주석 -->\n\n설명 문단\n- [ ] #4\n- 참고\n- [ ] #5\n\n설명 문단\n', ['#3', '#4', '#5']],
    ['## 하위 이슈\n\n- [ ] #3\n\n- [ ] #4\n1. [ ] #5\n\n## 참고\n글\n- [ ] #6\n\n', []],
    ['## 하위 이슈\n- [ ] #40\n- [ ] x/y#3\n', ['#40', 'x/y#3']],
    ['## 선행 이슈\n- [ ] #41\n## 후행 이슈\n- [ ] [#42](https://github.com/o/r/issues/42) 배포\n', []],
    ['## 할 일\n- - [ ] a\n1. - [ ] b\n', ['a', 'b']],
    ['## 완료 기준\n- [ ] #3 의 결과를 운영에서 확인\n', ['#3 의 결과를 운영에서 확인']],
    ['## 선행 이슈\n없음\n**완료 기준**\n- [ ] 운영 확인\n', ['운영 확인']],
    ['# 선행 이슈\n없음\n## 완료 기준\n- [ ] 운영 확인\n', ['운영 확인']],
    ['## 완료 기준\n설명\n- [x] a\n```\n- [ ] 예시\n```\n<!-- - [ ] 주석 -->\n', ['- [ ] 예시', '<!-- - [ ] 주석 -->']],
    ['- [x] 개발\n  <!-- 메모\n- [ ] 운영 배포\n', ['- [ ] 운영 배포']],
    ['- [x] a \\<!-- b\n1. [ ] 배포\n', ['1. [ ] 배포']],
    ['- [x] a\n글\n  ```\n  x\n- [ ] 운영 배포\n', ['- [ ] 운영 배포']],
    ['<!-- 메모 --> - [ ] 운영 배포\n', ['<!-- 메모 --> - [ ] 운영 배포']],
    ['## 선행 이슈\n- [ ] #41 <!-- 확인 -->\n- [ ] #42\n## 하위 이슈\n- [ ] #3 <!-- 확인 -->\n- [ ] #4\n', ['- [ ] #41 <!-- 확인 -->', '- [ ] #3 <!-- 확인 -->']],
    ['<!--\n## 선행 이슈\n-->\n- [ ] #41\n', ['#41']],
    ['## 완료 기준 <!-- 필수 -->\n- [x] a <!-- 확인함 -->\n', []],
    ['- [ ] #3  \r\n- [ ] #4\t\r\n', []],
    ['- [x] 개발\n  <!-- 메모\n## 완료 기준\n- 운영 확인\n', ['## 완료 기준']],
    ['- [x] a\n<!-- 안내 -->\n```\nnpm test\n- [x] 예시\n```\n', []],
    ['## 완료 기준\n### BE\n- [x] a\n### FE\n- [x] b\n', []],
    ['## 완료 기준\n\n없음\n<!-- 주석 -->\n', []],
    ['## 배경\n글\n', []],
    [null, []],
  ];
  for (const [body, expected] of cases) assert.deepEqual(openCriteria(body, linked, url(1)), expected, String(body));
});

test('openCriteria: 체크박스 없이 적은 완료 기준은 끝났는지 알 수 없어 남은 것으로 본다', () => {
  const cases = [
    ['## 완료 기준\n- 응답이 빠르다\n\n운영에서 확인한다\n## 참고\n글\n', ['- 응답이 빠르다', '운영에서 확인한다']],
    ['## 완료 기준\n```\np95 < 200ms\n```\n', ['p95 < 200ms']],
    ['## 완료 기준\n### 응답이 빠르다\n### 오류가 없다\n', ['응답이 빠르다', '오류가 없다']],
    ['## 완료 기준\n- [x] a\n### 운영 완료 기준\n- 배포 확인\n', ['- 배포 확인']],
    ['## 완료 기준: p95 200ms 이하\n', ['p95 200ms 이하']],
    ['## 완료 기준\n### 인수 기준 문서 작성\n', ['인수 기준 문서 작성']],
    ['## 완료 기준\n- [x] a\n## 인수 기준\n- 운영 확인\n', ['- 운영 확인']],
    ['# 결제 완료 기준 정리\n## 완료 기준\n- 운영 확인\n## 진행\n- [x] 설계\n', ['- 운영 확인']],
    ...['완료 기준 (필수)', '**완료 기준**', '1. 완료 기준', '추가 완료 기준', 'Acceptance Criteria'].map((title) => [`## ${title}\n- 운영 확인\n`, ['- 운영 확인']]),
  ];
  for (const [body, expected] of cases) assert.deepEqual(openCriteria(body), expected, body);
});

test('close-parents: 조건을 만족한 Parent 를 위로 올라가며 닫고, 남은 완료 기준이나 열린 하위 이슈가 있으면 사유와 함께 남긴다', (t) => {
  const w = world(t);
  w.issue(1, { body: '## 완료 기준\n- [x] a\n', parent: 2 });
  w.issue(2, { parent: 3 });
  w.issue(3, { body: '## 완료 기준\n- [ ] 운영 확인\n' });
  w.issue(4, { body: '## 하위 이슈\n- [ ] #12\n- [ ] #40\n' });
  w.issue(10, { state: 'CLOSED', parent: 1 });
  w.issue(11, { state: 'CLOSED', parent: 1 });
  w.issue(12, { state: 'CLOSED', parent: 4 });
  w.issue(13, { parent: 4 });
  w.save();
  writeFlowRecord(w.repo, 1, { until: 'merge', source: 'option' });

  const dry = w.cli('close-parents', '10', '11', '12', '--dry-run');
  assert.deepEqual(results(dry), { 1: 'would-close', 2: 'would-close', 3: 'kept', 4: 'kept' });
  assert.deepEqual(w.load().writes, [], 'dry-run 은 아무것도 바꾸지 않는다');

  const r = w.cli('close-parents', '10', '#11', '12');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(results(r), { 1: 'closed', 2: 'closed', 3: 'kept', 4: 'kept' });
  assert.deepEqual(r.by[3].reasons, ['체크되지 않은 완료 기준·할 일: 운영 확인']);
  assert.deepEqual(r.by[4].reasons, ['열린 하위 이슈: #13', '체크되지 않은 완료 기준·할 일: #40']);
  const { issues } = w.load();
  assert.deepEqual([1, 2, 3, 4].map((n) => [issues[n].state, issues[n].labels]), [
    ['CLOSED', ['status:close']], ['CLOSED', ['status:close']], ['OPEN', ['status:review']], ['OPEN', ['status:review']],
  ]);
  assert.equal(readFlowRecord(w.repo, 1), null, '닫은 이슈의 진행 범위 기록을 지운다');

  const writes = w.load().writes;
  const again = w.cli('close-parents', '10');
  assert.deepEqual(results(again), { 1: 'closed', 2: 'closed', 3: 'kept' }, '이미 닫힌 Parent 를 지나 위로 올라간다');
  assert.deepEqual(w.load().writes, writes, '다시 불러도 되풀이하지 않는다');
});

test('close-parents: 번호를 준 순서와 상관없이, 같은 실행에서 닫힌 하위 이슈를 반영해 Parent 를 다시 판정한다', (t) => {
  for (const args of [['12', '10'], ['10', '12']]) {
    const w = world(t);
    w.issue(1);
    w.issue(2, { parent: 1 });
    w.issue(10, { state: 'CLOSED', parent: 2 });
    w.issue(12, { state: 'CLOSED', parent: 1 });
    w.save();
    const dry = w.cli('close-parents', ...args, '--dry-run');
    assert.deepEqual(results(dry), { 1: 'would-close', 2: 'would-close' }, args.join(' '));
    const r = w.cli('close-parents', ...args);
    assert.deepEqual(results(r), { 1: 'closed', 2: 'closed' }, args.join(' '));
    assert.equal(r.json.items.length, 2, 'Parent 마다 마지막 판정 하나만 낸다');
  }
});

test('close-parents: 닫힌 하위 이슈를 가리켜도 할 일이 적힌 항목이 남아 있으면 닫지 않는다', (t) => {
  const w = world(t);
  w.issue(3, { body: '## 할 일\n- [ ] #11 결과를 운영에서 확인\n' });
  w.issue(4, { body: '## 하위 이슈\n- [ ] #12\n- [ ] [#13](https://github.com/o/r/issues/13) t13\n' });
  w.issue(11, { state: 'CLOSED', parent: 3 });
  w.issue(12, { state: 'CLOSED', parent: 4 });
  w.issue(13, { state: 'CLOSED', parent: 4 });
  w.save();
  const r = w.cli('close-parents', '11', '12');
  assert.deepEqual(results(r), { 3: 'kept', 4: 'closed' }, r.stderr);
  assert.deepEqual(w.load().writes.filter((c) => c.endsWith(' 3')), []);
});

test('close-parents: 주석이나 코드로 가려진 줄에 체크 안 된 항목이 있으면 닫지 않는다', (t) => {
  const w = world(t);
  const bodies = {
    1: '- [x] 개발\n  <!-- 메모\n- [ ] 운영 배포\n', 2: '- [x] a \\<!-- b\n- [ ] 운영 배포\n', 3: '- [x] a\n글\n  ```\n  x\n- [ ] 운영 배포\n',
    4: '<!-- 메모 --> - [ ] 운영 배포\n', 5: '<!--\n- [ ] 운영 배포\n-->\n', 6: '<!-- 메모\n- [x] 운영 배포\n',
  };
  for (const [n, body] of Object.entries(bodies)) {
    w.issue(n, { body });
    w.issue(10 + Number(n), { state: 'CLOSED', parent: n });
  }
  w.save();
  const r = w.cli('close-parents', '11', '12', '13', '14', '15', '16');
  assert.deepEqual(results(r), { 1: 'kept', 2: 'kept', 3: 'kept', 4: 'kept', 5: 'kept', 6: 'closed' }, r.stderr);
  assert.match(r.by[1].reasons[0], /- \[ \] 운영 배포/);
});

test('close-parents: 이번에 닫은 하위 이슈라도 다시 열렸으면 위의 Parent 를 닫지 않는다', (t) => {
  const w = world(t);
  w.issue(1);
  w.issue(2, { parent: 1, relationState: 'OPEN' });
  w.issue(10, { state: 'CLOSED', parent: 2 });
  w.save();
  assert.deepEqual(results(w.cli('close-parents', '10', '--dry-run')), { 1: 'would-close', 2: 'would-close' });
  const r = w.cli('close-parents', '10');
  assert.deepEqual(results(r), { 1: 'kept', 2: 'closed' }, r.stderr);
  assert.deepEqual(r.by[1].reasons, ['열린 하위 이슈: #2']);
});

test('close-parents: 조회에 실패하거나 목록이 잘리거나 다른 저장소면 닫지 않는다', (t) => {
  const w = world(t);
  for (const n of [1, 2, 3, 4]) w.issue(n);
  w.state.issues[3].total = 200;
  w.state.issues[4].extraSubs = [{ number: 9, state: 'OPEN', url: 'https://github.com/x/y/issues/9' }];
  for (const n of [1, 2, 3, 4]) w.issue(10 + n, { state: 'CLOSED', parent: n });
  w.issue(15, { state: 'CLOSED', parent: { number: 7, state: 'OPEN', url: 'https://github.com/x/y/issues/7' } });
  w.issue(16, { state: 'CLOSED', parent: 1 });
  w.state.fail = ['issue view 1', 'relations 2', 'relations 16'];
  w.save();
  const r = w.cli('close-parents', '11', '12', '13', '14', '15', '16');
  assert.equal(r.code, 1);
  assert.deepEqual(results(r), { 1: 'unverified', 2: 'unverified', 3: 'unverified', 4: 'kept', 7: 'kept', 16: 'unverified' });
  assert.deepEqual(r.by[4].reasons, ['열린 하위 이슈: https://github.com/x/y/issues/9']);
  assert.match(r.stderr, /확인 못 함/);
  assert.deepEqual(w.load().writes, []);
});

test('close-parents: 통합 검증에 실패했거나 issue-merge 가 merge 하고 아직 닫지 않은 Parent 는 닫지 않는다', (t) => {
  const w = world(t);
  for (const n of [1, 2, 3, 4, 5]) {
    w.issue(n);
    w.issue(10 + n, { state: 'CLOSED', parent: n });
  }
  w.save();
  const op = (fields, ...states) => states.reduce((o, [status, update]) => transition(o, status, update), beginOperation({ cwd: w.repo, ...fields }));
  const running = [['prepared'], ['running']];
  op({ operationType: 'issue-close', idempotencyKey: 'issue-close:1', issueId: '1' }, ...running, ['recovery-required', { errorCode: 'INTEGRATION_FAILED' }]);
  op({ operationType: 'pr-merge', idempotencyKey: `pr-merge:102:${'b'.repeat(40)}`, issueId: '2' }, ...running, ['completed']);
  op({ operationType: 'pr-merge', idempotencyKey: `pr-merge:103:${'b'.repeat(40)}`, issueId: '3' }, ...running, ['completed']);
  op({ operationType: 'issue-close', idempotencyKey: 'issue-close:3', issueId: '3' }, ...running, ['completed']);
  op({ operationType: 'pr-merge', idempotencyKey: `pr-merge:104:${'b'.repeat(40)}`, issueId: '4' }, ['cancelled']);
  op({ operationType: 'pr-merge', idempotencyKey: `pr-merge:105:${'b'.repeat(40)}`, issueId: '5' }, ...running, ['failed', { errorCode: 'MERGE_UNCERTAIN' }]);
  const r = w.cli('close-parents', '11', '12', '13', '14', '15', '--dry-run');
  assert.deepEqual(results(r), { 1: 'kept', 2: 'kept', 3: 'would-close', 4: 'would-close', 5: 'kept' }, '통합 검증을 거쳐 닫았다가 다시 연 Parent 와 취소된 merge 는 막지 않는다');
  assert.match(r.by[1].reasons[0], /통합 검증 실패/);
  assert.match(r.by[2].reasons[0], /issue-merge 가 merge/);
  assert.deepEqual(w.load().writes, []);
});

test('close-parents: 관계가 순환해도 끝나고, 한 Parent 를 닫지 못해도 나머지를 계속한다', (t) => {
  const w = world(t);
  w.issue(1, { state: 'CLOSED', parent: 2 });
  w.issue(2, { state: 'CLOSED', parent: 1 });
  w.issue(3);
  w.issue(4);
  w.issue(13, { state: 'CLOSED', parent: 3 });
  w.issue(14, { state: 'CLOSED', parent: 4 });
  w.state.fail = ['stuck 3'];
  w.save();
  writeFlowRecord(w.repo, 3, { until: 'merge', source: 'option' });
  const r = w.cli('close-parents', '1', '13', '14');
  assert.equal(r.code, 1);
  assert.deepEqual(results(r), { 1: 'closed', 2: 'closed', 3: 'failed', 4: 'closed' });
  assert.deepEqual(r.by[3].reasons, ['닫힌 것을 확인하지 못함']);
  assert.ok(readFlowRecord(w.repo, 3), '닫힘을 확인하지 못했으면 진행 범위 기록을 남긴다');
});

test('external-merged: 밖에서 merge 된 열린 이슈를 워크트리 유무와 상관없이 목록으로만 낸다', (t) => {
  const w = world(t);
  for (const n of [20, 21, 22, 23, 24, 25, 26, 27, 28]) w.issue(n);
  w.state.issues[21].stateReason = 'REOPENED';
  w.issue(29, { state: 'CLOSED' });
  w.pr(120, 'fix/20-x');
  w.pr(121, 'fix/21-x');
  w.pr(122, 'fix/22-x');
  w.pr(132, 'fix/22-again', { state: 'OPEN' });
  w.pr(123, 'fix/23-x', { baseRefName: 'dev' });
  w.pr(124, 'fix/24-x', { state: 'OPEN', mergeCommit: null });
  w.pr(125, 'fix/25-x');
  w.pr(126, 'fix/26-x', { old: true });
  w.pr(127, 'fix/27-x');
  w.pr(128, 'release/28-1');
  w.pr(129, 'fix/29-x');
  w.git(w.repo, 'worktree', 'add', '-q', '-b', 'fix/26-x', path.join(w.repo, '..', 'wt-26'));
  w.issue(30);
  w.pr(130, 'fix/30-again');
  w.git(w.repo, 'worktree', 'add', '-q', '-b', 'fix/30-x', path.join(w.repo, '..', 'wt-30'));
  w.state.fail = ['pr view 127', 'pr list --head fix/30-x'];
  w.save();
  const op = beginOperation({ cwd: w.repo, operationType: 'pr-merge', idempotencyKey: `pr-merge:125:${'b'.repeat(40)}`, issueId: '25' });
  transition(transition(transition(op, 'prepared'), 'running'), 'completed');

  const r = w.cli('external-merged');
  assert.deepEqual(results(r), { 20: 'open', 21: 'open', 22: 'kept', 23: 'kept', 25: 'kept', 26: 'open', 27: 'unverified', 30: 'unverified' });
  assert.match(r.by[21].reasons[0], /다시 연 이슈/);
  assert.match(r.by[22].reasons[0], /#132/);
  assert.match(r.by[25].reasons[0], /issue-merge 가 merge 한 PR.*close --issue 25 --integration passed/);
  assert.equal(r.by[26].pr.number, 126, 'PR 목록에 없어도 워크트리가 남아 있으면 찾는다');
  assert.equal(r.by[20].mergeCommit, 'c'.repeat(40));
  assert.deepEqual([r.by[20].closeArgs, r.by[22].closeArgs], [pair(20, 120), undefined], '닫을 때 쓸 값은 닫을 수 있는 이슈에만 낸다');
  assert.ok(r.stderr.split('\n').includes(pair(20, 120).join(' ')), r.stderr);
  assert.deepEqual(w.load().writes, []);
  assert.deepEqual(results(w.cli('external-merged', '20', '29')), { 20: 'open' }, '번호를 주면 그 이슈만 본다');
});

test('external-merged: 전체 목록에서 빠진 열린 PR 도 찾고, 열린 PR 을 다 보지 못하면 닫지 않는다', (t) => {
  for (const rest of [false, true]) {
    const w = world(t);
    const check = (expected, reason) => {
      w.save();
      for (const args of [[], ['--close', ...pair(20, 120)]]) {
        const r = w.cli('external-merged', ...args);
        assert.deepEqual(results(r), { 20: expected }, `${rest ? 'REST' : 'gh'} ${args.join(' ')} ${r.stderr}`);
        assert.match(r.by[20].reasons[0], reason);
      }
      assert.deepEqual([w.load().writes, w.load().issues[20].state], [[], 'OPEN']);
    };
    w.state.rest = rest;
    w.issue(20);
    w.pr(120, 'fix/20-x');
    w.pr(80, 'fix/20-y', { state: 'OPEN', old: true });
    check('kept', /열린 PR #80/);

    w.state.prs.pop();
    w.state.fail = [rest ? 'api repos/o/r/pulls?state=open&sort=created&direction=desc&per_page=100&page=1' : 'pr list --state open'];
    check('unverified', /열린 PR 목록을 조회하지 못함/);

    w.state.fail = [];
    for (let n = 0; n < 500; n += 1) w.pr(1000 + n, `fix/21-${n}`, { state: 'OPEN', old: true });
    check('unverified', /열린 PR 이 많아/);

    w.state.prs.pop();
    w.save();
    assert.deepEqual(results(w.cli('external-merged', '--close', ...pair(20, 120))), { 20: 'closed' }, '열린 PR 을 다 봤으면 닫는다');
  }
});

test('external-merged: 지정한 이슈는 열린 이슈 목록의 한도 밖에 있어도 찾아 닫는다', (t) => {
  for (const newer of [499, 500]) {
    const w = world(t);
    w.issue(20, { stateReason: 'REOPENED' });
    w.pr(120, 'fix/20-x');
    for (let n = 0; n < newer; n += 1) w.issue(1000 + n);
    w.save();
    const all = w.cli('external-merged');
    assert.deepEqual(results(all), newer < 500 ? { 20: 'open' } : {}, `${newer}: ${all.stderr}`);
    assert.match(all.stderr, /열린 이슈가 많아 최근 500개만 봤다/);

    const named = w.cli('external-merged', '20');
    assert.deepEqual([named.code, results(named), named.json.warnings], [0, { 20: 'open' }, []], `${newer}: ${named.stderr}`);
    assert.match(named.by[20].reasons[0], /다시 연 이슈/);
    assert.deepEqual(results(w.cli('external-merged', '--close', ...named.by[20].closeArgs)), { 20: 'closed' }, String(newer));
  }
});

test('external-merged: PR 목록의 한도 밖에 있는 PR 은 확인 못 함으로 알리고, 확인받은 PR 이면 직접 조회해 닫는다', (t) => {
  for (const [newer, rest] of [[499, false], [500, false], [500, true]]) {
    const name = `${newer} ${rest ? 'REST' : 'gh'}`;
    const w = world(t);
    w.issue(20);
    w.pr(120, 'fix/20-x');
    for (let n = 0; n < newer; n += 1) w.pr(1000 + n, `fix/21-${n}`);
    w.state.rest = rest;
    w.save();
    const inside = newer < 500;
    const all = w.cli('external-merged');
    assert.deepEqual([all.code, results(all)], [0, inside ? { 20: 'open' } : {}], name);
    assert.match(all.stderr, /PR 이 많아 최근 500개/);

    const named = w.cli('external-merged', '20');
    assert.deepEqual([named.code, results(named)], inside ? [0, { 20: 'open' }] : [1, { 20: 'unverified' }], name);
    if (!inside) assert.match(named.by[20].reasons[0], /PR 이 많아 최근 500개만 봄/, name);

    const closing = (issue, pr) => w.cli('external-merged', '--close', ...pair(issue, pr));
    if (!inside) {
      w.state.fail = ['pr view 120'];
      w.save();
      const unread = closing(20, 120);
      assert.deepEqual([unread.code, results(unread)], [1, { 20: 'unverified' }], name);
      assert.match(unread.by[20].reasons[0], /확인받은 PR #120 을 조회하지 못함/, name);
      w.state.fail = [];
      w.save();
      assert.deepEqual(results(closing(20, 1000)), { 20: 'unverified' }, `${name}: 다른 이슈 번호의 브랜치는 이 이슈의 PR 이 아니다`);
      w.pr(130, 'fix/20-y', { state: 'OPEN' });
      w.save();
      assert.deepEqual(results(closing(20, 120)), { 20: 'kept' }, `${name}: 열린 PR 이 있으면 닫지 않는다`);
      w.state.prs.pop();
      w.save();
    }
    assert.deepEqual(w.load().writes, [], name);
    assert.deepEqual(results(closing(20, 120)), { 20: 'closed' }, name);
  }
});

test('external-merged: 지정한 이슈를 조회하지 못하면 빼지 않고 확인 못 함으로 알린다', (t) => {
  const w = world(t);
  w.issue(20);
  w.issue(21);
  w.issue(22, { state: 'CLOSED' });
  w.pr(120, 'fix/20-x');
  w.pr(121, 'fix/21-x');
  w.state.fail = ['issue view 20'];
  w.save();
  const r = w.cli('external-merged', '20', '21', '22');
  assert.deepEqual([r.code, results(r)], [1, { 20: 'unverified', 21: 'open' }], r.stderr);
  assert.match(r.by[20].reasons[0], /이슈를 조회하지 못함: .*502/);
  assert.deepEqual(results(w.cli('external-merged', '--close', ...pair(20, 120))), { 20: 'unverified' });
  assert.deepEqual(w.load().writes, []);
});

test('external-merged: 보호 브랜치 이름의 열린 PR 도 남은 작업으로 세고, merge 된 근거로는 쓰지 않는다', (t) => {
  const w = world(t);
  w.issue(20);
  w.pr(120, 'fix/20-x');
  w.pr(130, 'release/20-next', { state: 'OPEN' });
  w.issue(21);
  w.pr(121, 'release/21-x');
  w.save();
  for (const args of [[], ['20', '21'], ['--close', ...pair(20, 120)]]) {
    const r = w.cli('external-merged', ...args);
    assert.deepEqual(results(r), { 20: 'kept' }, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.by[20].reasons[0], /열린 PR #130/);
  }
  assert.deepEqual(results(w.cli('external-merged', '--close', ...pair(21, 121))), { 21: 'kept' });
  assert.deepEqual(w.load().writes, []);
});

test('external-merged: 같은 이슈에 issue-merge 가 merge 하고 검증하지 않은 PR 이 있으면 닫지 않는다', (t) => {
  const w = world(t);
  w.issue(20);
  w.pr(119, 'fix/20-x');
  w.pr(120, 'fix/20-y');
  w.save();
  const op = beginOperation({ cwd: w.repo, operationType: 'pr-merge', idempotencyKey: `pr-merge:119:${'b'.repeat(40)}`, issueId: '20' });
  transition(transition(transition(op, 'prepared'), 'running'), 'completed');
  assert.deepEqual(results(w.cli('external-merged', '--close', ...pair(20, 120))), { 20: 'kept' });
  assert.deepEqual(w.load().writes, []);
});

test('close-parents --dry-run: Journal 을 읽지 못해도 결과를 내고 확인 못 함으로 알린다', (t) => {
  const w = world(t);
  w.issue(1);
  w.issue(11, { state: 'CLOSED', parent: 1 });
  w.save();
  mkdirSync(path.join(w.repo, '.git', 'samsara'));
  symlinkSync(w.repo, path.join(w.repo, '.git', 'samsara', 'journal'));
  const r = w.cli('close-parents', '11', '--dry-run');
  assert.deepEqual([r.code, results(r)], [1, { 1: 'unverified' }], r.stderr);
});

test('external-merged: 완료 라벨 불일치만 따로 보여 주고 승인받은 쌍의 상태 라벨만 한 번 맞춘다', (t) => {
  const w = world(t);
  const done = { state: 'CLOSED', stateReason: 'COMPLETED' };
  w.issue(20, { ...done, labels: ['bug', 'status:review', 'status:close'] });
  w.issue(21, { ...done, labels: [] });
  w.issue(22, { ...done, labels: ['bug', 'status:close'] });
  w.issue(23, { ...done, stateReason: 'NOT_PLANNED' });
  w.issue(24, { ...done, stateReason: 'DUPLICATE' });
  w.issue(25, { ...done, stateReason: null });
  for (let n = 20; n <= 25; n++) w.pr(100 + n, `fix/${n}-x`);
  w.save();
  const list = w.cli('external-merged');
  assert.deepEqual(results(list), { 20: 'label-mismatch', 21: 'label-mismatch' }, list.stderr);
  assert.match(list.stderr, /external-merged --repair-status/);
  assert.deepEqual([list.by[20].repairArgs, list.by[20].closeArgs], [pair(20, 120), undefined]);
  assert.deepEqual(results(w.cli('external-merged', '20')), { 20: 'label-mismatch' });
  const args = list.by[20].repairArgs;
  assert.deepEqual(results(w.cli('external-merged', '--close', ...args)), { 20: 'kept' });
  assert.deepEqual(w.load().writes, []);
  const repair = () => w.cli('external-merged', '--repair-status', ...args);
  assert.deepEqual(results(repair()), { 20: 'repaired' });
  assert.deepEqual(results(repair()), { 20: 'kept' });
  const { writes, targets, issues } = w.load();
  assert.deepEqual([writes, targets], [['issue edit 20'], ['github.com/o/r']]);
  assert.deepEqual(issues[20], { ...w.state.issues[20], labels: ['bug', 'status:close'] });
  assert.deepEqual(issues[21], w.state.issues[21]);
});

test('external-merged --repair-status: 재오픈·취소·열린 PR·다른 PR 은 모두 남긴다', (t) => {
  const w = world(t);
  for (let n = 20; n <= 23; n++) {
    w.issue(n, { state: 'CLOSED', stateReason: 'COMPLETED' });
    w.pr(100 + n, `fix/${n}-x`);
  }
  w.save();
  const args = w.cli('external-merged').json.items.flatMap((i) => i.repairArgs);
  w.issue(20, { stateReason: 'REOPENED' });
  w.state.issues[21].stateReason = 'NOT_PLANNED';
  w.pr(132, 'fix/22-more', { state: 'OPEN' });
  w.pr(133, 'fix/23-again');
  w.save();
  const r = w.cli('external-merged', '--repair-status', ...args);
  assert.deepEqual(results(r), { 20: 'kept', 21: 'kept', 22: 'kept', 23: 'kept' }, r.stderr);
  assert.deepEqual(w.load().writes, []);
});

test('external-merged: 라벨 변경 성공 응답만으로 닫기나 보정을 성공 처리하지 않는다', (t) => {
  const w = world(t);
  w.issue(20);
  w.issue(21, { state: 'CLOSED', stateReason: 'COMPLETED' });
  w.pr(120, 'fix/20-x');
  w.pr(121, 'fix/21-x');
  w.state.fail = ['labels 20', 'labels 21'];
  w.save();
  for (const [flag, n] of [['--close', 20], ['--repair-status', 21]]) {
    const r = w.cli('external-merged', flag, ...pair(n, 100 + n));
    assert.deepEqual([r.code, r.by[n].result], [1, 'failed'], r.stderr);
    assert.match(r.by[n].reasons[0], /status:close/);
  }
  assert.deepEqual(w.load().writes, ['issue edit 20', 'issue comment 20', 'issue close 20', 'issue edit 21']);
});

test('external-merged --close: 확인받은 짝만 통합 검증을 거치지 않았다는 코멘트와 함께 닫고, 다시 불러도 되풀이하지 않는다', (t) => {
  const w = world(t);
  for (const n of [20, 21, 22]) w.issue(n);
  w.pr(120, 'fix/20-x');
  w.pr(121, 'fix/21-x');
  w.pr(122, 'fix/22-x');
  w.state.fail = ['issue close 20'];
  w.save();
  const first = w.cli('external-merged', '--close', ...pair(20, 120), ...pair(22, 999));
  assert.equal(first.code, 1);
  assert.deepEqual(results(first), { 20: 'failed', 22: 'kept' });
  assert.match(first.by[22].reasons[0], /PR #122/);

  Object.assign(w.state, w.load(), { fail: [] });
  w.save();
  const r = w.cli('external-merged', '--close', ...pair(20, 120));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(results(r), { 20: 'closed' });
  const { issues } = w.load();
  assert.deepEqual([issues[20].state, issues[20].labels, issues[20].comments.length], ['CLOSED', ['status:close'], 1]);
  assert.match(issues[20].comments[0], /PR #120 [\s\S]*c{40}[\s\S]*통합 검증을 거치지 않았습니다/);
  assert.deepEqual([issues[21].state, issues[22].state, issues[22].comments], ['OPEN', 'OPEN', []]);

  assert.deepEqual(results(w.cli('external-merged', '--close', ...pair(20, 120))), { 20: 'kept' }, '닫힌 이슈는 다시 건드리지 않는다');
  assert.equal(w.load().issues[20].comments.length, 1);
});

test('external-merged --close: 목록을 본 뒤 이슈나 PR 저장소가 바뀌면 어느 저장소에도 쓰지 않는다', (t) => {
  const settings = (w, repo) => {
    mkdirSync(path.join(w.tmp, '.issue'), { recursive: true });
    writeFileSync(path.join(w.tmp, '.issue', 'settings.json'), JSON.stringify({ provider: { github: { repo } } }));
  };
  const cases = {
    '이슈 저장소': [(w) => settings(w, 'team/other'), /확인받은 이슈와 다름. 지금은 https:\/\/github\.com\/team\/other\/issues\/20/],
    'PR 저장소': [(w) => { settings(w, 'o/r'); w.env.GH_REPO = 'team/other'; }, /확인받은 PR 과 다름. 지금은 PR #120 https:\/\/github\.com\/team\/other\/pull\/120/],
  };
  for (const [name, [change, reason]] of Object.entries(cases)) {
    const w = world(t);
    w.issue(20);
    w.pr(120, 'fix/20-x');
    w.state.others['team/other'] = {
      issues: { 20: { ...w.state.issues[20] } }, prs: [{ ...w.state.prs[0], url: 'https://github.com/team/other/pull/120' }],
    };
    w.save();
    const { closeArgs } = w.cli('external-merged').by[20];
    change(w);
    const r = w.cli('external-merged', '--close', ...closeArgs);
    assert.deepEqual([r.code, results(r)], [0, { 20: 'kept' }], `${name}: ${r.stderr}`);
    assert.match(r.by[20].reasons[0], reason, name);
    const after = w.load();
    assert.deepEqual([after.writes, after.issues, after.others['team/other'].issues], [[], w.state.issues, w.state.others['team/other'].issues], name);

    const wrong = w.cli('external-merged', '--close', 'https://github.com/no/repo/issues/20', closeArgs[1]);
    assert.deepEqual([results(wrong), w.load().writes], [{ 20: 'kept' }, []], name);
  }
});

test('external-merged --close: 쓰기는 모두 확인받은 이슈의 저장소를 지정해 보낸다', (t) => {
  const w = world(t);
  w.issue(20);
  w.pr(120, 'fix/20-x');
  w.save();
  const { closeArgs } = w.cli('external-merged').by[20];
  assert.deepEqual(results(w.cli('external-merged', '--close', ...closeArgs)), { 20: 'closed' });
  const { writes, targets } = w.load();
  assert.deepEqual([writes, [...new Set(targets)]], [['issue edit 20', 'issue comment 20', 'issue close 20'], ['github.com/o/r']]);
});

test('external-merged: Jira 이슈도 목록에 나온 주소로 닫고, 프로젝트가 바뀌면 쓰지 않는다', (t) => {
  const w = world(t);
  w.pr(120, 'fix/20-x');
  w.save();
  const file = path.join(w.tmp, 'jira.json');
  writeFileSync(file, JSON.stringify({ status: 'Review', labels: ['status:review'], comments: [], writes: [] }));
  writeFileSync(path.join(w.bin, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const method = a[a.indexOf('-X') + 1];
const at = decodeURIComponent(a.at(-1)).replace(/^.*[/]rest[/]api[/]3/, '');
const body = method === 'GET' ? null : JSON.parse(JSON.parse(/^data-binary = (.*)$/m.exec(fs.readFileSync(0, 'utf8'))[1]));
const key = /(ACME|OTHER)/.exec(at)[1] + '-20';
const issue = { key, fields: { summary: 't', status: { name: s.status }, labels: s.labels, comment: { comments: s.comments } } };
let out = issue;
if (method !== 'GET') s.writes.push(method + ' ' + at);
if (at.startsWith('/search')) out = { issues: s.status === 'Done' ? [] : [issue] };
else if (at.endsWith('/transitions') && method === 'GET') out = { transitions: [{ id: '1', name: 'Done', to: { name: 'Done' } }] };
else if (at.endsWith('/transitions')) s.status = 'Done';
else if (at.endsWith('/comment')) s.comments.push({ body: body.body });
else if (method === 'PUT') for (const { add, remove } of body.update.labels) s.labels = s.labels.filter((l) => l !== remove).concat(add ?? []);
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(s));
process.stdout.write(JSON.stringify(out) + '\\n200');
`, { mode: 0o755 });
  const project = (projectKey) => {
    mkdirSync(path.join(w.tmp, '.issue'), { recursive: true });
    writeFileSync(path.join(w.tmp, '.issue', 'settings.json'), JSON.stringify({
      provider: { type: 'jira', jira: { baseUrl: 'https://acme.example/jira', projectKey, email: 'a@b.c' } },
    }));
  };
  w.env.JIRA_API_TOKEN = 'stub';
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  project('ACME');
  const list = w.cli('external-merged');
  assert.deepEqual(list.by[20]?.closeArgs, ['https://acme.example/jira/browse/ACME-20', pair(20, 120)[1]], list.stderr);

  project('OTHER');
  const changed = w.cli('external-merged', '--close', ...list.by[20].closeArgs);
  assert.deepEqual([results(changed), load().writes], [{ 20: 'kept' }, []], changed.stderr);

  project('ACME');
  const r = w.cli('external-merged', '--close', ...list.by[20].closeArgs);
  assert.deepEqual([results(r), load().status, load().labels, load().comments.length], [{ 20: 'closed' }, 'Done', ['status:close'], 1], r.stderr);
  assert.ok(load().writes.every((write) => write.includes('/issue/ACME-20')), load().writes.join('\n'));
});

test('external-merged: 목록 조회에 실패하면 없다고 하지 않고 exit 1 이다', (t) => {
  const w = world(t);
  for (const fail of ['issue list', 'pr list --state all']) {
    w.state.fail = [fail];
    w.save();
    const r = w.cli('external-merged');
    assert.deepEqual([r.code, r.json], [1, null]);
    assert.match(r.stderr, /조회하지 못함/);
  }
});

test('잘못된 인자는 exit 2 로 거부하고 아무것도 바꾸지 않는다', (t) => {
  const w = world(t);
  for (const args of [['close-parents'], ['close-parents', 'x'], ['external-merged', '--close'], ['external-merged', '--close', '20'],
    ['external-merged', '--close', '20:120'], ['external-merged', '--close', '20', '120'], ['external-merged', '--close', '#20', '#120'],
    ['external-merged', '--close', url(20)], ['external-merged', '--close', ...pair(20, 120).reverse()], ['external-merged', '--close', url(20), '120'],
    ['external-merged', '--close', 'https://github.com/issues/20', pair(20, 120)[1]],
    ['external-merged', '--repair-status', url(20)], ['external-merged', '--repair-status', '--close', ...pair(20, 120)],
    ['external-merged', '20:120'], ['sync-base', '--dry-run']]) {
    assert.equal(w.cli(...args).code, 2, args.join(' '));
  }
  assert.equal(existsSync(path.join(w.repo, '.git', 'samsara')), false);
});
