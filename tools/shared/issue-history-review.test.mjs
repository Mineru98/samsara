import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewState } from './issue-history.mjs';

const sha = 'a'.repeat(40);
const state = (review) => reviewState(process.cwd(), JSON.stringify({ reviewedSha: sha, findings: [], ...review }), { head: sha }).state;

test('전부 건너뛴 기존 reviewed 결과는 완료된 리뷰가 아니다', () => {
  assert.equal(state({ status: 'reviewed', coverage: { total_files: 2, reviewed_files: 0, skipped_files: [{ path: 'a', reason: 'skip' }, { path: 'b', reason: 'skip' }] } }), 'incomplete');
});

test('명시적 incomplete 결과는 불완전 상태다', () => {
  assert.equal(state({ status: 'incomplete', coverage: { total_files: 1, reviewed_files: 0, skipped_files: [{ path: 'a', reason: 'skip' }] } }), 'incomplete');
});

test('기존 reviewed 및 명시적 skip 결과는 기존 상태를 유지한다', () => {
  assert.equal(state({ status: 'reviewed', coverage: { total_files: 2, reviewed_files: 1, skipped_files: [{ path: 'a', reason: 'skip' }] } }), 'reviewed');
  assert.equal(state({ status: 'reviewed' }), 'reviewed');
  assert.equal(state({ status: 'skipped', skipReason: 'not applicable' }), 'skipped-with-reason');
  assert.equal(state({ status: 'reviewed', coverage: { reviewed_files: 1 }, findings: [{ severity: 'high' }] }), 'failed');
});
