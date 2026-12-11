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

function fixture(t, { kind = 'provider', running = true, match = true, closeFails = false } = {}) {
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
  const worktree = (workspace_id, checkout_path, is_linked_worktree = true) => ({
    workspace_id, worktree: { checkout_path, is_linked_worktree, repo_root: repo },
  });
  const workspaces = [
    worktree('w2', `${target}-neighbor`),
    worktree('w3', target, false),
    { workspace_id: 'w4', name: path.basename(target) },
    ...(match ? [worktree('w7', target)] : []),
  ];
  writeFileSync(path.join(bin, 'herdr'), `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.join(' ') === 'status --json') {
  console.log(${JSON.stringify(JSON.stringify({ server: { running } }))});
} else if (args.join(' ') === 'workspace list') {
  console.log(${JSON.stringify(JSON.stringify({ result: { workspaces } }))});
} else if (args.join(' ') === 'workspace close w7' && !existsSync(${JSON.stringify(target)})) {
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
  delete env.NODE_TEST_CONTEXT;
  delete env.SAMSARA_DISABLE_HERDR;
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
    remove: () => spawnSync(process.execPath, commands[kind], { cwd: repo, env, encoding: 'utf8' }),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse),
    registered: () => git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${target}`),
  };
}

for (const kind of ['provider', 'pure', 'base']) {
  test(`${kind} 제거 후 정확히 연결된 Herdr workspace ID만 닫는다`, (t) => {
    const f = fixture(t, { kind });
    const removed = f.remove();
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(f.registered(), false);
    assert.equal(existsSync(f.target), false);
    assert.deepEqual(f.calls().filter(([command, sub]) => command === 'workspace' && sub === 'close'), [['workspace', 'close', 'w7']]);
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
  assert.match(result.stderr, /Herdr.*닫지 못했다.*close refused/);
});

for (const [name, options] of [
  ['일치하는 연결 workspace 없음', { match: false }],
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
