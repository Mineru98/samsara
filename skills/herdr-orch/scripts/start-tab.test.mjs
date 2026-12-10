import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
  "pane send-text") [ -e "$STUB_FIX/send-fails" ] && exit 1; printf '%s' "$4" > "$STUB_FIX/sent.txt";;
  "pane wait-output") case "$*" in *Pasted*)
    [ -e "$STUB_FIX/pasted" ] && exit 0
    [ -e "$STUB_FIX/observe-fails" ] && { echo '{"error":{"code":"pane_not_found","message":"pane not found"}}' >&2; exit 1; }
    echo '{"error":{"code":"timeout","message":"timed out waiting for output match"}}' >&2; exit 1;; esac;;
  "pane read") cat "$STUB_FIX/sent.txt" 2>/dev/null;;
  "agent get") [ -e "$STUB_FIX/get-fails" ] && exit 1
    st=$(head -n 1 "$STUB_FIX/status" 2>/dev/null) || st=
    [ "$(wc -l 2>/dev/null < "$STUB_FIX/status" || echo 0)" -gt 1 ] && { tail -n +2 "$STUB_FIX/status" > "$STUB_FIX/status.n"; mv "$STUB_FIX/status.n" "$STUB_FIX/status"; }
    case $st in "{"*) echo "$st";; *) echo "{\\"result\\":{\\"agent\\":{\\"agent_status\\":\\"\${st:-idle}\\"}}}";; esac;;
  "agent prompt") printf '%s' "$4" > "$STUB_FIX/sent.txt"; [ -e "$STUB_FIX/wait-fails" ] && exit 1; :;;
  "agent wait") [ -e "$STUB_FIX/wait-fails" ] && exit 1; :;;
  *) :;;
esac
`;

function run(t, agents, name, { listFails = false, worktree = null, prompt = '/issue-start', marks = [], setup = () => {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'start-tab-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  writeFileSync(path.join(root, 'agents.json'), JSON.stringify({ result: { agents } }).replaceAll(REPO, repo));
  if (listFails) writeFileSync(path.join(root, 'list-fails'), '');
  for (const mark of marks) writeFileSync(path.join(root, mark), '');
  spawnSync('git', ['init', '-q', repo]);
  setup(repo, root);
  if (worktree) {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
    spawnSync('git', ['worktree', 'add', '-q', '-b', `fix/${worktree}-x`, path.join(root, `repo-issue-${worktree}`)], { cwd: repo });
  }
  const r = spawnSync('bash', [SCRIPT, name, `${name} label`, prompt], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100' },
  });
  const calls = existsSync(path.join(root, 'calls.log')) ? readFileSync(path.join(root, 'calls.log'), 'utf8') : '';
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  const dir = path.join(repo, '.issue/herdr/prompts');
  const prompts = existsSync(dir) ? readdirSync(dir).map((f) => ({ path: path.join(dir, f), body: readFileSync(path.join(dir, f), 'utf8'), mode: statSync(path.join(dir, f)).mode & 0o777 })) : [];
  return { ...r, calls, root, repo, prompts, sent: read(path.join(root, 'sent.txt')), tabCreates: calls.split('\n').filter((line) => line.startsWith('herdr tab create')).length };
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

test('700자를 넘는 슬래시 프롬프트는 본문을 파일로 옮기고 짧은 슬래시 명령만 보낸다 (#530)', (t) => {
  const body = `목표: ${'가'.repeat(900)}\n둘째 줄`;
  const r = run(t, [], 'merge-901', { prompt: `/mineru-mode ${body}` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'merge-901 w9:tNEW w9:pNEW working');
  assert.equal(r.prompts.length, 1);
  assert.equal(r.prompts[0].body, `${body}\n`);
  assert.equal(r.sent, `/mineru-mode ${r.prompts[0].path} 의 지시를 Read 로 읽고 그대로 따른다`);
  assert.ok(r.sent.length <= 700);
});

test('긴 /issue-merge 다중 이슈 프롬프트는 대상 이슈 번호를 슬래시 명령 인자로 남기고 설명만 파일로 옮긴다 (#530)', (t) => {
  const body = `이 저장소는 GitHub CI 가 없다. ${'설명 '.repeat(300)}`;
  const r = run(t, [], 'merge-530-531', { prompt: `/issue-merge #530 #531 ${body}` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.prompts.length, 1);
  assert.equal(r.prompts[0].body, `${body}\n`);
  assert.equal(r.sent, `/issue-merge #530 #531 ${r.prompts[0].path} 의 지시를 Read 로 읽고 그대로 따른다`);
});

test('프롬프트 파일은 agent 이름과 무관한 새 파일로 만들고, 같은 이름의 기존 파일이나 그 링크 대상을 덮어쓰지 않는다 (#530)', (t) => {
  const r = run(t, [], 'issue-901', {
    prompt: `/issue-start #901 ${'가'.repeat(800)}`,
    setup: (repo, root) => {
      writeFileSync(path.join(root, 'victim'), 'keep');
      mkdirSync(path.join(repo, '.issue/herdr/prompts'), { recursive: true });
      symlinkSync(path.join(root, 'victim'), path.join(repo, '.issue/herdr/prompts/issue-901.md'));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(path.join(r.root, 'victim'), 'utf8'), 'keep');
  const made = r.prompts.filter((p) => path.basename(p.path) !== 'issue-901.md');
  assert.equal(made.length, 1);
  assert.equal(made[0].mode, 0o600);
  assert.ok(r.sent.includes(made[0].path));
});

test('prompts 디렉터리가 저장소 밖을 가리키면 파일을 쓰지 않고 tab 도 만들지 않는다 (#530)', (t) => {
  const outside = (root) => path.join(root, 'outside');
  const r = run(t, [], 'issue-901', {
    prompt: `/issue-start #901 ${'가'.repeat(800)}`,
    setup: (repo, root) => { mkdirSync(outside(root)); mkdirSync(path.join(repo, '.issue/herdr'), { recursive: true }); symlinkSync(outside(root), path.join(repo, '.issue/herdr/prompts')); },
  });
  assert.equal(r.status, 1);
  assert.equal(r.tabCreates, 0);
  assert.deepEqual(readdirSync(outside(r.root)), []);
});

test('7일 넘은 프롬프트 파일은 다음 긴 프롬프트 기동 때 지우고 최근 파일은 남긴다 (#530)', (t) => {
  const r = run(t, [], 'issue-901', {
    prompt: `/issue-start #901 ${'가'.repeat(800)}`,
    setup: (repo) => {
      const dir = path.join(repo, '.issue/herdr/prompts');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'prompt-old'), 'old');
      writeFileSync(path.join(dir, 'prompt-recent'), 'recent');
      const old = new Date(Date.now() - 8 * 86400e3);
      utimesSync(path.join(dir, 'prompt-old'), old, old);
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const names = r.prompts.map((p) => path.basename(p.path));
  assert.ok(!names.includes('prompt-old'));
  assert.ok(names.includes('prompt-recent'));
  assert.equal(names.length, 2);
});

test('짧은 슬래시 프롬프트는 파일 없이 그대로 보낸다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.sent, '/issue-start #901');
  assert.deepEqual(r.prompts, []);
});

test('슬래시 프롬프트가 입력창에서 [Pasted ...] 로 접히면 제출하지 않고 PASTED 로 exit 3', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', marks: ['pasted'] });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW PASTED');
  assert.doesNotMatch(r.calls, /send-keys issue-901 enter/);
});

for (const [mark, what] of [['send-fails', '입력 전송'], ['observe-fails', '입력창 관찰']]) {
  test(`슬래시 프롬프트의 ${what}이 실패하면 Enter 를 보내지 않고 SEND_FAILED 로 exit 3 (#530)`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', marks: [mark] });
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW SEND_FAILED');
    assert.doesNotMatch(r.calls, /send-keys issue-901 enter/);
  });
}

const statuses = (...lines) => (repo, root) => writeFileSync(path.join(root, 'status'), `${lines.join('\n')}\n`);

for (const [what, opts, expected, sent] of [
  ['처음부터 blocked 면', { setup: statuses('blocked') }, ['BLOCKED', 2], false],
  ['상태 조회에 실패하면', { marks: ['get-fails'] }, ['STATUS_UNKNOWN', 3], false],
  ['입력 뒤 제출 직전에 blocked 로 바뀌면', { setup: statuses('idle', 'blocked') }, ['BLOCKED', 2], true],
]) {
  test(`슬래시 프롬프트는 agent 가 ${what} 거기서 멈추고 Enter 를 보내지 않는다 (#530)`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', ...opts });
    assert.equal(r.stdout.trim(), `issue-901 w9:tNEW w9:pNEW ${expected[0]}`);
    assert.equal(r.status, expected[1], r.stderr);
    assert.equal(/pane send-text/.test(r.calls), sent);
    assert.doesNotMatch(r.calls, /send-keys issue-901 enter/);
  });
}

const raw = (status) => `{"result":{"agent":${JSON.stringify(status === undefined ? {} : { agent_status: status })}}}`;

for (const [what, status, expected] of [
  ['null', null, ['STATUS_UNKNOWN', 3]],
  ['빈 문자열', '', ['STATUS_UNKNOWN', 3]],
  ['필드 없음', undefined, ['STATUS_UNKNOWN', 3]],
  ["알 수 없는 값 'weird'", 'weird', ['STATUS_UNKNOWN', 3]],
  ['working', 'working', ['STATUS_UNKNOWN', 3]],
  ['blocked', 'blocked', ['BLOCKED', 2]],
]) {
  test(`슬래시 프롬프트 입력 직전 agent_status 가 ${what} 이면 입력·Enter 를 보내지 않는다 (#530)`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', setup: statuses(raw(status)) });
    assert.equal(r.stdout.trim(), `issue-901 w9:tNEW w9:pNEW ${expected[0]}`);
    assert.equal(r.status, expected[1], r.stderr);
    assert.doesNotMatch(r.calls, /pane send-text|send-keys issue-901 enter/);
  });
}

test('슬래시 프롬프트 입력 뒤 제출 직전 agent_status 가 알 수 없는 값이면 Enter 를 보내지 않고 STATUS_UNKNOWN 으로 exit 3 (#530)', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', setup: statuses('idle', raw('weird')) });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW STATUS_UNKNOWN');
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.calls, /pane send-text/);
  assert.doesNotMatch(r.calls, /send-keys issue-901 enter/);
});

for (const status of [null, '']) {
  test(`Enter 재전송 직전 agent_status 가 ${JSON.stringify(status)} 이면 다시 보내지 않고 STATUS_UNKNOWN 으로 exit 3 (#530)`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '$issue-start #901', marks: ['wait-fails'], setup: statuses(raw(status)) });
    assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW STATUS_UNKNOWN');
    assert.equal(r.status, 3, r.stderr);
    assert.doesNotMatch(r.calls, /send-keys issue-901 enter/);
  });
}

test('첫 Enter 뒤 대기가 끝난 다음 working 이 되면 Enter 를 다시 보내지 않고 working 으로 exit 0 (#530)', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', marks: ['wait-fails'], setup: statuses('idle', 'idle', 'working') });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW working');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.split('\n').filter((l) => l === 'herdr agent send-keys issue-901 enter').length, 1);
});

test('done 상태에서는 슬래시 프롬프트를 입력하고 제출한다 (#530)', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', setup: statuses('done', 'done') });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW working');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /send-keys issue-901 enter/);
});

test('Enter 재전송 직전에 blocked 로 바뀌면 다시 보내지 않고 BLOCKED 로 exit 2 (#530)', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', marks: ['wait-fails'], setup: statuses('idle', 'idle', 'blocked') });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW BLOCKED');
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.calls.split('\n').filter((l) => l === 'herdr agent send-keys issue-901 enter').length, 1);
});

test('일반 프롬프트는 agent prompt 로 보내고, Enter 재전송 직전에 blocked 면 보내지 않고 BLOCKED 로 exit 2', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '$issue-start #901', marks: ['wait-fails'], setup: statuses('blocked') });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW BLOCKED');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.calls, /agent prompt issue-901 \$issue-start #901/);
  assert.doesNotMatch(r.calls, /pane send-text|send-keys issue-901 enter/);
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
  "agent get") echo '{"result":{"agent":{"agent_status":"idle"}}}';;
  "agent rename") locked name_pane "$3" "$4";;
  "pane wait-output") echo '{"error":{"code":"timeout","message":"timed out waiting for output match"}}' >&2; exit 1;;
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

test('tab-launch.md 는 첫 프롬프트의 기동·재시도에 start-tab.sh 만 안내한다', () => {
  const doc = readFileSync(new URL('../references/tab-launch.md', import.meta.url), 'utf8');
  const launch = doc.split('## pane 옮기기')[0]; // 이후의 키 조작은 기동이 아니라 사용자 답변 대리다.
  assert.match(launch, /^scripts\/start-tab\.sh issue-<N> "#<N> start: <짧은 제목>" "\/issue-start #<N>"$/m);
  assert.doesNotMatch(launch, /\btab create\b|\bpane (?:run|send-text) ["$<]|\bagent prompt ["$<\w]|\bagent send-keys \S+ enter\b/);
  assert.match(launch, /-mtime \+7[^\n]*만 8일 이상/);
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
