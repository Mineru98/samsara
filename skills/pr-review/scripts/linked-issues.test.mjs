import test from 'node:test';
import assert from 'node:assert/strict';
import { collectLinkedIssues, unverifiedReferences } from './linked-issues.mjs';
import { buildReport } from './pr-review.mjs';

const target = { repo: 'owner/repo', number: 17 };
const issue = (number, body = '## 완료 기준\n- [ ] 동작 확인\n## 기타\n내용') => ({ number, title: `Issue ${number}`, body, url: `https://github.com/owner/repo/issues/${number}`, updatedAt: '2026-01-01T00:00:00Z', repository: { nameWithOwner: 'owner/repo' } });
const page = (nodes, totalCount = nodes.length, hasNextPage = false, endCursor = null) => ({ data: { repository: { pullRequest: { closingIssuesReferences: { totalCount, nodes, pageInfo: { hasNextPage, endCursor } } } } } });

test('collects GitHub closing links across pages with complete criteria and issue body', async () => {
  const queries = [];
  const result = await collectLinkedIssues(target, async ({ path, query }) => {
    assert.equal(path, 'graphql'); queries.push(query);
    return queries.length === 1 ? page([issue(8)], 2, true, 'cursor') : page([issue(9, '## Acceptance criteria\n- [ ] done')], 2);
  });
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.issues.map(item => [item.number, item.acceptanceCriteria]), [[8, ['## 완료 기준\n- [ ] 동작 확인']], [9, ['## Acceptance criteria\n- [ ] done']]]);
  assert.match(result.issues[0].body, /기타/);
  assert.match(queries[1], /after: "cursor"/);
});

test('does not infer links from unconfirmed references in the PR body', async () => {
  const linked = await collectLinkedIssues(target, async () => page([issue(8)]));
  assert.deepEqual(unverifiedReferences('Closes #8. Related #9 and other/repo#10 and https://github.com/other/repo/issues/11', target, linked), ['#9', 'other/repo#10', 'https://github.com/other/repo/issues/11']);
  assert.deepEqual(unverifiedReferences('No issue', target, linked), []);
});

test('empty linked issue list is a successful result', async () => {
  const result = await collectLinkedIssues(target, async () => page([]));
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.issues, []);
});

test('retains known links and marks inaccessible, invalid or incomplete pages', async () => {
  const cases = [
    async () => { throw new Error('permission denied'); },
    async () => ({ errors: [{ message: 'Forbidden' }], data: null }),
    async () => page([], 2),
    async () => page([issue(8)], 2, true, 'again'),
    async () => page([issue(8)], 3, true, null),
  ];
  for (const second of cases) {
    let calls = 0;
    const result = await collectLinkedIssues(target, async () => ++calls === 1 ? page([issue(8)], 2, true, 'again') : second());
    assert.equal(result.status, 'incomplete');
    assert.ok(result.errors.length);
    assert.equal(result.issues[0].number, 8);
  }
});

test('reports missing criteria and collection failures without calling them absent issues', async () => {
  const collected = await collectLinkedIssues(target, async () => page([issue(8, '## Background\nNo criteria section')]));
  assert.equal(collected.issues[0].criteriaStatus, 'missing');
  const snapshot = { target, base: { sha: 'a' }, head: {}, title: 'x', bodyStatus: 'available', completeness: 'complete', errors: [], review: { content: '' }, linkedIssues: collected };
  const output = { coverage: { reviewed_files: 1, skipped_files: [] }, findings: [], assessment: { executed_evidence: [{ source: 'CI', command: 'test', result: 'passed' }] } };
  let report = buildReport(snapshot, output, { status: 'current' });
  assert.ok(report.verification.missing.includes('Acceptance criteria missing or unrecognized: owner/repo#8'));
  assert.equal(report.blocking.status, 'unknown');
  snapshot.linkedIssues = { ...collected, status: 'incomplete', errors: ['permission denied'] };
  report = buildReport(snapshot, output, { status: 'current' });
  assert.ok(report.verification.missing.some(item => item.includes('permission denied')));
  assert.equal(report.linkedIssues.issues[0].number, 8);
});
