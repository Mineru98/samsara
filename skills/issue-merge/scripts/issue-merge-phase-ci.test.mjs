import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';

const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
function phase(data) {
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-ci-'));
  try {
    const request = path.join(dir, 'request.json');
    writeFileSync(request, canonicalJsonBytes({ apiVersion: 'issue-phase/v1', contractId: 'issue-merge-phase-api-v1', phaseId: 'issue-merge.merge-verify', checkpoint: { id: 'ci-test', attempt: 1 }, data }));
    const result = spawnSync(process.execPath, [script, 'phase', '--request', request], { encoding: 'utf8' });
    assert.ok([0, 3].includes(result.status), result.stderr);
    return JSON.parse(result.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
for (const ci of ['success', 'none', 'failure', 'pending', 'unknown']) {
  test(`CI checkpoint preserves ${ci} and only accepts success or no checks`, () => {
    const result = phase({ subcheckpoint: 'ci', ci });
    assert.equal(result.data.ci, ci);
    assert.equal(result.handback.disposition, ['success', 'none'].includes(ci) ? 'complete' : 'held');
  });
}
const gates = { subcheckpoint: 'merge', pr: 157, onto: 'base', accumulatedOnto: 'base', baseHead: 'base', expectedBaseHead: 'base', headSha: 'a'.repeat(40), expectedHeadSha: 'a'.repeat(40), bodySha256: 'body', expectedBodySha256: 'body', checksSha256: 'checks', expectedChecksSha256: 'checks', preflightClean: true, criticVerdict: 'proceed', triggerCount: 0, mergeApproved: true };
test('no checks proposes the requested merge and records none honestly', () => {
  const result = phase({ ...gates, ci: 'none' });
  assert.equal(result.data.holdCode, 'EFFECT_PROPOSED');
  assert.deepEqual(result.proposedEffect.request.argv.slice(0, 3), ['merge', '--pr', '157']);
  assert.equal(result.observedFacts.find(f => f.kind === 'merge-gates').value.ci, 'none');
});
test('no checks does not bypass approval, preflight, or failed CI', () => {
  for (const [patch, code] of [[{ mergeApproved: false }, 'MERGE_APPROVAL_REQUIRED'], [{ preflightClean: false }, 'PREFLIGHT_NOT_CLEAN'], [{ ci: 'failure' }, 'CI_NOT_SUCCESSFUL']]) {
    const result = phase({ ...gates, ci: 'none', ...patch });
    assert.equal(result.data.holdCode, code);
    assert.equal(result.proposedEffect, null);
  }
});
test('one approval result can authorize multiple PR heads and leave others blocked', () => {
  const candidates = [
    { pr: 157, head: 'a'.repeat(40) },
    { pr: 158, head: 'b'.repeat(40) },
    { pr: 159, head: 'c'.repeat(40) },
  ];
  const [first, second, third] = candidates;
  const approvedHeads = new Map([[first.pr, first.head], [second.pr, second.head]]);
  const run = ({ pr, head }) => phase({
    ...gates, ci: 'none', pr, headSha: approvedHeads.get(pr) ?? head,
    expectedHeadSha: head, mergeApproved: approvedHeads.has(pr),
  });

  const initial = candidates.map(run);
  assert.deepEqual(initial.map(result => result.data.holdCode),
    ['EFFECT_PROPOSED', 'EFFECT_PROPOSED', 'MERGE_APPROVAL_REQUIRED']);
  assert.deepEqual(initial.slice(0, 2).map(result => result.proposedEffect.request.argv.slice(2, 5)),
    [first, second].map(({ pr, head }) => [String(pr), '--head', head]));
  assert.equal(initial[2].proposedEffect, null);

  const updated = { ...second, head: 'd'.repeat(40) };
  assert.equal(run(updated).data.holdCode, 'STALE_HEAD');
  approvedHeads.set(updated.pr, updated.head);
  assert.deepEqual(run(updated).proposedEffect.request.argv.slice(2, 5),
    [String(updated.pr), '--head', updated.head]);
  assert.equal(run(first).proposedEffect.approvalId, initial[0].proposedEffect.approvalId);
  assert.equal(run(third).data.holdCode, 'MERGE_APPROVAL_REQUIRED');
});
