import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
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

// 입력을 늦게 쓰는 파이프. readFileSync(0) 은 이때 EAGAIN 으로 실패했다(#602).
function runDelayed(input, delay = 50) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
    setTimeout(() => child.stdin.end(input), delay);
  });
}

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
