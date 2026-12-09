import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('셸 조회와 불확정 Git 대상의 공개 hook 판정', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 1, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z' };
  const state = name => {
    const branch = name === 'main' ? 'main' : 'feat/42-test';
    assert.equal(spawnSync('git', ['-C', repo, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`]).status, 0);
    if (name === 'ready') writeFileSync(record, JSON.stringify(ready));
    else rmSync(record, { force: true });
  };
  const decide = command => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const name of ['main', 'ready', 'missing']) {
    await t.test(`${name} 리터럴 grep 조회`, () => {
      state(name);
      assert.equal(decide('grep -n needle README.md'), 'delegate');
    });
    await t.test(`${name} 리터럴 cd 조회`, () => {
      state(name);
      assert.equal(decide('cd src && git status'), 'delegate');
    });
    await t.test(`${name} 동적 Git 대상 쓰기 거부`, () => {
      state(name);
      for (const command of [
        'git --git-dir "$TARGET/.git" --work-tree "$TARGET" commit -m x',
        'git --git-dir="$TARGET/.git" commit -m x',
        'git --work-tree "$TARGET" branch feat/43-test',
        'git --work-tree "$TARGET" branch -D old',
        'git --work-tree "$TARGET" switch existing',
      ]) assert.equal(decide(command), 'deny', command);
    });
    await t.test(`${name} 쓰기 가능한 find는 거부`, () => {
      state(name);
      for (const command of ['find . -delete', 'find . -exec touch marker ;', 'grep -n needle README.md > output']) assert.equal(decide(command), 'deny', command);
    });
  }
});
