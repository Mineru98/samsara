import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// hook 은 사용자 설정(~/.issue/settings.json)의 provider 를 읽는다(#518). 개발자 설정과 무관하게 기본값(GitHub)으로 판정한다.
const testHome = mkdtempSync(path.join(tmpdir(), 'start-gate-home-'));
process.env.HOME = testHome;
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));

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
  assert.equal(spawnSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(root, '.issue'));
  mkdirSync(path.join(root, 'src'));
  symlinkSync('loop', path.join(root, 'loop'));
  const gates = path.join(root, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  writeFileSync(path.join(gates, '42.json'), JSON.stringify({ schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } }));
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
    ['동적 Git 명령', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git "$SUBCOMMAND" -m x' } }],
    ['동적 브랜치 생성', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git switch -c "$BRANCH"' } }],
    ['다른 이슈 브랜치 생성', { cwd: root, tool_name: 'Bash', tool_input: { command: 'git -C . branch feat/99-test' } }],
  ]) await t.test(name, () => assert.equal(run(input), 'deny'));
  assert.equal(spawnSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/main']).status, 0);
  for (const command of ['git "$SUBCOMMAND" -m x']) {
    await t.test(`main ${command}`, () => assert.equal(run({ cwd: root, tool_name: 'Bash', tool_input: { command } }), 'deny'));
  }
  assert.equal(spawnSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/feat/42-test']).status, 0);
  rmSync(path.join(gates, '42.json'));
  for (const command of ['git status', 'git branch --list', 'git checkout main', 'git switch main', 'git branch normal', 'cd', 'cd src']) {
    await t.test(command, () => assert.equal(run({ cwd: root, tool_name: 'Bash', tool_input: { command } }), 'delegate'));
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

test('입력이 늦게 들어와도 같은 판정을 받는다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-delayed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', root]).status, 0);
  for (let run = 0; run < 5; run++) {
    const allowed = await runDelayed(JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'git status' } }));
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(allowed.stdout, '', allowed.stderr);
    const denied = await runDelayed(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }));
    assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.doesNotMatch(denied.stderr, /inspection failed/);
  }
});

test('빈 입력, 깨진 JSON, 읽기 실패는 거부한다', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'start-gate-stdin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const decision = result => {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /start-gate hook: inspection failed/);
    return JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  await t.test('빈 입력', async () => assert.equal(decision(await runDelayed('')), 'deny'));
  await t.test('깨진 JSON', async () => assert.equal(decision(await runDelayed('{"tool_name":')), 'deny'));
  await t.test('닫히지 않는 입력', async () => {
    // 입력 통로가 끝내 닫히지 않아도 hook 제한 시간(5초) 안에 거부해야 한다.
    const started = Date.now();
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hook], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => { child.stdin.destroy(); resolve({ status, stdout, stderr }); });
      child.stdin.write('{"tool_name":"Bash"');
    });
    assert.ok(Date.now() - started < 5000, `${Date.now() - started}ms`);
    assert.equal(decision(result), 'deny');
  });
  await t.test('읽기 실패', () => {
    // 디렉터리를 stdin 으로 주면 읽기가 EISDIR 로 실패한다.
    const fd = openSync(dir, 'r');
    try {
      assert.equal(decision(spawnSync(process.execPath, [hook], { encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'] })), 'deny');
    } finally {
      closeSync(fd);
    }
  });
});
