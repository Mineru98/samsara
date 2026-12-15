import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #144. merge 는 검사한 head 로만 일어나야 하고, head 변경은 approval 이 아니라
 * head-changed 로 분류돼야 한다. gh 는 argv 를 기록하는 가짜로 바꿔 끼운다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
// #206/#309: approve 가 base 와 head 를 실제로 합쳐 보므로 둘 다 저장소에 있는 커밋이어야 한다. setup 이 정한다.
let INSPECTED;
let BASE;

const FAKE_GH = `#!/bin/sh
echo "gh $*" >> "$FAKE_GH_LOG"
case "$1 $2" in
  "pr view") if [ -f "$FAKE_GH_LOG.merged" ]; then printf '%s\\n' "$FAKE_PR_MERGED"; else printf '%s\\n' "$FAKE_PR"; fi ;;
  "pr merge") if [ -n "$FAKE_MERGE_FAIL" ]; then echo "$FAKE_MERGE_FAIL" >&2; exit 1; fi; touch "$FAKE_GH_LOG.merged" ;;
  "pr checks") echo '[{"name":"ci","bucket":"pass"}]' ;;
esac
exit 0
`;

function setup(initArgs = []) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-merge-head-'));
  const bin = path.join(tmp, 'bin');
  const root = path.join(tmp, 'repo');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  mkdirSync(path.join(root, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(root, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  spawnSync('git', ['init', ...initArgs, '-q', '-b', 'main', root]);
  const commit = (m) => {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', m], { cwd: root });
    return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  };
  BASE = commit('base');
  // #213: merge 는 head 에 실린 review.json 이 그 head 의 코드에 유효해야 한다. 증거 전용 커밋이라 BASE 리뷰가 유효하다.
  writeFileSync(path.join(root, '.issue', '7', 'evidence', 'review.json'),
    JSON.stringify({ schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', reviewedSha: BASE, findings: [] }));
  spawnSync('git', ['add', '-f', '.issue/7/evidence/review.json'], { cwd: root });
  INSPECTED = commit('inspected');
  // #216: merge 는 실행 직전에 원격 base ref 를 읽는다. 원격 main 은 PR 의 base 다.
  spawnSync('git', ['init', ...initArgs, '-q', '--bare', path.join(tmp, 'origin.git')]);
  spawnSync('git', ['remote', 'add', 'origin', path.join(tmp, 'origin.git')], { cwd: root });
  spawnSync('git', ['push', '-q', 'origin', `${BASE}:refs/heads/main`], { cwd: root });
  return { tmp, bin, root, log: path.join(tmp, 'gh.log'), cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

function env(ctx, pr, mergeFail = '') {
  return {
    ...process.env,
    PATH: `${ctx.bin}${path.delimiter}${process.env.PATH}`,
    FAKE_GH_LOG: ctx.log,
    FAKE_PR: JSON.stringify({ state: 'OPEN', headRefName: 'fix/7-x', baseRefName: 'main', closingIssuesReferences: [], ...pr }),
    FAKE_PR_MERGED: JSON.stringify({ headRefName: 'fix/7-x', baseRefName: 'main', closingIssuesReferences: [], ...pr, state: 'MERGED', mergeCommit: { oid: ctx.mergeCommit ?? 'c'.repeat(40) } }),
    FAKE_MERGE_FAIL: mergeFail,
  };
}

// #206: merge 는 승인 레코드가 있어야 실행된다. 검사한 head 를 사용자가 승인한 상태를 먼저 기록한다.
function approve(ctx) {
  const batch = path.join(ctx.tmp, 'batch.txt');
  writeFileSync(batch, `MERGE-BATCH pr=#42 head=${INSPECTED} preflight=clean ci=success critic=proceed\n`);
  const r = spawnSync('node', [SCRIPT, 'approve', '--operation', 'pr-merge', '--batch-file', batch], {
    cwd: ctx.root, encoding: 'utf8',
    env: env(ctx, { headRefOid: INSPECTED, baseRefOid: BASE, title: 'PR', body: '', commits: [] }),
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

function merge(ctx, { currentHead = INSPECTED, mergeFail = '', args = ['--head', INSPECTED],
  title = 'PR', body = '', commits = [], baseRefOid = BASE } = {}) {
  approve(ctx);
  const r = spawnSync('node', [SCRIPT, 'merge', '--pr', '42', '--method', 'squash', ...args], {
    cwd: ctx.root,
    encoding: 'utf8',
    env: env(ctx, { headRefOid: currentHead, baseRefOid, title, body, commits }, mergeFail),
  });
  const calls = existsSync(ctx.log) ? readFileSync(ctx.log, 'utf8').trim().split('\n') : [];
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* fail() 는 stderr 로만 쓴다 */ }
  return { code: r.status, json, stderr: r.stderr, merges: calls.filter((c) => c.startsWith('gh pr merge')) };
}

test('merge 는 검사한 head 를 --match-head-commit 으로 gh 에 넘긴다', () => {
  const ctx = setup();
  try {
    const r = merge(ctx);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.merged, true);
    assert.deepEqual(r.merges, [`gh pr merge 42 --squash --match-head-commit ${INSPECTED}`]);
  } finally {
    ctx.cleanup();
  }
});

test('SHA-256 저장소에서 원격 base, 승인한 head, merge commit 을 64자리로 보존한다', (t) => {
  const ctx = setup(['--object-format=sha256']);
  t.after(ctx.cleanup);
  ctx.mergeCommit = 'c'.repeat(64);
  assert.equal(INSPECTED.length, 64);
  const r = merge(ctx);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.verifiedBase, BASE);
  assert.equal(r.json.mergeCommit, ctx.mergeCommit);
  assert.deepEqual(r.merges, [`gh pr merge 42 --squash --match-head-commit ${INSPECTED}`]);
});

test('PR head 가 검사한 head 와 다르면 gh merge 를 부르지 않고 head-changed 로 실패한다', () => {
  const ctx = setup();
  try {
    const r = merge(ctx, { currentHead: 'b'.repeat(40) });
    assert.equal(r.code, 1);
    assert.equal(r.json.merged, false);
    assert.equal(r.json.cause, 'head-changed');
    assert.equal(r.json.expectedHead, INSPECTED);
    assert.equal(r.json.currentHead, 'b'.repeat(40));
    assert.deepEqual(r.merges, []);
  } finally {
    ctx.cleanup();
  }
});

test('승인한 head 가 rebase·amend 로 바뀌면 rewrite 로 알리고 재검증 대상을 낸다', () => {
  const ctx = setup();
  try {
    const tree = spawnSync('git', ['rev-parse', `${INSPECTED}^{tree}`], { cwd: ctx.root, encoding: 'utf8' }).stdout.trim();
    const commitOn = (parent, message) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', '-p', parent, '-m', message, tree],
      { cwd: ctx.root, encoding: 'utf8' }).stdout.trim();
    const rewritten = merge(ctx, { currentHead: commitOn(BASE, 'inspected (amended)') });
    assert.equal(rewritten.json.holdCode, 'STALE_HEAD');
    assert.equal(rewritten.json.history, 'rewritten');
    assert.deepEqual(rewritten.json.revalidate, ['review', 'evidence', 'pr-head', 'merge-approval', 'ci']);
    assert.deepEqual(rewritten.merges, []);

    const appended = merge(ctx, { currentHead: commitOn(INSPECTED, 'later') });
    assert.equal(appended.json.holdCode, 'STALE_HEAD');
    assert.equal(appended.json.history, 'appended');
    assert.equal(appended.json.revalidate, undefined);
    assert.deepEqual(appended.merges, []);
  } finally {
    ctx.cleanup();
  }
});

test('PR 본문이나 커밋 메시지의 attribution은 merge 전에 차단한다', () => {
  const ctx = setup();
  try {
    for (const patch of [
      { body: '요약\n\nGenerated by Claude Code' },
      { commits: [{ messageHeadline: 'fix: 요약', messageBody: 'Co-Authored-By: Claude <noreply@anthropic.com>' }] },
    ]) {
      const result = merge(ctx, patch);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /attribution/);
      assert.deepEqual(result.merges, []);
    }
  } finally {
    ctx.cleanup();
  }
});

test('gh 의 Head branch was modified 는 approval 이 아니라 head-changed 다', () => {
  const ctx = setup();
  try {
    const r = merge(ctx, { mergeFail: 'Head branch was modified. Review and try the merge again.' });
    assert.equal(r.code, 1);
    assert.equal(r.json.cause, 'head-changed');
    assert.match(r.json.hint, /gh pr merge 를 직접 호출하지 않는다/);
  } finally {
    ctx.cleanup();
  }
});

test('gh 응답이 커밋 100개로 채워졌으면 전체 PR 커밋 범위를 검사한다', () => {
  const ctx = setup();
  try {
    const git = (...args) => {
      const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=t@example.com', ...args],
        { cwd: ctx.root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('commit', '--allow-empty', '-m', 'base');
    const baseRefOid = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-m', 'fix: 요약', '-m', 'Generated by Claude Code');
    const currentHead = git('rev-parse', 'HEAD');
    const commits = Array.from({ length: 100 }, () => ({ messageHeadline: 'clean', messageBody: '' }));
    const result = merge(ctx, { baseRefOid, currentHead, args: ['--head', currentHead], commits });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /attribution/);
    assert.deepEqual(result.merges, []);
  } finally {
    ctx.cleanup();
  }
});

test('리뷰 승인 부족은 여전히 approval 이다', () => {
  const ctx = setup();
  try {
    const r = merge(ctx, { mergeFail: 'At least 1 approving review is required by reviewers with write access.' });
    assert.equal(r.json.cause, 'approval');
  } finally {
    ctx.cleanup();
  }
});

test('--head 없이는 merge 하지 않는다', () => {
  const ctx = setup();
  try {
    const r = merge(ctx, { args: [] });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /^✗ merge 에 --head <검사한 head sha> 가 필요하다\n\n사용법:/);
    assert.deepEqual(r.merges, []);
  } finally {
    ctx.cleanup();
  }
});
