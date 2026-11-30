import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./handle.sh', import.meta.url));
const AGENT = 'merge-64-66';

const HERDR_STUB = `#!/usr/bin/env bash
case "$1 $2" in
  "agent get") printf '{"result":{"agent":{"agent_status":"blocked"}}}';;
  "agent read") cat "$STUB_FIX/screen.txt";;
  "agent send-keys") echo "$*" >> "$STUB_FIX/keys.log";;
esac
`;

const GH_STUB = `#!/usr/bin/env bash
n=$3; q=
while [ $# -gt 0 ]; do case "$1" in -q|--jq) q=$2; shift;; esac; shift; done
f="$STUB_FIX/pr-$n.json"; [ -f "$f" ] || exit 1
if [ -n "$q" ]; then jq -r "$q" "$f"; else cat "$f"; fi
`;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'handle-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  mkdirSync(bin);
  mkdirSync(repo);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const heads = {};
  for (const [issue, pr] of [[64, 101], [66, 102]]) {
    const branch = `feat/${issue}-x`;
    const wt = path.join(root, `wt${issue}`);
    git(repo, 'worktree', 'add', '-q', '-b', branch, wt);
    git(wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', `work ${issue}`);
    heads[pr] = { sha: git(wt, 'rev-parse', 'HEAD'), branch, wt };
    writePr(root, pr, { headRefOid: heads[pr].sha, headRefName: branch });
  }
  return { root, bin, repo, heads };
}

function writePr(root, pr, fields) {
  const file = path.join(root, `pr-${pr}.json`);
  let prev = {};
  try { prev = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  writeFileSync(file, JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', ...prev, ...fields }));
}

function batchScreen(rows, { count = rows.length, box = true, report = '● 사전 통합 테스트: 4/4 통과' } = {}) {
  const line = (cells) => (box ? `│ ${cells.join(' │ ')} │` : `| ${cells.join(' | ')} |`);
  return [
    report,
    '',
    line(['순서', 'PR', 'head SHA', 'preflight', 'CI', 'critic']),
    box ? '├──────┼─────┼──────────┼───────────┼─────────┼─────────┤' : '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r, i) => line([String(i + 1), `#${r.pr}`, r.sha, r.preflight ?? 'clean', r.ci ?? 'success', r.critic ?? 'proceed'])),
    '',
    ` issue-merge 6단계(merge · 통합 테스트)입니다. 위 표의 head 로 ${count}개를 순서대로 merge 할까요?`,
    '',
    '❯ 1. 전부 승인 (권장)',
    `     ${rows.map((r) => `#${r.pr}`).join(' → ')} 을 표의 head 로 merge 합니다`,
    '  2. 일부만 승인',
    '  3. 중단',
  ].join('\n');
}

function okRows(f) {
  return [
    { pr: 101, sha: f.heads[101].sha.slice(0, 7) },
    { pr: 102, sha: f.heads[102].sha.slice(0, 7), preflight: 'resolved', ci: 'none' },
  ];
}

function run(f, screen, agent = AGENT) {
  writeFileSync(path.join(f.root, 'screen.txt'), screen);
  const r = spawnSync('bash', [SCRIPT, agent], {
    cwd: f.repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, STUB_FIX: f.root },
  });
  let keys = '';
  try { keys = readFileSync(path.join(f.root, 'keys.log'), 'utf8'); } catch {}
  return { ...r, keys };
}

function assertAuto(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^AUTO ${AGENT} `));
  assert.equal(r.keys.trim(), `agent send-keys ${AGENT} enter`);
}

function assertNeeds(r, reason) {
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^NEEDS ${AGENT} `));
  if (reason) assert.match(r.stdout.split('\n')[0], reason);
  assert.equal(r.keys, '');
}

test('batch approval: every PR passes → picks 전부 승인 (box table)', () => {
  const f = fixture();
  assertAuto(run(f, batchScreen(okRows(f))));
});

test('batch approval: every PR passes → picks 전부 승인 (pipe table, full SHA)', () => {
  const f = fixture();
  const rows = okRows(f).map((r) => ({ ...r, sha: f.heads[r.pr].sha }));
  assertAuto(run(f, batchScreen(rows, { box: false })));
});

test('batch approval: table head differs from the PR head → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  rows[1].sha = '0000000';
  assertNeeds(run(f, batchScreen(rows)), /#102/);
});

test('batch approval: worktree HEAD moved past the PR head → NEEDS', () => {
  const f = fixture();
  git(f.heads[102].wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local');
  assertNeeds(run(f, batchScreen(okRows(f))), /#102/);
});

test('batch approval: PR branch has no worktree → NEEDS', () => {
  const f = fixture();
  git(f.repo, 'worktree', 'remove', '--force', f.heads[102].wt);
  git(f.repo, 'checkout', '-q', '--detach', f.heads[102].sha);
  assertNeeds(run(f, batchScreen(okRows(f))), /#102/);
});

test('batch approval: PR not MERGEABLE+CLEAN → NEEDS', () => {
  const f = fixture();
  writePr(f.root, 101, { mergeStateStatus: 'BLOCKED' });
  assertNeeds(run(f, batchScreen(okRows(f))), /#101/);
});

test('batch approval: worktree has uncommitted changes → NEEDS', () => {
  const f = fixture();
  writeFileSync(path.join(f.heads[101].wt, 'dirty.txt'), 'x');
  assertNeeds(run(f, batchScreen(okRows(f))), /#101/);
});

for (const [col, value] of [['preflight', 'conflict'], ['ci', 'failure'], ['critic', 'block']]) {
  test(`batch approval: table ${col}=${value} → NEEDS`, () => {
    const f = fixture();
    const rows = okRows(f);
    rows[0][col] = value;
    assertNeeds(run(f, batchScreen(rows)), /#101/);
  });
}

test('batch approval: PR whose issue is outside merge_issues → NEEDS', () => {
  const f = fixture();
  writePr(f.root, 102, { headRefName: 'feat/99-other' });
  assertNeeds(run(f, batchScreen(okRows(f))), /#102/);
});

test('batch approval: an issue of merge_issues missing from the table → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f).slice(0, 1))), /#66 의 PR 이 표에 없음/);
});

test('batch approval: row count differs from the question count → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { count: 3 })), /2행 ≠ 질문 3개/);
});

test('batch approval: no integration test report on screen → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { report: '' })), /사전 통합 테스트 보고 없음/);
});

for (const report of [
  '● 사전 통합 테스트: 3/4 통과, #66 실패',
  '● 사전 통합 테스트: 3/4 통과',
  '● 사전 통합 테스트: 3/4개 통과',
  '● 사전 통합 테스트: 3 / 4 통과',
  '● 사전 통합 테스트: 0/0 통과',
  '● 사전 통합 테스트: 4/4 통과, 1/2 통과',
  '● 사전 통합 테스트: 4/4 통과 (이전 head 기준), 새 head 는 아직 실행 전',
  '● 사전 통합 테스트: 1건 미통과',
  '● 사전 통합 테스트: 미실행 (preflight 통과)',
  '● 사전 통합 테스트: 오류 (timeout) — preflight 통과',
  '● 사전 통합 테스트: 일부 건너뜀 — 4/4 통과',
  '● 사전 통합 테스트: base-tree 누적 검증 4/4 통과',
  '● 이전 head 기준 사전 통합 테스트: 4/4 통과',
  '● #64 만 사전 통합 테스트: 2/2 통과',
]) {
  test(`batch approval: integration test not passed (${report}) → NEEDS`, () => {
    const f = fixture();
    assertNeeds(run(f, batchScreen(okRows(f), { report })), /N\/N 통과가 아님/);
  });
}

for (const extra of ['● 통합 테스트(누적 e2e): FAILED', '● 통합 테스트 생략(시간 초과)', '● 통합 테스트 #66 timeout']) {
  test(`batch approval: another integration test line blocks (${extra}) → NEEDS`, () => {
    const f = fixture();
    assertNeeds(run(f, batchScreen(okRows(f), { report: `${extra}\n● 사전 통합 테스트: 4/4 통과` })), /N\/N 통과가 아님/);
  });
}

test('batch approval: stale row above the table cannot stand in for an unparsable row → NEEDS', () => {
  const f = fixture();
  const stale = `| 1 | #102 | ${f.heads[102].sha.slice(0, 7)} | resolved | none | proceed |`;
  const screen = batchScreen([{ pr: 101, sha: f.heads[101].sha.slice(0, 7) }, { pr: 103, sha: '(pending)', critic: 'block' }]);
  assertNeeds(run(f, `${stale}\n${screen}`), /해석할 수 없는 행/);
});

for (const extra of ['● 누적 통합테스트 재실행: #66 실패', '● integration tests (cumulative): 1 failed']) {
  test(`batch approval: integration failure in another spelling blocks (${extra}) → NEEDS`, () => {
    const f = fixture();
    assertNeeds(run(f, batchScreen(okRows(f), { report: `● 사전 통합 테스트: 4/4 통과\n${extra}` })), /N\/N 통과가 아님/);
  });
}

for (const [name, edit] of [
  ['status cells merged by a space', (l) => l.replace(/│ success │ proceed │$/, '│ success proceed │  │')],
  ['text after the closing pipe', (l) => `${l} ← 보류: critic 재검토 필요`],
]) {
  test(`batch approval: ${name} → NEEDS`, () => {
    const f = fixture();
    const screen = batchScreen(okRows(f)).split('\n').map((l) => (l.includes('#101 │') ? edit(l) : l)).join('\n');
    assertNeeds(run(f, screen), /해석할 수 없는 행/);
  });
}

test('batch approval: a later re-printed table under another header blocks the earlier one → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  const reprint = `| 순서 | PR | head | preflight | CI | critic |\n| 2 | #102 | ${rows[1].sha} | resolved | none | block |`;
  const screen = batchScreen(rows).replace(' issue-merge 6단계', `critic 재검토 결과 #102 가 block\n${reprint}\n issue-merge 6단계`);
  assertNeeds(run(f, screen), /해석할 수 없는 행/);
});

test('batch approval: a borderless row after the table → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  const screen = batchScreen(rows).replace(' issue-merge 6단계', `2 │ #102 │ ${rows[1].sha} │ resolved │ none │ block\n issue-merge 6단계`);
  assertNeeds(run(f, screen), /해석할 수 없는 행/);
});

test('batch approval: the same PR listed twice → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  assertNeeds(run(f, batchScreen([...rows, rows[0]])), /#101 가 표에 두 번/);
});

test('batch approval: integration test mentioned only outside the pre-merge report → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { report: '● preflight 통과 · 통합 테스트는 merge 후 실행' })), /N\/N 통과가 아님/);
});

for (const report of ['● 사전 통합 테스트: 4/4개 통과', '  사전 통합 테스트 4 / 4 통과']) {
  test(`batch approval: integration test passed (${report}) → picks 전부 승인`, () => {
    const f = fixture();
    assertAuto(run(f, batchScreen(okRows(f), { report })));
  });
}

test('batch approval: cursor not on 전부 승인 → NEEDS', () => {
  const f = fixture();
  const screen = batchScreen(okRows(f)).replace('❯ 1. 전부 승인', '  1. 전부 승인').replace('  3. 중단', '❯ 3. 중단');
  const r = run(f, screen);
  assertNeeds(r, /^NEEDS merge-64-66 blocked$/);
});
