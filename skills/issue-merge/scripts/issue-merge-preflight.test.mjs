import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #214. preflight 보고가 확정 충돌(confirmed)과 겹침·추정(potential), 분석하지 않은 단계(unknown)를
 * 구분하는지 임시 저장소로 확인한다. T22·T23·T24 는 설계 문서의 테스트 번호다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');

function sh(cwd, cmd, ...args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function branchWith(root, branch, files) {
  sh(root, 'git', 'checkout', '-q', '-b', branch, 'main');
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text);
  sh(root, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', branch);
}

function preflight(root, ...args) {
  const r = spawnSync('node', [SCRIPT, 'preflight', ...args], { cwd: root, encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

const LINES = 'a\nb\nc\nd\ne\nf\ng\nh\n';

function setup() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-preflight-'));
  const origin = path.join(tmp, 'origin.git');
  const root = path.join(tmp, 'repo');
  sh(tmp, 'git', 'init', '-q', '--bare', '-b', 'main', origin);
  sh(tmp, 'git', 'clone', '-q', origin, root);
  sh(root, 'git', 'checkout', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'shared.js'), LINES);
  writeFileSync(path.join(root, 'text.js'), 'x = 1\n');
  writeFileSync(path.join(root, 'solo.js'), 'only\n');
  sh(root, 'git', 'add', '-A');
  sh(root, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  sh(root, 'git', 'push', '-q', '-u', 'origin', 'main');
  sh(root, 'git', 'remote', 'set-head', 'origin', 'main');

  branchWith(root, 'feat/1-left', { 'text.js': 'x = 2\n', 'shared.js': LINES.replace('a\n', 'A\n') });
  branchWith(root, 'feat/2-right', { 'text.js': 'x = 3\n' });
  branchWith(root, 'feat/3-overlap', { 'shared.js': LINES.replace('h\n', 'H\n') });
  branchWith(root, 'feat/4-solo', { 'solo.js': 'only 2\n' });
  sh(root, 'git', 'checkout', '-q', 'main');
  return { root, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

const at = (out, level, file) => out.report.findings.filter((f) => f.level === level && f.path === file);

function assertInvariants(out) {
  for (const f of out.report.findings) {
    if (f.classification === 'confirmed') assert.ok(['git', 'check'].includes(f.source), `추정은 confirmed 가 될 수 없다: ${JSON.stringify(f)}`);
  }
  assert.deepEqual(at(out, 'semantic', null).map((f) => f.classification), ['unknown'], 'preflight 는 의미 분석을 하지 않는다');
  assert.notEqual(out.report.classification, 'none-detected', 'merge 가 깨끗해도 의미 충돌 없음으로 보지 않는다');
}

test('T22 실제 텍스트 충돌은 confirmed 로 보고된다', (t) => {
  const { root, cleanup } = setup();
  t.after(cleanup);
  const out = preflight(root, '--branch', 'feat/2-right', '--onto', 'feat/1-left');

  assert.equal(out.clean, false);
  assert.deepEqual(at(out, 'git-conflict', 'text.js').map((f) => f.classification), ['confirmed']);
  assert.equal(out.report.classification, 'confirmed');
  assert.ok(out.report.overlappingFiles.includes('text.js'));
  assertInvariants(out);

  const analyst = readFileSync(path.join(path.dirname(SCRIPT), '..', '..', '..', 'agents', 'shikamaru-merge-analyst.md'), 'utf8');
  const shape = JSON.parse(analyst.split('# 출력 형식')[1].match(/```json\n([\s\S]*?)```/)[1]).conflictReport.findings[0];
  for (const f of out.report.findings) assert.deepEqual(Object.keys(f), Object.keys(shape), '에이전트가 그대로 옮길 수 있는 항목 모양');
});

test('T23 같은 파일을 건드렸지만 merge 가 깨끗하면 confirmed 가 아니다', (t) => {
  const { root, cleanup } = setup();
  t.after(cleanup);
  const out = preflight(root, '--branch', 'feat/3-overlap', '--onto', 'feat/1-left');

  assert.equal(out.clean, true);
  assert.deepEqual(out.report.overlappingFiles, ['shared.js']);
  const shared = out.report.findings.filter((f) => f.path === 'shared.js');
  assert.ok(shared.length > 0, '겹친 파일은 보고에 남는다');
  for (const f of shared) assert.deepEqual([f.level, f.classification, f.source], ['file-overlap', 'potential', 'git']);
  assert.equal(out.report.classification, 'potential');
  assert.ok(out.report.findings.every((f) => f.classification !== 'confirmed'));
  assertInvariants(out);
});

test('T24 누적 시뮬레이션에서만 나는 충돌이 보고에 반영된다', (t) => {
  const { root, cleanup } = setup();
  t.after(cleanup);
  const alone = preflight(root, '--branch', 'feat/2-right');
  assert.equal(alone.report.cumulative, false);
  assert.ok(alone.report.findings.every((f) => f.classification !== 'confirmed'), '단독으로는 깨끗하다');

  const first = preflight(root, '--branch', 'feat/1-left');
  assert.ok(first.commit, '깨끗한 회차는 다음 회차가 이을 commit 을 낸다');
  const stacked = preflight(root, '--branch', 'feat/2-right', '--onto', first.commit);

  assert.equal(stacked.report.cumulative, true);
  assert.equal(stacked.report.ontoSha, first.commit);
  assert.deepEqual(at(stacked, 'git-conflict', 'text.js').map((f) => f.classification), ['confirmed']);
  assert.match(at(stacked, 'git-conflict', 'text.js')[0].supportingEvidence.join(' '), /누적/);
  assertInvariants(stacked);
});

test('충돌·겹침이 없어도 분석하지 않은 의미·검증 단계는 unknown 이다', (t) => {
  const { root, cleanup } = setup();
  t.after(cleanup);
  const out = preflight(root, '--branch', 'feat/4-solo');

  assert.equal(out.clean, true);
  assert.deepEqual(at(out, 'git-conflict', null).map((f) => f.classification), ['none-detected']);
  assert.deepEqual(at(out, 'file-overlap', null).map((f) => f.classification), ['none-detected']);
  assert.deepEqual(at(out, 'verification', null).map((f) => f.classification), ['unknown']);
  assert.equal(out.report.classification, 'unknown');
  assertInvariants(out);
});

test('두 브랜치를 비교하지 못하면 Git 충돌 단계는 none-detected 가 아니라 unknown 이다', (t) => {
  const { root, cleanup } = setup();
  t.after(cleanup);
  sh(root, 'git', 'checkout', '-q', '--orphan', 'feat/5-orphan');
  writeFileSync(path.join(root, 'text.js'), 'x = 9\n');
  sh(root, 'git', 'add', '-A');
  sh(root, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'orphan');
  sh(root, 'git', 'checkout', '-q', 'main');
  const r = spawnSync('node', [SCRIPT, 'preflight', '--branch', 'feat/5-orphan'], { cwd: root, encoding: 'utf8' });
  const out = JSON.parse(r.stdout);

  assert.equal(r.status, 1);
  assert.equal(out.clean, false);
  assert.equal(out.via, 'worktree');
  assert.deepEqual(at(out, 'git-conflict', null).map((f) => f.classification), ['unknown']);
  assert.deepEqual(at(out, 'file-overlap', null).map((f) => f.classification), ['unknown']);
  assert.match(at(out, 'git-conflict', null)[0].supportingEvidence.join(' '), /시험 워크트리/);
  assert.ok(out.report.findings.every((f) => f.classification !== 'none-detected'));
  assertInvariants(out);
});
