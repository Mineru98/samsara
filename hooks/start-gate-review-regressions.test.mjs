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
  const decide = (command, cwd = repo) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const name of ['main', 'ready', 'missing']) {
    await t.test(`${name} 리터럴 grep과 find 조회`, () => {
      state(name);
      for (const command of ['grep -n needle README.md', 'grep -i needle README.md', 'grep -r needle src', 'grep -ir needle src', 'grep --ignore-case --recursive needle src', 'grep -v needle README.md', 'grep -ivn needle README.md', 'grep -Ewc needle README.md', 'grep --invert-match --fixed-strings needle README.md', 'find .', 'find . -name README.md', "find . -iname '*.md'"]) {
        assert.equal(decide(command), 'delegate', command);
      }
    });
    await t.test(`${name} 리터럴 cd 조회`, () => {
      state(name);
      assert.equal(decide('cd src && git status'), 'delegate');
    });
    await t.test(`${name} 동적 Git 대상 쓰기 거부`, () => {
      state(name);
      for (const command of [
        'git --git-dir "$TARGET/.git" --work-tree "$TARGET" reset --hard',
        'git -C "$TARGET" clean -fd',
        'git --git-dir "$TARGET/.git" --work-tree "$TARGET" commit -m x',
        'git --git-dir="$TARGET/.git" commit -m x',
        'git --work-tree "$TARGET" branch feat/43-test',
        'git --work-tree "$TARGET" branch -D old',
        'git --work-tree "$TARGET" switch existing',
      ]) assert.equal(decide(command), 'deny', command);
    });
    await t.test(`${name} 쓰기 가능한 find는 gate 상태에 따라 판정`, () => {
      state(name);
      for (const command of ['find . -delete', 'find . -name README.md -delete', 'find . -exec touch marker \\;', 'find . -exec touch marker +', 'find . -name README.md > output', 'grep -n needle README.md > output', 'grep -v needle README.md > output']) assert.equal(decide(command), name === 'missing' ? 'deny' : 'delegate', command);
    });
    await t.test(`${name} 명확한 브랜치 명령은 위임`, () => {
      state(name);
      for (const command of ['git branch --list', 'git branch normal', 'git switch main', 'git checkout main']) assert.equal(decide(command), 'delegate', command);
    });
  }
  const unmanaged = path.join(root, 'unmanaged');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', unmanaged]).status, 0);
  for (const cwd of [root, unmanaged]) {
    for (const command of ['python3 script.py', 'node script.mjs', 'find . -delete', 'find . -name README.md -delete', 'find . -exec touch marker \\;', 'find . -exec touch marker +', 'find . -name README.md > output', 'grep -v needle README.md > output', 'git --git-dir "$TARGET/.git" --work-tree "$TARGET" reset --hard', 'git -C "$TARGET" clean -fd']) {
      await t.test(`비관리 cwd의 불확정 쓰기 ${path.basename(cwd)} ${command}`, () => assert.equal(decide(command, cwd), 'deny'));
    }
    for (const command of ['grep -i needle README.md', 'grep -r needle src', 'grep -v needle README.md', 'grep --invert-match needle README.md', 'find .', 'find . -name README.md', "find . -iname '*.md'", 'git status', 'git branch --list', 'git branch normal']) {
      await t.test(`비관리 cwd의 명확한 명령 ${path.basename(cwd)} ${command}`, () => assert.equal(decide(command, cwd), 'delegate'));
    }
  }
});
