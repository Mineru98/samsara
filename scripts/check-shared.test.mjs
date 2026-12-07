import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkShared, SHARED_MODULES, sharedCopies } from './build-shared-modules.mjs';

/*
 * 이슈 #56, #196. check-shared.sh 는 tools/shared/ 원본과 각 스킬 사본을 파일 전체로 비교한다.
 * 저장소 파일을 건드리지 않도록 검사에 쓰는 파일만 임시 폴더로 복사하고, 그 복사본을 변조한다.
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-shared-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const rel of ['scripts/check-shared.sh', 'scripts/build-shared-modules.mjs', 'scripts/build-skill-agents.mjs', 'agents', 'tools/shared', 'skills']) {
    cpSync(path.join(repo, rel), path.join(root, rel), { recursive: true });
  }
  return root;
}

function check(root) {
  return spawnSync('sh', [path.join(root, 'scripts', 'check-shared.sh')], { encoding: 'utf8' });
}

test('현재 사본은 공통 모듈 검사를 통과한다', (t) => {
  const r = check(fixture(t));
  assert.equal(r.status, 0, r.stderr);
  const copies = SHARED_MODULES.reduce((count, { skills }) => count + skills.length, 0);
  assert.match(r.stdout, new RegExp(`shared modules: ${SHARED_MODULES.length} sources, ${copies} copies match`));
});

test('어느 사본이든 처음·가운데·끝 한 바이트만 달라도 drift 로 잡는다', (t) => {
  const root = fixture(t);
  for (const { copy } of sharedCopies()) {
    const file = path.join(root, copy);
    const original = readFileSync(file);
    for (const at of [0, Math.floor(original.length / 2), original.length - 1]) {
      const changed = Buffer.from(original);
      changed[at] = changed[at] === 0x20 ? 0x21 : 0x20;
      writeFileSync(file, changed);
      assert.deepEqual(checkShared(root).problems, [`shared module drift: ${copy}`], `${copy} @${at}`);
    }
    writeFileSync(file, original);
  }
  assert.equal(checkShared(root).ok, true);
});

for (const [copy, from, to] of [
  ['skills/issue-start/scripts/issue-common.mjs', '/**\n', '// drift\n/**\n'],
  ['skills/issue-end/scripts/issue-tracker.mjs', 'export', 'export /* drift */'],
]) {
  test(`check-shared.sh 는 ${copy} 변조에 실패한다`, (t) => {
    const root = fixture(t);
    const file = path.join(root, copy);
    const before = readFileSync(file, 'utf8');
    assert.ok(before.includes(from), `변조할 문자열이 있어야 한다: ${from}`);
    writeFileSync(file, before.replace(from, to));
    const r = check(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`shared module drift: ${copy}`));
  });
}

test('사본이 없으면 missing copy 로 실패한다', (t) => {
  const root = fixture(t);
  rmSync(path.join(root, 'skills', 'issue-merge', 'scripts', 'issue-docs.mjs'));
  const r = check(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing copy: skills\/issue-merge\/scripts\/issue-docs\.mjs/);
});

test('표에 없는 스킬에 공통 모듈 사본이 생기면 unlisted copy 로 실패한다', (t) => {
  const root = fixture(t);
  mkdirSync(path.join(root, 'skills', 'issue-review', 'scripts'), { recursive: true });
  cpSync(path.join(root, 'tools', 'shared', 'issue-common.mjs'), path.join(root, 'skills', 'issue-review', 'scripts', 'issue-common.mjs'));
  const r = check(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unlisted copy: skills\/issue-review\/scripts\/issue-common\.mjs/);
});
