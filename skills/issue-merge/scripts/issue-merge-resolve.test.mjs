import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordResolverPass } from './issue-merge-resolver.mjs';

/*
 * 이슈 #150. resolve 가 충돌 종류·공통 조상·반대편 커밋을 알려 주고,
 * 삭제가 섞인 충돌을 사람 결정 없이 커밋하지 않는지 임시 저장소로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
});
const scratch = mkdtempSync(path.join(tmpdir(), 'issue-merge-resolve-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function sh(cwd, cmd, ...args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function commitAll(cwd, msg) {
  sh(cwd, 'git', 'add', '-A');
  sh(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);
}

function write(dir, file, text) {
  writeFileSync(path.join(dir, file), text);
}

const resolved = new Set();

function resolve(root, ...args) {
  // resolver 대역: 워크트리의 첫 --continue 앞에서, 해소를 마치고 정상 완료했다고 기록한다. 이 기록이 없으면 --continue 가 진행하지 않는다.
  const wt = args[args.indexOf('--worktree') + 1];
  if (args.includes('--continue') && !resolved.has(wt)) {
    resolved.add(wt);
    recordResolverPass(wt, 'claude');
  }
  const r = spawnSync('node', [SCRIPT, 'resolve', ...args], { cwd: root, encoding: 'utf8' });
  return { code: r.status, json: JSON.parse(r.stdout), stderr: r.stderr };
}

/** 해소를 마친 상태로 만든다. api.js 는 text 로 쓰고 나머지 충돌은 정한 대로 add·rm 한다. */
function settle(wt, apiText) {
  write(wt, 'api.js', apiText);
  write(wt, 'new.js', 'export const n = "both";\n');
  write(wt, 'yarn.lock', 'lock regenerated\n');
  sh(wt, 'git', 'rm', '-q', 'lib.js');
  sh(wt, 'git', 'add', 'api.js', 'new.js', 'yarn.lock', 'util.js');
}

function setup() {
  const tmp = mkdtempSync(path.join(scratch, 'issue-merge-resolve-'));
  const origin = path.join(tmp, 'origin.git');
  const root = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'repo-issue-1');
  sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'git', 'clone', '-q', origin, root);
  sh(root, 'git', 'checkout', '-q', '-b', 'main');

  write(root, 'api.js', 'export function fetchUser(id) {\n  return http.get(`/users/${id}`);\n}\n');
  write(root, 'lib.js', 'export const a = 1;\n');
  write(root, 'util.js', 'export const u = 1;\n');
  write(root, 'yarn.lock', 'lock 1\n');
  write(root, 'use.js', 'import { fetchUser } from "./api.js";\nfetchUser(1);\n');
  commitAll(root, 'base');
  sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
  sh(root, 'git', 'remote', 'set-head', 'origin', 'main');

  sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/1-x', wt);
  write(wt, 'api.js', 'export function fetchUser(id, opts) {\n  return http.get(`/users/${id}`, opts);\n}\n');
  rmSync(path.join(wt, 'lib.js'));
  write(wt, 'util.js', 'export const u = 2;\n');
  write(wt, 'new.js', 'export const n = "branch";\n');
  write(wt, 'yarn.lock', 'lock branch\n');
  commitAll(wt, 'feat: opts');

  write(root, 'api.js', 'export function fetchUser(id) {\n  return http.get(`/v2/users/${id}`);\n}\n');
  write(root, 'lib.js', 'export const a = 2;\n');
  rmSync(path.join(root, 'util.js'));
  write(root, 'new.js', 'export const n = "main";\n');
  write(root, 'yarn.lock', 'lock main\n');
  commitAll(root, 'feat(#2): v2 경로');
  sh(root, 'git', 'push', '-q', 'origin', 'main');

  return { tmp, root, wt, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

test('resolve 는 충돌 종류를 stage 로 구분하고 공통 조상과 반대편 커밋을 보여 준다', () => {
  const { root, wt, cleanup } = setup();
  try {
    const { code, json } = resolve(root, '--worktree', wt);
    assert.equal(code, 1);
    const kinds = Object.fromEntries(json.conflicts.map((c) => [c.path, c.kind]));
    assert.deepEqual(kinds, {
      'api.js': 'content',
      'lib.js': 'deleted-by-us',
      'new.js': 'both-added',
      'util.js': 'deleted-by-them',
      'yarn.lock': 'generated',
    });
    assert.match(readFileSync(path.join(wt, 'api.js'), 'utf8'), /^\|\|\|\|\|\|\| /m, '공통 조상 구간이 있다');
    const api = json.conflicts.find((c) => c.path === 'api.js');
    assert.equal(api.hunks.length, 1);
    assert.equal(api.incoming.length, 1);
    assert.match(api.incoming[0], /feat\(#2\): v2 경로$/);
  } finally {
    cleanup();
  }
});

test('--continue 는 삭제형 충돌이 남아 있으면 커밋하지 않는다', () => {
  const { root, wt, cleanup } = setup();
  try {
    resolve(root, '--worktree', wt);
    write(wt, 'api.js', 'export function fetchUser(id, opts) {\n  return http.get(`/v2/users/${id}`, opts);\n}\n');
    write(wt, 'new.js', 'export const n = "both";\n');
    write(wt, 'yarn.lock', 'lock regenerated\n');

    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1);
    assert.equal(json.committed, false);
    assert.deepEqual(json.remaining.map((f) => f.path).sort(), ['lib.js', 'util.js']);
    assert.ok(existsSync(path.join(wt, '.git')), '워크트리는 그대로다');
  } finally {
    cleanup();
  }
});

test('--continue 는 추적 중인 파일의 수정을 담고 검사 산출물은 커밋하지 않는다', () => {
  const { root, wt, cleanup } = setup();
  try {
    resolve(root, '--worktree', wt);
    write(wt, 'api.js', 'export function fetchUser(id, opts) {\n  return http.get(`/v2/users/${id}`, opts);\n}\n');
    write(wt, 'new.js', 'export const n = "both";\n');
    write(wt, 'yarn.lock', 'lock regenerated\n');
    sh(wt, 'git', 'rm', '-q', 'lib.js');
    sh(wt, 'git', 'add', 'util.js');
    write(wt, 'use.js', 'import { fetchUser } from "./api.js";\nfetchUser(1, {});\n');
    write(wt, 'tsc-output.log', 'scratch from a check run\n');

    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
    const tracked = sh(wt, 'git', 'ls-files').split('\n');
    assert.ok(!tracked.includes('tsc-output.log'), '검사 산출물은 커밋되지 않는다');
    assert.ok(!tracked.includes('lib.js'), 'git rm 한 결정이 반영된다');
    assert.match(readFileSync(path.join(wt, 'api.js'), 'utf8'), /\/v2\/users\/\$\{id\}`, opts/);
    assert.match(sh(wt, 'git', 'show', 'HEAD:use.js'), /fetchUser\(1, \{\}\)/, '충돌 없는 파일의 의미 충돌 수정도 커밋된다');
    assert.equal(sh(wt, 'git', 'status', '--porcelain'), '?? tsc-output.log');

    const again = resolve(root, '--worktree', wt);
    assert.equal(again.json.started, true, '검사 산출물이 남아 있어도 다시 시작할 수 있다');
  } finally {
    cleanup();
  }
});

test('--continue 는 git add 한 파일에 공통 조상·구분·끝 마커가 남아 있으면 커밋하지 않는다', () => {
  const { root, wt, cleanup } = setup();
  try {
    resolve(root, '--worktree', wt);
    const head = sh(wt, 'git', 'rev-parse', 'HEAD');
    settle(wt, 'export function fetchUser(id, opts) {\n||||||| base\n  return http.get(`/v2/users/${id}`, opts);\n=======\n}\n>>>>>>> origin/main\n');

    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1);
    assert.equal(json.committed, false);
    assert.deepEqual(json.remaining.map((f) => [f.path, f.markers]), [['api.js', [2, 4, 6]]]);
    assert.equal(sh(wt, 'git', 'rev-parse', 'HEAD'), head, '커밋하지 않았다');

    write(wt, 'api.js', 'export function fetchUser(id, opts) {\n  return http.get(`/v2/users/${id}`, opts);\n}\n');
    sh(wt, 'git', 'add', 'api.js');
    const done = resolve(root, '--worktree', wt, '--continue');
    assert.equal(done.code, 0, JSON.stringify(done.json));
    assert.equal(done.json.committed, true);
  } finally {
    cleanup();
  }
});

/** guide.md 를 base·branch·main 내용으로 만들고 a.txt 를 충돌시킨 뒤 a.txt 를 해소해 둔다. */
function docWorld(base, branch, main, conflicts = ['a.txt'], before = () => {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-doc-markers-'));
  const origin = path.join(tmp, 'origin.git');
  const root = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'repo-issue-4');
  sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'git', 'clone', '-q', origin, root);
  sh(root, 'git', 'checkout', '-q', '-b', 'main');
  write(root, 'guide.md', base);
  write(root, 'a.txt', 'base\n');
  commitAll(root, 'base');
  sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
  sh(root, 'git', 'remote', 'set-head', 'origin', 'main');
  sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/4-x', wt);
  write(wt, 'guide.md', branch);
  write(wt, 'a.txt', 'branch\n');
  commitAll(wt, 'branch');
  write(root, 'guide.md', main);
  write(root, 'a.txt', 'main\n');
  commitAll(root, 'main');
  sh(root, 'git', 'push', '-q', 'origin', 'main');
  before(wt);
  const started = resolve(root, '--worktree', wt);
  assert.deepEqual(started.json.conflicts.map((c) => c.path), conflicts);
  write(wt, 'a.txt', 'both\n');
  sh(wt, 'git', 'add', 'a.txt');
  return { root, wt, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

const EXAMPLE = '예시:\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main\n';

test('--continue 는 양쪽 원본에 원래 있던 마커 모양 줄을 남은 충돌로 보지 않는다', () => {
  const { root, wt, cleanup } = docWorld(`top\n${EXAMPLE}bottom\n`, `top\n${EXAMPLE}bottom by branch\n`, `top by main\n${EXAMPLE}bottom\n`);
  try {
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    cleanup();
  }
});

test('--continue 는 양쪽이 서로 다른 곳에 새로 넣은 마커 모양 예시도 남은 충돌로 보지 않는다', () => {
  const pad = Array.from({ length: 8 }, (_, i) => `line ${i}`).join('\n');
  const { root, wt, cleanup } = docWorld(`top\n${pad}\nbottom\n`, `top\n${EXAMPLE}${pad}\nbottom\n`, `top\n${pad}\n${EXAMPLE}bottom\n`);
  try {
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    cleanup();
  }
});

test('--continue 는 양쪽이 똑같이 넣은 예시가 있어도 git add 한 파일의 남은 충돌 마커를 거부한다', () => {
  const { root, wt, cleanup } = docWorld('top\nbottom\n', `top\n${EXAMPLE}b1\n`, `top\n${EXAMPLE}b2\n`, ['a.txt', 'guide.md']);
  try {
    write(wt, 'guide.md', `top\n${EXAMPLE}b1\n=======\nb2\n>>>>>>> origin/main\n`);
    sh(wt, 'git', 'add', 'guide.md');

    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1, JSON.stringify(json));
    assert.deepEqual(json.remaining.map((f) => [f.path, f.markers]), [['guide.md', [9, 11]]]);
  } finally {
    cleanup();
  }
});

test('--continue 는 git add 한 1MB 초과 충돌 파일에 남은 마커도 거부한다', () => {
  const body = 'x'.repeat(80).concat('\n').repeat(14000);
  const { root, wt, cleanup } = docWorld(`${body}end\n`, `${body}branch\n`, `${body}main\n`, ['a.txt', 'guide.md']);
  try {
    write(wt, 'guide.md', `${body}branch\n=======\nmain\n`);
    sh(wt, 'git', 'add', 'guide.md');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1, JSON.stringify(json));
    assert.deepEqual(json.remaining.map((f) => [f.path, f.markers]), [['guide.md', [14002]]]);
  } finally {
    cleanup();
  }
});

test('--continue 는 diff 설정이나 정렬에 흔들리지 않고 git add 한 파일의 남은 마커를 거부한다', () => {
  const cases = [
    {
      name: '-diff 속성',
      docs: ['top\nmid\nbottom\n', 'top\nB\nbottom\n', 'top\nM\nbottom\n'],
      prepare: (wt) => writeFileSync(path.join(sh(wt, 'git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'attributes'), 'guide.md -diff\n'),
      resolved: 'top\nB\n=======\nM\nbottom\n',
    },
    {
      name: 'diff.interHunkContext',
      docs: ['top\nl2\nl3\nmid\nbottom\n', 'TOP\nl2\nl3\nB\nbottom\n', 'top\nl2\nl3\nM\nbottom\n'],
      prepare: (wt) => sh(wt, 'git', 'config', 'diff.interHunkContext', '10'),
      resolved: 'TOP\nl2\nl3\nB\n=======\nM\nbottom\n',
    },
    {
      name: 'conflict-marker-size 로 늘린 마커',
      docs: ['top\nmid\nbottom\n', 'top\nB\nbottom\n', 'top\nM\nbottom\n'],
      prepare: (wt) => writeFileSync(path.join(sh(wt, 'git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'attributes'), 'guide.md conflict-marker-size=32\n'),
      resolved: `top\nB\n${'='.repeat(32)}\nM\nbottom\n`,
    },
    {
      name: '같은 모양 줄 옆의 구분선',
      docs: ['p\nx\n=======\n', 'p\nx1\n=======\n', 'p\nx2\n=======\n'],
      prepare: () => {},
      resolved: 'p\nx1\n=======\nx2\n=======\n',
    },
  ];
  for (const c of cases) {
    const { root, wt, cleanup } = docWorld(...c.docs, ['a.txt', 'guide.md'], c.prepare);
    try {
      write(wt, 'guide.md', c.resolved);
      sh(wt, 'git', 'add', 'guide.md');
      const { code, json } = resolve(root, '--worktree', wt, '--continue');
      assert.equal(code, 1, `${c.name}: ${JSON.stringify(json)}`);
      assert.deepEqual(json.remaining.map((f) => f.path), ['guide.md'], c.name);
    } finally {
      cleanup();
    }
  }
});

test('--continue 는 충돌 없이 합쳐진 파일과 마커 길이가 아닌 밑줄을 남은 충돌로 보지 않는다', () => {
  const section = 'Title\n=======\nbody\n';
  const { root, wt, cleanup } = docWorld(`intro\n${section}tail\n`, 'intro\ntail\n', 'intro\ntail\nmain\n');
  try {
    write(wt, 'a.txt', 'Heading both\n============\n');
    sh(wt, 'git', 'add', 'a.txt');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    cleanup();
  }
});

test('--continue 는 한쪽이 지운 예시를 다른 쪽에서 고쳐 남긴 해소를 막지 않는다', () => {
  const doc = (inner) => `top\n예시:\n<<<<<<< HEAD\n${inner}\n=======\ntheirs\n>>>>>>> main\nbottom\n`;
  const { root, wt, cleanup } = docWorld(doc('ours'), 'top\nbottom\n', doc('ours fixed'), ['a.txt', 'guide.md']);
  try {
    write(wt, 'guide.md', doc('ours fixed'));
    sh(wt, 'git', 'add', 'guide.md');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    cleanup();
  }
});

test('--continue 는 core.commentChar 를 바꾼 저장소에서도 git add 한 충돌 파일의 남은 마커를 거부한다', () => {
  const { root, wt, cleanup } = docWorld('top\nmid\nbottom\n', 'top\nB\nbottom\n', 'top\nM\nbottom\n', ['a.txt', 'guide.md'],
    (w) => sh(w, 'git', 'config', 'core.commentChar', ';'));
  try {
    write(wt, 'guide.md', 'top\nB\n=======\nM\nbottom\n');
    sh(wt, 'git', 'add', 'guide.md');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1, JSON.stringify(json));
    assert.deepEqual(json.remaining.map((f) => f.path), ['guide.md']);
  } finally {
    cleanup();
  }
});

test('--continue 는 이름 변경 충돌을 git add 한 파일의 남은 마커도 거부한다', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-rename-markers-'));
  try {
    const origin = path.join(tmp, 'origin.git');
    const root = path.join(tmp, 'repo');
    const wt = path.join(tmp, 'repo-issue-5');
    sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
    sh(tmp, 'git', 'clone', '-q', origin, root);
    sh(root, 'git', 'checkout', '-q', '-b', 'main');
    write(root, 'old.md', 'one\ntwo\nthree\nfour\nfive\n');
    commitAll(root, 'base');
    sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
    sh(root, 'git', 'remote', 'set-head', 'origin', 'main');
    sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/5-x', wt);
    sh(wt, 'git', 'mv', 'old.md', 'new.md');
    write(wt, 'new.md', 'one\ntwo\nTHREE-branch\nfour\nfive\n');
    commitAll(wt, 'rename and edit');
    write(root, 'old.md', 'one\ntwo\nTHREE-main\nfour\nfive\n');
    commitAll(root, 'edit');
    sh(root, 'git', 'push', '-q', 'origin', 'main');

    assert.deepEqual(resolve(root, '--worktree', wt).json.conflicts.map((c) => c.path), ['new.md']);
    sh(wt, 'git', 'add', 'new.md');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 1, JSON.stringify(json));
    assert.deepEqual(json.remaining.map((f) => f.path), ['new.md']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('--continue 는 이름 변경 충돌에서 반대쪽이 넣은 마커 모양 제목 밑줄을 남은 마커로 보지 않는다', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-rename-heading-'));
  try {
    const origin = path.join(tmp, 'origin.git');
    const root = path.join(tmp, 'repo');
    const wt = path.join(tmp, 'repo-issue-6');
    sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
    sh(tmp, 'git', 'clone', '-q', origin, root);
    sh(root, 'git', 'checkout', '-q', '-b', 'main');
    write(root, 'old.md', 'one\ntwo\nthree\nfour\nfive\n');
    commitAll(root, 'base');
    sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
    sh(root, 'git', 'remote', 'set-head', 'origin', 'main');
    sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/6-x', wt);
    sh(wt, 'git', 'mv', 'old.md', 'new.md');
    write(wt, 'new.md', 'one\ntwo\nTHREE-branch\nfour\nfive\n');
    commitAll(wt, 'rename and edit');
    write(root, 'old.md', 'one\ntwo\nTHREE-main\nfour\nfive\n\nInstall\n=======\nrun it\n');
    commitAll(root, 'edit and add section');
    sh(root, 'git', 'push', '-q', 'origin', 'main');

    assert.deepEqual(resolve(root, '--worktree', wt).json.conflicts.map((c) => c.path), ['new.md']);
    write(wt, 'new.md', 'one\ntwo\nTHREE-branch-and-main\nfour\nfive\n\nInstall\n=======\nrun it\n');
    sh(wt, 'git', 'add', 'new.md');
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('--continue 는 git 이 충돌 없이 합친 1MB 초과 파일 때문에 막히지 않는다', () => {
  const big = (head, tail) => `${head}\n${'x'.repeat(80).concat('\n').repeat(14000)}${tail}\n`;
  const { root, wt, cleanup } = docWorld(big('top', 'bottom'), big('top', 'bottom by branch'), big('top by main', 'bottom'));
  try {
    const { code, json } = resolve(root, '--worktree', wt, '--continue');
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.committed, true);
  } finally {
    cleanup();
  }
});

test('git 사용자 정보가 없으면 resolve 는 merge 를 시작하지 않고 그 원인을 먼저 알린다', () => {
  const { tmp, root, wt, cleanup } = setup();
  try {
    // 호스트 이름으로 주소를 짐작하지 않게 해 기계와 무관하게 사용자 정보가 없는 상태를 만든다.
    write(tmp, 'gitconfig', '[user]\n\tuseConfigOnly = true\n');
    const env = { ...process.env, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig') };
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[k];
    const r = spawnSync('node', [SCRIPT, 'resolve', '--worktree', wt], { cwd: root, encoding: 'utf8', env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^✗ git 사용자 정보\(user\.name·user\.email\)가 없어/);
    assert.ok(!existsSync(path.join(sh(wt, 'git', 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')), 'merge 를 시작하지 않았다');
  } finally {
    cleanup();
  }
});

function mergeEvidence(wt) {
  return path.join(sh(wt, 'git', 'rev-parse', '--absolute-git-dir'), 'samsara', 'merge-conflicts.json');
}

function evidenceWorld() {
  const tmp = mkdtempSync(path.join(scratch, 'issue-merge-evidence-'));
  const origin = path.join(tmp, 'origin.git');
  const root = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'repo-issue-7');
  const conflicts = ['space name.txt', 'tab\tname.txt', 'line\nname.txt'];
  sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'git', 'clone', '-q', origin, root);
  sh(root, 'git', 'checkout', '-q', '-b', 'main');
  for (const file of conflicts) write(root, file, 'base\n');
  write(root, 'automatic.txt', 'base\n');
  commitAll(root, 'base');
  sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
  sh(root, 'git', 'remote', 'set-head', 'origin', 'main');
  sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  for (const file of conflicts) write(wt, file, 'branch\n');
  commitAll(wt, 'branch');
  for (const file of conflicts) write(root, file, 'main\n');
  write(root, 'automatic.txt', 'automatically merged\n');
  commitAll(root, 'main');
  sh(root, 'git', 'push', '-q', 'origin', 'main');
  return { root, wt, conflicts, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

function strings(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

test('resolve 는 최초 충돌 경로와 병합 식별자를 워크트리별 증거에 보존한다', () => {
  const { root, wt, conflicts, cleanup } = evidenceWorld();
  try {
    const started = resolve(root, '--worktree', wt);
    assert.equal(started.code, 1, JSON.stringify(started.json));
    assert.deepEqual(started.json.conflicts.map((c) => c.path).sort(), [...conflicts].sort());
    const file = mergeEvidence(wt);
    assert.ok(existsSync(file), '최초 충돌 증거가 있어야 한다');
    const before = readFileSync(file, 'utf8');
    const values = strings(JSON.parse(before));
    for (const value of [...conflicts, wt, 'feat/7-x', sh(wt, 'git', 'rev-parse', 'HEAD'), sh(wt, 'git', 'rev-parse', 'MERGE_HEAD')]) {
      assert.ok(values.includes(value), `증거에 ${JSON.stringify(value)}가 있어야 한다`);
    }
    assert.ok(!values.includes('automatic.txt'), '자동 병합 파일은 최초 충돌이 아니다');
    assert.ok(!existsSync(path.join(sh(root, 'git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'samsara', 'merge-conflicts.json')));

    write(wt, conflicts[0], 'resolved\n');
    sh(wt, 'git', 'add', '--', conflicts[0]);
    const resumed = resolve(root, '--worktree', wt);
    assert.equal(resumed.json.alreadyInProgress, true);
    assert.equal(readFileSync(file, 'utf8'), before, '재접속은 최초 증거를 덮어쓰지 않는다');
  } finally {
    cleanup();
  }
});

test('rerere.autoupdate 가 켜져도 resolver 는 저장된 해소를 stage 하지 않는다', () => {
  const { root, wt, conflicts, cleanup } = evidenceWorld();
  try {
    sh(wt, 'git', 'config', 'rerere.enabled', 'true');
    sh(wt, 'git', 'config', 'rerere.autoupdate', 'true');
    const first = spawnSync('git', ['merge', '--no-edit', 'origin/main'], { cwd: wt, encoding: 'utf8' });
    assert.equal(first.status, 1);
    for (const file of conflicts) write(wt, file, 'saved resolution\n');
    sh(wt, 'git', 'add', '--', ...conflicts);
    sh(wt, 'git', 'rerere');
    sh(wt, 'git', 'merge', '--abort');

    const started = spawnSync('node', [SCRIPT, 'resolve', '--worktree', wt], { cwd: root, encoding: 'utf8' });
    assert.ok(existsSync(path.join(sh(wt, 'git', 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')), 'rerere 해소 후에도 검토할 병합이 진행 중이어야 한다');
    const index = sh(wt, 'git', 'ls-files', '--unmerged', '-z');
    for (const file of conflicts) {
      assert.ok(index.split('\0').some((entry) => entry.slice(entry.indexOf('\t') + 1) === file), `${JSON.stringify(file)}가 운영자의 stage 전에 미해소 상태여야 한다`);
    }
    for (const file of conflicts) assert.equal(readFileSync(path.join(wt, file), 'utf8'), 'saved resolution\n');
    assert.equal(started.status, 1, started.stderr);
    assert.deepEqual(JSON.parse(started.stdout).conflicts.map((c) => c.path).sort(), [...conflicts].sort());
    assert.ok(existsSync(mergeEvidence(wt)), 'rerere 가 적용돼도 최초 충돌 증거를 기록한다');
  } finally {
    cleanup();
  }
});

test('외부 병합에 재접속해도 이미 stage 된 경로의 최초 충돌 증거를 만들어 내지 않는다', () => {
  const { root, wt, conflicts, cleanup } = evidenceWorld();
  try {
    const external = spawnSync('git', ['merge', '--no-edit', 'origin/main'], { cwd: wt, encoding: 'utf8' });
    assert.equal(external.status, 1);
    write(wt, conflicts[0], 'resolved\n');
    sh(wt, 'git', 'add', '--', conflicts[0]);
    assert.ok(!existsSync(mergeEvidence(wt)));
    const resumed = resolve(root, '--worktree', wt);
    assert.equal(resumed.json.alreadyInProgress, true);
    assert.ok(!existsSync(mergeEvidence(wt)), '기존 병합의 과거 충돌을 추정해 기록하지 않는다');
  } finally {
    cleanup();
  }
});

function seedEvidenceIfMissing(file) {
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"stale":true}\n');
  }
}

test('새 관리 병합은 이전 증거를 사용하지 않는다', () => {
  const { root, wt, cleanup } = evidenceWorld();
  try {
    const file = mergeEvidence(wt);
    seedEvidenceIfMissing(file);
    assert.equal(resolve(root, '--worktree', wt).code, 1);
    assert.ok(existsSync(file), '새 병합의 최초 충돌 증거가 있어야 한다');
    assert.notDeepEqual(JSON.parse(readFileSync(file, 'utf8')), { stale: true });
  } finally {
    cleanup();
  }
});

test('resolve --abort 는 병합 증거를 정리한다', () => {
  const { root, wt, cleanup } = evidenceWorld();
  try {
    assert.equal(resolve(root, '--worktree', wt).code, 1);
    const file = mergeEvidence(wt);
    seedEvidenceIfMissing(file);
    const aborted = resolve(root, '--worktree', wt, '--abort');
    assert.equal(aborted.code, 0, JSON.stringify(aborted.json));
    assert.equal(aborted.json.aborted, true);
    assert.ok(!existsSync(file), '중단된 병합의 증거를 정리한다');
  } finally {
    cleanup();
  }
});

test('같은 부모의 새 병합에도 이전과 다른 인스턴스의 증거를 기록한다', () => {
  const { root, wt, cleanup } = evidenceWorld();
  try {
    assert.equal(resolve(root, '--worktree', wt).code, 1);
    const file = mergeEvidence(wt);
    assert.ok(existsSync(file), '최초 병합의 증거가 있어야 한다');
    const before = readFileSync(file, 'utf8');
    const head = sh(wt, 'git', 'rev-parse', 'HEAD');
    const incoming = sh(wt, 'git', 'rev-parse', 'MERGE_HEAD');
    const aborted = resolve(root, '--worktree', wt, '--abort');
    assert.equal(aborted.code, 0, JSON.stringify(aborted.json));
    assert.equal(aborted.json.aborted, true);
    assert.ok(!existsSync(file), '중단된 병합의 증거를 정리한다');
    assert.equal(resolve(root, '--worktree', wt).code, 1);
    assert.equal(sh(wt, 'git', 'rev-parse', 'HEAD'), head);
    assert.equal(sh(wt, 'git', 'rev-parse', 'MERGE_HEAD'), incoming);
    assert.notEqual(readFileSync(file, 'utf8'), before, '같은 부모라도 다른 병합 인스턴스로 식별한다');
  } finally {
    cleanup();
  }
});

test('resolve --continue 성공은 최초 충돌 증거를 정리한다', () => {
  const { root, wt, conflicts, cleanup } = evidenceWorld();
  try {
    assert.equal(resolve(root, '--worktree', wt).code, 1);
    const file = mergeEvidence(wt);
    seedEvidenceIfMissing(file);
    for (const conflict of conflicts) write(wt, conflict, 'resolved\n');
    sh(wt, 'git', 'add', '--', ...conflicts);
    const done = resolve(root, '--worktree', wt, '--continue');
    assert.equal(done.code, 0, JSON.stringify(done.json));
    assert.equal(done.json.committed, true);
    assert.ok(!existsSync(file), '완료된 병합의 증거를 정리한다');
  } finally {
    cleanup();
  }
});

test('이름 변경 충돌은 한쪽에만 있는 경로로 분류하고 커밋하지 않는다', () => {
  const tmp = mkdtempSync(path.join(scratch, 'issue-merge-rename-'));
  try {
    const origin = path.join(tmp, 'origin.git');
    const root = path.join(tmp, 'repo');
    const wt = path.join(tmp, 'repo-issue-3');
    sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
    sh(tmp, 'git', 'clone', '-q', origin, root);
    sh(root, 'git', 'checkout', '-q', '-b', 'main');
    write(root, 'old.txt', 'one\ntwo\nthree\n');
    commitAll(root, 'base');
    sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
    sh(root, 'git', 'remote', 'set-head', 'origin', 'main');
    sh(root, 'git', 'worktree', 'add', '-q', '-b', 'feat/3-x', wt);
    sh(wt, 'git', 'mv', 'old.txt', 'ours.txt');
    commitAll(wt, 'rename ours');
    sh(root, 'git', 'mv', 'old.txt', 'theirs.txt');
    commitAll(root, 'rename theirs');
    sh(root, 'git', 'push', '-q', 'origin', 'main');

    const { json } = resolve(root, '--worktree', wt);
    const kinds = Object.fromEntries(json.conflicts.map((c) => [c.path, c.kind]));
    assert.deepEqual(kinds, { 'old.txt': 'both-deleted', 'ours.txt': 'added-by-us', 'theirs.txt': 'added-by-them' });

    const cont = resolve(root, '--worktree', wt, '--continue');
    assert.equal(cont.code, 1);
    assert.equal(cont.json.committed, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
