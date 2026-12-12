import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTracker, setTrackerStatus } from './issue-tracker.mjs';

// #504. 동시 배치에서 GitHub 가 GraphQL(gh issue view·edit·comment)을 rate limit 으로 거부해도 REST(gh api)로 이어간다.
// 가짜 gh 는 issue 하위 명령을 $ISSUE_ERR 로 실패시키고, 받은 인자를 $CALLS 에 남긴다.
// REST 는 $WANT_HOST 호스트(빈 값이면 --hostname 없음)의 repos/o/n 만 안다. 다른 호스트·경로는 404 다.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$CALLS"
case "$1" in
  issue)
    if [ "$2" = comment ]; then
      if [ "$5" = - ]; then cat; else cat "$5"; fi > "$HOME/sent"
    fi
    if [ -n "$ISSUE_ERR" ]; then echo "$ISSUE_ERR" >&2; exit 1; fi
    exit 0;;
  api) ;;
  *) exit 0;;
esac
shift
host=
if [ "$1" = --hostname ]; then host="$2"; shift 2; fi
if [ "$host" != "$WANT_HOST" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
case "$*" in
  user)
    if [ -f "$HOME/sent" ] && [ -n "$VIEWER_AFTER" ]; then printf "%s\\n" "$VIEWER_AFTER"; else printf "%s\\n" "$VIEWER"; fi;;
  "repos/o/n") echo "{\\"full_name\\":\\"$REPO_NAME\\"}";;
  "repos/o/n/issues/5") echo '{"number":5,"title":"t","state":"open","body":"b","labels":[{"name":"status:in-process"}],"assignees":[{"login":"a"}],"milestone":null,"html_url":"https://github.com/o/n/issues/5","created_at":"c","updated_at":"u"}';;
  "repos/o/n/issues/6") printf '%s\\n' "$ISSUE_SIX";;
  "repos/o/n/issues/6/parent")
    if [ -n "$PARENT_ERR" ]; then
      printf '%s\\n' "$PARENT_ERR" >&2; exit 1
    fi
    printf '%s\\n' "$PARENT_BODY";;
  "repos/o/n/issues/6/sub_issues"*' --paginate --slurp') printf '%s\\n' "$SUB_ISSUES";;
  "repos/o/n/issues/6/dependencies/blocked_by"*' --paginate --slurp') printf '%s\\n' "$BLOCKED_BY";;
  "repos/o/n/issues/6/dependencies/blocking"*' --paginate --slurp')
    if [ -n "$BLOCKING_ERR" ]; then printf '%s\\n' "$BLOCKING_ERR" >&2; exit 1; fi
    printf '%s\\n' "$BLOCKING";;
  "repos/o/n/issues/7") echo '{"number":7,"pull_request":{}}';;
  "repos/o/n/issues/5/comments --paginate --slurp"|"repos/o/n/issues/5/comments?since="*" --paginate --slurp")
    if [ -n "$COMMENTS_ERR" ]; then echo "$COMMENTS_ERR" >&2; exit 1; fi
    node -e 'const fs = require("node:fs"); process.stdout.write(process.env.COMMENTS.replaceAll(JSON.stringify("$sent"), () => JSON.stringify(fs.readFileSync(process.env.HOME + "/sent", "utf8"))))';;
  "repos/o/n/issues/5/labels --paginate --slurp") printf "%s\\n" "$LABELS_NOW";;
  "-X POST repos/o/n/issues/5/labels "*) echo '[]';;
  "-X DELETE repos/o/n/issues/5/labels/gone") echo "gh: Label does not exist (HTTP 404)" >&2; exit 1;;
  "-X DELETE repos/o/n/issues/5/labels/locked") echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1;;
  "-X DELETE repos/o/n/issues/5/labels/"*) echo '[]';;
  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1;;
esac
`;

const ENV_KEYS = ['PATH', 'HOME', 'CALLS', 'ISSUE_ERR', 'WANT_HOST', 'REPO_NAME', 'COMMENTS', 'COMMENTS_ERR', 'VIEWER', 'VIEWER_AFTER', 'LABELS_NOW', 'GH_REPO', 'GH_HOST',
  'ISSUE_SIX', 'PARENT_ERR', 'PARENT_BODY', 'SUB_ISSUES', 'BLOCKED_BY', 'BLOCKING', 'BLOCKING_ERR'];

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
    COMMENTS_ERR: '', VIEWER: '{"id":17,"login":"u"}', VIEWER_AFTER: '', LABELS_NOW: '[[]]', ...env,
  });
  writeFileSync(process.env.CALLS, '');
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });
  const tracker = createTracker(root?.(dir) ?? dir, { settings: {}, repo });
  const calls = () => readFileSync(process.env.CALLS, 'utf8').split('\n').filter((l) => l.startsWith('api '));
  return { dir, tracker, calls, writes: () => calls().filter((c) => / (?:-X ?|--method[ =])(?:POST|PUT|DELETE|PATCH)\b| (?:-[Ff]|--(?:field|raw-field|input))\b/.test(c)) };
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

function gitRepo(dir, remotes) {
  const r = path.join(dir, 'repo');
  mkdirSync(r);
  execFileSync('git', ['init', '-q'], { cwd: r });
  for (const [name, url] of remotes) execFileSync('git', ['remote', 'add', name, url], { cwd: r });
  return r;
}

test('여러 remote 중 gh-resolved=base 인 upstream 호스트와 저장소로만 보낸다', (t) => {
  const root = (dir) => {
    const r = gitRepo(dir, [['origin', 'https://github.com/fork/n.git'], ['upstream', 'git@ghe.example.com:o/n.git']]);
    execFileSync('git', ['config', 'remote.upstream.gh-resolved', 'base'], { cwd: r });
    return r;
  };
  const { tracker, writes } = fakeGh(t, RATE_LIMITED, { repo: null, root, env: { WANT_HOST: 'ghe.example.com' } });
  assert.equal(tracker.issueAddLabels(5, ['status:review']).ok, true);
  assert.deepEqual(writes(), ['api --hostname ghe.example.com -X POST repos/o/n/issues/5/labels -f labels[]=status:review']);
});

test('-R 없이 GH_REPO 가 지정되면 remote 대신 그 호스트와 저장소를 쓴다', (t) => {
  const { tracker, writes } = fakeGh(t, RATE_LIMITED, {
    repo: null, root: (dir) => gitRepo(dir, [['origin', 'https://github.com/fork/n.git']]),
    env: { GH_REPO: 'ghe.example.com/o/n', WANT_HOST: 'ghe.example.com' },
  });
  assert.equal(tracker.issueAddLabels(5, ['status:review']).ok, true);
  assert.deepEqual(writes(), ['api --hostname ghe.example.com -X POST repos/o/n/issues/5/labels -f labels[]=status:review']);
});

test('secondary rate limit 도 이슈 조회를 같은 대상의 REST 로 대체한다', (t) => {
  const { tracker } = fakeGh(t, 'GraphQL: You have exceeded a secondary rate limit.');
  assert.equal(tracker.issueView(5)?.url, 'https://github.com/o/n/issues/5');
});

test('-R 이 없으면 gh 가 고르는 remote 의 호스트·저장소로 보낸다', (t) => {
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

test('#535 issueLookup 은 코멘트를 묻지 않고 REST 이슈, PR 번호, 조회 실패를 구분한다', (t) => {
  const { tracker, calls } = fakeGh(t, RATE_LIMITED);
  assert.deepEqual(tracker.issueLookup(5), { issue: {
    number: 5, title: 't', state: 'OPEN', body: 'b', labels: [{ name: 'status:in-process' }],
    url: 'https://github.com/o/n/issues/5', key: '#5',
  } });
  assert.deepEqual(tracker.issueLookup(7), { notIssue: true });
  assert.match(tracker.issueLookup(8).error, /HTTP 404/);
  assert.doesNotMatch(calls().join('\n'), /\/comments/);
});

const restNode = (number, state = 'open') => ({
  number, state, url: `https://api.github.com/repos/o/n/issues/${number}`, html_url: `https://github.com/o/n/issues/${number}`,
});
const relationIssue = {
  ...restNode(6), parent_issue_url: restNode(9).url,
  sub_issues_summary: { total: 2 }, issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 1, total_blocking: 1 },
};
const relationEnv = (issue) => ({
  ISSUE_SIX: JSON.stringify(issue), PARENT_BODY: JSON.stringify(restNode(9)),
  SUB_ISSUES: JSON.stringify([[restNode(10)], [restNode(11, 'closed')]]),
  BLOCKED_BY: JSON.stringify([[restNode(12, 'closed')]]), BLOCKING: JSON.stringify([[restNode(13)]]),
});

test('#535 issueRelations 는 모든 관계 페이지를 기존 모양으로 반환한다', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED, { env: relationEnv(relationIssue) });
  const node = (number, state = 'OPEN') => ({ number, state, url: restNode(number).html_url });
  assert.deepEqual(tracker.issueRelations(6), { relations: {
    url: restNode(6).html_url, parent: node(9), subIssues: { nodes: [node(10), node(11, 'CLOSED')], totalCount: 2 },
    blockedBy: { nodes: [node(12, 'CLOSED')], totalCount: 1 }, blocking: { nodes: [node(13)], totalCount: 1 },
  } });
});

test('#535 URL.canParse 없이도 REST 이슈와 관계 URL을 검증한다', (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(URL, 'canParse');
  delete URL.canParse;
  t.after(() => { if (descriptor) Object.defineProperty(URL, 'canParse', descriptor); });
  const { tracker } = fakeGh(t, RATE_LIMITED, { env: relationEnv(relationIssue) });
  assert.equal(tracker.issueLookup(5).issue?.url, restNode(5).html_url);
  assert.equal(tracker.issueRelations(6).relations?.parent.url, restNode(9).html_url);
  process.env.ISSUE_SIX = JSON.stringify({ ...relationIssue, html_url: 'https://' });
  assert.equal(tracker.issueRelations(6).code, 'QUERY_FAILED');
});

test('#535 REST 관계 목록 조회가 실패하면 검증된 닫힌 부모만 실패와 함께 반환한다', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED, { env: {
    ...relationEnv(relationIssue), PARENT_BODY: JSON.stringify(restNode(9, 'closed')), BLOCKING_ERR: 'gh: Bad Gateway (HTTP 502)',
  } });
  const failure = { error: 'REST dependencies/blocking: gh: Bad Gateway (HTTP 502)', code: 'QUERY_FAILED' };
  assert.deepEqual(tracker.issueRelations(6), { ...failure, closedParent: { number: 9, state: 'CLOSED', url: restNode(9).html_url } });
  process.env.PARENT_BODY = JSON.stringify(restNode(9));
  assert.deepEqual(tracker.issueRelations(6), failure);
  process.env.PARENT_BODY = JSON.stringify(restNode(99, 'closed'));
  assert.deepEqual(tracker.issueRelations(6), { error: 'REST parent: 부모 이슈를 확인하지 못함', code: 'QUERY_FAILED' });
});

const { parent_issue_url: _parent, ...noParentEvidence } = relationIssue;
for (const [scenario, issue, parentError, expected] of [
  ['명시적 null', { ...relationIssue, parent_issue_url: null }, 'gh: Not Found (HTTP 404)', null],
  ['정확한 부모 없음 응답', noParentEvidence, 'gh: No parent issue found (HTTP 404)', null],
  ['일반 404', noParentEvidence, 'gh: Not Found (HTTP 404)', 'QUERY_FAILED'],
  ['확인된 부모를 읽지 못함', relationIssue, 'gh: No parent issue found (HTTP 404)', 'QUERY_FAILED'],
]) {
  test(`#535 parent REST 응답의 의미를 구분한다 (${scenario})`, (t) => {
    const { tracker } = fakeGh(t, RATE_LIMITED, { env: { ...relationEnv(issue), PARENT_ERR: parentError } });
    const result = tracker.issueRelations(6);
    assert.equal(result.code ?? result.relations?.parent, expected);
  });
}

test('#535 관계 건수보다 적게 읽히면 빈 관계로 간주하지 않는다', (t) => {
  const { tracker } = fakeGh(t, RATE_LIMITED, { env: { ...relationEnv(relationIssue), BLOCKED_BY: '[[]]' } });
  assert.equal(tracker.issueRelations(6).code, 'QUERY_FAILED');
});

for (const [error, lookup, relations] of [
  ['Could not resolve to an issue', { missing: true }, { code: 'QUERY_FAILED' }],
  ['Unknown JSON field: parent', { error: /Unknown JSON field/ }, { code: 'GH_TOO_OLD' }],
  ['Cannot query field parent', { error: /Cannot query field/ }, { unsupported: true }],
]) {
  test(`#535 비-rate-limit gh 오류의 의미를 보존한다 (${error})`, (t) => {
    const { tracker, calls } = fakeGh(t, error);
    const actualLookup = tracker.issueLookup(6);
    if (lookup.error) assert.match(actualLookup.error, lookup.error);
    else assert.equal(actualLookup.missing, true);
    const actualRelations = tracker.issueRelations(6);
    for (const [key, value] of Object.entries(relations)) assert.equal(actualRelations[key], value);
    assert.deepEqual(calls(), []);
  });
}

const markerLine = /^<!-- samsara-comment-attempt:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} -->$/m;
const marked = { markAttempt: true };
const reportCommand = fileURLToPath(new URL('./issue-tracker.mjs', import.meta.url));
const posted = (id, body = '$sent') => ({ user: { id, login: `user${id}` }, body, html_url: 'https://ghe.example.com/o/n/issues/5#issuecomment-15' });

function onlyOneWrite(writes) {
  const comments = readFileSync(process.env.CALLS, 'utf8').split('\n').filter((c) => c.startsWith('issue comment '));
  assert.equal(comments.length, 1);
  assert.deepEqual(writes(), []);
}

test('기존 close 코멘트는 원문을 그대로 보내고 직접 성공만 인정한다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, '');
  const file = bodyFile(dir);
  assert.equal(tracker.issueComment(5, file).ok, true);
  assert.equal(readFileSync(path.join(dir, 'sent'), 'utf8'), readFileSync(file, 'utf8'));
  onlyOneWrite(writes);
});

test('마커 없는 close 실패는 같은 작성자의 같은 본문이 있어도 재전송 없이 중단한다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED, { env: { COMMENTS: JSON.stringify([[posted(17, '리포트\r\n')]]) } });
  const r = tracker.issueComment(5, bodyFile(dir));
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true);
  onlyOneWrite(writes);
});

test('report-comment CLI는 시도마다 새 마커를 보내고 같은 호스트의 작성자가 게시한 이번 마커만 확인한다', (t) => {
  const host = 'ghe.example.com';
  const { dir, calls, writes } = fakeGh(t, 'HTTP 502: Bad Gateway', { env: {
    GH_REPO: `${host}/o/n`, WANT_HOST: host, COMMENTS: JSON.stringify([[], [posted(17)]]),
  } });
  const content = '리포트\n\n    코드  블록\n';
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const file = bodyFile(dir, content);
  const seen = new Set();
  for (let i = 0; i < 2; ++i) {
    writeFileSync(process.env.CALLS, '');
    const r = spawnSync(process.execPath, [reportCommand, 'report-comment', '5', file], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), posted(17).html_url);
    onlyOneWrite(writes);
    assert.ok(readFileSync(process.env.CALLS, 'utf8').includes(`issue comment 5 --body-file - --repo ${host}/o/n`));
    const sent = readFileSync(path.join(dir, 'sent'), 'utf8');
    assert.ok(sent.startsWith(content));
    const marker = sent.match(markerLine)?.[0];
    assert.ok(marker);
    seen.add(marker);
    assert.ok(calls().includes(`api --hostname ${host} user`));
    assert.ok(calls().some((c) => c.startsWith(`api --hostname ${host} repos/o/n/issues/5/comments?since=`)));
  }
  assert.equal(seen.size, 2);
  assert.equal(readFileSync(file, 'utf8'), content);
});

test('report-comment CLI는 코드 remote 대신 설정한 provider.github.repo 이슈에 게시한다', (t) => {
  const { dir, writes } = fakeGh(t, '', { env: { WANT_HOST: 'ghe.example.com', COMMENTS: JSON.stringify([[posted(17)]]) } });
  const root = gitRepo(dir, [['origin', 'https://github.com/code/repo.git']]);
  mkdirSync(path.join(dir, '.issue'));
  writeFileSync(path.join(dir, '.issue', 'settings.json'), JSON.stringify({ provider: { type: 'github', github: { repo: 'ghe.example.com/o/n' } } }));
  const r = spawnSync(process.execPath, [reportCommand, 'report-comment', '5', bodyFile(dir)], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), posted(17).html_url);
  const log = readFileSync(process.env.CALLS, 'utf8');
  assert.match(log, /^issue comment .*--repo ghe\.example\.com\/o\/n$/m);
  assert.doesNotMatch(log, /code\/repo/);
  onlyOneWrite(writes);
});

test('리포트는 gh exit 0이어도 쓰기 도중 작성자가 바뀌면 성공을 반환하지 않는다', (t) => {
  const { dir, tracker, writes } = fakeGh(t, '', { env: { VIEWER_AFTER: '{"id":81}', COMMENTS: JSON.stringify([[posted(81)]]) } });
  const r = tracker.issueComment(5, bodyFile(dir), marked);
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true);
  onlyOneWrite(writes);
});

for (const [scenario, env] of [
  ['빈 목록', { COMMENTS: '[[]]' }],
  ['작성자가 다른 현재 마커', { COMMENTS: JSON.stringify([[posted(81)]]) }],
  ['같은 작성자의 유사 본문', { COMMENTS: JSON.stringify([[posted(17, '리포트\r\n')]]) }],
  ['같은 작성자의 이전 마커', { COMMENTS: JSON.stringify([[posted(17, '리포트\n\n<!-- samsara-comment-attempt:18a56058-d5f6-41f3-a498-82c928a47de7 -->')]]) }],
  ['같은 마커 둘', { COMMENTS: JSON.stringify([[posted(17)], [posted(17)]]) }],
  ['시도 중 인증 사용자 변경', { VIEWER_AFTER: '{"id":81}', COMMENTS: JSON.stringify([[posted(81)]]) }],
  ['게시 뒤 작성자 조회 실패', { VIEWER_AFTER: '{}', COMMENTS: JSON.stringify([[posted(17)]]) }],
  ['댓글 페이지 조회 실패', { COMMENTS_ERR: 'HTTP 502: Bad Gateway' }],
  ['불완전한 댓글 페이지', { COMMENTS: JSON.stringify([[posted(17)], null]) }],
]) {
  test(`게시 확인 실패(${scenario})는 모호하다고 알리고 쓰기를 반복하지 않는다`, (t) => {
    const { dir, tracker, writes } = fakeGh(t, RATE_LIMITED, { env });
    const r = tracker.issueComment(5, bodyFile(dir), marked);
    assert.equal(r.ok, false);
    assert.equal(r.uncertain, true);
    assert.match(r.err, /모호/);
    onlyOneWrite(writes);
  });
}

for (const [scenario, env] of [['작성자 확인 불가', { VIEWER: '{}' }], ['저장소 불일치', { REPO_NAME: 'other/x' }]]) {
  test(`리포트 게시 전 ${scenario}면 처음부터 쓰지 않는다`, (t) => {
    const { dir, tracker, writes } = fakeGh(t, '', { env });
    assert.equal(tracker.issueComment(5, bodyFile(dir), marked).ok, false);
    assert.doesNotMatch(readFileSync(process.env.CALLS, 'utf8'), /^issue comment /m);
    assert.deepEqual(writes(), []);
  });
}

test('rate limit 이 아닌 실패는 서버가 처리했을 수 있어 REST 로 다시 보내지 않는다', (t) => {
  const { dir, tracker, calls } = fakeGh(t, 'HTTP 502: Bad Gateway');
  const body = bodyFile(dir);
  assert.equal(tracker.issueComment(5, body).ok, false);
  assert.equal(tracker.issueUpdateLabels(5, { add: ['status:review'] }).ok, false);
  assert.equal(tracker.issueView(5), null);
  assert.deepEqual(calls(), []);
});
