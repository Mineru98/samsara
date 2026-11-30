import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #260. 브랜치 이름에서 이슈 번호를 읽는 곳은 셋이다.
 * guard(무확인 커밋), inferIssue(issue-* 공통), merge-candidates.py(herdr-orch 병합 후보).
 * 셋이 다른 판정을 내면 guard 가 통과시킨 브랜치를 merge 쪽은 번호 없음으로 본다.
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COPIES = ['create', 'end', 'merge', 'start'];
const MERGE_CANDIDATES = path.join(repo, 'skills', 'herdr-orch', 'scripts', 'merge-candidates.py');
const ISSUE_START = path.join(repo, 'skills', 'issue-start', 'scripts', 'issue-start.mjs');

const SAMPLES = {
  'worktree-cc-20260726-044434': null,
  'worktree-cc-20260726-044434-14199': null,
  'feat/123-x': '123',
  'fix/12_y': '12',
  'chore/7': '7',
  'fix/260-issue-260': '260',
  'feat/no-number': null,
  'feat/\u0661\u0662\u0663-x': null,
};

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}

function mergeCandidatesIssueNo(branches) {
  const script = [
    'import ast, json, re, sys',
    'src = open(sys.argv[1], encoding="utf-8").read()',
    'fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == "issue_no")',
    'ns = {"re": re}',
    'exec(compile(ast.Module(body=[fn], type_ignores=[]), sys.argv[1], "exec"), ns)',
    'print(json.dumps([ns["issue_no"](b) for b in json.loads(sys.argv[2])]))',
  ].join('\n');
  const r = run('python3', ['-I', '-c', script, MERGE_CANDIDATES, JSON.stringify(branches)]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).map((n) => (n === null ? null : String(n)));
}

function guardHasIssueNumber(t, branches) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-number-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main');
  const git = (args, cwd = main) => {
    const r = run('git', args, cwd);
    assert.equal(r.status, 0, r.stderr);
  };
  git(['init', '-q', '-b', 'main', main], root);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return branches.map((branch, i) => {
    const wt = path.join(root, `wt-${i}`);
    git(['worktree', 'add', '-q', '-b', branch, wt]);
    const r = run(process.execPath, [ISSUE_START, 'guard', '--base', 'main'], wt);
    return JSON.parse(r.stdout).checks.branchHasIssueNumber;
  });
}

test('세 판정기가 표본 브랜치마다 같은 이슈 번호를 낸다', async (t) => {
  const branches = Object.keys(SAMPLES);
  const expected = Object.values(SAMPLES);

  for (const copy of COPIES) {
    const { inferIssue } = await import(pathToFileURL(
      path.join(repo, 'skills', `issue-${copy}`, 'scripts', 'issue-common.mjs'),
    ).href);
    assert.deepEqual(branches.map(inferIssue), expected, `inferIssue (issue-${copy})`);
  }
  assert.deepEqual(mergeCandidatesIssueNo(branches), expected, 'merge-candidates.py issue_no');
  assert.deepEqual(guardHasIssueNumber(t, branches), expected.map((n) => n !== null), 'guard branchHasIssueNumber');
});
