import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const DIR = import.meta.dirname;

const HERDR_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
case "$1 $2" in
  "agent list") echo '{"result":{"agents":[]}}';;
  "agent get") echo '{"error":{"code":"agent_not_found"}}'; exit 1;;
  "tab create") echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle","scroll":{"offset_from_bottom":0}}}}';;
  "pane read") printf '──────────\\n❯ \\n──────────\\n';;
  "agent prompt") exit 0;;
  "agent wait") exit 1;;
  *) :;;
esac
`;

function run(t, script, args, stub = HERDR_STUB) {
  const root = mkdtempSync(path.join(tmpdir(), 'herdr-lookup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), stub, { mode: 0o755 });
  spawnSync('git', ['init', '-q', repo]);
  const r = spawnSync('bash', [path.join(DIR, script), ...args.map((a) => a.replace('<repo>', repo))], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100' },
  });
  const log = path.join(root, 'calls.log');
  return { ...r, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

for (const [script, args] of [['end-tab.sh', ['gone-agent']], ['start-finish.sh', ['gone-agent', '<repo>']]]) {
  test(`${script} 는 없는 agent 에 키를 보내지 않고 ✗ 한 줄로 멈춘다`, (t) => {
    const r = run(t, script, args);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '✗ herdr 에서 agent 를 찾지 못했다: gone-agent\n');
    assert.doesNotMatch(r.calls, /send-keys|wait-output/);
  });
}

test('start-tab.sh 는 agent 상태 조회가 실패해도 NOT_STARTED 값을 비우지 않는다', (t) => {
  const r = run(t, 'start-tab.sh', ['issue-909', 'issue-909 label', '$issue-start']);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-909 w9:tNEW w9:pNEW NOT_STARTED:unknown');
  assert.match(r.calls, /^herdr agent prompt issue-909 /m);
  assert.doesNotMatch(r.calls, /agent send-keys/);
  assert.doesNotMatch(r.stderr, /Traceback/);
});

const WORKING_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
case "$1 $2" in
  "agent get") echo '{"result":{"agent":{"agent_status":"working","pane_id":"p1","tab_id":"t1"}}}';;
  "agent read") echo "error: pane p1 read failed" >&2; exit 1;;
  "tab list") echo '{"result":{"tabs":[]}}';;
  *) :;;
esac
`;

test('end-tab.sh 는 agent read 가 실패하면 키를 보내지 않고 원인을 ✗ 한 줄로 알린다', (t) => {
  const r = run(t, 'end-tab.sh', ['a1'], WORKING_STUB);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '✗ herdr agent read 가 실패했다: a1 (error: pane p1 read failed)\n');
  assert.doesNotMatch(r.calls, /send-keys|wait-output/);
});

for (const value of ['abc', '15x', '-1', '0', '18446744073709551617']) {
  test(`watch.sh --interval ${value} 은 herdr 를 부르지 않고 받은 값과 사용법을 내고 exit 2 다`, (t) => {
    const r = run(t, 'watch.sh', ['--interval', value, 'x'], WORKING_STUB);
    assert.equal(r.status, 2);
    assert.deepEqual(r.stderr.split('\n').slice(0, 3), [`✗ --interval 은 1 이상의 정수(초)다: ${value}`, '', '사용법: watch.sh [--interval 15] <agent-name>...']);
    assert.equal(r.calls, '');
  });
}

test('watch-tab.sh 와 watchdog.sh 는 X.Y.Z 가 아닌 버전을 받은 값과 함께 거부하고 감시를 열지 않는다', (t) => {
  const tab = run(t, 'watch-tab.sh', ['vX', 'orch'], WORKING_STUB);
  assert.equal(tab.status, 2);
  assert.deepEqual(tab.stderr.split('\n').slice(0, 2), ['✗ 버전은 X.Y.Z 형식이다: vX', '']);
  assert.doesNotMatch(tab.calls, /tab create|pane run/);
  const dog = run(t, '../../issue-watch/scripts/watchdog.sh', ['--repo', '<repo>', '--version', 'abc', '--orch', 'o', '--workspace', 'w9', '--rounds', '1'], WORKING_STUB);
  assert.equal(dog.status, 2);
  assert.deepEqual(dog.stderr.split('\n').slice(0, 3), ['✗ --version 은 X.Y.Z 형식이다: abc', '', '사용법: watchdog.sh --repo <저장소 경로> --version <X.Y.Z> --orch <오케스트레이터 에이전트 이름> [옵션]']);
  assert.equal(dog.calls, '');
  assert.equal(dog.stdout, '');
});
