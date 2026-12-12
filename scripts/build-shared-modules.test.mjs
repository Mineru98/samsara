import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SHARED_MODULES, sharedCopies } from './build-shared-modules.mjs';

/*
 * 이슈 #196. tools/shared/ 원본을 고치고 빌드 한 번이면 모든 사본이 바뀌어야 하고,
 * 스킬 폴더 하나만 설치해도 그 스킬의 스크립트가 다른 스킬 없이 실행되어야 한다.
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join('scripts', 'build-shared-modules.mjs');

function tempDir(t, prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('원본을 고치고 빌드 한 번이면 모든 사본이 원본과 같아진다', (t) => {
  const root = tempDir(t, 'build-shared-');
  for (const rel of [BUILD, 'tools/shared', 'skills']) {
    cpSync(path.join(repo, rel), path.join(root, rel), { recursive: true });
  }
  for (const { file } of SHARED_MODULES) {
    appendFileSync(path.join(root, 'tools', 'shared', file), file.endsWith('.sh') ? '# rebuilt\n' : '// rebuilt\n');
  }

  const r = spawnSync(process.execPath, [path.join(root, BUILD)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const copies = SHARED_MODULES.reduce((count, { skills }) => count + skills.length, 0);
  assert.match(r.stdout, new RegExp(`shared modules written: ${SHARED_MODULES.length} sources, ${copies} copies`));
  for (const { source, copy } of sharedCopies()) {
    const bytes = readFileSync(path.join(root, copy));
    assert.ok(bytes.equals(readFileSync(path.join(root, source))), copy);
    assert.match(bytes.toString('utf8'), /rebuilt\n$/, copy);
  }
});

test('스킬 폴더만 복사해도 각 스크립트가 다른 스킬 없이 실행된다', (t) => {
  for (const skill of readdirSync(path.join(repo, 'skills'))) {
    const scripts = path.join(repo, 'skills', skill, 'scripts');
    let entries;
    try {
      entries = readdirSync(scripts).filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'));
    } catch {
      continue;
    }
    const root = tempDir(t, `solo-${skill}-`);
    cpSync(path.join(repo, 'skills', skill), path.join(root, skill), { recursive: true });
    for (const name of entries) {
      const r = spawnSync(process.execPath, [path.join(root, skill, 'scripts', name), '--help'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HOME: root },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 20_000,
      });
      assert.equal(r.error, undefined, `${skill}/${name}: ${r.error?.message}`);
      assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module|SyntaxError/, `${skill}/${name}`);
    }
  }
});
