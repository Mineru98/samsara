import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTracker, setTrackerStatus } from './issue-tracker.mjs';

// #504. 동시 배치에서 GitHub 가 GraphQL(gh issue view·edit·comment)을 rate limit 으로 거부해도 REST(gh api)로 이어간다.
// 가짜 gh 는 issue 하위 명령을 $ISSUE_ERR 로 실패시키고, 받은 인자를 $CALLS 에 남긴다.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$CALLS"
case "$1" in
  issue) echo "$ISSUE_ERR" >&2; exit 1;;
  label) exit 0;;
  api) case "$*" in
    *"issues/5/comments --paginate"*) echo '[[{"user":{"login":"u"},"body":"hi","created_at":"2026-12-10T00:00:00Z"}]]';;
    *"issues/5/comments"*) echo '{"id":1}';;
    *"labels/gone"*) echo "gh: Label does not exist (HTTP 404)" >&2; exit 1;;
    *"labels/locked"*) echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1;;
    *"issues/5/labels"*) echo '[]';;
    *"issues/5") echo '{"number":5,"title":"t","state":"open","body":"b","labels":[{"name":"status:in-process"}],"assignees":[{"login":"a"}],"milestone":null,"html_url":"https://github.com/o/n/issues/5","created_at":"c","updated_at":"u"}';;
    *) exit 1;;
  esac;;
esac
`;

function fakeGh(t, issueErr) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tracker-rest-'));
  writeFileSync(path.join(dir, 'gh'), FAKE_GH);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, CALLS: process.env.CALLS, ISSUE_ERR: process.env.ISSUE_ERR };
  Object.assign(process.env, { PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, CALLS: path.join(dir, 'calls'), ISSUE_ERR: issueErr });
  writeFileSync(process.env.CALLS, '');
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });
  const tracker = createTracker(dir, { settings: {}, repo: 'o/n' });
  return { dir, tracker, calls: () => readFileSync(process.env.CALLS, 'utf8').split('\n').filter((l) => l.startsWith('api ')) };
}

const RATE_LIMITED = 'GraphQL: API rate limit already exceeded for user ID 1.';

test('GraphQL 이 rate limit 으로 거부하면 상태 라벨 전환은 REST 로 이슈를 읽고 라벨을 바꾼다', (t) => {
  const { tracker, calls } = fakeGh(t, RATE_LIMITED);
  const r = setTrackerStatus(tracker, 5, 'review', { quiet: true });
  assert.deepEqual([r.ok, r.changed, r.previous, r.status], [true, true, 'status:in-process', 'status:review']);
  assert.deepEqual(calls().filter((c) => c.includes('labels')), [
    'api -X POST repos/o/n/issues/5/labels -f labels[]=status:review',
    'api -X DELETE repos/o/n/issues/5/labels/status%3Ain-process',
  ]);
});

test('REST 라벨 제거는 이미 없는 라벨을 지운 것으로 본다(다시 실행해도 같은 결과)', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED);
  assert.equal(tracker.issueUpdateLabels(5, { add: ['status:review'], remove: ['gone'] }).ok, true);
  assert.equal(tracker.issueUpdateLabels(5, { remove: ['locked'] }).ok, false, '404 가 아닌 제거 실패는 실패로 남는다');
});

test('GraphQL 이 rate limit 으로 거부하면 이슈 조회는 REST 응답을 gh 와 같은 모양으로 돌려준다', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED);
  const issue = tracker.issueView(5);
  assert.equal(issue.state, 'OPEN');
  assert.deepEqual(issue.labels, [{ name: 'status:in-process' }]);
  assert.deepEqual(issue.assignees, [{ login: 'a' }]);
  assert.equal(issue.url, 'https://github.com/o/n/issues/5');
  assert.deepEqual(issue.comments, [{ author: { login: 'u' }, body: 'hi', createdAt: '2026-12-10T00:00:00Z' }]);
});

test('GraphQL 이 rate limit 으로 거부하면 코멘트는 REST 로 같은 본문 파일을 올린다', (t) => {
  const { dir, tracker, calls } = fakeGh(t, RATE_LIMITED);
  const body = path.join(dir, 'comment.md');
  writeFileSync(body, '리포트\n');
  assert.equal(tracker.issueComment(5, body).ok, true);
  assert.deepEqual(calls(), [`api -X POST repos/o/n/issues/5/comments -F body=@${body}`]);
});

test('rate limit 이 아닌 실패는 서버가 처리했을 수 있어 REST 로 다시 보내지 않는다', (t) => {
  const { dir, tracker, calls } = fakeGh(t, 'HTTP 502: Bad Gateway');
  const body = path.join(dir, 'comment.md');
  writeFileSync(body, '리포트\n');
  assert.equal(tracker.issueComment(5, body).ok, false);
  assert.equal(tracker.issueUpdateLabels(5, { add: ['status:review'] }).ok, false);
  assert.equal(tracker.issueView(5), null);
  assert.deepEqual(calls(), []);
});
