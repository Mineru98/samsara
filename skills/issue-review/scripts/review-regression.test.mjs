import '../../../tests/isolate-git-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReviewRunner, finishFallback } from './review-runner.mjs';

const script = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'review-regression-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work');
  await mkdir(work);
  const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(work, 'a.js'), 'first\n');
  git('add', 'a.js');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  git('checkout', '-qb', 'topic');
  await writeFile(path.join(work, 'a.js'), 'second\n');
  git('add', 'a.js');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
  const sha = git('rev-parse', 'HEAD');
  return { dir, work, sha, git };
}

const skipped = { total_files: 1, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'a.js', reason: 'skipped' }] };

test('fallback with every reviewable file skipped reaches recording', async (t) => {
  const f = await fixture(t);
  const request = { issue: 7, runId: 'all-skipped', targetSha: f.sha, host: 'agy', workspaceId: 'test', workspacePath: f.work,
    resultPath: path.join(f.dir, 'result'), input: { targetSha: f.sha, preview: { to: f.sha, reviewable_count: 1, reviewable_files: [{ path: 'a.js' }] } } };
  const result = await createReviewRunner()(request);
  assert.equal(result.state, 'fallback');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: f.sha, coverage: skipped, findings: [] }));
  assert.equal((await finishFallback(request, result.token, { agentExited: true })).state, 'completed');
});

for (const host of ['agy', 'claude', 'codex']) test(`${host} all-skipped run replaces a previous passing review with incomplete evidence`, async (t) => {
  const f = await fixture(t);
  const call = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: f.work, encoding: 'utf8', env: { ...process.env, HOME: f.dir, CODEX_HOME: path.join(f.dir, 'codex') } });
  const input = path.join(f.dir, 'old.json');
  await writeFile(input, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }));
  assert.equal(call('record', '--issue', '7', '--target', f.sha, '--input', input, '--base', 'main').status, 0);
  assert.match(call('check', '--issue', '7', '--base', 'main').stdout, /REVIEW_STATE=reviewed/);
  const preview = { to: f.sha, merge_base: f.git('merge-base', 'main', 'HEAD'), reviewable_count: 1, reviewable_files: [{ path: 'a.js' }] };
  const previewFile = path.join(f.dir, 'preview.json');
  await writeFile(previewFile, JSON.stringify(preview));
  const request = { issue: 7, runId: `all-skipped-${host}`, targetSha: f.sha, host, workspaceId: 'test', workspacePath: f.work,
    resultPath: path.join(f.dir, 'result'), input: { targetSha: f.sha, preview } };
  const result = await createReviewRunner({ herdr: path.join(f.dir, 'missing-herdr') })(request);
  assert.equal(result.state, 'fallback');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: f.sha, coverage: skipped, findings: [] }));
  assert.equal((await finishFallback(request, result.token)).state, 'hold');
  assert.equal((await finishFallback(request, 'wrong-token', { agentExited: true })).state, 'hold');
  assert.equal((await finishFallback(request, result.token, { agentExited: true })).state, 'completed');
  const args = ['record', '--issue', '7', '--target', f.sha, '--input', request.resultPath, '--base', 'main', '--run-id', request.runId, '--preview', previewFile, '--token'];
  assert.notEqual(call(...args, 'wrong-token').status, 0);
  const recorded = call(...args, result.token);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.match(recorded.stdout, /STATUS=incomplete/);
  const review = JSON.parse(await readFile(path.join(f.work, '.issue/7/evidence/review.json'), 'utf8'));
  assert.equal(review.status, 'incomplete');
  assert.equal(review.coverage.reviewed_files, 0);
  const checked = call('check', '--issue', '7', '--base', 'main');
  assert.equal(checked.status, 3);
  assert.match(checked.stdout, /REVIEW_STATE=incomplete/);
});

test('record and check do not treat all-skipped coverage as a passed review', async (t) => {
  const f = await fixture(t);
  const input = path.join(f.dir, 'input.json');
  await writeFile(input, JSON.stringify({ coverage: skipped, findings: [] }));
  const call = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: f.work, encoding: 'utf8' });
  const recorded = call('record', '--issue', '7', '--target', f.sha, '--input', input, '--base', 'main');
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.match(recorded.stdout, /STATUS=incomplete/);
  const checked = call('check', '--issue', '7', '--base', 'main');
  assert.doesNotMatch(checked.stdout, /REVIEW_STATE=reviewed/);
  assert.notEqual(checked.status, 0);
});
