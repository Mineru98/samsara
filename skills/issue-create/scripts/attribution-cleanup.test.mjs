import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #201. gh 를 가짜로 바꿔 attribution-cleanup 이 어떤 글을 찾고 어떤 API 로 고치는지,
 * --repo 값이 잘못됐을 때 gh 를 부르지 않는지 확인한다.
 * 가짜 gh 는 --jq 를 해석하지 않고, 경로별 픽스처를 이미 투영된 한 줄 JSON 으로 돌려준다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'attribution-cleanup.mjs');
const FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

const FIXTURE = {
  'repos/o/r/issues': [
    { number: 1, url: 'https://github.com/o/r/issues/1', pr: false, body: '이슈 본문\n' },
    { number: 2, url: 'https://github.com/o/r/pull/2', pr: true, body: 'PR 본문\n' },
  ],
  'repos/o/r/issues/comments': [],
  'repos/o/r/pulls/2/reviews': [
    { id: 20, url: 'https://github.com/o/r/pull/2#pullrequestreview-20', body: `리뷰 본문\n\n${FOOTER}\n` },
    { id: 21, url: 'https://github.com/o/r/pull/2#pullrequestreview-21', body: '' },
  ],
  'repos/o/r/pulls/comments': [
    { id: 30, url: 'https://github.com/o/r/pull/2#discussion_r30', body: `리뷰 코멘트\n${FOOTER}\n` },
  ],
  'repos/o/r/releases': [
    { id: 40, url: 'https://github.com/o/r/releases/tag/v1.0.0', body: `## 변경\n- 항목\n\n${FOOTER}\n` },
  ],
};

function setup(t) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'attribution-cleanup-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  const log = path.join(tmp, 'gh.log');
  const fixture = path.join(tmp, 'fixture.json');
  mkdirSync(bin);
  writeFileSync(fixture, JSON.stringify(FIXTURE));
  writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const input = args.includes('--input') ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync(process.env.GH_LOG, JSON.stringify({ args, input }) + '\\n');
if (args.includes('-X')) process.exit(0);
const skip = new Set(['--jq', '--input']);
const target = args.slice(1).find((arg, i, rest) => !arg.startsWith('-') && !skip.has(rest[i - 1]));
const rows = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'))[target.split('?')[0]] ?? [];
for (const row of rows) console.log(JSON.stringify(row));
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const env = { ...process.env, GH_LOG: log, GH_FIXTURE: fixture, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  return (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { env, encoding: 'utf8' });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  };
}

test('PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트의 attribution 줄도 찾는다', (t) => {
  const run = setup(t);
  const r = run('--repo', 'o/r');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^review +review 20 +https:\/\/github\.com\/o\/r\/pull\/2#pullrequestreview-20$/m);
  assert.match(r.stdout, /^review-comment +review-comment 30 /m);
  assert.match(r.stdout, /^release +release 40 +https:\/\/github\.com\/o\/r\/releases\/tag\/v1\.0\.0$/m);
  assert.doesNotMatch(r.stdout, /review 21/);
  assert.match(r.stdout, /^FOUND=3$/m);
  const paths = r.calls.map((call) => call.args[2].split('?')[0]);
  assert.deepEqual(paths, [
    'repos/o/r/issues',
    'repos/o/r/issues/comments',
    'repos/o/r/pulls/2/reviews',
    'repos/o/r/pulls/comments',
    'repos/o/r/releases',
  ]);
});

test('--apply 는 종류별 수정 API 로 attribution 줄만 지운 본문을 올린다', (t) => {
  const run = setup(t);
  const r = run('--repo', 'o/r', '--apply');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^APPLIED=3$/m);
  const writes = r.calls
    .filter((call) => call.args.includes('-X'))
    .map((call) => [call.args[2], call.args[3], JSON.parse(call.input).body]);
  assert.deepEqual(writes, [
    ['PUT', 'repos/o/r/pulls/2/reviews/20', '리뷰 본문\n\n'],
    ['PATCH', 'repos/o/r/pulls/comments/30', '리뷰 코멘트\n'],
    ['PATCH', 'repos/o/r/releases/40', '## 변경\n- 항목\n\n'],
  ]);
});

test('--repo 값이 없거나 -- 로 시작하면 사용법 오류로 끝나고 gh 를 부르지 않는다', (t) => {
  const run = setup(t);
  for (const args of [['--repo'], ['--repo', '--apply'], ['--apply', '--repo', '--x'], ['--repo', '']]) {
    const r = run(...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, /^Usage: node attribution-cleanup\.mjs/, args.join(' '));
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});
