import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { run } from './issue-exec.mjs';
import { createTracker, gitHost } from './issue-tracker.mjs';

// #356 QA cycle 5 J05. gh 가 오류 문장에 토큰을 실어도 auth().detail·issueLookup().detail·실행 결과 err 에는 가린 값만 남는다.
const TOKEN = `ghp_${'Qa7'.repeat(12)}`;
const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "auth status") echo "HTTP 401: Bad credentials token ${TOKEN}" >&2; exit 1;;
  "api rate_limit") echo "HTTP 401: Bad credentials" >&2; exit 1;;
  "issue view") echo "GraphQL: Could not resolve to an issue or pull request with the number of 130. Authorization: token ${TOKEN}" >&2; exit 1;;
  "pr list") echo "HTTP 502: upstream GITHUB_TOKEN=${TOKEN}" >&2; exit 1;;
esac
exit 1
`;

function fakeGh(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tracker-redact-'));
  writeFileSync(path.join(dir, 'gh'), FAKE_GH);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  process.env.HOME = dir;
  t.after(() => {
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('gh auth status 실패 문장은 원인을 남기고 토큰만 가린 채 auth().detail 에 담긴다', (t) => {
  const dir = fakeGh(t);
  for (const auth of [gitHost.auth(), createTracker(dir, { settings: {}, repo: 'o/n' }).auth()]) {
    assert.equal(auth.ok, false);
    assert.match(auth.detail, /^HTTP 401: Bad credentials token \[REDACTED\]$/);
  }
});

test('없는 이슈 조회 문장은 missing 으로 가르고 토큰만 가린 채 issueLookup().detail 에 담긴다', (t) => {
  const dir = fakeGh(t);
  const lookup = createTracker(dir, { settings: {}, repo: 'o/n' }).issueLookup(130);
  assert.equal(lookup.missing, true);
  assert.match(lookup.detail, /Could not resolve to an issue .* Authorization: token \[REDACTED\]$/);
  assert.ok(!lookup.detail.includes(TOKEN));
});

test('gh pr list 실패의 실행 결과 err 는 민감한 NAME=값 을 가린다', (t) => {
  fakeGh(t);
  const r = run('gh', ['pr', 'list']);
  assert.equal(r.code, 1);
  assert.equal(r.err, 'HTTP 502: upstream GITHUB_TOKEN=[REDACTED]');
});
