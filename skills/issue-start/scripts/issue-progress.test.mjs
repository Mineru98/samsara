import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { beginOperation, transition } from './issue-journal.mjs';
import { withLocks } from './issue-lock.mjs';

process.env.GIT_CEILING_DIRECTORIES = tmpdir();
const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const DOC = fileURLToPath(new URL('../references/observe.md', import.meta.url));

/** 가짜 gh·herdr. 데이터는 data.json 하나에 두고, 없는 항목은 조회 실패로 끝난다. */
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const dir = path.dirname(__dirname); const args = process.argv.slice(2); const tool = path.basename(process.argv[1]);
fs.appendFileSync(path.join(dir, 'calls.log'), tool + ' ' + args.join(' ') + '\\n');
const data = JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
const out = (v) => { console.log(JSON.stringify(v)); process.exit(0); };
const bad = (m) => { console.error(m); process.exit(1); };
if (tool === 'herdr') { if (args.join(' ') === 'agent list' && data.agents) out({ result: { agents: data.agents } }); bad('herdr down'); }
const none = { nodes: [], totalCount: 0 };
const [group, verb, n] = args; const issue = data.issues[n];
if (group === 'issue' && verb === 'list') {
  if (data.listFails) bad('list failed');
  const label = args[args.indexOf('--label') + 1];
  out(Object.values(data.issues).filter((i) => i && i.labels.some((l) => l.name === label)).map(({ number }) => ({ number })));
}
if (group === 'issue' && verb === 'view') {
  if (issue === null) bad('GraphQL: Could not resolve to an issue or pull request with the number of ' + n + '.');
  if (!issue) bad('network down');
  if (args.join(' ').includes('blockedBy') && data.relationsFail) bad('relations down');
  if (args.join(' ').includes('blockedBy')) out({ url: issue.url, parent: null, subIssues: none, blocking: none, blockedBy: none });
  out(issue);
}
if (group === 'pr' && verb === 'list' && data.pulls) out(data.pulls.map(({ rollup, ...p }) => p));
if (group === 'pr' && verb === 'view' && data.pulls) out({ statusCheckRollup: data.pulls.find((p) => p.number === Number(n)).rollup });
bad('injected failure');
`;

const issue = (number, { state = 'OPEN', labels = [], preds = [], title = `issue ${number}` } = {}) => [number, {
  number, title, state, labels: labels.map((name) => ({ name })), url: `https://github.com/o/r/issues/${number}`,
  body: preds.length ? `## 선행 이슈\n\n${preds.map((p) => `- [ ] #${p}`).join('\n')}\n` : '본문\n',
}];
const pull = (number, headRefName, extra = {}) => ({
  number, headRefName, state: 'OPEN', url: `https://github.com/o/r/pull/${number}`, isDraft: false, rollup: [], ...extra,
});

function fixture(t, data) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-progress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [bin, home, repo] = ['bin', 'home', 'repo'].map((name) => path.join(dir, name));
  for (const p of [bin, path.join(home, '.issue'), repo]) mkdirSync(p, { recursive: true });
  for (const name of ['gh', 'herdr']) {
    writeFileSync(path.join(bin, name), FAKE);
    chmodSync(path.join(bin, name), 0o755);
  }
  const env = { ...process.env, HOME: home, GH_REPO: 'github.com/o/r', PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const sh = (cmd, args) => spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8' });
  assert.equal(sh('git', ['init', '-q', '-b', 'main']).status, 0);
  assert.equal(sh('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  const set = (next) => writeFileSync(path.join(dir, 'data.json'), JSON.stringify(next));
  set(data);
  const run = (...args) => sh(process.execPath, [SCRIPT, 'progress', ...args]);
  const json = (...args) => {
    const r = run(...args, '--json');
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { dir, home, repo, set, run, json, calls: () => readFileSync(path.join(dir, 'calls.log'), 'utf8') };
}

const V = 'version:1.2.3';
/** 닫힘 2(11·12), status:close 라벨만 붙은 열린 이슈 13, 선행 대기 14, CI 실패 15, 질문 대기 16, 진행 중 17, 착수 전 18 */
function batch(repo = '/none') {
  return {
    issues: Object.fromEntries([
      issue(11, { state: 'CLOSED', labels: [V] }), issue(12, { state: 'CLOSED', labels: [V, 'status:close'] }),
      issue(13, { labels: [V, 'status:close'] }), issue(14, { labels: [V, 'status:open'], preds: [15] }),
      issue(15, { labels: [V, 'status:review'], title: 'a|b' }), issue(16, { labels: [V, 'status:in-process'] }),
      issue(17, { labels: [V, 'status:plan'] }), issue(18, { labels: [V] }), issue(40, { labels: ['version:9.9.9'] }),
    ]),
    pulls: [pull(30, 'feat/15-x', { rollup: [{ conclusion: 'FAILURE' }] }), pull(29, 'feat/11-x', { state: 'MERGED' })],
    agents: [['issue-16', 'blocked'], ['issue-17', 'working'], ['orch', 'blocked']].map(([name, agent_status], i) => ({
      name, agent_status, pane_id: `w1:p${i}`, tab_id: `w1:t${i}`, cwd: repo,
    })),
  };
}

test('버전으로 조회하면 닫힌 이슈 수로만 완료율을 내고 질문·막힘을 먼저 보여 준다', (t) => {
  const f = fixture(t, batch());
  f.set(batch(f.repo));
  const out = f.json('--version', '1.2.3');
  // status:close 라벨만 붙은 #13 은 GitHub 에서 열려 있으므로 완료로 세지 않는다.
  assert.deepEqual(out.summary, { total: 8, closed: 2, open: 6, unverified: 0, percent: 25, questions: 1, blocked: 3, blockedComplete: true });
  assert.deepEqual(out.issues.map((i) => [i.number, i.state]), [
    [16, 'question'], [13, 'blocked'], [14, 'blocked'], [15, 'blocked'], [17, 'active'], [18, 'waiting'], [11, 'done'], [12, 'done'],
  ]);
  assert.deepEqual(out.questions, [{ agent: 'issue-16', tabId: 'w1:t0', paneId: 'w1:p0', issueIds: [16] }]);
  const by = Object.fromEntries(out.issues.map((i) => [i.number, i]));
  assert.deepEqual(by[13].blockers.map((b) => b.code), ['LABEL_STATE_MISMATCH']);
  assert.deepEqual(by[14].blockers, [{ code: 'BLOCKED_BY', reason: '선행 이슈 #15 미완료', action: '선행 이슈를 먼저 끝낸다' }]);
  assert.deepEqual(by[15].blockers.map((b) => b.code), ['CI_FAILED']);
  assert.ok(out.issues.filter((i) => i.state === 'blocked').every((i) => i.blockers.every((b) => b.reason && b.action)));

  const lines = f.run('--version', 'v1.2.3').stdout.split('\n');
  assert.equal(lines[0], 'v1.2.3 완료 2/8 (25%) · 남음 6 · 답 필요 1 · 막힘 3');
  assert.equal(lines[0], out.line);
  assert.match(lines[2], /^답 필요: #16 — issue-16 \(tab w1:t0\)/);
  assert.ok(lines.some((l) => l.startsWith('| #15 a\\|b | 막힘 | 리뷰·merge 대기 | #30 열림 · CI 실패 |')), lines.join('\n'));
});

test('번호 목록으로 조회하고 버전과 함께 주면 합친다. 백분율은 내림이다', (t) => {
  const f = fixture(t, batch());
  assert.equal(f.json('11', '#12', '17', '11').summary.percent, 66);
  assert.equal(f.json('--version', '1.2.3', '40', '11').summary.total, 9);
  // (29 / 50) * 100 은 57.99… 라서 곱셈을 먼저 한다.
  const many = Array.from({ length: 50 }, (_, i) => issue(i + 1, { state: i < 29 ? 'CLOSED' : 'OPEN', labels: [V] }));
  f.set({ ...batch(), issues: Object.fromEntries(many) });
  assert.equal(f.json('--version', '1.2.3').summary.percent, 58);
});

test('상태를 읽지 못한 이슈는 완료나 0 으로 세지 않고 확인 못 함으로 낸다', (t) => {
  const f = fixture(t, { ...batch(), issues: { ...batch().issues, 50: null } });
  const out = f.json('11', '17', '50', '51');
  assert.deepEqual(out.summary, { total: 4, closed: 1, open: 1, unverified: 2, percent: null, questions: 0, blocked: 0, blockedComplete: false });
  assert.match(out.line, /^완료 1\/4 \(백분율 확인 못 함\) · 남음 1 · 확인 못 함 2 · 답 필요 0 · 막힘 확인 못 함$/);
  const by = Object.fromEntries(out.issues.map((i) => [i.number, i]));
  assert.deepEqual([by[50].state, by[50].blockers[0].code], ['unverified', 'NOT_AN_ISSUE']);
  assert.deepEqual([by[51].state, by[51].blockers[0].code], ['unverified', 'REMOTE_STATE_UNKNOWN']);
});

test('PR·herdr 를 읽지 못하면 없음이 아니라 확인 못 함이다', (t) => {
  const f = fixture(t, { issues: batch().issues });
  const out = f.json('17');
  assert.equal(out.summary.questions, null);
  assert.equal(out.issues[0].pr.state, 'unknown');
  assert.deepEqual(out.sources, { pulls: 'unknown', agents: 'unknown', operations: 'ok', scheduler: 'ok' });
  const human = f.run('17').stdout;
  assert.match(human, /답 필요 확인 못 함 · 막힘 확인 못 함\n/);
  assert.match(human, /분석·계획 \| 확인 못 함 \| 확인 못 함 \|/);
  assert.match(human, /확인 못 함: PR, 담당 tab·질문/);
});

test('관계 조회가 실패해도 본문의 열린 선행은 막힌 이유로 남고, 읽지 못한 선행과 구분한다', (t) => {
  const f = fixture(t, { ...batch(), relationsFail: true, issues: Object.fromEntries([issue(14, { preds: [15, 51] }), issue(15)]) });
  const out = f.json('14');
  assert.equal(out.summary.blocked, 1);
  assert.match(out.line, /막힘 1 이상\(일부 확인 못 함\)$/);
  assert.deepEqual(out.issues[0].blockers.map((b) => [b.code, b.reason.split(':')[0]]), [
    ['BLOCKED_BY', '선행 이슈 #15 미완료'], ['PREDECESSOR_UNKNOWN', '선행 이슈 #51 확인 못 함'], ['UNVERIFIED', '이슈 관계 확인 못 함'],
  ]);
});

test('서로 선행인 이슈에는 먼저 끝내라고 하지 않고 순환을 풀라고 안내한다', (t) => {
  const f = fixture(t, { ...batch(), issues: Object.fromEntries([issue(1, { preds: [2] }), issue(2, { preds: [1] })]) });
  assert.deepEqual(f.json('1', '2').issues.map((i) => i.blockers.map((b) => b.code)), [['DEPENDENCY_CYCLE'], ['DEPENDENCY_CYCLE']]);
});

test('scheduler 폴더를 읽지 못해도 표를 내고 그 출처만 확인 못 함이다', (t) => {
  const f = fixture(t, batch());
  mkdirSync(path.join(f.repo, '.git', 'samsara'), { recursive: true });
  writeFileSync(path.join(f.repo, '.git', 'samsara', 'scheduler'), '');
  const out = f.json('17');
  assert.equal(out.summary.open, 1);
  assert.equal(out.sources.scheduler, 'unknown');
});

test('PR 목록이 상한까지 찼을 때 이슈보다 오래된 PR 까지 읽었으면 PR 없음, 아니면 확인 못 함이다', (t) => {
  const pulls = Array.from({ length: 200 }, (_, i) => pull(300 - i, `feat/9000-${i}`, { state: 'MERGED' }));
  const f = fixture(t, { ...batch(), pulls, issues: Object.fromEntries([issue(17), issue(250)]) });
  const by = Object.fromEntries(f.json('17', '250').issues.map((i) => [i.number, i.pr]));
  assert.equal(by[250], null);
  assert.equal(by[17].state, 'unknown');
});

test('merge 됐는데 열린 이슈, 초안·닫힌 PR 을 막힌 이유와 행동으로 낸다', (t) => {
  const f = fixture(t, {
    ...batch(), issues: Object.fromEntries([issue(1), issue(2), issue(3)]),
    pulls: [pull(10, 'feat/1-a', { state: 'MERGED' }), pull(11, 'feat/2-a', { isDraft: true }), pull(12, 'feat/3-a', { state: 'CLOSED' })],
  });
  assert.deepEqual(f.json('1', '2', '3').issues.map((i) => i.blockers.map((b) => b.code)), [['CLOSE_PENDING'], ['PR_DRAFT'], ['PR_CLOSED']]);
});

test('통합 검증 실패는 이유와 다시 닫는 순서를 내고 바로 close 하라고 하지 않는다. 다른 중단은 오류 코드를 보인다', (t) => {
  const f = fixture(t, {
    ...batch(), issues: Object.fromEntries([issue(1), issue(2)]),
    pulls: [pull(10, 'feat/1-a', { state: 'MERGED' }), pull(11, 'feat/2-a', { state: 'MERGED' })],
  });
  const interrupted = (issueId, errorCode) => transition(transition(transition(beginOperation({
    cwd: f.repo, operationType: 'issue-close', idempotencyKey: `issue-close:${issueId}`, issueId: String(issueId),
  }), 'prepared'), 'running'), 'recovery-required', { errorCode });
  interrupted(1, 'INTEGRATION_FAILED');
  interrupted(2, 'CLOSE_UNKNOWN');
  const by = Object.fromEntries(f.json('1', '2').issues.map((i) => [i.number, i.blockers]));
  assert.deepEqual(by[1], [{
    code: 'INTEGRATION_FAILED', reason: 'merge 뒤 통합 검증 실패 (INTEGRATION_FAILED)',
    action: '원인을 복구해 통합 검증을 다시 통과시킨 뒤 issue-merge close --issue 1 --integration passed 를 승인 뒤 실행한다',
  }]);
  assert.deepEqual(by[2].map((b) => b.code), ['CLOSE_PENDING', 'RECOVERY_REQUIRED']);
  assert.equal(by[2][1].reason, '중단된 작업 issue-close (CLOSE_UNKNOWN)');
});

test('통합 검증 실패는 이번 PR 의 merge 뒤 마지막 close 기록일 때만 낸다', (t) => {
  const f = fixture(t, batch());
  const setPull = (number, state) => f.set({ ...batch(), issues: Object.fromEntries([issue(1)]), pulls: [pull(number, 'feat/1-a', { state })] });
  const journal = (operationType, idempotencyKey, status, errorCode = null) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3); // 기록 순서가 시각으로 갈리게 한다
    const op = beginOperation({ cwd: f.repo, operationType, idempotencyKey, issueId: '1' });
    transition(transition(transition(op, 'prepared'), 'running'), status, { errorCode });
  };
  const failClose = () => journal('issue-close', 'issue-close:1', 'recovery-required', 'INTEGRATION_FAILED');
  const codes = () => f.json('1').issues[0].blockers.map((b) => b.code);

  setPull(10, 'MERGED');
  journal('pr-merge', 'pr-merge:10:aaa', 'completed');
  failClose();
  failClose();
  assert.deepEqual(codes(), ['INTEGRATION_FAILED'], '같은 실패를 두 번 기록해도 한 번만 낸다');
  withLocks([{ scope: 'issue', id: 1 }], () => {
    assert.deepEqual(codes(), ['INTEGRATION_FAILED'], '다른 명령이 이슈 lock 을 쥐어도 바로 close 하라고 하지 않는다');
  }, { cwd: f.repo, operation: 'test' });
  setPull(11, 'OPEN');
  assert.deepEqual(codes(), [], '새 PR 이 열려 있으면 지난 회차의 실패다');
  setPull(11, 'MERGED');
  journal('pr-merge', 'pr-merge:11:bbb', 'completed');
  assert.deepEqual(codes(), ['CLOSE_PENDING'], '새 PR 이 merge 되면 지난 회차의 실패를 세지 않는다');
  failClose();
  journal('issue-close', 'issue-close:1', 'recovery-required', 'COMMENT_FAILED');
  assert.deepEqual(codes(), ['CLOSE_PENDING', 'RECOVERY_REQUIRED'], '검증을 통과시킨 뒤의 close 가 다른 이유로 멈췄다');
});

test('버전 목록 조회 실패와 빈 버전은 0% 가 아니라 exit 1 이다', (t) => {
  const f = fixture(t, { ...batch(), listFails: true });
  const failed = f.run('--version', '1.2.3');
  assert.deepEqual([failed.status, failed.stdout], [1, '']);
  assert.match(failed.stderr, /REMOTE_STATE_UNKNOWN: version:1\.2\.3 이슈 목록을 조회하지 못했다/);
  f.set(batch());
  const empty = f.run('--version', '7.7.7', '--json');
  assert.equal(empty.status, 1);
  assert.match(JSON.parse(empty.stdout).error.message, /version:7\.7\.7 라벨이 붙은 이슈가 없다/);
});

test('잘못된 인자는 gh 를 부르지 않고 exit 2 와 사용법을 낸다', (t) => {
  const f = fixture(t, batch());
  for (const [args, cause] of [
    [[], /이슈 번호나 --version/], [['abc'], /이슈 번호가 아니다: abc/], [['--version'], /--version 은 X\.Y\.Z 형식이다: \(없음\)/],
    [['--version', '--json'], /X\.Y\.Z 형식이다: --json/], [['1', '--bogus'], /받지 않는 옵션이다: --bogus \(받는 옵션: --json --version\)/],
  ]) {
    const r = f.run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(`${r.stderr}${r.stdout}`, cause);
  }
  assert.equal(existsSync(path.join(f.dir, 'calls.log')), false);
});

test('조회는 읽기 명령만 부르고 저장소·설정 파일을 바꾸지 않는다', (t) => {
  const f = fixture(t, batch());
  const snapshot = () => [f.repo, f.home].flatMap((root) => readdirSync(root, { recursive: true }).sort()
    .map((name) => path.join(root, name)).map((p) => `${p} ${statSync(p).mtimeMs}`)).join('\n');
  const before = snapshot();
  f.json('--version', '1.2.3');
  assert.equal(snapshot(), before);
  const allowed = /^(gh (issue (list|view)|pr (list|view)) |herdr agent list$)/;
  assert.deepEqual(f.calls().trim().split('\n').filter((line) => !allowed.test(line)), []);
});

test('--json 출력의 키가 references/observe.md 의 구조와 같다', (t) => {
  const f = fixture(t, batch());
  f.set(batch(f.repo));
  const spec = JSON.parse(/```json observe:progress\n([\s\S]*?)```/.exec(readFileSync(DOC, 'utf8'))[1]);
  const check = (actual, want, where) => {
    if (typeof want === 'string') {
      assert.ok(want.split('|').includes(actual === null ? 'null' : typeof actual), `${where}: ${actual} ≠ ${want}`);
    } else if (Array.isArray(want)) {
      actual.forEach((item, i) => check(item, want[0], `${where}[${i}]`));
    } else {
      const fields = Object.entries(want).map(([k, v]) => [k.replace(/\?$/, ''), v, k.endsWith('?')]);
      assert.deepEqual(Object.keys(actual).sort(), fields.map(([k]) => k).sort(), where);
      for (const [k, v, nullable] of fields) if (!(nullable && actual[k] === null)) check(actual[k], v, `${where}.${k}`);
    }
  };
  check(f.json('--version', '1.2.3'), spec, 'progress');
});
