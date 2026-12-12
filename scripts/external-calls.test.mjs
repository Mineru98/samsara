import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isGhWrite } from '../tools/shared/issue-common.mjs';
import { createTracker, curlJson } from '../tools/shared/issue-tracker.mjs';
import { publishDocumentation } from '../tools/shared/issue-docs.mjs';
import { downloadImageReference } from '../tools/shared/issue-media.mjs';

/*
 * 이슈 #353. gh 가 응답하지 않거나 실패·이상한 JSON 을 줄 때 명령이 정한 시간 안에 원인을 말하고 끝나는지,
 * Jira·Confluence·미디어 curl 의 비밀이 ps 로 보이는 argv 에 실리지 않는지 실제 CLI·모듈로 확인한다.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CREATE = path.join(ROOT, 'skills/issue-create/scripts/issue-create.mjs');
const MERGE = path.join(ROOT, 'skills/issue-merge/scripts/issue-merge.mjs');

const FAKE_GH = `#!/usr/bin/env node
const mode = process.env.FAKE_GH_MODE;
const sub = process.argv.slice(2, 4).join(' ');
require('node:fs').appendFileSync(process.env.FAKE_GH_LOG, sub + '\\n');
if (mode === 'hang' || (mode === 'hang-create' && sub === 'issue create') || (mode === 'hang-' + sub.replace(' ', '-'))) setTimeout(() => {}, 60_000);
else if (mode === 'obj-' + sub.replace(' ', '-')) process.stdout.write('{}\\n');
else if (mode === 'missing-issue' && sub === 'issue view') { process.stderr.write('GraphQL: Could not resolve to an issue or pull request with the number of 7.\\n'); process.exit(1); }
else if (mode === 'offline' && sub === 'api rate_limit') { process.stderr.write('Get "https://api.github.com/rate_limit": dial tcp: lookup api.github.com: no such host\\n'); process.exit(1); }
else if (mode === 'offline') { process.stderr.write('github.com\\n  X Failed to log in to github.com account me (hosts.yml)\\n  - The token in hosts.yml is invalid.\\n'); process.exit(1); }
else if (mode === 'label-no-name' && sub === 'label list') process.stdout.write('[{"description":"x"},null]\\n');
else if (mode === 'noauth') { process.stderr.write('HTTP 401: Bad credentials\\n'); process.exit(4); }
else if (mode === 'null') process.stdout.write('null\\n');
else if (mode === 'emptyobj') process.stdout.write('{}\\n');
else if ((mode === 'no-files' || mode === 'no-path') && sub === 'pr list') process.stdout.write(JSON.stringify([{ number: 1, headRefName: 'fix/1-x', baseRefName: 'main' }]) + '\\n');
else if ((mode === 'no-files' || mode === 'no-path') && sub === 'issue list') process.stdout.write(JSON.stringify([{ number: 1, state: 'OPEN', labels: [] }]) + '\\n');
else if (mode === 'no-path' && sub === 'pr view') process.stdout.write(JSON.stringify({ mergeable: 'MERGEABLE', files: [{}] }) + '\\n');
else if (mode === 'no-body' && sub === 'issue view') process.stdout.write(JSON.stringify({ number: 5, title: 't', state: 'OPEN', labels: [], url: 'https://github.com/o/r/issues/5' }) + '\\n');
else if (sub === 'issue view' && mode !== 'emptyarr' && mode !== 'no-body') process.stdout.write(JSON.stringify({ number: 7, title: 't', state: 'OPEN', body: '', labels: [], url: 'https://github.com/o/r/issues/7' }) + '\\n');
else process.stdout.write('[]\\n');
`;

function world(t) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'samsara-external-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  const repo = path.join(tmp, 'repo');
  mkdirSync(bin);
  mkdirSync(path.join(tmp, 'home'));
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  const log = path.join(tmp, 'gh.log');
  writeFileSync(log, '');
  const env = {
    ...process.env, HOME: path.join(tmp, 'home'), PATH: `${bin}${path.delimiter}${process.env.PATH}`, SAMSARA_GH_TIMEOUT_MS: '500', FAKE_GH_LOG: log,
  };
  const cli = (script, args, mode) => {
    const started = Date.now();
    const r = spawnSync('node', [script, ...args], { cwd: repo, env: { ...env, FAKE_GH_MODE: mode }, encoding: 'utf8', timeout: 20_000 });
    return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - started };
  };
  cli.calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  cli.repo = repo;
  return cli;
}

const STACK = /^\s+at |node:internal/m;

test('labels 는 gh 실패·응답 없음·이상한 JSON 을 라벨 없음과 구분해 실패로 끝낸다', (t) => {
  const cli = world(t);
  for (const mode of ['noauth', 'hang', 'emptyobj', 'null', 'label-no-name']) {
    const r = cli(CREATE, ['labels'], mode);
    assert.equal(r.code, 2, `${mode}: ${r.err}`);
    assert.match(r.out, /^LABELS_FAILED=1$/m, mode);
    assert.doesNotMatch(r.out, /^LABELS=/m, mode);
    assert.doesNotMatch(r.err, STACK, mode);
    assert.ok(r.ms < 10_000, `${mode}: ${r.ms}ms`);
  }
  const empty = cli(CREATE, ['labels'], 'emptyarr');
  assert.equal(empty.code, 0);
  assert.match(empty.out, /^LABELS=$/m);
});

test('candidates 는 응답 없는 gh 와 목록이 아닌 응답에서 스택 없이 GH_QUERY_FAILED 로 멈춘다', (t) => {
  const cli = world(t);
  for (const mode of ['hang', 'null', 'emptyobj', 'no-files', 'no-path']) {
    const r = cli(MERGE, ['candidates', '--base', 'main', '--owned', '1'], mode);
    assert.equal(r.code, 2, `${mode}: ${r.err}`);
    assert.match(r.err, /GH_QUERY_FAILED/, mode);
    assert.doesNotMatch(r.err, STACK, mode);
    assert.ok(r.ms < 10_000, `${mode}: ${r.ms}ms`);
  }
  assert.match(cli(MERGE, ['candidates', '--base', 'main'], 'hang').err, /TIMEOUT: gh pr list/);
});

test('deps 는 응답 없는 gh 와 이슈가 아닌 JSON 을 ready 로 보지 않고 unknown 으로 멈춘다', (t) => {
  const cli = world(t);
  for (const mode of ['hang', 'null', 'emptyobj', 'no-body']) {
    const r = cli(MERGE, ['deps', '5'], mode);
    assert.equal(r.code, 2, `${mode}: ${r.err}`);
    const graph = JSON.parse(r.out);
    assert.deepEqual([graph.ready, graph.unknown], [[], [5]], mode);
    assert.doesNotMatch(r.err, STACK, mode);
    assert.ok(r.ms < 10_000, `${mode}: ${r.ms}ms`);
  }
});

test('fetch 는 응답 없는 gh 에서 시간 초과를 원인으로 밝히고 끝난다', (t) => {
  const cli = world(t);
  const r = cli(path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs'), ['fetch', '7'], 'hang');
  assert.notEqual(r.code, 0);
  assert.match(r.err, /TIMEOUT: gh auth status/);
  assert.doesNotMatch(r.err, STACK);
  assert.ok(r.ms < 10_000, `${r.ms}ms`);
});

test('inventory 는 응답 없는 gh·연결 실패를 인증 없음과 구분해 trackerError·ghError 와 안내로 알린다', (t) => {
  const cli = world(t);
  for (const [mode, error] of [['hang', 'TIMEOUT'], ['offline', 'QUERY_FAILED'], ['noauth', 'AUTH_FAILED']]) {
    const r = cli(MERGE, ['inventory'], mode);
    assert.equal(r.code, 0, `${mode}: ${r.err}`);
    const inv = JSON.parse(r.out);
    assert.deepEqual([inv.trackerAuth, inv.trackerError, inv.ghAuth, inv.ghError], [false, error, false, error], mode);
    if (error === 'AUTH_FAILED') assert.doesNotMatch(r.err, /확인 실패/, mode);
    else assert.match(r.err, new RegExp(`github 확인 실패\\(${error}\\): 인증 없음이 아니라 조회에 실패`), mode);
    assert.ok(r.ms < 10_000, `${mode}: ${r.ms}ms`);
  }
  const nogh = mkdtempSync(path.join(tmpdir(), 'samsara-nogh-'));
  t.after(() => rmSync(nogh, { recursive: true, force: true }));
  for (const bin of ['node', 'git']) symlinkSync(spawnSync('which', [bin], { encoding: 'utf8' }).stdout.trim(), path.join(nogh, bin));
  mkdirSync(path.join(nogh, 'home'));
  spawnSync('git', ['init', '-q', '-b', 'main', path.join(nogh, 'repo')]);
  const missing = spawnSync(process.execPath, [MERGE, 'inventory'], {
    cwd: path.join(nogh, 'repo'), env: { ...process.env, HOME: path.join(nogh, 'home'), PATH: nogh }, encoding: 'utf8',
  });
  const inv = JSON.parse(missing.stdout);
  assert.deepEqual([inv.trackerError, inv.ghError], ['NOT_INSTALLED', 'NOT_INSTALLED']);
  assert.doesNotMatch(missing.stderr, /확인 실패/);
  const ok = JSON.parse(cli(MERGE, ['inventory'], 'emptyarr').out);
  assert.deepEqual([ok.trackerAuth, ok.trackerError, ok.ghError], [true, null, null]);
});

test('inventory 는 인증 뒤 워크트리별 PR·이슈 조회 실패를 prError·issueError 로 남긴다', (t) => {
  const cli = world(t);
  const repo = cli.repo;
  const g = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' });
  g('commit', '-q', '--allow-empty', '-m', 'init');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(repo, '..', 'origin.git')]);
  g('remote', 'add', 'origin', path.join(repo, '..', 'origin.git'));
  g('push', '-q', '-u', 'origin', 'main');
  g('worktree', 'add', '-q', '-b', 'fix/7-x', path.join(repo, '..', 'wt'));
  g('-C', path.join(repo, '..', 'wt'), 'commit', '-q', '--allow-empty', '-m', 'work');
  const row = (mode) => {
    const r = cli(MERGE, ['inventory'], mode);
    assert.equal(r.code, 0, `${mode}: ${r.err}`);
    const [wt] = JSON.parse(r.out).worktrees;
    return [wt.pr, wt.prError, wt.issueState ?? null, wt.issueError];
  };
  assert.deepEqual(row('ok'), [null, null, 'OPEN', null]);
  assert.deepEqual(row('hang-pr-list'), [null, 'TIMEOUT', 'OPEN', null]);
  assert.deepEqual(row('obj-pr-list'), [null, 'QUERY_FAILED', 'OPEN', null]);
  assert.deepEqual(row('hang-issue-view'), [null, null, null, 'TIMEOUT']);
  assert.deepEqual(row('obj-issue-view'), [null, null, null, 'QUERY_FAILED']);
  assert.deepEqual(row('missing-issue'), [null, null, null, 'NOT_FOUND']);
});

test('fetch 는 이슈 조회가 null·{} 이면 스택 없이 실패로 끝난다', (t) => {
  const cli = world(t);
  for (const mode of ['null', 'emptyobj']) {
    const r = cli(path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs'), ['fetch', '7'], mode);
    assert.notEqual(r.code, 0, mode);
    assert.doesNotMatch(r.err, STACK, mode);
  }
});

test('쓰기 gh 가 시간 초과되면 결과 불확실로 알리고 다시 보내지 않으며 create 는 먼저 확인하라고 안내한다', (t) => {
  const cli = world(t);
  const tmp = mkdtempSync(path.join(tmpdir(), 'samsara-create-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const body = path.join(tmp, 'body.md');
  writeFileSync(body, '본문\n');
  const r = cli(CREATE, ['create', '--title', '중복 확인용 제목', '--body-file', body, '--skip-body-validation', '쓰기 시간 초과 검증', '--no-label', '--no-status', '--no-version', '--skip-duplicate-review', '--no-parent', '--no-dependencies'], 'hang-create');
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /^CREATE_UNCERTAIN=1$/m);
  assert.equal(cli.calls().filter((call) => call === 'issue create').length, 1);
  assert.match(r.err, /TIMEOUT_UNCERTAIN: gh issue create .*자동으로 다시 시도하지 않았다/);
  assert.match(r.err, /먼저 확인한다: issue-create\.mjs search "중복 확인용 제목"/);
  assert.doesNotMatch(r.err, STACK);

  for (const write of [['issue', 'create'], ['issue', 'comment', '7'], ['label', 'create', 'x'], ['pr', 'create'], ['pr', 'merge', '7'],
    ['api', '-X', 'PATCH', 'repos/o/r/issues/1'], ['api', 'repos/o/r/labels', '-f', 'name=x'], ['api', 'graphql', '-f', 'query=mutation { x }'],
    ['api', '--method=POST', 'x'], ['api', '-XPOST', 'x'], ['api', 'x', '--field=a=b'], ['api', 'graphql', '--input', 'q.json'], ['pr', 'update-branch']]) {
    assert.equal(isGhWrite(write), true, write.join(' '));
  }
  for (const read of [['issue', 'view', '7'], ['pr', 'list'], ['label', 'list'], ['auth', 'status'], ['api', 'repos/o/r'],
    ['api', '-X', 'GET', 'repos/o/r/issues', '-f', 'state=all'], ['api', 'graphql', '-f', 'query=query { x }'],
    ['api', 'graphql', '-F', 'owner={owner}', '-f', 'query=query($o: String!) { x }'], ['api', '--method=GET', 'x', '--field=a=b']]) {
    assert.equal(isGhWrite(read), false, read.join(' '));
  }
});

test('Jira·Confluence·미디어 curl 은 인증 값을 argv 가 아니라 stdin 설정으로 넘긴다', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'samsara-curl-'));
  const saved = { PATH: process.env.PATH, CONFLUENCE_API_TOKEN: process.env.CONFLUENCE_API_TOKEN };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  });
  const log = path.join(tmp, 'curl.log');
  mkdirSync(path.join(tmp, 'bin'));
  writeFileSync(path.join(tmp, 'bin', 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
const stdin = argv.includes('-K') ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, stdin }) + '\\n');
const url = argv.at(-1);
const o = argv.indexOf('-o');
if (o >= 0) { fs.writeFileSync(argv[o + 1], Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])); process.stdout.write('200\\nimage/png'); }
else if (/releases\\/tags/.test(url)) process.stdout.write('{"assets":[{"name":"a.png","id":1}]}\\n200');
else if (/rest\\/api\\/content\\?/.test(url)) process.stdout.write('{"results":[]}\\n200');
else if (/rest\\/api\\/content$/.test(url)) process.stdout.write('{"id":"9","_links":{"base":"https://c.invalid/wiki","webui":"/p/9"}}\\n200');
else process.stdout.write('{}\\n200');
`);
  chmodSync(path.join(tmp, 'bin', 'curl'), 0o755);
  process.env.PATH = `${path.join(tmp, 'bin')}${path.delimiter}${saved.PATH}`;
  const jira = Buffer.from('me@example.com:jira-secret-Zx9').toString('base64');
  const conf = 'conf-secret-"Q7\\w';
  const media = 'ghp_mediaSecretAbc123';
  process.env.CONFLUENCE_API_TOKEN = conf;

  assert.equal(curlJson({ method: 'POST', url: 'https://jira.invalid/rest/api/3/issue', auth: jira, body: { a: 'b"c' } }).ok, true);

  const root = path.join(tmp, 'docrepo');
  const evidence = path.join(root, '.issue', '7', 'evidence');
  mkdirSync(evidence, { recursive: true });
  writeFileSync(path.join(root, '.issue', '7', 'issue.json'), JSON.stringify({ number: 7, title: 't' }));
  writeFileSync(path.join(evidence, 'comment.md'), '# r\n');
  writeFileSync(path.join(evidence, 'a.webp'), Buffer.from('RIFF\0\0\0\0WEBPVP8 '));
  const settings = { docs: { type: 'confluence', confluence: { baseUrl: 'https://c.invalid/wiki', spaceKey: 'S', parentPageId: '1', email: 'me@example.com' } } };
  const published = publishDocumentation({ root, key: '7', reportFile: path.join(evidence, 'comment.md'), settings });
  assert.equal(published.ok, true, published.warning);

  const dl = path.join(tmp, 'dl');
  mkdirSync(dl);
  const auth = { scheme: 'Bearer', token: media, trustedHosts: ['github.com', 'api.github.com'] };
  assert.equal(downloadImageReference('https://github.com/o/r/releases/download/v1/a.png', dl, 1, auth).ok, true);

  const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(calls.length, 6);
  const secrets = [jira, conf, media];
  for (const call of calls) {
    const argv = call.argv.join(' ');
    assert.ok(!secrets.some((s) => argv.includes(s)) && !/Authorization|-u /.test(argv), argv);
    assert.match(call.stdin, /^(header = "Authorization: |user = "me@example\.com:)/, argv);
  }
  assert.match(calls[0].stdin, /data-binary = "\{\\"a\\":\\"b\\\\\\"c\\"\}"/);
});

test('Jira 인증 확인은 응답 없음(curl exit 28)·서버 오류를 인증 실패와 구분한다', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samsara-jira-auth-'));
  const saved = { PATH: process.env.PATH, JIRA_API_TOKEN: process.env.JIRA_API_TOKEN };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env node
const mode = process.env.FAKE_CURL;
if (mode === 'timeout') { process.stderr.write('curl: (28) Operation timed out after 30001 milliseconds\\n'); process.exit(28); }
process.stdout.write('{}\\n' + mode);
`);
  chmodSync(path.join(dir, 'curl'), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${saved.PATH}`;
  process.env.JIRA_API_TOKEN = 'stub';
  const tracker = createTracker(dir, { settings: { provider: { type: 'jira', jira: { baseUrl: 'https://acme.example', projectKey: 'ACME', email: 'a@b.c' } } } });
  const errorFor = (mode) => {
    process.env.FAKE_CURL = mode;
    try { return tracker.auth().error; } finally { delete process.env.FAKE_CURL; }
  };
  assert.deepEqual(['timeout', '401', '500', '200'].map(errorFor), ['TIMEOUT', 'AUTH_FAILED', 'QUERY_FAILED', null]);
});
