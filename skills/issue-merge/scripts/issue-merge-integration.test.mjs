import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';

/*
 * T32. merge 뒤 통합 검증이 실패한 PR 을 phase API 로 끝까지 따라간다.
 * 실패 결정·재오픈 승인을 거치는 동안 close 효과가 한 번도 제안되지 않고,
 * 같은 checkpoint 를 다시 부르면 같은 자리에서 이어지는지 본다.
 */
const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'merge-integration-')));
test.after(() => rmSync(dir, { recursive: true, force: true }));

let attempt = 0;
function phase(phaseId, data) {
  attempt += 1;
  const request = path.join(dir, `request-${attempt}.json`);
  writeFileSync(request, canonicalJsonBytes({
    apiVersion: 'issue-phase/v1', contractId: 'issue-merge-phase-api-v1', phaseId,
    checkpoint: { id: 'integration-test', attempt: 1 }, data,
  }));
  const result = spawnSync(process.execPath, [script, 'phase', '--request', request], { cwd: dir, encoding: 'utf8' });
  assert.ok([0, 3].includes(result.status), result.stderr);
  return JSON.parse(result.stdout);
}

const mergeSha = 'c'.repeat(40);
const verify = (patch) => phase('issue-merge.merge-verify', { subcheckpoint: 'integration-verification', issue: 7, mergeSha, ...patch });
const close = (patch) => phase('issue-merge.close-cleanup', { subcheckpoint: 'close', issue: 7, ...patch });
const proposesClose = (envelope) => envelope.proposedEffect?.type === 'verified-issue-close';

test('T32 통합 검증이 실패하면 담당자 결정 전까지 멈추고 close 효과를 내지 않는다', () => {
  const failed = verify({ integrationPassed: false });
  assert.equal(failed.handback.disposition, 'held');
  assert.equal(failed.handback.resume, 'same');
  assert.equal(failed.data.holdCode, 'INTEGRATION_OWNER_DECISION_REQUIRED');
  assert.equal(failed.proposedEffect, null);

  assert.deepEqual(verify({ integrationPassed: false }).data, failed.data, '재실행은 같은 자리에서 다시 멈춘다');

  for (const integrationPassed of [false, undefined]) {
    const data = integrationPassed === undefined ? {} : { integrationPassed };
    const blocked = close(data);
    assert.equal(blocked.data.holdCode, 'INTEGRATION_NOT_VERIFIED');
    assert.equal(blocked.proposedEffect, null, '통합 검증을 통과하지 않은 이슈는 닫지 않는다');
  }
});

test('T32 되돌리기 결정은 승인을 받아야 진행하고, 자동으로 닫힌 이슈는 재오픈 승인을 거친다', () => {
  const decision = verify({ integrationPassed: false, decision: 'revert-rework' });
  assert.equal(decision.data.holdCode, 'RECOVERY_APPROVAL_REQUIRED');
  assert.equal(decision.proposedEffect.type, 'merge-revert-rework');
  assert.equal(decision.proposedEffect.classification, 'approval-required');
  assert.deepEqual(decision.proposedEffect.request, { issue: 7, mergeSha });

  const reopen = verify({ integrationPassed: false, decision: 'revert-rework', decisionApproved: true, autoClosed: true });
  assert.equal(reopen.data.holdCode, 'REOPEN_APPROVAL_REQUIRED');
  assert.equal(reopen.proposedEffect.type, 'issue-reopen');

  const recorded = verify({
    integrationPassed: false, decision: 'revert-rework', decisionApproved: true, autoClosed: true, reopenApproved: true,
  });
  assert.equal(recorded.handback.disposition, 'complete');
  assert.deepEqual(recorded.data, { integrationPassed: false, acceptedDecision: 'revert-rework', reopenApproved: true });
  assert.deepEqual(recorded.observedFacts, [{ kind: 'integration-verification', value: { passed: false, mergeSha } }]);
  assert.ok(!proposesClose(close({ integrationPassed: recorded.data.integrationPassed })), '실패를 받아들인 뒤에도 close 는 막힌다');
});

test('T32 후속 이슈·실패 수용 결정도 승인 전에는 진행하지 않는다', () => {
  const followUp = verify({ integrationPassed: false, decision: 'follow-up-issue' });
  assert.equal(followUp.data.holdCode, 'RECOVERY_APPROVAL_REQUIRED');
  assert.equal(followUp.proposedEffect.type, 'integration-follow-up-issue');
  assert.equal(verify({ integrationPassed: false, decision: 'accept-failure' }).data.holdCode, 'INTEGRATION_OWNER_DECISION_REQUIRED');
  assert.equal(verify({ integrationPassed: false, decision: 'retry-later', decisionApproved: true }).data.holdCode, 'INTEGRATION_OWNER_DECISION_REQUIRED');
});

test('T32 복구 뒤 통합 검증을 다시 통과해야 verified-issue-close 가 제안된다', () => {
  const passed = verify({ integrationPassed: true });
  assert.equal(passed.handback.disposition, 'complete');
  assert.equal(passed.data.integrationPassed, true);

  const proposed = close({ integrationPassed: passed.data.integrationPassed });
  assert.equal(proposed.data.holdCode, 'EFFECT_PROPOSED');
  assert.ok(proposesClose(proposed));
  assert.deepEqual(proposed.proposedEffect.request, { argv: ['close', '--issue', '7', '--integration', 'passed'] });
});
