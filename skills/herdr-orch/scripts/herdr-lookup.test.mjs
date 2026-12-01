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
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
  "agent prompt"|"agent wait") exit 1;;
  *) :;;
esac
`;

function run(t, script, args) {
  const root = mkdtempSync(path.join(tmpdir(), 'herdr-lookup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  spawnSync('git', ['init', '-q', repo]);
  const r = spawnSync('bash', [path.join(DIR, script), ...args.map((a) => a.replace('<repo>', repo))], {
    cwd: repo,
    encoding: 'utf8',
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
  const r = run(t, 'start-tab.sh', ['issue-909', 'issue-909 label', '/issue-start']);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-909 w9:tNEW w9:pNEW NOT_STARTED:unknown');
  assert.doesNotMatch(r.stderr, /Traceback/);
});
