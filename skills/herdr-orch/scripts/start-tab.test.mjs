import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./start-tab.sh', import.meta.url));

const HERDR_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
case "$1 $2" in
  "agent list") [ -e "$STUB_FIX/list-fails" ] && exit 1; cat "$STUB_FIX/agents.json";;
  "tab create") echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
  *) :;;
esac
`;

function run(t, agents, name, { listFails = false, worktree = null } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'start-tab-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  writeFileSync(path.join(root, 'agents.json'), JSON.stringify({ result: { agents } }).replaceAll(REPO, repo));
  if (listFails) writeFileSync(path.join(root, 'list-fails'), '');
  spawnSync('git', ['init', '-q', repo]);
  if (worktree) {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
    spawnSync('git', ['worktree', 'add', '-q', '-b', `fix/${worktree}-x`, path.join(root, `repo-issue-${worktree}`)], { cwd: repo });
  }
  const r = spawnSync('bash', [SCRIPT, name, `${name} label`, '/issue-start'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100' },
  });
  const calls = existsSync(path.join(root, 'calls.log')) ? readFileSync(path.join(root, 'calls.log'), 'utf8') : '';
  return { ...r, calls, tabCreates: calls.split('\n').filter((line) => line.startsWith('herdr tab create')).length };
}

const REPO = '<repo>';
const agent = (name, extra = {}) => ({ name, pane_id: `w9:p-${name}`, tab_id: 'w9:t1', agent_status: 'working', cwd: REPO, ...extra });

test('이미 같은 이슈에 착수 agent 가 붙어 있으면 tab 을 만들지 않고 exit 4', (t) => {
  const r = run(t, [agent('orch-0400'), agent('issue-901', { agent_status: 'blocked' })], 'issue-901');
  assert.equal(r.status, 4, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-901 - - ALREADY_RUNNING:issue-901@w9:p-issue-901');
  assert.equal(r.tabCreates, 0);
});

test('겹치는 agent 가 없으면 지금처럼 tab 을 만들고 착수한다', (t) => {
  const r = run(t, [agent('orch-0400'), agent('issue-901'), agent('merge-902-903')], 'issue-902');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-902 w9:tNEW w9:pNEW working');
  assert.equal(r.tabCreates, 1);
});

test('merge tab 은 같은 이슈의 merge agent 와만 겹친다', (t) => {
  assert.equal(run(t, [agent('issue-901')], 'merge-901-902').status, 0);
  const dup = run(t, [agent('merge-902-905')], 'merge-901-902');
  assert.equal(dup.status, 4);
  assert.match(dup.stdout, /ALREADY_RUNNING:merge-902-905@/);
  assert.equal(dup.tabCreates, 0);
});

test('agent 목록을 조회하지 못하면 띄우지 않고 exit 4', (t) => {
  const r = run(t, [], 'issue-901', { listFails: true });
  assert.equal(r.status, 4);
  assert.equal(r.stdout.trim(), 'issue-901 - - AGENT_LOOKUP_FAILED');
  assert.equal(r.tabCreates, 0);
});

test('다른 저장소의 같은 번호 이슈 agent 는 겹치지 않지만, 같은 이름은 herdr 전체에서 하나라 겹친다', (t) => {
  const other = { cwd: '/elsewhere', foreground_cwd: '/elsewhere' };
  const free = run(t, [agent('helper', { ...other, foreground_cwd: '/elsewhere/repo-issue-901' }), agent('merge-901', other)], 'issue-901');
  assert.equal(free.status, 0, free.stderr);
  assert.equal(free.tabCreates, 1);
  const named = run(t, [agent('issue-901', other)], 'issue-901');
  assert.equal(named.status, 4);
  assert.equal(named.stdout.trim(), 'issue-901 - - ALREADY_RUNNING:issue-901@w9:p-issue-901');
  assert.equal(named.tabCreates, 0);
});

test('이슈 워크트리 안에서 도는 이름 없는 agent 와 겹치면 그 pane 을 알리고 멈춘다', (t) => {
  const r = run(t, [agent(null, { pane_id: 'w9:p7', cwd: `${REPO}/../repo-issue-901` })], 'issue-901', { worktree: 901 });
  assert.equal(r.status, 4, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-901 - - ALREADY_RUNNING:-@w9:p7');
  assert.equal(r.stderr, '');
  assert.equal(r.tabCreates, 0);
});
