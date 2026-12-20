import '../tests/isolate-git-env.mjs';
import { runHook } from '../tests/hook-process.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./issue-create.mjs', import.meta.url));

test('gh issue create와 new는 같은 설정에서 같은 판정을 받는다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'issue-create-alias-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const run = verb => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: `gh issue ${verb} --title test` } }),
  });
  for (const mode of ['issue-first', 'direct']) {
    writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ issue: { createMode: mode } }));
    const create = run('create');
    const alias = run('new');
    assert.equal(create.status, 0, create.stderr);
    assert.equal(alias.status, 0, alias.stderr);
    assert.equal(alias.stdout, create.stdout);
    assert.equal(alias.stderr, create.stderr);
    assert.equal(create.stdout ? JSON.parse(create.stdout).hookSpecificOutput.permissionDecision : 'delegate', mode === 'direct' ? 'delegate' : 'deny');
  }
});

test('심볼릭 링크 경로로 실행해도 검사한다', t => {
  // macOS 의 /tmp → /private/tmp 처럼 실행 경로에 링크가 끼면 진입점 판정이 어긋나 검사 없이 통과했다(#606).
  const root = mkdtempSync(path.join(tmpdir(), 'issue-create-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ issue: { createMode: 'issue-first' } }));
  const link = path.join(root, 'hooks-link');
  // junction 은 Windows 에서 관리자 권한 없이 만들 수 있는 디렉터리 링크다. 다른 OS 에서는 type 을 무시한다.
  symlinkSync(path.dirname(hook), link, 'junction');
  const result = spawnSync(process.execPath, [path.join(link, 'issue-create.mjs')], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'gh issue create --title test' } }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

const runDelayed = input => runHook(hook, input);

test('입력이 늦게 들어와도 검사하고, 깨진 JSON은 기존처럼 알린다', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'issue-create-delayed-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ issue: { createMode: 'issue-first' } }));
  for (let run = 0; run < 5; run++) {
    const result = await runDelayed(JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'gh issue create --title test' } }));
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /inspection failed/);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  }
  const broken = await runDelayed('{"tool_name":');
  assert.equal(broken.status, 0);
  assert.match(broken.stderr, /issue-create hook: inspection failed \(invalid JSON\)/);
});

test('입력이 닫히지 않으면 hook 제한 시간 전에 알리고 통과시킨다', { timeout: 8000 }, async () => {
  const input = JSON.stringify({ cwd: tmpdir(), tool_name: 'Bash', tool_input: { command: 'gh issue create --title t' } }).slice(0, -1);
  const result = await runHook(hook, input, { close: false, limit: 6000 });
  assert.equal(result.timedOut, false, `${result.elapsed}ms`);
  assert.ok(result.elapsed < 5000, `${result.elapsed}ms`);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /issue-create hook: inspection failed \(stdin timeout\)/);
});
