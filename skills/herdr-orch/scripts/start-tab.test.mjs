import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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

/*
 * #257. herdr-orch tab 시작과 issue-create 의 herdr 착수는 같은 start-tab.sh 를 지난다. 확인과 tab 생성은 agent 이름의 lock 안에서 한다.
 * 이 stub 은 tab 생성에 시간이 걸리고, pane 에서 띄운 agent 가 rename 뒤에 목록에 보인다. 상태 쓰기는 mkdir 로 직렬화한다.
 */
const LIVE_STUB = `#!/usr/bin/env bash
F=$STUB_FIX
echo "herdr $*" >> "$F/calls.log"
locked() { until mkdir "$F/lk" 2>/dev/null; do sleep 0.01; done; "$@"; rmdir "$F/lk"; }
agents() { printf '{"result":{"agents":[%s]}}\\n' "$(paste -sd, "$F/agents" 2>/dev/null)"; }
name_pane() { echo "{\\"name\\":\\"$2\\",\\"pane_id\\":\\"$1\\",\\"tab_id\\":\\"t\\",\\"agent_status\\":\\"idle\\",\\"cwd\\":\\"/elsewhere\\"}" >> "$F/agents"; }
case "$1 $2" in
  "agent list") locked agents;;
  "tab create") sleep 1; echo "{\\"result\\":{\\"tab\\":{\\"tab_id\\":\\"t$$\\"},\\"root_pane\\":{\\"pane_id\\":\\"p$$\\"}}}";;
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
  "agent rename") locked name_pane "$3" "$4";;
  *) :;;
esac
`;

function liveRepo(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'start-tab-live-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, 'bin', 'herdr'), LIVE_STUB, { mode: 0o755 });
  spawnSync('git', ['init', '-q', path.join(root, 'repo')]);
  const env = { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100' };
  delete env.SAMSARA_LOCK_OWNERS;
  const startTab = (argv, extraEnv = {}) => new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT, ...argv], { cwd: path.join(root, 'repo'), env: { ...env, ...extraEnv } });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('exit', (status) => resolve({ status, stdout: stdout.trim() }));
  });
  const tabCreates = () => readFileSync(path.join(root, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('herdr tab create')).length;
  return { startTab, tabCreates };
}

test('herdr-orch 와 issue-create 가 같은 이슈를 동시에 착수해도 tab 은 하나만 생기고 다른 쪽은 LAUNCH_IN_PROGRESS 로 멈춘다', async (t) => {
  const { startTab, tabCreates } = liveRepo(t);
  const [orch, create] = await Promise.all([
    startTab(['issue-901', '#901 start: 제목', '/issue-start #901']),
    startTab(['issue-901', '#901 start: 제목', '$issue-start #901'], { ORCH: 'codex' }),
  ]);
  assert.equal(tabCreates(), 1);
  const results = [orch, create].map((r) => `${r.status} ${r.stdout.split(' ').at(-1)}`).sort();
  assert.deepEqual(results, ['0 working', '4 LAUNCH_IN_PROGRESS']);
});

test('issue-create 의 herdr 착수 명령(next-actions.md)도 이미 붙은 agent 가 있으면 tab 을 만들지 않는다', async (t) => {
  const doc = readFileSync(fileURLToPath(new URL('../../issue-create/references/next-actions.md', import.meta.url)), 'utf8');
  assert.match(doc, /^S=<skill>\/\.\.\/herdr-orch\/scripts\/start-tab\.sh$/m, 'issue-create 는 start-tab.sh 로 착수한다');
  assert.match(doc, /^"\$S" issue-<번호> "#<번호> start: <짧은 제목>" "\/issue-start #<번호>"$/m);
  const { startTab, tabCreates } = liveRepo(t);
  assert.equal((await startTab(['issue-901', '#901 start: 제목', '/issue-start #901'])).status, 0);
  const again = await startTab(['issue-901', '#901 start: 제목', '$issue-start #901'], { ORCH: 'codex' });
  assert.equal(again.status, 4);
  assert.match(again.stdout, /^issue-901 - - ALREADY_RUNNING:issue-901@p\d+$/);
  assert.equal(tabCreates(), 1);
});
