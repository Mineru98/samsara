#!/usr/bin/env node
// #257 재현: 가짜 herdr·gh 와 임시 저장소(로컬 bare origin)로 감시·착수 경로의 중복 생성과 판정 차이를 센다.
// usage: node repro.mjs <samsara 루트>   같은 스크립트를 before(main)·after(작업 브랜치) 루트에 돌린다.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(process.argv[2] ?? '.');
const WATCHDOG = path.join(ROOT, 'skills/issue-watch/scripts/watchdog.sh');
const START_TAB = path.join(ROOT, 'skills/herdr-orch/scripts/start-tab.sh');
const MERGE = path.join(ROOT, 'skills/issue-merge/scripts/issue-merge.mjs');

// herdr: 상태는 $FIX/herdr.json. 이름은 살아 있는 agent 사이에서 유일하다(herdr --skill). mkdir 로 상태 쓰기를 직렬화한다.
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
if (cmd === 'agent list') out({ agents: locked((s) => s.agents) });
// 없는 이름은 실제 herdr 0.9.3 처럼 agent_not_found JSON 과 exit 1 로 답한다(after/herdr-name-probe.txt)
if (cmd === 'agent get') { const g = locked((s) => find(s, a[2])); if (!g) { process.stdout.write(JSON.stringify({ error: { code: 'agent_not_found' } }) + '\\n'); process.exit(1); } out({ agent: g }); }
if (cmd === 'agent rename') {
  const ok = locked((s) => {
    const g = find(s, a[2]); if (!g) return false;
    if (a[3] === '--clear') { g.name = null; return true; }
    if (s.agents.some((x) => x !== g && x.name === a[3])) return false;
    g.name = a[3]; return true;
  });
  log('RENAME ' + a[2] + ' ' + a[3] + ' ' + (ok ? 'ok' : 'FAILED'));
  process.exit(ok ? 0 : 1);
}
if (cmd === 'agent prompt') {
  const g = locked((s) => find(s, a[2]));
  const failed = !g || (JSON.parse(fs.readFileSync(S, 'utf8')).stuck ?? []).includes(g.pane_id);
  log('PROMPT ' + (g ? g.pane_id : '-') + ' ' + (failed ? 'FAILED ' : '') + a[3].slice(0, 30).replace(/\\n/g, ' '));
  if (failed) process.exit(1);
  if (a.includes('--until')) locked((s) => { find(s, a[2]).agent_status = 'working'; });
  process.exit(0);
}
if (cmd === 'tab create') {
  const label = a[a.indexOf('--label') + 1], ws = a[a.indexOf('--workspace') + 1];
  sleep(Number(process.env.TAB_DELAY_MS ?? 0));
  const id = String(process.pid);
  locked((s) => { s.tabs.push({ tab_id: 't' + id, label, workspace_id: ws }); });
  log('TAB_CREATE ' + label);
  out({ tab: { tab_id: 't' + id }, root_pane: { pane_id: 'p' + id } });
}
if (cmd === 'tab list') out({ tabs: locked((s) => s.tabs) });
if (cmd === 'pane run') {
  locked((s) => { const t = s.tabs.find((x) => 'p' + x.tab_id.slice(1) === a[2]);
    s.agents.push({ name: null, pane_id: a[2], tab_id: t ? t.tab_id : null, workspace_id: t ? t.workspace_id : 'w9', agent_status: 'idle', cwd: process.cwd() }); });
  process.exit(0);
}
if (cmd === 'pane get') out({ pane: { agent: 'claude', agent_status: 'idle' } });
process.exit(0);
`;

// gh: 사실은 $FIX/gh.json { issues: { n: { state, labels, body, bodyFails, fails, missing } }, label: [n...] }.
// watchdog 의 조회 형태(--json body / state / state,labels)와 트래커 형태(--json number,state,body,labels,url)를 같은 사실로 답한다.
const GH = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const F = process.env.FIX, a = process.argv.slice(2);
const facts = JSON.parse(fs.readFileSync(path.join(F, 'gh.json'), 'utf8'));
const field = a.includes('--json') ? a[a.indexOf('--json') + 1] : '';
const say = (s) => { process.stdout.write(s + '\\n'); process.exit(0); };
const cmd = a[0] + ' ' + a[1];
if (cmd === 'auth status') process.exit(0);
if (cmd === 'issue list') say(facts.label.map((n) => n + ':' + facts.issues[n].state).join('\\n'));
if (cmd === 'issue view') {
  const n = a[2], it = facts.issues[n];
  if (!it || it.missing) { process.stderr.write('GraphQL: Could not resolve to an issue or pull request with the number of ' + n + '.\\n'); process.exit(1); }
  if (it.fails) process.exit(1);
  const labels = it.labels ?? [];
  if (field === 'body') { if (it.bodyFails) process.exit(1); say(it.body ?? ''); }
  if (field === 'state') say(it.state);
  if (field === 'state,labels,url') say([it.state, 'https://github.com/o/r/' + (it.pull ? 'pull/' : 'issues/') + n, ...labels].join('\\t'));
  if (it.bodyFails) process.exit(1);
  say(JSON.stringify({ number: Number(n), state: it.state, body: it.body ?? '', labels: labels.map((name) => ({ name })), url: 'https://github.com/o/r/' + (it.pull ? 'pull/' : 'issues/') + n }));
}
if (cmd === 'release view') process.exit(1);
process.exit(0);
`;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

function fixture({ agents = [], stuck = [], issues = {}, label = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repro-257-'));
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR);
  writeFileSync(path.join(bin, 'gh'), GH);
  chmodSync(path.join(bin, 'herdr'), 0o755);
  chmodSync(path.join(bin, 'gh'), 0o755);
  git(dir, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'init', '-q', '-b', 'main', 'repo');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(dir, 'herdr.json'), JSON.stringify({ agents, tabs: [], stuck }));
  writeFileSync(path.join(dir, 'gh.json'), JSON.stringify({ issues, label }));
  const env = { ...process.env, FIX: dir, PATH: `${bin}:${process.env.PATH}`, TAB_DELAY_MS: '1500' };
  delete env.HERDR_WORKSPACE_ID;
  delete env.HERDR_PANE_ID;
  delete env.SAMSARA_LOCK_OWNERS;
  return { dir, repo, env, log: () => (existsSync(path.join(dir, 'herdr.log')) ? readFileSync(path.join(dir, 'herdr.log'), 'utf8') : '') };
}

const watchArgs = (fx, extra = []) => ['--repo', fx.repo, '--version', '9.9.9', '--orch', 'orch-1', '--workspace', 'w9',
  '--interval', '1', '--rounds', '1', '--stall', '0', '--wake-cooldown', '0', '--timeout', '10', ...extra];

function runAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => resolve({ code, out }));
  });
}

const count = (text, re) => (text.match(re) ?? []).length;
const results = [];
const report = (name, value, note) => results.push(`${name.padEnd(44)} ${String(value).padEnd(10)} ${note}`);
const ORCH_ISSUE = { 850: { state: 'OPEN', body: '' } };

async function twoWatchdogs() {
  const fx = fixture({ agents: [{ name: 'issue-850', pane_id: 'p850', tab_id: 't850', workspace_id: 'w9', agent_status: 'working' }], issues: ORCH_ISSUE, label: [850] });
  try {
    await Promise.all(['a', 'b'].map((s) => runAsync('bash', [WATCHDOG, ...watchArgs(fx, ['--state-dir', path.join(fx.dir, `state-${s}`)])], { env: fx.env })));
    report('S1 watchdog 2개 동시 · 교체 tab 생성 수', count(fx.log(), /^TAB_CREATE 오케스트레이터 9\.9\.9 \(교체\)$/gm), '기대 1');
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
}

async function stuckOrchestrator() {
  const fx = fixture({ agents: [{ name: 'orch-1', pane_id: 'p1', tab_id: 't1', workspace_id: 'w9', agent_status: 'idle' }], stuck: ['p1'], issues: ORCH_ISSUE, label: [850] });
  try {
    await runAsync('bash', [WATCHDOG, ...watchArgs(fx, ['--spawn-after', '1'])], { env: fx.env });
    const state = JSON.parse(readFileSync(path.join(fx.dir, 'herdr.json'), 'utf8'));
    const holder = state.agents.find((x) => x.name === 'orch-1')?.pane_id ?? '-';
    const first = fx.log().split('\n').find((l) => l.includes('/samsara:herdr-orch')) ?? '';
    report('S2 응답 없는 오케스트레이터 교체 · 이름 가진 pane', holder, '기대 새 pane(p1 아님)');
    report('S2 · 교체 첫 프롬프트를 받은 pane', first.split(' ')[1] ?? '-', `${/FAILED/.test(first) ? '실패' : '전달'} · 기대 새 pane 에 전달`);
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
}

async function otherWorkspace() {
  const fx = fixture({ agents: [{ name: 'orch-1', pane_id: 'pX', tab_id: 'tX', workspace_id: 'w1', agent_status: 'working' }], issues: ORCH_ISSUE, label: [850] });
  try {
    await runAsync('bash', [WATCHDOG, ...watchArgs(fx)], { env: fx.env });
    report('S3 다른 workspace 에 살아 있는 오케스트레이터 · 교체 tab 수', count(fx.log(), /^TAB_CREATE .*\(교체\)$/gm), '기대 0');
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
}

async function dependencyGate() {
  const body850 = '## 배경\n\n설명\n\n## 선행 이슈\n\n- #852\n- #853\n\n관련 논의는 #860 참고\n\n## 후행 이슈\n\n없음\n';
  const fx = fixture({
    agents: [{ name: 'orch-1', pane_id: 'p1', tab_id: 't1', workspace_id: 'w9', agent_status: 'working' }],
    issues: {
      850: { state: 'OPEN', body: body850 },
      852: { state: 'CLOSED' },
      853: { state: 'OPEN', labels: ['status:close'] },
      860: { state: 'OPEN' },
      870: { state: 'OPEN', bodyFails: true },
    },
    label: [850, 870],
  });
  try {
    await runAsync('bash', [WATCHDOG, ...watchArgs(fx)], { env: fx.env });
    const status = readFileSync(path.join(fx.repo, '.issue/watchdog/status.txt'), 'utf8');
    const gate = status.split('[착수 가능 / 선행 대기]')[1].split('\n[')[0].trim().replace(/\n\s*/g, ' | ');
    const deps = JSON.parse(spawnSync('node', [MERGE, 'deps', '850', '870'], { cwd: fx.repo, env: fx.env, encoding: 'utf8' }).stdout);
    report('S4 선행 게이트 · watchdog', gate, '');
    report('S4 · issue-merge deps', `ready=${deps.ready.join(',') || '-'} blocked=${deps.blocked.map((b) => `${b.number}<-${b.waitingOn.join(',')}`).join(';') || '-'} unknown=${deps.unknown.join(',') || '-'}`, '기대 watchdog 과 같은 판정');
    report('S4 · watchdog 조회 오류 줄', status.match(/^조회 오류: (.*)$/m)?.[1] ?? '-', '기대 #870 본문 조회 실패가 오류로 남음');
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
}

async function concurrentStartTab() {
  const fx = fixture({});
  try {
    const env = { ...fx.env, HERDR_WORKSPACE_ID: 'w9', START_TIMEOUT_MS: '100' };
    const runs = await Promise.all([1, 2].map(() => runAsync('bash', [START_TAB, 'issue-901', '#901 start: x', '/issue-start #901'], { cwd: fx.repo, env })));
    report('S5 start-tab 동시 2회 · issue-901 tab 생성 수', count(fx.log(), /^TAB_CREATE #901 start: x$/gm), '기대 1');
    report('S5 · 두 실행의 출력', runs.map((r) => `${r.code}:${r.out.trim().split('\n').at(-1)}`).join(' / '), '');
  } finally { rmSync(fx.dir, { recursive: true, force: true }); }
}

const head = spawnSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const dirty = spawnSync('git', ['-C', ROOT, 'status', '--porcelain', '--', 'skills', 'tools'], { encoding: 'utf8' }).stdout.trim() ? ' (작업 트리 변경 포함)' : '';
await twoWatchdogs();
await stuckOrchestrator();
await otherWorkspace();
await dependencyGate();
await concurrentStartTab();
console.log(`# #257 repro · ${ROOT} @ ${head}${dirty} · node ${process.version}`);
console.log(`${'시나리오'.padEnd(44)} ${'결과'.padEnd(10)} 비고`);
for (const line of results) console.log(line);
