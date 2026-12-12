import '../../../tests/isolate-git-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReviewRunner, finishFallback } from './review-runner.mjs';

for (const host of ['claude', 'codex', 'agy']) test(`${host} uses independent review without launching a tab or host`, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-no-tab-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'repo');
  await mkdir(workspace);
  const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
  git('init', '-q');
  await writeFile(path.join(workspace, 'file.js'), 'content');
  git('add', 'file.js');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  const targetSha = git('rev-parse', 'HEAD');
  const marker = path.join(root, 'called');
  const mock = path.join(root, 'herdr');
  await writeFile(mock, `#!/bin/sh\nprintf called > '${marker}'\nprintf '{"server":{"running":true,"compatible":true,"endpoint_compatible":true}}'\n`, { mode: 0o755 });
  const request = { issue: 7, runId: host, targetSha, host, workspaceId: 'w', workspacePath: workspace,
    resultPath: path.join(root, 'result'), input: { targetSha, preview: { to: targetSha, reviewable_count: 1, reviewable_files: [{ path: 'file.js' }] } } };
  let launched = false;
  const outcome = await createReviewRunner({ herdr: mock, secureStarter: async () => { launched = true; return { state: 'started' }; } })(request);
  assert.equal(outcome.state, 'fallback');
  assert.equal(launched, false);
  await assert.rejects(access(marker), { code: 'ENOENT' });
  await writeFile(request.resultPath, JSON.stringify({ runId: host, targetSha, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['file.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, outcome.token, { agentExited: true })).state, 'completed');
});
