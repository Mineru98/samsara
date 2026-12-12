import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { analyzeDependencies, dependencyGraph, transitivePredecessors } from './issue-common.mjs';

/*
 * 이슈 #221. 본문 `## 선행 이슈` 로 의존 그래프를 계산한다.
 * 트래커는 issueLookup 만 흉내 낸다. fails 에 든 번호는 조회 실패, pulls 에 든 번호는 PR, issues 에 없는 번호는 없는 이슈다.
 */

const body = (preds) => `## 배경\n\n설명\n\n## 선행 이슈\n\n${preds.length ? preds.map((n) => `- [ ] [#${n}](https://github.com/o/r/issues/${n}) 제목`).join('\n') : '없음'}\n\n## 후행 이슈\n\n없음\n`;

function fakeTracker(issues, { fails = [], pulls = [] } = {}) {
  const calls = [];
  return {
    calls,
    issueLookup(n) {
      calls.push(n);
      if (fails.includes(n)) return { error: 'HTTP 502' };
      if (pulls.includes(n)) return { notIssue: true };
      const issue = issues[n];
      return issue ? { issue: { number: n, labels: [], ...issue } } : { missing: true };
    },
  };
}

const open = (...preds) => ({ state: 'OPEN', body: body(preds) });
const closed = (...preds) => ({ state: 'CLOSED', body: body(preds) });

test('서로를 선행으로 적은 이슈 묶음은 순환으로 보고되고 순서를 내지 않는다(T29)', () => {
  const graph = dependencyGraph(fakeTracker({ 1: open(3), 2: open(1), 3: open(2), 4: open(1) }), [4]);
  const r = analyzeDependencies(graph, [4]);
  assert.deepEqual(r.cycles, [[1, 2, 3]]);
  assert.equal(r.order, null);
  assert.deepEqual(r.transitive, { 4: [1, 2, 3] });
});

test('자기 자신을 선행으로 적어도 순환이다', () => {
  const r = analyzeDependencies(dependencyGraph(fakeTracker({ 7: open(7) }), [7]));
  assert.deepEqual(r.cycles, [[7]]);
});

test('없는 번호를 선행으로 적으면 missing 이고 후행을 막는다', () => {
  const r = analyzeDependencies(dependencyGraph(fakeTracker({ 10: open(999) }), [10]));
  assert.deepEqual(r.missing, [999]);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.blocked, [{ number: 10, waitingOn: [999] }]);
  assert.deepEqual(r.ready, []);
});

test('PR 번호를 선행으로 적으면 missing 과 구분된 notIssue 로 보고되고, 완료로 보지 않아 후행을 막는다(#281)', () => {
  const r = analyzeDependencies(dependencyGraph(fakeTracker({ 1: closed(), 10: open(1, 272) }, { pulls: [272] }), [10]));
  assert.deepEqual([r.notIssue, r.missing, r.unknown], [[272], [], []]);
  assert.deepEqual(r.blocked, [{ number: 10, waitingOn: [272] }]);
  assert.deepEqual(r.ready, []);
});

test('조회에 실패한 이슈는 완료로 보지 않고 unknown 으로 남겨 후행을 막는다', () => {
  const r = analyzeDependencies(dependencyGraph(fakeTracker({ 1: closed(), 2: closed(), 10: open(1, 2) }, { fails: [2] }), [10]));
  assert.deepEqual(r.unknown, [2]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.blocked, [{ number: 10, waitingOn: [2] }]);
  assert.deepEqual(r.ready, []);
});

test('선행이 모두 닫혔거나 status:close 면 ready 다', () => {
  const issues = { 1: closed(), 2: { state: 'OPEN', labels: [{ name: 'status:close' }], body: body([]) }, 10: open(1, 2) };
  const r = analyzeDependencies(dependencyGraph(fakeTracker(issues), [10]));
  assert.deepEqual(r.ready, [10]);
  assert.deepEqual(r.blocked, []);
});

test('위상 정렬은 모든 선행을 후행보다 앞에 두고, 동률은 번호 순이다', () => {
  const issues = {
    5: closed(), 9: open(5), 3: open(9, 5), 8: open(5), 2: open(3, 8), 7: open(2), 1: open(7, 9),
  };
  const graph = dependencyGraph(fakeTracker(issues), [1]);
  const r = analyzeDependencies(graph, [1]);
  assert.equal(r.nodes, 7);
  assert.equal(r.edges, 9);
  assert.deepEqual(r.order, [5, 8, 9, 3, 2, 7, 1]);
  const at = new Map(r.order.map((n, i) => [n, i]));
  for (const [n, node] of graph) for (const p of node.predecessors) assert.ok(at.get(p) < at.get(n), `#${p} 가 #${n} 보다 앞`);
  assert.deepEqual(transitivePredecessors(graph, 2), [3, 5, 8, 9]);
});

test('같은 이슈는 한 번만 조회한다', () => {
  const tracker = fakeTracker({ 1: closed(), 2: open(1), 3: open(1, 2), 4: open(2, 3) });
  dependencyGraph(tracker, [4, 3]);
  assert.deepEqual([...tracker.calls].sort(), [1, 2, 3, 4]);
});

test('끝난 이슈의 선행은 따라가지 않아 지난 기록의 순환·빠진 번호가 지금 순서를 막지 않는다', () => {
  const tracker = fakeTracker({ 1: closed(3, 999), 3: closed(1), 2: open(1) });
  const r = analyzeDependencies(dependencyGraph(tracker, [2]), [2]);
  assert.deepEqual([r.cycles, r.missing, r.ready, r.order], [[], [], [2], [1, 2]]);
  assert.deepEqual(tracker.calls, [2, 1]);

  const reentry = analyzeDependencies(dependencyGraph(fakeTracker({ 5: closed(6), 6: open(5), 9: open(7), 7: closed(8) }), [6, 9]), [6, 9]);
  assert.deepEqual([reentry.cycles, reentry.ready, reentry.transitive, reentry.edges], [[], [6, 9], { 6: [5], 9: [7] }, 2]);
});

test('deps 명령은 순환·없는 번호·PR 번호·조회 실패면 exit 2, 아니면 order 를 낸다', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-deps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const issues = {
    1: closed(), 2: open(1), 3: open(2), 4: open(5), 5: open(4), 6: open(404), 7: open(500), 8: open(272),
    272: { state: 'MERGED', body: 'PR', url: 'https://github.com/o/r/pull/272' },
    // #471: 본문에는 없고 Blocked by 에만 있는 의존.
    9: { ...open(), rel: { blockedBy: { nodes: [{ number: 10, state: 'OPEN', url: 'https://github.com/o/r/issues/10' }], totalCount: 1 } } },
    10: open(),
  };
  writeFileSync(path.join(dir, 'issues.json'), JSON.stringify(Object.fromEntries(Object.entries(issues).map(([n, i]) => [n, { number: Number(n), labels: [], url: `https://github.com/o/r/issues/${n}`, ...i }]))));
  writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${dir}/gh.log"
n=$3
[ "$n" = 500 ] && { echo "HTTP 502" >&2; exit 1; }
node -e 'const i=require(process.argv[1])[process.argv[2]]; if(!i){console.error("GraphQL: Could not resolve to an issue or pull request with the number of "+process.argv[2]+".");process.exit(1)}
const none = { nodes: [], totalCount: 0 };
if (process.argv[3].includes("blockedBy")) console.log(JSON.stringify({ url: i.url, parent: null, subIssues: none, blockedBy: none, blocking: none, ...i.rel }));
else console.log(JSON.stringify(i))' "${dir}/issues.json" "$n" "$*"
`);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
  const deps = (...args) => spawnSync('node', [script, 'deps', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HOME: dir },
  });

  const ok = deps('3', '#2');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).order, [1, 2, 3]);
  assert.deepEqual(JSON.parse(deps('4').stdout).cycles, [[4, 5]]);
  assert.equal(deps('4').status, 2);
  assert.deepEqual([deps('6').status, JSON.parse(deps('6').stdout).missing], [2, [404]]);
  assert.deepEqual([deps('7').status, JSON.parse(deps('7').stdout).unknown], [2, [500]]);
  const pr = JSON.parse(deps('8').stdout);
  assert.deepEqual([deps('8').status, pr.notIssue, pr.missing, pr.ready], [2, [272], [], []]);
  const blockedBy = deps('9');
  assert.equal(blockedBy.status, 0, blockedBy.stderr);
  assert.deepEqual(JSON.parse(blockedBy.stdout).blocked, [{ number: 9, waitingOn: [10] }], 'Blocked by 에만 있는 선행도 대기다');
  assert.deepEqual(JSON.parse(blockedBy.stdout).ready, [10]);
  assert.ok(existsSync(path.join(dir, 'gh.log')), '가짜 gh 가 호출을 기록한다');
  rmSync(path.join(dir, 'gh.log'));
  for (const args of [['3', 'abc'], ['0'], ['3', '#0'], []]) {
    const r = deps(...args);
    assert.deepEqual([r.status, r.stdout], [2, ''], args.join(' '));
    assert.match(r.stderr, /^✗ deps .*받은 값: [^\n]*\n\n사용법:/, args.join(' '));
  }
  assert.equal(existsSync(path.join(dir, 'gh.log')), false, '번호가 아닌 인자는 gh 를 부르기 전에 거부한다');
});

test('deps --facts 는 이미 조회한 issueLookup 결과로 트래커 경로와 같은 판정을 낸다. 파일에 없는 번호는 조회 실패다(#257)', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-deps-facts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const issues = { 10: open(11, 12), 11: closed(), 12: { state: 'OPEN', labels: [{ name: 'status:close' }], body: '' }, 20: open(10), 30: open(31) };
  const tracker = fakeTracker(issues, { pulls: [31] });
  const facts = Object.fromEntries([10, 11, 12, 20, 30, 31].map((n) => [n, tracker.issueLookup(n)]));
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts));
  const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
  const deps = (...args) => spawnSync('node', [script, 'deps', '--facts', path.join(dir, 'facts.json'), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HOME: dir },
  });

  const roots = [10, 20, 30];
  const r = deps(...roots.map(String));
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { roots, ...analyzeDependencies(dependencyGraph(fakeTracker(issues, { pulls: [31] }), roots), roots) });
  assert.deepEqual(JSON.parse(r.stdout).ready, [10], 'status:close 선행은 끝난 것으로 본다');

  const gap = deps('40');
  assert.equal(gap.status, 2);
  assert.deepEqual(JSON.parse(gap.stdout).unknown, [40]);
  const none = spawnSync('node', [script, 'deps', '--facts', path.join(dir, 'none.json'), '10'], { cwd: dir, encoding: 'utf8' });
  assert.equal(none.status, 1);
  assert.equal(none.stderr, `✗ --facts 파일이 없다: ${path.join(dir, 'none.json')} (ENOENT)\n`);
  writeFileSync(path.join(dir, 'broken.json'), '{');
  const broken = spawnSync('node', [script, 'deps', '--facts', path.join(dir, 'broken.json'), '10'], { cwd: dir, encoding: 'utf8' });
  assert.equal(broken.status, 1);
  assert.equal(broken.stderr, `✗ --facts 파일이 JSON 이 아니다: ${path.join(dir, 'broken.json')}\n`);
});

test('#471 deps --facts 는 facts 에 없는 중간 부모를 모른다고 보고(unverified), 채우면 하위 이슈끼리 의존을 상속하지 않는다', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-deps-facts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const none = { nodes: [], totalCount: 0 };
  const issue = (n, rel) => ({ issue: { number: n, state: 'OPEN', labels: [], body: '', url: url(n) }, relations: { relations: {
    url: url(n), parent: null, subIssues: none, blockedBy: none, blocking: none, ...rel,
  } } });
  const parent = (n) => ({ parent: { number: n, state: 'OPEN', url: url(n) } });
  // 상위 #10 이 자기 손자 #12 를 Blocked by 로 기다린다. #13 은 #10 의 다른 하위 이슈다. 중간 부모 #11 은 처음엔 facts 에 없다.
  const facts = {
    10: issue(10, { blockedBy: { nodes: [{ number: 12, state: 'OPEN', url: url(12) }], totalCount: 1 } }),
    12: issue(12, parent(11)),
    13: issue(13, parent(10)),
  };
  const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
  const deps = () => {
    writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts));
    const r = spawnSync('node', [script, 'deps', '--facts', path.join(dir, 'facts.json'), '13'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir } });
    return JSON.parse(r.stdout);
  };
  const first = deps();
  assert.deepEqual(first.ready, []);
  assert.deepEqual(first.unverified, [{ number: 13, issues: [11] }], '모르는 중간 부모를 채울 번호로 알린다');
  assert.ok(!first.blocked.some((b) => b.reasons?.includes('PARENT_BLOCKED')), '모르는 것을 막힘으로 단정하지 않는다');
  facts[11] = issue(11, parent(10));
  assert.deepEqual(deps().ready, [13], '#12 는 #10 의 자손이라 #10 의 선행을 #13 이 물려받지 않는다');
});

test('#471 deps --facts 는 모양이 틀린 relations 를 예외 없이 판정 못 함으로 본다', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-deps-facts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify({
    5: { issue: { number: 5, state: 'OPEN', labels: [], body: '', url: 'https://github.com/o/r/issues/5' }, relations: { relations: { blockedBy: 1 } } },
  }));
  const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
  const r = spawnSync('node', [script, 'deps', '--facts', path.join(dir, 'facts.json'), '5'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).unknown, [5]);
});
