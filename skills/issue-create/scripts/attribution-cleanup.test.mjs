import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #201, #231. gh 를 가짜로 바꿔 attribution-cleanup 이 어떤 글을 찾고 어떤 API 로 고치는지,
 * --repo 값이 잘못됐을 때 gh 를 부르지 않는지 확인한다.
 * 픽스처는 REST·GraphQL 이 실제로 돌려주는 응답 형태이고, 가짜 gh 는 받은 --jq 를 jq 로 그 응답에 적용한다.
 * 투영식이 실제 필드 이름과 어긋나면 url·번호가 null 로 나와 테스트가 깨진다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'attribution-cleanup.mjs');
const FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

const pr = (number, reviews, more = false) => ({
  number,
  reviews: { pageInfo: { hasNextPage: more }, nodes: reviews },
});

const FIXTURE = {
  'repos/o/r/issues': [
    { number: 1, title: '이슈', html_url: 'https://github.com/o/r/issues/1', body: '이슈 본문\n' },
    { number: 2, title: 'PR', html_url: 'https://github.com/o/r/pull/2', pull_request: { url: 'https://api.github.com/repos/o/r/pulls/2' }, body: 'PR 본문\n' },
    { number: 3, title: '리뷰 많은 PR', html_url: 'https://github.com/o/r/pull/3', pull_request: { url: 'https://api.github.com/repos/o/r/pulls/3' }, body: null },
  ],
  'repos/o/r/issues/comments': [],
  graphql: {
    data: {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: 'c1' },
          nodes: [
            pr(2, [
              { databaseId: 20, url: 'https://github.com/o/r/pull/2#pullrequestreview-20', body: `리뷰 본문\n\n${FOOTER}\n` },
              { databaseId: 21, url: 'https://github.com/o/r/pull/2#pullrequestreview-21', body: '' },
            ]),
            pr(3, [], true),
          ],
        },
      },
    },
  },
  'repos/o/r/pulls/3/reviews': [
    { id: 22, html_url: 'https://github.com/o/r/pull/3#pullrequestreview-22', state: 'COMMENTED', body: `긴 리뷰\n${FOOTER}\n` },
  ],
  'repos/o/r/pulls/comments': [
    { id: 30, html_url: 'https://github.com/o/r/pull/2#discussion_r30', path: 'a.js', body: `리뷰 코멘트\n${FOOTER}\n` },
  ],
  'repos/o/r/releases': [
    { id: 40, tag_name: 'v1.0.0', html_url: 'https://github.com/o/r/releases/tag/v1.0.0', body: `## 변경\n- 항목\n\n${FOOTER}\n` },
  ],
};

function setup(t, extraEnv = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'attribution-cleanup-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  const log = path.join(tmp, 'gh.log');
  const fixture = path.join(tmp, 'fixture.json');
  mkdirSync(bin);
  writeFileSync(fixture, JSON.stringify(FIXTURE));
  writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs');
const { spawnSync } = require('child_process');
const args = process.argv.slice(2);
const input = args.includes('--input') ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync(process.env.GH_LOG, JSON.stringify({ args, input }) + '\\n');
if (args.includes('-X')) process.exit(0);
const valued = new Set(['--jq', '--input', '-f', '-F']);
const target = args.slice(1).find((arg, i, rest) => !arg.startsWith('-') && !valued.has(rest[i - 1]));
if (process.env.GH_RAW_GRAPHQL !== undefined && target === 'graphql') { process.stdout.write(process.env.GH_RAW_GRAPHQL); process.exit(0); }
const response = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'))[target.split('?')[0]];
if (response === undefined) { console.error('픽스처 없음: ' + target); process.exit(1); }
const jq = spawnSync('jq', ['-c', args[args.indexOf('--jq') + 1]], { input: JSON.stringify(response), encoding: 'utf8' });
if (jq.status !== 0) { console.error('jq 실패: ' + (jq.stderr || jq.error?.message)); process.exit(1); }
process.stdout.write(jq.stdout);
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const env = { ...process.env, GH_LOG: log, GH_FIXTURE: fixture, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...extraEnv };
  return (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { env, encoding: 'utf8' });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  };
}

test('PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트의 attribution 줄도 찾고 종류 칸을 맞춘다', (t) => {
  const run = setup(t);
  const r = run('--repo', 'o/r');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^review +review 20 +https:\/\/github\.com\/o\/r\/pull\/2#pullrequestreview-20$/m);
  assert.match(r.stdout, /^review +review 22 +https:\/\/github\.com\/o\/r\/pull\/3#pullrequestreview-22$/m);
  assert.match(r.stdout, /^review-comment review-comment 30 +https:\/\/github\.com\/o\/r\/pull\/2#discussion_r30$/m);
  assert.match(r.stdout, /^release +release 40 +https:\/\/github\.com\/o\/r\/releases\/tag\/v1\.0\.0$/m);
  assert.doesNotMatch(r.stdout, /review 21/);
  assert.match(r.stdout, /^FOUND=4$/m);
  const refColumns = r.stdout.split('\n').filter((line) => /^(review|release)/.test(line)).map((line) => line.search(/ \S/) + 1);
  assert.equal(new Set(refColumns).size, 1, r.stdout);
});

test('리뷰는 PR 수와 무관하게 GraphQL 로 받고, 리뷰가 100개를 넘는 PR 만 REST 로 다시 받는다', (t) => {
  const run = setup(t);
  const r = run('--repo', 'o/r');
  assert.equal(r.code, 0, r.stderr);
  const endpoints = r.calls.map((call) => call.args[call.args[1] === 'graphql' ? 1 : 2].split('?')[0]);
  assert.deepEqual(endpoints, [
    'repos/o/r/issues',
    'repos/o/r/issues/comments',
    'graphql',
    'repos/o/r/pulls/3/reviews',
    'repos/o/r/pulls/comments',
    'repos/o/r/releases',
  ]);
  const graphql = r.calls.find((call) => call.args[1] === 'graphql').args;
  assert.ok(graphql.includes('--paginate'));
  assert.deepEqual(['owner=o', 'repo=r'].map((value) => graphql[graphql.indexOf(value) - 1]), ['-f', '-f']);
});

test('--apply 는 종류별 수정 API 로 attribution 줄만 지운 본문을 올린다', (t) => {
  const run = setup(t);
  const r = run('--repo', 'o/r', '--apply');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^APPLIED=4$/m);
  const writes = r.calls
    .filter((call) => call.args.includes('-X'))
    .map((call) => [call.args[2], call.args[3], JSON.parse(call.input).body]);
  assert.deepEqual(writes, [
    ['PUT', 'repos/o/r/pulls/2/reviews/20', '리뷰 본문\n\n'],
    ['PUT', 'repos/o/r/pulls/3/reviews/22', '긴 리뷰\n'],
    ['PATCH', 'repos/o/r/pulls/comments/30', '리뷰 코멘트\n'],
    ['PATCH', 'repos/o/r/releases/40', '## 변경\n- 항목\n\n'],
  ]);
});

test('--repo 값이 없거나 -- 로 시작하면 사용법 오류로 끝나고 gh 를 부르지 않는다', (t) => {
  const run = setup(t);
  for (const args of [['--repo'], ['--repo', '--apply'], ['--apply', '--repo', '--x'], ['--repo', '']]) {
    const r = run(...args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, /^✗ --repo 에 owner\/name 이 필요하다\n\n사용법: node attribution-cleanup\.mjs/, args.join(' '));
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});

function assertMalformedStops(t, cases, message) {
  for (const [name, raw] of Object.entries(cases)) {
    const run = setup(t, { GH_RAW_GRAPHQL: raw });
    const r = run('--repo', 'o/r', '--apply');
    assert.equal(r.code, 1, name);
    assert.match(r.stderr, message, name);
    assert.doesNotMatch(r.stderr, /TypeError|^ +at /m, name);
    assert.doesNotMatch(r.stdout, /APPLIED=/, name);
    assert.deepEqual(r.calls.filter((call) => call.args.includes('-X')), [], name);
  }
}

test('GraphQL 리뷰 응답의 PR 항목에 number·reviews 가 없으면 스택 없이 한 줄 오류로 끝나고 아무것도 고치지 않는다', (t) => {
  assertMalformedStops(t, {
    '빈 객체': '{}\n',
    'reviews 누락': '{"number":2,"more":false}\n',
    'reviews null': '{"number":2,"more":false,"reviews":null}\n',
    '다음 페이지가 있는 PR 의 reviews 누락': '{"number":3,"more":true}\n',
    '다음 페이지가 있는 PR 의 reviews null': '{"number":3,"more":true,"reviews":null}\n',
    'number 누락': '{"more":false,"reviews":[]}\n',
    'number 0': '{"number":0,"more":false,"reviews":[]}\n',
  }, /^✗ gh api graphql 응답의 PR 항목에 number·reviews 가 없습니다: [^\n]*\n$/);
});

test('GraphQL 리뷰 응답 줄이 객체가 아니면 스택 없이 한 줄 오류로 끝나고 아무것도 고치지 않는다', (t) => {
  assertMalformedStops(t, {
    '빈 배열': '[]\n',
    null: 'null\n',
  }, /^✗ gh api graphql --paginate 응답이 예상한 객체 모양이 아닙니다: [^\n]*\n$/);
});

test('id 가 없거나 잘못된 리뷰는 attribution 줄이 있어도 건너뛰고 사유를 알리며 그 리뷰로는 쓰지 않는다', (t) => {
  const reviews = [
    { url: 'https://github.com/o/r/pull/2#pullrequestreview-a', body: `id 없음\n${FOOTER}\n` },
    { id: null, url: 'https://github.com/o/r/pull/2#pullrequestreview-b', body: `id null\n${FOOTER}\n` },
    { id: { toString: null }, url: 'https://github.com/o/r/pull/2#pullrequestreview-c', body: `id 객체\n${FOOTER}\n` },
  ];
  const run = setup(t, { GH_RAW_GRAPHQL: `${JSON.stringify({ number: 2, more: false, reviews })}\n` });
  const r = run('--repo', 'o/r', '--apply');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, [
    '! review 건너뜀: id(없음)가 올바르지 않아 수정할 경로를 만들 수 없습니다 https://github.com/o/r/pull/2#pullrequestreview-a',
    '! review 건너뜀: id(없음)가 올바르지 않아 수정할 경로를 만들 수 없습니다 https://github.com/o/r/pull/2#pullrequestreview-b',
    '! review 건너뜀: id({"toString":null})가 올바르지 않아 수정할 경로를 만들 수 없습니다 https://github.com/o/r/pull/2#pullrequestreview-c',
    '',
  ].join('\n'));
  assert.doesNotMatch(r.stdout, /^review /m);
  const writes = r.calls.filter((call) => call.args.includes('-X')).map((call) => call.args[3]);
  assert.deepEqual(writes, ['repos/o/r/pulls/comments/30', 'repos/o/r/releases/40']);
  assert.match(r.stdout, /^APPLIED=2$/m);
});
