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

test('셸 정책은 저장소, 이슈 ref, ready, 리터럴 조회를 구분한다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const git = (...args) => {
    const result = spawnSync('git', args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  mkdirSync(path.join(repo, '.issue'));
  writeFileSync(path.join(repo, 'example.txt'), 'example\n');
  const record = path.join(repo, '.git', 'samsara', 'gates', '42.json');
  mkdirSync(path.dirname(record), { recursive: true });
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const decide = (command, tool = 'Bash') => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: tool, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  const state = (branch, isReady) => {
    git('-C', repo, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
    if (isReady) writeFileSync(record, JSON.stringify(ready));
    else rmSync(record, { force: true });
  };
  for (const [label, branch, isReady] of [['main', 'main', false], ['ready', 'feat/42-test', true]]) {
    await t.test(`${label} 정상 명령`, () => {
      state(branch, isReady);
      for (const command of ['ls -l', 'env git status', 'node script.mjs']) assert.equal(decide(command), 'delegate', command);
    });
  }
  await t.test('미통과 이슈 브랜치의 리터럴 조회', () => {
    state('feat/42-test', false);
    for (const command of ['pwd', 'ls -l', 'git status', 'printf %s literal']) assert.equal(decide(command, 'run_terminal_command'), 'delegate', command);
  });
  for (const command of ['git status --short', 'cat example.txt']) {
    for (const tool of ['Bash', 'run_terminal_command']) {
      await t.test(`미통과 이슈 브랜치 조회 ${tool} ${command}`, () => {
        state('feat/42-test', false);
        assert.equal(decide(command, tool), 'delegate');
      });
    }
  }
  await t.test('미통과 이슈 브랜치의 불확실한 동작과 부작용은 거부', () => {
    state('feat/42-test', false);
    for (const command of ['node script.mjs', 'git commit -m test', 'git add file', 'git checkout -- file', 'cat example.txt > output', 'cat "$FILE"', 'git status --short > output', 'git status --short "$FILE"', 'printf ok > output', 'printf -v variable ok', 'printf %n variable', 'git diff --output=output', 'printf %s "$VALUE"']) assert.equal(decide(command), 'deny', command);
  });
  await t.test('명시적 우회는 모든 상태에서 거부', () => {
    for (const [branch, isReady] of [['main', false], ['feat/42-test', true], ['feat/42-test', false]]) {
      state(branch, isReady);
      assert.equal(decide('node issue-start.mjs gate 42 --allow-pending-predecessors'), 'deny');
    }
  });
});
