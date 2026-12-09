import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('비관리 cwd에서도 불확실한 편집은 거부하고 명확한 편집은 위임한다', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'start-gate-unmanaged-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = file_path => {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path } }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const output = JSON.parse(run('missing/../file'));
  assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run('file'), '');
});

test('불확실한 쓰기는 차단하고 명확한 읽기와 브랜치 명령은 위임한다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-closed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', root]).status, 0);
  mkdirSync(path.join(root, '.issue'));
  mkdirSync(path.join(root, 'src'));
  symlinkSync('loop', path.join(root, 'loop'));
  const gates = path.join(root, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  writeFileSync(path.join(gates, '42.json'), JSON.stringify({ schemaVersion: 1, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z' }));
  const run = input => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify(input) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  for (const [name, input] of [
    ['작업 디렉터리 없는 편집', { tool_name: 'Write', tool_input: { file_path: 'file' } }],
    ['대상 없는 편집', { cwd: root, tool_name: 'Edit', tool_input: {} }],
    ['작업 디렉터리 없는 셸', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }],
    ['동적 저장소의 커밋', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git -C "$TARGET" commit -m x' } }],
    ['동적 저장소와 하위 명령', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git -C "$TARGET" "$SUBCOMMAND" -m x' } }],
    ['순환 링크 조회 실패 후 커밋', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git checkout loop; git commit -m x' } }],
    ['동적 작업 위치의 커밋', { cwd: root, tool_name: 'Bash', tool_input: { command: 'cd "$TARGET"; git commit -m x' } }],
    ['알 수 없는 스크립트', { cwd: root, tool_name: 'Bash', tool_input: { command: 'python3 script.py' } }],
    ['동적 Git 명령', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git "$SUBCOMMAND" -m x' } }],
    ['동적 리다이렉션 대상', { cwd: root, tool_name: 'Bash', tool_input: { command: 'printf text > "$TARGET"' } }],
    ['동적 브랜치 생성', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git switch -c "$BRANCH"' } }],
    ['다른 이슈 브랜치 생성', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git -C . branch feat/99-test' } }],
  ]) await t.test(name, () => assert.equal(run(input), 'deny'));
  assert.equal(spawnSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/main']).status, 0);
  for (const command of ['python3 script.py', 'git "$SUBCOMMAND" -m x', 'printf text > "$TARGET"']) {
    await t.test(`main ${command}`, () => assert.equal(run({ cwd: root, tool_name: 'Bash', tool_input: { command } }), 'deny'));
  }
  assert.equal(spawnSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/feat/42-test']).status, 0);
  rmSync(path.join(gates, '42.json'));
  for (const command of ['git status', 'git branch --list', 'git checkout main', 'git switch main', 'git branch normal', 'cd', 'cd src']) {
    await t.test(command, () => assert.equal(run({ cwd: root, tool_name: 'Bash', tool_input: { command } }), 'delegate'));
  }
});
