import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const provider = new URL('../skills/issue-merge/scripts/worktree-provider.mjs', import.meta.url);
const end = fileURLToPath(new URL('../skills/issue-end/scripts/issue-end.mjs', import.meta.url));
const merge = fileURLToPath(new URL('../skills/issue-merge/scripts/issue-merge.mjs', import.meta.url));
const providerCli = `
  import { nativeGitProvider as p } from ${JSON.stringify(provider.href)};
  const args = { repositoryRoot: process.cwd(), worktreePath: process.argv[1] };
  console.log(JSON.stringify(p.remove(p.planRemove(args))));
`;

function paneListResponse(...statuses) {
  return {
    result: {
      type: 'pane_list',
      panes: statuses.map((agent_status, index) => ({
        pane_id: `w7:p${index + 1}`, workspace_id: 'w7', agent_status,
      })),
    },
  };
}

function fixture(t, {
  kind = 'provider', running = true, match = true, foreign = false, closeFails = false,
  current = { result: { pane: { workspace_id: 'w0' } } },
  paneResponse = paneListResponse('idle'),
} = {}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'worktree-herdr-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const target = kind === 'pure' ? path.join(repo, '.issue/7/pure-tree')
    : kind === 'base' ? path.join(repo, '.issue/merge/base') : path.join(dir, 'issue 7');
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'calls');
  mkdirSync(repo);
  mkdirSync(bin);
  writeFileSync(log, '');
  const foreignRepo = path.join(dir, 'other-repo');
  const worktree = (workspace_id, checkout_path, is_linked_worktree = true, repo_key = path.join(repo, '.git')) => ({
    workspace_id, worktree: { checkout_path, is_linked_worktree, repo_key },
  });

  const workspaces = [
    worktree('w2', `${target}-neighbor`),
    worktree('w3', target, false),
    { workspace_id: 'w4', name: path.basename(target) },
    ...(match ? [worktree('w7', target)] : []),
    ...(foreign ? [worktree('w8', target, true, path.join(foreignRepo, '.git'))] : []),
  ];
  const paneOutput = typeof paneResponse === 'string' ? paneResponse : JSON.stringify(paneResponse);
  writeFileSync(path.join(bin, 'herdr'), `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.join(' ') === 'status --json') {
  console.log(${JSON.stringify(JSON.stringify({ server: { running } }))});
} else if (args.join(' ') === 'workspace list') {
  console.log(${JSON.stringify(JSON.stringify({ result: { workspaces } }))});
} else if (args.join(' ') === 'pane current --current') {
  if (${current === null}) process.exitCode = 1;
  else console.log(${JSON.stringify(JSON.stringify(current))});
} else if (args.join(' ') === 'pane list --workspace w7') {
  if (${paneResponse === null}) { console.error('pane list refused'); process.exitCode = 1; }
  else console.log(${JSON.stringify(paneOutput)});
} else if (args[0] === 'workspace' && args[1] === 'close' && ['w7', 'w8'].includes(args[2]) && !existsSync(${JSON.stringify(target)})) {
  if (${closeFails}) { console.error('close refused'); process.exitCode = 1; }
} else {
  console.error('unexpected Herdr command or worktree still exists');
  process.exitCode = 1;
}
`, { mode: 0o755 });
  const env = {
    ...process.env, HOME: dir, XDG_CONFIG_HOME: path.join(dir, '.config'), PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  for (const key of Object.keys(env)) if (key.startsWith('HERDR_')) delete env[key];
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'NODE_TEST_CONTEXT', 'SAMSARA_DISABLE_HERDR']) delete env[key];
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'init');
  git('worktree', 'add', '--detach', target);
  if (foreign) git('init', foreignRepo);
  const commands = {
    pure: [end, 'pure-tree', '--issue', '7', '--remove'],
    base: [merge, 'base-tree', '--remove'],
    provider: ['--input-type=module', '-e', providerCli, target],
  };
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  return {
    target, env, git, calls,
    remove: () => spawnSync(process.execPath, commands[kind], { cwd: repo, env, encoding: 'utf8' }),
    closes: () => calls().filter(([command, sub]) => command === 'workspace' && sub === 'close'),
    registered: () => git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${target}`),
  };
}

for (const kind of ['provider', 'pure', 'base']) {
  test(`${kind} 제거 후 pane이 idle/done인 연결 Herdr workspace ID만 닫는다`, (t) => {
    const f = fixture(t, { kind, paneResponse: paneListResponse('idle', 'done') });
    f.env.HERDR_WORKSPACE_ID = 'w0';
    const removed = f.remove();
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(f.registered(), false);
    assert.equal(existsSync(f.target), false);
    assert.deepEqual(f.closes(), [['workspace', 'close', 'w7']]);
    assert.doesNotMatch(removed.stderr, /Herdr/);
  });
}

test('Git이 pure-tree 제거를 거부하면 워크트리와 Herdr workspace를 보존한다', (t) => {
  const f = fixture(t, { kind: 'pure' });
  f.git('worktree', 'lock', f.target);
  const result = f.remove();
  assert.notEqual(result.status, 0);
  assert.equal(f.registered(), true);
  assert.equal(existsSync(f.target), true);
  assert.deepEqual(f.calls(), []);
});

test('Herdr 닫기 실패는 경고하지만 Git 제거는 성공한다', (t) => {
  const f = fixture(t, { closeFails: true });
  const result = f.remove();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'ok');
  assert.equal(f.registered(), false);
  assert.deepEqual(f.closes(), [['workspace', 'close', 'w7']]);
  assert.match(result.stderr, /Herdr.*닫지 못했다.*close refused/);
});

test('이동한 pane은 이전 환경 ID가 아니라 현재 Herdr workspace를 보호한다', (t) => {
  const f = fixture(t, { current: { result: { pane: { workspace_id: 'w7' } } } });
  f.env.HERDR_PANE_ID = 'w0:p1';
  f.env.HERDR_WORKSPACE_ID = 'w0';
  const result = f.remove();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'ok');
  assert.equal(f.registered(), false);
  assert.deepEqual(f.calls(), [['status', '--json'], ['workspace', 'list'], ['pane', 'current', '--current']]);
  assert.match(result.stderr, /Herdr.*현재 pane.*w7/);
});

for (const [name, envKey, current] of [
  ['실패', 'HERDR_PANE_ID', null],
  ['부적합한 응답', 'HERDR_WORKSPACE_ID', { result: { pane: { workspace_id: 7 } } }],
]) {
  test(`현재 pane 조회 ${name} 시 경고하고 Herdr workspace는 남긴다`, (t) => {
    const f = fixture(t, { current });
    f.env[envKey] = envKey === 'HERDR_PANE_ID' ? 'w0:p1' : 'w0';
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'ok');
    assert.equal(f.registered(), false);
    assert.deepEqual(f.calls(), [['status', '--json'], ['workspace', 'list'], ['pane', 'current', '--current']]);
    assert.match(result.stderr, /Herdr.*닫지 않았다.*현재 pane.*확인/);
  });
}

for (const [name, outside, status, paneResponse] of [
  ['Herdr 환경 변수 없음', true, 'working', paneListResponse('working')],
  ['다른 workspace에서 호출', false, 'working', paneListResponse('idle', 'working')],
  ['다른 workspace에서 호출', false, 'blocked', paneListResponse('idle', 'blocked')],
]) {
  test(`${name}: 대상 pane이 ${status}이면 workspace를 남긴다`, (t) => {
    const f = fixture(t, { paneResponse });
    if (!outside) {
      f.env.HERDR_WORKSPACE_ID = 'w0';
      f.env.HERDR_PANE_ID = 'w0:p1';
    }
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.registered(), false);
    assert.deepEqual(f.closes(), []);
    assert.match(result.stderr, /pane/);
    assert.match(result.stderr, new RegExp(`\\b${status}\\b`));
  });
}

for (const [name, paneResponse] of [
  ['명령 실패', null],
  ['잘못된 JSON', '{'],
  ['panes가 배열이 아님', { result: { type: 'pane_list', panes: {} } }],
  ['빈 목록', paneListResponse()],
  ['미분류 상태', paneListResponse('idle', 'unknown')],
  ['상태 필드 누락', paneListResponse('idle', undefined)],
  ['pane ID 누락', { result: { type: 'pane_list', panes: [{ workspace_id: 'w7', agent_status: 'idle' }] } }],
]) {
  test(`대상 pane 목록 조회에서 ${name}이면 경고하고 workspace를 남긴다`, (t) => {
    const f = fixture(t, { paneResponse });
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.registered(), false);
    assert.deepEqual(f.closes(), []);
    assert.match(result.stderr, /pane/);
    assert.match(result.stderr, /확인/);
  });
}

for (const [name, options] of [
  ['일치하는 연결 workspace 없음', { match: false }],
  ['같은 경로를 쓴 다른 저장소의 workspace만 있음', { match: false, foreign: true }],
  ['서버 중지', { running: false }],
  ['비활성 환경', { disabled: true }],
]) {
  test(`${name}이면 workspace를 닫지 않는다`, (t) => {
    const f = fixture(t, options);
    if (options.disabled) f.env.SAMSARA_DISABLE_HERDR = '1';
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'ok');
    assert.equal(f.registered(), false);
    assert.deepEqual(f.calls(), options.disabled ? [] : options.running === false
      ? [['status', '--json']] : [['status', '--json'], ['workspace', 'list']]);
    assert.doesNotMatch(result.stderr, /Herdr/);
  });
}
