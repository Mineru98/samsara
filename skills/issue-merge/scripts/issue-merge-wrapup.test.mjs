import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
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
const pulls = (state) => s.prs.filter((p) => (state === 'open' ? p.state === 'OPEN' : !p.old));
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
else if (a[0] === 'issue' && a[1] === 'list') out(Object.keys(s.issues).filter((n) => s.issues[n].state === 'OPEN').map(view));
else if (a[0] === 'issue' && a[1] === 'edit') it.labels = it.labels.filter((l) => !all('--remove-label').includes(l)).concat(all('--add-label'));
else if (a[0] === 'issue' && a[1] === 'comment') it.comments.push(fs.readFileSync(a[a.indexOf('--body-file') + 1], 'utf8'));
else if (a[0] === 'issue' && a[1] === 'close') { if (!s.fail.includes('stuck ' + a[2])) it.state = 'CLOSED'; }
else if (a[0] === 'pr' && a[1] === 'list') out(a.includes('--head') ? s.prs.filter((p) => p.headRefName === a[a.indexOf('--head') + 1]) : pulls(a[a.indexOf('--state') + 1]));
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
function diverged(t, local) {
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
  return { ...w, before, snapshot, r: w.cli('sync-base') };
}

test('sync-base: stage 내용과 작업 내용이 달라 최신화하지 못하면 HEAD·index·작업 트리가 그대로다', (t) => {
  const { r, before, snapshot } = diverged(t, ({ repo, git, mine }) => {
    mine('a.txt', 'staged\n');
    git(repo, 'add', 'a.txt');
    mine('a.txt', 'merged\n');
  });
  assert.deepEqual([r.json.ok, r.json.skipped, r.json.discarded], [false, 'error', []], r.stderr);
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

test('sync-base: 파일을 치우다 실패하면 앞에서 치운 파일을 되돌리고 error 로 끝난다', (t) => {
  const same = ({ repo, mine }) => {
    mine('a.txt', 'merged\n');
    mine('b.txt', 'merged\n');
    mkdirSync(path.join(repo, 'sub'));
    mine('sub/new.txt', 'merged\n');
  };
  const cases = {
    'git checkout 실패': (w) => {
      same(w);
      writeFileSync(path.join(w.repo, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    },
    // root 는 권한에 막히지 않아 이 경우를 만들 수 없다.
    ...(process.getuid?.() === 0 ? {} : { '삭제 실패': (w) => {
      same(w);
      chmodSync(path.join(w.repo, 'sub'), 0o500);
    } }),
  };
  for (const [name, local] of Object.entries(cases)) {
    const { r, repo, before, snapshot } = diverged(t, local);
    chmodSync(path.join(repo, 'sub'), 0o755);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.deepEqual([r.json.ok, r.json.skipped, r.json.restored, r.json.discarded, r.json.unrestored], [false, 'error', true, [], undefined], name);
    assert.ok(r.json.reason, name);
    assert.deepEqual(snapshot(), before, name);
  }
});

test('sync-base: 되돌리지 못한 파일이 있으면 바꾸지 않았다고 하지 않는다', (t) => {
  const { r } = diverged(t, ({ repo, mine }) => {
    mkdirSync(path.join(repo, 'sub'));
    mine('sub/new.txt', 'merged\n');
    // 치운 뒤 rebase 가 실패하고, sub 자리에 파일이 생겨 되돌릴 수 없다.
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-rebase'), '#!/bin/sh\nrmdir sub && echo x > sub\nexit 1\n', { mode: 0o755 });
  });
  assert.deepEqual([r.json.ok, r.json.discarded, r.json.unrestored], [false, ['sub/new.txt'], ['sub/new.txt']], r.stderr);
  assert.doesNotMatch(r.stderr, /바꾸지 않았다/);
  assert.match(r.stderr, /되돌리지 못한 파일: sub\/new\.txt/);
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
  assert.match(r.stderr, /실행 전 상태로 되돌린 파일: current\.conf/);
  assert.equal(w.git(w.repo, 'status', '--porcelain'), 'M current.conf');
  assert.equal(w.git(w.repo, 'merge-base', 'HEAD', 'origin/main'), head);
});

test('sync-base: 최신화한 뒤 되돌리지 못한 파일은 보존됐다고 하지 않는다', (t) => {
  const { r } = diverged(t, ({ repo, git, mine }) => {
    mine('mine.txt', 'local\n');
    git(repo, 'add', 'mine.txt');
    git(repo, 'commit', '-qm', 'local');
    mkdirSync(path.join(repo, 'sub'));
    mine('sub/new.txt', 'merged\n');
    // rebase 가 끝난 뒤 sub 자리에 파일이 생겨 되돌릴 수 없다.
    writeFileSync(path.join(repo, '.git', 'hooks', 'post-rewrite'), '#!/bin/sh\nrm -r sub && echo x > sub\n', { mode: 0o755 });
  });
  assert.deepEqual([r.json.ok, r.json.kept, r.json.unrestored], [true, undefined, ['sub/new.txt']], r.stderr);
  assert.match(r.json.reason, /되돌리지 못한 파일: sub\/new\.txt/);
  assert.match(r.stderr, /되돌리지 못한 파일: sub\/new\.txt/);
  assert.doesNotMatch(r.stderr, /실행 전 상태로 되돌린/);
});

/** base·remote(null 이면 없음)·local 커밋을 차례로 만든 뒤 mine() 으로 미커밋 상태를 만들고 sync-base 를 부른다. */
function staged(t, { base, remote, local = [], mine }) {
  const w = world(t);
  const at = (dir) => (rel, text) => {
    const full = path.join(dir, rel);
    if (text === null) return rmSync(full, { recursive: true });
    mkdirSync(path.dirname(full), { recursive: true });
    return writeFileSync(full, text);
  };
  const commit = (dir, change) => {
    change(at(dir));
    w.git(dir, 'add', '-Af');
    w.git(dir, 'commit', '-qm', 'change');
  };
  commit(w.repo, base);
  w.git(w.repo, 'push', '-q', 'origin', 'main');
  w.git(w.other, 'pull', '-q');
  if (remote) {
    commit(w.other, remote);
    w.git(w.other, 'push', '-q', 'origin', 'main');
  }
  for (const change of local) commit(w.repo, change);
  mine(at(w.repo), w);
  const head = w.git(w.repo, 'rev-parse', 'HEAD');
  return { ...w, head, r: w.cli('sync-base') };
}

test('sync-base: 치우는 .gitignore 때문에 다시 무시되는 파일도 덮어쓰지 않고 dirty 로 멈춘다', (t) => {
  const cases = {
    'a b.txt': { remote: (put) => put('a b.txt', 'theirs\n') },
    'p/x': { remote: (put) => put('p', 'theirs\n') },
    p: { remote: (put) => put('p/x', 'theirs\n') },
  };
  for (const [file, { remote }] of Object.entries(cases)) {
    const w = staged(t, {
      base: (put) => put('.gitignore', `${file}\n`),
      remote: (put) => { put('.gitignore', '# none\n'); remote(put); },
      mine: (put) => { put('.gitignore', '# none\n'); put(file, 'mine\n'); },
    });
    assert.deepEqual([w.r.json.ok, w.r.json.skipped, w.r.json.dirtyPaths], [false, 'dirty', [file]], `${file}: ${w.r.stderr}`);
    assert.equal(readFileSync(path.join(w.repo, file), 'utf8'), 'mine\n', file);
    assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), w.head, file);
  }
});

test('sync-base: 로컬 커밋이 지웠던 이름의 추적하지 않는 파일은 무시 규칙이 바뀌어도 남는다', (t) => {
  const mine = (put) => put('p', 'mine\n');
  const cases = {
    '받아온 .gitignore 가 무시': {
      base: (put) => put('c', 'base\n'),
      remote: (put) => put('.gitignore', 'p\n'),
      local: [(put) => put('p', 'added\n'), (put) => put('p', null)],
      mine,
    },
    '치운 .gitignore 가 무시': {
      base: (put) => { put('.gitignore', 'p\n'); put('p', 'base\n'); },
      remote: (put) => put('.gitignore', '# none\n'),
      local: [(put) => put('p', null)],
      mine: (put) => { put('.gitignore', '# none\n'); mine(put); },
    },
    '받아온 .gitignore 가 무시하고 충돌': {
      base: (put) => put('c', 'base\n'),
      remote: (put) => { put('.gitignore', 'p\n'); put('c', 'theirs\n'); },
      local: [(put) => put('p', 'added\n'), (put) => { put('p', null); put('c', 'local\n'); }],
      mine,
    },
  };
  for (const [name, setup] of Object.entries(cases)) {
    const w = staged(t, setup);
    const conflict = name.endsWith('충돌');
    assert.deepEqual([w.r.json.ok, w.r.json.skipped, w.r.json.unrestored], [!conflict, conflict ? 'conflict' : null, undefined], `${name}: ${w.r.stderr}`);
    assert.equal(readFileSync(path.join(w.repo, 'p'), 'utf8'), 'mine\n', name);
    if (conflict) assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), w.head, name);
    else assert.deepEqual(w.r.json.kept, ['p'], name);
  }
});

test('sync-base: 디렉터리를 바꿔 둔 링크는 지우지 않고 dirty 로 멈춘다', (t) => {
  const w = staged(t, {
    base: (put) => put('d/x', 'base\n'),
    remote: (put) => put('d/x', 'merged\n'),
    mine: (put, { repo, tmp }) => {
      put('d', null);
      put('../ext/x', 'merged\n');
      symlinkSync(path.join(tmp, 'ext'), path.join(repo, 'd'));
    },
  });
  assert.deepEqual([w.r.json.ok, w.r.json.skipped], [false, 'dirty'], w.r.stderr);
  assert.equal(readlinkSync(path.join(w.repo, 'd')), path.join(w.tmp, 'ext'));
  assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), w.head);
});

test('sync-base: 증거 미러와 같은 파일은 이름과 상관없이 최신화하고, 겹치지 않는 파일과 중첩 저장소는 막지 않는다', (t) => {
  const files = ['.gitignore', '.issue/7/evidence/report.md', 'e/a b.txt', 'e/증거.txt', 'e/"인용" \'b\'.txt'];
  const same = (put) => files.forEach((file) => put(file, 'merged\n'));
  const w = staged(t, {
    base: (put) => { put('old name.txt', '1\n2\n3\n'); put('gone.txt', 'base\n'); put('c', 'base\n'); },
    // 원격은 증거를 올리면서 파일 하나의 이름을 바꾸고 하나를 지웠다. 로컬 커밋도 이름을 바꿨다.
    remote: (put) => { same(put); put('old name.txt', null); put('new name.txt', '1\n2\n3\n'); put('gone.txt', null); },
    local: [(put) => { put('c', null); put('c 2', 'base\n'); }],
    mine: (put, { repo, git }) => {
      same(put);
      put('메모 1.txt', 'mine\n');
      put('nested/x', 'mine\n');
      git(repo, 'init', '-q', 'nested');
    },
  });
  assert.deepEqual([w.r.json.ok, w.r.json.discarded.sort(), w.r.json.kept, w.r.json.unrestored], [true, files.sort(), undefined, undefined], w.r.stderr);
  assert.equal(w.git(w.repo, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  assert.equal(w.git(w.repo, '-c', 'core.quotePath=false', 'status', '--porcelain'), '?? nested/\n?? "메모 1.txt"');
  assert.deepEqual(['new name.txt', 'old name.txt', 'gone.txt', 'c 2', 'c'].map((file) => existsSync(path.join(w.repo, file))), [true, false, false, true, false]);
  for (const file of ['nested/x', '메모 1.txt']) assert.equal(readFileSync(path.join(w.repo, file), 'utf8'), 'mine\n', file);
});

test('sync-base: 중첩 저장소 안에 새 파일이 오거나 서브모듈로 더해져도, 저장하지 못하는 파일이 있어도 최신화한다', (t) => {
  const init = (w, dir) => {
    w.git(dir, 'init', '-q', 'n');
    writeFileSync(path.join(dir, 'n', 'x'), 'mine\n');
    w.git(path.join(dir, 'n'), 'add', 'x');
    w.git(path.join(dir, 'n'), 'commit', '-qm', 'nested');
    return w.git(path.join(dir, 'n'), 'rev-parse', 'HEAD');
  };
  const base = (put) => put('c', 'base\n');
  const cases = {
    '새 파일': { base, remote: (put) => put('n/new', 'merged\n'), mine: (_, w) => init(w, w.repo) },
    서브모듈: {
      base,
      remote: (put) => put('c', 'merged\n'),
      mine: (_, w) => {
        w.git(w.other, 'update-index', '--add', '--cacheinfo', `160000,${init(w, w.repo)},n`);
        w.git(w.other, 'commit', '-qm', 'submodule');
        w.git(w.other, 'push', '-q', 'origin', 'main');
      },
    },
    // root 는 권한에 막히지 않아 이 경우를 만들 수 없다.
    ...(process.getuid?.() === 0 ? {} : { '읽지 못하는 파일': {
      base,
      remote: null, // 받아올 것이 없으면 로컬 커밋을 다시 얹지 않는다.
      local: [(put) => put('n/x', 'added\n'), (put) => put('n', null)],
      mine: (put, { repo }) => {
        put('n/x', 'mine\n');
        chmodSync(path.join(repo, 'n/x'), 0o000);
      },
    } }),
  };
  for (const [name, setup] of Object.entries(cases)) {
    const w = staged(t, setup);
    assert.deepEqual([w.r.json.ok, w.r.json.unrestored], [true, undefined], `${name}: ${w.r.stderr}`);
    chmodSync(path.join(w.repo, 'n/x'), 0o644);
    assert.equal(readFileSync(path.join(w.repo, 'n/x'), 'utf8'), 'mine\n', name);
    assert.equal(w.git(w.repo, 'rev-list', '--count', 'HEAD..origin/main'), '0', name);
  }
});

test('sync-base: 받아온 파일이 중첩 저장소를 덮어쓰거나, 다시 얹을 때 바뀔 파일을 저장하지 못하면 멈춘다', (t) => {
  const nested = (put, { repo, git }) => {
    put('.gitignore', '# none\n');
    put('n/own', 'mine\n');
    git(repo, 'init', '-q', 'n');
  };
  const ignored = (put) => put('.gitignore', 'n\n');
  const cases = {
    '저장소 자리에 파일': [{ base: ignored, remote: (put) => { put('.gitignore', '# none\n'); put('n', 'theirs\n'); }, mine: nested }, 'dirty'],
    '저장소 안의 같은 파일': [{ base: ignored, remote: (put) => { put('.gitignore', '# none\n'); put('n/own', 'theirs\n'); }, mine: nested }, 'dirty'],
    // root 는 권한에 막히지 않아 이 경우를 만들 수 없다.
    ...(process.getuid?.() === 0 ? {} : { '읽지 못하는 파일': [{
      base: (put) => put('c', 'base\n'),
      remote: ignored,
      local: [(put) => put('n/own', 'added\n'), (put) => put('n', null)],
      mine: (put, { repo }) => { put('n/own', 'mine\n'); chmodSync(path.join(repo, 'n/own'), 0o000); },
    }, 'error'] }),
  };
  for (const [name, [setup, skipped]] of Object.entries(cases)) {
    const w = staged(t, setup);
    assert.deepEqual([w.r.json.ok, w.r.json.skipped], [false, skipped], `${name}: ${w.r.stderr}`);
    chmodSync(path.join(w.repo, 'n/own'), 0o644);
    assert.equal(readFileSync(path.join(w.repo, 'n/own'), 'utf8'), 'mine\n', name);
    assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), w.head, name);
  }
});

test('sync-base: 이름을 바꾸거나 지운 미커밋 변경은 dirty 로 멈추고 그대로 둔다', (t) => {
  const cases = {
    '이름 바꿈': [['a 1', 'b 1'], ({ repo, git }) => git(repo, 'mv', 'a 1', 'b 1')],
    지움: [['a 1'], (_, put) => put('a 1', null)],
    '지우고 stage': [['a 1'], ({ repo, git }) => git(repo, 'rm', '-q', 'a 1')],
  };
  for (const [name, [dirty, change]] of Object.entries(cases)) {
    let before;
    const status = ({ repo, git }) => git(repo, 'status', '--porcelain');
    const w = staged(t, {
      base: (put) => put('a 1', 'base\n'),
      remote: (put) => put('c', 'merged\n'),
      mine: (put, world) => { change(world, put); before = status(world); },
    });
    assert.deepEqual([w.r.json.ok, w.r.json.skipped, w.r.json.dirtyPaths.sort()], [false, 'dirty', dirty], `${name}: ${w.r.stderr}`);
    assert.equal(status(w), before, name);
    assert.equal(w.git(w.repo, 'rev-parse', 'HEAD'), w.head, name);
  }
});

/*
 * 불변식: 실행 전 git status 에 나온 파일은 성공하든 실패하든 작업 트리의 내용·권한·링크 대상이 그대로다.
 * 파일 p 하나를 조합마다 다른 상태로 두고 같은 저장소에서 되풀이한다.
 * 빼는 조합은 둘이다. origin 에 p 가 없으면 origin 과 같을 수 없고, HEAD 와 같으면 git status 에 나오지 않는다.
 */
test('sync-base: 어떤 조합에서도 미커밋 파일이 실행 전과 같고, 실패하면 HEAD 와 index 도 같다', (t) => {
  const w = world(t);
  const git = (...args) => w.git(w.repo, ...args);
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
      const r = syncBaseCheckout({ root: w.repo, base: 'main' });
      const after = snapshot();
      assert.deepEqual(after.file, before.file, `${name}: ${JSON.stringify(r)}`);
      if (!r.ok) assert.deepEqual(after.repo, before.repo, `${name}: ${JSON.stringify(r)}`);
      count.ran += 1;
      count.ok += r.ok ? 1 : 0;
    }
  }
  assert.deepEqual(count, { ran: 158, ok: 15 });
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
  assert.match(r.by[25].reasons[0], /issue-merge 가 merge 한 PR/);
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
    ['external-merged', '20:120'], ['sync-base', '--dry-run']]) {
    assert.equal(w.cli(...args).code, 2, args.join(' '));
  }
  assert.equal(existsSync(path.join(w.repo, '.git', 'samsara')), false);
});
