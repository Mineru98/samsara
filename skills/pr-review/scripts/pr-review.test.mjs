import '../../../tests/isolate-git-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants, lstat, mkdir, mkdtemp, readFile, writeFile, rm, cp, readdir, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareReview, finalizeReview, buildReport, reviewPr as guardedReviewPr, runClaude } from './pr-review.mjs';
import { createReviewRunner } from './review-runner.mjs';
import { createHerdrReview } from './herdr-review.mjs';

const reviewPr = (options, dependencies = {}) => guardedReviewPr(options, { approveTransmission: async manifest => manifest.sha256, ...dependencies });
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
async function fixture(t, body = '## Verification\nPlan: run tests') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pr-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = path.join(root, 'work'), bare = path.join(root, 'bare');
  execFileSync('git', ['init', '-q', work]);
  git(work, 'config', 'user.email', 'test@example.invalid'); git(work, 'config', 'user.name', 'Test');
  await writeFile(path.join(work, 'a.txt'), 'old\n'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'base');
  const base = git(work, 'rev-parse', 'HEAD');
  await writeFile(path.join(work, 'a.txt'), 'new\n'); git(work, 'commit', '-qam', 'head');
  const head = git(work, 'rev-parse', 'HEAD');
  execFileSync('git', ['clone', '-q', '--bare', work, bare]);
  const diff = execFileSync('git', ['-C', work, 'diff', base, head], { encoding: 'utf8' });
  let metadata = { number: 17, state: 'open', changed_files: 1, title: 'Fork PR', body, base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, ref: 'patch', repo: { full_name: 'fork/repo' } } };
  const request = async ({ path: endpoint }) => {
    if (endpoint === 'graphql') return { data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } };
    if (endpoint.endsWith('/pulls/17')) return metadata;
    if (endpoint.includes('/contents/')) return { type: 'file', encoding: 'base64', content: 'cnVsZXM=', size: 5 };
    if (endpoint.includes('/files?')) return [{ filename: 'a.txt', additions: 1, deletions: 1 }];
    if (endpoint.includes('/compare/')) return diff;
    throw new Error(endpoint);
  };
  return { root, work, bare, base, head, request, setMetadata: data => { metadata = { ...metadata, ...data }; } };
}
const result = (request, extra = {}) => ({ runId: request.runId, targetSha: request.targetSha, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.txt'], skipped_files: [] }, findings: [], ...extra });

test('transmission default denial and exact hash approval', async t => {
  const f = await fixture(t, 'synthetic-pr-body');
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const lockRoot = path.join(f.root, 'transmission-locks');
  let prompt, manifest;
  const run = async input => {
    prompt = input;
    const payload = JSON.parse(input.slice(input.indexOf('\n') + 1));
    return { ok: true, agentExited: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(payload)) })].join('\n') };
  };
  const denied = await guardedReviewPr(options('denied'), { request: f.request, run, lockRoot });
  assert.equal(denied.reason, 'transmission_not_approved');
  assert.equal(prompt, undefined);
  const missing = await reviewPr(options('missing-scope'), { request: f.request, run, lockRoot, approveTransmission: async () => '' });
  assert.equal(missing.reason, 'transmission_not_approved');
  assert.equal(prompt, undefined);
  const changed = await reviewPr(options('changed-hash'), { request: f.request, run, lockRoot, approveTransmission: async info => '0'.repeat(64) });
  assert.equal(changed.reason, 'transmission_not_approved');
  assert.equal(prompt, undefined);
  const allowed = await reviewPr(options('allowed'), { request: f.request, run, lockRoot, approveTransmission: async info => { manifest = info; return info.sha256; } });
  assert.equal(allowed.state, 'completed');
  assert.equal(allowed.reviewScope, 'full');
  assert.equal(JSON.parse(await readFile(allowed.reportPath)).reviewScope, 'full');
  assert.equal(await readFile(path.join(f.root, 'allowed', 'model-prompt.txt'), 'utf8'), prompt);
  assert.equal(createHash('sha256').update(prompt).digest('hex'), manifest.sha256);
  assert.equal(manifest.recipient, 'claude');
  assert.equal(manifest.headSha, f.head);
  assert.ok(manifest.items.some(item => item.kind === 'file' && item.path === 'a.txt' && item.sha256));
  assert.ok(manifest.items.some(item => item.kind === 'diff' && item.sha256));
  const sent = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
  assert.equal(sent.input.snapshot.body, 'synthetic-pr-body');
  assert.equal(sent.input.fileContexts[0].head, 'new\n');
});

test('transmission rejects edited prompt after approval', async t => {
  const f = await fixture(t);
  const runDirectory = path.join(f.root, 'edited');
  let called = false;
  const outcome = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory, host: 'claude' }, {
    request: f.request, lockRoot: path.join(f.root, 'locks'),
    approveTransmission: async manifest => { await writeFile(path.join(runDirectory, 'model-prompt.txt'), 'changed'); return manifest.sha256; },
    run: async () => { called = true; },
  });
  assert.equal(outcome.reason, 'transmission_changed');
  assert.equal(called, false);
});

test('transmission rejects PR changes while awaiting approval', async t => {
  const f = await fixture(t);
  let called = false;
  const outcome = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'stale'), host: 'claude' }, {
    request: f.request, lockRoot: path.join(f.root, 'locks'),
    approveTransmission: async manifest => { f.setMetadata({ body: 'changed synthetic body' }); return manifest.sha256; },
    run: async () => { called = true; },
  });
  assert.equal(outcome.reason, 'transmission_stale');
  assert.equal(called, false);
});

test('transmission blocks detected secrets even with approval', async t => {
  const f = await fixture(t, 'api_' + 'key = "' + 'synthetic_secret_value_1234567890"');
  let called = false;
  const outcome = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'secret'), host: 'claude' }, { request: f.request, lockRoot: path.join(f.root, 'locks'), approveTransmission: async info => info.sha256, run: async () => { called = true; return { agentExited: true, ok: false }; } });
  assert.equal(outcome.reason, 'transmission_sensitive');
  assert.equal(called, false);
  assert.ok(outcome.diagnostics.length);
});

test('bearer credentials are blocked before approval across payload forms', async t => {
  const credential = ['synthetic', 'credential', '123456789'].join('_');
  const cases = [
    ['header', `Authorization: Bearer ${credential}`],
    ['case and whitespace', `authorization :  bEaReR\t${credential}`],
    ['quoted header', JSON.stringify({ Authorization: `Bearer ${credential}` })],
    ['header pair array in body', JSON.stringify(['Authorization', `Bearer ${credential}`])],
    ['pretty printed header pair in body', JSON.stringify(['Authorization', `Bearer ${credential}`], null, 2)],
    ['embedded CRLF header pair', `Example:\r\n${JSON.stringify(['Authorization', `Bearer ${credential}`], null, 2).replaceAll('\n', '\r\n')}\r\nEnd`],
    ['header-like explanatory sentence', 'Authorization: Bearer ' + 'tokens are sent in headers.'],
    ['double serialized object in body', JSON.stringify(JSON.stringify({ Authorization: `Bearer ${credential}` }))],
    ['structured metadata', null],
    ['structured header pair', null],
  ];
  for (const [name, body] of cases) await t.test(name, async t => {
    const f = await fixture(t, body ?? 'safe body');
    let approvals = 0, runs = 0;
    const request = async input => input.path.includes('/files?') && body === null
      ? [{ filename: 'a.txt', additions: 1, deletions: 1, headers: name === 'structured header pair' ? [['Authorization', `Bearer ${credential}`]] : { Authorization: `Bearer ${credential}` } }]
      : f.request(input);
    const outcome = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'bearer'), host: 'claude' }, {
      request, lockRoot: path.join(f.root, 'locks'), approveTransmission: async m => { approvals++; return m.sha256; }, run: async () => { runs++; return { agentExited: true, ok: false }; },
    });
    assert.equal(outcome.reason, 'transmission_sensitive');
    assert.equal(approvals, 0);
    assert.equal(runs, 0);
    assert.ok(outcome.diagnostics.length);
    assert.equal(JSON.stringify(outcome).includes(credential), false);
  });
  for (const body of ['Bearer populations live in forests.', 'Authorization is required for access.', 'The word bearer appears in this document.', JSON.stringify(['Authorization', 'required']), JSON.stringify(['Owner', 'Bearer example']), JSON.stringify(JSON.stringify({ Authorization: 'required' }))]) await t.test(body, async t => {
    const f = await fixture(t, body);
    let approvals = 0;
    const outcome = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'benign'), host: 'claude' }, {
      request: f.request, lockRoot: path.join(f.root, 'locks'), approveTransmission: async () => { approvals++; return ''; },
    });
    assert.equal(outcome.reason, 'transmission_not_approved');
    assert.equal(approvals, 1);
  });
});

test('transmission blocks secrets in structured metadata', async t => {
  const f = await fixture(t);
  let called = false;
  const request = async input => input.path.includes('/files?') ? [{ filename: 'a.txt', additions: 1, deletions: 1, token: ['synthetic', 'private', 'marker'].join('_') }] : f.request(input);
  const outcome = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'metadata-secret'), host: 'claude' }, {
    request, lockRoot: path.join(f.root, 'locks'), approveTransmission: async manifest => manifest.sha256, run: async () => { called = true; },
  });
  assert.equal(outcome.reason, 'transmission_sensitive');
  assert.equal(called, false);
  assert.ok(outcome.diagnostics.some(item => item.path.endsWith('/token')));
});

async function legacyReservation(f, options, request = f.request) {
  const held = await prepareReview(options, { request });
  assert.equal(held.state, 'prepared');
  const snapshot = JSON.parse(await readFile(held.snapshotPath));
  const base = git(options.workspacePath, 'merge-base', snapshot.base.sha, snapshot.head.sha);
  const names = git(options.workspacePath, 'diff', '--no-renames', '--name-only', base, snapshot.head.sha).split('\n');
  const preview = { to: snapshot.head.sha, merge_base: base, reviewable_count: names.length, reviewable_files: names.map(path => ({ path })) };
  const req = { target: { kind: 'pr', headSha: snapshot.head.sha, baseSha: snapshot.base.sha }, runId: 'legacy-test', targetSha: snapshot.head.sha, host: options.host, workspaceId: 'legacy-test', workspacePath: options.workspacePath, resultPath: path.join(options.runDirectory, 'result.json'), input: { targetSha: snapshot.head.sha, preview, snapshot } };
  const requestPath = path.join(options.runDirectory, 'request.json');
  await writeFile(requestPath, JSON.stringify(req));
  return { ...await createReviewRunner()(req), requestPath, snapshotPath: held.snapshotPath };
}

test('previously reserved fork PR can finish with a local report without evidence invention', async t => {
  const f = await fixture(t, null);
  const launched = await legacyReservation(f, { target: '#17', repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'run'), host: 'claude' });
  assert.equal(launched.state, 'fallback');
  const req = JSON.parse(await readFile(launched.requestPath));
  assert.deepEqual(req.input.preview, { to: f.head, merge_base: f.base, reviewable_count: 1, reviewable_files: [{ path: 'a.txt' }] });
  assert.equal(req.input.snapshot.head.repo, 'fork/repo');
  assert.equal((await finalizeReview(launched.requestPath, launched.token, { request: f.request })).reason, 'agent_exit_unconfirmed');
  await writeFile(req.resultPath, JSON.stringify(result(req, { assessment: { planned_verification: [{ source: 'PR body', plan: 'run tests' }] } })));
  const done = await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request: f.request });
  assert.equal(done.state, 'completed');
  const report = JSON.parse(await readFile(done.reportPath));
  assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(report.verification.executed, []);
  assert.deepEqual(report.verification.planned, [{ source: 'PR body', plan: 'run tests' }]);
  assert.ok(report.verification.missing.includes('PR body missing'));
  assert.ok(report.verification.missing.includes('No actual verification evidence identified'));
  assert.equal(report.blocking.status, 'unknown');
  assert.equal(report.risk.level, 'unknown');
  assert.equal(git(f.work, 'status', '--porcelain'), '');
});

test('stale and unavailable rechecks cannot become current or no-blocker results', async t => {
  const f = await fixture(t);
  const launched = await legacyReservation(f, { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'run'), host: 'codex' });
  const req = JSON.parse(await readFile(launched.requestPath));
  const findings = Array.from({ length: 30 }, (_, i) => ({ path: 'a.txt', side: i % 2 ? 'head' : 'base', start_line: 1, end_line: 1, category: 'bug', severity: 'medium', content: `finding ${i}` }));
  await writeFile(req.resultPath, JSON.stringify(result(req, { findings, assessment: { executed_evidence: [{ source: 'PR body', command: 'npm test', result: 'passed' }] } })));
  f.setMetadata({ title: 'changed' });
  const done = await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request: f.request });
  const report = JSON.parse(await readFile(done.reportPath));
  assert.equal(done.freshness, 'stale'); assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(report.findings, findings); assert.equal(report.blocking.status, 'unknown'); assert.equal(report.risk.level, 'unknown');
  const offline = buildReport(req.input.snapshot, result(req), { status: 'unavailable' });
  assert.equal(offline.completeness, 'incomplete'); assert.equal(offline.blocking.status, 'unknown');
  assert.ok(offline.verification.missing.includes('No actual verification evidence identified'));
  assert.equal(offline.verification.missing.includes('PR body missing'), false);
});

test('refuses worktrees, missing diff and wrong bare HEAD', async t => {
  const f = await fixture(t);
  const options = dir => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, dir), host: 'agy' });
  await assert.rejects(prepareReview({ ...options('worktree'), workspacePath: f.work }, { request: f.request }), /bare/);
  const missing = await prepareReview(options('missing'), { request: async input => input.path.includes('/compare/') ? '' : f.request(input) });
  assert.equal(missing.reason, 'snapshot_incomplete');
  git(f.bare, 'update-ref', 'HEAD', f.base);
  assert.equal((await prepareReview(options('wrong'), { request: f.request })).reason, 'bare_head_mismatch');
});

test('rename preview covers both old and new paths', async t => {
  const f = await fixture(t);
  git(f.work, 'mv', 'a.txt', 'renamed.txt'); git(f.work, 'commit', '-qm', 'rename');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', '-M', f.head, head], { encoding: 'utf8' });
  const metadata = { number: 17, state: 'open', changed_files: 1, title: 'Rename', body: '', base: { sha: f.head, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } };
  const request = async ({ path: endpoint }) => {
    if (endpoint === 'graphql') return { data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } };
    if (endpoint.endsWith('/pulls/17')) return metadata;
    if (endpoint.includes('/contents/')) return { type: 'file', encoding: 'base64', content: 'cnVsZXM=', size: 5 };
    if (endpoint.includes('/files?')) return [{ filename: 'renamed.txt', previous_filename: 'a.txt', status: 'renamed', additions: 0, deletions: 0 }];
    return diff;
  };
  const launched = await legacyReservation(f, { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'rename'), host: 'claude' }, request);
  assert.equal(launched.state, 'fallback');
  const truncated = await prepareReview({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'rename-truncated'), host: 'claude' }, { request: input => input.path.includes('/compare/') ? diff.replace(/rename to .*\n$/, '') : request(input) });
  assert.equal(truncated.reason, 'snapshot_incomplete');
  const req = JSON.parse(await readFile(launched.requestPath));
  assert.deepEqual(new Set(req.input.preview.reviewable_files.map(file => file.path)), new Set(['a.txt', 'renamed.txt']));
  await writeFile(req.resultPath, JSON.stringify({ runId: req.runId, targetSha: head, coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.txt', 'renamed.txt'], skipped_files: [] }, findings: [] }));
  const completed = await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request });
  assert.equal(completed.state, 'completed');
  const report = JSON.parse(await readFile(completed.reportPath));
  assert.deepEqual(new Set(report.coverage.reviewed_paths), new Set(['a.txt', 'renamed.txt']));
  for (const [i, [file, side, expected]] of [
    ['a.txt', 'base', 'completed'], ['a.txt', 'head', 'failed'],
    ['renamed.txt', 'head', 'completed'], ['renamed.txt', 'base', 'failed'],
  ].entries()) {
    const held = await legacyReservation(f, { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `rename-side-${i}`), host: 'claude' }, request);
    const data = JSON.parse(await readFile(held.requestPath));
    await writeFile(data.resultPath, JSON.stringify({ runId: data.runId, targetSha: data.targetSha, coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.txt', 'renamed.txt'], skipped_files: [] }, findings: [{ path: file, side, start_line: 1, end_line: 1, category: 'bug', severity: 'low', content: 'problem' }] }));
    assert.equal((await finalizeReview(held.requestPath, held.token, { agentExited: true, request })).state, expected);
  }
  let contexts;
  const run = async prompt => {
    assert.match(prompt, /findings \[\{path,side,start_line,end_line/);
    assert.match(prompt, /side base for the merge-base file or head for the fixed head file/);
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    contexts = data.input.fileContexts;
    const response = { runId: data.runId, targetSha: data.targetSha, coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.txt', 'renamed.txt'], skipped_files: [] }, findings: [] };
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const reviewed = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'rename-review'), host: 'claude' }, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(reviewed.state, 'completed');
  assert.equal(contexts.find(item => item.path === 'a.txt').base, 'new\n');
  assert.equal(contexts.find(item => item.path === 'renamed.txt').head, 'new\n');
});

test('reviews the file side of file and directory replacements without hiding unsupported objects', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.work, 'filedir'), 'old file\n');
  await mkdir(path.join(f.work, 'dirfile'));
  await writeFile(path.join(f.work, 'dirfile', 'child'), 'old child\n');
  git(f.work, 'add', '.'); git(f.work, 'commit', '-qm', 'replacement base');
  const base = git(f.work, 'rev-parse', 'HEAD');
  await rm(path.join(f.work, 'filedir'));
  await mkdir(path.join(f.work, 'filedir'));
  await writeFile(path.join(f.work, 'filedir', 'child'), 'new child\n');
  await rm(path.join(f.work, 'dirfile'), { recursive: true });
  await writeFile(path.join(f.work, 'dirfile'), 'new file\n');
  await symlink('filedir/child', path.join(f.work, 'unsupported'));
  git(f.work, 'add', '-A'); git(f.work, 'commit', '-qm', 'replacement head');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', '--no-renames', base, head], { encoding: 'utf8' });
  const paths = ['dirfile', 'dirfile/child', 'filedir', 'filedir/child', 'unsupported'];
  f.setMetadata({ changed_files: paths.length, base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? paths.map(filename => ({ filename, additions: ['dirfile', 'filedir/child', 'unsupported'].includes(filename) ? 1 : 0, deletions: ['dirfile/child', 'filedir'].includes(filename) ? 1 : 0 })) : f.request(input);
  const findings = [
    { path: 'filedir', side: 'base' }, { path: 'filedir/child', side: 'head' },
    { path: 'dirfile', side: 'head' }, { path: 'dirfile/child', side: 'base' },
  ].map(item => ({ ...item, start_line: 1, end_line: 1, category: 'bug', severity: 'low', content: 'problem' }));
  let contexts;
  const runWith = findingList => async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    contexts = data.input.fileContexts;
    const response = { runId: data.runId, targetSha: data.targetSha, coverage: { total_files: paths.length, reviewed_files: paths.length, reviewed_paths: paths, skipped_files: [] }, findings: findingList };
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const dependencies = { request, lockRoot: path.join(f.root, 'locks') };
  const outcome = await reviewPr(options('replacements'), { ...dependencies, run: runWith(findings) });
  assert.equal(outcome.state, 'completed', JSON.stringify(outcome.snapshotPath ? JSON.parse(await readFile(outcome.snapshotPath)) : outcome));
  const report = JSON.parse(await readFile(outcome.reportPath));
  assert.deepEqual(report.findings, findings);
  assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(report.coverage.skipped_files, [{ path: 'unsupported', reason: 'unsupported Git object' }]);
  assert.deepEqual(contexts.find(item => item.path === 'filedir'), { path: 'filedir', status: 'available', base: 'old file\n', head: null });
  assert.deepEqual(contexts.find(item => item.path === 'dirfile'), { path: 'dirfile', status: 'available', base: null, head: 'new file\n' });
  assert.equal(contexts.find(item => item.path === 'filedir/child').head, 'new child\n');
  assert.equal(contexts.find(item => item.path === 'dirfile/child').base, 'old child\n');
  for (const [i, finding] of findings.entries()) {
    const invalid = { ...finding, side: finding.side === 'base' ? 'head' : 'base' };
    const result = await reviewPr(options(`replacement-invalid-${i}`), { ...dependencies, run: runWith([invalid]) });
    assert.equal(result.state, 'failed');
  }
});

test('reviews other files when symlinks and regular files replace each other', async t => {
  const f = await fixture(t);
  await symlink('outside-secret', path.join(f.work, 'link-to-file'));
  await writeFile(path.join(f.work, 'file-to-link'), 'old file\n');
  git(f.work, 'add', '-A'); git(f.work, 'commit', '-qm', 'type change base');
  const base = git(f.work, 'rev-parse', 'HEAD');
  await rm(path.join(f.work, 'link-to-file'));
  await writeFile(path.join(f.work, 'link-to-file'), 'new file\n');
  await rm(path.join(f.work, 'file-to-link'));
  await symlink('outside-secret', path.join(f.work, 'file-to-link'));
  await writeFile(path.join(f.work, 'a.txt'), 'changed\n');
  git(f.work, 'add', '-A'); git(f.work, 'commit', '-qm', 'type change head');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', '-M', base, head], { encoding: 'utf8' });
  const paths = ['a.txt', 'file-to-link', 'link-to-file'];
  f.setMetadata({ changed_files: 3, base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? paths.map(filename => ({ filename, additions: 1, deletions: 1 })) : f.request(input);
  const finding = { path: 'a.txt', side: 'head', start_line: 1, end_line: 1, category: 'bug', severity: 'low', content: 'problem' };
  let contexts;
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    contexts = data.input.fileContexts;
    const response = { runId: data.runId, targetSha: data.targetSha, coverage: { total_files: 3, reviewed_files: 3, reviewed_paths: paths, skipped_files: [] }, findings: [finding] };
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const outcome = await reviewPr(options('type-changes'), { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(outcome.state, 'completed', JSON.stringify(outcome.snapshotPath ? JSON.parse(await readFile(outcome.snapshotPath)) : outcome));
  const report = JSON.parse(await readFile(outcome.reportPath));
  assert.deepEqual(report.findings, [finding]);
  assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(report.coverage.reviewed_paths, ['a.txt']);
  assert.deepEqual(report.coverage.skipped_files, ['file-to-link', 'link-to-file'].map(path => ({ path, reason: 'unsupported Git object' })));
  for (const name of ['file-to-link', 'link-to-file']) assert.equal(contexts.find(item => item.path === name).status, 'unavailable');
  const corrupted = await prepareReview(options('corrupted'), { request: input => input.path.includes('/compare/') ? diff.replace('+changed', '+wrong!!') : request(input) });
  assert.equal(corrupted.reason, 'snapshot_incomplete');
  const snapshot = JSON.parse(await readFile(corrupted.snapshotPath));
  assert.ok(snapshot.errors.some(error => error.part === 'diff'));
  const truncated = await prepareReview(options('truncated-type-change'), { request: input => input.path.includes('/compare/') ? diff.slice(0, diff.lastIndexOf('diff --git ')) : request(input) });
  assert.equal(truncated.reason, 'snapshot_incomplete');
  assert.ok(JSON.parse(await readFile(truncated.snapshotPath)).errors.some(error => error.part === 'diff'));
});

test('verifies final newline marker and changed content against Git objects without modifying the repository', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.work, 'a.txt'), 'new without newline');
  git(f.work, 'commit', '-qam', 'no newline');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', f.base, head], { encoding: 'utf8' });
  assert.match(diff, /\\ No newline at end of file\n$/);
  f.setMetadata({ head: { sha: head, ref: 'patch', repo: { full_name: 'fork/repo' } } });
  const files = async dir => {
    const result = {};
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) Object.assign(result, await files(name));
      else if (entry.isFile()) result[name] = (await readFile(name)).toString('base64');
    }
    return result;
  };
  const before = await files(f.bare);
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const run = (name, raw) => prepareReview(options(name), { request: input => input.path.includes('/compare/') ? raw : f.request(input) });
  assert.equal((await run('complete', diff)).state, 'prepared');
  for (const [name, raw] of [['truncated-marker', diff.replace(/\\ No newline at end of file\n$/, '')], ['different-content', diff.replace('+new without newline', '+bad without newline')]]) {
    const outcome = await run(name, raw);
    assert.equal(outcome.reason, 'snapshot_incomplete');
    const snapshot = JSON.parse(await readFile(outcome.snapshotPath));
    assert.equal(snapshot.completeness, 'incomplete');
    assert.ok(snapshot.errors.some(error => error.part === 'diff'));
  }
  assert.deepEqual(await files(f.bare), before);
  assert.equal(git(f.work, 'status', '--porcelain'), '');
});

test('accepts a complete mode-only diff and rejects a zero-line prefix hiding content changes', async t => {
  const f = await fixture(t);
  execFileSync('chmod', ['+x', path.join(f.work, 'a.txt')]);
  git(f.work, 'add', 'a.txt'); git(f.work, 'commit', '-qm', 'mode change');
  const modeHead = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, modeHead); git(f.bare, 'update-ref', 'HEAD', modeHead);
  const modeDiff = execFileSync('git', ['-C', f.work, 'diff', f.head, modeHead], { encoding: 'utf8' });
  const metadata = head => ({ number: 17, state: 'open', changed_files: 1, title: 'Mode', body: '', base: { sha: f.head, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = head => async input => {
    if (input.path.endsWith('/pulls/17')) return metadata(head);
    if (input.path.includes('/files?')) return [{ filename: 'a.txt', additions: 0, deletions: 0 }];
    if (input.path.includes('/compare/')) return modeDiff;
    return f.request(input);
  };
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  assert.equal((await prepareReview(options('mode'), { request: request(modeHead) })).state, 'prepared');
  await writeFile(path.join(f.work, 'a.txt'), 'hidden content\n');
  git(f.work, 'commit', '-qam', 'content change');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const outcome = await prepareReview(options('mode-prefix'), { request: request(head) });
  assert.equal(outcome.reason, 'snapshot_incomplete');
  assert.ok(JSON.parse(await readFile(outcome.snapshotPath)).errors.some(error => error.part === 'diff'));
});

test('risk uses independent impact evidence and becomes unknown without complete current review', () => {
  const snapshot = { target: {}, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: 'rules' }, fileContexts: [{ path: 'a', status: 'available' }], linkedIssues: { status: 'complete', issues: [], errors: [] } };
  const coverage = { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] };
  const output = { coverage, findings: [], risk: { level: 'high', basis: 'Authentication changes affect account access' } };
  assert.deepEqual(buildReport(snapshot, output, { status: 'current' }).risk, output.risk);
  const severe = { ...output, findings: [{ severity: 'critical', content: 'typo' }], risk: { level: 'low', basis: 'Only a documentation typo changes' } };
  assert.deepEqual(buildReport(snapshot, severe, { status: 'current' }).risk, severe.risk);
  for (const risk of [undefined, { level: 'high', basis: '' }, { level: 'critical', basis: 'impact' }]) {
    assert.equal(buildReport(snapshot, { ...output, risk }, { status: 'current' }).risk.level, 'unknown');
  }
  const stale = buildReport(snapshot, output, { status: 'stale' });
  assert.equal(stale.risk.level, 'unknown');
  assert.deepEqual(stale.observedRisk, output.risk);
  assert.equal(stale.labelPreview.risk, 'unknown');
  const incomplete = buildReport(snapshot, { ...output, coverage: { ...coverage, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'a', reason: 'unavailable' }] } }, { status: 'current' });
  assert.equal(incomplete.risk.level, 'unknown');
  assert.deepEqual(incomplete.observedRisk, output.risk);
  assert.equal(incomplete.labelPreview.risk, 'unknown');
  assert.equal(incomplete.labelPreview.nextAction, 'needs-evidence-or-review');
  assert.equal(buildReport(snapshot, { ...output, risk: undefined }, { status: 'current' }).observedRisk.level, 'unknown');
  const unmetSnapshot = { ...snapshot, linkedIssues: { status: 'complete', issues: [{ repo: 'owner/repo', number: 1, criteriaStatus: 'available', acceptanceCriteria: ['## Acceptance criteria\n- verify access'] }] } };
  const unmet = buildReport(unmetSnapshot, { ...output, assessment: { criteria_evaluations: [{ issue: 'owner/repo#1', index: 0, status: 'unmet', evidence: 'test failed' }] } }, { status: 'current' });
  assert.equal(unmet.completeness, 'incomplete');
  assert.equal(unmet.risk.level, 'unknown');
  assert.equal(unmet.labelPreview.risk, 'unknown');
  assert.equal(unmet.labelPreview.nextAction, 'needs-evidence-or-review');
  assert.deepEqual(unmet.observedRisk, output.risk);
});

test('separates severity from blocking and preserves skipped coverage', () => {
  const snapshot = { target: {}, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: 'rules' }, fileContexts: [{ path: 'a', status: 'available' }], linkedIssues: { status: 'complete', scope: 'github_closing_references', issues: [], errors: [] } };
  const output = { coverage: { total_files: 2, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [{ path: 'b', reason: 'binary' }] }, findings: [{ severity: 'high', content: 'broken', blocking: { status: 'blocking', reason: 'broken functionality' } }], assessment: { executed_evidence: [{ source: 'CI', command: 'npm test', result: 'passed' }], planned_verification: [{ source: 'PR', plan: 'manual check' }] } };
  const report = buildReport(snapshot, output, { status: 'current' });
  assert.equal(report.risk.level, 'unknown'); assert.equal(report.blocking.status, 'present');
  assert.equal(report.completeness, 'incomplete'); assert.equal(report.coverage.skipped_files[0].path, 'b');
  assert.deepEqual(report.verification.executed, [{ source: 'CI', command: 'npm test', result: 'passed' }]); assert.deepEqual(report.verification.planned, [{ source: 'PR', plan: 'manual check' }]);
});

test('CLI prepares before reservation and checks a read-only GitHub snapshot', async t => {
  const f = await fixture(t);
  const responses = {
    pr: await f.request({ path: 'repos/owner/repo/pulls/17' }),
    review: await f.request({ path: 'repos/owner/repo/contents/REVIEW.md' }),
    files: await f.request({ path: 'repos/owner/repo/pulls/17/files?page=1' }),
    diff: await f.request({ path: 'repos/owner/repo/compare/base...head' }),
  };
  const fixtureFile = path.join(f.root, 'github.json');
  await writeFile(fixtureFile, JSON.stringify(responses));
  const gh = path.join(f.root, 'gh');
  await writeFile(gh, `#!${process.execPath}\nconst fs = require('fs'); const data = JSON.parse(fs.readFileSync(process.env.PR_FIXTURE)); const endpoint = process.argv.at(-1); if (process.argv[2] !== 'api') process.exit(2); if (process.argv[3] === 'graphql') { if (!process.argv.includes('POST') || !process.argv.some(x => x.includes('closingIssuesReferences'))) process.exit(2); process.stdout.write(JSON.stringify({data:{repository:{pullRequest:{closingIssuesReferences:{totalCount:0,nodes:[],pageInfo:{hasNextPage:false,endCursor:null}}}}}})); process.exit(0); } if (!process.argv.includes('GET')) process.exit(2); const value = endpoint.includes('/contents/') ? data.review : endpoint.includes('/files?') ? data.files : endpoint.includes('/compare/') ? data.diff : data.pr; process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));\n`, { mode: 0o755 });
  const cli = path.join(path.dirname(new URL(import.meta.url).pathname), 'pr-review.mjs');
  const env = { ...process.env, PATH: `${f.root}:${process.env.PATH}`, PR_FIXTURE: fixtureFile };
  const call = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' }));
  const launch = call('prepare', '#17', 'owner/repo', f.bare, path.join(f.root, 'cli-run'), 'claude');
  assert.equal(launch.state, 'prepared');
  assert.equal(call('check', launch.snapshotPath).status, 'current');
  assert.equal(JSON.parse(await readFile(launch.snapshotPath)).head.sha, f.head);
  const claude = path.join(f.root, 'claude');
  await writeFile(claude, `#!${process.execPath}\nconst fs = require('fs'); let s = ''; process.stdin.on('data', x => s += x); process.stdin.on('end', () => { fs.writeFileSync(process.env.CLAUDE_ARGS, JSON.stringify(process.argv.slice(2))); fs.appendFileSync(process.env.CLAUDE_CALLS, 'call\\n'); const d = JSON.parse(s.slice(s.indexOf('\\n') + 1)); const r = {runId:d.runId,targetSha:d.targetSha,coverage:{total_files:1,reviewed_files:1,reviewed_paths:['a.txt'],skipped_files:[]},findings:[]}; for (const x of [{type:'system',subtype:'init',tools:[],mcp_servers:[]},{type:'result',subtype:'success',is_error:false,result:JSON.stringify(r)}]) console.log(JSON.stringify(x)); });\n`, { mode: 0o755 });
  env.HOME = f.root;
  env.CLAUDE_ARGS = path.join(f.root, 'args.json');
  env.CLAUDE_CALLS = path.join(f.root, 'calls.log');
  env.HERDR_WORKSPACE_ID = 'synthetic-workspace';
  env.HERDR_LOG = path.join(f.root, 'herdr.log');
  env.REVIEW_CLAIM = path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json');
  await writeFile(path.join(f.root, 'herdr'), `#!${process.execPath}\nconst fs = require('fs'), {spawn} = require('child_process'); const args = process.argv.slice(2); fs.appendFileSync(process.env.HERDR_LOG, JSON.stringify(args.slice(0,2))+'\\n'); if (!fs.existsSync(process.env.REVIEW_CLAIM)) process.exit(8); if (args[0] === 'status') console.log(JSON.stringify({server:{running:process.env.HERDR_MODE !== 'absent',compatible:true,endpoint_compatible:true}})); else if (args[0] === 'tab') console.log(JSON.stringify({result:{root_pane:{pane_id:'synthetic-pane'}}})); else if (args[0] === 'pane') { if (process.env.HERDR_MODE === 'uncertain') process.exit(1); const child = spawn('/bin/sh',['-c',args[3]],{detached:true,stdio:'ignore'}); child.unref(); } else process.exit(2);\n`, { mode: 0o755 });
  const reviewed = call('review', '#17', 'owner/repo', f.bare, path.join(f.root, 'cli-reviewed'));
  assert.equal(reviewed.reason, 'transmission_not_approved');
  await assert.rejects(readFile(env.CLAUDE_ARGS), { code: 'ENOENT' });
  await writeFile(path.join(f.root, 'bwrap'), '#!/bin/sh\nshift 7\nexec "$@"\n', { mode: 0o755 });
  const interactive = async (interactiveDir, extraEnv = {}) => {
  const command = [process.execPath, cli, 'review', '#17', 'owner/repo', f.bare, interactiveDir].map(value => `'${value.replaceAll("'", "'\\''")}'`).join(' ');
  const child = spawn('script', ['-qec', command, '/dev/null'], { env: { ...env, ...extraEnv } });
  let terminal = '', answered = false;
  child.stdout.on('data', chunk => {
    terminal += chunk;
    const match = /"sha256":\s*"([a-f0-9]{64})"/.exec(terminal);
    if (!answered && match && terminal.includes('Approve this exact payload')) { answered = true; child.stdin.write(`${match[1]}\n`); }
  });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLI approval timed out')); }, 20000);
    child.on('error', reject);
    child.on('close', value => { clearTimeout(timer); resolve(value); });
  });
  assert.equal(code, 0, terminal);
  assert.equal(answered, true, terminal);
  return terminal;
  };
  assert.match(await interactive(path.join(f.root, 'cli-interactive')), /"state":"completed"/);
  const args = JSON.parse(await readFile(env.CLAUDE_ARGS));
  for (const flag of ['--bare', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--no-session-persistence', '--tools']) assert.ok(args.includes(flag));
  assert.equal(args[args.indexOf('--tools') + 1], '');
  const events = async () => (await readFile(env.HERDR_LOG, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(await events(), [['status', '--json'], ['tab', 'create'], ['pane', 'run']]);
  assert.equal(await readFile(env.CLAUDE_CALLS, 'utf8'), 'call\n');
  await rm(env.HERDR_LOG); await rm(env.CLAUDE_ARGS); await rm(env.CLAUDE_CALLS);
  assert.match(await interactive(path.join(f.root, 'cli-fallback'), { HERDR_MODE: 'absent' }), /"state":"completed"/);
  assert.deepEqual(await events(), [['status', '--json']]);
  assert.ok(await readFile(env.CLAUDE_ARGS));
  assert.equal(await readFile(env.CLAUDE_CALLS, 'utf8'), 'call\n');
  await rm(env.HERDR_LOG); await rm(env.CLAUDE_ARGS); await rm(env.CLAUDE_CALLS);
  assert.match(await interactive(path.join(f.root, 'cli-uncertain'), { HERDR_MODE: 'uncertain' }), /"reason":"agent_exit_unconfirmed"/);
  assert.deepEqual(await events(), [['status', '--json'], ['tab', 'create'], ['pane', 'run']]);
  await assert.rejects(readFile(env.CLAUDE_ARGS), { code: 'ENOENT' });
  await assert.rejects(readFile(env.CLAUDE_CALLS), { code: 'ENOENT' });
  assert.ok(await readFile(env.REVIEW_CLAIM));
  assert.equal((await readdir(path.join(f.root, '.cache', 'samsara', 'pr-review'))).length, 1);
});

test('herdr and fallback cannot run before transmission approval or for sensitive data', async t => {
  for (const available of [true, false]) {
    for (const [body, approve, reason] of [['synthetic body', false, 'transmission_not_approved'], ['api_' + 'key = "' + 'synthetic_secret_value_1234567890"', true, 'transmission_sensitive']]) {
      const f = await fixture(t, body);
      let effects = 0;
      const run = createHerdrReview({ transport: { available: async () => { effects++; return available; }, launch: async () => { effects++; } }, fallback: async () => { effects++; } });
      const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'run'), host: 'claude' };
      const outcome = await guardedReviewPr(options, { request: f.request, run, lockRoot: path.join(f.root, 'locks'), approveTransmission: approve ? async m => m.sha256 : undefined });
      assert.equal(outcome.reason, reason);
      assert.equal(effects, 0);
    }
  }
});

test('unavailable herdr falls back once while uncertain launch retains both claims', async t => {
  for (const available of [false, true]) {
    const f = await fixture(t);
    let launches = 0, fallbacks = 0;
    const run = createHerdrReview({ transport: { available: async () => available, launch: async () => { launches++; throw new Error('uncertain'); } }, fallback: async prompt => {
      fallbacks++;
      const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
      return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
    } });
    const lockRoot = path.join(f.root, 'locks');
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'run'), host: 'claude' };
    const outcome = await reviewPr(options, { request: f.request, run, lockRoot });
    assert.equal(outcome.state, available ? 'hold' : 'completed');
    assert.equal(launches, available ? 1 : 0);
    assert.equal(fallbacks, available ? 0 : 1);
    if (available) {
      assert.equal(outcome.reason, 'agent_exit_unconfirmed');
      assert.equal((await readdir(lockRoot)).length, 1);
      assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
    }
  }
});

test('standalone skill imports its vendored runner', async t => {
  const f = await fixture(t);
  const standalone = path.join(f.root, 'standalone');
  await cp(path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..'), standalone, { recursive: true });
  const cli = path.join(standalone, 'scripts/pr-review.mjs');
  const snapshot = path.join(f.root, 'snapshot.json');
  await writeFile(snapshot, JSON.stringify({ target: { repo: 'owner/repo', number: 17 } }));
  const out = JSON.parse(execFileSync(process.execPath, [cli, 'check', snapshot], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, PATH: '/nonexistent' } }));
  assert.equal(out.status, 'unavailable');
});


test('requires independent blocker rationale and structured verification', () => {
  const snapshot = { target: {}, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: 'rules' }, fileContexts: [{ path: 'a', status: 'available' }], linkedIssues: { status: 'complete', scope: 'github_closing_references', issues: [], errors: [] } };
  const findings = [
    { severity: 'high', content: 'risk', blocking: { status: 'nonblocking', reason: 'mitigated' } },
    { severity: 'low', content: 'required fix', blocking: { status: 'blocking', reason: 'required policy' } },
  ];
  const report = buildReport(snapshot, { coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] }, findings, assessment: { executed_evidence: ['run tests', { source: 'CI', command: 'npm test', result: 'passed' }], planned_verification: [{ source: 'PR', plan: 'run tests' }] } }, { status: 'current' });
  assert.equal(report.risk.level, 'unknown');
  assert.deepEqual(report.blocking.findings, [findings[1]]);
  assert.deepEqual(report.verification.executed, [{ source: 'CI', command: 'npm test', result: 'passed' }]);
  assert.deepEqual(report.verification.planned, [{ source: 'PR', plan: 'run tests' }]);
  const unknown = buildReport(snapshot, { coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] }, findings: [{ severity: 'high' }], assessment: { executed_evidence: ['run tests'] } }, { status: 'current' });
  assert.equal(unknown.blocking.status, 'unknown');
  assert.ok(unknown.verification.missing.includes('No actual verification evidence identified'));
  assert.ok(unknown.verification.missing.includes('Invalid execution evidence omitted'));
  const nonblocking = buildReport(snapshot, { coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] }, findings: [findings[0]], assessment: { executed_evidence: [{ source: 'CI', command: 'npm test', result: 'passed' }] } }, { status: 'current' });
  assert.equal(nonblocking.blocking.status, 'none_identified');
  assert.equal(nonblocking.labelPreview.nextAction, 'human-decision');
});

test('unknown blocking rationale remains unknown in a complete report', () => {
  const snapshot = { target: {}, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: 'rules' }, fileContexts: [{ path: 'a', status: 'available' }], linkedIssues: { status: 'complete', issues: [], errors: [] } };
  const coverage = { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] };
  const assessment = { executed_evidence: [{ source: 'CI', command: 'npm test', result: 'passed' }] };
  for (const status of ['nonblocking', 'blocking']) {
    for (const reason of ['unknown', ' UNKNOWN ', '', '   ']) {
      const finding = { severity: 'low', content: 'needs review', blocking: { status, reason } };
      const report = buildReport(snapshot, { coverage, findings: [finding], assessment }, { status: 'current' });
      assert.equal(report.completeness, 'complete');
      assert.equal(report.blocking.status, 'unknown');
      assert.equal(report.labelPreview.nextAction, 'needs-evidence-or-review');
      assert.deepEqual(report.findings, [finding]);
    }
  }
  const blocker = { severity: 'high', content: 'broken', blocking: { status: 'blocking', reason: 'required fix' } };
  const uncertain = { severity: 'low', content: 'needs review', blocking: { status: 'nonblocking', reason: 'unknown' } };
  const report = buildReport(snapshot, { coverage, findings: [uncertain, blocker], assessment }, { status: 'current' });
  assert.equal(report.blocking.status, 'present');
  assert.deepEqual(report.blocking.findings, [blocker]);
  assert.equal(report.labelPreview.nextAction, 'resolve-blockers');
});

test('requires review of failed or uncertain verification without losing its evidence', () => {
  const snapshot = { target: {}, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: 'rules' }, fileContexts: [{ path: 'a', status: 'available' }], linkedIssues: { status: 'complete', scope: 'github_closing_references', issues: [], errors: [] } };
  const coverage = { total_files: 1, reviewed_files: 1, reviewed_paths: ['a'], skipped_files: [] };
  const blocker = { severity: 'high', content: 'broken behavior', blocking: { status: 'blocking', reason: 'required fix' } };
  const uncertainFinding = { severity: 'low', content: 'needs review' };
  const nonblocker = { severity: 'low', content: 'mitigated', blocking: { status: 'nonblocking', reason: 'not a required fix' } };
  const evidence = result => ({ source: 'CI', command: 'npm test', result });
  const makeReport = (executed, findings = []) => buildReport(snapshot, { coverage, findings, assessment: { executed_evidence: executed } }, { status: 'current' });

  const passed = makeReport([evidence('passed')]);
  assert.equal(passed.blocking.status, 'none_identified');
  assert.equal(passed.labelPreview.nextAction, 'human-decision');
  assert.equal(makeReport([evidence('passed')], [uncertainFinding]).blocking.status, 'unknown');
  assert.equal(makeReport([evidence('passed')], [blocker]).blocking.status, 'present');

  for (const result of ['failed', 'unknown', '2 tests failed; cause not investigated']) {
    const executed = [evidence('passed'), evidence(result)];
    const report = makeReport(executed);
    assert.equal(report.blocking.status, 'unknown');
    assert.equal(report.labelPreview.nextAction, 'needs-evidence-or-review');
    assert.deepEqual(report.card.actualVerification, executed);
    assert.deepEqual(report.verification.executed, executed);
    assert.ok(report.card.missingEvidence.includes('Verification outcome or impact requires review'));
    assert.equal(makeReport(executed, [uncertainFinding]).blocking.status, 'unknown');
    assert.equal(makeReport(executed, [nonblocker]).blocking.status, 'unknown');
    const withBlocker = makeReport(executed, [blocker]);
    assert.equal(withBlocker.blocking.status, 'present');
    assert.deepEqual(withBlocker.blocking.findings, [blocker]);
    assert.equal(withBlocker.labelPreview.nextAction, 'resolve-blockers');
    assert.deepEqual(withBlocker.card.actualVerification, executed);
  }
});

test('review uses a shared PR lock across bare repositories until the reviewer exits', async t => {
  const f = await fixture(t);
  const second = path.join(f.root, 'bare-2');
  execFileSync('git', ['clone', '-q', '--bare', f.work, second]);
  const lockRoot = path.join(f.root, 'locks');
  let started, finish;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    started();
    await new Promise(resolve => { finish = resolve; });
    return { ok: true, agentExited: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  const options = (workspacePath, name) => ({ target: 17, repo: 'owner/repo', workspacePath, runDirectory: path.join(f.root, name), host: 'claude' });
  const first = reviewPr(options(f.bare, 'actual-a'), { request: f.request, run, lockRoot });
  await startedPromise;
  const conflict = await reviewPr(options(second, 'actual-b'), { request: f.request, run, lockRoot });
  assert.equal(conflict.reason, 'launch_conflict');
  finish();
  const done = await first;
  assert.equal(done.state, 'completed');
  assert.equal((await readFile(done.reportPath, 'utf8')).includes('a.txt'), true);
  assert.deepEqual(await readdir(lockRoot), []);
});

test('review rejects unexpected tools, MCP servers and tool events without publishing a report', async t => {
  const f = await fixture(t);
  const inits = [
    { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [] },
    { type: 'system', subtype: 'init', tools: [], mcp_servers: [{ name: 'unexpected' }] },
    { type: 'system', subtype: 'init', tools: [], mcp_servers: [] },
  ];
  for (const [i, init] of inits.entries()) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `actual-${i}`), host: 'claude' };
    const run = async prompt => {
      const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
      const events = [init];
      if (i === 2) events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } });
      events.push({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) });
      return { ok: true, agentExited: true, stdout: events.map(JSON.stringify).join('\n') };
    };
    const outcome = await reviewPr(options, { request: f.request, run, lockRoot: path.join(f.root, 'locks') });
    assert.equal(outcome.reason, 'review_boundary_unverified');
    await assert.rejects(readFile(path.join(options.runDirectory, 'report.json')), { code: 'ENOENT' });
  }
});

test('fixed reviewer input and report retain linked issue criteria and flag later edits', async t => {
  const f = await fixture(t);
  let updatedAt = '2026-01-01T00:00:00Z';
  const request = async input => input.path === 'graphql' ? { data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: 1, nodes: [{ number: 25, title: 'Linked', body: '## 완료 기준\n- [ ] 결과 확인', url: 'https://github.com/owner/repo/issues/25', updatedAt, repository: { nameWithOwner: 'owner/repo' } }], pageInfo: { hasNextPage: false, endCursor: null } } } } } } : f.request(input);
  let reviewerInput;
  const run = async prompt => {
    reviewerInput = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    updatedAt = '2026-01-02T00:00:00Z';
    return { ok: true, agentExited: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(reviewerInput)) })].join('\n') };
  };
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'linked-run'), host: 'claude' };
  const outcome = await reviewPr(options, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(outcome.state, 'completed');
  const snapshot = JSON.parse(await readFile(path.join(options.runDirectory, 'snapshot.json')));
  const persisted = JSON.parse(await readFile(path.join(options.runDirectory, 'request.json')));
  const report = JSON.parse(await readFile(outcome.reportPath));
  for (const linked of [snapshot.linkedIssues, persisted.input.snapshot.linkedIssues, reviewerInput.input.snapshot.linkedIssues, report.linkedIssues]) {
    assert.deepEqual(linked.issues[0].acceptanceCriteria, ['## 완료 기준\n- [ ] 결과 확인']);
  }
  assert.equal(report.linkedIssuesFreshness, 'stale');
  assert.ok(report.verification.missing.includes('Linked issue recheck: stale'));
  assert.equal(report.blocking.status, 'unknown');
});

test('preparation does not reserve separate bare repositories', async t => {
  const f = await fixture(t);
  const second = path.join(f.root, 'bare-2');
  execFileSync('git', ['clone', '-q', '--bare', f.work, second]);
  const prepare = (workspacePath, run) => prepareReview({ target: 17, repo: 'owner/repo', workspacePath, runDirectory: path.join(f.root, run), host: 'claude' }, { request: f.request });
  const outcomes = await Promise.all([prepare(f.bare, 'run-a'), prepare(second, 'run-b')]);
  assert.deepEqual(outcomes.map(x => x.state), ['prepared', 'prepared']);
  for (const bare of [f.bare, second]) await assert.rejects(readFile(path.join(bare, '.issue', 'review-runner', 'active', 'request.json')), { code: 'ENOENT' });
});

test('a runner reservation conflict releases only this PR claim and allows retry', async t => {
  const f = await fixture(t);
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const existing = await legacyReservation(f, options('existing'));
  const lockRoot = path.join(f.root, 'locks');
  let calls = 0;
  const run = async prompt => {
    calls++;
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  assert.equal((await reviewPr(options('conflict'), { request: f.request, run, lockRoot })).reason, 'launch_conflict');
  assert.equal(calls, 0);
  assert.deepEqual(await readdir(lockRoot), []);
  assert.equal((await finalizeReview(existing.requestPath, existing.token, { agentExited: true, request: f.request })).state, 'failed');
  assert.equal((await reviewPr(options('retry'), { request: f.request, run, lockRoot })).state, 'completed');
  assert.equal(calls, 1);
});

test('excludes issue evidence from transmission and marks partial coverage', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.work, '.issue', '467'), { recursive: true });
  await writeFile(path.join(f.work, '.issue', '467', 'evidence.txt'), 'evidence\n');
  git(f.work, 'add', '.issue'); git(f.work, 'commit', '-qm', 'evidence');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', f.base, head], { encoding: 'utf8' });
  f.setMetadata({ changed_files: 2, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: '.issue/467/evidence.txt', additions: 1, deletions: 0 }, { filename: 'a.txt', additions: 1, deletions: 1 }] : f.request(input);
  let sent;
  const run = async prompt => {
    assert.doesNotMatch(prompt, /\.issue\/467\/evidence\.txt|evidence\\n/);
    sent = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const response = result(sent, { risk: { level: 'high', basis: 'Changed behavior impacts authentication' } });
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const reviewed = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'issue-review'), host: 'claude' }, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(reviewed.state, 'completed');
  assert.match(sent.input.snapshot.diff, /a\.txt/);
  assert.equal(sent.input.preview.reviewable_count, 1);
  assert.equal(sent.input.excludedFileCount, 1);
  const report = JSON.parse(await readFile(reviewed.reportPath));
  assert.equal(report.reviewScope, 'partial');
  assert.equal(reviewed.reviewScope, 'partial');
  assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(report.coverage.skipped_files, [{ path: '.issue/467/evidence.txt', reason: 'excluded from transmission by policy' }]);
  assert.equal(report.risk.level, 'unknown');
  assert.equal(report.observedRisk.level, 'high');
});

test('excludes both sides of a rename crossing the issue boundary', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.work, '.issue'), { recursive: true });
  await writeFile(path.join(f.work, '.issue', 'evidence.txt'), 'private evidence marker\n');
  git(f.work, 'add', '.issue'); git(f.work, 'commit', '-qm', 'base evidence');
  const base = git(f.work, 'rev-parse', 'HEAD');
  git(f.work, 'mv', '.issue/evidence.txt', 'public.txt');
  await writeFile(path.join(f.work, 'a.txt'), 'changed\n');
  git(f.work, 'add', '.'); git(f.work, 'commit', '-qm', 'rename evidence');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', '-M', base, head], { encoding: 'utf8' });
  f.setMetadata({ changed_files: 2, base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: 'public.txt', previous_filename: '.issue/evidence.txt', additions: 0, deletions: 0 }, { filename: 'a.txt', additions: 1, deletions: 1 }] : f.request(input);
  const run = async prompt => {
    assert.doesNotMatch(prompt, /\.issue\/evidence|public\.txt|private evidence marker/);
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    assert.equal(data.input.excludedFileCount, 2);
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  const reviewed = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'renamed'), host: 'claude' }, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(reviewed.state, 'completed');
  const report = JSON.parse(await readFile(reviewed.reportPath));
  assert.equal(report.completeness, 'incomplete');
  assert.deepEqual(new Set(report.coverage.skipped_files.map(file => file.path)), new Set(['.issue/evidence.txt', 'public.txt']));
});

test('issue exclusion does not bypass sensitive source checks', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.work, '.issue', '467'), { recursive: true });
  await writeFile(path.join(f.work, '.issue', '467', 'evidence.txt'), 'private evidence\n');
  await writeFile(path.join(f.work, 'a.txt'), 'password = synthetic_private_value_123456\n');
  git(f.work, 'add', '.'); git(f.work, 'commit', '-qm', 'evidence and secret');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', f.base, head], { encoding: 'utf8' });
  f.setMetadata({ changed_files: 2, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: '.issue/467/evidence.txt', additions: 1, deletions: 0 }, { filename: 'a.txt', additions: 1, deletions: 1 }] : f.request(input);
  let approvals = 0, runs = 0;
  const reviewed = await guardedReviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'secret-review'), host: 'claude' }, { request, lockRoot: path.join(f.root, 'locks'), approveTransmission: async () => { approvals++; }, run: async () => { runs++; } });
  assert.equal(reviewed.reason, 'transmission_sensitive');
  assert.equal(approvals, 0);
  assert.equal(runs, 0);
});

test('issue-only changes do not launch a review', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.work, '.issue'), { recursive: true });
  await writeFile(path.join(f.work, '.issue', 'evidence.txt'), 'private evidence\n');
  git(f.work, 'add', '.issue'); git(f.work, 'commit', '-qm', 'evidence');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', f.head, head], { encoding: 'utf8' });
  f.setMetadata({ changed_files: 1, base: { sha: f.head, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: '.issue/evidence.txt', additions: 1, deletions: 0 }] : f.request(input);
  let runs = 0;
  const reviewed = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'issue-only'), host: 'claude' }, { request, lockRoot: path.join(f.root, 'locks'), run: async () => { runs++; } });
  assert.equal(reviewed.reason, 'no_reviewable_files');
  assert.equal(runs, 0);
});

test('oversized fixed file context is forcibly skipped even if the reviewer claims coverage', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.work, 'a.txt'), 'x'.repeat(1024 * 1024 + 1));
  git(f.work, 'commit', '-qam', 'large base');
  const base = git(f.work, 'rev-parse', 'HEAD');
  execFileSync('chmod', ['+x', path.join(f.work, 'a.txt')]);
  git(f.work, 'add', 'a.txt'); git(f.work, 'commit', '-qm', 'mode');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', base, head], { encoding: 'utf8' });
  f.setMetadata({ base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: 'a.txt', additions: 0, deletions: 0 }] : f.request(input);
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    assert.equal(data.input.fileContexts[0].status, 'unavailable');
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  const reviewed = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'large'), host: 'claude' }, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(reviewed.completeness, 'incomplete');
  const report = JSON.parse(await readFile(reviewed.reportPath));
  assert.deepEqual(report.coverage.reviewed_paths, []);
  assert.deepEqual(report.coverage.skipped_files, [{ path: 'a.txt', reason: 'file context exceeds limit' }]);
});

test('PR findings must identify a real line in a reviewed fixed file', async t => {
  const f = await fixture(t);
  for (const [i, finding, expected] of [
    [{ path: 'missing.js', side: 'head', start_line: 1, end_line: 1 }, 'failed'],
    [{ path: 'a.txt', side: 'head', start_line: 999999, end_line: 999999 }, 'failed'],
    [{ path: 'a.txt', start_line: 1, end_line: 1 }, 'failed'],
    [{ path: 'a.txt', side: 'other', start_line: 1, end_line: 1 }, 'failed'],
    [{ path: 'a.txt', side: 'base', start_line: 1, end_line: 1 }, 'completed'],
    [{ path: 'a.txt', side: 'head', start_line: 1, end_line: 1 }, 'completed'],
  ].map((item, i) => [i, ...item])) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `location-${i}`), host: 'claude' };
    const launched = await legacyReservation(f, options);
    const req = JSON.parse(await readFile(launched.requestPath));
    await writeFile(req.resultPath, JSON.stringify(result(req, { findings: [{ ...finding, severity: 'low', content: 'problem', category: 'bug' }] })));
    assert.equal((await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request: f.request })).state, expected);
  }
});

test('prelaunch exceptions do not leave the PR lock', async t => {
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  for (const [i, overrides] of [
    { writeOwner: async () => { throw new Error('owner write failed'); } },
    { writeOwner: async (file, data) => { await writeFile(file, data.slice(0, 12)); throw new Error('partial owner write'); } },
    { collectContexts: async () => { throw new Error('context failed'); } },
  ].entries()) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `prelaunch-${i}`), host: 'claude' };
    await assert.rejects(reviewPr(options, { request: f.request, lockRoot, ...overrides }));
    assert.deepEqual(await readdir(lockRoot), []);
  }
});

test('prelaunch cleanup retains a claim with unknown ownership', async t => {
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'foreign-owner'), host: 'claude' };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, writeOwner: async file => { await writeFile(file, 'foreign'); throw new Error('owner changed'); } });
  assert.equal(outcome.reason, 'pr_claim_release_failed');
  assert.equal((await readdir(lockRoot)).length, 1);
});

test('checks each finding line against its selected fixed version', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.work, 'a.txt'), 'one\ntwo\nthree\nfour\n');
  git(f.work, 'commit', '-qam', 'long base');
  const base = git(f.work, 'rev-parse', 'HEAD');
  await writeFile(path.join(f.work, 'a.txt'), 'one\n');
  git(f.work, 'commit', '-qam', 'short head');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', base, head], { encoding: 'utf8' });
  f.setMetadata({ base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } }, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: 'a.txt', additions: 0, deletions: 3 }] : f.request(input);
  for (const [i, [side, line, expected]] of [['base', 4, 'completed'], ['head', 4, 'failed'], ['base', 5, 'failed'], ['head', 1, 'completed']].entries()) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `deleted-${i}`), host: 'claude' };
    const launched = await legacyReservation(f, options, request);
    const req = JSON.parse(await readFile(launched.requestPath));
    await writeFile(req.resultPath, JSON.stringify(result(req, { findings: [{ path: 'a.txt', side, start_line: line, end_line: line, severity: 'low', content: 'problem', category: 'bug' }] })));
    assert.equal((await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request })).state, expected);
  }
});

test('base finding lines refer to merge-base, not the advanced base tip', async t => {
  const f = await fixture(t);
  git(f.work, 'checkout', '-q', '--detach', f.base);
  await writeFile(path.join(f.work, 'a.txt'), 'old\nbase-only\n');
  git(f.work, 'commit', '-qam', 'advance base');
  const advancedBase = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, advancedBase);
  f.setMetadata({ base: { sha: advancedBase, ref: 'main', repo: { full_name: 'owner/repo' } } });
  for (const [i, [line, expected]] of [[1, 'completed'], [2, 'failed']].entries()) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `merge-base-${i}`), host: 'claude' };
    const launched = await legacyReservation(f, options);
    const req = JSON.parse(await readFile(launched.requestPath));
    assert.equal(req.input.preview.merge_base, f.base);
    await writeFile(req.resultPath, JSON.stringify(result(req, { findings: [{ path: 'a.txt', side: 'base', start_line: line, end_line: line, severity: 'low', content: 'problem', category: 'bug' }] })));
    assert.equal((await finalizeReview(launched.requestPath, launched.token, { agentExited: true, request: f.request })).state, expected);
  }
});

test('does not report completion when PR lock ownership changes', async t => {
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const [claim] = await readdir(lockRoot);
    await writeFile(path.join(lockRoot, claim, 'owner.json'), 'foreign');
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  const outcome = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'owner-changed'), host: 'claude' }, { request: f.request, run, lockRoot });
  assert.equal(outcome.state, 'hold');
  assert.equal(outcome.reason, 'pr_claim_release_failed');
  assert.equal((await readdir(lockRoot)).length, 1);
});

test('reports lock filesystem failures without removing the claim', async t => {
  const f = await fixture(t);
  for (const method of ['lstat', 'readdir', 'readFile', 'rm']) {
    const lockRoot = path.join(f.root, `locks-${method}`);
    const lockOps = { lstat, readdir, readFile, rm, [method]: async () => { throw new Error('injected failure'); } };
    const run = async prompt => {
      const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
      return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
    };
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, `lock-${method}`), host: 'claude' };
    const outcome = await reviewPr(options, { request: f.request, run, lockRoot, lockOps });
    assert.equal(outcome.state, 'hold'); assert.equal(outcome.reason, 'pr_claim_release_failed');
    assert.equal((await readdir(lockRoot)).length, 1);
    assert.ok(await readFile(path.join(options.runDirectory, 'report.json')));
  }
});

test('reviews source while skipping a binary diff with fixed object verification', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.work, 'image.bin'), Buffer.from([0, 1, 2]));
  git(f.work, 'add', 'image.bin'); git(f.work, 'commit', '-qm', 'binary');
  const head = git(f.work, 'rev-parse', 'HEAD');
  git(f.bare, 'fetch', f.work, head); git(f.bare, 'update-ref', 'HEAD', head);
  const diff = execFileSync('git', ['-C', f.work, 'diff', f.base, head], { encoding: 'utf8' });
  f.setMetadata({ changed_files: 2, head: { sha: head, repo: { full_name: 'fork/repo' } } });
  const request = async input => input.path.includes('/compare/') ? diff : input.path.includes('/files?') ? [{ filename: 'a.txt', additions: 1, deletions: 1 }, { filename: 'image.bin', additions: 0, deletions: 0 }] : f.request(input);
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const response = { runId: data.runId, targetSha: data.targetSha, coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.txt', 'image.bin'], skipped_files: [] }, findings: [] };
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const outcome = await reviewPr({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'binary'), host: 'claude' }, { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(outcome.state, 'completed'); assert.equal(outcome.completeness, 'incomplete');
  const report = JSON.parse(await readFile(outcome.reportPath));
  assert.deepEqual(report.coverage.reviewed_paths, ['a.txt']);
  assert.deepEqual(report.coverage.skipped_files, [{ path: 'image.bin', reason: 'binary or non-UTF-8 file' }]);
  for (const [name, raw] of [['binary-tampered', diff.replace('Binary files /dev/null and b/image.bin differ', 'Binary files /dev/null and b/wrong.bin differ')], ['source-truncated', diff.replace('+new\n', '')], ['binary-omitted', diff.slice(0, diff.indexOf('diff --git a/image.bin'))]]) {
    const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' };
    const held = await prepareReview(options, { request: input => input.path.includes('/compare/') ? raw : request(input) });
    assert.equal(held.reason, 'snapshot_incomplete');
  }
});

function requireNamespace(t) {
  try { execFileSync('bwrap', ['--unshare-pid', '--dev-bind', '/', '/', '--', '/bin/true'], { stdio: 'ignore' }); }
  catch { t.skip('PID namespace unavailable'); return false; }
  return true;
}

test('detached reviewer descendant retains the claim until it exits', async t => {
  if (!requireNamespace(t)) return;
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-detached-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  const marker = path.join(root, 'still-running');
  const child = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 150); setTimeout(() => {}, 3000);`;
  await writeFile(binary, `#!${process.execPath}\nconst c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { detached: true, stdio: 'ignore' }); c.unref(); setTimeout(() => {}, 100);\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 800, binary);
  assert.equal(outcome.agentExited, false);
  assert.equal(outcome.ok, false);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await readFile(marker, 'utf8'), 'alive');
});

test('normal completion waits for an escaped descendant to finish', async t => {
  if (!requireNamespace(t)) return;
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-descendant-finish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  const marker = path.join(root, 'finished');
  const child = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'finished'), 250)`;
  await writeFile(binary, `#!${process.execPath}\nconst c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { detached: true, stdio: 'ignore' }); c.unref(); setTimeout(() => {}, 100);\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 5000, binary);
  assert.equal(await readFile(marker, 'utf8'), 'finished');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.agentExited, true);
});

test('normal reviewer exit is confirmed after namespace closure', async t => {
  if (!requireNamespace(t)) return;
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-normal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  await writeFile(binary, `#!${process.execPath}\nprocess.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] })));\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 5000, binary);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.agentExited, true);
});

test('failed reviewer exit releases both reservations and permits retry', async t => {
  if (!requireNamespace(t)) return;
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const run = (input, cwd) => runClaude(input, cwd, 5000, '/bin/false');
  for (const name of ['failed-review', 'failed-retry']) {
    const outcome = await reviewPr(options(name), { request: f.request, lockRoot, run });
    assert.deepEqual(outcome, { state: 'failed', reason: 'review_boundary_unverified' });
    assert.deepEqual(await readdir(lockRoot), []);
    await assert.rejects(lstat(path.join(f.bare, '.issue', 'review-runner', 'active')), { code: 'ENOENT' });
  }
});

test('failed reviewer waits for detached descendant before confirming exit', async t => {
  if (!requireNamespace(t)) return;
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-failed-descendant-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  const marker = path.join(root, 'finished');
  const child = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'finished'), 250)`;
  await writeFile(binary, `#!${process.execPath}\nconst c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { detached: true, stdio: 'ignore' }); c.unref(); setTimeout(() => process.exit(1), 100);\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 5000, binary);
  assert.equal(await readFile(marker, 'utf8'), 'finished');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.agentExited, true);
});

test('failed reviewer with a closed input pipe still confirms exit', async t => {
  if (!requireNamespace(t)) return;
  const outcome = await runClaude('x'.repeat(1024 * 1024), os.tmpdir(), 5000, '/bin/false');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.agentExited, true);
});

test('failed reviewer cannot release a changed fallback token', async t => {
  if (!requireNamespace(t)) return;
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'changed-token-failure'), host: 'claude' };
  const tokenPath = path.join(f.bare, '.issue', 'review-runner', 'active', 'fallback-token');
  const run = async (input, cwd) => {
    const outcome = await runClaude(input, cwd, 5000, '/bin/false');
    await writeFile(tokenPath, 'another token');
    return outcome;
  };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run });
  assert.deepEqual(outcome, { state: 'hold', reason: 'fallback_result_invalid' });
  assert.equal(await readFile(tokenPath, 'utf8'), 'another token');
  assert.equal((await readdir(lockRoot)).length, 1);
});

test('failed reviewer cannot release a changed shared owner', async t => {
  if (!requireNamespace(t)) return;
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'changed-owner-failure'), host: 'claude' };
  const run = async (input, cwd) => {
    const outcome = await runClaude(input, cwd, 5000, '/bin/false');
    const [claim] = await readdir(lockRoot);
    await writeFile(path.join(lockRoot, claim, 'owner.json'), 'another owner');
    return outcome;
  };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run });
  assert.equal(outcome.reason, 'pr_claim_release_failed');
  const [claim] = await readdir(lockRoot);
  assert.equal(await readFile(path.join(lockRoot, claim, 'owner.json'), 'utf8'), 'another owner');
});

test('manual exit assertion cannot release an unproven reservation', async t => {
  const f = await fixture(t);
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'manual-assertion'), host: 'claude' };
  const reservation = await legacyReservation(f, options);
  const cli = new URL('./pr-review.mjs', import.meta.url);
  const stdout = execFileSync(process.execPath, [cli.pathname, 'finish', reservation.requestPath, reservation.token, '--agent-exited'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(stdout), { state: 'hold', reason: 'agent_exit_unconfirmed' });
  assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
});

test('missing namespace launcher cannot confirm reviewer exit', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-no-bwrap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const moduleUrl = new URL('./pr-review.mjs', import.meta.url).href;
  const program = `import { runClaude } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(await runClaude('input', ${JSON.stringify(root)}, 500, '/bin/true')));`;
  const runWithoutBwrap = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', program], { env: { ...process.env, PATH: root }, encoding: 'utf8' }));
  const execution = runWithoutBwrap();
  assert.equal(execution.ok, false);
  assert.equal(execution.agentExited, false);
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'missing-bwrap'), host: 'claude' };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run: async () => runWithoutBwrap() });
  assert.equal(outcome.reason, 'agent_exit_unconfirmed');
  assert.equal((await readdir(lockRoot)).length, 1);
  assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
});

test('reviewer timeout does not hang on an inherited pipe', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-descendant-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  await writeFile(binary, `#!${process.execPath}\nrequire('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'inherit'}); setInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const outcome = await Promise.race([runClaude('input', root, 150, binary), new Promise(resolve => setTimeout(() => resolve('hung'), 3000))]);
  assert.notEqual(outcome, 'hung');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.agentExited, false);
});

test('reviewer exit with a surviving process group remains unconfirmed', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-group-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  await writeFile(binary, `#!${process.execPath}\nconst c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:'ignore'}); c.unref();\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 3000, binary);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.agentExited, false);
});

test('reviewer timeout retains an unconfirmed exit', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'review-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = path.join(root, 'claude');
  await writeFile(binary, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const outcome = await runClaude('input', root, 150, binary);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.agentExited, false);
  const { githubRequest } = await import('./pr-snapshot.mjs');
  await assert.rejects(githubRequest({ path: 'repos/owner/repo', timeoutMs: 150, binary }), error => error.signal === 'SIGKILL');
});

test('an actual timed-out reviewer retains both reservations', async t => {
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const binary = path.join(f.root, 'claude-timeout');
  await writeFile(binary, `#!${process.execPath}\nrequire('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:'inherit'}); setInterval(() => {}, 1000);\n`, { mode: 0o755 });
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'actual-timeout'), host: 'claude' };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run: (input, cwd) => runClaude(input, cwd, 200, binary) });
  assert.equal(outcome.reason, 'agent_exit_unconfirmed');
  assert.equal((await readdir(lockRoot)).length, 1);
  assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
});

test('escaped live reviewer descendant retains both reservations', async t => {
  if (!requireNamespace(t)) return;
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const binary = path.join(f.root, 'claude-detached');
  await writeFile(binary, `#!${process.execPath}\nconst c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); c.unref(); setTimeout(() => {}, 100);\n`, { mode: 0o755 });
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'escaped-descendant'), host: 'claude' };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run: (input, cwd) => runClaude(input, cwd, 500, binary) });
  assert.equal(outcome.reason, 'agent_exit_unconfirmed');
  assert.equal((await readdir(lockRoot)).length, 1);
  assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
});

test('unconfirmed reviewer exit retains both reservations', async t => {
  const f = await fixture(t);
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'unconfirmed'), host: 'claude' };
  const outcome = await reviewPr(options, { request: f.request, lockRoot, run: async () => ({ ok: false }) });
  assert.equal(outcome.reason, 'agent_exit_unconfirmed');
  assert.equal((await readdir(lockRoot)).length, 1);
  assert.ok(await readFile(path.join(f.bare, '.issue', 'review-runner', 'active', 'request.json')));
});

test('criteria require individual evidence and linked issue changes make checks stale', async t => {
  const f = await fixture(t);
  let updatedAt = '2026-01-01';
  const request = async input => input.path === 'graphql' ? { data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: 1, nodes: [{ number: 25, title: 'Linked', body: '## Acceptance criteria\n- [ ] First\n- [ ] Second', url: 'https://github.com/owner/repo/issues/25', updatedAt, repository: { nameWithOwner: 'owner/repo' } }], pageInfo: { hasNextPage: false, endCursor: null } } } } } } : f.request(input);
  let evaluation = [];
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const response = result(data, { assessment: { executed_evidence: [{ source: 'CI', command: 'test', result: 'passed' }], criteria_evaluations: evaluation } });
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(response) })].join('\n') };
  };
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const first = await reviewPr(options('missing-criteria'), { request, run, lockRoot: path.join(f.root, 'locks') });
  const report = JSON.parse(await readFile(first.reportPath));
  assert.equal(report.completeness, 'incomplete');
  assert.equal(report.reviewScope, 'full');
  assert.equal(first.reviewScope, 'full');
  assert.equal(report.blocking.status, 'unknown');
  assert.deepEqual(report.verification.criteriaEvaluations.map(item => item.status), ['unknown', 'unknown']);
  evaluation = [0, 1].map(index => ({ issue: 'owner/repo#25', index, status: 'met', evidence: `a.txt line ${index + 1}` }));
  const second = await reviewPr(options('criteria-met'), { request, run, lockRoot: path.join(f.root, 'locks') });
  assert.equal(second.completeness, 'complete');
  updatedAt = '2026-01-02';
  const { checkPrSnapshot } = await import('./pr-snapshot.mjs');
  const checked = await checkPrSnapshot(JSON.parse(await readFile(second.reportPath)).snapshot, { request });
  assert.equal(checked.status, 'stale');
  assert.equal(checked.linkedIssuesFreshness, 'stale');
});


test('approval displays routing without exposing endpoint credentials or environment secrets', async t => {
  const f = await fixture(t);
  const saved = {...process.env};
  await writeFile(path.join(f.root, 'actual-cli'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  await symlink(path.join(f.root, 'actual-cli'), path.join(f.root, 'claude'));
  await writeFile(path.join(f.root, 'actual-wrapper'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  await symlink(path.join(f.root, 'actual-wrapper'), path.join(f.root, 'bwrap'));
  process.env.PATH = `${f.root}:${saved.PATH}`;
  process.env.CLAUDE_CONFIG_DIR = path.join(f.root, 'custom-config');
  process.env.ANTHROPIC_BASE_URL = 'https://user:SYNTHETIC_PASSWORD@example.invalid/private?token=SYNTHETIC_TOKEN';
  process.env.ANTHROPIC_API_KEY = 'SYNTHETIC_API_SECRET';
  let shown;
  try {
    const out = await guardedReviewPr({target:17,repo:'owner/repo',workspacePath:f.bare,runDirectory:path.join(f.root,'route'),host:'claude'}, {
      request:f.request, lockRoot:path.join(f.root,'locks'), approveTransmission:async manifest => { shown = manifest; return ''; },
    });
    assert.equal(out.reason, 'transmission_not_approved');
    assert.ok(shown.routing);
    assert.equal(shown.routing.cli, path.join(f.root, 'actual-cli'));
    assert.equal(shown.routing.wrapper, path.join(f.root, 'actual-wrapper'));
    assert.equal(shown.routing.home, process.env.HOME);
    assert.equal(shown.routing.configDirectory, path.join(f.root, 'custom-config'));
    assert.match(JSON.stringify(shown.routing), /herdr/i);
    assert.match(JSON.stringify(shown.routing), /endpoint/i);
    const persisted = await readFile(path.join(f.root,'route','transmission.json'),'utf8');
    for (const value of ['SYNTHETIC_PASSWORD','SYNTHETIC_TOKEN','SYNTHETIC_API_SECRET']) {
      assert.equal(JSON.stringify(shown).includes(value), false);
      assert.equal(persisted.includes(value), false);
    }
  } finally { for (const key of ['PATH','CLAUDE_CONFIG_DIR','ANTHROPIC_BASE_URL','ANTHROPIC_API_KEY']) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
});

test('approval identifies custom endpoint hosts without exposing URL components', async t => {
  const f = await fixture(t);
  const previous = process.env.ANTHROPIC_BASE_URL;
  const privateParts = ['synthetic-user', 'synthetic-password', 'synthetic-path', 'synthetic-query'];
  const cases = [
    [`https://${privateParts[0]}:${privateParts[1]}@alpha.example:8443/${privateParts[2]}?x=${privateParts[3]}`, 'alpha.example:8443'],
    ['https://beta.example', 'beta.example'],
    ['http://[2001:db8::1]:8080/private', '[2001:db8::1]:8080'],
    ['https://api.anthropic.com/v1', 'https://api.anthropic.com'],
    ['not a url with synthetic-private-data', null],
    ['file:///synthetic-private-data', null],
    ['https://example.com:99999/synthetic-private-data', null],
    ['https:synthetic-private-data', null],
    ['https://[2001:db8::2]/private#synthetic-private-data', '[2001:db8::2]'],
  ];
  try {
    for (const [index, [url, expected]] of cases.entries()) {
      process.env.ANTHROPIC_BASE_URL = url;
      let shown;
      const runDirectory = path.join(f.root, `endpoint-${index}`);
      const out = await guardedReviewPr({target:17,repo:'owner/repo',workspacePath:f.bare,runDirectory,host:'claude'}, {
        request:f.request, lockRoot:path.join(f.root,'locks'), approveTransmission:async manifest => { shown = manifest; return ''; },
      });
      assert.equal(out.reason, 'transmission_not_approved');
      const persisted = JSON.parse(await readFile(path.join(runDirectory, 'transmission.json'), 'utf8'));
      assert.deepEqual(persisted.routing, shown.routing);
      if (expected) assert.ok(shown.routing.endpoint.includes(expected), shown.routing.endpoint);
      else assert.match(shown.routing.endpoint, /invalid|redacted/i);
      for (const part of [...privateParts, 'synthetic-private-data', '/private']) {
        assert.equal(JSON.stringify(shown.routing).includes(part), false);
        assert.equal(JSON.stringify(persisted.routing).includes(part), false);
      }
    }
  } finally { if (previous === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = previous; }
});

test('missing bwrap holds before approval and releases the shared PR lock', async t => {
  const f = await fixture(t);
  const gitPath = path.resolve(execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim());
  const bin = path.resolve(f.root, 'bin');
  await mkdir(bin);
  await symlink(gitPath, path.join(bin, 'git'));
  const claude = path.join(bin, 'claude');
  await writeFile(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await access(claude, constants.X_OK);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, { PATH: bin, HOME: f.root });
  const lockRoot = path.join(f.root, 'locks');
  const options = { target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, 'before-approval'), host: 'claude' };
  let approvalCalls = 0, runnerCalls = 0;
  const outcome = await guardedReviewPr(options, {
    request: f.request, lockRoot,
    approveTransmission: async manifest => { approvalCalls++; return manifest.sha256; },
    run: async () => { runnerCalls++; },
  });
  assert.deepEqual(outcome, { state: 'hold', reason: 'routing_environment_unavailable' });
  assert.equal(approvalCalls, 0);
  assert.equal(runnerCalls, 0);
  assert.deepEqual(await readdir(lockRoot), []);
});

test('approval-time environment changes hold before invoking runner', async t => {
  const f = await fixture(t); let called = false;
  const previous = process.env.ANTHROPIC_BASE_URL;
  try {
    const out = await guardedReviewPr({target:17,repo:'owner/repo',workspacePath:f.bare,runDirectory:path.join(f.root,'route-change'),host:'claude'}, {
      request:f.request, lockRoot:path.join(f.root,'locks'), approveTransmission:async m => { process.env.ANTHROPIC_BASE_URL = 'https://synthetic.invalid'; return m.sha256; }, run:async () => { called = true; },
    });
    assert.equal(out.reason, 'routing_environment_changed');
    assert.equal(called, false);
  } finally { if (previous === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = previous; }
});

test('approval-time CLI realpath and HOME changes hold before invoking runner', async t => {
  const f = await fixture(t);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  const first = path.join(f.root, 'first'), second = path.join(f.root, 'second');
  await mkdir(first); await mkdir(second);
  for (const dir of [first, second]) await writeFile(path.join(dir, 'claude'), '#!/bin/sh\nexit 0\n', {mode:0o755});
  try {
    for (const name of ['cli', 'home']) {
      process.env.PATH = `${first}:${saved.PATH}`; process.env.HOME = saved.HOME;
      let called = false;
      const outcome = await guardedReviewPr({target:17,repo:'owner/repo',workspacePath:f.bare,runDirectory:path.join(f.root, `changed-${name}`),host:'claude'}, {
        request:f.request, lockRoot:path.join(f.root,'locks'), approveTransmission:async manifest => {
          if (name === 'cli') process.env.PATH = `${second}:${saved.PATH}`;
          else process.env.HOME = second;
          return manifest.sha256;
        }, run:async () => { called = true; },
      });
      assert.equal(outcome.reason, 'routing_environment_changed', name);
      assert.equal(called, false, name);
    }
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test('a worker routing hold releases both locks and allows retry', async t => {
  const f = await fixture(t);
  const options = name => ({ target: 17, repo: 'owner/repo', workspacePath: f.bare, runDirectory: path.join(f.root, name), host: 'claude' });
  const lockRoot = path.join(f.root, 'locks');
  const held = await reviewPr(options('routing-hold'), { request: f.request, lockRoot, run: async () => ({ stdout: '', ok: false, agentExited: false, reason: 'routing_environment_changed' }) });
  assert.deepEqual(held, { state: 'hold', reason: 'routing_environment_changed' });
  assert.deepEqual(await readdir(lockRoot), []);
  const run = async prompt => {
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    return { agentExited: true, ok: true, stdout: [JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(result(data)) })].join('\n') };
  };
  assert.equal((await reviewPr(options('routing-retry'), { request: f.request, lockRoot, run })).state, 'completed');
});
