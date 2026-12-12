import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// hook 은 사용자 설정(~/.issue/settings.json)의 provider 를 읽는다(#518). 개발자 설정과 무관하게 기본값(GitHub)으로 판정한다.
const testHome = mkdtempSync(path.join(tmpdir(), 'start-gate-home-'));
process.env.HOME = testHome;
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('공개 훅은 현재 이슈의 gate 상태에 따라 대상 불확정 동작을 판정한다', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-scope-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const record = path.join(repo, '.git', 'samsara', 'gates', '42.json');
  mkdirSync(path.dirname(record), { recursive: true });
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const decide = (tool_name, command) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const [state, branch, isReady] of [['main', 'main', false], ['ready', 'feat/42-test', true], ['missing', 'feat/42-test', false]]) {
    assert.equal(spawnSync('git', ['-C', repo, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`]).status, 0);
    if (isReady) writeFileSync(record, JSON.stringify(ready));
    else rmSync(record, { force: true });
    for (const tool of ['Bash', 'run_terminal_command']) {
      for (const command of ['node script.mjs', 'python3 script.py', 'npm test', 'git add file', 'printf text > output', 'printf text > "$TARGET"', 'find . -delete']) {
        await t.test(`${state} ${tool} ${command}`, () => assert.equal(decide(tool, command), state === 'missing' ? 'deny' : 'delegate'));
      }
      for (const command of ['git status --short', 'cat README.md', 'grep -n needle README.md', 'find . -name README.md']) {
        await t.test(`${state} ${tool} 읽기 ${command}`, () => assert.equal(decide(tool, command), 'delegate'));
      }
    }
  }
});
