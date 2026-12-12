import '../../../tests/isolate-git-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { access, chmod, mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createReviewRunner, finishFallback as finish, validFindingLocations } from './review-runner.mjs';

const finishFallback = (request, token) => finish(request, token, { agentExited: true });
const execFile = promisify(execFileCallback);
const moduleUrl = new URL('./review-runner.mjs', import.meta.url).href;

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'source');
  await mkdir(workspace);
  await execFile('git', ['init', '-q', workspace]);
  await execFile('git', ['-C', workspace, 'config', 'user.name', 'Test']);
  await execFile('git', ['-C', workspace, 'config', 'user.email', 'test@example.invalid']);
  await writeFile(path.join(workspace, 'source.js'), 'original');
  await execFile('git', ['-C', workspace, 'add', 'source.js']);
  await execFile('git', ['-C', workspace, 'commit', '-qm', 'initial']);
  const targetSha = (await execFile('git', ['-C', workspace, 'rev-parse', 'HEAD'])).stdout.trim();
  const log = path.join(root, 'calls');
  const binary = path.join(root, 'herdr');
  await writeFile(binary, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+'\\n');\n`, { mode: 0o755 });
  const request = { issue: 7, runId: 'run-1', targetSha, input: { targetSha, preview: { to: targetSha, reviewable_count: 1, reviewable_files: [{ path: 'source.js' }] }, files: ['source.js'] },
    resultPath: path.join(root, 'result.json'), workspacePath: workspace, workspaceId: 'w1', host: 'claude' };
  const calls = async () => { try { return (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
  return { root, binary, request, calls };
}

test('fallback excludes a second parent until the owner finishes', async (t) => {
  const f = await fixture(t);
  const run = createReviewRunner({ herdr: f.binary });
  const script = `import {createReviewRunner} from ${JSON.stringify(moduleUrl)}; const [binary, request] = process.argv.slice(1); console.log(JSON.stringify(await createReviewRunner({herdr: binary})(JSON.parse(request))));`;
  const outcomes = await Promise.all(['run-1', 'run-2'].map(async (runId) => {
    const { stdout } = await execFile(process.execPath, ['--input-type=module', '-e', script, f.binary, JSON.stringify({ ...f.request, runId })]);
    return JSON.parse(stdout);
  }));
  assert.deepEqual(outcomes.map((result) => result.state).sort(), ['fallback', 'hold']);
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
  const ownerIndex = outcomes.findIndex((result) => result.state === 'fallback');
  const request = { ...f.request, runId: ownerIndex === 0 ? 'run-1' : 'run-2' };
  assert.equal((await finishFallback(request, 'wrong')).state, 'hold');
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, outcomes[ownerIndex].token)).state, 'completed');
  assert.equal((await run({ ...f.request, runId: 'run-3' })).reason, 'launch_conflict');
});

test('only the owner can release a finished fallback with missing or malformed output', async (t) => {
  for (const output of [null, '{broken', JSON.stringify({ findings: [] })]) {
    const f = await fixture(t);
    const request = { ...f.request, host: 'agy' };
    const run = createReviewRunner();
    const owner = await run(request);
    if (output !== null) await writeFile(request.resultPath, output);
    assert.equal((await finishFallback(request, 'wrong')).state, 'hold');
    assert.equal((await finishFallback({ ...request, runId: 'other' }, owner.token)).state, 'hold');
    assert.equal((await run({ ...request, runId: 'next' })).reason, 'launch_conflict');
    assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'fallback_result_invalid' });
    assert.equal((await run({ ...request, runId: 'next', resultPath: path.join(f.root, 'next.json') })).state, 'fallback');
  }
});

test('agy uses the same exclusive fallback without querying Herdr', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const run = createReviewRunner({ herdr: f.binary });
  const outcome = await run(request);
  assert.equal(outcome.state, 'fallback');
  assert.equal(outcome.reason, 'independent_review');
  assert.equal((await run({ ...request, runId: 'other' })).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, outcome.token)).state, 'completed');
  assert.deepEqual(await f.calls(), []);
});

test('CLI preserves the fallback claim until finish-fallback succeeds', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const requestPath = path.join(f.root, 'request.json');
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  await writeFile(requestPath, JSON.stringify(request));
  const start = JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout);
  assert.equal(start.state, 'fallback');
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'launch_conflict');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  const finish = JSON.parse((await execFile(process.execPath, [cli, 'finish-fallback', requestPath, start.token, '--agent-exited'])).stdout);
  assert.deepEqual(finish, { state: 'completed', resultPath: request.resultPath, token: start.token });
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'launch_conflict');
});

test('CLI reports failed results with exit zero and releases the finished reservation', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const requestPath = path.join(f.root, 'request.json');
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  await writeFile(requestPath, JSON.stringify(request));
  const start = JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout);
  const blocked = await execFile(process.execPath, [cli, requestPath]);
  assert.deepEqual(JSON.parse(blocked.stdout), { state: 'hold', reason: 'launch_conflict' });
  const finish = await execFile(process.execPath, [cli, 'finish-fallback', requestPath, start.token, '--agent-exited']);
  assert.deepEqual(JSON.parse(finish.stdout), { state: 'failed', reason: 'fallback_result_invalid' });
  assert.equal(JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout).reason, 'result_exists');
});

test('fallback rejects source changes during review and accepts evidence-only commits', async (t) => {
  for (const change of ['dirty', 'code-commit', 'evidence-commit']) {
    const f = await fixture(t);
    const request = { ...f.request, host: 'agy' };
    const run = createReviewRunner();
    const outcome = await run(request);
    assert.equal(outcome.state, 'fallback');
    if (change === 'evidence-commit') {
      await mkdir(path.join(request.workspacePath, '.issue', 'evidence'), { recursive: true });
      await writeFile(path.join(request.workspacePath, '.issue', 'evidence', 'note'), 'evidence');
      await execFile('git', ['-C', request.workspacePath, 'add', '.issue/evidence/note']);
      await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'evidence']);
    } else {
      await writeFile(path.join(request.workspacePath, 'source.js'), 'changed');
      if (change === 'code-commit') {
        await execFile('git', ['-C', request.workspacePath, 'add', 'source.js']);
        await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'change code']);
      }
    }
    await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
      coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
    const result = await finishFallback(request, outcome.token);
    assert.equal(result.state, change === 'evidence-commit' ? 'completed' : 'failed', change);
    if (change !== 'evidence-commit') {
      assert.equal(result.reason, 'target_mismatch');
      if (change === 'dirty') {
        await execFile('git', ['-C', request.workspacePath, 'add', 'source.js']);
        await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'change code']);
      }
      const targetSha = (await execFile('git', ['-C', request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
      const next = structuredClone(request);
      next.runId = 'run-2';
      next.targetSha = targetSha;
      next.input.targetSha = targetSha;
      next.input.preview.to = targetSha;
      next.resultPath = path.join(f.root, 'next.json');
      assert.equal((await run(next)).state, 'fallback');
    }
  }
});

for (const route of ['fallback']) {
  test(`${route} reviewers reject unrecordable findings and accept all record severities`, { skip: process.platform !== 'linux' }, async (t) => {
    const f = await fixture(t);
    await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
    f.request.input.preview.merge_base = f.request.targetSha;
    const previewPath = path.join(f.root, 'preview.json');
    await writeFile(previewPath, JSON.stringify(f.request.input.preview));
    const record = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
    const good = { path: 'source.js', severity: 'low', content: 'problem', start_line: 1, end_line: 1, category: 'bug' };
    const findings = [
      [{ ...good, severity: 'urgent' }],
      [{ ...good, content: '  ' }],
      [{ ...good, path: {} }],
      ...[
        { start_line: undefined }, { end_line: undefined }, { category: undefined },
        { start_line: 0 }, { start_line: -1 }, { start_line: 1.5 }, { start_line: '1' },
        { start_line: Number.MAX_SAFE_INTEGER + 1 }, { end_line: 0 }, { end_line: 1.5 },
        { start_line: 3, end_line: 2 }, { category: '' }, { category: 'BUG' }, { category: 'unknown' },
      ].map((change) => [{ ...good, ...change }]),
      ['bug', 'security', 'performance', 'maintainability', 'test', 'style', 'documentation', 'other']
        .map((category, index) => ({ ...good, category, severity: ['critical', 'high', 'medium', 'low'][index % 4] })),
    ];
    for (const [index, items] of findings.entries()) {
      const request = structuredClone(f.request);
      request.runId = `run-${index}`;
      request.resultPath = path.join(f.root, `result-${index}.json`);
      const body = { runId: request.runId, targetSha: request.targetSha,
        coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: items };
      let outcome;
      request.host = 'agy';
      const start = await createReviewRunner()(request);
      assert.equal(start.state, 'fallback');
      await writeFile(request.resultPath, JSON.stringify(body));
      outcome = await finishFallback(request, start.token);
      const valid = index === findings.length - 1;
      assert.equal(outcome.state, valid ? 'completed' : 'failed', `${route} ${index} ${JSON.stringify(outcome)}`);
      const args = [record, 'record', '--issue', '7', '--target', request.targetSha, '--input', request.resultPath,
        '--run-id', request.runId, '--preview', previewPath, ...(valid ? ['--token', outcome.token] : []), '--base', 'base'];
      if (valid) {
        await execFile(process.execPath, args, { cwd: request.workspacePath });
        const saved = JSON.parse(await readFile(path.join(request.workspacePath, '.issue/7/evidence/review.json'), 'utf8'));
        assert.deepEqual(saved.findings, items);
      } else {
        await assert.rejects(execFile(process.execPath, args, { cwd: request.workspacePath }), { code: 2 });
      }
    }
  });
}

test('finish-fallback CLI reports the first invalid location and releases the reservation', async (t) => {
  const good = { path: 'source.js', start_line: 1, end_line: 1, category: 'bug', severity: 'low', content: 'problem' };
  for (const [change, reason] of [
    [{ start_line: 2 }, 'reversed_line_range'], [{ end_line: 2 }, 'line_out_of_range'], [{ path: 'missing.js' }, 'missing_file'],
  ]) {
    const { request, root } = await fixture(t);
    request.input.preview.merge_base = request.targetSha;
    const requestPath = path.join(root, 'request.json');
    await writeFile(requestPath, JSON.stringify(request));
    const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
    const owner = JSON.parse((await execFile(process.execPath, [cli, requestPath])).stdout);
    assert.equal(owner.state, 'fallback');
    await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
      coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] },
      findings: [good, { ...good, ...change }, { ...good, start_line: 2 }, { ...good, severity: 'urgent' }] }));
    const { stdout } = await execFile(process.execPath, [cli, 'finish-fallback', requestPath, owner.token, '--agent-exited']);
    assert.deepEqual(JSON.parse(stdout), { state: 'failed', reason: 'fallback_result_invalid', findingNumber: 2, locationReason: reason });
    await assert.rejects(access(path.join(request.workspacePath, '.issue/review-runner/active')), { code: 'ENOENT' });
  }
});

test('finding locations prefer the target line count when both commits contain the path', async (t) => {
  const { request } = await fixture(t);
  const workspace = request.workspacePath;
  const git = (...args) => execFile('git', ['-C', workspace, ...args]);
  await writeFile(path.join(workspace, 'source.js'), 'one\ntwo\nthree\n');
  await git('commit', '-qam', 'grow file');
  const longer = (await git('rev-parse', 'HEAD')).stdout.trim();
  const findings = [{ path: 'source.js', start_line: 3, end_line: 3 }];
  assert.deepEqual(await validFindingLocations(findings, { workspace, head: longer, base: request.targetSha }), { ok: true });
  await writeFile(path.join(workspace, 'source.js'), 'one\n');
  await git('commit', '-qam', 'shorten file');
  const head = (await git('rev-parse', 'HEAD')).stdout.trim();
  assert.deepEqual(await validFindingLocations(findings, { workspace, head, base: longer }),
    { ok: false, index: 0, reason: 'line_out_of_range' });
});

test('finding locations distinguish absent and unsupported files at the failing index', async (t) => {
  const { request } = await fixture(t);
  const workspace = request.workspacePath;
  await symlink('source.js', path.join(workspace, 'link'));
  await writeFile(path.join(workspace, 'binary'), Buffer.from([0]));
  await writeFile(path.join(workspace, 'large'), Buffer.alloc(1024 * 1024 + 1, 'a'));
  await writeFile(path.join(workspace, 'invalid'), Buffer.from([0xff]));
  await execFile('git', ['-C', workspace, 'add', '.']);
  await execFile('git', ['-C', workspace, 'commit', '-qm', 'unsupported files']);
  const head = (await execFile('git', ['-C', workspace, 'rev-parse', 'HEAD'])).stdout.trim();
  const good = { path: 'source.js', start_line: 1, end_line: 1 };
  for (const [file, reason] of [['../absent', 'invalid_path'], ['absent', 'missing_file'], ['link', 'not_regular_file'], ['binary', 'binary_file'],
    ['large', 'file_too_large'], ['invalid', 'invalid_utf8']]) {
    assert.deepEqual(await validFindingLocations([good, { ...good, path: file }], { workspace, head, base: request.targetSha }),
      { ok: false, index: 1, reason }, file);
  }
});

test('record names the failing finding and fallback reports a Git failure without blaming the result', async (t) => {
  const { request, root } = await fixture(t);
  const cwd = request.workspacePath;
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const owner = await createReviewRunner()(request);
  assert.equal(owner.state, 'fallback');
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  const record = () => execFile(process.execPath, [cli, 'record', '--base', request.targetSha, '--issue', '7',
    '--target', request.targetSha, '--input', request.resultPath, '--run-id', request.runId, '--preview', preview, '--token', owner.token], { cwd });
  const good = { path: 'source.js', start_line: 1, end_line: 1, severity: 'low', category: 'bug', content: 'problem' };
  const save = (findings) => writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings }));
  await save([good, { ...good, start_line: 2 }, { ...good, category: 'unknown' }]);
  await assert.rejects(record(), { code: 2, stderr: /^(?![\s\S]*category).*finding #2.*source\.js.*end_line.*start_line/u });
  for (const later of [{ start_line: 2 }, { content: ' ' }, { path: null }, { severity: 'urgent' }]) {
    await save([{ ...good, end_line: 3 }, { ...good, ...later }]);
    await assert.rejects(record(), { code: 2, stderr: /finding #1.*source\.js.*1-3.*줄 범위/ });
  }
  await save([good, { ...good, end_line: 2 }]);
  await assert.rejects(record(), { code: 2, stderr: /finding #2.*source\.js.*1-2.*줄 범위/ });
  await save([good]);
  const oid = (await execFile('git', ['rev-parse', 'HEAD:source.js'], { cwd })).stdout.trim();
  const blob = path.join(cwd, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
  const unavailable = path.join(root, 'unavailable-blob');
  await rename(blob, unavailable);
  await assert.rejects(record(), { code: 3, stdout: 'REVIEW_RECORD_ERROR=git_lookup_failed\n', stderr: /finding #1.*source\.js.*Git 조회 실패/ });
  assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'git_lookup_failed' });
  await assert.rejects(access(path.join(cwd, '.issue/review-runner/active')), { code: 'ENOENT' });
});

test('finding locations distinguish Git timeout from a missing path', async (t) => {
  const { root, request } = await fixture(t);
  await writeFile(path.join(root, 'git'), `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const probe = `import { validFindingLocations } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(await validFindingLocations([{ path: 'source.js', start_line: 1, end_line: 1 }],
      { workspace: '.', head: 'HEAD', base: 'HEAD' }, 100)));`;
  const { stdout } = await execFile(process.execPath, ['--input-type=module', '-e', probe], { cwd: request.workspacePath,
    env: { ...process.env, PATH: [root, process.env.PATH].join(path.delimiter) } });
  assert.deepEqual(JSON.parse(stdout), { ok: false, index: 0, reason: 'git_timeout' });
});

test('different target, preview, or uncommitted source cannot start a review', async (t) => {
  for (const change of ['target', 'preview', 'dirty']) {
    const f = await fixture(t);
    const request = structuredClone(f.request);
    if (change === 'target') request.targetSha = 'a'.repeat(40);
    if (change === 'preview') request.input.preview.to = 'a'.repeat(40);
    if (change === 'dirty') await writeFile(path.join(request.workspacePath, 'source.js'), 'modified');
    const result = await createReviewRunner()(request);
    assert.equal(result.state, 'hold', change);
    assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  }
});

test('ownership continues through record and stale owners cannot overwrite later evidence', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const run = createReviewRunner();
  const owner = await run(request);
  assert.equal(owner.state, 'fallback');
  assert.equal((await stat(request.resultPath)).mode & 0o777, 0o600);
  assert.deepEqual(await finish(request, owner.token), { state: 'hold', reason: 'agent_exit_unconfirmed' });
  assert.equal((await run({ ...request, runId: 'run-2', resultPath: path.join(f.root, 'next.json') })).reason, 'launch_conflict');
  const body = (r, content) => JSON.stringify({ runId: r.runId, targetSha: r.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] },
    findings: [{ path: 'source.js', severity: 'low', content, start_line: 1, end_line: 1, category: 'bug' }] });
  await writeFile(request.resultPath, body(request, 'first'));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  const next = { ...request, runId: 'run-2', resultPath: path.join(f.root, 'next.json') };
  const nextPath = path.join(f.root, 'next-request.json');
  await writeFile(nextPath, JSON.stringify(next));
  const runnerCli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  assert.equal(JSON.parse((await execFile(process.execPath, [runnerCli, nextPath])).stdout).reason, 'launch_conflict');
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  const args = (r, token) => [cli, 'record', '--issue', '7', '--target', r.targetSha, '--input', r.resultPath,
    '--run-id', r.runId, '--preview', preview, '--token', token, '--base', 'base'];
  await assert.rejects(execFile(process.execPath, args(request, 'incorrect'), { cwd: request.workspacePath }));
  await execFile(process.execPath, args(request, owner.token), { cwd: request.workspacePath });
  const retry = await createReviewRunner()({ ...request, host: 'claude' });
  assert.deepEqual(retry, { state: 'hold', reason: 'result_exists' });
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  const second = JSON.parse((await execFile(process.execPath, [runnerCli, nextPath])).stdout);
  assert.equal(second.state, 'fallback');
  await writeFile(next.resultPath, body(next, 'second'));
  assert.equal((await finishFallback(next, second.token)).state, 'completed');
  const savedPath = path.join(request.workspacePath, '.issue/7/evidence/review.json');
  const firstEvidence = await readFile(savedPath, 'utf8');
  await writeFile(path.join(request.workspacePath, 'source.js'), 'changed');
  await assert.rejects(execFile(process.execPath, args(next, second.token), { cwd: request.workspacePath }));
  assert.equal(await readFile(savedPath, 'utf8'), firstEvidence);
  await writeFile(path.join(request.workspacePath, 'source.js'), 'original');
  await execFile(process.execPath, args(next, second.token), { cwd: request.workspacePath });
  const saved = await readFile(savedPath, 'utf8');
  await assert.rejects(execFile(process.execPath, args(request, owner.token), { cwd: request.workspacePath }));
  assert.equal(await readFile(savedPath, 'utf8'), saved);
  assert.equal(JSON.parse(saved).findings[0].content, 'second');
});

test('completed owner can discard after failed record without modifying evidence', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const run = createReviewRunner();
  const owner = await run(request);
  const cli = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
  const requestPath = path.join(f.root, 'request.json');
  await writeFile(requestPath, JSON.stringify(request));
  const discard = async (token) => JSON.parse((await execFile(process.execPath, [cli, 'discard-completed', requestPath, token])).stdout);
  assert.equal((await discard(owner.token)).state, 'hold');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  assert.equal((await discard('wrong')).state, 'hold');
  assert.deepEqual(await discard(owner.token), { state: 'discarded' });
  assert.equal((await run({ ...request, runId: 'next', resultPath: path.join(f.root, 'next.json') })).state, 'fallback');
});

test('fallback rejects a result that is no longer private', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const owner = await createReviewRunner()(request);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  await chmod(request.resultPath, 0o644);
  assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'fallback_result_invalid' });
});

test('fallback refuses an existing result even if its envelope matches', async (t) => {
  const f = await fixture(t);
  const request = { ...f.request, host: 'agy' };
  const result = { runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] };
  await writeFile(request.resultPath, JSON.stringify(result));
  const outcome = await createReviewRunner()(request);
  assert.notEqual(outcome.state, 'fallback');
  assert.deepEqual(JSON.parse(await readFile(request.resultPath, 'utf8')), result);
});

test('active ownership excludes legacy writes and binds the issue', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const runner = createReviewRunner();
  const owner = await runner(request);
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  const legacy = path.join(f.root, 'legacy.json');
  await writeFile(legacy, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }));
  const invoke = (args) => execFile(process.execPath, [cli, ...args, '--base', 'base'], { cwd: request.workspacePath });
  const attempts = await Promise.allSettled([
    invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', legacy]),
    invoke(['skip', '--issue', '7', '--reason', 'skip']),
  ]);
  assert.deepEqual(attempts.map((result) => result.status), ['rejected', 'rejected']);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  await assert.rejects(invoke(['record', '--issue', '8', '--target', request.targetSha, '--input', request.resultPath,
    '--run-id', request.runId, '--preview', preview, '--token', owner.token]));
  await assert.rejects(readFile(path.join(request.workspacePath, '.issue/8/evidence/review.json')), { code: 'ENOENT' });
  await invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', request.resultPath,
    '--run-id', request.runId, '--preview', preview, '--token', owner.token]);
  await invoke(['skip', '--issue', '7', '--reason', 'skip']);
  await invoke(['record', '--issue', '7', '--target', request.targetSha, '--input', legacy]);
});

test('a runner cannot start while a legacy record or skip is writing', async (t) => {
  for (const operation of ['record', 'skip']) {
    const f = await fixture(t);
    await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
    const marker = path.join(f.root, 'writing');
    const release = path.join(f.root, 'release');
    const hook = path.join(f.root, 'pause.mjs');
    await writeFile(hook, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (...args) => { fs.writeFileSync(${JSON.stringify(marker)}, ''); while (!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); return rename(...args); };
syncBuiltinESMExports();`);
    const legacy = path.join(f.root, 'legacy.json');
    await writeFile(legacy, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: [] }));
    const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
    const args = operation === 'record' ? ['record', '--issue', '7', '--target', f.request.targetSha, '--input', legacy]
      : ['skip', '--issue', '7', '--reason', 'skip'];
    const pending = execFile(process.execPath, ['--import', hook, cli, ...args, '--base', 'base'], { cwd: f.request.workspacePath, timeout: 10000 });
    try {
      let writing = false;
      for (let i = 0; i < 200; i++) {
        try { await access(marker); writing = true; break; } catch {}
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(writing, true);
      assert.deepEqual(await createReviewRunner()({ ...f.request, host: 'agy' }), { state: 'hold', reason: 'launch_conflict' });
    } finally {
      await writeFile(release, '');
      await pending;
    }
    assert.equal((await createReviewRunner()({ ...f.request, host: 'agy' })).state, 'fallback');
  }
});

test('completed result cannot be recorded for another issue', async (t) => {
  const f = await fixture(t);
  await execFile('git', ['-C', f.request.workspacePath, 'branch', 'base', f.request.targetSha]);
  const request = { ...f.request, host: 'agy' };
  request.input.preview.merge_base = request.targetSha;
  const preview = path.join(f.root, 'preview.json');
  await writeFile(preview, JSON.stringify(request.input.preview));
  const owner = await createReviewRunner()(request);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: request.targetSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  const cli = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));
  await assert.rejects(execFile(process.execPath, [cli, 'record', '--issue', '8', '--target', request.targetSha,
    '--input', request.resultPath, '--run-id', request.runId, '--preview', preview, '--token', owner.token, '--base', 'base'], { cwd: request.workspacePath }));
});

test('existing result is rejected before tab creation', async (t) => {
  const f = await fixture(t);
  await writeFile(f.request.resultPath, 'existing');
  const outcome = await createReviewRunner()(f.request);
  assert.deepEqual(outcome, { state: 'hold', reason: 'result_exists' });
  assert.equal((await f.calls()).some((call) => call[0] === 'tab'), false);
  assert.equal(await readFile(f.request.resultPath, 'utf8'), 'existing');
});

test('explicit PR target runs without an issue and finishes at the pinned head', async (t) => {
  const f = await fixture(t);
  const baseSha = f.request.targetSha;
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qam', 'PR change']);
  const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const { issue, ...request } = f.request;
  Object.assign(request, { target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
  request.input.targetSha = headSha;
  Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
  const owner = await createReviewRunner()(request);
  assert.equal(owner.state, 'fallback');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: headSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
});

test('PR review can use a bare repository without checking out PR files', async (t) => {
  const f = await fixture(t);
  const baseSha = f.request.targetSha;
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qam', 'PR change']);
  const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const bare = path.join(f.root, 'trusted.git');
  await execFile('git', ['clone', '--bare', '--quiet', f.request.workspacePath, bare]);
  const marker = path.join(f.root, 'external-diff-ran');
  const externalDiff = path.join(f.root, 'external-diff');
  await writeFile(externalDiff, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`, { mode: 0o755 });
  await execFile('git', ['-C', bare, 'config', 'diff.external', externalDiff]);
  const { issue, ...request } = f.request;
  Object.assign(request, { workspacePath: bare, target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
  request.input.targetSha = headSha;
  Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
  const owner = await createReviewRunner()(request);
  assert.equal(owner.state, 'fallback');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: headSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('PR target rejects stale HEAD and invalid preview before starting', async (t) => {
  for (const change of ['head', 'merge-base', 'preview-path', 'duplicate', 'count', 'empty']) {
    const f = await fixture(t);
    const baseSha = f.request.targetSha;
    await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
    await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qam', 'PR change']);
    const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
    const { issue, ...request } = f.request;
    Object.assign(request, { target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
    request.input.targetSha = headSha;
    Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
    if (change === 'head') await execFile('git', ['-C', request.workspacePath, 'commit', '--allow-empty', '-qm', 'new head']);
    if (change === 'merge-base') request.input.preview.merge_base = headSha;
    if (change === 'preview-path') request.input.preview.reviewable_files = [{ path: 'other.js' }];
    if (change === 'duplicate') Object.assign(request.input.preview, { reviewable_count: 2, reviewable_files: [{ path: 'source.js' }, { path: 'source.js' }] });
    if (change === 'count') request.input.preview.reviewable_count = 2;
    if (change === 'empty') Object.assign(request.input.preview, { reviewable_count: 0, reviewable_files: [] });
    assert.deepEqual(await createReviewRunner()(request), { state: 'hold', reason: 'target_mismatch' }, change);
  }
});

test('PR preview must include every changed path', async (t) => {
  const f = await fixture(t);
  const baseSha = f.request.targetSha;
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
  await writeFile(path.join(f.request.workspacePath, 'other.js'), 'new file');
  await execFile('git', ['-C', f.request.workspacePath, 'add', '.']);
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qm', 'two files']);
  const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const { issue, ...request } = f.request;
  Object.assign(request, { target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
  request.input.targetSha = headSha;
  Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
  assert.deepEqual(await createReviewRunner()(request), { state: 'hold', reason: 'target_mismatch' });
  Object.assign(request.input.preview, { reviewable_count: 2, reviewable_files: [{ path: 'source.js' }, { path: 'other.js' }] });
  const owner = await createReviewRunner()(request);
  assert.equal(owner.state, 'fallback');
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: headSha,
    coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['source.js', 'other.js'], skipped_files: [] }, findings: [] }));
  assert.equal((await finishFallback(request, owner.token)).state, 'completed');
});

test('PR preview cannot omit changed issue evidence paths', async (t) => {
  const f = await fixture(t);
  const baseSha = f.request.targetSha;
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
  await mkdir(path.join(f.request.workspacePath, '.issue'), { recursive: true });
  await writeFile(path.join(f.request.workspacePath, '.issue', 'tracked'), 'changed');
  await execFile('git', ['-C', f.request.workspacePath, 'add', '.']);
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qm', 'two files']);
  const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const { issue, ...request } = f.request;
  Object.assign(request, { target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
  request.input.targetSha = headSha;
  Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
  assert.deepEqual(await createReviewRunner()(request), { state: 'hold', reason: 'target_mismatch' });
});

test('PR target detects evidence-only HEAD changes before finishing', async (t) => {
  const f = await fixture(t);
  const baseSha = f.request.targetSha;
  await writeFile(path.join(f.request.workspacePath, 'source.js'), 'PR change');
  await execFile('git', ['-C', f.request.workspacePath, 'commit', '-qam', 'PR change']);
  const headSha = (await execFile('git', ['-C', f.request.workspacePath, 'rev-parse', 'HEAD'])).stdout.trim();
  const { issue, ...request } = f.request;
  Object.assign(request, { target: { kind: 'pr', headSha, baseSha }, targetSha: headSha });
  request.input.targetSha = headSha;
  Object.assign(request.input.preview, { to: headSha, merge_base: baseSha });
  const owner = await createReviewRunner()(request);
  assert.equal(owner.state, 'fallback');
  await mkdir(path.join(request.workspacePath, '.issue', 'evidence'), { recursive: true });
  await writeFile(path.join(request.workspacePath, '.issue', 'evidence', 'note'), 'evidence');
  await execFile('git', ['-C', request.workspacePath, 'add', '.issue/evidence/note']);
  await execFile('git', ['-C', request.workspacePath, 'commit', '-qm', 'evidence']);
  await writeFile(request.resultPath, JSON.stringify({ runId: request.runId, targetSha: headSha,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['source.js'], skipped_files: [] }, findings: [] }));
  assert.deepEqual(await finishFallback(request, owner.token), { state: 'failed', reason: 'target_mismatch' });
});

test('rejects malformed requests before invoking Herdr', async (t) => {
  const f = await fixture(t);
  const run = createReviewRunner({ herdr: f.binary });
  for (const bad of [{ issue: undefined }, { issue: 0 }, { issue: '7' }, { issue: Number.MAX_SAFE_INTEGER + 1 },
    { targetSha: 'short' }, { host: 'shell' }, { resultPath: 'relative' }, { runId: '../x' }]) {
    await assert.rejects(run({ ...f.request, ...bad }), TypeError);
  }
  assert.deepEqual(await f.calls(), []);
});
