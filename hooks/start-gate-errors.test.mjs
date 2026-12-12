import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('예상하지 못한 hook 입력 오류는 민감한 입력 없이 진단한다', () => {
  const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: '{"sensitive-marker":' });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.match(result.stderr, /start-gate hook: inspection failed/);
  assert.doesNotMatch(result.stderr, /sensitive-marker/);
});

test('관리 워크트리의 브랜치 조회 실패는 편집을 거부한다', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-branch-error-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', root]).status, 0);
  mkdirSync(path.join(root, '.issue'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nif [ "$1 $2" = "branch --show-current" ]; then exit 1; fi\nexec /usr/bin/git "$@"\n', { mode: 0o755 });
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    input: JSON.stringify({ cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, 'file') } }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('Git 조회 지연은 hook 제한 전에 끝나고 관리 문맥의 위험 동작을 거부한다', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-timeout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.issue'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec /bin/sleep 10\n', { mode: 0o755 });
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8', timeout: 4800, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    input: JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'git commit -m test' } }),
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});
