import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/* 이슈 #257. agent-launch 는 agent 이름 하나의 lock 아래에서 감싼 명령을 한 번 실행하고 Journal 에 남긴다. */

const START = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));

function repo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-launch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', dir]);
  return dir;
}

const env = () => {
  const e = { ...process.env };
  delete e.SAMSARA_LOCK_OWNERS;
  return e;
};
const launch = (cwd, args) => spawnSync('node', [START, 'agent-launch', ...args], { cwd, env: env(), encoding: 'utf8' });
const observe = (cwd, command) => JSON.parse(spawnSync('node', [START, command, '--json'], { cwd, env: env(), encoding: 'utf8' }).stdout);
const launches = (cwd) => observe(cwd, 'operations').operations.filter((op) => op.operationType === 'agent-launch');

test('-- 뒤의 --help 는 자식 명령에 전달한다', (t) => {
  const dir = repo(t);
  const r = launch(dir, ['issue-903', '--', 'node', '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', '--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '["--help"]');
  assert.equal(r.stderr, '');
});

test('감싼 명령은 그 이름의 agent lock 을 쥔 채 돌고, 그동안 작업은 진행 중으로 보인다. exit 는 그대로 돌려준다', (t) => {
  const dir = repo(t);
  const r = launch(dir, ['issue-901', '--', 'bash', '-c', 'node "$0" locks --json > locks.json; node "$0" operations --json > ops.json; exit 7', START]);
  assert.equal(r.status, 7, r.stderr);
  const [locks, ops] = ['locks.json', 'ops.json'].map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
  const held = locks.locks.find((l) => l.scope === 'agent');
  assert.equal(held.id, 'issue-901');
  assert.equal(held.ownerState, 'alive');
  const running = ops.operations.find((op) => op.operationType === 'agent-launch');
  assert.equal(running.status, 'running');
  assert.equal(running.active, true);
  assert.equal(running.suggestedAction, null);

  assert.deepEqual(launches(dir), [], '끝난 launch 는 끝나지 않은 작업 목록에 없다');
  assert.equal(observe(dir, 'locks').locks.length, 0, 'lock 을 놓는다');
});

test('같은 이름을 다른 실행이 띄우는 중이면 명령을 실행하지 않고 exit 75', async (t) => {
  const dir = repo(t);
  const holder = spawn('node', [START, 'agent-launch', 'orch-1', '--', 'node', '-e', 'console.log("HOLD");setTimeout(()=>{},1500)'], { cwd: dir, env: env() });
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  const r = launch(dir, ['orch-1', '--wait-ms', '100', '--', 'bash', '-c', 'echo SECOND']);
  assert.equal(r.status, 75);
  assert.doesNotMatch(r.stdout, /SECOND/);
  assert.match(r.stderr, /^AGENT_LAUNCH=skipped reason=busy name=orch-1$/m);
  assert.equal(launch(dir, ['orch-2', '--wait-ms', '100', '--', 'bash', '-c', 'echo OTHER']).stdout.trim(), 'OTHER', '다른 이름은 막지 않는다');
  await new Promise((resolve) => holder.on('exit', resolve));
  assert.equal(launch(dir, ['orch-1', '--', 'bash', '-c', 'echo AFTER']).stdout.trim(), 'AFTER', '앞 실행이 끝나면 다시 띄울 수 있다');
});

test('--observed-at 뒤에 같은 이름으로 띄운 기록이 있으면 실행하지 않고, 그보다 늦은 관측이면 실행한다', (t) => {
  const dir = repo(t);
  const before = Date.now() - 1000;
  assert.equal(launch(dir, ['orch-1', '--', 'bash', '-c', 'exit 3']).status, 3, '실패한 launch 도 기록으로 남는다');
  const stale = launch(dir, ['orch-1', '--observed-at', String(before), '--', 'bash', '-c', 'echo STALE']);
  assert.equal(stale.status, 75);
  assert.doesNotMatch(stale.stdout, /STALE/);
  assert.match(stale.stderr, /AGENT_LAUNCH=skipped reason=launched-since name=orch-1 operation=\S+/);
  const fresh = launch(dir, ['orch-1', '--observed-at', String(Date.now() + 1), '--', 'bash', '-c', 'echo FRESH']);
  assert.equal(fresh.status, 0);
  assert.equal(fresh.stdout.trim(), 'FRESH');
  assert.equal(launch(dir, ['orch-2', '--observed-at', String(before), '--', 'bash', '-c', 'echo OTHER']).stdout.trim(), 'OTHER', '다른 이름의 기록은 보지 않는다');
});

test('띄우는 중 프로세스가 죽으면 기록이 중단된 작업으로 남고 복구 안내를 낸다. lock 은 다음 실행이 회수한다', (t) => {
  const dir = repo(t);
  launch(dir, ['issue-902', '--', 'bash', '-c', 'kill -9 $PPID; sleep 0.2']);
  const [op] = launches(dir);
  assert.equal(op.status, 'running');
  assert.equal(op.active, false);
  assert.match(op.suggestedAction, /herdr agent list 로 issue-902 이 떠 있는지 확인한다/);
  if (process.platform !== 'linux') {
    const held = launch(dir, ['issue-902', '--wait-ms', '1', '--', 'bash', '-c', 'echo AGAIN']);
    assert.match(held.stderr, /LOCK_OWNER_UNKNOWN/);
    rmSync(path.join(dir, '.git', 'samsara', 'locks', 'agent-issue-902.lock'));
  }
  assert.equal(launch(dir, ['issue-902', '--', 'bash', '-c', 'echo AGAIN']).stdout.trim(), 'AGAIN');
});

test('herdr 이름 규칙에 맞지 않는 이름은 lock 을 잡지 않고 exit 76, 명령이 없으면 exit 2', (t) => {
  const dir = repo(t);
  const bad = launch(dir, ['Issue 901', '--', 'bash', '-c', 'echo RAN']);
  assert.equal(bad.status, 76);
  assert.doesNotMatch(bad.stdout, /RAN/);
  assert.match(bad.stderr, /^AGENT_LAUNCH=error /m);
  assert.equal(launch(dir, ['issue-901']).status, 2);
  assert.equal(launch(dir, ['issue-901', '--bogus', '1', '--', 'true']).status, 2);
});
