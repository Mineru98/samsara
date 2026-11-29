import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';

const script = new URL('./issue-merge.mjs', import.meta.url).pathname;
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'merge-auto-')));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const repo = path.join(dir, 'repo');
const worktreeRoot = path.join(dir, 'wts');
const worktree = path.join(worktreeRoot, 'repo-issue-7');
mkdirSync(repo);
mkdirSync(worktreeRoot);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
git('worktree', 'add', '-q', '-b', 'feat/7-x', worktree);

function phase(phaseId, data) {
  const request = path.join(dir, 'request.json');
  writeFileSync(request, canonicalJsonBytes({
    apiVersion: 'issue-phase/v1', contractId: 'issue-merge-phase-api-v1', phaseId,
    checkpoint: { id: 'auto-test', attempt: 1 }, data,
  }));
  const result = spawnSync(process.execPath, [script, 'phase', '--request', request], { encoding: 'utf8' });
  assert.ok([0, 3].includes(result.status), result.stderr);
  return JSON.parse(result.stdout);
}

const push = { action: 'push', branch: 'feat/7-x', conflictAttempt: 1, criticVerdict: 'proceed', worktree };
const pass = { autoProceed: true, criticBlocking: 0, criticWarnings: 0, pathDecisions: 0 };
const pushArgv = ['resolve', '--worktree', worktree, '--continue', '--push'];

test('critic PASS push proposes the unforced push without approval', () => {
  const result = phase('issue-merge.resolve-review', { ...push, ...pass });
  assert.equal(result.data.holdCode, 'EFFECT_PROPOSED');
  assert.equal(result.proposedEffect.type, 'conflict-resolution-push');
  assert.equal(result.proposedEffect.classification, 'local-idempotent');
  assert.equal(result.proposedEffect.approvalId, null);
  assert.deepEqual(result.proposedEffect.request.argv, pushArgv);
  assert.ok(!result.proposedEffect.request.argv.includes('--force'));
});

test('push stays approval-required when any auto condition is missing', () => {
  for (const patch of [
    { autoProceed: false }, { autoProceed: undefined }, { criticWarnings: 1 }, { criticBlocking: 1 },
    { pathDecisions: 1 }, { pathDecisions: undefined }, { criticWarnings: undefined },
  ]) {
    const data = Object.fromEntries(Object.entries({ ...push, ...pass, ...patch }).filter(([, v]) => v !== undefined));
    const result = phase('issue-merge.resolve-review', data);
    assert.equal(result.data.holdCode, 'CONFLICT_PUSH_APPROVAL_REQUIRED', JSON.stringify(patch));
    assert.equal(result.proposedEffect.classification, 'approval-required');
    assert.ok(result.proposedEffect.approvalId);
  }
});

test('critic block or revise still holds before any push effect', () => {
  for (const [criticVerdict, code] of [['block', 'CRITIC_BLOCK'], ['revise', 'CRITIC_REVISION_REQUIRED']]) {
    const result = phase('issue-merge.resolve-review', { ...push, ...pass, criticVerdict });
    assert.equal(result.data.holdCode, code);
    assert.equal(result.proposedEffect, null);
  }
});

test('explicit push approval keeps the approval-required effect', () => {
  const result = phase('issue-merge.resolve-review', { ...push, pushApproved: true });
  assert.equal(result.data.holdCode, 'EFFECT_PROPOSED');
  assert.equal(result.proposedEffect.classification, 'approval-required');
});

const cleanup = {
  subcheckpoint: 'cleanup', issue: 7, integrationPassed: true, issueClosed: true, branch: 'feat/7-x',
  repositoryRoot: realpathSync(repo), worktreeRoot, worktree, registeredWorktree: worktree,
};

test('dry-run auto cleanup proposes removal without approval and completes once removed', () => {
  const proposed = phase('issue-merge.close-cleanup', { ...cleanup, autoProceed: true, cleanupAuto: true });
  assert.equal(proposed.data.holdCode, 'EFFECT_PROPOSED');
  assert.equal(proposed.proposedEffect.type, 'closed-issue-worktree-cleanup');
  assert.equal(proposed.proposedEffect.classification, 'local-idempotent');
  assert.equal(proposed.proposedEffect.approvalId, null);
  assert.deepEqual(proposed.proposedEffect.request.argv, ['cleanup', '--worktree', worktree, '--branch', 'feat/7-x']);

  const done = phase('issue-merge.close-cleanup', {
    ...cleanup, autoProceed: true, cleanupAuto: true, worktreeRemoved: true,
  });
  assert.equal(done.handback.disposition, 'complete');
  assert.equal(done.data.worktreeRemoved, true);
});

test('cleanup stays approval-required without dry-run auto or with autoProceed off', () => {
  for (const patch of [{}, { autoProceed: true, cleanupAuto: false }, { autoProceed: false, cleanupAuto: true }]) {
    const result = phase('issue-merge.close-cleanup', { ...cleanup, ...patch });
    assert.equal(result.data.holdCode, 'CLEANUP_APPROVAL_REQUIRED', JSON.stringify(patch));
    assert.equal(result.proposedEffect.classification, 'approval-required');
  }
});

test('auto cleanup does not bypass the closed-issue gate', () => {
  const result = phase('issue-merge.close-cleanup', {
    ...cleanup, issueClosed: false, autoProceed: true, cleanupAuto: true,
  });
  assert.equal(result.data.holdCode, 'ISSUE_NOT_CLOSED');
  assert.equal(result.proposedEffect, null);
});
