import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./watchdog.sh', import.meta.url));
const TIMEOUT = fileURLToPath(new URL('./watchdog-timeout.py', import.meta.url));

test('portable timeout preserves command status and terminates timed out commands', () => {
  const ok = spawnSync('python3', [TIMEOUT, '2', process.execPath, '-e', 'process.exit(7)']);
  assert.equal(ok.status, 7);
  const expired = spawnSync('python3', [TIMEOUT, '1', process.execPath, '-e', 'setTimeout(() => {}, 30000)'], { timeout: 5000 });
  assert.equal(expired.status, 124);
  const descendant = `const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', 'process.on(\"SIGTERM\", () => {}); setTimeout(() => process.exit(), 4500)'], { stdio: 'inherit' }); setInterval(() => {}, 1000);`;
  const tree = spawnSync('python3', [TIMEOUT, '1', process.execPath, '-e', descendant], { timeout: 3500 });
  assert.ifError(tree.error);
  assert.equal(tree.status, 124);
});

// herdr·gh stub: 데이터는 $STUB_FIX/<파일>, 회차별 덮어쓰기는 $STUB_FIX/r<회차>/<파일>.
// 회차는 매 점검의 첫 조회인 `herdr agent list` 가 올린다. fail-<키> 파일이 있으면 그 조회가 실패한다.
// missing-issue-<번호> 가 있으면 그 이슈 상태 조회가 실제 gh 처럼 not found 로 실패한다.
const STUB_COMMON = `F=\${STUB_FIX:?}
echo "$(basename "$0") $*" >> "$F/calls.log"
pick() { r=$(cat "$F/round" 2>/dev/null || echo 0); if [ -e "$F/r$r/$1" ]; then echo "$F/r$r/$1"; else echo "$F/$1"; fi; }
failed() { [ -e "$(pick "fail-$1")" ]; }
`;

const HERDR_STUB = `#!/usr/bin/env bash
${STUB_COMMON}case "$1 $2" in
  "agent list")
    r=$(( $(cat "$F/round" 2>/dev/null || echo 0) + 1 )); echo "$r" > "$F/round"
    failed agent-list && exit 1
    cat "$(pick agents.json)";;
  "agent prompt") failed agent-prompt && exit 1; printf '%s\\t%s\\n' "$3" "$4" >> "$F/prompts.log";;
  "tab create") failed tab-create && exit 1; echo '{"result":{"root_pane":{"pane_id":"p-new"}}}';;
  "agent get") python3 -c 'import json,sys; t=sys.argv[2]; a=[x for x in json.load(open(sys.argv[1]))["result"]["agents"] if t in (x.get("name"), x.get("pane_id"))]
print(json.dumps({"result":{"agent":a[0]}} if a else {"error":{"code":"agent_not_found","message":"agent target "+t+" not found"}})); sys.exit(0 if a else 1)' "$(pick agents.json)" "$3";;
  *) :;;
esac
`;

const GH_STUB = `#!/usr/bin/env bash
${STUB_COMMON}out() { failed "$1" && exit 1; f=$(pick "$2"); [ -e "$f" ] && cat "$f"; exit 0; }
case "$1 $2" in
  "issue list") out issue-list issues-label.txt;;
  "issue view")
    case "$*" in
      *"--json body"*) out "issue-body-$3" "issue-$3-body";;
      *blockedBy*) failed "rel-$3" && exit 1
         f=$(pick "issue-$3-rel"); if [ -e "$f" ]; then cat "$f"
         else printf '{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\n' "$3"; fi;;
      *"state,url,labels,body"*) failed "issue-$3" && exit 1
         [ -e "$(pick "missing-issue-$3")" ] && { echo "GraphQL: Could not resolve to an issue or pull request with the number of $3. (repository.issue)" >&2; exit 1; }
         f=$(pick "issue-$3-state"); s=OPEN; [ -e "$f" ] && s=$(cat "$f")
         b=$(pick "issue-$3-body"); [ -e "$b" ] || b=/dev/null
         python3 -c 'import json,sys; print(json.dumps({"state": sys.argv[1], "url": "https://github.com/o/r/issues/" + sys.argv[2], "labels": [], "body": open(sys.argv[3]).read()}))' "$s" "$3" "$b";;
      *) failed "issue-$3" && exit 1
         [ -e "$(pick "missing-issue-$3")" ] && { echo "GraphQL: Could not resolve to an issue or pull request with the number of $3. (repository.issue)" >&2; exit 1; }
         f=$(pick "issue-$3-state"); if [ -e "$f" ]; then cat "$f"; else echo OPEN; fi;;
    esac;;
  "pr list") case "$*" in *merged*) out pr-merged merged.txt;; *) out pr-open prs.txt;; esac;;
  "run list") out run runs.txt;;
  "release view") f=$(pick release.txt); [ -e "$f" ] || exit 1; cat "$f";;
  *) :;;
esac
`;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

function agentsJson(orchStatus, extra = []) {
  const agents = [
    ...(orchStatus ? [{ workspace_id: 'w9', name: 'orch-1', pane_id: 'p1', agent_status: orchStatus }] : []),
    ...extra.map(([name, st]) => ({ workspace_id: 'w9', name, pane_id: `p-${name}`, agent_status: st })),
    { workspace_id: 'w1', name: 'other-ws', pane_id: 'p9', agent_status: 'idle' },
  ];
  return JSON.stringify({ result: { agents } });
}

/** 임시 저장소(bare origin 포함) + stub bin + 픽스처 폴더. files 는 {상대경로: 내용}. */
function setup(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-watch-'));
  const bin = path.join(root, 'bin');
  const fix = path.join(root, 'fix');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  mkdirSync(fix);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB);
  writeFileSync(path.join(bin, 'gh'), GH_STUB);
  chmodSync(path.join(bin, 'herdr'), 0o755);
  chmodSync(path.join(bin, 'gh'), 0o755);
  git(root, 'init', '-q', '--bare', 'origin.git');
  git(root, 'init', '-q', '-b', 'main', 'repo');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  git(repo, 'push', '-q', 'origin', 'main');
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(fix, rel)), { recursive: true });
    writeFileSync(path.join(fix, rel), body);
  }
  return { root, fix, repo, bin, state: path.join(repo, '.issue', 'watchdog') };
}

function run(ctx, args) {
  const env = { ...process.env, STUB_FIX: ctx.fix, PATH: `${ctx.bin}:${process.env.PATH}` };
  delete env.HERDR_WORKSPACE_ID;
  return spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 60000 });
}

const base = (ctx, extra = []) => [
  '--repo', ctx.repo, '--version', '9.9.9', '--orch', 'orch-1', '--workspace', 'w9', '--interval', '1', ...extra,
];
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function within(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} 대기 시간 초과 (${ms}ms)`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

const OPEN_BATCH = {
  'agents.json': agentsJson('working', [['issue-850', 'blocked']]),
  'issues-label.txt': '850:OPEN\n852:CLOSED\n',
  'issue-852-state': 'CLOSED\n',
  'issue-850-body': '## 배경\n\n#999 참고\n\n## 선행 이슈\n\n- #852\n- #853\n\n## 후행 이슈\n\n- #854\n',
  'prs.txt': '901\tfeat/850-x\tabc1234\tfalse\tMERGEABLE\tCLEAN\tFAILURE:1,IN_PROGRESS:1,SUCCESS:2\n',
  'merged.txt': '#899 (2026-11-30 10:00)\n',
  'runs.txt': 'def5678 completed success\n',
  'fail-issue-858': '',
};

const DONE_BATCH = {
  'agents.json': agentsJson('idle'),
  'issues-label.txt': '850:CLOSED\n',
  'issue-850-state': 'CLOSED\n',
  'release.txt': 'v9.9.9 https://example.test/releases/v9.9.9\n',
};

test('필수 인자가 빠지면 한국어 사용법을 내고 exit 2', () => {
  const ctx = setup({});
  try {
    const r = run(ctx, ['--repo', ctx.repo]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /필수 인자가 빠졌다: --version --orch --workspace/);
    assert.match(r.stderr, /사용법: watchdog\.sh/);
    assert.equal(run(ctx, [...base(ctx), '--interval', '3s']).status, 2);
    assert.equal(run(ctx, [...base(ctx), '--issues', '850,abc']).status, 2);
    assert.equal(run(ctx, [...base(ctx), '--bogus']).status, 2);
    for (const flag of ['--interval', '--spawn-after', '--timeout']) {
      assert.equal(run(ctx, [...base(ctx), flag, '0']).status, 2, `${flag} 0`);
    }
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('1회 점검: status.txt 가 한국어 섹션으로 나오고 조회 실패를 오류로 표시한다', () => {
  const ctx = setup(OPEN_BATCH);
  try {
    const r = run(ctx, base(ctx, ['--issues', '850,852,853,858', '--rounds', '1']));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    for (const h of ['[오케스트레이터]', '[에이전트] workspace w9', '[추적 이슈] --issues + issues.txt', '[미해결 이슈] version:9.9.9 + 추적 이슈',
      '[착수 가능 / 선행 대기]', '[열린 PR]', '[최근 merge]', '[기준 브랜치]', '[워크트리]', '[릴리즈]']) {
      assert.ok(s.includes(h), `섹션 누락: ${h}\n${s}`);
    }
    assert.match(s, /^진척 없음 0분 0초 · 상태 서명 [0-9a-f]{12}$/m);
    assert.match(s, /^조회 오류: 이슈 #858 상태 — 이번 회차는 진척·완료로 세지 않음$/m);
    assert.match(s, /orch-1 — 작업 중\(working\)/);
    assert.match(s, /issue-850 — 질문 대기\(blocked\)/);
    assert.doesNotMatch(s, /other-ws/);
    assert.match(s, /#850 열림 · #852 닫힘 · #853 열림 · #858 조회 실패/);
    assert.match(s, /^ {2}#850 #853 #858$/m);
    assert.match(s, /착수 가능: #853 #858/);
    assert.match(s, /^ {4}#850 ← #853$/m);
    assert.match(s, /PR #901 feat\/850-x \(abc1234\)/);
    assert.match(s, /merge: 충돌 없음 · 바로 merge 가능 \(MERGEABLE\/CLEAN\)/);
    assert.match(s, /체크: 실패 1 · 진행 중 1 · 성공 2/);
    assert.match(s, /CI: def5678 완료\/성공/);
    assert.match(s, /v9\.9\.9 — 아직 없음/);
    assert.equal(existsSync(path.join(ctx.state, 'DONE')), false);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('실행 중 issues.txt 에 더한 이슈와 새 tab 이 다음 회차 status.txt 에 나타난다', async () => {
  const ctx = setup({
    'agents.json': agentsJson('working'),
    'r2/agents.json': agentsJson('working', [['issue-860', 'working']]),
    'issues-label.txt': '850:OPEN\n',
  });
  let child;
  try {
    const env = { ...process.env, STUB_FIX: ctx.fix, PATH: `${ctx.bin}:${process.env.PATH}` };
    child = spawn('bash', [SCRIPT, ...base(ctx, ['--interval', '3', '--rounds', '2'])], { env, stdio: 'ignore' });
    let ended = null;
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => { ended = code ?? signal; resolve(code); }));
    const status = path.join(ctx.state, 'status.txt');
    await within((async () => {
      while (!read(status)) {
        assert.equal(ended, null, `status.txt 를 쓰기 전에 스크립트가 끝남 (exit ${ended})`);
        await sleep(100);
      }
    })(), 20000, 'status.txt');
    const first = read(status);
    assert.doesNotMatch(first, /#860/);
    assert.doesNotMatch(first, /issue-860/);
    writeFileSync(path.join(ctx.state, 'issues.txt'), '#860\n');
    assert.equal(await within(exited, 20000, '스크립트 종료'), 0);
    const s = read(status);
    assert.match(s, /^ {2}#860 열림$/m);
    assert.match(s, /^ {2}#850 #860$/m);
    assert.match(s, /issue-860 — 작업 중\(working\)/);
  } finally {
    child?.kill();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('issues.txt 파싱: 쉼표·여러 줄·# 접두·--issues 중복은 합치고 잘못된 줄은 버린다', () => {
  const ctx = setup({ 'agents.json': agentsJson('working'), 'issues-label.txt': '' });
  try {
    mkdirSync(ctx.state, { recursive: true });
    writeFileSync(path.join(ctx.state, 'issues.txt'), '#860, 861\n862,#863\n\tabc\n 850 \n12x\n\n#860\n');
    const r = run(ctx, base(ctx, ['--issues', '850,#861', '--rounds', '1']));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    assert.match(s, /^ {2}#850 열림 · #860 열림 · #861 열림 · #862 열림 · #863 열림$/m);
    assert.match(s, /^조회 오류: 없음$/m);
    const views = read(path.join(ctx.fix, 'calls.log')).match(/^gh issue view \d+ --json state/gm);
    assert.equal(views.length, 5);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('조회 실패 회차는 상태가 바뀌어도 진척으로 세지 않는다', () => {
  const changed = { 'r2/issues-label.txt': '850:OPEN\n852:CLOSED\n860:OPEN\n' };
  const ok = setup({ ...OPEN_BATCH, ...changed });
  const bad = setup({ ...OPEN_BATCH, ...changed, 'r2/fail-pr-merged': '' });
  try {
    assert.equal(run(ok, base(ok, ['--rounds', '2'])).status, 0);
    assert.match(read(path.join(ok.state, 'status.txt')), /^진척 없음 0분 0초/m);

    assert.equal(run(bad, base(bad, ['--rounds', '2'])).status, 0);
    const s = read(path.join(bad.state, 'status.txt'));
    assert.match(s, /^조회 오류: 최근 merge/m);
    assert.match(s, /#860/);
    assert.doesNotMatch(s, /^진척 없음 0분 0초/m);
  } finally {
    rmSync(ok.root, { recursive: true, force: true });
    rmSync(bad.root, { recursive: true, force: true });
  }
});

test('완료는 오류 없는 조회 2회 연속에서만 선언한다', () => {
  const done = setup(DONE_BATCH);
  const broken = setup({ ...DONE_BATCH, 'r2/fail-pr-open': '', 'r4/fail-agent-list': '' });
  try {
    const r = run(done, base(done, ['--issues', '850', '--rounds', '5']));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(path.join(done.fix, 'round')).trim(), '2');
    assert.match(read(path.join(done.state, 'DONE')), /^DONE .* v9\.9\.9 /);
    assert.match(read(path.join(done.state, 'watchdog.log')), /완료 검증: 오류 없는 조회 2회 연속/);
    assert.match(read(path.join(done.fix, 'prompts.log')), /^orch-1\t\[watchdog\] 완료 검증/);

    // 회차: 정상 → PR 조회 실패 → 정상 → herdr 조회 실패 → 정상. 연속 2회가 없어 끝까지 완료가 아니다
    const b = run(broken, base(broken, ['--issues', '850', '--rounds', '5']));
    assert.equal(b.status, 0, b.stderr);
    assert.equal(read(path.join(broken.fix, 'round')).trim(), '5');
    assert.equal(existsSync(path.join(broken.state, 'DONE')), false);
    assert.doesNotMatch(read(path.join(broken.state, 'watchdog.log')), /완료 검증/);
  } finally {
    rmSync(done.root, { recursive: true, force: true });
    rmSync(broken.root, { recursive: true, force: true });
  }
});

test('추적 목록의 없는 번호는 not found 로 표시만 하고 완료를 막지 않는다', () => {
  const ctx = setup({ ...DONE_BATCH, 'missing-issue-999': '' });
  try {
    const r = run(ctx, base(ctx, ['--issues', '850,999', '--rounds', '5']));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    assert.match(s, /^ {2}#850 닫힘 · #999 없음\(not found\)$/m);
    assert.match(s, /^조회 오류: 없음$/m);
    assert.match(s, /^\[미해결 이슈\].*\n {2}없음$/m);
    assert.equal(read(path.join(ctx.fix, 'round')).trim(), '2');
    assert.match(read(path.join(ctx.state, 'DONE')), /^DONE .* v9\.9\.9 /);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('정체 처리: 깨우기 실패가 기준 횟수에 닿으면 교체 스폰, working·blocked 는 건드리지 않는다', () => {
  const fast = ['--stall', '0', '--wake-cooldown', '0', '--spawn-after', '2'];
  const idle = setup({ ...OPEN_BATCH, 'agents.json': agentsJson('idle'), 'fail-agent-prompt': '' });
  const working = setup(OPEN_BATCH);
  const blocked = setup({ ...OPEN_BATCH, 'agents.json': agentsJson('blocked') });
  const missing = setup({ ...OPEN_BATCH, 'agents.json': agentsJson(null) });
  const herdrDown = setup({ ...OPEN_BATCH, 'fail-agent-list': '' });
  const spawnFail = setup({ ...OPEN_BATCH, 'agents.json': agentsJson(null), 'r2/agents.json': agentsJson('working'),
    'r2/fail-pr-merged': '', 'fail-tab-create': '' });
  try {
    run(idle, base(idle, [...fast, '--rounds', '2', '--plan', 'plans/batch.md']));
    const log = read(path.join(idle.state, 'watchdog.log'));
    assert.match(log, /깨우기 실패 #1 orch-1 \(사유: 진척 없음 0분 0초\)/);
    assert.match(log, /깨우기 실패 #2 orch-1/);
    assert.match(log, /교체 오케스트레이터 스폰 \(사유: 진척 없음/);
    const calls = read(path.join(idle.fix, 'calls.log'));
    assert.match(calls, /herdr tab create --workspace w9 --cwd .* --label 오케스트레이터 9\.9\.9 \(교체\) --no-focus/);
    assert.match(calls, /herdr pane run p-new cc --mode=dev --model=opus/);
    assert.match(calls, /herdr agent prompt orch-1 \/samsara:herdr-orch .*plans\/batch\.md 와 .*status\.txt 를 읽고 version:9\.9\.9 배치/);

    run(working, base(working, [...fast, '--rounds', '1']));
    assert.match(read(path.join(working.state, 'watchdog.log')), /작업 중 — 방해하지 않음 orch-1/);
    run(blocked, base(blocked, [...fast, '--rounds', '1']));
    assert.match(read(path.join(blocked.state, 'watchdog.log')), /질문 대기 중 — 건드리지 않음 orch-1/);
    for (const ctx of [working, blocked]) {
      assert.doesNotMatch(read(path.join(ctx.fix, 'calls.log')), /agent prompt|tab create/);
    }

    run(missing, base(missing, [...fast, '--rounds', '1']));
    assert.match(read(path.join(missing.state, 'watchdog.log')), /교체 오케스트레이터 스폰 \(사유: 오케스트레이터 없음\)/);

    // 스폰이 실패한 뒤, 조회 오류로 진척 초기화가 안 되는 회차에도 working 오케스트레이터는 건드리지 않는다
    run(spawnFail, base(spawnFail, [...fast, '--rounds', '2']));
    const sfLog = read(path.join(spawnFail.state, 'watchdog.log'));
    assert.match(sfLog, /교체 스폰 실패/);
    assert.match(sfLog, /작업 중 — 방해하지 않음 orch-1/);
    assert.equal(read(path.join(spawnFail.fix, 'calls.log')).match(/tab create/g).length, 1);

    run(herdrDown, base(herdrDown, [...fast, '--rounds', '1']));
    assert.match(read(path.join(herdrDown.state, 'watchdog.log')), /herdr 조회 실패 — 깨우기·교체 보류/);
    assert.match(read(path.join(herdrDown.state, 'status.txt')), /orch-1 — 알 수 없음 \(herdr 조회 실패\)/);
    assert.doesNotMatch(read(path.join(herdrDown.fix, 'calls.log')), /tab create/);
  } finally {
    for (const ctx of [idle, working, blocked, missing, herdrDown, spawnFail]) rmSync(ctx.root, { recursive: true, force: true });
  }
});

for (const [name, body] of [['{}', '{}'], ['null', 'null'], ['agents 가 객체', '{"result":{"agents":{}}}'], ['상태 없는 오케스트레이터', '{"result":{"agents":[{"name":"orch-1","workspace_id":"w9"}]}}']]) {
  test(`herdr agent list 가 예상 밖 JSON(${name})이면 Traceback 없이 herdr 조회 오류로 센다`, () => {
    const ctx = setup({ ...OPEN_BATCH, 'agents.json': body });
    try {
      const r = run(ctx, base(ctx, ['--rounds', '1']));
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /Traceback|Error/);
      const s = read(path.join(ctx.state, 'status.txt'));
      assert.match(s, /^조회 오류: herdr 에이전트 목록/m);
      assert.match(s, /^ {2}orch-1 — 알 수 없음 \(herdr 조회 실패\)$/m);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  });
}

test('정수 옵션 오류는 그 옵션의 실제 하한을 말한다', () => {
  const ctx = setup({});
  try {
    for (const [flag, min] of [['--interval', 1], ['--spawn-after', 1], ['--timeout', 1], ['--stall', 0], ['--wake-cooldown', 0], ['--rounds', 0]]) {
      for (const value of ['abc', '-1', ...(min === 1 ? ['0'] : [])]) {
        const r = run(ctx, [...base(ctx), flag, value]);
        assert.equal(r.status, 2, `${flag} ${value}`);
        assert.deepEqual(r.stderr.split('\n').slice(0, 3), [`✗ ${flag} 는 ${min} 이상의 정수다: ${value}`, '', '사용법: watchdog.sh --repo <저장소 경로> --version <X.Y.Z> --orch <오케스트레이터 에이전트 이름> [옵션]']);
      }
    }
    assert.equal(run(ctx, [...base(ctx), '--stall', '0', '--rounds', '1']).status, 0, '대조군: 하한 0 옵션은 0 을 받는다');
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('값 옵션에 빈 문자열을 주면 값이 빠진 것으로 보고 원인·사용법과 exit 2 로 멈춘다', () => {
  const ctx = setup({});
  try {
    for (const flag of ['--repo', '--version', '--orch', '--workspace', '--issues', '--interval', '--base', '--state-dir', '--plan', '--spawn-prompt', '--spawn-cmd', '--rounds']) {
      const r = run(ctx, [...base(ctx), flag, '']);
      assert.equal(r.status, 2, `${flag} '': ${r.stderr}`);
      assert.deepEqual(r.stderr.split('\n').slice(0, 3), [`✗ ${flag} 에 값이 필요하다`, '', '사용법: watchdog.sh --repo <저장소 경로> --version <X.Y.Z> --orch <오케스트레이터 에이전트 이름> [옵션]']);
      assert.equal(r.stdout, '');
    }
    assert.equal(read(path.join(ctx.fix, 'calls.log')), '');
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});
