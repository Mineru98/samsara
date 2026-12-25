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
import { beginOperation, transition } from './issue-journal.mjs';
import { openCriteria } from './issue-merge-wrapup.mjs';
import { readFlowRecord, writeFlowRecord } from './issue-settings.mjs';

/*
 * 이슈 #619. merge·close 뒤의 메인 최신화, Parent 닫기, 밖에서 merge 된 이슈 보정을
 * bare origin 과 상태를 가진 가짜 gh 로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const url = (n) => `https://github.com/o/r/issues/${n}`;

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
  const state = { issues: {}, prs: [], fail: [], writes: [] };
  const save = () => writeFileSync(file, JSON.stringify(state));
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  // fail 의 문자열로 시작하는 gh 호출은 실패한다. 관계 조회는 'relations <n>', 응답은 성공인데 닫히지 않는 것은 'stuck <n>' 이다.
  // rest 면 gh pr list 를 rate limit 으로 거부하고 REST 로만 답한다. old 는 전체 목록의 한도 밖에 있는 PR 이다.
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
const relations = a[1] === 'view' && a.at(-1).includes('subIssues');
const call = (relations ? ['relations', a[2]] : a).join(' ');
if (s.fail.some((f) => (call + ' ').startsWith(f + ' '))) { console.error('HTTP 502'); process.exit(1); }
if (s.rest && a[0] === 'pr' && a[1] === 'list' && !a.includes('--head')) { console.error('API rate limit exceeded'); process.exit(1); }
const out = (v) => console.log(JSON.stringify(v));
const pulls = (state) => s.prs.filter((p) => (state === 'open' ? p.state === 'OPEN' : !p.old));
const url = (n) => 'https://github.com/o/r/issues/' + n;
const node = (n) => (typeof n === 'object' ? n : { number: Number(n), state: s.issues[n].relationState ?? s.issues[n].state, url: url(n), title: 't' + n });
const list = (nodes, totalCount = nodes.length) => ({ nodes, totalCount });
const view = (n) => ({ stateReason: '', body: '', ...s.issues[n], number: Number(n), title: 't' + n, url: url(n),
  labels: s.issues[n].labels.map((name) => ({ name })), comments: s.issues[n].comments.map((body) => ({ body })) });
const all = (flag) => a.flatMap((v, i) => (v === flag ? [a[i + 1]] : []));
const it = s.issues[a[2]];
if (['edit', 'comment', 'close'].includes(a[1])) s.writes.push(a.slice(0, 3).join(' '));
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
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(s));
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
  return { repo, other, git, advance, state, save, load, issue, pr, cli };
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
  for (const file of ['a.txt', 'b.txt', 'sub/new.txt', 'link.txt']) theirs(file, 'merged\n');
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
  assert.match(r.stderr, /되돌리지 못했다: sub\/new\.txt/);
});

test('sync-base: 받아올 내용과 같은 파일만 있거나 로컬 커밋이 충돌 없이 얹히면 최신화한다', (t) => {
  const { r, repo, git } = diverged(t, ({ repo: at, git: g, mine }) => {
    mine('mine.txt', 'local\n');
    g(at, 'add', 'mine.txt');
    g(at, 'commit', '-qm', 'local');
    mine('a.txt', 'merged\n');
    mine('link.txt', 'merged\n');
  });
  assert.equal(r.json.ok, true, r.stderr);
  assert.deepEqual(r.json.discarded.sort(), ['a.txt', 'link.txt']);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  assert.equal(git(repo, 'rev-list', '--count', 'origin/main..HEAD'), '1');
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
  assert.deepEqual(w.load().writes, []);
  assert.deepEqual(results(w.cli('external-merged', '20', '29')), { 20: 'open' }, '번호를 주면 그 이슈만 본다');
});

test('external-merged: 전체 목록에서 빠진 열린 PR 도 찾고, 열린 PR 을 다 보지 못하면 닫지 않는다', (t) => {
  for (const rest of [false, true]) {
    const w = world(t);
    const check = (expected, reason) => {
      w.save();
      for (const args of [[], ['--close', '20:120']]) {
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
    assert.deepEqual(results(w.cli('external-merged', '--close', '20:120')), { 20: 'closed' }, '열린 PR 을 다 봤으면 닫는다');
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
  assert.deepEqual(results(w.cli('external-merged', '--close', '20:120')), { 20: 'kept' });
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
  const first = w.cli('external-merged', '--close', '20:120', '22:999');
  assert.equal(first.code, 1);
  assert.deepEqual(results(first), { 20: 'failed', 22: 'kept' });
  assert.match(first.by[22].reasons[0], /PR #122/);

  Object.assign(w.state, w.load(), { fail: [] });
  w.save();
  const r = w.cli('external-merged', '--close', '#20:#120');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(results(r), { 20: 'closed' });
  const { issues } = w.load();
  assert.deepEqual([issues[20].state, issues[20].labels, issues[20].comments.length], ['CLOSED', ['status:close'], 1]);
  assert.match(issues[20].comments[0], /PR #120 [\s\S]*c{40}[\s\S]*통합 검증을 거치지 않았습니다/);
  assert.deepEqual([issues[21].state, issues[22].state, issues[22].comments], ['OPEN', 'OPEN', []]);

  assert.deepEqual(results(w.cli('external-merged', '--close', '20:120')), { 20: 'kept' }, '닫힌 이슈는 다시 건드리지 않는다');
  assert.equal(w.load().issues[20].comments.length, 1);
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
    ['external-merged', '20:120'], ['sync-base', '--dry-run']]) {
    assert.equal(w.cli(...args).code, 2, args.join(' '));
  }
  assert.equal(existsSync(path.join(w.repo, '.git', 'samsara')), false);
});
