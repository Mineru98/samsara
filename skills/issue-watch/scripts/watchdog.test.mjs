import '../../../tests/isolate-git-env.mjs';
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

// gh 는 REST(gh api)만 받는다. 다른 하위 명령(issue·pr·run·release 는 GraphQL)이 오면 unexpected.log 에 남기고 실패한다.
// 픽스처 파일은 사람이 읽는 줄 형식이고, ghapi.py 가 이를 실제 REST 응답 모양(소문자 state·PR 섞인 이슈 목록·mergeable_state 등)으로 바꿔 돌려준다.
const GH_STUB = `#!/usr/bin/env bash
${STUB_COMMON}[ "$1" = api ] || { echo "$*" >> "$F/unexpected.log"; exit 1; }
exec python3 "$F/ghapi.py" "$@"
`;

const GH_API_PY = `import json, os, re, sys
F = os.environ["STUB_FIX"]
args = sys.argv[1:]
ep = next(a for a in args if a.startswith("repos/")).replace("repos/{owner}/{repo}/", "", 1)
params = {}
for i, a in enumerate(args):
    if a in ("-f", "-F"):
        k, _, v = args[i + 1].partition("=")
        params[k] = v

def pick(name):
    r = open(F + "/round").read().strip() if os.path.exists(F + "/round") else "0"
    p = F + "/r" + r + "/" + name
    return p if os.path.exists(p) else F + "/" + name
def has(name): return os.path.exists(pick(name))
def text(name, default=""): return open(pick(name)).read() if has(name) else default
def lines(name): return [l for l in text(name).splitlines() if l.strip()]
def request():
    with open(F + "/requests.log", "a") as log: print(text("round").strip(), ep, file=log)
request()
def out(o):
    # 실제 gh api --paginate 는 페이지마다 JSON 문서를 이어 붙여 출력한다. paginate 픽스처가 있으면 둘로 나눠 그렇게 낸다
    if "--paginate" in args and has("paginate"):
        key = next((k for k in ("check_runs", "statuses") if isinstance(o, dict) and k in o), None)
        items = o[key] if key else o
        if len(items) >= 2:
            request()  # gh 한 번이 두 번째 HTTP 페이지도 읽는다
            half = len(items) // 2
            for part in (items[:half], items[half:]):
                print(json.dumps({**o, key: part} if key else part))
            sys.exit(0)
    if "--include" in args:
        print("HTTP/2.0 200 OK")
        print("X-Ratelimit-Remaining: " + text("remaining", "4500").strip())
        key = next((k for k in ("check_runs", "statuses") if isinstance(o, dict) and k in o), None)
        if ep == "pulls" and params.get("state") == "open":
            page = int(params.get("page", "1"))
            size = int(params["per_page"])
            if page * size < len(o): print('Link: <https://api.github.com/next>; rel="next"')
            o = o[(page-1)*size:page*size]
        elif key and len(o[key]) > 100:
            page = int(params.get("page", "1"))
            if page * 100 < len(o[key]): print('Link: <https://api.github.com/next>; rel="next"')
            o = {**o, key: o[key][(page-1)*100:page*100]}
        elif key and has("paginate") and len(o[key]) >= 2:
            half = len(o[key]) // 2
            if params.get("page", "1") == "1":
                print('Link: <https://api.github.com/next>; rel="next"')
                o = {**o, key: o[key][:half]}
            else: o = {**o, key: o[key][half:]}
        print()
    print(json.dumps(o)); sys.exit(0)
def err(msg): sys.stderr.write(msg + "\\n"); sys.exit(1)
def failed(key):
    if has("fail-" + key): err("gh: HTTP %s (stub)" % (text("fail-" + key).strip() or "502"))
def sha(s7): return (s7 + "0" * 40)[:40]

def issue(n, state, closing=False, pr=False):
    o = {"number": int(n), "state": state.lower(), "html_url": "https://github.com/o/r/%s/%s" % ("pull" if pr else "issues", n),
         "body": text("issue-%s-body" % n), "labels": [{"name": "status:close"}] if closing else [],
         "sub_issues_summary": {"total": 0, "completed": 0, "percent_completed": 0},
         "issue_dependencies_summary": {"blocked_by": 0, "blocking": 0, "total_blocked_by": 0, "total_blocking": 0}}
    if has("parent-" + n): o["parent_issue_url"] = "https://api.github.com/repos/o/r/issues/" + text("parent-" + n)
    if pr: o["pull_request"] = {"url": "https://api.github.com/repos/o/r/pulls/" + str(n)}
    return o

if ep == "issues":
    failed("issue-list")
    items = {}
    for l in lines("issues-label.txt"):
        n, _, st = l.partition(":")
        it = items.setdefault(n, {"state": "OPEN", "closing": False, "pr": False})
        if st == "closing": it["closing"] = True
        elif st == "PR": it["pr"] = True
        else: it["state"] = st
    out([issue(n, v["state"], v["closing"], v["pr"]) for n, v in items.items()])

m = re.fullmatch(r"issues/(\\d+)", ep)
if m:
    n = m.group(1)
    failed("issue-" + n)
    if has("missing-issue-" + n): err("gh: Not Found (HTTP 404)")
    st = text("issue-%s-state" % n, "OPEN").strip()
    out(issue(n, st.split(":")[0], st.endswith(":closing")))

m = re.fullmatch(r"issues/(\\d+)/parent", ep)
if m:
    n = m.group(1)
    failed("parent-" + n)
    p = text("parent-" + n)
    out(issue(p, text("issue-%s-state" % p, "OPEN").strip()))

prs = [l.split("\\t") for l in lines("prs.txt")]   # 번호 브랜치 oid7 초안 mergeable mergeStateStatus 체크집계
def pr(p):
    return {"number": int(p[0]), "state": "open", "head": {"ref": p[1], "sha": sha(p[2])}, "draft": p[3] == "true",
            "updated_at": text("updated-" + p[0], "2026-12-01T00:00:00Z"), "base": {"ref": "main", "sha": sha("abcdef0")}}
if ep == "pulls" and params.get("state") == "open":
    failed("pr-open")
    out([pr(p) for p in prs])

m = re.fullmatch(r"pulls/(\\d+)", ep)
if m:
    p = next(p for p in prs if p[0] == m.group(1))
    failed("pr-" + p[0])
    out({**pr(p), "mergeable": {"MERGEABLE": True, "CONFLICTING": False}.get(p[4]), "mergeable_state": p[5].lower()})

m = re.fullmatch(r"commits/([0-9a-f]+)/(check-runs|status)", ep)
if m:
    p = next(p for p in prs if sha(p[2]) == m.group(1))
    failed(m.group(2) + "-" + params.get("page", "1"))
    runs, statuses = [], []
    for item in (p[6] if len(p) > 6 else "").split(","):
        if not item: continue
        k, _, c = item.partition(":")
        for _ in range(int(c)):
            if k in ("ERROR", "PENDING"): statuses.append({"state": k.lower()})
            elif k in ("IN_PROGRESS", "QUEUED", "WAITING", "REQUESTED"): runs.append({"status": k.lower(), "conclusion": None})
            else: runs.append({"status": "completed", "conclusion": k.lower()})
    out({"total_count": len(runs), "check_runs": runs} if m.group(2) == "check-runs" else {"state": "pending", "statuses": statuses})

if ep == "pulls" and params.get("state") == "closed":
    failed("pr-merged")
    merged = []
    for l in lines("merged.txt"):   # "#899 (2026-11-30 10:00)"
        d = re.fullmatch(r"#(\\d+) \\((\\S+) (\\S+)\\)", l.strip())
        merged.append({"number": int(d.group(1)), "merged_at": "%sT%s:00Z" % (d.group(2), d.group(3))})
    out(merged + [{"number": 1, "merged_at": None}])   # merge 하지 않고 닫은 PR 은 거른다

if ep == "actions/runs":
    failed("run")
    out({"workflow_runs": [{"head_sha": sha(r[0]), "status": r[1], "conclusion": r[2] if len(r) > 2 else None} for r in (l.split() for l in lines("runs.txt"))]})

if ep.startswith("releases/tags/"):
    failed("release")
    if not has("release.txt"): err("gh: Not Found (HTTP 404)")
    tag, url = text("release.txt").split()
    out({"tag_name": tag, "html_url": url})

open(F + "/unexpected.log", "a").write("endpoint " + ep + "\\n")
err("gh: unexpected endpoint " + ep)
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
  writeFileSync(path.join(fix, 'ghapi.py'), GH_API_PY);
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

/** gh 는 REST(gh api)로만 불렸고, GraphQL 을 쓰는 issue·pr·run·release 하위 명령은 한 번도 불리지 않았다. */
function assertRestOnly(ctx) {
  const calls = read(path.join(ctx.fix, 'calls.log')).split('\n').filter((l) => l.startsWith('gh '));
  assert.ok(calls.length > 0);
  assert.deepEqual(calls.filter((l) => !l.startsWith('gh api -X GET repos/{owner}/{repo}/')), []);
  assert.equal(read(path.join(ctx.fix, 'unexpected.log')), '');
}

const OPEN_BATCH = {
  'agents.json': agentsJson('working', [['issue-850', 'blocked']]),
  'issues-label.txt': '850:OPEN\n852:CLOSED\n950:PR\n',
  'issue-852-state': 'CLOSED\n',
  'issue-850-body': '## 배경\n\n#999 참고\n\n## 선행 이슈\n\n- #852\n- #853\n\n## 후행 이슈\n\n- #854\n',
  'prs.txt': '901\tfeat/850-x\tabc1234\tfalse\tMERGEABLE\tCLEAN\tFAILURE:1,IN_PROGRESS:1,SUCCESS:2\n',
  'merged.txt': '#899 (2026-11-30 10:00)\n#905 (2026-12-01 09:30)\n',
  'runs.txt': 'def5678 completed success\n',
  'fail-issue-858': '',
};

const DONE_BATCH = {
  'agents.json': agentsJson('idle'),
  'issues-label.txt': '850:CLOSED\n',
  'issue-850-state': 'CLOSED\n',
  'release.txt': 'v9.9.9 https://example.test/releases/v9.9.9\n',
};

test('--paginate 로 페이지가 이어 붙은 응답(JSON 문서 여러 개)도 한 목록으로 읽는다', () => {
  const ctx = setup({ ...OPEN_BATCH, 'issues-label.txt': '850:OPEN\n852:CLOSED\n853:OPEN\n854:OPEN\n', paginate: '' });
  try {
    const r = run(ctx, base(ctx, ['--rounds', '1']));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    assert.match(s, /^ {2}#850 #853 #854$/m, '두 페이지에 걸친 이슈를 모두 읽는다');
    assert.match(s, /체크: 실패 1 · 진행 중 1 · 성공 2/, 'check-runs 가 두 페이지로 와도 합산한다');
    assertRestOnly(ctx);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('GraphQL 한도가 소진돼 gh issue·pr·run·release 가 모두 실패해도 REST 조회로 완료를 확정한다', () => {
  // 가짜 gh 는 api 가 아닌 하위 명령을 실패시킨다. 예전 조회 방식이면 모든 조회가 실패해 완료 확정에 닿지 못한다
  const ctx = setup(DONE_BATCH);
  try {
    const r = run(ctx, base(ctx, ['--issues', '850', '--rounds', '5']));
    assert.equal(r.status, 0, r.stderr);
    assert.match(read(path.join(ctx.state, 'status.txt')), /^조회 오류: 없음$/m);
    assert.match(read(path.join(ctx.state, 'DONE')), /^DONE .* v9\.9\.9 /);
    assertRestOnly(ctx);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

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

test('워크트리 workspace 에서 이 저장소의 워크트리를 cwd 로 도는 이슈 agent 도 에이전트로 센다 (#590)', () => {
  const ctx = setup({});
  try {
    const wt = path.join(ctx.root, 'repo-issue-850');
    git(ctx.repo, 'worktree', 'add', '-q', '-b', 'feat/850-x', wt);
    const agents = [
      { workspace_id: 'w9', name: 'orch-1', pane_id: 'p1', agent_status: 'idle' },
      { workspace_id: 'w2', name: 'issue-850', pane_id: 'w2:p2', agent_status: 'blocked', cwd: wt },
      { workspace_id: 'w3', name: 'nested', pane_id: 'w3:p1', agent_status: 'idle', cwd: path.join(wt, 'sub') },
      { workspace_id: 'w1', name: 'other-ws', pane_id: 'p9', agent_status: 'idle', cwd: `${wt}-other` },
    ];
    writeFileSync(path.join(ctx.fix, 'agents.json'), JSON.stringify({ result: { agents } }));
    const r = run(ctx, base(ctx, ['--issues', '850', '--rounds', '1']));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    assert.match(s, /issue-850 — 질문 대기\(blocked\)/);
    assert.match(s, /nested — /);
    assert.doesNotMatch(s, /other-ws/, '이름만 비슷한 다른 경로는 세지 않는다');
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
    assert.match(s, /^정체 판정 보류 · 상태 서명 [0-9a-f]{12}$/m);
    assert.match(s, /^조회 오류: 이슈 #858 상태 — 이번 회차는 진척·완료로 세지 않음$/m);
    assert.match(s, /orch-1 — 작업 중\(working\)/);
    assert.match(s, /issue-850 — 질문 대기\(blocked\)/);
    assert.doesNotMatch(s, /other-ws/);
    assert.match(s, /#850 열림 · #852 닫힘 · #853 열림 · #858 조회 실패/);
    assert.match(s, /^ {2}#850 #853\n {2}확인 못 함: #858 \(조회 실패 — 미해결로 세지 않음\)$/m);
    assert.doesNotMatch(s, /#950/, 'REST 이슈 목록에 섞인 PR 은 거른다');
    assert.match(s, /착수 가능: #853$/m);
    assert.match(s, /^ {4}#850 ← #853$/m);
    assert.match(s, /PR #901 feat\/850-x \(abc1234\)/);
    assert.match(s, /merge: 충돌 없음 · 바로 merge 가능 \(MERGEABLE\/CLEAN\)/);
    assert.match(s, /체크: 실패 1 · 진행 중 1 · 성공 2/);
    assert.match(s, /^ {2}#905 \(2026-12-01 09:30\) #899 \(2026-11-30 10:00\)$/m, 'merge 된 PR 만 번호 내림차순으로 보인다(merge 없이 닫힌 PR 은 거른다)');
    assert.match(s, /CI: def5678 완료\/성공/);
    assert.match(s, /v9\.9\.9 — 아직 없음/);
    assert.equal(existsSync(path.join(ctx.state, 'DONE')), false);
    assertRestOnly(ctx);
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
    const views = read(path.join(ctx.fix, 'calls.log')).match(/^gh api -X GET repos\/\{owner\}\/\{repo\}\/issues\/\d+$/gm);
    assert.equal(views.length, 5, '추적 이슈마다 한 번만 읽고, 선행 게이트가 같은 이슈를 다시 읽지 않는다');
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
    assert.match(s, /^정체 판정 보류/m);
  } finally {
    rmSync(ok.root, { recursive: true, force: true });
    rmSync(bad.root, { recursive: true, force: true });
  }
});

test('#504 조회 실패 회차는 닫힌 이슈를 미해결로, 열린 PR 을 0 으로 보고하지 않는다', () => {
  // 852 는 실제로 닫혔지만 이번 회차에 상태를 읽지 못했다. 이슈 목록·열린 PR 목록도 실패한다
  const fast = ['--stall', '0', '--wake-cooldown', '0', '--spawn-after', '1'];
  const ctx = setup({ ...OPEN_BATCH, 'agents.json': agentsJson('idle'), 'fail-issue-list': '', 'fail-pr-open': '', 'fail-issue-852': '' });
  const partial = setup(OPEN_BATCH);
  try {
    const r = run(ctx, base(ctx, ['--issues', '850,852', '--rounds', '2', ...fast]));
    assert.equal(r.status, 0, r.stderr);
    const s = read(path.join(ctx.state, 'status.txt'));
    assert.match(s, /^\[미해결 이슈\].*\n {2}알 수 없음 \(version:9\.9\.9 이슈 목록 조회 실패\)\n {2}확인 못 함: #852 \(조회 실패 — 미해결로 세지 않음\)$/m);
    assert.match(s, /^ {2}착수 가능: 알 수 없음 \(이슈 목록 조회 실패\)$/m);
    assert.match(s, /^\[열린 PR\]\n {2}확인 못 함$/m);
    assert.equal(read(path.join(ctx.fix, 'prompts.log')), '', '실패 회차 값으로 오케스트레이터를 깨우지 않는다');
    assert.doesNotMatch(read(path.join(ctx.state, 'watchdog.log')), /교체/);

    // 이슈 목록은 읽었고 추적 이슈 하나만 실패: 읽은 이슈만 미해결로 센다
    assert.equal(run(partial, base(partial, ['--issues', '850,858', '--rounds', '1'])).status, 0);
    const p = read(path.join(partial.state, 'status.txt'));
    assert.match(p, /^\[미해결 이슈\].*\n {2}#850\n {2}확인 못 함: #858 \(조회 실패 — 미해결로 세지 않음\)$/m);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
    rmSync(partial.root, { recursive: true, force: true });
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
    assert.match(read(path.join(spawnFail.state, 'status.txt')), /^정체 판정 보류/m);
    assert.equal(read(path.join(spawnFail.fix, 'calls.log')).match(/tab create/g).length, 1);

    run(herdrDown, base(herdrDown, [...fast, '--rounds', '1']));
    assert.match(read(path.join(herdrDown.state, 'watchdog.log')), /herdr 조회 실패 — 깨우기·교체 보류/);
    assert.match(read(path.join(herdrDown.state, 'status.txt')), /orch-1 — 알 수 없음 \(herdr 조회 실패\)/);
    assert.doesNotMatch(read(path.join(herdrDown.fix, 'calls.log')), /tab create/);
  } finally {
    for (const ctx of [idle, working, blocked, missing, herdrDown, spawnFail]) rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('#591 --issues-only: 추적 이슈만 보고 릴리즈 없이 끝내며, 오케스트레이터가 없어도 교체하지 않는다', () => {
  const only = (ctx, extra = []) => ['--issues-only', '--repo', ctx.repo, '--orch', 'orch-issues', '--workspace', 'w9', '--interval', '1', ...extra];
  const done = setup({ ...DONE_BATCH, 'release.txt': '', 'prs.txt': OPEN_BATCH['prs.txt'], 'issues-label.txt': '850:OPEN\n' });
  const missing = setup({ ...OPEN_BATCH, 'agents.json': agentsJson(null), 'issue-850-state': 'OPEN\n' });
  try {
    const r = run(done, only(done, ['--issues', '850', '--rounds', '5']));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(path.join(done.fix, 'round')).trim(), '2', '열린 PR 이 남아 있고 릴리즈가 없어도 추적 이슈가 닫히면 끝난다');
    assert.match(read(path.join(done.state, 'DONE')), /^DONE .* 추적 이슈 전부 닫힘$/m);
    const s = read(path.join(done.state, 'status.txt'));
    assert.match(s, /^=== .* · 단건 감시 \(추적 이슈만, 릴리즈·교체 없음\)$/m);
    assert.doesNotMatch(s, /\[릴리즈\]/);
    const reqs = read(path.join(done.fix, 'requests.log'));
    assert.doesNotMatch(reqs, / issues$/m, '버전 라벨 이슈 목록을 읽지 않는다');
    assert.doesNotMatch(reqs, /releases\//, '릴리즈를 조회하지 않는다');
    assert.match(read(path.join(done.fix, 'prompts.log')), /^orch-issues\t\[watchdog\] 완료 검증: 추적 이슈 전부 닫힘/);

    run(missing, only(missing, ['--issues', '850', '--stall', '0', '--wake-cooldown', '0', '--spawn-after', '1', '--rounds', '2']));
    assert.match(read(path.join(missing.state, 'watchdog.log')), /단건 감시 — 교체 오케스트레이터를 띄우지 않음 \(사유: 오케스트레이터 없음\)/);
    assert.doesNotMatch(read(path.join(missing.fix, 'calls.log')), /tab create|agent-launch/);
    assert.equal(existsSync(path.join(missing.state, 'DONE')), false);
  } finally {
    for (const ctx of [done, missing]) rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('#591 --issues-only 는 --version 없이 시작하지만 --issues 는 필요하다', () => {
  const ctx = setup(DONE_BATCH);
  try {
    const r = run(ctx, ['--issues-only', '--repo', ctx.repo, '--orch', 'orch-issues', '--workspace', 'w9']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /필수 인자가 빠졌다: --issues\(--issues-only\)/);
    assert.doesNotMatch(r.stderr, /빠졌다: .*--version/);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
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

function pollPrs(ctx, round, step) {
  const cache = path.join(ctx.root, 'observations.json');
  if (round === 1) writeFileSync(cache, '{}');
  writeFileSync(path.join(ctx.fix, 'round'), String(round));
  const drive = `import runpy, subprocess, sys, time
now = int(sys.argv.pop(1)); time.monotonic = lambda: now
sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')`;
  const r = spawnSync('python3', ['-c', drive, String(round * step), path.join(path.dirname(SCRIPT), 'watchdog-prs.py'), '5', cache], {
    env: { ...process.env, STUB_FIX: ctx.fix, PATH: `${ctx.bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 15000,
  });
  assert.ifError(r.error);
  const calls = read(path.join(ctx.fix, 'requests.log')).split('\n').filter(l => l.startsWith(`${round} `));
  assert.ok(calls.length > 0 && calls.length <= 13, `최근 merge 1회 제외, ${round}회차 ${calls.length}회`);
  return r;
}

const openPrs = n => Array.from({ length: n }, (_, i) =>
  `${901 + i}\tfeat/${i}\t${(0xabc1234 + i).toString(16)}\tfalse\tMERGEABLE\tCLEAN\tSUCCESS:1`).join('\n');

for (const [reason, count, overrides, held] of [
  ['회차 호출 예산', 13, { 'r1/agents.json': agentsJson('idle', [['issue-850', 'blocked']]), 'r2/agents.json': agentsJson(null) }, [1, 2, 3]],
  ['REST 잔여량 부족', 1, { 'r2/remaining': '100', 'r3/remaining': '99', 'r3/agents.json': agentsJson(null) }, [2, 3]],
]) {
  test(`#524 ${reason} 유예에는 깨우거나 교체하지 않고 회복 뒤 실제 정체만 깨운다`, t => {
    const ctx = setup({ ...DONE_BATCH, 'prs.txt': openPrs(count), ...overrides });
    t.after(() => rmSync(ctx.root, { recursive: true, force: true }));
    const r = run(ctx, base(ctx, ['--rounds', '5', '--stall', '1', '--wake-cooldown', '0']));
    assert.equal(r.status, 0, r.stderr);
    const status = r.stdout.split(/^=== /m).slice(1);
    for (const n of held) assert.match(status[n - 1], new RegExp(`조회 오류: .*${reason}.*유예`));
    assert.match(status[3], /^조회 오류: 없음$/m);
    assert.match(status[4], /^조회 오류: 없음$/m);
    const rounds = read(path.join(ctx.fix, 'calls.log')).split(/^herdr agent list\n/m).slice(1);
    assert.deepEqual(rounds.map(s => [...s.matchAll(/^herdr (agent prompt|tab create) /gm)].map(m => m[1])),
      [[], [], [], [], ['agent prompt']]);
    assert.match(rounds[4], /^herdr agent prompt orch-1 \[watchdog\] 진척 없음/m);
    assert.equal(existsSync(path.join(ctx.state, 'DONE')), false);
  });
}

test('#524 성공 사이에 PR 조회 유예가 반복돼도 같은 상태를 재확인하면 정체로 깨운다', t => {
  const ctx = setup({ ...DONE_BATCH, 'prs.txt': openPrs(1), 'r2/remaining': '100', 'r3/remaining': '100', 'r5/remaining': '100' });
  t.after(() => rmSync(ctx.root, { recursive: true, force: true }));
  const r = run(ctx, base(ctx, ['--rounds', '6', '--stall', '2', '--wake-cooldown', '0']));
  assert.equal(r.status, 0, r.stderr);
  const status = r.stdout.split(/^=== /m).slice(1);
  for (const n of [2, 3, 5]) assert.match(status[n - 1], /^정체 판정 보류/m);
  const rounds = read(path.join(ctx.fix, 'calls.log')).split(/^herdr agent list\n/m).slice(1);
  assert.deepEqual(rounds.flatMap((s, i) => /^herdr (agent prompt|tab create) /m.test(s) ? [i + 1] : []), [6]);
  assert.match(rounds[5], /^herdr agent prompt orch-1 \[watchdog\] 진척 없음 0분 2초/m);
});

test('#524 PR이 정상일 때 이슈·관계 조회 실패는 정체에서 빼고 회복 뒤 같은 상태에서만 깨운다', t => {
  const ctx = setup({ ...DONE_BATCH, 'issues-label.txt': '850:OPEN', 'parent-850': '851', 'prs.txt': openPrs(1),
    'r2/fail-issue-list': '429', 'r2/agents.json': agentsJson(null), 'r3/fail-parent-850': '403', 'r5/fail-issue-851': '502' });
  t.after(() => rmSync(ctx.root, { recursive: true, force: true }));
  const r = run(ctx, base(ctx, ['--rounds', '6', '--stall', '2', '--wake-cooldown', '0']));
  assert.equal(r.status, 0, r.stderr);
  const status = r.stdout.split(/^=== /m).slice(1);
  for (const [i, error] of [[1, 'version:9.9.9 이슈 목록'], [2, '이슈 #850 관계'], [4, '선행 이슈 #851 상태']]) {
    assert.ok(status[i].includes(`조회 오류: ${error} —`), status[i]);
    assert.match(status[i], /^    체크: 성공 1$/m);
  }
  const rounds = read(path.join(ctx.fix, 'calls.log')).split(/^herdr agent list\n/m).slice(1);
  assert.deepEqual(rounds.flatMap((s, i) => /^herdr (agent prompt|tab create) /m.test(s) ? [i + 1] : []), [6]);
  for (const i of [1, 2, 4]) assert.match(status[i], /^정체 판정 보류/m);
  assert.match(status[3], /^진척 없음 0분 1초/m);
  assert.match(rounds[5], /^herdr agent prompt orch-1 \[watchdog\] 진척 없음 0분 2초/m);
});

test('#524 릴리즈 조회 실패에는 깨우지 않지만 아직 발행하지 않은 태그는 정체 판정을 막지 않는다', t => {
  const ctx = setup({ 'agents.json': agentsJson('idle'), 'r1/fail-release': '429' });
  t.after(() => rmSync(ctx.root, { recursive: true, force: true }));
  const r = run(ctx, base(ctx, ['--rounds', '2', '--stall', '0', '--wake-cooldown', '0']));
  assert.equal(r.status, 0, r.stderr);
  const [limited, missing] = r.stdout.split(/^=== /m).slice(1);
  assert.match(limited, /^정체 판정 보류/m);
  assert.match(limited, /^조회 오류: 릴리즈 v9\.9\.9 —/m);
  assert.doesNotMatch(limited, /깨움 orch-1|교체 오케스트레이터 스폰/);
  assert.match(missing, /^조회 오류: 없음$/m);
  assert.match(missing, /깨움 orch-1/);
});

test('#524 열린 PR 1200개는 상세 조회를 시작하고 1201개는 지원 범위 초과로 보류한다', t => {
  const ctx = setup({ ...DONE_BATCH, 'prs.txt': openPrs(1200) });
  t.after(() => rmSync(ctx.root, { recursive: true, force: true }));
  const within = pollPrs(ctx, 1, 30);
  assert.match(within.stderr, /회차 호출 예산 소진으로 유예/);
  assert.equal(within.stdout.trimEnd().split('\n').length, 1200);
  assert.match(read(path.join(ctx.fix, 'requests.log')), /^1 pulls\/\d+$/m);

  writeFileSync(path.join(ctx.fix, 'prs.txt'), openPrs(1201));
  writeFileSync(path.join(ctx.fix, 'round'), '0');
  const r = run(ctx, base(ctx, ['--rounds', '2', '--stall', '0', '--wake-cooldown', '0']));
  assert.equal(r.status, 0, r.stderr);
  const status = r.stdout.split(/^=== /m).slice(1);
  assert.equal(status.length, 2);
  for (const s of status) {
    assert.match(s, /^조회 오류: .*지원 범위 초과.*1200/m);
    assert.match(s, /^\[열린 PR\]\n  확인 못 함$/m);
  }
  assert.doesNotMatch(read(path.join(ctx.fix, 'calls.log')), /^herdr (agent prompt|tab create) /m);
  assert.equal(existsSync(path.join(ctx.state, 'DONE')), false);
});

for (const [n, step, checks, rounds] of [[17, 30, 1, 6], [11, 65, 1, 4], [1, 65, 1300, 3]]) {
  test(`모의 시계: ${n} PR/${step}초, 체크 ${checks}건을 예산 안에서 끝까지 조회한다`, (t) => {
    const prs = Array.from({ length: n }, (_, i) => `${901+i}\tfeat/${i}\t${(0xabc1234+i).toString(16)}\tfalse\tMERGEABLE\tCLEAN\tSUCCESS:${checks},ERROR:1`).join('\n');
    const ctx = setup({ 'prs.txt': prs });
    try {
      for (let round = 1; round <= rounds; round++) {
        const r = pollPrs(ctx, round, step);
        const rows = r.stdout.trimEnd().split('\n');
        assert.equal(rows.length, n);
        if (r.status === 0) {
          assert.notEqual(round, 1);
          for (const row of rows) assert.ok(row.endsWith(`\tMERGEABLE\tCLEAN\tERROR:1,SUCCESS:${checks}`), row);
          t.diagnostic(`${round}회차 전체 확인`);
          return;
        }
        assert.match(r.stderr, /예산.*유예/);
        assert.ok(rows.some(row => row.endsWith('\t?\t?\t?')));
      }
      assert.fail(`${rounds}회차까지 전체 확인 없음`);
    } finally { rmSync(ctx.root, { recursive: true, force: true }); }
  });
}

test('모의 시계: 보류 중인 PR 키가 바뀌거나 페이지 조회가 실패하면 이전 집계를 확정하지 않는다', () => {
  const pr = '901\tfeat/0\tabc1234\tfalse\tMERGEABLE\tCLEAN\t';
  const ctx = setup({ 'prs.txt': pr + 'SUCCESS:1300' });
  try {
    assert.match(pollPrs(ctx, 1, 130).stdout, /\t\?\t\?\t\?/);
    writeFileSync(path.join(ctx.fix, 'updated-901'), '2026-12-02T00:00:00Z');
    writeFileSync(path.join(ctx.fix, 'prs.txt'), pr + 'FAILURE:1');
    const changed = pollPrs(ctx, 2, 130);
    assert.equal(changed.status, 0, changed.stderr);
    assert.match(changed.stdout, /\tMERGEABLE\tCLEAN\tFAILURE:1\n$/);
    writeFileSync(path.join(ctx.fix, 'prs.txt'), pr + 'FAILURE:1300');
    assert.match(pollPrs(ctx, 3, 130).stdout, /\t\?\t\?\t\?/);
    writeFileSync(path.join(ctx.fix, 'fail-status-1'), '');
    const failed = pollPrs(ctx, 4, 130);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /조회 실패/);
    assert.match(failed.stdout, /\t\?\t\?\t\?/);
    rmSync(path.join(ctx.fix, 'fail-status-1'));
    writeFileSync(path.join(ctx.fix, 'prs.txt'), pr + 'ERROR:1');
    const recovered = pollPrs(ctx, 5, 130);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stdout, /\tMERGEABLE\tCLEAN\tERROR:1\n$/);
  } finally { rmSync(ctx.root, { recursive: true, force: true }); }
});

test('11 PR의 REST 호출 상한, 잔여량 유예, 실패 뒤 재조회와 완료를 회차별로 검증한다', (t) => {
  const prs = Array.from({ length: 11 }, (_, i) =>
    `${901 + i}\tfeat/${i}\t${(0xabc1234 + i).toString(16)}\tfalse\tMERGEABLE\tCLEAN\tSUCCESS:2`).join('\n');
  // 짧은 SHA가 같은 새 커밋은 이전 성공 체크를 물려받으면 안 된다.
  const changed = prs.replace('abc1234', 'abc1234f').replace('SUCCESS:2', 'FAILURE:2');
  const ctx = setup({ ...DONE_BATCH, 'prs.txt': prs, paginate: '', 'r6/remaining': '2',
    'r6/merged.txt': '#880 (2026-12-01 10:00)', 'r7/prs.txt': changed, 'r7/fail-pr-901': '',
    'r8/prs.txt': changed, 'r9/prs.txt': '', 'r10/prs.txt': '', 'r10/remaining': '2',
    'r11/fail-pr-open': '', 'r12/prs.txt': '', 'r13/prs.txt': '' });
  try {
    const r = run(ctx, base(ctx, ['--rounds', '13']));
    assert.equal(r.status, 0, r.stderr);
    const rounds = read(path.join(ctx.fix, 'calls.log')).split(/^herdr agent list\n/m).slice(1);
    const requests = read(path.join(ctx.fix, 'requests.log')).trim().split('\n');
    const perRound = rounds.map((_, i) => requests.filter(line => line.startsWith(`${i + 1} `)));
    const counts = perRound.map(lines => lines.filter(line => / (pulls|commits)(\/|$)/.test(line)).length);
    const totals = perRound.map(lines => lines.length);
    t.diagnostic(`회차별 호출: PR [${counts.join(', ')}], 전체 [${totals.join(', ')}]`);
    assert.ok(counts.every(n => n <= 14), `열린 PR·상세·체크·최근 merge 호출 상한 14회: ${counts}`);
    assert.ok(totals.every(n => n <= 17), `이 배치의 이슈·기준 CI·릴리즈 조회까지 최대 17회: ${totals}`);
    const status = r.stdout.split(/^=== /m).slice(1);
    assert.match(status[0], /^조회 오류: .*유예.*진척·완료로 세지 않음/m);
    assert.match(status[4], /^조회 오류: 없음$/m);
    assert.equal((status[4].match(/체크: 성공 2/g) ?? []).length, 11);
    assert.doesNotMatch(rounds[4], /\/pulls\/\d|\/commits\//, '변하지 않은 관측은 재사용한다');
    assert.match(status[5], /^조회 오류: .*잔여량.*유예/m);
    assert.doesNotMatch(rounds[5], /\/pulls\/\d|\/commits\//);
    assert.doesNotMatch(status[5], /^진척 없음 0분 0초/m);
    assert.match(status[6], /^조회 오류: .*실패/m);
    assert.doesNotMatch(status[6].split('PR #901')[1].split('PR #902')[0], /성공 2|체크 없음/);
    assert.match(status[6], /^정체 판정 보류/m);
    assert.match(status[7], /PR #901[^\n]*\n[^\n]*\n\s*체크: 실패 2/);
    assert.match(status[9], /^조회 오류: .*잔여량.*유예/m);
    assert.match(status[10], /^조회 오류: .*실패/m);
    assert.equal(status.length, 13, '빈 목록이어도 유예·실패 회차는 빼고 정상 2회 연속에서만 종료한다');
    assert.match(read(path.join(ctx.state, 'DONE')), /^DONE /);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});
