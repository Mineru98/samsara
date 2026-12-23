import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const DIR = import.meta.dirname;

// The agent leaves the pane after EXIT_AFTER ctrl+c presses.
const HERDR_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
ended() { [ -e "$STUB_FIX/ended" ]; }
case "$1 $2" in
  "agent get") ended && exit 1
    printf '{"result":{"agent":{"agent_status":"%s","pane_id":"w7:p1","tab_id":"w7:t1","workspace_id":"w7"}}}' "$STATUS";;
  "agent read") printf 'issue-end 11단계 다음 행동\\n❯ 2. 여기서 종료\\n';;
  "agent send-keys") ended && exit 1
    if [ "$4" = ctrl+c ]; then echo x >> "$STUB_FIX/presses"; [ "$(wc -l < "$STUB_FIX/presses")" -lt "$EXIT_AFTER" ] || touch "$STUB_FIX/ended"; fi;;
  "workspace get") [ -e "$STUB_FIX/workspace.json" ] || exit 1; cat "$STUB_FIX/workspace.json";;
  "pane get") if ended && [ "$LEFT" != agent ]; then echo '{"result":{"pane":{}}}'; else echo '{"result":{"pane":{"agent":"claude"}}}'; fi;;
  "pane process-info") pid=11; name=claude; ended && [ "$LEFT" != process ] && { pid=10; name=zsh; }
    printf '{"result":{"process_info":{"shell_pid":10,"foreground_processes":[{"pid":%d,"name":"%s"}]}}}' "$pid" "$name";;
  *) :;;
esac
`;

const WORKTREE_ONLY_TAB = { tab_count: 1, worktree: { is_linked_worktree: true } };

function run(t, args, { script = 'end-tab.sh', workspace = WORKTREE_ONLY_TAB, status = 'idle', exitAfter = 2, left = '' } = {}) {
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
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, STATUS: status, EXIT_AFTER: String(exitAfter), LEFT: left },
  });
  const log = path.join(root, 'calls.log');
  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  const count = (pattern) => calls.split('\n').filter((line) => pattern.test(line)).length;
  return { ...r, calls, presses: count(/^herdr agent send-keys \S+ ctrl\+c$/), closes: count(/^herdr tab close /), enters: count(/^herdr agent send-keys \S+ enter$/) };
}

test('워크트리 workspace 의 마지막 tab 은 닫지 않고 agent 만 종료한다', (t) => {
  const r = run(t, ['issue-613']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'kept w7:t1 (issue-613): agent 를 종료하고 tab 을 남겼다');
  assert.equal(r.enters, 1, '종료 선택지에 답한다');
  assert.equal(r.presses, 2);
  assert.equal(r.closes, 0);
});

for (const [what, workspace] of [
  ['tab 이 더 있는 워크트리 workspace', { tab_count: 2, worktree: { is_linked_worktree: true } }],
  ['메인 체크아웃 workspace', { tab_count: 1, worktree: { is_linked_worktree: false } }],
  ['worktree 정보가 없는 workspace', { tab_count: 3 }],
]) {
  test(`${what}의 tab 은 지금처럼 닫는다`, (t) => {
    const r = run(t, ['merge-613'], { workspace });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'closed w7:t1 (merge-613)');
    assert.equal(r.closes, 1);
    assert.equal(r.presses, 0);
  });
}

test('workspace 를 조회하지 못하면 tab 을 닫지도 agent 를 끄지도 않고 알린다', (t) => {
  const r = run(t, ['issue-613'], { workspace: null });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /✗ workspace 를 조회하지 못해 tab 을 닫지 않았다: issue-613/);
  assert.equal(r.closes + r.presses, 0);
});

test('agent 종료를 확인하지 못하면 성공으로 보고하지 않는다', (t) => {
  const r = run(t, ['issue-613'], { exitAfter: 99 });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /✗ agent 종료를 확인하지 못했다: issue-613 \(tab w7:t1\)/);
  assert.equal(r.presses, 4);
  assert.equal(r.closes, 0);
});

for (const [left, what] of [['agent', 'pane 에 agent 가 남으면'], ['process', '셸 앞에 다른 프로세스가 남으면']]) {
  test(`${what} 종료로 보고하지 않는다`, (t) => {
    const r = run(t, ['issue-613'], { left });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /agent 종료를 확인하지 못했다.*end-tab\.sh --close/);
    assert.equal(r.closes, 0);
  });
}

for (const [status, args] of [['working', ['issue-613']], ['blocked', ['issue-613']], ['working', ['--close', 'issue-613']]]) {
  test(`${args.join(' ')}: agent 가 ${status} 면 ctrl+c 를 보내지 않는다`, (t) => {
    const r = run(t, args, { status });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`agent 가 ${status} 상태라 종료하지 않았다`));
    assert.equal(r.presses + r.closes, 0);
  });
}

for (const status of ['blocked', 'unknown']) {
  test(`--close 는 질문에 답하지 않고, ${status} 상태의 마지막 tab 도 agent 만 종료한다`, (t) => {
    const r = run(t, ['--close', 'issue-613'], { status });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^kept w7:t1 /);
    assert.equal(r.enters, 0);
    assert.doesNotMatch(r.calls, /agent read/);
    assert.equal(r.closes, 0);
  });
}

for (const [what, exitAfter, expected] of [['성공', 2, /^AUTO issue-613 kept w7:t1 /], ['실패', 99, /^NEEDS issue-613 ✗ agent 종료를 확인하지 못했다/]]) {
  test(`handle.sh 는 end-tab.sh ${what}를 그대로 알린다`, (t) => {
    const r = run(t, ['issue-613'], { script: 'handle.sh', exitAfter });
    assert.match(r.stdout, expected, r.stderr);
  });
}
