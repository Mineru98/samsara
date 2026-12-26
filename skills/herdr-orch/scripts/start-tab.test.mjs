import '../../../tests/isolate-git-env.mjs';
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
  "worktree open") [ -e "$STUB_FIX/open-fails" ] && exit 1; case "$(git -C "$4" rev-parse --absolute-git-dir 2>/dev/null)" in */worktrees/*) echo linked_worktree_source >&2; exit 1;; esac; already=false; [ -e "$STUB_FIX/already-open" ] && already=true
    echo "{\\"result\\":{\\"already_open\\":$already,\\"workspace\\":{\\"workspace_id\\":\\"wWT\\"}}}";;
  "tab create") [ -e "$STUB_FIX/create-fails" ] && exit 1; echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  "tab rename") [ ! -e "$STUB_FIX/rename-fails" ];;
  "pane list") cat "$STUB_FIX/panes.json" 2>/dev/null;;
  "pane process-info") if [ -e "$STUB_FIX/process-once.json" ]; then cat "$STUB_FIX/process-once.json"; rm "$STUB_FIX/process-once.json"; else cat "$STUB_FIX/process.json" 2>/dev/null; fi;;
  "pane get") scroll=0; [ -e "$STUB_FIX/scrolled" ] && [ -e "$STUB_FIX/attempted" ] && scroll=4
    kind=claude; [ -f "$STUB_FIX/codex-screen" ] && kind=codex
    printf '{"result":{"pane":{"agent":"%s","agent_status":"idle","scroll":{"offset_from_bottom":%d}}}}\\n' "$kind" "$scroll";;
  "pane send-text") [ -e "$STUB_FIX/send-fails" ] && exit 1; printf '%s' "$4" > "$STUB_FIX/sent.txt";;
  "pane wait-output") case "$*" in *Pasted*)
    [ -e "$STUB_FIX/observe-fails" ] && { echo '{"error":{"code":"pane_not_found","message":"pane not found"}}' >&2; exit 1; }
    if [ -e "$STUB_FIX/pasted" ] || grep -Eq '\\[Pasted (text|Content)' "$STUB_FIX/sent.txt"; then exit 0; fi
    echo '{"error":{"code":"timeout","message":"timed out waiting for output match"}}' >&2; exit 1;; esac;;
  "pane read")
    phase=initial
    if [ -e "$STUB_FIX/attempted" ]; then phase=retry; elif [ -e "$STUB_FIX/sent.txt" ]; then phase=first-enter; fi
    fault="$STUB_FIX/read-$phase"
    if [ -f "$fault" ]; then
      mode=$(cat "$fault"); rm "$fault"
      case "$mode" in
        error) trap 'exit 1' EXIT;;
        empty) exit 0;;
        blank) printf ' \\t\\n'; exit 0;;
        ansi-blank) printf '\\033[2m \\t\\033[0m\\n'; exit 0;;
        *) printf '%s\\n' "$mode";;
      esac
    fi
    if [ -f "$STUB_FIX/codex-screen" ]; then cat "$STUB_FIX/codex-screen"; exit; fi
    text=$(cat "$STUB_FIX/sent.txt" 2>/dev/null)
    if [ -e "$STUB_FIX/attempted" ]; then
      if [ -e "$STUB_FIX/output-only" ]; then printf '❯ %s\\n● Done\\n' "$text"; text=; fi
      if [ -e "$STUB_FIX/wrong-tail" ]; then text="$text changed"; fi
      if [ -e "$STUB_FIX/ghost" ]; then text=$(printf '\\033[2m%s\\033[0m' "$text"); fi
    fi
    if [ -e "$STUB_FIX/pasted" ]; then printf '❯ %s\\n● 이전 출력\\n' "$text"; text='[Pasted text #1]'; fi
    [ -e "$STUB_FIX/unframed" ] && { printf '❯ %s\\n' "$text"; exit; }
    printf '──────────────────────────────────\\n❯ '
    if [ -e "$STUB_FIX/wrap" ]; then printf '%s' "\${text/prompt-/pro$'\\n  'mpt-}"; else printf '%s' "$text"; fi
    printf '\\n──────────────────────────────────\\n  ? for shortcuts\\n';;
  "agent get") [ -e "$STUB_FIX/get-fails" ] && exit 1
    state=status
    if [ -e "$STUB_FIX/attempted" ]; then state=after-submit; elif [ -e "$STUB_FIX/sent.txt" ]; then state=after-text; fi
    st=$(cat "$STUB_FIX/$state" 2>/dev/null) || st=idle
    [ "$st" = lookup-failed ] && exit 1
    case $st in "{"*) echo "$st";; *) echo "{\\"result\\":{\\"agent\\":{\\"agent_status\\":\\"$st\\"}}}";; esac;;
  "agent send-keys") touch "$STUB_FIX/attempted"; [ ! -e "$STUB_FIX/keys-fail" ];;
  "agent prompt") touch "$STUB_FIX/attempted"
    if [ -f "$STUB_FIX/refusal" ]; then cat "$STUB_FIX/refusal" >&2; exit 1; fi
    printf '%s' "$4" > "$STUB_FIX/sent.txt";;
  "agent wait") [ -e "$STUB_FIX/wait-fails" ] && exit 1; if [ -e "$STUB_FIX/drop-first" ]; then rm "$STUB_FIX/drop-first"; exit 1; fi; :;;
  *) :;;
esac
`;

// only the reused shell's age is faked; every other ps call goes to the real one
const PS_STUB = `#!/usr/bin/env bash
if [ "$1 $2 $3 $4" = "-o etime= -p 10" ]; then cat "$STUB_FIX/etime" 2>/dev/null || echo '   05:00'; else exec /bin/ps "$@"; fi
`;

function run(t, agents, name, { listFails = false, worktree = null, prompt = '/issue-start', marks = [], setup = () => {}, env = {}, from = '', after = () => {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'start-tab-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  writeFileSync(path.join(bin, 'ps'), PS_STUB, { mode: 0o755 });
  writeFileSync(path.join(root, 'agents.json'), JSON.stringify({ result: { agents } }).replaceAll(REPO, repo));
  if (listFails) writeFileSync(path.join(root, 'list-fails'), '');
  for (const mark of marks) writeFileSync(path.join(root, mark), '');
  spawnSync('git', ['init', '-q', repo]);
  setup(repo, root);
  if (worktree) {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
    spawnSync('git', ['worktree', 'add', '-q', '-b', `fix/${worktree}-x`, path.join(root, `repo-issue-${worktree}`)], { cwd: repo });
    mkdirSync(path.join(root, `repo-issue-${worktree}`, 'sub'));
  }
  after(root);
  const r = spawnSync('bash', [SCRIPT, name, `${name} label`, prompt], {
    cwd: from ? path.join(root, from) : repo,
    encoding: 'utf8',
    env: { ...process.env, HOME: root, LAUNCH: '', ORCH: '', PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100', ...env },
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

/**
 * #590. WORKTREE 를 주면 그 워크트리의 workspace 를 열고 tab 을 거기에 워크트리 cwd 로 만든다(--no-focus 유지).
 * 없으면 지금처럼 오케스트레이터 workspace 에 현재 폴더로 만든다.
 */
const lines = (calls, prefix) => calls.split('\n').filter((line) => line.startsWith(prefix));

test('WORKTREE 가 없으면 tab 은 오케스트레이터 workspace 에 현재 폴더로 생긴다', (t) => {
  const r = run(t, [], 'issue-902');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.calls, 'herdr worktree open'), []);
  assert.match(lines(r.calls, 'herdr tab create')[0], /^herdr tab create --workspace w9 --cwd \S+\/repo --label issue-902 label --no-focus$/);
});

test('WORKTREE 를 주면 워크트리 workspace 를 포커스 없이 열고 그 workspace 에 워크트리 cwd 로 tab 을 만든다', (t) => {
  const wt = '/work/repo-issue-902';
  const r = run(t, [], 'issue-902', { env: { WORKTREE: wt } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-902 w9:tNEW w9:pNEW working');
  assert.match(lines(r.calls, 'herdr worktree open')[0], /^herdr worktree open --cwd \S+\/repo --path \/work\/repo-issue-902 --no-focus$/);
  assert.deepEqual(lines(r.calls, 'herdr tab create'), [`herdr tab create --workspace wWT --cwd ${wt} --label issue-902 label --no-focus`]);
  assert.deepEqual(lines(r.calls, 'herdr workspace close'), [], '성공하면 workspace 를 닫지 않는다');
});

test('워크트리 workspace 를 열지 못하면 tab 을 만들지 않고 원인을 알린다', (t) => {
  const r = run(t, [], 'issue-902', { env: { WORKTREE: '/work/repo-issue-902' }, marks: ['open-fails'] });
  assert.equal(r.status, 1);
  assert.equal(r.tabCreates, 0);
  assert.match(r.stderr, /워크트리 workspace 를 열지 못해 tab 을 만들지 않았다: \/work\/repo-issue-902/);
});

test('tab 생성이 실패하면 이번에 연 workspace 만 닫고, 원래 열려 있던 workspace 는 둔다', (t) => {
  const fresh = run(t, [], 'issue-902', { env: { WORKTREE: '/work/repo-issue-902' }, marks: ['create-fails'] });
  assert.equal(fresh.status, 1);
  assert.deepEqual(lines(fresh.calls, 'herdr workspace close'), ['herdr workspace close wWT']);
  assert.match(fresh.stderr, /herdr tab 을 만들지 못했다 \(새로 연 workspace 를 닫았다\)/);
  const open = run(t, [], 'issue-902', { env: { WORKTREE: '/work/repo-issue-902' }, marks: ['create-fails', 'already-open'] });
  assert.equal(open.status, 1);
  assert.deepEqual(lines(open.calls, 'herdr workspace close'), []);
  assert.match(open.stderr, /\(워크트리 workspace wWT 은 이번 실행 전부터 열려 있어 남겨 두었다\. 필요하면 직접 닫는다: herdr workspace close wWT\)/);
});

/** #636. WORKTREE= 가 없어도 대상 워크트리가 있으면 그 workspace 에만 연다. */
const opened = (r) => lines(r.calls, 'herdr worktree open').map((line) => line.replace(/.*--cwd (\S+) --path (\S+) .*/, (_, cwd, wt) => `${path.basename(cwd)} ${path.basename(wt)}`));
const created = (r) => lines(r.calls, 'herdr tab create').map((line) => line.replace(/.*--workspace (\S+) --cwd (\S+) .*/, (_, ws, cwd) => `${ws} ${path.basename(cwd)}`));

for (const [what, name, from] of [
  ['워크트리 루트', 'issue-901', 'repo-issue-901'],
  ['역할이 다른 agent', 'review-12', 'repo-issue-901'],
  ['merge 이름', 'merge-901', 'repo-issue-901'],
]) {
  test(`#636 $PWD 가 연결 워크트리 안이면 그 workspace 에 연다 (${what})`, (t) => {
    const r = run(t, [], name, { worktree: 901, from });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `${name} w9:tNEW w9:pNEW working`);
    assert.deepEqual(opened(r), ['repo repo-issue-901']);
    assert.deepEqual(created(r), ['wWT repo-issue-901']);
  });
}

test('#636 워크트리의 하위 폴더에서 띄우면 작업 폴더는 워크트리 루트다', (t) => {
  const r = run(t, [], 'review-12', { worktree: 901, from: 'repo-issue-901/sub' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(created(r), ['wWT repo-issue-901']);
});

test('#636 메인 체크아웃의 issue-<N> 은 그 이슈의 워크트리 workspace 에 연다', (t) => {
  const r = run(t, [], 'issue-901', { worktree: 901 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(opened(r), ['repo repo-issue-901']);
  assert.deepEqual(created(r), ['wWT repo-issue-901']);
});

for (const name of ['issue-902', 'merge-901', 'review-901', 'fix-901']) {
  test(`#636 메인 체크아웃의 ${name} 은 지금처럼 오케스트레이터 workspace 에 연다`, (t) => {
    const r = run(t, [], name, { worktree: 901 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(opened(r), []);
    assert.deepEqual(created(r), ['w9 repo']);
  });
}

test('#636 WORKTREE= 는 $PWD 의 워크트리보다 우선한다', (t) => {
  const r = run(t, [], 'issue-901', { worktree: 901, from: 'repo-issue-901', env: { WORKTREE: '/work/other' } });
  assert.deepEqual(opened(r), ['repo other']);
  assert.deepEqual(created(r), ['wWT other']);
});

for (const [where, from] of [['워크트리 안', 'repo-issue-901'], ['메인 체크아웃', '']]) {
  test(`#636 ${where}에서 워크트리 workspace 를 열지 못하면 어느 workspace 에도 tab 을 만들지 않는다`, (t) => {
    const r = run(t, [], 'issue-901', { worktree: 901, from, marks: ['open-fails'] });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.tabCreates, 0);
    assert.match(r.stderr, /워크트리 workspace 를 열지 못해 tab 을 만들지 않았다: \S+repo-issue-901/);
  });
}

test('#636 폴더가 지워진(prunable) 워크트리는 대상이 아니다', (t) => {
  const r = run(t, [], 'issue-901', { worktree: 901, after: (root) => rmSync(path.join(root, 'repo-issue-901'), { recursive: true }) });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(opened(r), []);
  assert.deepEqual(created(r), ['w9 repo']);
});

test('#636 --separate-git-dir 체크아웃에서는 git 폴더가 아니라 $PWD 를 --cwd 로 넘긴다', (t) => {
  const separate = (repo, root) => spawnSync('git', ['init', '-q', `--separate-git-dir=${path.join(root, 'gitdir')}`, repo]);
  const r = run(t, [], 'review-12', { setup: separate, env: { WORKTREE: '/work/other' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(opened(r), ['repo other']);
});

test('#636 같은 이슈의 워크트리가 여러 개면 고르지 않고 tab 도 만들지 않는다', (t) => {
  const second = (repo, root) => {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: repo });
    spawnSync('git', ['worktree', 'add', '-q', '-b', 'feat/901-y', path.join(root, 'repo-second')], { cwd: repo });
  };
  const r = run(t, [], 'issue-901', { worktree: 901, setup: second });
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.tabCreates, 0);
  assert.match(r.stderr, /이슈 #901 의 워크트리가 여러 개라[^\n]*WORKTREE=[^\n]*repo-second/);
});

/** #613. 워크트리 workspace 의 유일한 tab 이 워크트리의 유휴 셸이면 새 tab 대신 그 tab 을 쓴다. */
const WT = '/work/repo-issue-902';
const onlyPane = (extra = {}) => ({ pane_id: 'wWT:p1', tab_id: 'wWT:t1', agent_status: 'unknown', foreground_cwd: WT, ...extra });
const processInfo = (...processes) => ({ result: { process_info: { shell_pid: 10, foreground_processes: processes } } });
const SHELL = { pid: 10, name: 'zsh' };
const workspace = ({ panes = [onlyPane()], process = processInfo(SHELL), once = null, age = null } = {}) => (_, root) => {
  if (age) writeFileSync(path.join(root, 'etime'), age);
  if (panes) writeFileSync(path.join(root, 'panes.json'), JSON.stringify({ result: { panes } }));
  if (process) writeFileSync(path.join(root, 'process.json'), JSON.stringify(process));
  if (once) writeFileSync(path.join(root, 'process-once.json'), JSON.stringify(once));
};
const CLEARED = `printf '\\033[H\\033[2J'; cc --mode=dev --model=opus`;
const inputs = (r) => r.calls.split('\n').filter((line) => /^herdr pane (send-keys|run) /.test(line));
const reuse = (t, opts = {}) => run(t, [], 'issue-902', { env: { WORKTREE: WT }, setup: workspace(opts.state), marks: opts.marks });

test('워크트리 workspace 의 빈 tab 하나는 이름을 바꿔 재사용하고 새 tab 을 만들지 않는다', (t) => {
  const r = reuse(t);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'issue-902 wWT:t1 wWT:p1 working');
  assert.equal(r.tabCreates, 0);
  assert.deepEqual(lines(r.calls, 'herdr tab rename'), ['herdr tab rename wWT:t1 issue-902 label']);
  assert.deepEqual(lines(r.calls, 'herdr pane rename'), ['herdr pane rename wWT:p1 issue-902 label']);
  assert.deepEqual(inputs(r), ['herdr pane send-keys wWT:p1 ctrl+c', `herdr pane run wWT:p1 ${CLEARED}`], '남은 입력을 취소하고 화면을 지운 뒤 실행한다');
});

for (const age of ['   00:00', '00:29']) {
  test(`띄운 지 30초가 안 된 셸(${age.trim()})에는 키를 보내지 않는다. rc 가 끊기면 cc 가 정의되지 않는다`, (t) => {
    const r = reuse(t, { state: { age } });
    assert.equal(r.stdout.trim(), 'issue-902 wWT:t1 wWT:p1 working', r.stderr);
    assert.deepEqual(inputs(r), [`herdr pane run wWT:p1 ${CLEARED}`]);
  });
}

for (const age of ['00:30', '01:00:00', '2-03:04:05']) {
  test(`${age} 된 셸은 ctrl+c 로 남은 입력을 취소한다`, (t) => {
    assert.equal(inputs(reuse(t, { state: { age } }))[0], 'herdr pane send-keys wWT:p1 ctrl+c');
  });
}

test('갓 연 workspace 의 셸이 rc 를 읽는 중이면 다시 확인한 뒤 재사용한다', (t) => {
  const r = reuse(t, { state: { once: processInfo(SHELL, { pid: 11, name: 'printf' }) } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.tabCreates, 0);
  assert.equal(lines(r.calls, 'herdr pane process-info').length, 2);
});

for (const [what, state] of [
  ['pane 이 둘', { panes: [onlyPane(), onlyPane({ pane_id: 'wWT:p2' })] }],
  ['tab 이 둘', { panes: [onlyPane(), onlyPane({ pane_id: 'wWT:p2', tab_id: 'wWT:t2' })] }],
  ['agent 있음', { panes: [onlyPane({ agent: 'claude' })] }],
  ['셸이 워크트리 밖', { panes: [onlyPane({ foreground_cwd: '/elsewhere' })] }],
  ['명령 실행 중', { process: processInfo({ pid: 11, name: 'sleep' }) }],
  ['셸이 아닌 프로세스', { process: processInfo({ pid: 10, name: 'vim' }) }],
  ['pane 목록 조회 실패', { panes: null }],
  ['프로세스 조회 실패', { process: null }],
]) {
  test(`${what}: 기존 tab 에 입력하지 않고 새 tab 을 만든다`, (t) => {
    const r = reuse(t, { state });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'issue-902 w9:tNEW w9:pNEW working');
    assert.equal(r.tabCreates, 1);
    assert.doesNotMatch(r.calls, /^herdr (tab rename|pane (run|send-keys|send-text|rename) wWT:)/m);
  });
}

test('WORKTREE 가 메인 체크아웃이면 그 tab 을 쓰지 않는다. 종료 때 workspace 가 함께 닫힌다', (t) => {
  const main = mkdtempSync(path.join(tmpdir(), 'start-tab-main-'));
  t.after(() => rmSync(main, { recursive: true, force: true }));
  mkdirSync(path.join(main, '.git'));
  const r = run(t, [], 'issue-902', { env: { WORKTREE: main }, setup: workspace({ panes: [onlyPane({ foreground_cwd: main })] }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.tabCreates, 1);
});

test('WORKTREE 가 없으면 기존 pane 을 조회하지 않는다', (t) => {
  const r = run(t, [], 'merge-902', { setup: workspace() });
  assert.equal(r.tabCreates, 1);
  assert.deepEqual(lines(r.calls, 'herdr pane list'), []);
});

for (const [what, marks, status] of [['tab 이름 변경', ['rename-fails'], 1], ['첫 프롬프트 착수', ['pasted'], 3]]) {
  test(`재사용한 tab 에서 ${what}이 실패해도 tab 과 workspace 를 닫지 않는다`, (t) => {
    const r = reuse(t, { marks });
    assert.equal(r.status, status, r.stderr);
    assert.equal(r.tabCreates, 0);
    assert.doesNotMatch(r.calls, /^herdr (tab|workspace) close/m);
  });
}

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

/** #621. 저장소 설정의 session.* 로 실행 명령을 정하고 공통 지시를 첫 프롬프트에 붙인다. */
const configured = (settings, files = {}) => (repo) => {
  for (const [file, body] of Object.entries({ '.issue/settings.json': JSON.stringify(settings), ...files })) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), body);
  }
};
const launched = (r) => lines(r.calls, 'herdr pane run')[0]?.replace('herdr pane run w9:pNEW ', '');
const START = { runner: 'cc', mode: 'fe', model: 'claude-opus-5-6[1m]', effort: 'high' };

for (const [what, settings, name, env, command, sent] of [
  ['모드·모델·effort', { start: START }, 'issue-901', {}, "cc --mode=fe '--model=claude-opus-5-6[1m]' --effort=high", '/issue-start #901'],
  ['비운 값은 기본값', { start: { effort: 'low' } }, 'issue-901', {}, 'cc --mode=dev --model=opus --effort=low', '/issue-start #901'],
  ['cx 면 스킬 호출 글자도 $', { start: { runner: 'cx', model: 'sol' } }, 'issue-901', {}, 'cx --mode=dev --model sol -c model_reasoning_effort=high', '$issue-start #901'],
  ['ORCH=codex 의 runner 기본값은 cx', { start: { effort: 'low' } }, 'issue-901', { ORCH: 'codex' }, 'cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=low', '$issue-start #901'],
  ['LAUNCH 우선', { start: START }, 'issue-901', { LAUNCH: 'cc --mode=dev --model=fable' }, 'cc --mode=dev --model=fable', '/issue-start #901'],
  ['LAUNCH 가 cx 면 스킬 호출 글자도 $', {}, 'issue-901', { LAUNCH: 'cx --model sol' }, 'cx --model sol', '$issue-start #901'],
  ['LAUNCH 면 잘못된 실행 설정을 읽지 않음', { start: { model: 'a;b' } }, 'issue-901', { LAUNCH: 'cc' }, 'cc', '/issue-start #901'],
  ['merge agent 는 session.merge', { start: START, merge: { model: 'sol' } }, 'merge-901', {}, 'cc --mode=dev --model=sol --effort=high', '/issue-start #901'],
  ['merge 설정이 없으면 지금 기본값', { start: START }, 'merge-901', {}, 'cc --mode=dev --model=opus', '/issue-start #901'],
]) {
  test(`session 설정: ${what}`, (t) => {
    const r = run(t, [], name, { prompt: '/issue-start #901', env, setup: configured({ session: settings }) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(launched(r), command);
    assert.equal(r.sent, sent);
  });
}

test('사용자 설정의 session.start 도 쓰고, 저장소 설정이 키마다 우선한다', (t) => {
  const r = run(t, [], 'issue-901', {
    setup: (repo, root) => {
      configured({ session: { start: { model: 'sonnet' } } })(repo);
      configured({ session: { start: { model: 'haiku', mode: 'arch' }, instructions: '없는파일.md' } })(root);
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(launched(r), 'cc --mode=arch --model=sonnet');
});

for (const [key, value] of [
  ['runner', 'bash'], ['mode', 'dev --x'], ['mode', '-x'], ['effort', 'high;id'],
  ['model', 'opus; touch pwned'], ['model', '$(id)'], ['model', "a'b"], ['model', '`id`'], ['model', 'a\nid'], ['model', '--x'], ['model', ''], ['model', 5],
]) {
  test(`session.start.${key} = ${JSON.stringify(value)} 는 실행하지 않고 tab 을 열기 전에 알린다`, (t) => {
    const r = run(t, [], 'issue-901', { env: { WORKTREE: WT }, setup: configured({ session: { start: { [key]: value } } }) });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`^✗ SETTINGS_INVALID: .*session\\.start\\.${key}: `));
    assert.doesNotMatch(r.calls, /herdr (worktree open|tab|pane)/);
  });
}

const RULES = { session: { instructions: 'docs/rules.md' } };
const noted = (repo) => `착수 전에 공통 지시 파일 ${repo}/docs/rules.md 을 끝까지 읽고 따른다.`;

for (const [what, env] of [['기본', {}], ['LAUNCH', { LAUNCH: 'cc --mode=dev --model=fable' }]]) {
  test(`공통 지시 파일은 슬래시 명령 뒤에 한 번만 붙는다 (${what})`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', env, setup: configured(RULES, { 'docs/rules.md': 'x' }) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.sent, `/issue-start #901 — ${noted(r.repo)}`);
    assert.equal(enters(r), 1);
  });
}

test('공통 지시를 붙여 700자를 넘으면 명령과 대상만 남기고 지시는 파일에 한 번 담는다 (#530)', (t) => {
  const body = '가'.repeat(670);
  const r = run(t, [], 'issue-901', { prompt: `/issue-start #901 ${body}`, setup: configured(RULES, { 'docs/rules.md': 'x' }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.sent, `/issue-start #901 ${r.prompts[0].path} 의 지시를 Read 로 읽고 그대로 따른다`);
  assert.equal(r.prompts[0].body, `${body} — ${noted(r.repo)}\n`);
});

test('저장소 설정의 git.baseBranch 와 merge.noCi 를 새 키 없이 그대로 전달한다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', setup: configured({ git: { baseBranch: 'dev' }, merge: { noCi: true } }) });
  assert.equal(r.sent, '/issue-start #901 — 저장소 설정: 기준 브랜치 dev, GitHub CI 없음(merge.noCi=true).', r.stderr);
});

test('형식이 틀린 git.baseBranch 와 merge.noCi 는 전달하지 않고 tab 을 막지도 않는다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901', setup: configured({ git: { baseBranch: 5 }, merge: { noCi: 'true' } }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.sent, '/issue-start #901');
});

for (const [what, file, cause] of [
  ['없는 파일', 'docs/none.md', '파일이 없다'],
  ['절대 경로', '/etc/hostname', '상대 경로여야 한다'],
  ['저장소 밖', '../outside.md', '저장소 밖이다'],
  ['이름이 비슷한 형제 폴더', '../repo-x/a.md', '저장소 밖이다'],
  ['밖을 가리키는 링크', 'link.md', '심볼릭 링크가 저장소 밖을 가리킨다'],
  ['밖을 가리키는 폴더 링크', 'linkdir/outside.md', '심볼릭 링크가 저장소 밖을 가리킨다'],
  ['폴더', '.issue', '일반 파일이 아니다'],
]) {
  test(`공통 지시 파일이 ${what}이면 workspace 와 tab 을 열지 않고 원인을 알린다`, (t) => {
    const r = run(t, [], 'issue-901', {
      env: { WORKTREE: WT },
      setup: (repo, root) => {
        configured({ session: { instructions: file } })(repo);
        writeFileSync(path.join(root, 'outside.md'), 'x');
        symlinkSync(path.join(root, 'outside.md'), path.join(repo, 'link.md'));
        symlinkSync(root, path.join(repo, 'linkdir'));
      },
    });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.startsWith(`✗ 공통 지시 파일을 쓸 수 없다: ${file} — `) && r.stderr.includes(cause), r.stderr);
    assert.doesNotMatch(r.calls, /herdr (worktree open|tab|pane)/);
  });
}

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

for (const parent of ['.issue', '.issue/herdr']) {
  test(`${parent} 가 링크면 외부에 하위 디렉터리도 만들지 않는다`, (t) => {
    const r = run(t, [], 'issue-901', {
      prompt: `/issue-start #901 ${'가'.repeat(800)}`,
      setup(repo, root) {
        mkdirSync(path.join(root, 'outside'));
        mkdirSync(path.dirname(path.join(repo, parent)), { recursive: true });
        symlinkSync(path.join(root, 'outside'), path.join(repo, parent));
      },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.tabCreates, 0);
    assert.deepEqual(readdirSync(path.join(r.root, 'outside')), []);
  });
}

test('만 8일 이상 지난 프롬프트 파일은 다음 긴 프롬프트 기동 때 지우고 최근 파일은 남긴다 (#530)', (t) => {
  const r = run(t, [], 'issue-901', {
    prompt: `/issue-start #901 ${'가'.repeat(800)}`,
    setup: (repo) => {
      const dir = path.join(repo, '.issue/herdr/prompts');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'prompt-old'), 'old');
      writeFileSync(path.join(dir, 'prompt-recent'), 'recent');
      const recent = new Date(Date.now() - (8 * 86400e3 - 60000));
      utimesSync(path.join(dir, 'prompt-recent'), recent, recent);
      const old = new Date(Date.now() - (8 * 86400e3 + 60000));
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

const statuses = (before, afterText = before, afterSubmit = afterText) => (_, root) => {
  for (const [file, value] of Object.entries({ status: before, 'after-text': afterText, 'after-submit': afterSubmit })) {
    writeFileSync(path.join(root, file), value);
  }
};
const enters = (r) => r.calls.split('\n').filter((line) => line === 'herdr agent send-keys issue-901 enter').length;

for (const status of ['idle', 'done']) {
  for (const fault of ['error', 'empty', 'blank']) {
    for (const [prompt, phase, expectedInputs] of [
      ['/issue-start', 'initial', []], ['$issue-start', 'initial', []],
      ['/issue-start', 'first-enter', ['pane send-text']],
      ['/issue-start', 'retry', ['pane send-text', 'agent send-keys']],
      ['$issue-start', 'retry', ['agent prompt']],
    ]) {
      test(`pane read ${fault} / ${status} / ${prompt} ${phase} 에서 다음 입력을 보류한다`, (t) => {
        const r = run(t, [], 'issue-901', {
          prompt, marks: ['drop-first'], setup(repo, root) {
            statuses(status)(repo, root);
            writeFileSync(path.join(root, `read-${phase}`), fault);
          },
        });
        const inputs = [...r.calls.matchAll(/^herdr (agent prompt|pane send-text|agent send-keys) /gm)].map((m) => m[1]);
        assert.deepEqual(inputs, expectedInputs);
        assert.equal(r.status, 3, r.stderr);
        assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW SCREEN_UNREADABLE');
      });
    }
  }
}

for (const [notice, result] of [
  ['I trust this folder', 'TRUST_PROMPT'],
  ['Hooks need review', 'HOOKS_REVIEW'],
  ['Update available\nSkip until next version', 'UPDATE_PROMPT'],
]) {
  test(`pane read 첫 Enter 직전에 ${result} 화면이 뜨면 원문이 남아 있어도 제출하지 않는다`, (t) => {
    const r = run(t, [], 'issue-901', {
      setup: (_, root) => writeFileSync(path.join(root, 'read-first-enter'), notice),
    });
    assert.equal(r.sent, '/issue-start');
    assert.equal(enters(r), 0);
    assert.equal(r.stdout.trim(), `issue-901 w9:tNEW w9:pNEW ${result}`);
    assert.equal(r.status, 2, r.stderr);
  });
}

test('pane read 재전송 직전에 색상 코드와 공백만 있으면 이후 working 으로 바꾸지 않는다', (t) => {
  const r = run(t, [], 'issue-901', {
    prompt: '$issue-start', marks: ['drop-first'], setup(repo, root) {
      statuses('idle', 'idle', 'working')(repo, root);
      writeFileSync(path.join(root, 'read-retry'), 'ansi-blank');
    },
  });
  assert.equal(r.sent, '$issue-start');
  assert.equal(enters(r), 0);
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW SCREEN_UNREADABLE');
  assert.equal(r.status, 3, r.stderr);
});

test('pane read 첫 Enter 직전에 보낸 명령만 보호화면 문구를 인용하면 제출한다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901 Hooks need review 문구 수정' });
  assert.equal(r.stdout.trim(), 'issue-901 w9:tNEW w9:pNEW working');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(enters(r), 1);
});

for (const marker of ['[Pasted text #1]', '[Pasted Content 12 chars]']) {
  for (const [screen, status, result] of [[[], 0, 'working'], [['pasted'], 3, 'PASTED'], [['unframed'], 3, 'SEND_FAILED']]) {
    test(`붙여넣기 표지를 인용한 입력 ${marker} / ${screen.join() || '원문'} → ${result}`, (t) => {
      const r = run(t, [], 'issue-901', { prompt: `/issue-start #901 ${marker} 확인`, marks: screen });
      assert.equal(r.stdout.trim().split(' ').at(-1), result);
      assert.equal(r.status, status, r.stderr);
      assert.equal(enters(r), status === 0 ? 1 : 0);
    });
  }
}

test('여러 줄 입력에서 한 줄 전체가 붙여넣기 표지이면 문자와 실제 칩을 구분할 수 없어 제출하지 않는다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/issue-start #901\n[Pasted text #1]' });
  assert.equal(r.stdout.trim().split(' ').at(-1), 'SEND_FAILED');
  assert.equal(r.status, 3, r.stderr);
  assert.equal(enters(r), 0);
});

for (const [marks, result, count] of [
  [[], 'working', 2], [['output-only'], 'NOT_STARTED:idle', 1],
  [['wrong-tail'], 'NOT_STARTED:idle', 1], [['ghost'], 'NOT_STARTED:idle', 1],
  [['scrolled'], 'NOT_STARTED:idle', 1],
]) {
  test(`긴 명령이 파일명 중간에서 접힌 뒤 첫 Enter 누락 / ${marks.join() || '입력 일치'} → ${result}`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: `/issue-start #901 ${'가'.repeat(810)}`, marks: ['drop-first', 'wrap', ...marks] });
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.status, result === 'working' ? 0 : 3, r.stderr);
    assert.equal(enters(r), count);
  });
}

test('파일로 분리한 긴 명령이 화면에서 접혀 남아도 첫 Enter 뒤 늦게 working 이 되면 재전송하지 않는다 (#533)', (t) => {
  const r = run(t, [], 'issue-901', {
    prompt: `/issue-start #901 ${'가'.repeat(810)}`,
    marks: ['wrap', 'wait-fails'],
    setup: statuses('idle', 'idle', 'working'),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(enters(r), 1);
});

for (const [command, args, expectedArgs, body] of [
  ['/issue-merge', '530 531', '530 531', '설명\n둘째 줄'],
  ['/issue-merge', '#530', '#530', '3 단계로 검토'],
  ['/samsara:issue-merge', '#530,', '#530', '#531 다음 회차'],
  ['/samsara:issue-merge', '#530,#531, #532', '#530 #531 #532', '설명\n  들여쓰기'],
  ['/issue-start', '3 단계로', '', '3 단계로'],
  ['/issue-start', '901', '901', '  들여쓴 첫 줄\n\n둘째 문단'],
  ['/issue-merge', '#530foo', '', '#530foo'],
  ['/issue-end', '#901,', '#901', '마무리'],
  ['/issue-create', '#530, #531', '', '#530, #531'],
  ['/mineru-mode', '530 531', '', '530 531'],
  ['/example:issue-merge', '530 531', '', '530 531'],
]) {
  test(`긴 ${command} ${args} 의 대상과 여러 줄 본문을 분리한다`, (t) => {
    const explanation = `\n셋째 줄 ${'끝'.repeat(800)}`;
    const text = expectedArgs ? `${args}\n${body}` : args;
    const r = run(t, [], 'issue-901', { prompt: `${command} ${text}${explanation}` });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.sent, [command, expectedArgs, r.prompts[0].path, '의 지시를 Read 로 읽고 그대로 따른다'].filter(Boolean).join(' '));
    assert.equal(r.prompts[0].body, `${body}${explanation}\n`);
  });
}

for (const prompt of ['$issue-start #901', `$issue-merge #901 #902\n${'가'.repeat(800)}\n마지막 줄`]) {
  test(`${prompt.length}자 비슬래시 프롬프트는 원문을 agent prompt 로만 전송한다`, (t) => {
    const r = run(t, [], 'issue-901', { prompt });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.sent, prompt);
    assert.deepEqual(r.prompts, []);
    assert.match(r.calls, /agent prompt issue-901/);
    assert.doesNotMatch(r.calls, /pane send-text|pane wait-output|agent send-keys/);
  });
}

for (const [marks, result, count] of [[[], 'working', 1], [['output-only'], 'NOT_STARTED:idle', 0], [['wrong-tail'], 'NOT_STARTED:idle', 0]]) {
  test(`여러 줄 일반 입력의 Enter 복구 / ${marks.join() || '입력 일치'} → ${result}`, (t) => {
    const r = run(t, [], 'issue-901', { prompt: '$issue-start #901\n설명을 확인', marks: ['drop-first', ...marks] });
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.status, result === 'working' ? 0 : 3, r.stderr);
    assert.equal(enters(r), count);
  });
}

// Codex 0.175.0, Herdr 0.9.3 `pane read --source visible --format ansi`, 79 columns.
const reset = '\x1b[0m';
const paint = '\x1b[38;5;231m\x1b[48;5;237m';
const codexPadding = reset + paint + ' '.repeat(79) + reset;
const codexEditor = [
  codexPadding,
  reset + '\x1b[1m' + paint + '›' + reset + paint + ' $issue-start #901'.padEnd(78) + reset,
  reset + paint + '  Review the change'.padEnd(79) + reset,
  codexPadding,
].join('\n');
const codexFooter = '  \x1b[38;5;223mgpt-5.3-codex default\x1b[38;5;248m · \x1b[38;5;151m/tmp/repo' + reset;
for (const [name, editor, result, count] of [
  ['현재 입력', codexEditor, 'working', 1],
  ['출력에만 원문', codexEditor.replace('$issue-start #901', 'Another draft'), 'NOT_STARTED:idle', 0],
  ['현재 입력은 빈 칸', codexEditor.replace('$issue-start #901', '').replace('Review the change', ''), 'NOT_STARTED:idle', 0],
  ['흐린 제안', codexEditor.replace('$issue-start', '\x1b[2m$issue-start'), 'NOT_STARTED:idle', 0],
  ['상태줄이 없는 출력', '', 'NOT_STARTED:idle', 0],
]) {
  test(`Codex 구분선 없는 입력창 복구 / ${name}`, (t) => {
    const r = run(t, [], 'issue-901', {
      prompt: '$issue-start #901\nReview the change', marks: ['drop-first'],
      setup(_, root) {
        writeFileSync(path.join(root, 'codex-screen'), [codexEditor, '• Previous response', editor, editor && codexFooter].join('\n'));
      },
    });
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.status, count ? 0 : 3, r.stderr);
    assert.equal(enters(r), count);
  });
}

for (const [name, editor, result] of [
  ['구분선 없는 입력', codexEditor.replace('$issue', '/issue'), 'working'],
  ['구분선 있는 입력', '──────────\n› /issue-start #901\n  Review the change\n──────────', 'working'],
  ['기록에만 슬래시 명령', codexEditor, 'SEND_FAILED'],
]) {
  test(`Codex 첫 Enter / ${name}`, (t) => {
    const r = run(t, [], 'issue-901', {
      prompt: '/issue-start #901\nReview the change', setup(_, root) {
        writeFileSync(path.join(root, 'codex-screen'), [codexEditor.replace('$issue', '/issue'), '• Previous response', editor, codexFooter].join('\n'));
      },
    });
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.status, result === 'working' ? 0 : 3, r.stderr);
    assert.equal(enters(r), result === 'working' ? 1 : 0);
  });
}

for (const [code, result, exit] of [['agent_blocked', 'BLOCKED', 2], ['agent_not_found', 'SEND_FAILED', 3]]) {
  test(`agent prompt 전송 거부 ${code} 뒤 다른 작업이 working 이어도 재시도하지 않는다`, (t) => {
    const r = run(t, [], 'issue-901', {
      prompt: '$issue-start #901', setup(repo, root) {
        statuses('idle', 'idle', 'working')(repo, root);
        writeFileSync(path.join(root, 'refusal'), JSON.stringify({ error: { code }, id: 'cli:agent:prompt' }));
      },
    });
    assert.equal(r.status, exit, r.stderr);
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.sent, null);
    assert.doesNotMatch(r.calls, /agent wait |agent send-keys/);
  });
}

test('슬래시 첫 Enter 전송 실패 뒤 working 은 해당 명령의 착수가 아니다', (t) => {
  const r = run(t, [], 'issue-901', { marks: ['keys-fail'], setup: statuses('idle', 'idle', 'working') });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout.trim().split(' ').at(-1), 'SEND_FAILED');
  assert.equal(enters(r), 1);
  assert.doesNotMatch(r.calls, /agent wait /);
});

for (const n of [700, 701]) {
  test(`${n}자 슬래시 명령 파일 분리 경계`, (t) => {
    const prompt = '/issue-start #901 '.padEnd(n, '가');
    const r = run(t, [], 'issue-901', { prompt });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.prompts.length, n > 700 ? 1 : 0);
    assert.equal(n > 700 ? r.prompts[0].body : r.sent, n > 700 ? `${'가'.repeat(n - '/issue-start #901 '.length)}\n` : prompt);
  });
}

test('명령 이름 자체가 너무 길면 파일과 tab 을 만들지 않는다', (t) => {
  const r = run(t, [], 'issue-901', { prompt: '/' + 'a'.repeat(701) });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.tabCreates, 0);
  assert.deepEqual(r.prompts, []);
});

for (const [prompt, afterText, afterSubmit, result, count] of [
  ['/issue-start', 'lookup-failed', 'idle', 'STATUS_UNKNOWN', 0],
  ['/issue-start', 'working', 'idle', 'ALREADY_WORKING', 0],
  ['/issue-start', 'idle', 'lookup-failed', 'STATUS_UNKNOWN', 1],
  ['/issue-start', 'idle', '{"result":{"agent":{"agent_status":null}}}', 'STATUS_UNKNOWN', 1],
  ['$issue-start', 'idle', 'working', 'working', 0],
]) {
  test(`${prompt} 전송 후 ${afterText}, 제출 후 ${afterSubmit} → ${result}`, (t) => {
    const r = run(t, [], 'issue-901', { prompt, marks: ['wait-fails'], setup: statuses('idle', afterText, afterSubmit) });
    assert.equal(r.stdout.trim().split(' ').at(-1), result);
    assert.equal(r.status, result === 'working' ? 0 : 3, r.stderr);
    assert.equal(enters(r), count);
  });
}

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
  ['working', 'working', ['ALREADY_WORKING', 3]],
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
  "pane get") scroll=0; [ -e "$STUB_FIX/scrolled" ] && [ -e "$STUB_FIX/attempted" ] && scroll=4
    printf '{"result":{"pane":{"agent":"claude","agent_status":"idle","scroll":{"offset_from_bottom":%d}}}}\\n' "$scroll";;
  "agent get") echo '{"result":{"agent":{"agent_status":"idle"}}}';;
  "agent rename") locked name_pane "$3" "$4";;
  "pane send-text") printf '%s' "$4" > "$F/sent-$3";;
  "pane read") printf '──────────\\n❯ %s\\n──────────\\n' "$(cat "$F/sent-$3" 2>/dev/null)";;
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
  return { startTab, tabCreates, repo: path.join(root, 'repo') };
}

test('서로 다른 이름의 긴 기동 둘이 함께 오래된 파일을 정리해도 두 tab 과 두 본문이 남는다', async (t) => {
  const { startTab, tabCreates, repo } = liveRepo(t);
  const dir = path.join(repo, '.issue/herdr/prompts');
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 256; i++) {
    const file = path.join(dir, `prompt-old-${i}`);
    writeFileSync(file, 'old');
    utimesSync(file, 1, 1);
  }
  const bodies = ['a'.repeat(720), 'b'.repeat(720)];
  const results = await Promise.all(bodies.map((body, i) => startTab([`issue-${901 + i}`, 'launch', `/issue-start #${901 + i} ${body}`])));
  assert.deepEqual(results.map((r) => r.status), [0, 0]);
  assert.equal(tabCreates(), 2);
  assert.deepEqual(readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8')).sort(), bodies.map((body) => `${body}\n`));
});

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
  const sections = doc.split(/^## /m);
  for (const heading of ['첫 프롬프트 기동·재시도', '출력 상태·exit 표', '폴더 신뢰 화면', 'codex 업데이트 화면']) {
    const section = sections.find((part) => part.startsWith(heading));
    assert.ok(section, heading);
    assert.doesNotMatch(section, /\btab create\b|\bpane (?:run|send-text) \S|\bagent prompt \S|\bagent send-keys \S+ enter\b/);
    if (heading === '첫 프롬프트 기동·재시도') {
      assert.match(section, /^WORKTREE=<경로> scripts\/start-tab\.sh issue-<N> "#<N> start: <짧은 제목>" "\/issue-start #<N>"$/m);
      // #590: 이슈 tab 은 워크트리를 먼저 만들고 그 workspace 에 연다
      assert.match(section, /^node \.\.\/issue-start\/scripts\/issue-start\.mjs worktree <N> --slug <영문-slug> --no-status/m);
    }
    if (heading === '출력 상태·exit 표') {
      assert.match(section, /^\| `working` \| 0 \|[^\n]*재전송[^\n]*Enter[^\n]*보내지/m);
      assert.match(section, /만 8일 이상 지난 일반 `prompt-\*` 파일/);
    }
  }
});

test('issue-create 의 herdr 착수 명령(next-actions.md)도 이미 붙은 agent 가 있으면 tab 을 만들지 않는다', async (t) => {
  const doc = readFileSync(fileURLToPath(new URL('../../issue-create/references/next-actions.md', import.meta.url)), 'utf8');
  assert.match(doc, /^S=<skill>\/\.\.\/herdr-orch\/scripts\/start-tab\.sh$/m, 'issue-create 는 start-tab.sh 로 착수한다');
  assert.match(doc, /^node "\$I" worktree <번호> --slug <영문-slug> --no-status/m, '#590: 워크트리를 먼저 만든다');
  assert.match(doc, /^export WORKTREE=<경로>$/m, '#590: tab 은 그 워크트리 workspace 에 연다');
  assert.match(doc, /^"\$S" issue-<번호> "#<번호> start: <짧은 제목>" "\/issue-start #<번호>"$/m);
  const { startTab, tabCreates } = liveRepo(t);
  assert.equal((await startTab(['issue-901', '#901 start: 제목', '/issue-start #901'])).status, 0);
  const again = await startTab(['issue-901', '#901 start: 제목', '$issue-start #901'], { ORCH: 'codex' });
  assert.equal(again.status, 4);
  assert.match(again.stdout, /^issue-901 - - ALREADY_RUNNING:issue-901@p\d+$/);
  assert.equal(tabCreates(), 1);
});
