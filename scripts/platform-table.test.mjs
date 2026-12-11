import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #220 D56. docs/platforms.md 의 저장소 검사 행을 실측으로 쓰고, 행의 테스트 파일 수·코드 트리가 HEAD 와 어긋나면 --check 가 exit 1 이다.
 * 임시 저장소에 docs/platforms.md, 테스트 파일, 결과만 내는 verify-distribution 을 두고 검사한다.
 */

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'platform-table.mjs');
const LABEL = `${os.type()} ${os.machine()}`;
const TABLE = 'docs/platforms.md';

function repo(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'platform-table-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8', input: '' }).trim();
  const write = (file, text) => writeFileSync(path.join(root, file), text);
  const table = () => readFileSync(path.join(root, TABLE), 'utf8');
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(path.join(root, 'a'));
  mkdirSync(path.join(root, 'scripts'));
  mkdirSync(path.join(root, 'docs'));
  write('a/one.test.mjs', "import test from 'node:test';\ntest('하나', () => {});\n");
  write('a/two.test.mjs', "import test from 'node:test';\ntest('둘', () => {});\n");
  write('scripts/verify-distribution.mjs', "console.log(JSON.stringify({ results: [{ status: 'pass', t: [] }] }));\n");
  write(TABLE, `| 플랫폼 | 결과 | 확인한 내용 |\n| --- | --- | --- |\n| ${LABEL} · 저장소 검사 | 확인 | 이전 값 |\n`);
  git('add', '-A');
  git('commit', '-qm', 'base');
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
  const measure = () => {
    const res = run();
    git('commit', '-qam', 'measure');
    return res;
  };
  return { root, git, write, table, run, measure, check: () => run('--check') };
}

test('측정한 행은 --check 를 통과한다', (t) => {
  const r = repo(t);
  const res = r.measure();
  assert.equal(res.status, 0, res.stderr);
  assert.match(r.table(), new RegExp(`^\\| ${LABEL} · 저장소 검사 \\| 확인 \\| 기준 커밋 \`[0-9a-f]{7}\`, 코드 트리 \`[0-9a-f]{12}\`\\. 전체 \`\\*\\.test\\.mjs\` 2개 파일 2건 중 2 통과, 실패 0, skip 0\\.`, 'm'));
  const check = r.check();
  assert.equal(check.status, 0, check.stdout);
});

test('측정 뒤 테스트 파일이 늘면 exit 1 이다', (t) => {
  const r = repo(t);
  r.measure();
  r.write('a/three.test.mjs', '');
  r.git('add', '-A');
  r.git('commit', '-qm', 'more tests');
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /테스트 파일 수가 다르다: docs\/platforms\.md 2, HEAD 3/);
  assert.match(res.stdout, /코드 트리가 다르다/);
});

test('squash merge 처럼 측정한 커밋이 사라져도 코드 트리가 같으면 통과한다', (t) => {
  const r = repo(t);
  r.measure();
  const measured = r.table().match(/기준 커밋 `([0-9a-f]{7})`/)[1];
  const squashed = r.git('commit-tree', 'HEAD^{tree}', '-m', 'squash');
  r.git('reset', '-q', '--hard', squashed);
  r.git('reflog', 'expire', '--expire=now', '--all');
  r.git('gc', '-q', '--prune=now');
  assert.notEqual(spawnSync('git', ['cat-file', '-e', `${measured}^{commit}`], { cwd: r.root }).status, 0, '측정한 커밋이 남아 있다');
  const res = r.check();
  assert.equal(res.status, 0, res.stdout);
});

test('측정 결과가 실패로 적혀 있으면 exit 1 이다', (t) => {
  const r = repo(t);
  r.measure();
  r.write(TABLE, r.table().replace('| 확인 |', '| 실패 |'));
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /측정 결과가 확인이 아니다/);
});

test('여러 플랫폼 행 중 하나만 어긋나도 exit 1 이고 그 행을 밝힌다', (t) => {
  const r = repo(t);
  r.measure();
  r.write(TABLE, `${r.table()}| Other arch · 저장소 검사 | 확인 | 코드 트리 \`000000000000\`. 전체 \`*.test.mjs\` 9개 파일 |\n`);
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /Other arch · 저장소 검사: 테스트 파일 수가 다르다: docs\/platforms\.md 9, HEAD 2/);
  assert.doesNotMatch(res.stdout, new RegExp(`${LABEL} · 저장소 검사:`));
});

test('측정 중 취소된 테스트가 있으면 행을 실패로 쓰고 exit 1 이다', (t) => {
  const r = repo(t);
  r.write('a/one.test.mjs', "import test from 'node:test';\ntest('끝나지 않음', { timeout: 50 }, () => new Promise(() => {}));\n");
  r.git('commit', '-qam', 'cancel');
  const res = r.run();
  assert.equal(res.status, 1, res.stderr);
  assert.match(r.table(), new RegExp(`^\\| ${LABEL} · 저장소 검사 \\| 실패 \\| .*실패 0, 취소 1`, 'm'));
});

test('기본 브랜치에서 갈라진 HEAD 는 측정한 기본 브랜치 커밋을 함께 적고, 기본 브랜치 위면 적지 않는다', (t) => {
  const r = repo(t);
  const base = r.git('rev-parse', '--short=7', 'HEAD');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  r.run();
  assert.doesNotMatch(r.table(), /에 이 브랜치를 얹은 커밋/);
  r.write('a/one.test.mjs', "import test from 'node:test';\ntest('하나 바뀜', () => {});\n");
  r.git('commit', '-qam', 'branch work');
  r.run();
  assert.match(r.table(), new RegExp(`기준 커밋 \`[0-9a-f]{7}\`\\(main \`${base}\` 에 이 브랜치를 얹은 커밋\\), 코드 트리`));
});

test('기본 브랜치와 공통 조상이 없어도 측정한 행을 쓴다', (t) => {
  const r = repo(t);
  const orphan = r.git('commit-tree', r.git('hash-object', '-t', 'tree', '-w', '--stdin'), '-m', 'unrelated');
  r.git('update-ref', 'refs/remotes/origin/main', orphan);
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr);
  assert.match(r.table(), /\| 확인 \| 기준 커밋 `[0-9a-f]{7}`, 코드 트리/);
});

test('README 와 표 문서만 바꾼 커밋은 --check 를 통과하고, 다른 문서를 바꾸면 exit 1 이다', (t) => {
  const r = repo(t);
  r.measure();
  r.write('README.md', '# 소개\n');
  r.write(TABLE, `${r.table()}\n설명 한 줄\n`);
  r.git('add', '-A');
  r.git('commit', '-qm', 'docs only');
  const same = r.check();
  assert.equal(same.status, 0, same.stdout);
  r.write('docs/other.md', 'x\n');
  r.git('add', '-A');
  r.git('commit', '-qm', 'other doc');
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /코드 트리가 다르다/);
});
