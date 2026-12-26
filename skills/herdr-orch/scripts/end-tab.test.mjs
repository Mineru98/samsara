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
  "agent get") printf '{"result":{"agent":{"agent_status":"%s","pane_id":"w7:p1","tab_id":"w7:t1","workspace_id":"w7"}}}' "$STATUS";;
  "agent read") printf 'issue-end 11단계 다음 행동\\n❯ 2. 여기서 종료\\n';;
  "workspace get") [ -e "$STUB_FIX/workspace.json" ] || exit 1; cat "$STUB_FIX/workspace.json";;
  "tab close") [ -z "$TAB_FAIL" ] || exit 1;;
  *) :;;
esac
`;

const WORKTREE_ONLY_TAB = { tab_count: 1, worktree: { is_linked_worktree: true } };

function run(t, args, { script = 'end-tab.sh', workspace = WORKTREE_ONLY_TAB, status = 'idle', tabFail = '' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'end-tab-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  if (workspace) writeFileSync(path.join(root, 'workspace.json'), JSON.stringify({ result: { workspace } }));
  const r = spawnSync('bash', [path.join(DIR, script), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, STATUS: status, TAB_FAIL: tabFail },
  });
  const log = path.join(root, 'calls.log');
  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  const count = (pattern) => calls.split('\n').filter((line) => pattern.test(line)).length;
  return { ...r, calls, closes: count(/^herdr tab close /), enters: count(/^herdr agent send-keys \S+ enter$/) };
}

test('워크트리 workspace 의 마지막 tab 도 닫는다(herdr 가 workspace 를 함께 닫는다)', (t) => {
  const r = run(t, ['issue-638']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'closed w7:t1 (issue-638)');
  assert.equal(r.enters, 1, '종료 선택지에 답한다');
  assert.match(r.calls, /^herdr tab close w7:t1$/m);
});

for (const [what, workspace] of [
  ['tab 이 더 있는 워크트리 workspace', { tab_count: 2, worktree: { is_linked_worktree: true } }],
  ['메인 체크아웃 workspace', { tab_count: 1, worktree: { is_linked_worktree: false } }],
  ['worktree 정보가 없는 workspace', { tab_count: 3 }],
]) {
  test(`${what}에서는 그 tab 만 닫는다`, (t) => {
    const r = run(t, ['merge-638'], { workspace });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'closed w7:t1 (merge-638)');
    assert.equal(r.closes, 1);
    assert.doesNotMatch(r.calls, /workspace close/);
  });
}

test('workspace 를 조회하지 못하면 아무것도 닫지 않고 알린다', (t) => {
  const r = run(t, ['issue-638'], { workspace: null });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /✗ workspace 를 조회하지 못해 tab 을 닫지 않았다: issue-638/);
  assert.equal(r.closes, 0);
});

for (const [status, args] of [['working', ['issue-638']], ['blocked', ['issue-638']], ['unknown', ['issue-638']], ['working', ['--close', 'issue-638']]]) {
  for (const [where, workspace] of [['워크트리의 마지막 tab', WORKTREE_ONLY_TAB], ['다른 tab', { tab_count: 3 }]]) {
    test(`${args.join(' ')}: agent 가 ${status} 면 ${where}을 닫지 않는다`, (t) => {
      const r = run(t, args, { status, workspace });
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, new RegExp(`agent 가 ${status} 상태라 종료하지 않았다`));
      assert.equal(r.closes, 0);
    });
  }
}

for (const status of ['blocked', 'unknown']) {
  test(`--close 는 질문에 답하지 않고 ${status} 상태의 tab 을 닫는다`, (t) => {
    const r = run(t, ['--close', 'issue-638'], { status });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'closed w7:t1 (issue-638)');
    assert.equal(r.enters, 0);
    assert.doesNotMatch(r.calls, /agent read/);
  });
}

test('tab 을 닫지 못하면 성공으로 보고하지 않는다', (t) => {
  const r = run(t, ['issue-638'], { tabFail: '1' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /✗ herdr tab 을 닫지 못했다: issue-638 \(tab w7:t1\)/);
});

for (const [what, tabFail, expected] of [['성공', '', /^AUTO issue-638 closed w7:t1 /], ['실패', '1', /^NEEDS issue-638 ✗ herdr tab 을 닫지 못했다/]]) {
  test(`handle.sh 는 end-tab.sh ${what}를 그대로 알린다`, (t) => {
    const r = run(t, ['issue-638'], { script: 'handle.sh', tabFail });
    assert.match(r.stdout, expected, r.stderr);
  });
}
