import test from 'node:test';
import assert from 'node:assert/strict';
import { capturePrSnapshot as capture, checkPrSnapshot, parsePrTarget } from './pr-snapshot.mjs';

const capturePrSnapshot = (input, options) => capture(input, { verifyDiff: async () => true, ...options });

const base = 'a'.repeat(40), head = 'b'.repeat(40), other = 'c'.repeat(40);
const metadata = (overrides = {}) => ({
  number: 17, state: 'open', changed_files: 1, title: 'PR without issue', body: '## Verification\nTests run: node --test',
  base: { sha: base, ref: 'main', repo: { full_name: 'owner/repo' } },
  head: { sha: head, ref: 'change', repo: { full_name: 'fork/repo' } }, ...overrides,
});
const file = { filename: 'a.txt', additions: 1, deletions: 1, status: 'modified' };
const diff = 'diff --git a/a.txt b/a.txt\nindex 123..456 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
function api({ pr = metadata(), pages = [[file]], raw = diff, review = { type: 'file', encoding: 'base64', content: 'cnVsZXM=', size: 5 }, last = pr } = {}) {
  let queries = 0;
  const paths = [];
  const request = async ({ path, accept }) => {
    paths.push({ path, accept });
    if (path === 'repos/owner/repo/pulls/17') return ++queries === 1 ? pr : last;
    if (path.startsWith('repos/owner/repo/contents/')) { if (review instanceof Error) throw review; return review; }
    if (path.includes('/files?')) return pages[Number(new URL(`https://x/${path}`).searchParams.get('page')) - 1] ?? [];
    if (path.includes('/compare/')) return raw;
    throw new Error(`Unexpected request ${path}`);
  };
  return { request, paths };
}

test('captures issue-free fork PR without executing or checking out its content', async () => {
  const { request, paths } = api();
  const snapshot = await capturePrSnapshot('https://github.com/owner/repo/pull/17', { request });
  assert.equal(snapshot.completeness, 'complete');
  assert.deepEqual(snapshot.errors, []);
  assert.equal(snapshot.head.repo, 'fork/repo');
  assert.equal(snapshot.body, '## Verification\nTests run: node --test');
  assert.equal(snapshot.bodyStatus, 'available');
  assert.deepEqual(snapshot.review, { status: 'available', content: 'rules' });
  assert.deepEqual(snapshot.files, [file]);
  assert.equal(snapshot.diff, diff);
  assert.equal(snapshot.freshness.status, 'current');
  assert.ok(paths.some(({ path }) => path === `repos/owner/repo/contents/REVIEW.md?ref=${base}`));
  assert.ok(paths.some(({ path, accept }) => path === `repos/owner/repo/compare/${base}...${head}` && accept === 'application/vnd.github.diff'));
});

test('marks an absent PR body without inventing verification evidence', async () => {
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: metadata({ body: null, changed_files: 0 }), pages: [], raw: '' }).request });
  assert.equal(snapshot.body, null);
  assert.equal(snapshot.bodyStatus, 'missing');
  assert.equal(snapshot.completeness, 'complete');
});

test('validates numbers, repositories and URLs before invoking the API', async () => {
  let calls = 0;
  const request = async () => { calls++; };
  for (const [input, repo] of [['#0', 'owner/repo'], ['#17', 'owner/../../repo'], ['#17', '../..'], ['https://evil.example/owner/repo/pull/17', null], ['https://github.com/owner/repo/pull/17?x=1', null], ['--help', 'owner/repo']]) {
    await assert.rejects(capturePrSnapshot(input, { repo, request }));
  }
  assert.equal(calls, 0);
  assert.deepEqual(parsePrTarget('#17', 'owner/repo'), { repo: 'owner/repo', number: 17 });
});

test('detects a missing file page and preserves partial results', async () => {
  const first = Array.from({ length: 100 }, (_, i) => ({ ...file, filename: `file-${i}` }));
  const { request } = api({ pr: metadata({ changed_files: 101 }), pages: [first, []] });
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request });
  assert.equal(snapshot.completeness, 'incomplete');
  assert.equal(snapshot.files.length, 100);
  assert.ok(snapshot.errors.some(e => e.part === 'files' && /page/.test(e.message)));
});

test('reads all pages when changed files exceed one page', async () => {
  const first = Array.from({ length: 100 }, (_, i) => ({ filename: `file-${i}`, additions: 0, deletions: 0 }));
  const all = [...first, { filename: 'last', additions: 0, deletions: 0 }];
  const raw = all.map(f => `diff --git a/${f.filename} b/${f.filename}\nsimilarity index 100%\n`).join('');
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: metadata({ changed_files: 101 }), pages: [first, [all[100]]], raw }).request });
  assert.equal(snapshot.completeness, 'complete');
  assert.equal(snapshot.files.length, 101);
});

test('detects incomplete and binary diffs', async () => {
  for (const raw of [diff.replace('+new\n', ''), diff.replace('diff --git a/a.txt b/a.txt', 'diff --git a/other.txt b/other.txt'), '', 'diff --git a/a.txt b/a.txt\nBinary files a/a.txt and b/a.txt differ\n']) {
    const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ raw }).request });
    assert.equal(snapshot.completeness, 'incomplete');
    assert.ok(snapshot.errors.some(e => e.part === 'diff'));
  }
});

const zeroLineHeader = 'diff --git a/a.txt b/a.txt\n';
const zeroLineMode = `${zeroLineHeader}old mode 100644\nnew mode 100755\n`;
for (const [name, raw] of [
  ['header alone', zeroLineHeader],
  ['mode-only prefix', zeroLineMode],
  ['mode and binary marker', `${zeroLineMode}Binary files a/a.txt and b/a.txt differ\n`],
]) {
  test(`rejects ambiguous zero-line modified diff with ${name}`, async () => {
    const zero = { ...file, additions: 0, deletions: 0 };
    const snapshot = await capture(17, { repo: 'owner/repo', request: api({ pages: [[zero]], raw }).request });
    assert.equal(snapshot.completeness, 'incomplete');
    assert.ok(snapshot.errors.some(e => e.part === 'diff'));
  });
}

test('does not certify text that could be missing an end-of-file marker', async () => {
  const completeWithoutFinalNewline = `${diff}\\ No newline at end of file\n`;
  const truncated = completeWithoutFinalNewline.slice(0, diff.length);
  assert.equal(truncated, diff);
  const snapshot = await capture(17, { repo: 'owner/repo', request: api({ raw: truncated }).request });
  assert.equal(snapshot.completeness, 'incomplete');
  assert.ok(snapshot.errors.some(e => e.part === 'diff'));
});

test('checks changed line counts for each file rather than only their sum', async () => {
  const files = [file, { ...file, filename: 'b.txt', additions: 2, deletions: 2 }];
  const second = 'diff --git a/b.txt b/b.txt\nindex 123..456 100644\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-old\n+new\n';
  const extra = 'diff --git a/a.txt b/a.txt\nindex 123..456 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-old\n-old2\n+new\n+new2\n';
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: metadata({ changed_files: 2 }), pages: [files], raw: extra + second }).request });
  assert.equal(snapshot.completeness, 'incomplete');
  assert.ok(snapshot.errors.some(e => e.part === 'diff'));
});

test('sums replacement sections per file and rejects missing, duplicated or miscounted sections', async () => {
  const deleted = 'diff --git a/a.txt b/a.txt\ndeleted file mode 100644\n--- a/a.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n';
  const added = 'diff --git a/a.txt b/a.txt\nnew file mode 120000\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+target\n';
  const snapshot = raw => capturePrSnapshot(17, { repo: 'owner/repo', request: api({ raw }).request });
  assert.equal((await snapshot(deleted + added)).completeness, 'complete');
  for (const raw of [deleted, added, deleted + added + added, added + deleted, deleted + added.replace('+target\n', ''), deleted + added.replace('@@ -0,0 +1 @@\n+target\n', '@@ -0,0 +1,2 @@\n+target\n+extra\n')]) {
    const result = await snapshot(raw);
    assert.equal(result.completeness, 'incomplete');
    assert.ok(result.errors.some(error => error.part === 'diff'));
  }
});

test('requires complete rename metadata even for a zero-line rename', async () => {
  const renamed = { filename: 'new name.txt', previous_filename: 'old name.txt', additions: 0, deletions: 0, status: 'renamed' };
  const header = 'diff --git a/old name.txt b/new name.txt\n';
  for (const raw of [header, `${header}similarity index 100%\nrename from old name.txt\n`, `${header}similarity index 100%\nrename from wrong.txt\nrename to new name.txt\n`]) {
    const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pages: [[renamed]], raw }).request });
    assert.equal(snapshot.completeness, 'incomplete');
    assert.ok(snapshot.errors.some(e => e.part === 'diff'));
  }
  const raw = `${header}similarity index 100%\nrename from old name.txt\nrename to new name.txt\n`;
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pages: [[renamed]], raw }).request });
  assert.equal(snapshot.completeness, 'complete');
  const twoFiles = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({
    pr: metadata({ changed_files: 2 }), pages: [[renamed, file]], raw: header + diff,
  }).request });
  assert.equal(twoFiles.completeness, 'incomplete');
  assert.ok(twoFiles.errors.some(e => e.part === 'diff'));
  const unicode = { ...renamed, previous_filename: '이전.txt', filename: '새.txt' };
  const quoted = 'diff --git "a/\\354\\235\\264\\354\\240\\204.txt" "b/\\354\\203\\210.txt"\nsimilarity index 100%\nrename from "\\354\\235\\264\\354\\240\\204.txt"\nrename to "\\354\\203\\210.txt"\n';
  const unicodeSnapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pages: [[unicode]], raw: quoted }).request });
  assert.equal(unicodeSnapshot.completeness, 'complete');
});

test('distinguishes absent, failed and truncated base rules', async () => {
  for (const [review, status] of [[Object.assign(new Error('not found'), { status: 404 }), 'missing'], [new Error('network error'), 'error'], [{ type: 'file', encoding: 'base64', content: 'cnVsZXM=', size: 8 }, 'error']]) {
    const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ review }).request });
    assert.equal(snapshot.completeness, 'incomplete');
    assert.equal(snapshot.review.status, status);
    assert.ok(snapshot.errors.some(e => e.part === 'review'));
  }
});

test('distinguishes changed SHA from an unavailable recheck', async () => {
  const changed = metadata({ base: { ...metadata().base, sha: other } });
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ last: changed }).request });
  assert.equal(snapshot.completeness, 'incomplete');
  assert.deepEqual(snapshot.freshness, { status: 'stale', baseChanged: true, headChanged: false, metadataChanged: false });
  const headChanged = metadata({ head: { ...metadata().head, sha: other } });
  assert.deepEqual(await checkPrSnapshot(snapshot, { request: async () => headChanged, checkLinked: false }), { status: 'stale', baseChanged: false, headChanged: true, metadataChanged: false });
  const editedBody = await checkPrSnapshot(snapshot, { request: async () => metadata({ body: 'changed' }), checkLinked: false });
  assert.deepEqual(editedBody, { status: 'stale', baseChanged: false, headChanged: false, metadataChanged: true });
  const unavailable = await checkPrSnapshot(snapshot, { request: async () => { throw new Error('offline'); } });
  assert.deepEqual(unavailable, { status: 'unavailable', error: 'offline' });
});

test('detects a base branch change with the same SHA', async () => {
  const changed = metadata({ base: { ...metadata().base, ref: 'release' } });
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ last: changed }).request });
  assert.equal(snapshot.base.ref, 'main');
  assert.equal(snapshot.completeness, 'incomplete');
  assert.equal(snapshot.freshness.status, 'stale');
  assert.equal(snapshot.freshness.baseChanged, true);
});

test('missing base refs cannot establish freshness', async () => {
  const snapshot = await capturePrSnapshot(17, { repo: 'owner/repo', request: api().request });
  for (const ref of [undefined, null, '', '   ']) {
    const old = structuredClone(snapshot); old.base.ref = ref;
    assert.equal((await checkPrSnapshot(old, { request: async () => metadata(), checkLinked: false })).status, 'unavailable');
    const response = metadata({ base: { ...metadata().base, ref } });
    assert.equal((await checkPrSnapshot(snapshot, { request: async () => response, checkLinked: false })).status, 'unavailable');
    await assert.rejects(capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: response }).request }));
  }
});

test('marks file cap, duplicate pages and fetch errors incomplete', async () => {
  const first = Array.from({ length: 100 }, (_, i) => ({ ...file, filename: `file-${i}` }));
  const duplicate = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: metadata({ changed_files: 101 }), pages: [first, [first[0]]] }).request });
  assert.ok(duplicate.errors.some(e => e.part === 'files'));
  const many = Array.from({ length: 3000 }, (_, i) => ({ ...file, filename: `file-${i}` }));
  const pages = Array.from({ length: 30 }, (_, i) => many.slice(i * 100, i * 100 + 100));
  const capped = await capturePrSnapshot(17, { repo: 'owner/repo', request: api({ pr: metadata({ changed_files: 3000 }), pages, raw: '' }).request });
  assert.ok(capped.errors.some(e => e.part === 'files' && /limit/.test(e.message)));
  const source = api().request;
  const failed = await capturePrSnapshot(17, { repo: 'owner/repo', request: async args => { if (args.path.includes('/files?')) throw new Error('offline'); return source(args); } });
  assert.ok(failed.errors.some(e => e.part === 'files' && /offline/.test(e.message)));
});
