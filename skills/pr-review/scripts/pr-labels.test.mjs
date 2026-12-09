import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { previewLabels, applyLabels } from './pr-labels.mjs';
import * as labelsModule from './pr-labels.mjs';
import { collectLinkedIssues } from './linked-issues.mjs';

const base = 'a'.repeat(40), head = 'b'.repeat(40);
const linkedIssues = () => ({ status: 'complete', scope: 'github_closing_references', issues: [], errors: [] });
const report = () => ({ target: { repo: 'owner/repo', number: 12 }, base: { sha: base, ref: 'main' }, head: { sha: head }, snapshot: { target: { repo: 'owner/repo', number: 12 }, base: { sha: base, ref: 'main' }, head: { sha: head }, title: 'Title', body: 'Body', changedFiles: 1, linkedIssues: linkedIssues() }, freshness: { status: 'current' }, completeness: 'complete', reviewScope: 'full', risk: { level: 'high', basis: 'Authentication change' }, verification: { missing: [], executed: [{ source: 'CI', command: 'test', result: 'passed' }] }, blocking: { status: 'present' } });

async function fixture(labels = ['status:open', 'manual', 'risk:low', 'review:human']) {
  const lockRoot = await mkdtemp(path.join(os.tmpdir(), 'pr-labels-'));
  const state = { comments: [], labels: new Set(labels), available: new Set(['risk:low', 'risk:medium', 'risk:high', 'review:human', 'review:blocked', 'review:stale']), base, baseRef: 'main', head, title: 'Title', body: 'Body', changedFiles: 1, issues: [], issueError: false, open: true, writes: [], fail: false, afterWrite: null };
  const request = async ({ path: url }) => {
    if (url === 'user') return { id: 42 };
    if (url.includes('/comments?')) {
      const page = Number(new URL('https://example.invalid/' + url).searchParams.get('page'));
      return state.comments.slice((page - 1) * 100, page * 100);
    }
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
  const postComment = async ({ body }) => { state.comments.push({ id: state.comments.length + 1, user: { id: 42 }, body }); };
  return { state, request, write, postComment, lockRoot, close: () => rm(lockRoot, { recursive: true, force: true }) };
}

test('preview is read only and approved apply preserves unmanaged labels; retry does not rewrite labels', async t => {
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
  assert.equal(f.state.comments.length, 1);
});

test('exactly 100 comments without evidence are repaired without label writes', async t => {
  const f = await fixture(['review:blocked', 'risk:high']); t.after(f.close);
  f.state.comments = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, user: { id: 42 }, body: 'ordinary' }));
  const { preview, approval } = await previewLabels(report(), f);
  assert.deepEqual(await applyLabels(preview, approval, f), { status: 'success', applied: [] });
  assert.deepEqual(f.state.writes, []);
  assert.equal(f.state.comments.length, 101);
  assert.equal(labelsModule.judgeLabelEvidence({ head, base, baseRef: 'main', labels: [...f.state.labels], comments: f.state.comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'determined');
});

test('changes during comment pagination prevent evidence posting', async t => {
  const cases = [
    ['PR body', state => { state.body = 'Changed body'; }, 'stale'],
    ['linked issue', state => { state.issues[0].body = '## 완료 기준\n- Changed'; }, 'stale'],
    ['managed labels', state => { state.labels.add('risk:medium'); }, 'conflict'],
  ];
  for (const [name, change, status] of cases) await t.test(name, async t => {
    const f = await fixture(['review:blocked', 'risk:high']); t.after(f.close);
    f.state.issues = [{ number: 3, title: 'Issue', body: '## 완료 기준\n- Original', url: 'https://github.com/owner/repo/issues/3', updatedAt: '2026-01-01', repository: { nameWithOwner: 'owner/repo' } }];
    const original = report();
    original.snapshot.linkedIssues = await collectLinkedIssues(original.target, f.request);
    f.state.comments = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, user: { id: 42 }, body: 'ordinary' }));
    const { preview, approval } = await previewLabels(original, f);
    let changed = false;
    const request = async args => {
      const result = await f.request(args);
      if (!changed && args.path.includes('/comments?')) { changed = true; change(f.state); }
      return result;
    };
    const result = await applyLabels(preview, approval, { ...f, request });
    assert.equal(f.state.comments.length, 100);
    assert.equal(result.status, status);
    assert.deepEqual(f.state.writes, []);
  });
});

test('latest valid evidence after 200 comments is not duplicated', async t => {
  const f = await fixture(['review:blocked', 'risk:high']); t.after(f.close);
  f.state.comments = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, user: { id: 42 }, body: 'ordinary' }));
  await f.postComment({ body: '<!-- samsara-pr-labels:v1 ' + JSON.stringify({ head, base, baseRef: 'main', labels: ['review:blocked', 'risk:high'] }) + ' -->' });
  const { preview, approval } = await previewLabels(report(), f);
  assert.deepEqual(await applyLabels(preview, approval, f), { status: 'success', applied: [] });
  assert.deepEqual(f.state.writes, []);
  assert.equal(f.state.comments.length, 201);
});

test('fresh approval repairs failed evidence posting after label writes and 100 comments', async t => {
  const f = await fixture(); t.after(f.close);
  f.state.comments = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, user: { id: 42 }, body: 'ordinary' }));
  const first = await previewLabels(report(), f);
  const failed = await applyLabels(first.preview, first.approval, { ...f, postComment: async () => { throw new Error('timeout'); } });
  assert.equal(failed.status, 'partial_failure');
  assert.equal(failed.uncertain, true);
  f.state.writes.length = 0;
  const retry = await previewLabels(report(), f);
  assert.deepEqual(retry.preview.add, []);
  assert.deepEqual(retry.preview.remove, []);
  await assert.rejects(applyLabels(retry.preview, 'invalid', f), /approval/);
  assert.deepEqual(await applyLabels(retry.preview, retry.approval, f), { status: 'success', applied: [] });
  assert.deepEqual(f.state.writes, []);
  assert.equal(f.state.comments.length, 101);
  assert.equal(labelsModule.judgeLabelEvidence({ head, base, baseRef: 'main', labels: [...f.state.labels], comments: f.state.comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'determined');
});

test('deletion between comment pages cannot cause reuse of an older marker', async t => {
  const f = await fixture(['review:blocked', 'risk:high']); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  const marker = '<!-- samsara-pr-labels:v1 ' + JSON.stringify({ head, base, baseRef: 'main', labels: ['review:blocked', 'risk:high'] }) + ' -->';
  const comments = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, user: { id: 42 }, body: i === 0 ? marker : i === 100 ? '<!-- samsara-pr-labels:v1 broken -->' : 'ordinary' }));
  const request = async args => {
    if (!args.path.includes('/comments?')) return f.request(args);
    const page = Number(new URL('https://example.invalid/' + args.path).searchParams.get('page'));
    const result = comments.slice((page - 1) * 100, page * 100);
    if (page === 1) comments.shift();
    return result;
  };
  let posts = 0;
  const result = await applyLabels(preview, approval, { ...f, request, postComment: async () => { posts++; } });
  assert.equal(result.status, 'failure');
  assert.equal(posts, 0);
  assert.deepEqual(f.state.writes, []);
});

test('malformed comment fields prevent any evidence write', async t => {
  const f = await fixture(['review:blocked', 'risk:high']); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  for (const comment of [{ id: null, user: { id: 42 }, body: 'x' }, { id: 1, user: null, body: 'x' }, { id: 1, user: { id: 42 }, body: null }]) {
    f.state.comments = [comment];
    let posts = 0;
    const result = await applyLabels(preview, approval, { ...f, postComment: async () => { posts++; } });
    assert.equal(result.status, 'failure');
    assert.equal(posts, 0);
    assert.deepEqual(f.state.writes, []);
  }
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
const endpoint = args.find(arg => arg === 'graphql' || arg === 'user' || arg.startsWith('repos/'));
let output;
if (endpoint === 'user') output = { id: 42 };
else if (endpoint.includes('/comments?')) output = [];
else if (endpoint === 'graphql') output = {data:{repository:{pullRequest:{closingIssuesReferences:{totalCount:0,nodes:[],pageInfo:{hasNextPage:false}}}}}};
else if (endpoint.includes('/pulls/')) output = {number:12,state:'open',base:{sha:'${base}',ref:'main',repo:{full_name:'owner/repo'}},head:{sha:'${head}'},title:'Title',body:'Body',changed_files:1};
else if (args.includes('DELETE')) { labels = labels.filter(label => label !== decodeURIComponent(endpoint.split('/').at(-1))); output = {}; }
else if (args.includes('POST') && endpoint.endsWith('/comments')) output = {};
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

test('consumer requires a trusted latest marker matching head and managed labels', () => {
  const marker = '<!-- samsara-pr-labels:v1 {"head":"' + head + '","base":"' + base + '","baseRef":"main","labels":["review:blocked","risk:high"]} -->';
  const comments = [{ id: 1, user: { id: 42 }, body: marker }];
  const judge = labelsModule.judgeLabelEvidence;
  assert.equal(judge({ head, base, baseRef: 'main', labels: ['risk:high', 'review:blocked', 'manual'], comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'determined');
  for (const change of [
    { head: 'c'.repeat(40) }, { base: 'c'.repeat(40) }, { baseRef: 'release' }, { baseRef: undefined }, { labels: ['risk:high', 'review:human'] },
    { comments: [] }, { trustedAuthorId: 43 }, { commentsComplete: false },
    { comments: [...comments, { id: 2, user: { id: 42 }, body: '<!-- samsara-pr-labels:v1 broken -->' }] },
  ]) assert.equal(judge({ head, base, baseRef: 'main', labels: ['risk:high', 'review:blocked'], comments, commentsComplete: true, trustedAuthorId: 42, ...change }).status, 'undetermined');
});

test('approval gates evidence and comment failure is uncertain', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  assert.deepEqual(f.state.comments, []);
  await assert.rejects(applyLabels(preview, 'invalid', f));
  assert.deepEqual(f.state.comments, []);
  assert.equal((await applyLabels(preview, approval, f)).status, 'success');
  assert.equal(labelsModule.judgeLabelEvidence({ head, base, baseRef: 'main', labels: [...f.state.labels], comments: f.state.comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'determined');
  f.state.comments.length = 0;
  const failed = await applyLabels(preview, approval, { ...f, postComment: async () => { throw Error('timeout'); } });
  assert.equal(failed.status, 'partial_failure');
  assert.equal(failed.uncertain, true);
});

test('delayed old evidence makes the consumer undecided', async t => {
  const f = await fixture([]); t.after(f.close);
  const other = await fixture(); t.after(other.close);
  const old = await previewLabels(report(), f);
  let release, entered;
  const wait = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const running = applyLabels(old.preview, old.approval, { ...f, postComment: async item => { entered(); await wait; await f.postComment(item); } });
  await started;
  f.state.head = 'c'.repeat(40);
  const newer = report(); newer.head.sha = f.state.head; newer.snapshot.head.sha = f.state.head;
  const next = await previewLabels(newer, f);
  assert.equal((await applyLabels(next.preview, next.approval, { ...f, lockRoot: other.lockRoot })).status, 'success');
  release();
  assert.equal((await running).status, 'stale');
  assert.equal(labelsModule.judgeLabelEvidence({ head: f.state.head, base: f.state.base, baseRef: f.state.baseRef, labels: [...f.state.labels], comments: f.state.comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'undetermined');
});

test('a delayed old HEAD write can leave labels beside a newer result', async t => {
  const f = await fixture([]); t.after(f.close);
  const other = await fixture(); t.after(other.close);
  const old = await previewLabels(report(), f);
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const delayed = applyLabels(old.preview, old.approval, { ...f, write: async item => { entered(); await waiting; await f.write(item); } });
  await started;
  f.state.head = 'c'.repeat(40);
  const newer = report(); newer.head.sha = f.state.head; newer.snapshot.head.sha = f.state.head;
  newer.risk.level = 'medium'; newer.blocking.status = 'absent';
  const next = await previewLabels(newer, f);
  assert.equal((await applyLabels(next.preview, next.approval, { ...f, lockRoot: other.lockRoot })).status, 'success');
  release();
  assert.equal((await delayed).status, 'stale');
  assert.deepEqual([...f.state.labels].sort(), ['review:blocked', 'review:human', 'risk:medium']);
  assert.equal(labelsModule.judgeLabelEvidence({ head: f.state.head, base: f.state.base, baseRef: f.state.baseRef, labels: [...f.state.labels], comments: f.state.comments, commentsComplete: true, trustedAuthorId: 42 }).status, 'undetermined');
});

test('independent executors converge on the same approved goal', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pr-label-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = await fixture([]); t.after(f.close);
  const result = await previewLabels(report(), f);
  const input = path.join(dir, 'preview.json');
  await writeFile(input, JSON.stringify(result));
  await writeFile(path.join(dir, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.RACE_DIR, actor = process.env.ACTOR, args = process.argv.slice(2);
const endpoint = args.find(x => x === 'graphql' || x === 'user' || x.startsWith('repos/'));
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const wait = file => { const end = Date.now() + 15000; while (!fs.existsSync(path.join(dir, file))) { if (Date.now() > end) throw Error('barrier timeout ' + file); pause(); } };
let output;
if (endpoint === 'user') output = { id: 42 };
else if (endpoint.includes('/comments?')) output = [];
else if (endpoint === 'graphql') output = {data:{repository:{pullRequest:{closingIssuesReferences:{totalCount:0,nodes:[],pageInfo:{hasNextPage:false}}}}}};
else if (endpoint.includes('/pulls/')) output = {number:12,state:'open',base:{sha:'${base}',ref:'main',repo:{full_name:'owner/repo'}},head:{sha:'${head}'},title:'Title',body:'Body',changed_files:1};
else if (args.includes('POST') && endpoint.endsWith('/comments')) output = {};
else if (args.includes('POST')) {
  const label = args.find(x => x.startsWith('labels[]=')).slice(9);
  if (label === 'review:blocked') {
    fs.writeFileSync(path.join(dir, 'entered-' + actor), '');
    wait('entered-' + (actor === 'a' ? 'b' : 'a'));
    if (actor === 'a') wait('finished-b');
  }
  fs.writeFileSync(path.join(dir, encodeURIComponent(label)), '');
  if (label === 'risk:high' && actor === 'b') fs.writeFileSync(path.join(dir, 'finished-b'), '');
  output = {};
} else if (endpoint.includes('/issues/')) output = ['review:blocked','risk:high'].filter(x => fs.existsSync(path.join(dir, encodeURIComponent(x)))).map(name => ({name}));
else output = {name:decodeURIComponent(endpoint.split('/').at(-1))};
process.stdout.write(JSON.stringify(output));
`);
  await chmod(path.join(dir, 'gh'), 0o755);
  const run = actor => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL('./pr-labels.mjs', import.meta.url).pathname, 'apply', input, result.approval], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HOME: path.join(dir, actor), RACE_DIR: dir, ACTOR: actor } });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => { try { resolve({ code, result: JSON.parse(stdout), stderr }); } catch (error) { reject(error); } });
  });
  const results = await Promise.all([run('a'), run('b')]);
  assert.deepEqual(results.map(x => x.result.status), ['success', 'success']);
  assert.ok((await readFile(path.join(dir, 'risk%3Ahigh'))) !== undefined);
});

test('unexpected managed label causes conflict instead of overwriting', async t => {
  const f = await fixture(); t.after(f.close);
  const { preview, approval } = await previewLabels(report(), f);
  f.state.labels.add('risk:medium');
  assert.equal((await applyLabels(preview, approval, f)).status, 'conflict');
  assert.deepEqual(f.state.writes, []);
});
