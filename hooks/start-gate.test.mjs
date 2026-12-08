import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('게이트 기록 없는 이슈 브랜치의 편집을 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8',
    input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example.txt'), content: 'test' } }),
  });
  assert.equal(result.status, 0, result.stderr);
  const decision = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(decision.permissionDecision, 'deny');
  assert.match(decision.permissionDecisionReason, /node .*issue-start\.mjs.* gate 42/);
});

test('셸에서 gate 기록 없이 이슈 브랜치를 생성하거나 커밋하면 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-shell-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  for (const command of ['git commit -m message', 'git branch feat/42-new', 'git switch -c feat/42-new', 'git checkout -b feat/42-new', 'git worktree add -b feat/42-new ../new', 'wt switch --create feat/42-new', 'git -C . commit -m message', 'cd . && git commit -m message', 'git -c core.hooksPath=/dev/null commit -m test', 'git --no-pager commit -m test', 'git checkout -B feat/42-x', 'git switch --create=feat/42-x', 'git worktree add -bfeat/42-x ../new']) {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny', command);
  }
});

test('gate 기록 손상은 거부하고 유효한 ready는 허용한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-record-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const dir = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(dir, { recursive: true });
  const record = path.join(dir, '42.json');
  const run = () => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example.txt'), content: 'test' } }),
  }).stdout;
  for (const invalid of ['null', '{"gate":"ready"}']) {
    writeFileSync(record, invalid);
    assert.equal(JSON.parse(run()).hookSpecificOutput.permissionDecision, 'deny');
  }
  writeFileSync(record, JSON.stringify({ schemaVersion: 1, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z' }));
  assert.equal(run(), '');
});

test('관리되지 않는 저장소와 .issue 파일은 허용하고 gate 직접 수정은 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-scope-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  const run = file => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: file, content: 'test' } }),
  }).stdout;
  assert.equal(run(path.join(repo, 'file')), '');
  mkdirSync(path.join(repo, '.issue'));
  assert.equal(run(path.join(repo, '.issue', 'plan.md')), '');
  assert.equal(JSON.parse(run(path.join(repo, '.git', 'samsara', 'gates', '42.json'))).hookSpecificOutput.permissionDecision, 'deny');
});

test('다른 cwd와 symlink를 통한 gate 직접 수정과 .issue 우회를 막는다', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-path-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src', 'sub'), { recursive: true });
  symlinkSync('../src/sub', path.join(repo, '.issue', 'link'));
  const run = (cwd, file) => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: file, content: 'test' } }),
  }).stdout;
  assert.equal(JSON.parse(run(parent, path.join(repo, '.git', 'samsara', 'gates', '42.json'))).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(run(repo, `${repo}/.issue/link/../target`)).hookSpecificOutput.permissionDecision, 'deny');
});

test('별도 Git 디렉터리를 쓰는 저장소도 관리 대상으로 판정한다', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-gitdir-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', '--separate-git-dir', path.join(parent, 'metadata'), repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example'), content: 'test' } }),
  });
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('진행 중 merge의 충돌 해소는 허용하고 우회 옵션은 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-merge-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(path.join(repo, 'conflict'), 'base\n');
  assert.equal(git('add', 'conflict').status, 0);
  assert.equal(git('commit', '-qm', 'base').status, 0);
  assert.equal(git('switch', '-qc', 'other').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'other\n');
  assert.equal(git('commit', '-qam', 'other').status, 0);
  assert.equal(git('switch', '-q', 'feat/42-test').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'branch\n');
  assert.equal(git('commit', '-qam', 'branch').status, 0);
  assert.equal(git('merge', 'other').status, 1);
  const run = (tool_name, tool_input) => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input, permission_mode: 'bypassPermissions' }),
  }).stdout;
  assert.equal(run('Write', { file_path: path.join(repo, 'conflict'), content: 'resolved' }), '');
  assert.equal(JSON.parse(run('Write', { file_path: path.join(repo, 'unrelated'), content: 'test' })).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run('Bash', { command: 'git commit -m merge' }), '');
  for (const command of ['node issue-start.mjs gate 42 --allow-pending-predecessors', "node issue-start.mjs gate 42 --allow-pending-''predecessors"]) {
    assert.equal(JSON.parse(run('Bash', { command })).hookSpecificOutput.permissionDecision, 'deny');
  }
  assert.equal(run('Bash', { command: 'printf %s --allow-pending-predecessors' }), '');
});
