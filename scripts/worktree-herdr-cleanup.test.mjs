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
const lookupCalls = [['status', '--json'], ['workspace', 'list']];
const agentCalls = [...lookupCalls, ['agent', 'list']];
const closeCalls = [...agentCalls, ['workspace', 'close', 'w7']];

function fixture(t, { kind = 'provider', running = true, matchingIds = ['w7'], agents = [], closeFails = false } = {}) {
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
  const worktree = (workspace_id, checkout_path, is_linked_worktree = true, repo_key = path.join(repo, '.git')) => ({
    workspace_id, worktree: { checkout_path, is_linked_worktree, repo_key },
  });
  const workspaces = [
    worktree('w2', `${target}-neighbor`),
    worktree('w3', target, false),
    { workspace_id: 'w4', name: path.basename(target) },
    worktree('w8', target, true, path.join(dir, 'other-repo', '.git')),
    worktree('w1', repo, false),
    ...matchingIds.map((id) => worktree(id, target)),
  ];
  writeFileSync(path.join(bin, 'herdr'), `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.join(' ') === 'status --json') {
  console.log(${JSON.stringify(JSON.stringify({ server: { running } }))});
} else if (args.join(' ') === 'workspace list' && !existsSync(${JSON.stringify(target)})) {
  console.log(${JSON.stringify(JSON.stringify({ result: { workspaces } }))});
} else if (args.join(' ') === 'agent list' && ${JSON.stringify(agents)}) {
  console.log(${JSON.stringify(JSON.stringify({ result: { agents: agents?.map((agent) => ({ cwd: target, ...agent })) } }))});
} else if (args.join(' ') === 'workspace close w7' && !${closeFails} && !existsSync(${JSON.stringify(target)})) {
  console.log('{}');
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
  const commands = {
    pure: [end, 'pure-tree', '--issue', '7', '--remove'],
    base: [merge, 'base-tree', '--remove'],
    provider: ['--input-type=module', '-e', providerCli, target],
  };
  return {
    target, env, git,
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse),
    remove: () => spawnSync(process.execPath, commands[kind], { cwd: repo, env, encoding: 'utf8' }),
    registered: () => git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${target}`),
  };
}

for (const kind of ['provider', 'pure', 'base']) {
  test(`${kind} 제거 뒤 연결 Herdr workspace만 닫는다`, (t) => {
    const f = fixture(t, { kind });
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    if (kind === 'provider') {
      assert.equal(output.status, 'ok');
      assert.equal(output.worktreeRemoved, true);
      assert.deepEqual(output.herdrWorkspace, { id: 'w7', closed: true, reason: null });
    } else {
      assert.deepEqual(output, { removed: true, path: f.target });
    }
    assert.equal(f.registered(), false);
    assert.equal(existsSync(f.target), false);
    assert.deepEqual(f.calls(), closeCalls, result.stderr);
    assert.doesNotMatch(result.stderr, /Herdr/);
  });
}

test('Git이 pure-tree 제거를 거부하면 워크트리를 보존하고 Herdr를 호출하지 않는다', (t) => {
  const f = fixture(t, { kind: 'pure' });
  f.git('worktree', 'lock', f.target);
  const result = f.remove();
  assert.notEqual(result.status, 0);
  assert.equal(f.registered(), true);
  assert.equal(existsSync(f.target), true);
  assert.deepEqual(f.calls(), []);
  assert.doesNotMatch(result.stderr, /herdr workspace close/);
});

for (const [name, options, reason, expectedCalls = agentCalls] of [
  ['작업 중인 agent', { agents: [{ workspace_id: 'w7', agent_status: 'working' }] }, '작업 중인 agent 가 있음(working)'],
  ['질문에서 멈춘 agent', { agents: [{ workspace_id: 'w7', agent_status: 'idle' }, { workspace_id: 'w7', agent_status: 'blocked' }] }, '작업 중인 agent 가 있음(blocked)'],
  ['상태를 모르는 agent', { agents: [{ workspace_id: 'w7', agent_status: 'unknown' }] }, '작업 중인 agent 가 있음(unknown)'],
  ['agent 조회 실패', { agents: null }, 'agent 상태를 읽지 못함'],
  ['정리를 실행한 workspace', { own: 'w7' }, '지금 이 명령을 실행한 workspace 임', lookupCalls],
  ['일치하는 연결 workspace가 여러 개', { matchingIds: ['w7', 'w9'] }, '연결된 workspace 가 2개라 하나로 특정하지 못함', lookupCalls],
  ['닫기 실패', { closeFails: true }, /^닫기 실패: /, closeCalls],
  ['셸 구문이 섞인 ID', { matchingIds: ['w7;id'] }, 'workspace ID 형식을 알 수 없음', lookupCalls],
  ['옵션처럼 보이는 ID', { matchingIds: ['--help'] }, 'workspace ID 형식을 알 수 없음', lookupCalls],
  ['개행이 포함된 ID', { matchingIds: ['w7\n'] }, 'workspace ID 형식을 알 수 없음', lookupCalls],
]) {
  test(`${name}: 워크트리는 제거하고 workspace는 닫지 않고 알린다`, (t) => {
    const f = fixture(t, options);
    if (options.own) f.env.HERDR_WORKSPACE_ID = options.own;
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, 'ok');
    assert.equal(f.registered(), false);
    assert.equal(output.herdrWorkspace.closed, false);
    if (reason instanceof RegExp) assert.match(output.herdrWorkspace.reason, reason);
    else assert.equal(output.herdrWorkspace.reason, reason);
    assert.deepEqual(f.calls(), expectedCalls, result.stderr);
    assert.match(result.stderr, /! Herdr workspace를 닫지 않았다: /);
  });
}

test('workspace의 agent가 끝났으면 닫고, 다른 workspace에서 이 워크트리를 cwd로 도는 agent는 막지 않는다', (t) => {
  const f = fixture(t, { agents: [{ workspace_id: 'w7', agent_status: 'done' }, { workspace_id: 'w1', agent_status: 'working' }] });
  const result = f.remove();
  assert.equal(JSON.parse(result.stdout).herdrWorkspace.closed, true, result.stderr);
  assert.deepEqual(f.calls(), closeCalls);
});

for (const [name, options, expectedCalls = lookupCalls] of [
  // 이슈 tab 이 메인 체크아웃 workspace(w1) 안에서 워크트리를 cwd 로 도는 경우다.
  ['메인 체크아웃·다른 경로·다른 저장소의 workspace만 있음', { matchingIds: [], agents: [{ workspace_id: 'w1', agent_status: 'done' }] }],
  ['서버 중지', { running: false }, [['status', '--json']]],
  ['비활성 환경', { disabled: true }, []],
]) {
  test(`${name}: 아무 workspace도 닫지 않는다`, (t) => {
    const f = fixture(t, options);
    if (options.disabled) f.env.SAMSARA_DISABLE_HERDR = '1';
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'ok');
    assert.equal(JSON.parse(result.stdout).herdrWorkspace, null);
    assert.equal(f.registered(), false);
    assert.deepEqual(f.calls(), expectedCalls, result.stderr);
    assert.doesNotMatch(result.stderr, /Herdr/);
  });
}
