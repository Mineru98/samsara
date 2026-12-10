import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTracker, setTrackerStatus } from './issue-tracker.mjs';

// #504. 동시 배치에서 GitHub 가 GraphQL(gh issue view·edit·comment)을 rate limit 으로 거부해도 REST(gh api)로 이어간다.
// 가짜 gh 는 issue 하위 명령을 $ISSUE_ERR 로 실패시키고, 받은 인자를 $CALLS 에 남긴다.
// REST 는 $WANT_HOST 호스트(빈 값이면 --hostname 없음)의 repos/o/n 만 안다. 다른 호스트·경로는 404 다.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$CALLS"
case "$1" in
  issue) echo "$ISSUE_ERR" >&2; exit 1;;
  api) ;;
  *) exit 0;;
esac
shift
host=
if [ "$1" = --hostname ]; then host="$2"; shift 2; fi
if [ "$host" != "$WANT_HOST" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
case "$*" in
  "repos/o/n") echo "{\\"full_name\\":\\"$REPO_NAME\\"}";;
  "repos/o/n/issues/5") echo '{"number":5,"title":"t","state":"open","body":"b","labels":[{"name":"status:in-process"}],"assignees":[{"login":"a"}],"milestone":null,"html_url":"https://github.com/o/n/issues/5","created_at":"c","updated_at":"u"}';;
  "repos/o/n/issues/5/comments --paginate --slurp"|"repos/o/n/issues/5/comments?since="*" --paginate --slurp")
    if [ -n "$COMMENTS_ERR" ]; then echo "$COMMENTS_ERR" >&2; exit 1; fi
    printf "%s\\n" "$COMMENTS";;
  "-X POST repos/o/n/issues/5/comments "*)
    if [ -n "$POST_ERR" ]; then echo "$POST_ERR" >&2; exit 1; fi
    echo '{"id":1}';;
  "repos/o/n/issues/5/labels --paginate --slurp") printf "%s\\n" "$LABELS_NOW";;
  "-X POST repos/o/n/issues/5/labels "*) echo '[]';;
  "-X DELETE repos/o/n/issues/5/labels/gone") echo "gh: Label does not exist (HTTP 404)" >&2; exit 1;;
  "-X DELETE repos/o/n/issues/5/labels/locked") echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1;;
  "-X DELETE repos/o/n/issues/5/labels/"*) echo '[]';;
  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1;;
esac
`;

const ENV_KEYS = ['PATH', 'HOME', 'CALLS', 'ISSUE_ERR', 'WANT_HOST', 'REPO_NAME', 'COMMENTS', 'COMMENTS_ERR', 'POST_ERR', 'LABELS_NOW', 'GH_REPO', 'GH_HOST'];

function fakeGh(t, issueErr, { repo = 'o/n', root, env = {} } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tracker-rest-'));
  writeFileSync(path.join(dir, 'gh'), FAKE_GH);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  delete process.env.GH_REPO;
  delete process.env.GH_HOST;
  Object.assign(process.env, {
    PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, CALLS: path.join(dir, 'calls'), ISSUE_ERR: issueErr,
    WANT_HOST: '', REPO_NAME: 'o/n', COMMENTS: '[[{"user":{"login":"u"},"body":"hi","created_at":"2026-12-10T00:00:00Z"}]]',
    COMMENTS_ERR: '', POST_ERR: '', LABELS_NOW: '[[]]', ...env,
  });
  writeFileSync(process.env.CALLS, '');
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });
  const tracker = createTracker(root?.(dir) ?? dir, { settings: {}, repo });
  const calls = () => readFileSync(process.env.CALLS, 'utf8').split('\n').filter((l) => l.startsWith('api '));
  return { dir, tracker, calls, writes: () => calls().filter((c) => / -X (POST|DELETE|PATCH) /.test(c)) };
}

const RATE_LIMITED = 'GraphQL: API rate limit already exceeded for user ID 1.';

function bodyFile(dir, text = '리포트\n') {
  const file = path.join(dir, 'comment.md');
  writeFileSync(file, text);
  return file;
}

test('GraphQL 이 rate limit 으로 거부하면 상태 라벨 전환은 REST 로 이슈를 읽고 라벨을 바꾼다', (t) => {
  const { tracker, writes } = fakeGh(t, RATE_LIMITED);
  const r = setTrackerStatus(tracker, 5, 'review', { quiet: true });
  assert.deepEqual([r.ok, r.changed, r.previous, r.status], [true, true, 'status:in-process', 'status:review']);
  assert.deepEqual(writes(), [
    'api -X POST repos/o/n/issues/5/labels -f labels[]=status:review',
    'api -X DELETE repos/o/n/issues/5/labels/status%3Ain-process',
  ]);
});

test('-R 의 HOST/OWNER/REPO 는 REST 에서도 같은 호스트(--hostname)와 저장소로 보낸다', (t) => {
  const { tracker, calls } = fakeGh(t, RATE_LIMITED, { repo: 'ghe.example.com/o/n', env: { WANT_HOST: 'ghe.example.com' } });
  assert.equal(tracker.issueUpdateLabels(5, { add: ['status:review'] }).ok, true);
  assert.ok(calls().length > 0);
  for (const c of calls()) assert.match(c, /^api --hostname ghe\.example\.com (-X \w+ )?repos\/o\/n(\/|$)/);
});

test('-R 이 없으면 gh 가 고르는 remote 의 호스트·저장소로 보낸다', (t) => {
  const gitRepo = (dir, remotes) => {
    const r = path.join(dir, 'repo');
    mkdirSync(r);
    execFileSync('git', ['init', '-q'], { cwd: r });
    for (const [name, url] of remotes) execFileSync('git', ['remote', 'add', name, url], { cwd: r });
    return r;
  };
  const one = fakeGh(t, RATE_LIMITED, { repo: null, root: (dir) => gitRepo(dir, [['origin', 'git@ghe.example.com:o/n.git']]), env: { WANT_HOST: 'ghe.example.com' } });
  assert.equal(one.tracker.issueUpdateLabels(5, { add: ['status:review'] }).ok, true);
  assert.deepEqual(one.writes(), ['api --hostname ghe.example.com -X POST repos/o/n/issues/5/labels -f labels[]=status:review']);
});

test('remote 가 여럿이고 gh 기본 저장소가 정해지지 않았으면 REST 대상을 추측하지 않는다', (t) => {
  const root = (dir) => {
    const r = path.join(dir, 'repo');
    mkdirSync(r);
    execFileSync('git', ['init', '-q'], { cwd: r });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/o/n.git'], { cwd: r });
    execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/up/n.git'], { cwd: r });
    return r;
  };
  const { tracker, calls } = fakeGh(t, RATE_LIMITED, { repo: null, root, env: { WANT_HOST: 'github.com' } });
  const r = tracker.issueUpdateLabels(5, { add: ['status:review'] });
  assert.equal(r.ok, false);
  assert.match(r.err, /rate limit/);
  assert.deepEqual(calls(), []);
});

test('REST 대상 저장소가 -R 과 다르게 응답하면(이름 변경·접근 불가) 쓰지 않는다', (t) => {
  const { tracker, writes } = fakeGh(t, RATE_LIMITED, { env: { REPO_NAME: 'other/x' } });
  const r = tracker.issueUpdateLabels(5, { add: ['status:review'] });
  assert.equal(r.ok, false);
  assert.match(r.err, /대상/);
  assert.deepEqual(writes(), []);
  assert.equal(tracker.issueView(5), null);
});

test('REST 라벨 제거의 404 는 같은 대상에서 라벨이 없다는 것을 다시 읽어 확인할 때만 성공이다', (t) => {
  const absent = fakeGh(t, RATE_LIMITED);
  assert.equal(absent.tracker.issueUpdateLabels(5, { add: ['status:review'], remove: ['gone'] }).ok, true, '이미 없는 라벨은 지운 것과 같다');
  assert.equal(absent.tracker.issueUpdateLabels(5, { remove: ['locked'] }).ok, false, '404 가 아닌 제거 실패는 실패로 남는다');
});

test('REST 라벨 제거가 404 여도 다시 읽은 이슈에 라벨이 남아 있으면 실패다', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED, { env: { LABELS_NOW: '[[{"name":"gone"}]]' } });
  assert.equal(tracker.issueUpdateLabels(5, { remove: ['gone'] }).ok, false);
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

test('GraphQL 이 rate limit 으로 거부하면 코멘트는 게시되지 않은 것을 확인한 뒤 REST 로 같은 본문 파일을 한 번 올린다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED);
  const body = bodyFile(dir);
  assert.equal(tracker.issueComment(5, body).ok, true);
  assert.deepEqual(writes(), [`api -X POST repos/o/n/issues/5/comments -F body=@${body}`]);
});

test('부분 완료: 거부로 보고된 GraphQL 코멘트가 실제로 게시됐으면 REST 로 다시 올리지 않는다', (t) => {
  const posted = JSON.stringify([[{ user: { login: 'u' }, body: '리포트\r\n', created_at: 'c' }]]);
  const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED, { env: { COMMENTS: posted } });
  assert.equal(tracker.issueComment(5, bodyFile(dir)).ok, true);
  assert.deepEqual(writes(), []);
});

test('게시 여부 확인은 이번 시도 무렵(since) 뒤의 코멘트만 본다 — 앞 회차의 같은 본문 때문에 건너뛰지 않는다', (t) => {
  const { dir, tracker, calls, writes } = fakeGh(t, RATE_LIMITED);
  const before = Date.now();
  assert.equal(tracker.issueComment(5, bodyFile(dir)).ok, true);
  const lookup = calls().find((c) => c.includes('/comments?since='));
  assert.ok(lookup, `since 없이 전체 이력을 봤다: ${calls().join(' | ')}`);
  const since = Date.parse(/since=(\S+)/.exec(lookup)[1]);
  assert.ok(since <= before && since >= before - 10 * 60 * 1000, `since=${new Date(since).toISOString()}`);
  assert.equal(writes().length, 1);
});

test('게시 여부를 확인하지 못하면 코멘트를 보내지 않고 모호한 실패로 멈춘다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED, { env: { COMMENTS_ERR: 'HTTP 502: Bad Gateway' } });
  const r = tracker.issueComment(5, bodyFile(dir));
  assert.equal(r.ok, false);
  assert.match(r.err, /모호/);
  assert.deepEqual(writes(), []);
});

test('REST 코멘트 POST 가 실패하면 다시 보내지 않는다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED, { env: { POST_ERR: 'HTTP 502: Bad Gateway' } });
  const r = tracker.issueComment(5, bodyFile(dir));
  assert.equal(r.ok, false);
  assert.equal(writes().length, 1);
});

test('rate limit 이 아닌 실패는 서버가 처리했을 수 있어 REST 로 다시 보내지 않는다', (t) => {
  const { dir, tracker, calls } = fakeGh(t, 'HTTP 502: Bad Gateway');
  const body = bodyFile(dir);
  assert.equal(tracker.issueComment(5, body).ok, false);
  assert.equal(tracker.issueUpdateLabels(5, { add: ['status:review'] }).ok, false);
  assert.equal(tracker.issueView(5), null);
  assert.deepEqual(calls(), []);
});
