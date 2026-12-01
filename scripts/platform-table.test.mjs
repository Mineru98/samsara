import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #220 D56. README 저장소 검사 행의 테스트 파일 수·기준 커밋이 HEAD 와 어긋나면 --check 가 exit 1 이다.
 * 임시 저장소에 README 와 테스트 파일만 두고 검사한다.
 */

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'platform-table.mjs');

function repo(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'platform-table-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(path.join(root, 'a'));
  writeFileSync(path.join(root, 'a/one.test.mjs'), '');
  writeFileSync(path.join(root, 'a/two.test.mjs'), '');
  writeFileSync(path.join(root, 'README.md'), '');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const readme = (files, sha) => writeFileSync(path.join(root, 'README.md'),
    `| 플랫폼 | 결과 | 확인한 내용 |\n| --- | --- | --- |\n| Linux x64 · 저장소 검사 | 확인 | 기준 커밋 \`${sha}\`. 전체 \`*.test.mjs\` ${files}개 파일 3건 중 3 통과, 실패 0, skip 0. |\n`);
  const check = () => spawnSync(process.execPath, [SCRIPT, '--check'], { cwd: root, encoding: 'utf8' });
  return { root, git, readme, check };
}

test('파일 수와 기준 커밋이 HEAD 와 같고 README 만 바뀌었으면 통과한다', (t) => {
  const r = repo(t);
  r.readme(2, r.git('rev-parse', '--short=7', 'HEAD'));
  r.git('commit', '-qam', 'readme');
  const res = r.check();
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('테스트 파일이 늘었는데 README 가 그대로면 exit 1 이다', (t) => {
  const r = repo(t);
  r.readme(2, r.git('rev-parse', '--short=7', 'HEAD'));
  writeFileSync(path.join(r.root, 'a/three.test.mjs'), '');
  r.git('add', '-A');
  r.git('commit', '-qm', 'more tests');
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /테스트 파일 수가 다르다: README 2, HEAD 3/);
  assert.match(res.stdout, /차이가 README\.md·\.issue\/ 밖에 있다/);
});

test('측정 결과가 실패로 적혀 있으면 exit 1 이다', (t) => {
  const r = repo(t);
  r.readme(2, r.git('rev-parse', '--short=7', 'HEAD'));
  writeFileSync(path.join(r.root, 'README.md'), readFileSync(path.join(r.root, 'README.md'), 'utf8').replace('| 확인 |', '| 실패 |'));
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /측정 결과가 확인이 아니다/);
});

test('없는 기준 커밋은 exit 1 이다', (t) => {
  const r = repo(t);
  r.readme(2, 'deadbee');
  const res = r.check();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /기준 커밋 deadbee 를 찾지 못했다/);
});
