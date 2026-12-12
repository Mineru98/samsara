import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #257. watchdog 이 0.4.0 의 deps·queue·agent-launch 와 같은 상태를 읽고, 교체 오케스트레이터를 한 번만 띄우는지 본다.
 * herdr stub 은 이름을 살아 있는 agent 사이에서 하나로 지키고(herdr --skill), 상태 파일을 mkdir 로 직렬화해 프로세스 여럿이 함께 쓴다.
 * gh stub 은 watchdog 형태(--json body / state / state,labels)와 트래커 형태(--json number,state,body,labels,url)를 같은 사실로 답한다.
 */

const SCRIPT = fileURLToPath(new URL('./watchdog.sh', import.meta.url));
const MERGE = fileURLToPath(new URL('../../issue-merge/scripts/issue-merge.mjs', import.meta.url));

const HERDR = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const F = process.env.FIX, S = path.join(F, 'herdr.json'), L = path.join(F, 'herdr.lock');
const a = process.argv.slice(2);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function locked(fn) {
  for (;;) { try { fs.mkdirSync(L); break; } catch { sleep(5); } }
  try { const s = JSON.parse(fs.readFileSync(S, 'utf8')); const r = fn(s); fs.writeFileSync(S, JSON.stringify(s)); return r; }
  finally { fs.rmdirSync(L); }
}
const log = (line) => fs.appendFileSync(path.join(F, 'herdr.log'), line + '\\n');
const out = (o) => { process.stdout.write(JSON.stringify({ result: o }) + '\\n'); process.exit(0); };
const find = (s, t) => s.agents.find((x) => x.name === t || x.pane_id === t);
const cmd = a[0] + ' ' + a[1];
if (cmd === 'agent list') {
  const failure = path.join(F, 'fail-agent-list');
  if (fs.existsSync(failure)) { fs.writeSync(1, fs.readFileSync(failure)); process.exit(1); }
  out({ agents: locked((s) => s.agents) });
}
const fail = (code) => { process.stdout.write(JSON.stringify({ error: { code, message: code } }) + '\\n'); process.exit(1); };
if (cmd === 'agent get') {
  if (fs.existsSync(path.join(F, 'fail-agent-get'))) { process.stderr.write('connection refused\\n'); process.exit(1); }
  if (fs.existsSync(path.join(F, 'garbled-agent-get'))) { process.stdout.write('warning: protocol mismatch\\n'); process.exit(0); }
  const g = locked((s) => find(s, a[2])); if (!g) fail('agent_not_found'); out({ agent: g });
}
if (cmd === 'agent rename') {
  const why = locked((s) => {
    const g = find(s, a[2]); if (!g) return 'agent_not_found';
    if ((s.pending ?? 0) > 0 && a[3] !== '--clear') { s.pending -= 1; return 'agent_launch_pending'; }
    if (s.takenOnRename && a[3] !== '--clear') return 'agent_name_taken';
    if (a[3] === '--clear') { g.name = null; return null; }
    if (s.agents.some((x) => x !== g && x.name === a[3])) return 'agent_name_taken';
    g.name = a[3]; return null;
  });
  log('RENAME ' + a[2] + ' ' + a[3] + ' ' + (why ?? 'ok'));
  if (why) fail(why);
  process.exit(0);
}
if (cmd === 'agent prompt') {
  const s = locked((x) => x);
  const g = find(s, a[2]);
  const failed = !g || (s.stuck ?? []).includes(g.pane_id);
  log('PROMPT ' + (g ? g.pane_id : '-') + (failed ? ' FAILED ' : ' ') + a[3].split('\\n')[0]);
  process.exit(failed ? 1 : 0);
}
if (cmd === 'tab create') {
  const label = a[a.indexOf('--label') + 1], ws = a[a.indexOf('--workspace') + 1];
  sleep(Number(process.env.TAB_DELAY_MS ?? 0));
  const id = String(process.pid);
  locked((s) => { s.tabs.push({ tab_id: 't' + id, label, workspace_id: ws }); });
  log('TAB_CREATE ' + label);
  out({ tab: { tab_id: 't' + id }, root_pane: { pane_id: 'p' + id } });
}
if (cmd === 'tab close') { log('TAB_CLOSE ' + a[2]); process.exit(0); }
if (cmd === 'pane run') {
  locked((s) => { s.agents.push({ name: null, pane_id: a[2], tab_id: 't' + a[2].slice(1), workspace_id: 'w9', agent_status: 'idle' }); });
  process.exit(0);
}
process.exit(0);
`;

const GH = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const F = process.env.FIX, a = process.argv.slice(2);
const facts = JSON.parse(fs.readFileSync(path.join(F, 'gh.json'), 'utf8'));
const field = a.includes('--json') ? a[a.indexOf('--json') + 1] : '';
fs.appendFileSync(path.join(F, 'gh.calls'), a.join(' ') + '\\n');
const say = (s) => { process.stdout.write(s + '\\n'); process.exit(0); };
const cmd = a[0] + ' ' + a[1];
const closing = (it) => (it.labels ?? []).includes('status:close');
if (cmd === 'issue list') say(facts.label.flatMap((n) => [n + ':' + facts.issues[n].state, ...(closing(facts.issues[n]) ? [n + ':closing'] : [])]).join('\\n'));
if (cmd === 'issue view') {
  const n = a[2], it = facts.issues[n];
  if (!it) { process.stderr.write('GraphQL: Could not resolve to an issue or pull request with the number of ' + n + '.\\n'); process.exit(1); }
  if (it.fails) process.exit(1);
  const labels = it.labels ?? [];
  if (field.includes('blockedBy')) {
    if (it.relFails) process.exit(1);
    const none = { nodes: [], totalCount: 0 };
    say(JSON.stringify({ url: 'https://github.com/o/r/issues/' + n, parent: null, subIssues: none, blockedBy: none, blocking: none, ...it.rel }));
  }
  if (field === 'body') { if (it.bodyFails) process.exit(1); say(it.body ?? ''); }
  if (field === 'state') say(it.state);
  if (field === 'state,labels') say(it.state + (closing(it) ? ':closing' : ''));
  if (field === 'state,labels,url') say([it.state, 'https://github.com/o/r/' + (it.pull ? 'pull/' : 'issues/') + n, ...labels].join('\\t'));
  if (it.bodyFails) process.exit(1);
  say(JSON.stringify({ number: Number(n), state: it.state, body: it.body ?? '', labels: labels.map((name) => ({ name })), url: 'https://github.com/o/r/' + (it.pull ? 'pull/' : 'issues/') + n }));
}
if (cmd === 'release view') { if (!facts.release) process.exit(1); say(facts.release); }
if (a[0] === 'api') {
  // watchdog 은 REST 만 쓴다. facts 와 같은 사실을 REST 응답 모양(소문자 state·html_url·관계 요약)으로 돌려준다.
  const ep = a.find((x) => x.startsWith('repos/')).replace('repos/{owner}/{repo}/', '');
  const notFound = () => { process.stderr.write('gh: Not Found (HTTP 404)\\n'); process.exit(1); };
  const url = (n) => 'https://github.com/o/r/' + (facts.issues[n]?.pull ? 'pull/' : 'issues/') + n;
  const node = (x) => ({ number: x.number, state: x.state.toLowerCase(), html_url: 'https://github.com/o/r/issues/' + x.number });
  const issue = (n) => {
    const it = facts.issues[n], rel = it.rel ?? {};
    return {
      number: Number(n), state: it.state.toLowerCase(), html_url: url(n), body: it.body ?? '', labels: (it.labels ?? []).map((name) => ({ name })),
      ...(it.pull ? { pull_request: { url: 'https://api.github.com/repos/o/r/pulls/' + n } } : {}),
      // 실제 REST 응답은 부모가 없으면 parent_issue_url 키를 생략한다
      ...(rel.parent ? { parent_issue_url: 'https://api.github.com/repos/o/r/issues/' + rel.parent.number } : {}),
      ...(it.summaries ?? {
        sub_issues_summary: { total: rel.subIssues?.totalCount ?? 0, completed: 0, percent_completed: 0 },
        issue_dependencies_summary: { blocked_by: 0, blocking: 0, total_blocked_by: it.relFails ? 1 : rel.blockedBy?.totalCount ?? 0, total_blocking: rel.blocking?.totalCount ?? 0 },
      }),
    };
  };
  let m;
  if (ep === 'issues') say(JSON.stringify(facts.label.filter((n) => facts.issues[n].listed !== false).map(issue)));
  if ((m = /^issues\\/(\\d+)$/.exec(ep))) {
    const it = facts.issues[m[1]];
    if (!it) notFound();
    if (it.fails || it.bodyFails) process.exit(1);
    if (a.includes('--include') && a.includes('--silent')) {
      say('HTTP/1.1 200 OK\\r\\n' + (process.env.FIX_GHES_VERSION ? 'X-GitHub-Enterprise-Version: ' + process.env.FIX_GHES_VERSION + '\\r\\n' : ''));
    }
    say(JSON.stringify(issue(m[1])));
  }
  if ((m = /^issues\\/(\\d+)\\/(parent|sub_issues|dependencies\\/blocked_by|dependencies\\/blocking)$/.exec(ep))) {
    const it = facts.issues[m[1]], rel = it.rel ?? {};
    if (it.relFails) process.exit(1);
    if (m[2] === 'parent') { if (!rel.parent) notFound(); say(JSON.stringify(node(rel.parent))); }
    const list = { sub_issues: rel.subIssues, 'dependencies/blocked_by': rel.blockedBy, 'dependencies/blocking': rel.blocking }[m[2]];
    say(JSON.stringify((list?.nodes ?? []).map(node)));
  }
  if (ep.startsWith('releases/tags/')) {
    if (!facts.release) notFound();
    const [tag, html] = facts.release.split(' ');
    say(JSON.stringify({ tag_name: tag, html_url: html }));
  }
  if (ep === 'pulls') say(a.includes('--include') ? 'HTTP/2.0 200 OK\\nX-RateLimit-Remaining: 4500\\n\\n[]' : '[]');
  if (ep === 'actions/runs') say('{"workflow_runs":[]}');
  process.stderr.write('unexpected endpoint ' + ep + '\\n');
  process.exit(1);
}
process.exit(0);
`;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

/** 임시 저장소(bare origin) + 가짜 herdr·gh. */
function setup(t, { agents = [], stuck = [], pending = 0, takenOnRename = false, issues = { 850: { state: 'OPEN' } }, label = [850], release = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'watchdog-0400-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  mkdirSync(bin);
  for (const [name, body] of [['herdr', HERDR], ['gh', GH]]) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  git(dir, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'init', '-q', '-b', 'main', 'repo');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(dir, 'herdr.json'), JSON.stringify({ agents, tabs: [], stuck, pending, takenOnRename }));
  writeFileSync(path.join(dir, 'gh.json'), JSON.stringify({ issues, label, release }));
  const env = { ...process.env, FIX: dir, PATH: `${bin}:${process.env.PATH}` };
  for (const key of ['HERDR_WORKSPACE_ID', 'HERDR_PANE_ID', 'SAMSARA_LOCK_OWNERS']) delete env[key];
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return {
    dir,
    repo,
    env,
    herdrLog: () => read(path.join(dir, 'herdr.log')),
    herdr: () => JSON.parse(readFileSync(path.join(dir, 'herdr.json'), 'utf8')),
    status: (state = 'state') => read(path.join(dir, state, 'status.txt')),
    log: (state = 'state') => read(path.join(dir, state, 'watchdog.log')),
    done: (state = 'state') => existsSync(path.join(dir, state, 'DONE')),
  };
}

const args = (ctx, extra = [], state = 'state') => ['--repo', ctx.repo, '--version', '9.9.9', '--orch', 'orch-1', '--workspace', 'w9',
  '--interval', '1', '--stall', '0', '--wake-cooldown', '0', '--timeout', '10', '--state-dir', path.join(ctx.dir, state), ...extra];

function watch(ctx, extra, { state, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT, ...args(ctx, extra, state)], { env: { ...ctx.env, ...env }, stdio: 'ignore' });
    child.on('exit', (code) => resolve(code));
  });
}

const agent = (name, extra = {}) => ({ name, pane_id: `p-${name}`, tab_id: `t-${name}`, workspace_id: 'w9', agent_status: 'working', ...extra });
const replacements = (ctx) => (ctx.herdrLog().match(/^TAB_CREATE 오케스트레이터 9\.9\.9 \(교체\)$/gm) ?? []).length;

test('watchdog 두 개가 같은 회차에 오케스트레이터 없음을 봐도 교체 오케스트레이터는 하나만 생긴다', async (t) => {
  const ctx = setup(t, { agents: [agent('issue-850')] });
  const codes = await Promise.all(['a', 'b'].map((state) => watch(ctx, ['--rounds', '1'], { state, env: { TAB_DELAY_MS: '1500' } })));
  assert.deepEqual(codes, [0, 0]);
  assert.equal(replacements(ctx), 1);
  const named = ctx.herdr().agents.filter((a) => a.name === 'orch-1');
  assert.equal(named.length, 1, 'orch-1 이름을 가진 세션은 하나다');
  const held = [ctx.log('a'), ctx.log('b')].filter((log) => /교체 보류 — 다른 watchdog 이 교체 중이거나, 이번 회차 관측 뒤에 orch-1 교체 기록이 있다/.test(log));
  assert.equal(held.length, 1, '한쪽은 교체를 보류했다고 남긴다');
});

test('한 watchdog 의 교체가 끝난 뒤 낡은 관측으로 도착한 다른 watchdog 도 다시 띄우지 않는다', (t) => {
  const ctx = setup(t, { agents: [agent('issue-850')] });
  const START = fileURLToPath(new URL('../../issue-start/scripts/issue-start.mjs', import.meta.url));
  const observedAt = Date.now() - 5000;
  const launch = (cmd) => spawnSync('node', [START, 'agent-launch', 'orch-1', '--observed-at', String(observedAt), '--', 'bash', '-c', cmd],
    { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' });
  assert.equal(launch('exit 0').status, 0, '첫 교체는 실행된다');
  const stale = launch('echo SECOND');
  assert.equal(stale.status, 75);
  assert.doesNotMatch(stale.stdout, /SECOND/);
  assert.match(stale.stderr, /AGENT_LAUNCH=skipped reason=launched-since name=orch-1/);
});

test('깨우기에 답하지 않는 오케스트레이터를 교체하면 이전 세션의 이름을 비우고 새 세션이 이름과 첫 프롬프트를 받는다', async (t) => {
  const ctx = setup(t, { agents: [agent('orch-1', { pane_id: 'p1', agent_status: 'idle' })], stuck: ['p1'] });
  assert.equal(await watch(ctx, ['--rounds', '1', '--spawn-after', '1']), 0);
  assert.equal(replacements(ctx), 1);
  const state = ctx.herdr();
  const holder = state.agents.find((a) => a.name === 'orch-1');
  assert.ok(holder && holder.pane_id !== 'p1', `새 세션이 이름을 가져야 한다: ${JSON.stringify(state.agents)}`);
  assert.ok(state.agents.some((a) => a.pane_id === 'p1'), '이전 세션은 닫지 않는다');
  assert.match(ctx.herdrLog(), new RegExp(`^PROMPT ${holder.pane_id} /samsara:herdr-orch `, 'm'));
  assert.match(ctx.log(), /응답 없는 이전 orch-1\(p1\)의 이름을 비웠다/);
});

test('다른 workspace 에 같은 이름의 오케스트레이터가 살아 있으면 없음으로 보지 않고 교체하지 않는다', async (t) => {
  const ctx = setup(t, { agents: [agent('orch-1', { workspace_id: 'w1' }), agent('issue-850')] });
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  assert.equal(replacements(ctx), 0);
  assert.match(ctx.status(), /^ {2}orch-1 — 작업 중\(working\) · 다른 workspace w1$/m);
  assert.match(ctx.log(), /작업 중 — 방해하지 않음 orch-1/);
});

const section = (title, preds, tail = '') => `## 배경\n\n설명\n\n## ${title}\n\n${preds.map((n) => `- [ ] [#${n}](https://github.com/o/r/issues/${n}) 제목`).join('\n')}${tail}\n\n## 후행 이슈\n\n없음\n`;

test('#471 본문에는 없고 Blocked by 에만 있는 의존과 조상의 선행을 watchdog 이 deps 와 같이 대기로 보고한다', async (t) => {
  const blockedBy = (...ns) => ({ blockedBy: { nodes: ns.map((n) => ({ number: n, state: 'OPEN', url: `https://github.com/o/r/issues/${n}` })), totalCount: ns.length } });
  const issues = {
    900: { state: 'OPEN', body: section('선행 이슈', []), rel: blockedBy(901) },
    901: { state: 'OPEN', body: '' },
    // #910 은 배치 밖 상위 #920 의 하위 이슈다. #920 이 배치 밖 #921 을 Blocked by 로 기다린다.
    910: { state: 'OPEN', body: '', rel: { parent: { number: 920, state: 'OPEN', url: 'https://github.com/o/r/issues/920' } } },
    920: { state: 'OPEN', body: '', rel: blockedBy(921) },
    921: { state: 'OPEN', body: '' },
    930: { state: 'OPEN', body: '', relFails: true },
  };
  const label = [900, 901, 910, 930];
  const ctx = setup(t, { agents: [agent('orch-1')], issues, label });
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  const s = ctx.status();
  const deps = JSON.parse(spawnSync('node', [MERGE, 'deps', ...label.map(String)], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' }).stdout);
  assert.deepEqual(deps.ready, [901, 921].filter((n) => deps.ready.includes(n)));
  assert.ok(!deps.ready.includes(900) && !deps.ready.includes(910) && !deps.ready.includes(930));
  assert.match(s, /^ {2}착수 가능: #901$/m);
  assert.match(s, /^ {4}#900 ← #901$/m, 'Blocked by 에만 있는 선행도 대기다');
  assert.match(s, /^ {4}#910 ← PARENT_BLOCKED$/m, '조상이 막혀 있으면 하위 이슈도 대기다');
  assert.match(s, /^ {2}판정 못 함: #930 \(본문·관계·선행 조회 실패\)$/m);
  assert.match(s, /^조회 오류: 이슈 #930 관계 — /m);
});

test('#519 관계 요약이 불완전하거나 하위 조회가 실패하면 해당 이슈의 판정을 보류한다', async (t) => {
  const issues = {
    940: { state: 'OPEN', summaries: { issue_dependencies_summary: { total_blocked_by: 1, total_blocking: 0 } } },
    941: { state: 'OPEN', summaries: { sub_issues_summary: { total: 0 } } },
    942: { state: 'OPEN', rel: { parent: { number: 943, state: 'OPEN' } } },
    943: { state: 'OPEN', relFails: true },
    944: { state: 'OPEN', rel: { subIssues: { totalCount: 1, nodes: [] } } },
    945: { state: 'OPEN', summaries: { sub_issues_summary: { total: 0 }, issue_dependencies_summary: {} } },
    946: { state: 'OPEN' },
    947: { state: 'OPEN', summaries: {} },
  };
  const ctx = setup(t, { agents: [agent('orch-1')], issues, label: [940, 941, 942, 944, 945, 946, 947] });
  assert.equal(await watch(ctx, ['--rounds', '1'], { env: { FIX_GHES_VERSION: '' } }), 0);
  const status = ctx.status();
  assert.match(status, /^ {2}착수 가능: #946$/m);
  assert.match(status, /^ {2}판정 못 함: #940 #941 #942 #944 #945 #947 \(본문·관계·선행 조회 실패\)$/m);
  assert.match(status, /^조회 오류: .*이슈 #943 관계.*이번 회차는 진척·완료로 세지 않음$/m);
});

test('#519 관계 미지원 GHES에서만 요약 없는 이슈를 본문 선행으로 판정한다', async (t) => {
  const issues = {
    950: { state: 'OPEN', summaries: {}, body: section('선행 이슈', [951]) },
    951: { state: 'OPEN', summaries: {} },
    952: { state: 'OPEN', summaries: { sub_issues_summary: { total: 0 } } },
  };
  const ctx = setup(t, { agents: [agent('orch-1')], issues, label: [950, 951, 952] });
  assert.equal(await watch(ctx, ['--rounds', '1'], { env: { FIX_GHES_VERSION: '3.16.8' } }), 0);
  assert.match(ctx.status(), /^ {2}착수 가능: #951$/m);
  assert.match(ctx.status(), /^ {4}#950 ← #951$/m);
  assert.match(ctx.status(), /^ {2}판정 못 함: #952 \(본문·관계·선행 조회 실패\)$/m);
  assert.match(ctx.status(), /^조회 오류: 이슈 #952 관계 — /m);

  assert.equal(await watch(ctx, ['--rounds', '1'], { env: { FIX_GHES_VERSION: '3.17.0' } }), 0);
  assert.match(ctx.status(), /^ {2}착수 가능: 없음$/m);
  assert.match(ctx.status(), /^ {2}판정 못 함: #950 #951 #952 \(본문·관계·선행 조회 실패\)$/m);
});

test('선행 게이트는 같은 이슈 집합에서 issue-merge deps 와 같은 판정이다(목록 밖 언급·status:close·없는 번호·PR 번호·본문 조회 실패)', async (t) => {
  const issues = {
    850: { state: 'OPEN', body: section('선행 이슈', [852, 853], '\n\n관련 논의는 #860 참고') },
    851: { state: 'OPEN', body: section('선행 이슈', [860, 999]) },
    852: { state: 'CLOSED', body: '' },
    853: { state: 'OPEN', labels: ['status:close'], body: '' },
    854: { state: 'OPEN', body: section('선행 이슈', [851]) },
    855: { state: 'OPEN', body: section('선행 이슈', [880]) },
    856: { state: 'OPEN', labels: ['status:close'], body: section('선행 이슈', [860]) },
    880: { state: 'CLOSED', pull: true },
    860: { state: 'OPEN', body: '' },
    // #870 은 목록(REST 이슈 목록은 본문까지 준다)에 없는 추적 이슈라 따로 읽어야 하는데 읽지 못한다
    870: { state: 'OPEN', bodyFails: true, listed: false },
  };
  const label = [850, 851, 853, 854, 855, 856, 860, 870];
  const ctx = setup(t, { agents: [agent('orch-1')], issues, label });
  assert.equal(await watch(ctx, ['--rounds', '1', '--issues', '870']), 0);
  const s = ctx.status();
  const deps = JSON.parse(spawnSync('node', [MERGE, 'deps', ...label.map(String)], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' }).stdout);
  const roots = new Set(label);
  const fmt = (ns) => ns.filter((n) => roots.has(n)).map((n) => `#${n}`).join(' ');
  assert.equal(fmt(deps.ready), '#850 #860', '미해결 목록에 든 status:close 이슈(#853)도 끝난 선행이라 #850 을 막지 않는다');
  assert.match(s, new RegExp(`^ {2}착수 가능: ${fmt(deps.ready)}$`, 'm'));
  for (const b of deps.blocked.filter((x) => roots.has(x.number))) {
    assert.match(s, new RegExp(`^ {4}#${b.number} ← ${b.waitingOn.map((p) => `#${p}`).join(' ')}$`, 'm'));
  }
  assert.deepEqual(deps.blocked.map((b) => b.number), [851, 854, 855]);
  // #870 은 상태를 읽지 못해 닫혔을 수 있다. 미해결·선행 판정에 넣지 않고 따로 표시한다(#504). deps 도 같은 이슈를 판정하지 못한다
  assert.equal(fmt(deps.unknown), '#870');
  assert.doesNotMatch(s, /판정 못 함/);
  assert.match(s, /^조회 오류: 이슈 #870 상태 — /m);
  const judged = new Set([...deps.ready, ...deps.unknown, ...deps.blocked.map((b) => b.number)]);
  assert.deepEqual(label.filter((n) => !judged.has(n)), [853, 856], 'deps 는 status:close 이슈를 끝난 것으로 본다');
  assert.match(s, /^ {2}끝남\(닫는 중\): #853 #856 \(status:close, deps 판정\)$/m);
  assert.match(s, /^\[미해결 이슈\].*\n {2}#850 #851 #853 #854 #855 #856 #860\n {2}확인 못 함: #870 \(조회 실패 — 미해결로 세지 않음\)$/m, '닫히기 전에는 미해결로 남아 완료를 막는다');
  const fetched = readFileSync(path.join(ctx.dir, 'gh.calls'), 'utf8').split('\n')
    .map((l) => /^api -X GET repos\/\{owner\}\/\{repo\}\/issues\/(\d+)$/.exec(l)?.[1]).filter(Boolean).map(Number);
  assert.deepEqual(fetched.filter((n) => label.includes(n) && n !== 870), [], '배치 이슈의 상태·본문·라벨은 목록 조회 응답에서 받는다(이슈별 추가 조회 없음)');
  assert.deepEqual([...fetched].sort((a, b) => a - b), [852, 870, 880, 999], '이슈를 따로 읽는 것은 목록에 없는 추적 이슈와 배치 밖 선행뿐이고, 같은 이슈를 두 번 읽지 않는다');
});

test('선행 이슈 상태를 읽지 못하면 조회 오류로 남기고 그 이슈를 착수 가능으로 세지 않는다', async (t) => {
  const ctx = setup(t, {
    agents: [agent('orch-1')],
    issues: { 850: { state: 'OPEN', body: section('선행 이슈', [852]) }, 852: { state: 'OPEN', fails: true } },
  });
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  assert.match(ctx.status(), /^조회 오류: 선행 이슈 #852 상태 — /m);
  assert.match(ctx.status(), /^ {2}착수 가능: 없음$/m);
  assert.match(ctx.status(), /^ {4}#850 ← #852$/m);
});

/** issue-merge schedule 이 쓰는 위치(base 해시 이름)와 저장소 식별자. 둘이 어긋난 파일은 queue 가 손상으로 본다. */
const sha16 = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const schedulerRepositoryId = (ctx) => sha16(realpathSync(path.join(ctx.repo, '.git')));

function writeScheduler(ctx, body) {
  const dir = path.join(ctx.repo, '.git', 'samsara', 'scheduler');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${sha16('main')}.json`), body);
}

test('merge 대기열은 issue-merge schedule 이 저장한 상태를 보여 주고, 바뀌면 진척으로 센다', async (t) => {
  const ctx = setup(t, { agents: [agent('orch-1')] });
  const entry = (status) => JSON.stringify({ schemaVersion: 1, repositoryId: schedulerRepositoryId(ctx), baseBranch: 'main', entries: { 901: {
    prNumber: 901, issueId: 850, branch: 'feat/850-x', status, claimed: status === 'awaiting-approval', verdict: 'MERGE', reasons: [], retryCount: 0, settledOperations: [], history: [],
  } } });
  writeScheduler(ctx, entry('ready'));
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  const first = ctx.status();
  assert.match(first, /^\[merge 대기열\] issue-merge schedule 저장 상태\n {2}base main · PR #901 #850 ready MERGE$/m);
  writeScheduler(ctx, entry('awaiting-approval'));
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  const second = ctx.status();
  assert.match(second, /^ {2}base main · PR #901 #850 awaiting-approval \(claimed\) MERGE$/m);
  const sig = (text) => text.match(/상태 서명 ([0-9a-f]{12})/)[1];
  assert.notEqual(sig(first), sig(second), 'scheduler 상태 전이가 서명을 바꾼다');
});

test('끝난 배치라도 merge 대기열 파일을 읽지 못하면 조회 오류라 DONE 을 쓰지 않는다', async (t) => {
  const done = { issues: { 850: { state: 'CLOSED' } }, release: 'v9.9.9 https://example.test/v9.9.9' };
  const ok = setup(t, { agents: [agent('orch-1', { agent_status: 'idle' })], ...done });
  assert.equal(await watch(ok, ['--rounds', '4', '--issues', '850']), 0);
  assert.equal(ok.done(), true, '대조군: 대기열이 비어 있으면 완료한다');

  const broken = setup(t, { agents: [agent('orch-1', { agent_status: 'idle' })], ...done });
  writeScheduler(broken, '{ not json');
  assert.equal(await watch(broken, ['--rounds', '4', '--issues', '850']), 0);
  assert.equal(broken.done(), false);
  assert.match(broken.status(), /^조회 오류: merge 대기열 파일 — /m);
  assert.match(broken.status(), new RegExp(`^ {2}읽지 못함 ${sha16('main')}\\.json \\(SCHEDULER_CORRUPT\\)$`, 'm'));
});

test('herdr 조회가 실패한 회차는 오케스트레이터를 없음으로 보지 않아 교체하지 않는다', async (t) => {
  const ctx = setup(t, { agents: [] });
  writeFileSync(path.join(ctx.dir, 'fail-agent-list'), '');
  assert.equal(await watch(ctx, ['--rounds', '2']), 0);
  assert.equal(replacements(ctx), 0);
  assert.match(ctx.log(), /herdr 조회 실패 — 깨우기·교체 보류/);
  assert.match(ctx.status(), /^ {2}orch-1 — 알 수 없음 \(herdr 조회 실패\)$/m);

  rmSync(path.join(ctx.dir, 'fail-agent-list'));
  assert.equal(await watch(ctx, ['--rounds', '1']), 0);
  assert.equal(replacements(ctx), 1, '대조군: herdr 를 읽은 회차에 없으면 교체한다');
});

test('herdr 가 유효한 목록을 출력하고도 실패하면 끝난 배치에 DONE 을 쓰지 않는다', async (t) => {
  const ctx = setup(t, { issues: { 850: { state: 'CLOSED' } }, release: 'v9.9.9 https://example.test/v9.9.9' });
  writeFileSync(path.join(ctx.dir, 'fail-agent-list'), JSON.stringify({ result: { agents: [] } }));
  assert.equal(await watch(ctx, ['--rounds', '2', '--issues', '850']), 0);
  assert.equal(ctx.done(), false, '실패한 herdr 호출은 완료 확인에 포함되지 않는다');
  assert.match(ctx.status(), /^조회 오류: herdr 에이전트 목록 — /m);
});

test('교체 모드는 lock 안에서 오케스트레이터를 다시 보고, 살아 있으면 tab 을 만들지 않는다', (t) => {
  const spawnMode = (ctx, stale) => spawnSync('bash', [SCRIPT, ...args(ctx)], {
    env: { ...ctx.env, WATCHDOG_SPAWN_REASON: '진척 없음', WATCHDOG_STALE_PANE: stale }, encoding: 'utf8',
  });
  const back = setup(t, { agents: [agent('orch-1', { pane_id: 'p1', agent_status: 'working' })] });
  assert.equal(spawnMode(back, 'p1').status, 4, '교체하려던 세션이 다시 working 이다');
  assert.equal(replacements(back), 0);
  assert.match(back.log(), /교체 취소 — orch-1 가 이미 살아 있다\(p1 working\)/);

  const human = setup(t, { agents: [agent('orch-1', { pane_id: 'p7', agent_status: 'idle' })] });
  assert.equal(spawnMode(human, '').status, 4, '관측 뒤에 누가 같은 이름으로 띄웠다');
  assert.equal(replacements(human), 0);

  const stuck = setup(t, { agents: [agent('orch-1', { pane_id: 'p1', agent_status: 'idle' })] });
  assert.equal(spawnMode(stuck, 'p1').status, 0, '대조군: 교체 대상 세션이 그대로 idle 이면 띄운다');
  assert.equal(replacements(stuck), 1);
});

test('교체 모드의 lock 안 재확인에서 herdr 조회가 실패하면 없음으로 보지 않고 이번 회차는 만들지 않는다', (t) => {
  const ctx = setup(t, { agents: [] });
  writeFileSync(path.join(ctx.dir, 'fail-agent-get'), '');
  const r = spawnSync('bash', [SCRIPT, ...args(ctx)], { env: { ...ctx.env, WATCHDOG_SPAWN_REASON: '오케스트레이터 없음', WATCHDOG_STALE_PANE: '' }, encoding: 'utf8' });
  assert.equal(r.status, 4);
  assert.equal(replacements(ctx), 0);
  assert.match(ctx.log(), /교체 보류 — orch-1 를 다시 조회하지 못했다\(exit 1\)\. 이번 회차는 만들지 않는다/);

  rmSync(path.join(ctx.dir, 'fail-agent-get'));
  writeFileSync(path.join(ctx.dir, 'garbled-agent-get'), '');
  const garbled = spawnSync('bash', [SCRIPT, ...args(ctx)], { env: { ...ctx.env, WATCHDOG_SPAWN_REASON: '오케스트레이터 없음', WATCHDOG_STALE_PANE: '' }, encoding: 'utf8' });
  assert.equal(garbled.status, 4, 'exit 0 이어도 읽을 수 없는 응답은 판정 불가다');
  assert.equal(replacements(ctx), 0);
  assert.match(ctx.log(), /교체 보류 — orch-1 를 다시 조회하지 못했다\(exit 0\)/);

  rmSync(path.join(ctx.dir, 'garbled-agent-get'));
  const ok = spawnSync('bash', [SCRIPT, ...args(ctx)], { env: { ...ctx.env, WATCHDOG_SPAWN_REASON: '오케스트레이터 없음', WATCHDOG_STALE_PANE: '' }, encoding: 'utf8' });
  assert.equal(ok.status, 0, '대조군: agent_not_found 면 없음으로 보고 띄운다');
  assert.equal(replacements(ctx), 1);
});

test('새 세션이 아직 기동 중이라 이름을 거부하면 기다렸다가 붙이고, 다른 세션이 이름을 쓰면 tab 을 닫고 프롬프트를 보내지 않는다', (t) => {
  const spawnMode = (ctx) => spawnSync('bash', [SCRIPT, ...args(ctx)], { env: { ...ctx.env, WATCHDOG_SPAWN_REASON: '오케스트레이터 없음', WATCHDOG_STALE_PANE: '' }, encoding: 'utf8' });
  const slow = setup(t, { agents: [], pending: 2 });
  assert.equal(spawnMode(slow).status, 0);
  assert.equal(slow.herdr().agents.filter((a) => a.name === 'orch-1').length, 1);
  assert.equal((slow.herdrLog().match(/^RENAME \S+ orch-1 agent_launch_pending$/gm) ?? []).length, 2);
  assert.match(slow.herdrLog(), /^PROMPT \S+ \/samsara:herdr-orch /m);

  const taken = setup(t, { agents: [], takenOnRename: true });
  assert.equal(spawnMode(taken).status, 4);
  assert.doesNotMatch(taken.herdrLog(), /^PROMPT /m, '이름 없는 세션에 진행 프롬프트를 보내지 않는다');
  assert.match(taken.herdrLog(), /^TAB_CLOSE t\d+$/m, '만든 tab 을 닫는다');
  assert.match(taken.log(), /교체 취소 — 새 세션\(\S+\)에 이름을 붙이지 못했다\(orch-1 를 다른 세션이 쓰는 중\)\. 만든 tab 을 닫는다/);
});
