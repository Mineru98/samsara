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

function batchLines(rows, integration = '4/4') {
  return [
    ...rows.map((r) => `MERGE-BATCH pr=#${r.pr} head=${r.sha} preflight=${r.preflight ?? 'clean'} ci=${r.ci ?? 'success'} critic=${r.critic ?? 'proceed'}`),
    `MERGE-BATCH integration=${integration}`,
  ];
}

function batchScreen(rows, { count = rows.length, box = true, report = '● 사전 통합 테스트: 4/4 통과', batch = batchLines(rows), table = rows } = {}) {
  const line = (cells) => (box ? `│ ${cells.join(' │ ')} │` : `| ${cells.join(' | ')} |`);
  return [
    report,
    '',
    line(['순서', 'PR', 'head SHA', 'preflight', 'CI', 'critic']),
    box ? '├──────┼─────┼──────────┼───────────┼─────────┼─────────┤' : '| --- | --- | --- | --- | --- | --- |',
    ...table.map((r, i) => line([String(i + 1), `#${r.pr}`, r.sha, r.preflight ?? 'clean', r.ci ?? 'success', r.critic ?? 'proceed'])),
    '',
    ...batch,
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
  assertNeeds(run(f, batchScreen(okRows(f).slice(0, 1))), /#66 의 PR 이 MERGE-BATCH 에 없음/);
});

test('batch approval: no MERGE-BATCH line on screen → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { batch: [] })), /MERGE-BATCH\) 없음/);
});

test('batch approval: no integration line → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { batch: batchLines(okRows(f)).slice(0, -1) })), /integration=\) 0개/);
});

test('batch approval: two integration lines → NEEDS', () => {
  const f = fixture();
  const batch = [...batchLines(okRows(f)), 'MERGE-BATCH integration=1/2'];
  assertNeeds(run(f, batchScreen(okRows(f), { batch })), /integration=\) 2개/);
});

test('batch approval: only the integration line, no PR line → NEEDS', () => {
  const f = fixture();
  assertNeeds(run(f, batchScreen(okRows(f), { batch: ['MERGE-BATCH integration=4/4'] })), /PR 줄\(MERGE-BATCH pr=\) 없음/);
});

for (const integration of ['3/4', '0/0', '0/4']) {
  test(`batch approval: integration=${integration} → NEEDS`, () => {
    const f = fixture();
    assertNeeds(run(f, batchScreen(okRows(f), { batch: batchLines(okRows(f), integration) })), /N\/N 통과가 아님/);
  });
}

for (const [name, edit] of [
  ['integration with spaces', () => 'MERGE-BATCH integration=4 / 4'],
  ['integration with a unit', () => 'MERGE-BATCH integration=4/4개'],
  ['integration with a note', () => 'MERGE-BATCH integration=4/4 (이전 head 기준)'],
  ['text after a PR line', (l) => `${l} ← 보류: critic 재검토 필요`],
  ['two spaces between fields', (l) => l.replace(' ci=', '  ci=')],
  ['a missing field', (l) => l.replace(/ critic=\w+/, '')],
  ['an upper-case value', (l) => l.replace('critic=proceed', 'critic=PROCEED')],
  ['a 6-char head', (l) => l.replace(/head=(\w{6})\w*/, 'head=$1')],
  ['a line wrapped by the terminal', (l) => l.replace(' critic=', '\n  critic=')],
  ['MERGE-BATCH mentioned in prose', (l) => `${l}\n위 MERGE-BATCH 줄은 이전 head 기준입니다`],
]) {
  test(`batch approval: malformed MERGE-BATCH line (${name}) → NEEDS`, () => {
    const f = fixture();
    const batch = batchLines(okRows(f));
    const at = name.startsWith('integration') ? batch.length - 1 : 0;
    batch[at] = edit(batch[at]);
    assertNeeds(run(f, batchScreen(okRows(f), { batch })), /형식이 어긋난 승인 근거 줄/);
  });
}

test('batch approval: MERGE-BATCH, not the table, decides (table clean, line says critic=block) → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  const batch = batchLines([rows[0], { ...rows[1], critic: 'block' }]);
  assertNeeds(run(f, batchScreen(rows, { batch })), /#102 preflight=resolved CI=none critic=block/);
});

test('batch approval: MERGE-BATCH lines with bullet, indent and trailing spaces → picks 전부 승인', () => {
  const f = fixture();
  const batch = batchLines(okRows(f)).map((l, i) => (i === 0 ? `⏺ ${l}  ` : `  ${l}`));
  assertAuto(run(f, batchScreen(okRows(f), { batch })));
});

const LOW_250 = [
  ['failure text after the step-6 heading', (scr) => scr.replace('통합 테스트)입니다.', '통합 테스트)입니다. #66 integration test FAILED, 사전 통합 테스트 1 실패.')],
  ['a │ line right under the last row (box)', (scr) => scr.replace(/(#102 │[^\n]*\n)/, '$1주의 │ #102 critic block 재검토 필요\n')],
  ['a | line right under the last row (pipe)', (scr) => scr.replace(/(\| #102 \|[^\n]*\n)/, '$1#102 | critic: block (stale table)\n'), { box: false }],
  ['통합  테스트 with two spaces', (scr) => scr.replace('● 사전 통합 테스트: 4/4 통과', '● 사전 통합 테스트: 4/4 통과\n● 누적 통합  테스트: #66 실패')],
];
for (const [name, edit, opts] of LOW_250) {
  test(`batch approval: #250 low screen without MERGE-BATCH (${name}) → NEEDS`, () => {
    const f = fixture();
    const before = batchScreen(okRows(f), { ...opts, batch: [] });
    const screen = edit(before);
    assert.notEqual(screen, before);
    assertNeeds(run(f, screen), /MERGE-BATCH\) 없음/);
  });
}

test('batch approval: question merges more PRs than MERGE-BATCH lists → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  const table = [...rows, { pr: 103, sha: 'abcdef1', critic: 'block' }];
  assertNeeds(run(f, batchScreen(rows, { count: 3, table })), /PR 2줄 ≠ 질문 3개/);
});

test('batch approval: question count missing → NEEDS', () => {
  const f = fixture();
  const screen = batchScreen(okRows(f)).replace('head 로 2개를', 'head 로 모두');
  assertNeeds(run(f, screen), /질문\(head 로 N개\) 0개/);
});

const QUESTION = / issue-merge 6단계[^\n]*\n/;

test('batch approval: Claude Code question layout (rule, header chip, two-line question) → picks 전부 승인', () => {
  const f = fixture();
  const screen = batchScreen(okRows(f)).replace(QUESTION, '\n────────────────────\n ☐ 승인\n\n issue-merge 6단계(merge · 통합 테스트)\n 위 표의 head 로 2개를 순서대로 merge 할까요?\n');
  assertAuto(run(f, screen));
});

test('batch approval: re-asked question still shows the previous block and question → NEEDS', () => {
  const f = fixture();
  const first = batchScreen(okRows(f)).replace('❯ 1. 전부 승인', '  1. 전부 승인');
  const again = batchScreen(okRows(f), { batch: [] }).split('\n').slice(-6).join('\n');
  assertNeeds(run(f, `${first}\n⏺ User answered: 2. 일부만 승인\n⏺ #102 를 다시 확인했습니다.\n${again}`), /질문\(head 로 N개\) 2개/);
});

test('batch approval: re-asked question with the previous question scrolled off, previous block left → NEEDS', () => {
  const f = fixture();
  const screen = batchScreen(okRows(f)).replace(QUESTION, (q) => `\n⏺ #102 를 다시 확인했습니다.\n${q}`);
  assertNeeds(run(f, screen), /블록 밖의 승인 근거 줄/);
});

for (const [name, gap] of [
  ['prose naming the step', '⏺ #102 를 다시 확인했고 issue-merge 6단계 질문을 다시 띄웁니다.'],
  ['✔/☐ lines without the question rule', '  ✔ #102 재확인 완료, 이전 표대로 진행\n  ☐ 사용자 재승인'],
  ['a rule and chip under prose', '⏺ #102 를 다시 확인했습니다.\n────────────────────\n ☐ 승인'],
]) {
  test(`batch approval: previous block left, ${name} before the re-asked question → NEEDS`, () => {
    const f = fixture();
    const screen = batchScreen(okRows(f)).replace(QUESTION, (q) => `\n${gap}\n${q}`);
    assertNeeds(run(f, screen), /블록 밖의 승인 근거 줄/);
  });
}

for (const [name, before] of [['block only below the question', false], ['an extra line below the question', true]]) {
  test(`batch approval: MERGE-BATCH ${name} → NEEDS`, () => {
    const f = fixture();
    const batch = batchLines(okRows(f));
    const screen = batchScreen(okRows(f), { batch: before ? batch : [] });
    assertNeeds(run(f, `${screen}\n${before ? batch[0] : batch.join('\n')}`), /블록 밖의 승인 근거 줄/);
  });
}

test('batch approval: the same PR listed twice → NEEDS', () => {
  const f = fixture();
  const rows = okRows(f);
  assertNeeds(run(f, batchScreen([...rows, rows[0]])), /#101 가 MERGE-BATCH 에 두 번/);
});

test('batch approval: cursor not on 전부 승인 → NEEDS', () => {
  const f = fixture();
  const screen = batchScreen(okRows(f)).replace('❯ 1. 전부 승인', '  1. 전부 승인').replace('  3. 중단', '❯ 3. 중단');
  const r = run(f, screen);
  assertNeeds(r, /^NEEDS merge-64-66 blocked$/);
});
