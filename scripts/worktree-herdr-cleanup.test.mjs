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

function fixture(t, { kind = 'provider', running = true, matchingIds = ['w7'] } = {}) {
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
  test(`${kind} 제거 뒤 연결 Herdr workspace를 닫지 않고 수동 종료를 stderr로 안내한다`, (t) => {
    const f = fixture(t, { kind });
    if (kind === 'pure') f.env.HERDR_WORKSPACE_ID = 'w7';
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    if (kind === 'provider') {
      assert.equal(output.status, 'ok');
      assert.equal(output.worktreeRemoved, true);
    } else {
      assert.deepEqual(output, { removed: true, path: f.target });
    }
    assert.equal(f.registered(), false);
    assert.equal(existsSync(f.target), false);
    assert.deepEqual(f.calls(), lookupCalls, result.stderr);
    assert.deepEqual(result.stderr.match(/herdr workspace close [^\r\n]+/g), ['herdr workspace close w7']);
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

for (const [name, options, expectedCalls = lookupCalls] of [
  ['경로, 연결 여부 또는 저장소가 다른 workspace만 있음', { matchingIds: [] }],
  ['일치하는 연결 workspace가 여러 개', { matchingIds: ['w7', 'w9'] }],
  ['셸 구문이 섞인 ID', { matchingIds: ['w7;id'] }],
  ['옵션처럼 보이는 ID', { matchingIds: ['--help'] }],
  ['개행이 포함된 ID', { matchingIds: ['w7\n'] }],
  ['서버 중지', { running: false }, [['status', '--json']]],
  ['비활성 환경', { disabled: true }, []],
]) {
  test(`${name}: 수동 종료를 안내하지 않는다`, (t) => {
    const f = fixture(t, options);
    if (options.disabled) f.env.SAMSARA_DISABLE_HERDR = '1';
    const result = f.remove();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'ok');
    assert.equal(f.registered(), false);
    assert.deepEqual(f.calls(), expectedCalls, result.stderr);
    assert.doesNotMatch(result.stderr, /Herdr|herdr workspace close/);
  });
}
