import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { previewLabels, applyLabels } from './pr-labels.mjs';
import { collectLinkedIssues } from './linked-issues.mjs';

const base = 'a'.repeat(40), head = 'b'.repeat(40);
const linkedIssues = () => ({ status: 'complete', scope: 'github_closing_references', issues: [], errors: [] });
const report = () => ({ target: { repo: 'owner/repo', number: 12 }, base: { sha: base, ref: 'main' }, head: { sha: head }, snapshot: { target: { repo: 'owner/repo', number: 12 }, base: { sha: base, ref: 'main' }, head: { sha: head }, title: 'Title', body: 'Body', changedFiles: 1, linkedIssues: linkedIssues() }, freshness: { status: 'current' }, completeness: 'complete', reviewScope: 'full', risk: { level: 'high', basis: 'Authentication change' }, verification: { missing: [], executed: [{ source: 'CI', command: 'test', result: 'passed' }] }, blocking: { status: 'present' } });

async function fixture(labels = ['status:open', 'manual', 'risk:low', 'review:human']) {
  const lockRoot = await mkdtemp(path.join(os.tmpdir(), 'pr-labels-'));
  const state = { labels: new Set(labels), available: new Set(['risk:low', 'risk:medium', 'risk:high', 'review:human', 'review:blocked', 'review:stale']), base, baseRef: 'main', head, title: 'Title', body: 'Body', changedFiles: 1, issues: [], issueError: false, open: true, writes: [], fail: false, afterWrite: null };
  const request = async ({ path: url }) => {
    if (url === 'graphql') {
      if (state.issueError) throw new Error('unavailable');
      return { data: { repository: { pullRequest: { closingIssuesReferences: { totalCount: state.issues.length, nodes: state.issues, pageInfo: { hasNextPage: false } } } } } };
    }
    if (url.includes('/pulls/')) return { number: 12, state: state.open ? 'open' : 'closed', base: { sha: state.base, ref: state.baseRef, repo: { full_name: 'owner/repo' } }, head: { sha: state.head }, title: state.title, body: state.body, changed_files: state.changedFiles };
    if (url.includes('/issues/')) return [...state.labels].map(name => ({ name }));
    const name = decodeURIComponent(url.split('/').at(-1));
    if (!state.available.has(name)) throw new Error('label missing');
    return { name };
  };
  const write = async ({ action, label }) => {
    if (state.fail) throw new Error(['synthetic', 'secret'].join('-'));
    state.writes.push({ action, label });
    if (action === 'add') state.labels.add(label); else state.labels.delete(label);
    if (state.afterWrite) await state.afterWrite();
  };
  return { state, request, write, lockRoot, close: () => rm(lockRoot, { recursive: true, force: true }) };
}

test('preview is read only and approved apply preserves unmanaged labels; retry writes nothing', async t => {
  const f = await fixture(); t.after(f.close);
  const result = await previewLabels(report(), f);
  assert.deepEqual(result.preview.add, ['review:blocked', 'risk:high']);
  assert.deepEqual(result.preview.remove, ['review:human', 'risk:low']);
  assert.deepEqual(f.state.writes, []);
  assert.equal((await applyLabels(result.preview, result.approval, f)).status, 'success');
  assert.deepEqual([...f.state.labels].sort(), ['manual', 'review:blocked', 'risk:high', 'status:open']);
  f.state.writes.length = 0;
  assert.deepEqual(await applyLabels(result.preview, result.approval, f), { status: 'success', applied: [] });
  assert.deepEqual(f.state.writes, []);
});

test('a conflicting approval from the same baseline cannot overwrite the first result', async t => {
  const f = await fixture(['risk:low']); t.after(f.close);
  const incomplete = report(); incomplete.completeness = 'incomplete';
  const first = await previewLabels(incomplete, f);
  const second = await previewLabels(report(), f);
  assert.equal((await applyLabels(first.preview, first.approval, f)).status, 'success');
  assert.deepEqual([...f.state.labels], ['review:blocked']);
  f.state.writes.length = 0;
  assert.equal((await applyLabels(second.preview, second.approval, f)).status, 'conflict');
  assert.deepEqual([...f.state.labels], ['review:blocked']);
  assert.deepEqual(f.state.writes, []);
});

test('stale outranks blocked and clears risk, incomplete evidence also clears risk', async t => {
  const f = await fixture(); t.after(f.close);
  const staleReport = report(); staleReport.head.sha = 'c'.repeat(40); staleReport.snapshot.head.sha = staleReport.head.sha;
  const stale = await previewLabels(staleReport, f);
  assert.deepEqual(stale.preview.add, ['review:stale']);
  assert.deepEqual(stale.preview.remove, ['review:human', 'risk:low']);
  const incomplete = report(); incomplete.completeness = 'incomplete'; incomplete.blocking.status = 'unknown';
  const unknown = await previewLabels(incomplete, f);
  assert.deepEqual(unknown.preview.add, []);
  assert.deepEqual(unknown.preview.remove, ['risk:low']);
  const noEvidence = report(); noEvidence.verification.missing = ['CI unavailable'];
  const missing = await previewLabels(noEvidence, f);
  assert.deepEqual(missing.preview.add, ['review:blocked']);
  assert.deepEqual(missing.preview.remove, ['review:human', 'risk:low']);
});

test('approval binds every preview field and stale SHA prevents writes', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  for (const changed of [
    { ...preview, target: { ...preview.target, host: 'enterprise.example' } },
    { ...preview, target: { ...preview.target, repo: 'other/repo' } },
    { ...preview, target: { ...preview.target, number: 13 } },
    { ...preview, base: 'c'.repeat(40) },
    { ...preview, head: 'c'.repeat(40) },
    { ...preview, add: ['review:human'] },
    { ...preview, remove: [] },
  ]) await assert.rejects(applyLabels(changed, approval, f), /approval/);
  for (const invalid of [
    { ...preview, target: { ...preview.target, host: 'enterprise.example' } },
    { ...preview, version: 2, target: { repo: preview.target.repo, number: preview.target.number } },
  ]) {
    const hash = createHash('sha256').update(JSON.stringify(invalid)).digest('hex');
    await assert.rejects(applyLabels(invalid, hash, f), /approval/);
  }
  f.state.head = 'c'.repeat(40);
  assert.equal((await applyLabels(preview, approval, f)).status, 'stale');
  assert.deepEqual(f.state.writes, []);
});

test('failed write reports uncertain partial failure and retries against current labels', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  let count = 0;
  const write = async item => { if (++count === 2) throw new Error('denied'); await f.write(item); };
  const result = await applyLabels(preview, approval, { ...f, write });
  assert.equal(result.status, 'partial_failure');
  assert.equal(result.uncertain, true);
  assert.equal(result.applied.length, 1);
  f.state.writes.length = 0;
  assert.equal((await applyLabels(preview, approval, f)).status, 'conflict');
  assert.deepEqual(f.state.writes, []);
  const retry = await previewLabels(report(), f);
  assert.equal((await applyLabels(retry.preview, retry.approval, f)).status, 'success');
  assert.deepEqual([...f.state.labels].sort(), ['manual', 'review:blocked', 'risk:high', 'status:open']);
});

test('a write that takes effect then errors is not reported as success', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  const write = async item => { await f.write(item); throw new Error('connection lost'); };
  const result = await applyLabels(preview, approval, { ...f, write });
  assert.deepEqual(result, { status: 'partial_failure', applied: [], uncertain: true });
  assert.equal((await applyLabels(preview, approval, f)).status, 'conflict');
  const retry = await previewLabels(report(), f);
  assert.equal((await applyLabels(retry.preview, retry.approval, f)).status, 'success');
  assert.deepEqual([...f.state.labels].sort(), ['manual', 'review:blocked', 'risk:high', 'status:open']);
});

test('retry uses the same approval only when labels remain at before or the complete goal', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.fail = true;
  assert.equal((await applyLabels(preview, approval, f)).status, 'partial_failure');
  f.state.fail = false;
  assert.equal((await applyLabels(preview, approval, f)).status, 'success');

  const g = await fixture(); t.after(g.close);
  const last = await previewLabels(report(), g);
  const write = async item => {
    await g.write(item);
    if (g.state.writes.length === 4) throw new Error('connection lost');
  };
  assert.equal((await applyLabels(last.preview, last.approval, { ...g, write })).status, 'partial_failure');
  g.state.writes.length = 0;
  assert.deepEqual(await applyLabels(last.preview, last.approval, g), { status: 'success', applied: [] });
  assert.deepEqual(g.state.writes, []);
});

test('base branch change with unchanged SHA makes the report stale', async t => {
  const f = await fixture(); t.after(f.close);
  f.state.baseRef = 'release';
  const { preview } = await previewLabels(report(), f);
  assert.deepEqual(preview.add, ['review:stale']);
  assert.deepEqual(preview.remove, ['review:human', 'risk:low']);
  assert.equal(preview.snapshot.base.ref, 'release');
  assert.deepEqual(f.state.writes, []);
});

test('individually current report and preview snapshots cannot hide different reviewed data', async t => {
  const cases = [
    ['base ref', state => { state.baseRef = 'release'; }],
    ['base ref with unavailable report freshness', state => { state.baseRef = 'release'; }, true],
    ['base SHA', state => { state.base = 'c'.repeat(40); }],
    ['head SHA', state => { state.head = 'c'.repeat(40); }],
    ['title', state => { state.title = 'New title'; }],
    ['body', state => { state.body = 'New body'; }],
    ['changed files', state => { state.changedFiles = 2; }],
    ['linked issues', state => { state.issues = [{ number: 3, title: 'Issue', body: '## 완료 기준\n- Done', url: 'https://github.com/owner/repo/issues/3', updatedAt: '2026-01-01', repository: { nameWithOwner: 'owner/repo' } }]; }],
  ];
  for (const [name, change, unavailable] of cases) await t.test(name, async t => {
    const f = await fixture(); t.after(f.close);
    const original = { base: f.state.base, baseRef: f.state.baseRef, head: f.state.head, title: f.state.title, body: f.state.body, changedFiles: f.state.changedFiles, issues: f.state.issues };
    change(f.state);
    const baseline = { base: f.state.base, baseRef: f.state.baseRef, head: f.state.head, title: f.state.title, body: f.state.body, changedFiles: f.state.changedFiles, issues: f.state.issues };
    let prReads = 0, issueReads = 0;
    const request = async args => {
      if (args.path.includes('/pulls/')) Object.assign(f.state, ++prReads === 2 ? original : baseline);
      if (args.path === 'graphql') Object.assign(f.state, ++issueReads === 2 ? original : baseline);
      return f.request(args);
    };
    const originalReport = report();
    if (unavailable) originalReport.freshness.status = 'unavailable';
    const { preview, approval } = await previewLabels(originalReport, { ...f, request });
    assert.equal((await applyLabels(preview, approval, { ...f, request })).status, 'success');
    assert.deepEqual([...f.state.labels].sort(), ['manual', 'review:stale', 'status:open']);
    assert.deepEqual(preview.add, ['review:stale']);
    assert.deepEqual(preview.remove, ['review:human', 'risk:low']);
  });
});

test('base branch change after approval blocks writes and after a write stops further writes', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  assert.equal(preview.snapshot.base.ref, 'main');
  const altered = structuredClone(preview);
  altered.snapshot.base.ref = 'release';
  await assert.rejects(applyLabels(altered, approval, f), /approval/);
  f.state.baseRef = 'release';
  assert.equal((await applyLabels(preview, approval, f)).status, 'stale');
  assert.deepEqual(f.state.writes, []);
  f.state.baseRef = 'main';
  f.state.afterWrite = () => { f.state.baseRef = 'release'; };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'stale');
  assert.equal(result.applied.length, 1);
});

test('missing or inconsistent base refs fail closed and old previews cannot be approved', async t => {
  const f = await fixture(); t.after(f.close);
  for (const ref of [undefined, null, '', '   ']) {
    const missing = report(); missing.snapshot.base.ref = ref;
    await assert.rejects(previewLabels(missing, f), /snapshot|freshness/i);
    f.state.baseRef = ref;
    await assert.rejects(previewLabels(report(), f));
    f.state.baseRef = 'main';
  }
  const inconsistent = report(); inconsistent.base.ref = 'release';
  await assert.rejects(previewLabels(inconsistent, f), /snapshot/i);
  const { preview } = await previewLabels(report(), f);
  delete preview.snapshot.base.ref;
  const approval = createHash('sha256').update(JSON.stringify(preview)).digest('hex');
  await assert.rejects(applyLabels(preview, approval, f), /snapshot|approval/i);
  assert.deepEqual(f.state.writes, []);
});

test('missing live base ref after approval or a write fails closed', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.baseRef = undefined;
  assert.equal((await applyLabels(preview, approval, f)).status, 'failure');
  assert.deepEqual(f.state.writes, []);
  f.state.baseRef = 'main';
  f.state.afterWrite = () => { f.state.baseRef = undefined; };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'partial_failure');
  assert.equal(result.applied.length, 1);
});

test('head changes after a write return stale, not success', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.afterWrite = () => { f.state.head = 'c'.repeat(40); };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'stale');
  assert.equal(result.applied.length, 1);
});

test('simultaneous apply requests do not interleave', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  let unblock, entered;
  const waiting = new Promise(resolve => { unblock = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  let first = true;
  const write = async item => { if (first) { first = false; entered(); await waiting; } await f.write(item); };
  const running = applyLabels(preview, approval, { ...f, write });
  await started;
  assert.equal((await applyLabels(preview, approval, f)).status, 'busy');
  unblock();
  assert.equal((await running).status, 'success');
});

test('independent processes share the same PR lock', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  const program = `
    import { applyLabels } from ${JSON.stringify(new URL('./pr-labels.mjs', import.meta.url).href)};
    const { preview, approval, lockRoot } = JSON.parse(process.env.CASE);
    const labels = new Set(preview.before);
    const request = async ({path}) => path === 'graphql'
      ? {data: {repository: {pullRequest: {closingIssuesReferences: {totalCount: 0, nodes: [], pageInfo: {hasNextPage: false}}}}}}
      : path.includes('/pulls/')
        ? {number: preview.target.number, state: 'open', base: {sha: preview.base, ref: preview.snapshot.base.ref, repo: {full_name: preview.target.repo}}, head: {sha: preview.head}, title: 'Title', body: 'Body', changed_files: 1}
        : path.includes('/issues/') ? [...labels].map(name => ({name})) : {name: decodeURIComponent(path.split('/').at(-1))};
    const write = async ({action, label}) => {
      process.stdout.write('locked\\n');
      await new Promise(resolve => process.stdin.once('data', resolve));
      if (action === 'add') labels.add(label); else labels.delete(label);
      throw new Error('stop');
    };
    const result = await applyLabels(preview, approval, {request, write, lockRoot});
    process.stdout.write(JSON.stringify(result) + '\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', program], { env: { ...process.env, CASE: JSON.stringify({ preview, approval, lockRoot: f.lockRoot }) }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  const [data] = await once(child.stdout, 'data');
  assert.match(data.toString(), /locked/);
  assert.equal((await applyLabels(preview, approval, f)).status, 'busy');
  child.stdin.end('continue\n');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
});

test('concurrent managed label change stops subsequent writes', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.afterWrite = () => { f.state.labels.add('risk:medium'); };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'conflict');
  assert.equal(result.applied.length, 1);
  assert.equal(f.state.writes.length, 1);
});

test('a concurrent change to an approved target label stops further writes', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.afterWrite = () => { f.state.labels.add('risk:high'); };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'conflict');
  assert.equal(result.applied.length, 1);
  assert.equal(f.state.writes.length, 1);
});

test('metadata and linked issue changes make preview stale even with unchanged SHAs', async t => {
  for (const change of [
    state => { state.title = 'New title'; },
    state => { state.body = 'New body'; },
    state => { state.issues = [{ number: 3, title: 'Issue', body: '## 완료 기준\n- Done', url: 'https://github.com/owner/repo/issues/3', updatedAt: '2026-01-01', repository: { nameWithOwner: 'owner/repo' } }]; },
  ]) {
    const f = await fixture(); t.after(f.close); change(f.state);
    const { preview } = await previewLabels(report(), f);
    assert.deepEqual(preview.add, ['review:stale']);
    assert.deepEqual(preview.remove, ['review:human', 'risk:low']);
    assert.deepEqual(f.state.writes, []);
  }
});

test('metadata and linked issue changes after approval stop writes', async t => {
  for (const change of [
    state => { state.title = 'New title'; },
    state => { state.body = 'New body'; },
    state => { state.issues = [{ number: 3, title: 'Issue', body: '## 완료 기준\n- Done', url: 'https://github.com/owner/repo/issues/3', updatedAt: '2026-01-01', repository: { nameWithOwner: 'owner/repo' } }]; },
  ]) {
    const f = await fixture(); t.after(f.close);
    const { preview, approval } = await previewLabels(report(), f);
    change(f.state);
    assert.equal((await applyLabels(preview, approval, f)).status, 'stale');
    assert.deepEqual(f.state.writes, []);
  }
});

test('edited acceptance criteria make the report stale before preview and after approval', async t => {
  const f = await fixture(); t.after(f.close);
  f.state.issues = [{ number: 3, title: 'Issue', body: '## 완료 기준\n- Original', url: 'https://github.com/owner/repo/issues/3', updatedAt: '2026-01-01', repository: { nameWithOwner: 'owner/repo' } }];
  const original = report();
  original.snapshot.linkedIssues = await collectLinkedIssues(original.target, f.request);
  const { preview, approval } = await previewLabels(original, f);
  f.state.issues[0].body = '## 완료 기준\n- Changed';
  assert.equal((await applyLabels(preview, approval, f)).status, 'stale');
  const stale = await previewLabels(original, f);
  assert.deepEqual(stale.preview.add, ['review:stale']);
  assert.equal((await applyLabels(stale.preview, stale.approval, f)).status, 'success');
  assert.deepEqual([...f.state.labels].sort(), ['manual', 'review:stale', 'status:open']);
});

test('metadata change after a write stops further writes', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.afterWrite = () => { f.state.body = 'Changed'; };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'stale');
  assert.equal(result.applied.length, 1);
});

test('unavailable linked issues are not classified stale and block writes', async t => {
  const f = await fixture(); t.after(f.close);
  f.state.issueError = true;
  await assert.rejects(previewLabels(report(), f), /unavailable/i);
  f.state.issueError = false;
  const { preview, approval } = await previewLabels(report(), f);
  f.state.issueError = true;
  assert.equal((await applyLabels(preview, approval, f)).status, 'failure');
  assert.deepEqual(f.state.writes, []);
});

test('unavailable recheck after a write reports partial failure', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.afterWrite = () => { f.state.issueError = true; };
  const result = await applyLabels(preview, approval, f);
  assert.equal(result.status, 'partial_failure');
  assert.equal(result.applied.length, 1);
  assert.equal(f.state.writes.length, 1);
});

test('confirmed stale outranks unavailable report freshness', async t => {
  const f = await fixture(); t.after(f.close);
  const original = report(); original.freshness.status = 'unavailable';
  await assert.rejects(previewLabels(original, f), /unavailable/i);
  f.state.title = 'Changed';
  assert.deepEqual((await previewLabels(original, f)).preview.add, ['review:stale']);
});

test('missing repository label is detected before any removal', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.available.delete('risk:high');
  assert.equal((await applyLabels(preview, approval, f)).status, 'failure');
  assert.deepEqual(f.state.writes, []);
});

test('labels added after preview cause conflict before any removal', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.labels.add('risk:high');
  assert.equal((await applyLabels(preview, approval, f)).status, 'conflict');
  assert.deepEqual(f.state.writes, []);
  assert.ok(f.state.labels.has('risk:low'));
});

test('preview and apply pin all gh requests to github.com despite GH_HOST changes', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pr-label-host-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executable = path.join(dir, 'gh');
  const stateFile = path.join(dir, 'state.json');
  const log = path.join(dir, 'calls.jsonl');
  await writeFile(stateFile, JSON.stringify(['risk:low', 'review:human']));
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({args, envHost: process.env.GH_HOST}) + '\\n');
let labels = JSON.parse(fs.readFileSync(process.env.STATE_FILE));
const endpoint = args.find(arg => arg === 'graphql' || arg.startsWith('repos/'));
let output;
if (endpoint === 'graphql') output = {data:{repository:{pullRequest:{closingIssuesReferences:{totalCount:0,nodes:[],pageInfo:{hasNextPage:false}}}}}};
else if (endpoint.includes('/pulls/')) output = {number:12,state:'open',base:{sha:'${base}',ref:'main',repo:{full_name:'owner/repo'}},head:{sha:'${head}'},title:'Title',body:'Body',changed_files:1};
else if (args.includes('DELETE')) { labels = labels.filter(label => label !== decodeURIComponent(endpoint.split('/').at(-1))); output = {}; }
else if (args.includes('POST')) { labels.push(args.find(arg => arg.startsWith('labels[]=')).slice(9)); output = {}; }
else if (endpoint.includes('/issues/')) output = labels.map(name => ({name}));
else output = {name:decodeURIComponent(endpoint.split('/').at(-1))};
fs.writeFileSync(process.env.STATE_FILE, JSON.stringify(labels));
process.stdout.write(JSON.stringify(output));
`);
  await chmod(executable, 0o755);
  const script = new URL('./pr-labels.mjs', import.meta.url).pathname;
  const input = path.join(dir, 'report.json');
  const output = path.join(dir, 'preview.json');
  await writeFile(input, JSON.stringify(report()));
  const run = async (args, host) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_HOST: host, HOME: dir, STATE_FILE: stateFile, CALL_LOG: log } });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout);
  };
  const result = await run(['preview', input], 'github.com');
  assert.equal(result.preview.target.host, 'github.com');
  await writeFile(output, JSON.stringify(result));
  assert.equal((await run(['apply', output, result.approval], 'enterprise.example')).status, 'success');
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(calls.some(call => call.args.includes('DELETE')));
  assert.ok(calls.some(call => call.args.includes('POST') && !call.args.includes('graphql')));
  assert.ok(calls.every(call => call.args.includes('--hostname') && call.args[call.args.indexOf('--hostname') + 1] === 'github.com'));
});

test('unexpected managed label causes conflict instead of overwriting', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.labels.add('risk:medium');
  assert.equal((await applyLabels(preview, approval, f)).status, 'conflict');
  assert.deepEqual(f.state.writes, []);
});
