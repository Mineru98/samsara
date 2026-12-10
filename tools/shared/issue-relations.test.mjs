import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeDependencies, dependencyGraph, unblockedSuccessors } from './issue-common.mjs';
import { codeIdentity, issueTrackerId } from './issue-gate-contract.mjs';
import { evaluateGate, gateRecordPath, reasonCodes, targetGate, writeGateRecord } from './issue-relations.mjs';

const URL = (n, repo = 'o/r') => `https://github.com/${repo}/issues/${n}`;
const node = (n, state = 'OPEN', repo) => ({ number: n, state, url: URL(n, repo), title: `t${n}` });
const list = (nodes = [], totalCount = nodes.length) => ({ nodes, totalCount });

/**
 * 이슈 표 하나로 issueLookup·issueRelations 를 답하는 가짜 트래커.
 * spec: { [n]: { state?, labels?, body?, parent?, subIssues?, blockedBy?, blocking?, lookupError?, relations?: 응답 그대로 } }
 * 관계(parent·subIssues)는 양쪽에서 맞춰 적지 않아도 되게 parent 만 적으면 부모의 subIssues 를 채운다.
 */
function tracker(spec, { provider = 'github' } = {}) {
  const calls = [];
  const subs = new Map();
  for (const [n, it] of Object.entries(spec)) {
    if (it.parent) subs.set(it.parent, [...(subs.get(it.parent) ?? []), Number(n)]);
  }
  const stateOf = (n) => spec[n]?.state ?? 'OPEN';
  return {
    provider,
    calls,
    issueLookup(n) {
      calls.push(['lookup', n]);
      const it = spec[n];
      if (!it) return { missing: true };
      if (it.lookupError) return { error: it.lookupError };
      return {
        issue: {
          number: n, state: stateOf(n), url: provider === 'jira' ? `https://acme.atlassian.net/browse/ACME-${n}` : URL(n), body: it.body ?? '',
          labels: (it.labels ?? []).map((name) => ({ name })),
        },
      };
    },
    issueRelations(n) {
      calls.push(['relations', n]);
      const it = spec[n] ?? {};
      if (it.relations) return it.relations;
      return {
        relations: {
          url: URL(n),
          parent: it.parent ? node(it.parent, stateOf(it.parent)) : null,
          subIssues: it.subIssues ?? list((subs.get(n) ?? []).map((k) => node(k, stateOf(k)))),
          blockedBy: it.blockedBy ?? list(),
          blocking: it.blocking ?? list(),
        },
      };
    },
  };
}

/** 가짜 트래커가 답하는 o/r 저장소와 같은 현재 대상. */
const TARGET = { code: 'github.com/o/r', tracker: 'github:github.com/o/r' };
const JIRA_TARGET = { code: 'github.com/o/r', tracker: 'jira:acme.atlassian.net/ACME' };
const SELF_HOSTED = { code: 'git.example:8443/Team/App', tracker: 'github:git.example:8443/Team/App' };
const bound = (result, expected = TARGET) => targetGate(result, expected).gate;

const pred = (...ns) => `## 선행 이슈\n\n${ns.map((n) => `- [ ] [#${n}](${URL(n)})`).join('\n')}\n`;
const codes = (r) => reasonCodes(r.reasons);

test('#471 ready: 선행·관계가 없거나 모두 끝났으면 ready 이고 사유가 없다', () => {
  assert.deepEqual(codes(evaluateGate(tracker({ 7: {} }), 7)), []);
  const done = evaluateGate(tracker({
    7: { body: pred(5), blockedBy: list([node(6)]) }, 5: { state: 'CLOSED' }, 6: { labels: ['status:close'] },
  }), 7);
  assert.equal(done.gate, 'ready');
  assert.deepEqual(done.blockers, [{ number: 5, done: true }, { number: 6, done: true }]);
});

test('코드 안 주석 시작 예시는 뒤의 실제 선행을 숨기지 않는다', () => {
  for (const example of ['예시 `<!--`', '    <!--', '> ```\n> code\n<!--\n```\n-->']) {
    const result = evaluateGate(tracker({ 7: { body: `${example}\n\n${pred(5)}` }, 5: {} }), 7);
    assert.equal(result.gate, 'blocked', example);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('펜스 시작 줄의 주석 표시는 실제 선행을 숨기지 않는다', () => {
  for (const example of ['```html <!-- example\nexample\n```', '> ~~~html <!-- example\n> example\n> ~~~']) {
    const result = evaluateGate(tracker({ 7: { body: `${example}\n\n${pred(5)}` }, 5: {} }), 7);
    assert.equal(result.gate, 'blocked', example);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('여러 줄 인라인 코드의 주석 표시는 실제 선행을 숨기지 않는다', () => {
  for (const example of ['예시 `first\n<!-- example\nlast`', '예시 ``first\n<!-- ` example\nlast``']) {
    const result = evaluateGate(tracker({ 7: { body: `${example}\n\n${pred(5)}` }, 5: {} }), 7);
    assert.equal(result.gate, 'blocked', example);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('이스케이프된 백틱 뒤 실제 주석의 선행 예시는 착수 게이트를 우회하지 못한다', () => {
  for (const count of [1, 3]) {
    const body = `Use ${'\\'.repeat(count)}\` character <!-- example\nexample \\\`\n## 선행 이슈\n- #999\n-->\n${pred(5)}`;
    const result = evaluateGate(tracker({ 7: { body }, 5: {}, 999: { state: 'CLOSED' } }), 7);
    assert.equal(result.gate, 'blocked', `${count} backslashes`);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('짝수 백슬래시 뒤 인라인 코드의 주석 표시는 실제 주석이 아니다', () => {
  for (const count of [0, 2, 4]) {
    const body = `Use ${'\\'.repeat(count)}\` character <!-- example\nexample \\\`\n\n${pred(5)}`;
    const result = evaluateGate(tracker({ 7: { body }, 5: {} }), 7);
    assert.equal(result.gate, 'blocked', `${count} backslashes`);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('이스케이프된 백틱 뒤에도 유효한 인라인 코드는 주석 표기를 보호한다', () => {
  for (const example of ['\\` literal `<!-- code`', '\\` literal ``<!-- ` code``', '\\```<!-- ` code``']) {
    const result = evaluateGate(tracker({ 7: { body: `${example}\n\n${pred(5)}` }, 5: {} }), 7);
    assert.equal(result.gate, 'blocked', example);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('인라인 코드 뒤의 실제 주석은 선행 예시를 숨긴다', () => {
  for (const example of ['예시 `first\n<!-- code\nlast` <!--', '예시 `first\n<!-- code\n    last`\n<!--']) {
    const body = `${example}\n## 선행 이슈\n- #999\n-->\n\n${pred(5)}`;
    const result = evaluateGate(tracker({ 7: { body }, 5: {}, 999: {} }), 7);
    assert.equal(result.gate, 'blocked', example);
    assert.deepEqual(result.blockers, [{ number: 5, done: false }]);
  }
});

test('코드 예시가 아닌 실제 본문 선행만 착수를 차단한다', () => {
  const example = '```md\n## 선행 이슈\n- #999\n## 후행 이슈\n- #998\n```\n\n';
  const ready = evaluateGate(tracker({ 7: { body: example + pred(5) }, 5: { state: 'CLOSED' }, 999: {} }), 7);
  assert.equal(ready.gate, 'ready');
  assert.deepEqual(ready.blockers, [{ number: 5, done: true }]);
  const blocked = evaluateGate(tracker({ 7: { body: example + pred(5) }, 5: {}, 999: {} }), 7);
  assert.equal(blocked.gate, 'blocked');
  assert.deepEqual(blocked.blockers, [{ number: 5, done: false }]);
});

test('#471 BLOCKED_BY: 본문에는 없고 Blocked by 에만 있는 끝나지 않은 선행도 막는다', () => {
  const r = evaluateGate(tracker({ 7: { body: '## 선행 이슈\n\n없음\n', blockedBy: list([node(5)]) }, 5: {} }), 7);
  assert.equal(r.gate, 'blocked');
  assert.deepEqual(codes(r), ['BLOCKED_BY']);
  assert.match(r.reasons[0].detail, /#5/);
});

test('#471 BLOCKED_BY: 본문 선행과 Blocked by 는 합집합이고, 다른 저장소 blocker 는 닫혀야 끝남이다', () => {
  const other = (state) => tracker({ 7: { body: pred(5), blockedBy: list([node(9, state, 'x/y')]) }, 5: { state: 'CLOSED' } });
  const open = evaluateGate(other('OPEN'), 7);
  assert.deepEqual(codes(open), ['BLOCKED_BY']);
  assert.match(open.reasons[0].detail, /x\/y\/issues\/9/);
  assert.equal(evaluateGate(other('CLOSED'), 7).gate, 'ready');
  // 다른 저장소 번호를 이 저장소에서 다시 찾지 않는다.
  const t = other('OPEN');
  evaluateGate(t, 7);
  assert.ok(!t.calls.some(([kind, n]) => kind === 'lookup' && n === 9));
});

test('#471 HAS_OPEN_SUB_ISSUES: 열린 sub-issue 가 남은 상위 이슈는 막고, 모두 닫히면 ready 다', () => {
  const r = evaluateGate(tracker({ 10: {}, 11: { parent: 10 }, 12: { parent: 10, state: 'CLOSED' } }), 10);
  assert.deepEqual(codes(r), ['HAS_OPEN_SUB_ISSUES']);
  assert.deepEqual(r.reasons[0].issues, [11]);
  assert.equal(evaluateGate(tracker({ 10: {}, 11: { parent: 10, state: 'CLOSED' } }), 10).gate, 'ready');
});

test('#471 PARENT_BLOCKED: 조상 이슈가 끝나지 않은 선행을 기다리면 하위 이슈도 막는다(조부모까지)', () => {
  const spec = { 1: {}, 10: { body: pred(1) }, 11: { parent: 10 }, 12: { parent: 11 } };
  assert.deepEqual(codes(evaluateGate(tracker(spec), 11)), ['HAS_OPEN_SUB_ISSUES', 'PARENT_BLOCKED']);
  assert.deepEqual(codes(evaluateGate(tracker(spec), 12)), ['PARENT_BLOCKED']);
  assert.equal(evaluateGate(tracker({ ...spec, 1: { state: 'CLOSED' } }), 12).gate, 'ready');
});

test('#471 PARENT_BLOCKED: 조상의 하위 이슈끼리 건 의존은 상속하지 않아 교착이 생기지 않는다', () => {
  // 상위 #10 이 자기 하위 #11·#12 를 선행으로 적었고, #12 는 형제 #11 을 Blocked by 로 기다린다.
  const spec = {
    10: { body: pred(11), blockedBy: list([node(12)]) },
    11: { parent: 10 },
    12: { parent: 10, blockedBy: list([node(11)]) },
  };
  const first = evaluateGate(tracker(spec), 11);
  assert.equal(first.gate, 'ready', JSON.stringify(first.reasons));
  const second = evaluateGate(tracker(spec), 12);
  assert.deepEqual(codes(second), ['BLOCKED_BY'], '형제 #11 은 자기 선행이라 기다리지만 상위의 선행은 물려받지 않는다');
  // 하위 이슈가 아닌 바깥 선행은 그대로 물려받는다.
  assert.deepEqual(codes(evaluateGate(tracker({ ...spec, 10: { body: pred(11, 3) }, 3: {} }), 11)), ['PARENT_BLOCKED']);
});

test('#471 PARENT_CLOSED: 조상이 닫혔으면 막고, --allow-pending-predecessors 로도 넘길 수 없다', () => {
  const spec = { 10: { state: 'CLOSED' }, 11: { parent: 10 }, 12: { parent: 11 } };
  for (const n of [11, 12]) {
    const r = evaluateGate(tracker(spec), n, { allowPendingPredecessors: true });
    assert.equal(r.gate, 'blocked');
    assert.deepEqual(codes(r), ['PARENT_CLOSED']);
    assert.ok(!reasonCodes(r.bypassed).includes('PARENT_CLOSED'));
  }
  const closed = evaluateGate(tracker({ 7: { state: 'CLOSED' } }), 7, { allowPendingPredecessors: true });
  assert.deepEqual(codes(closed), ['ISSUE_CLOSED']);
});

test('#471 UNVERIFIED: 관계 조회 실패·gh 2.94.0 미만·목록 잘림·선행 조회 실패는 통과가 아니다', () => {
  const cases = {
    '관계 조회 실패': { 7: { relations: { error: 'HTTP 502', code: 'QUERY_FAILED' } } },
    'gh 2.94.0 미만': { 7: { relations: { error: 'Unknown JSON field: "blockedBy"', code: 'GH_TOO_OLD' } } },
    'Blocked by 잘림': { 7: { blockedBy: list([node(5, 'CLOSED')], 101) } },
    'sub-issue 잘림': { 7: { subIssues: list([], 3) } },
    '선행 조회 실패': { 7: { body: pred(5) }, 5: { lookupError: 'timeout' } },
    '조상 조회 실패': { 7: { parent: 10 }, 10: { lookupError: 'timeout' } },
    '대상 조회 실패': { 7: { lookupError: 'timeout' } },
  };
  for (const [name, spec] of Object.entries(cases)) {
    const r = evaluateGate(tracker(spec), 7);
    assert.equal(r.gate, 'unverified', name);
    assert.deepEqual(codes(r), ['UNVERIFIED'], name);
  }
  // 막힌 사유와 확인 못 한 사유가 같이 있으면 blocked 다.
  const mixed = evaluateGate(tracker({ 7: { body: pred(5, 6) }, 5: {}, 6: { lookupError: 'x' } }), 7);
  assert.equal(mixed.gate, 'blocked');
  assert.deepEqual(codes(mixed), ['BLOCKED_BY', 'UNVERIFIED']);
});

test('#471 --allow-pending-predecessors 는 닫힘이 아닌 사유를 넘기고, 넘긴 사유를 결과에 남긴다', () => {
  const r = evaluateGate(tracker({ 7: { blockedBy: list([node(5)]) }, 5: {}, 8: {} }), 7, { allowPendingPredecessors: true });
  assert.equal(r.gate, 'ready');
  assert.deepEqual(reasonCodes(r.bypassed), ['BLOCKED_BY']);
  const u = evaluateGate(tracker({ 7: { relations: { error: 'x' } } }), 7, { allowPendingPredecessors: true });
  assert.equal(u.gate, 'ready');
  assert.deepEqual(reasonCodes(u.bypassed), ['UNVERIFIED']);
});

test('#471 관계 필드가 없는 서버(GHES)는 본문 선행만 판정하고 경고하며, Jira 는 경고 없이 지금과 같다', () => {
  const ghes = evaluateGate(tracker({ 7: { body: pred(5), relations: { unsupported: true } }, 5: {} }), 7);
  assert.deepEqual(codes(ghes), ['BLOCKED_BY']);
  assert.match(ghes.warnings.join('\n'), /GitHub Relationships 필드가 없어 본문 선행만/);
  const jira = evaluateGate(tracker({ 7: { relations: { unsupported: true, provider: 'jira' } } }, { provider: 'jira' }), 7);
  assert.equal(jira.gate, 'ready');
  assert.deepEqual(jira.warnings, []);
});

test('#471 의존 그래프(deps·scheduler·overview)는 Blocked by 를 간선으로 합치고 gate 와 같은 사유로 ready 에서 뺀다', () => {
  const t = tracker({
    20: { blockedBy: list([node(21)]) }, 21: {},
    22: { parent: 30 }, 30: { body: pred(31) }, 31: {},
    23: { relations: { error: 'x' } },
    24: { blockedBy: list([node(9, 'OPEN', 'x/y')]) },
  });
  const graph = dependencyGraph(t, [20, 22, 23, 24]);
  const deps = analyzeDependencies(graph, [20, 22, 23, 24]);
  assert.deepEqual(graph.get(20).predecessors, [21]);
  assert.deepEqual(deps.blocked.find((b) => b.number === 20), { number: 20, waitingOn: [21] });
  assert.deepEqual(deps.blocked.find((b) => b.number === 22), { number: 22, waitingOn: [], reasons: ['PARENT_BLOCKED'] });
  assert.deepEqual(deps.blocked.find((b) => b.number === 24).external, [URL(9, 'x/y')]);
  assert.ok(deps.unknown.includes(23), '관계를 확인하지 못한 이슈는 판정 못 함이다');
  assert.deepEqual(deps.unverified, [{ number: 23, issues: [23] }]);
  assert.deepEqual(deps.ready, [21]);
  for (const n of deps.ready) assert.equal(evaluateGate(t, n).gate, 'ready', `deps ready #${n} 는 gate 도 ready`);
});

test('#471 unblocked 는 닫은 이슈의 blocking 목록도 후보로 보고 gate 로 ready 를 판정한다', () => {
  const t = tracker({
    5: { state: 'CLOSED', blocking: list([node(7), node(8), node(9, 'CLOSED')]) },
    7: { blockedBy: list([node(5, 'CLOSED')]) }, 8: { blockedBy: list([node(5, 'CLOSED'), node(6)]) }, 6: {},
  });
  t.issueList = () => [];
  const r = unblockedSuccessors(t, 5);
  assert.equal(r.ok, true);
  assert.deepEqual(r.candidates.map((c) => [c.number, c.ready, c.reasons]), [[7, true, []], [8, false, ['BLOCKED_BY']]]);
  assert.deepEqual(r.ready, [7]);
});

test('#471 gate 기록은 git common dir 의 samsara/gates/<n>.json 에 남는다(워크트리에서도 같은 곳)', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-relations-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sh = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  sh('init', '-q', '-b', 'main');
  sh('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  sh('worktree', 'add', '-q', '-b', 'w', path.join(dir, 'wt'));
  const result = evaluateGate(tracker({ 7: { blockedBy: list([node(5)]) }, 5: {} }), 7, { allowPendingPredecessors: true });
  const file = writeGateRecord(path.join(dir, 'wt'), bound(result), { command: 'gate' });
  assert.equal(file, path.join(dir, '.git', 'samsara', 'gates', '7.json'));
  assert.equal(gateRecordPath(dir, 7), file);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.command, 'gate');
  assert.equal(saved.gate, 'ready');
  assert.deepEqual(reasonCodes(saved.bypassed), ['BLOCKED_BY']);
});

function gateFixture(t) {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'gate-writer-hook-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const init = spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const home = path.join(repo, '.git', 'test-home');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  const record = path.join(repo, '.git', 'samsara', 'gates', '42.json');
  return { repo, record, home };
}

/** 사용자 설정(가짜 HOME)의 provider. jira 는 acme.atlassian.net 의 projectKey 다. */
function useProvider(home, type, projectKey = 'ACME') {
  const provider = type === 'jira' ? { type, jira: { baseUrl: 'https://acme.atlassian.net/', projectKey } } : { type };
  writeFileSync(path.join(home, '.issue', 'settings.json'), `${JSON.stringify({ provider })}\n`);
}

function hookDecision(repo, home = path.join(repo, '.git', 'test-home'), cwd = repo) {
  const hook = new globalThis.URL('../../hooks/start-gate.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(hook)], {
    cwd, encoding: 'utf8', env: { ...process.env, HOME: home },
    input: JSON.stringify({ cwd, tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'source.js') } }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput : null;
}

test('R3c 실제 작성기 기록을 hook이 읽고 이전 ready를 최신 판정으로 교체한다', async (t) => {
  const cases = [
    { name: '같은 저장소와 외부 blocker', spec: { 42: { blockedBy: list([node(5), node(9, 'OPEN', 'x/y')]) }, 5: {} }, gate: 'blocked', code: 'BLOCKED_BY', issues: ['#5', URL(9, 'x/y')] },
    { name: '대상 닫힘', spec: { 42: { state: 'CLOSED' } }, gate: 'blocked', code: 'ISSUE_CLOSED', issues: [42] },
    { name: '대상 조회 실패', spec: { 42: { lookupError: 'timeout' } }, gate: 'unverified', code: 'UNVERIFIED', issues: [42] },
    { name: '조상 조회 실패', spec: { 42: { parent: 10 }, 10: { lookupError: 'timeout' } }, gate: 'unverified', code: 'UNVERIFIED', issues: [10], ancestor: true },
    { name: 'GHES 경고', spec: { 42: { relations: { unsupported: true } } }, gate: 'ready', warning: true },
    { name: 'Jira 대조', spec: { 42: { relations: { unsupported: true, provider: 'jira' } } }, provider: 'jira', gate: 'ready', warning: false },
    { name: '정상 override', spec: { 42: { blockedBy: list([node(5)]) }, 5: {} }, gate: 'ready', bypass: true },
  ];
  for (const c of cases) await t.test(c.name, (t) => {
    const { repo, record } = gateFixture(t);
    assert.equal(writeGateRecord(repo, bound(evaluateGate(tracker({ 42: {} }), 42)), { command: 'gate' }), record);
    assert.equal(JSON.parse(readFileSync(record, 'utf8')).gate, 'ready');
    assert.equal(hookDecision(repo), null);
    if (c.provider === 'jira') useProvider(path.join(repo, '.git', 'test-home'), 'jira');
    const result = evaluateGate(tracker(c.spec, { provider: c.provider }), 42, { allowPendingPredecessors: c.bypass });
    assert.equal(writeGateRecord(repo, bound(result, c.provider === 'jira' ? JIRA_TARGET : TARGET), { command: 'gate' }), record);
    const saved = JSON.parse(readFileSync(record, 'utf8'));
    assert.equal(saved.issue, 42);
    assert.equal(saved.gate, c.gate);
    if (c.code) {
      const reason = saved.reasons.find((r) => r.code === c.code);
      assert.ok(reason);
      assert.deepEqual(reason.issues, c.issues);
      if (c.ancestor) assert.equal(reason.ancestor, true);
    }
    if (c.warning !== undefined) assert.equal(saved.warnings.length > 0, c.warning);
    if (c.bypass) assert.deepEqual(reasonCodes(saved.bypassed), ['BLOCKED_BY']);
    const decision = hookDecision(repo);
    if (c.gate === 'ready') assert.equal(decision, null);
    else {
      assert.equal(decision?.permissionDecision, 'deny');
      assert.match(decision.permissionDecisionReason, /gate\s+42\b/);
    }
  });
});

test('R3d 유효하지 않은 작성기 결과는 이전 ready 대신 유효한 unverified로 교체한다', (t) => {
  const { repo, record } = gateFixture(t);
  const ready = bound(evaluateGate(tracker({ 42: {} }), 42));
  assert.equal(writeGateRecord(repo, ready, { command: 'gate' }), record);
  assert.equal(hookDecision(repo), null);
  assert.equal(writeGateRecord(repo, { ...ready, warnings: [null] }, { command: 'gate' }), record);
  const saved = JSON.parse(readFileSync(record, 'utf8'));
  assert.equal(saved.issue, 42);
  assert.equal(saved.gate, 'unverified');
  assert.deepEqual(reasonCodes(saved.reasons), ['UNVERIFIED']);
  assert.deepEqual(saved.reasons[0].issues, [42]);
  assert.equal(hookDecision(repo)?.permissionDecision, 'deny');
});

test('R3d 기록 교체 실패는 CLI 실패이며 ready 성공을 출력하지 않는다', (t) => {
  const { repo, record } = gateFixture(t);
  assert.equal(writeGateRecord(repo, bound(evaluateGate(tracker({ 42: {} }), 42)), { command: 'gate' }), record);
  const old = readFileSync(record, 'utf8');
  const bin = path.join(repo, 'bin');
  mkdirSync(bin);
  const gh = path.join(bin, 'gh');
  writeFileSync(gh, `#!/usr/bin/env node\nconst relation = process.argv.includes('url,parent,subIssues,blockedBy,blocking');\nconst list = { nodes: [], totalCount: 0 };\nconsole.log(JSON.stringify(relation ? { url: 'https://github.com/o/r/issues/42', parent: null, subIssues: list, blockedBy: list, blocking: list } : { number: 42, state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/42' }));\n`);
  chmodSync(gh, 0o755);
  const inject = path.join(repo, 'fail-rename.cjs');
  writeFileSync(inject, `const fs = require('node:fs'); const original = fs.renameSync; fs.renameSync = function(a,b) { if (b === process.env.TEST_GATE_RECORD) { fs.writeFileSync(process.env.TEST_GATE_MARKER, 'rename failed'); const e = new Error('injected rename failure'); e.code = 'EACCES'; throw e; } return original.apply(this, arguments); }; require('node:module').syncBuiltinESMExports();\n`);
  const cli = new globalThis.URL('../../skills/issue-start/scripts/issue-start.mjs', import.meta.url);
  const marker = path.join(repo, 'rename-failed');
  const result = spawnSync(process.execPath, ['--require', inject, fileURLToPath(cli), 'gate', '42', '--repo', 'o/r'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: repo, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_GATE_RECORD: record, TEST_GATE_MARKER: marker },
  });
  assert.equal(readFileSync(marker, 'utf8'), 'rename failed');
  assert.notEqual(result.status, 0, `stdout=${result.stdout} stderr=${result.stderr}`);
  assert.doesNotMatch(result.stdout, /^GATE=ready$/m);
  assert.match(result.stderr, /기록|record|write/i);
  assert.equal(readFileSync(record, 'utf8'), old);
});

test('#471 조상만 확인하지 못한 열린 이슈는 그래프에서 unknown 이 아니라 open 이고 UNVERIFIED 사유로 ready 에서 빠진다', () => {
  const graph = dependencyGraph(tracker({ 40: { parent: 41 }, 41: { lookupError: 'timeout' } }), [40]);
  assert.equal(graph.get(40).status, 'open', 'merge 순서(scheduler)는 선행만 보므로 조상 조회 실패로 막지 않는다');
  const deps = analyzeDependencies(graph, [40]);
  assert.deepEqual(deps.unknown, []);
  assert.deepEqual(deps.blocked, [{ number: 40, waitingOn: [], reasons: ['UNVERIFIED'] }]);
  assert.deepEqual(deps.unverified, [{ number: 40, issues: [41] }]);
  assert.equal(evaluateGate(tracker({ 40: { parent: 41 }, 41: { lookupError: 'timeout' } }), 40).gate, 'unverified');
});

test('#518 코드 저장소 식별은 지원 URL 형식을 같은 값으로 정규화하고 인증 정보를 남기지 않는다', () => {
  for (const url of [
    'https://github.com/O/R.git', 'https://token@github.com/o/r', 'http://github.com/o/r/', 'ssh://git@github.com:22/o/r.git',
    'git@github.com:o/r.git', 'git://github.com/o/r.git',
  ]) assert.equal(codeIdentity(url), 'github.com/o/r', url);
  for (const url of ['', '/tmp/origin.git', 'file:///tmp/origin.git', 'C:/work/origin.git', 'https://github.com/o', 'https://github.com/o/../r', null]) {
    assert.equal(codeIdentity(url), null, String(url));
  }
});

test('#518 식별은 기본 포트만 생략과 같게 보고, 경로 대소문자는 github.com 에서만 무시한다', () => {
  for (const [a, b] of [
    ['https://ghe.example/o/r.git', 'https://ghe.example:443/o/r'],
    ['ssh://git@ghe.example:22/o/r.git', 'git@ghe.example:o/r.git'],
    ['ssh://git@GHE.example/o/r.git', 'https://ghe.example/o/r'],
    ['git://ghe.example:9418/o/r.git', 'http://ghe.example:80/o/r'],
    ['https://github.com/O/R.git', 'git@github.com:o/r.git'],
  ]) assert.equal(codeIdentity(a), codeIdentity(b), `${a} = ${b}`);
  for (const [a, b] of [
    ['https://ghe.example/o/r.git', 'https://ghe.example:8443/o/r.git'],
    ['https://ghe.example:8443/o/r.git', 'https://ghe.example:9443/o/r.git'],
    ['ssh://git@ghe.example:2222/o/r.git', 'git@ghe.example:o/r.git'],
    ['https://git.example/Team/App.git', 'https://git.example/team/app.git'],
  ]) assert.notEqual(codeIdentity(a), codeIdentity(b), `${a} != ${b}`);
  assert.equal(codeIdentity('https://GIT.example:8443/Team/App.git'), 'git.example:8443/Team/App');
  assert.equal(issueTrackerId('github', 'https://ghe.example:8443/Team/App/issues/42', 42), 'github:ghe.example:8443/Team/App');
  assert.notEqual(issueTrackerId('github', 'https://ghe.example:8443/o/r/issues/42', 42), issueTrackerId('github', 'https://ghe.example/o/r/issues/42', 42));
  assert.equal(issueTrackerId('github', 'https://GitHub.com/O/R/issues/42', 42), 'github:github.com/o/r');
});

test('#518 트래커 식별은 실제 조회한 이슈 URL 에서 얻고 번호가 다르면 확인 실패다', () => {
  assert.equal(issueTrackerId('github', 'https://github.com/O/R/issues/42', 42), 'github:github.com/o/r');
  assert.equal(issueTrackerId('github', 'https://github.com/o/r/issues/43', 42), null);
  assert.equal(issueTrackerId('github', 'https://github.com/o/r/pull/42', 42), null);
  assert.equal(issueTrackerId('github', 'https://ghe.example:8443/o/r/issues/42', 42), 'github:ghe.example:8443/o/r');
  assert.equal(issueTrackerId('jira', 'https://acme.atlassian.net/browse/acme-42', 42), 'jira:acme.atlassian.net/ACME');
  assert.equal(issueTrackerId('jira', 'https://github.com/o/r/issues/42', 42), null);
});

test('#518 다른 대상의 ready 는 기록하지 않고, ready 가 아닌 판정은 대상이 달라도 기록해 이전 ready 를 무효로 만든다', () => {
  const app = { code: 'github.com/acme/app', tracker: 'github:github.com/acme/app' };
  const other = targetGate(evaluateGate(tracker({ 42: {} }), 42), app);
  assert.equal(other.record, false);
  assert.equal(targetGate(evaluateGate(tracker({ 42: { state: 'CLOSED' } }), 42), app).record, true);
  assert.deepEqual(other.gate.target, { code: 'github.com/acme/app', tracker: 'github:github.com/o/r' });
  assert.equal(targetGate(evaluateGate(tracker({ 42: {} }), 42), TARGET).record, true);
  // 조회 실패는 대상을 모르지만 ready 를 unverified 로 교체해야 하므로 기록한다.
  const failed = targetGate(evaluateGate(tracker({ 42: { lookupError: 'timeout' } }), 42), TARGET);
  assert.equal(failed.record, true);
  assert.equal(failed.gate.gate, 'unverified');
  // 조회 실패를 넘겨 ready 가 되어도 대상을 모르므로 기록하지 않는다.
  const bypassed = targetGate(evaluateGate(tracker({ 42: { lookupError: 'timeout' } }), 42, { allowPendingPredecessors: true }), TARGET);
  assert.equal(bypassed.gate.gate, 'ready');
  assert.equal(bypassed.record, false);
});

test('#518 hook 은 현재 저장소·트래커와 일치하는 ready 기록만 적용한다', async (t) => {
  const write = (record, target) => {
    mkdirSync(path.dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({
      schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [],
      checkedAt: '2026-01-01T00:00:00.000Z', target,
    }));
  };
  const cases = [
    { name: '일치', target: TARGET, decision: null },
    { name: '다른 GitHub 저장소의 판정', target: { code: 'github.com/o/r', tracker: 'github:github.com/x/y' }, decision: 'deny' },
    { name: '다른 코드 저장소의 판정', target: { code: 'github.com/x/y', tracker: 'github:github.com/x/y' }, decision: 'deny' },
    { name: '식별자 없는 기록', target: undefined, decision: 'deny' },
    { name: '대상을 모르는 ready', target: { code: null, tracker: null }, decision: 'deny' },
    { name: 'origin 을 ssh 형식으로 바꿔도 같은 저장소', target: TARGET, decision: null, setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'git@github.com:O/R.git']) },
    { name: 'origin 이 다른 저장소로 바뀜', target: TARGET, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://github.com/x/y.git']) },
    { name: 'origin 없음(식별 실패)', target: TARGET, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'remove', 'origin']) },
    { name: 'origin 이 로컬 경로(식별 실패)', target: TARGET, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', '/tmp/origin.git']) },
    { name: 'provider 를 jira 로 바꿈', target: TARGET, decision: 'deny', setup: (repo, home) => useProvider(home, 'jira') },
    { name: 'Jira 설정과 일치', target: JIRA_TARGET, decision: null, setup: (repo, home) => useProvider(home, 'jira') },
    { name: 'Jira 프로젝트를 바꿈', target: JIRA_TARGET, decision: 'deny', setup: (repo, home) => useProvider(home, 'jira', 'OTHER') },
    { name: 'Jira 에서 GitHub 로 되돌림', target: JIRA_TARGET, decision: 'deny', setup: (repo, home) => useProvider(home, 'github') },
    { name: 'provider.github.repo 가 다른 저장소', target: TARGET, decision: 'deny', setup: (repo, home) => writeFileSync(path.join(home, '.issue', 'settings.json'), '{"provider":{"github":{"repo":"x/y"}}}\n') },
    { name: 'origin 에 기본 포트를 적어도 같은 저장소', target: TARGET, decision: null, setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://github.com:443/O/R.git']) },
    { name: 'origin 이 비기본 포트의 다른 서비스', target: TARGET, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://github.com:8443/o/r.git']) },
    { name: '자체 호스팅 포트까지 같은 저장소', target: SELF_HOSTED, decision: null, setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://git.example:8443/Team/App.git']) },
    { name: '자체 호스팅 포트가 다른 서비스', target: SELF_HOSTED, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://git.example/Team/App.git']) },
    { name: '자체 호스팅 경로 대소문자가 다른 저장소', target: SELF_HOSTED, decision: 'deny', setup: (repo) => spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', 'https://git.example:8443/team/app.git']) },
    { name: 'provider.github.repo 가 같은 저장소', target: TARGET, decision: null, setup: (repo, home) => writeFileSync(path.join(home, '.issue', 'settings.json'), '{"provider":{"github":{"repo":"O/R"}}}\n') },
  ];
  for (const c of cases) await t.test(c.name, (t) => {
    const { repo, record, home } = gateFixture(t);
    write(record, c.target);
    c.setup?.(repo, home);
    const decision = hookDecision(repo);
    assert.equal(decision?.permissionDecision ?? null, c.decision);
    if (c.decision) assert.match(decision.permissionDecisionReason, /gate\s+42\b/);
  });
});

test('#518 schemaVersion 1 기록은 재판정 전까지 막히고 CLI 재판정이 현재 대상 기록으로 교체한다', (t) => {
  const { repo, record, home } = gateFixture(t);
  mkdirSync(path.dirname(record), { recursive: true });
  writeFileSync(record, JSON.stringify({
    schemaVersion: 1, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [],
    checkedAt: '2026-01-01T00:00:00.000Z',
  }));
  assert.equal(hookDecision(repo)?.permissionDecision, 'deny');
  const cli = gateCli(repo, home);
  const other = cli('x/y');
  assert.equal(other.status, 0, other.stderr);
  assert.match(other.stderr, /기록을 남기지 않았다/);
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).schemaVersion, 1, '다른 대상 판정은 기록을 바꾸지 않는다');
  assert.equal(hookDecision(repo)?.permissionDecision, 'deny');
  const same = cli();
  assert.equal(same.status, 0, same.stderr);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')).target, TARGET);
  assert.equal(hookDecision(repo), null);
});

test('#518 연결된 워크트리는 같은 대상의 판정을 공유한다', (t) => {
  const { repo, home } = gateFixture(t);
  const sh = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(sh('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init').status, 0);
  const linked = path.join(repo, '.git', 'linked');
  assert.equal(sh('worktree', 'add', '-q', '-b', 'fix/42-linked', linked).status, 0);
  assert.equal(hookDecision(repo, home, linked)?.permissionDecision, 'deny');
  assert.equal(gateCli(linked, home)().status, 0);
  assert.equal(hookDecision(repo, home, linked), null);
  assert.equal(hookDecision(repo, home), null);
});

/** 실제 gate CLI. 가짜 gh 는 --repo 로 받은 저장소(기본 o/r)의 열린 이슈로 답한다. */
function gateCli(cwd, home) {
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const gh = path.join(bin, 'gh');
  writeFileSync(gh, `#!/usr/bin/env node
const args = process.argv.slice(2);
const repo = args.includes('--repo') ? args[args.indexOf('--repo') + 1] : 'o/r';
const url = 'https://github.com/' + repo + '/issues/42';
const list = { nodes: [], totalCount: 0 };
if (args[0] === 'auth') process.exit(0);
console.log(JSON.stringify(args.includes('url,parent,subIssues,blockedBy,blocking')
  ? { url, parent: null, subIssues: list, blockedBy: list, blocking: list }
  : { number: 42, state: 'OPEN', body: '', labels: [], url }));
`);
  chmodSync(gh, 0o755);
  const cli = fileURLToPath(new globalThis.URL('../../skills/issue-start/scripts/issue-start.mjs', import.meta.url));
  return (repo) => spawnSync(process.execPath, [cli, 'gate', '42', ...(repo ? ['--repo', repo] : [])], {
    cwd, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
}
