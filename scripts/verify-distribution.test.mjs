import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pluginCacheCopy, treeEntries, verifyDistribution } from './verify-distribution.mjs';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

const byId = (report) => Object.fromEntries(report.results.map((r) => [r.id, r]));
const NOT_RUN = ['marketplace-install', 'other-platforms', 'security-tests'];

test('저장소의 설치본 사본은 배포 항목을 모두 통과하고, 돌리지 않은 항목은 사유와 함께 not-run 이다', async () => {
  const report = byId(await verifyDistribution({ skipTests: true }));
  for (const [id, r] of Object.entries(report)) {
    assert.equal(r.status, NOT_RUN.includes(id) ? 'not-run' : 'pass', `${id}: ${r.detail}`);
    assert.ok(r.detail, id);
  }
});

test('linked worktree 검사에서 원본 Git 상태와 파일을 보존하고 보안 테스트를 실행한다', { timeout: 600_000 }, async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-linked-'));
  try {
    const repo = pluginCacheCopy(work);
    const plugin = path.join(work, 'linked');
    const env = { ...process.env, GIT_AUTHOR_NAME: 'verify', GIT_AUTHOR_EMAIL: 'verify@local', GIT_COMMITTER_NAME: 'verify', GIT_COMMITTER_EMAIL: 'verify@local' };
    const git = (cwd, ...args) => {
      const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
      assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout;
    };
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '--no-verify', '-m', 'fixture');
    git(repo, 'worktree', 'add', '-q', '-b', 'linked', plugin);
    const file = path.join(plugin, 'fixture-state.txt');
    writeFileSync(file, 'staged\n');
    git(plugin, 'add', 'fixture-state.txt');
    writeFileSync(file, 'working\n');
    const snapshot = () => ({
      head: git(plugin, 'rev-parse', 'HEAD'),
      staged: git(plugin, 'diff', '--cached', '--binary'),
      unstaged: git(plugin, 'diff', '--binary'),
      file: readFileSync(file, 'utf8'),
    });
    const before = snapshot();
    const report = byId(await verifyDistribution({ plugin }));
    assert.deepEqual(snapshot(), before);
    assert.equal(report['security-tests'].status, 'pass', report['security-tests'].detail);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('버전 불일치, 스킬 밖 import, 로드 중 예외, 빠진 검증기, 깨진 hook 경로는 각자의 항목에서 실패한다', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-broken-'));
  try {
    const plugin = pluginCacheCopy(work);
    const edit = (rel, change) => writeFileSync(path.join(plugin, rel), change(readFileSync(path.join(plugin, rel), 'utf8')));
    edit('.codex-plugin/plugin.json', (text) => text.replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
    edit('skills/issue-review/scripts/issue-review.mjs', (text) => `import '../../issue-start/scripts/issue-common.mjs';\n${text}`);
    edit('hooks/hooks.json', (text) => text.replace('hooks/check-cli.sh', 'hooks/missing.sh'));
    rmSync(path.join(plugin, 'tools/issue-ontology/validate.mjs'));
    writeFileSync(path.join(plugin, 'skills/issue-watch/scripts/boom.mjs'), 'const settings = null;\nexport const mode = settings.mode;\n');

    const report = byId(await verifyDistribution({ plugin, skipTests: true }));
    for (const id of ['manifest-version', 'manifest-paths', 'standalone-imports', 'standalone-load', 'guard-plugin', 'guard-standalone', 'hook']) {
      assert.equal(report[id].status, 'fail', `${id}: ${report[id].detail}`);
    }
    assert.match(report['manifest-version'].detail, /9\.9\.9/);
    assert.match(report['standalone-imports'].detail, /issue-review\/scripts\/issue-review\.mjs: 스킬 밖 import/);
    assert.match(report['guard-plugin'].detail, /기대 ok:true/);
    assert.match(report['standalone-load'].detail, /issue-watch\/scripts\/boom\.mjs: TypeError/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('설치본의 cache 복사가 .issue 나 secret 을 옮기면 cache-copy-policy 가 실패한다(T49)', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-cache-'));
  try {
    const cases = [
      { name: 'issue', edits: [['worktree-environment.mjs', "WORKSPACE_DIR, '.git',", "'.git',"]], copied: /복사됨: .*node_modules\/\.issue\/9\/evidence\/old\.txt/, accepted: /승인이 거부되지 않음: \.issue, \.issue\/7/ },
      { name: 'secret', edits: [['commit-check.mjs', 'if (/^\\.env\\./.test(name))', 'if (false)'], ['worktree-environment.mjs', ', /^\\.env\\./]', ']']], copied: /복사됨: .*node_modules\/pkg\/\.env\.local/, accepted: /승인이 거부되지 않음: config\/\.env\.local/ },
    ];
    for (const c of cases) {
      const plugin = pluginCacheCopy(path.join(work, c.name));
      for (const [name, from, to] of c.edits) {
        const file = path.join(plugin, 'skills/issue-start/scripts', name);
        const source = readFileSync(file, 'utf8');
        assert.ok(source.includes(from), `${c.name}: 금지 규칙 위치를 찾지 못했다(${name})`);
        writeFileSync(file, source.replace(from, to));
      }

      const r = byId(await verifyDistribution({ plugin, skipTests: true }))['cache-copy-policy'];
      assert.equal(r.status, 'fail', `${c.name}: ${r.detail}`);
      assert.match(r.detail, c.copied, c.name);
      assert.match(r.detail, c.accepted, c.name);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

/**
 * tree-entries 는 symlink 를 대상과 상관없이 모두 실패로 본다(agy 보다 엄격).
 * agy 칸은 agy 1.5.24 `agy plugin install <폴더>` 의 격리 실측이다. 검사가 통과시키는데 agy 가 거부하는 사례가 없어야 하고,
 * agy 가 설치하는 링크(agy: true)는 검사가 일부러 더 엄격하게 막는 사례다.
 */
const link = (target, at) => (d) => symlinkSync(target, path.join(d, at));
const dirs = (...names) => (d) => { for (const n of names) mkdirSync(path.join(d, n), { recursive: true }); };
const all = (...steps) => (d) => { for (const step of steps) step(d); };
const TREE_CASES = [
  { name: 'ok-file', agy: true, make: link('./README.md', 'ref') },
  { name: 'ok-dir', agy: true, make: link('skills/s', 'sdir') },
  { name: 'ok-chain', agy: true, make: all(link('b', 'a'), link('README.md', 'b')) },
  { name: 'abs-inside', agy: true, make: (d) => symlinkSync(path.join(d, 'README.md'), path.join(d, 'ref')) },
  { name: 'dotdot-inside', agy: true, make: all(dirs('deep/extra'), link('../../safe', 'deep/extra/alias'), link('deep/extra/alias/../README.md', 'ref')) },
  { name: 'diamond', agy: true, make: all(dirs('left', 'right'), link('../safe', 'left/s'), link('../safe', 'right/s')) },
  { name: 'external-rel', agy: false, make: link('../outside.txt', 'ref') },
  { name: 'external-abs', agy: false, make: link('/usr/bin/env', 'ref') },
  { name: 'chain-outside', agy: false, make: all(link('b', 'a'), link('../outside.txt', 'b')) },
  { name: 'dotdot-indirect', agy: false, make: all(dirs('deep/extra'), link('../../safe', 'deep/extra/alias'), link('deep/extra/alias/../../outside.txt', 'ref')) },
  { name: 'dangling', agy: false, make: link('missing', 'ref') },
  { name: 'cycle', agy: false, make: all(link('b', 'a'), link('a', 'b')) },
  { name: 'self-loop', agy: false, make: link('a', 'a') },
  { name: 'root-alias', agy: false, make: link('.', 'alias') },
  { name: 'ancestor-dir', agy: false, make: all(dirs('sub'), link('..', 'sub/up')) },
  { name: 'mutual-dir-cycle', agy: false, make: all(dirs('left', 'right'), link('../right', 'left/to-right'), link('../left', 'right/to-left')) },
  { name: 'three-dir-cycle', agy: false, make: all(dirs('a', 'b', 'c'), link('../b', 'a/to-b'), link('../c', 'b/to-c'), link('../a', 'c/to-a')) },
  { name: 'fifo', agy: false, why: /skills\/s\/pipe: FIFO/, make: (d) => assert.equal(spawnSync('mkfifo', [path.join(d, 'skills/s/pipe')]).status, 0) },
];

test('tree-entries 는 symlink 를 대상과 상관없이 모두, 특수 파일도 실패로 보고 일반 파일·폴더만 있으면 통과한다', { skip: process.platform === 'win32' && 'POSIX symlink·FIFO 전용' }, () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-tree-'));
  try {
    writeFileSync(path.join(work, 'outside.txt'), 'outside\n');
    const base = (name) => {
      const dir = path.join(work, name);
      mkdirSync(path.join(dir, 'skills/s'), { recursive: true });
      mkdirSync(path.join(dir, 'safe'));
      writeFileSync(path.join(dir, 'README.md'), 'readme\n');
      writeFileSync(path.join(dir, 'safe/x.txt'), 'safe\n');
      return dir;
    };
    assert.equal(treeEntries({ plugin: base('plain') }).status, 'pass');
    for (const c of TREE_CASES) {
      const dir = base(c.name);
      c.make(dir);
      const r = treeEntries({ plugin: dir });
      assert.equal(r.status, 'fail', `${c.name}(agy ${c.agy ? '설치' : '거부'}): ${r.detail}`);
      assert.match(r.detail, c.why ?? /: symlink -> /, c.name);
      assert.match(r.detail, /agy 보다 엄격/, c.name);
    }
    // 검사 대상 루트 자체가 symlink 인 것은 허용한다(Claude Code 캐시의 옛 버전 폴더). 그 안의 symlink 는 여전히 실패다.
    symlinkSync(path.join(work, 'plain'), path.join(work, 'root-link'));
    assert.equal(treeEntries({ plugin: path.join(work, 'root-link') }).status, 'pass');
    symlinkSync(path.join(work, 'diamond'), path.join(work, 'root-link-bad'));
    assert.equal(treeEntries({ plugin: path.join(work, 'root-link-bad') }).status, 'fail');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('설치본의 VERSION 이 작성자 없는 FIFO 여도 검사는 멈추지 않고 tree-entries 실패로 끝나며 나머지는 not-run 이다', { skip: process.platform === 'win32' && 'POSIX FIFO 전용', timeout: 30000 }, async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'verify-fifo-'));
  try {
    const plugin = pluginCacheCopy(work);
    rmSync(path.join(plugin, 'VERSION'));
    assert.equal(spawnSync('mkfifo', [path.join(plugin, 'VERSION')]).status, 0);
    const started = Date.now();
    const report = await verifyDistribution({ plugin, skipTests: true });
    assert.ok(Date.now() - started < 10000, `${Date.now() - started}ms`);
    const results = byId(report);
    assert.equal(report.results[0].id, 'tree-entries');
    assert.equal(results['tree-entries'].status, 'fail');
    assert.match(results['tree-entries'].detail, /VERSION: FIFO/);
    for (const [id, r] of Object.entries(results)) if (id !== 'tree-entries') assert.equal(r.status, 'not-run', id);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('읽을 수 없는 일반 파일과 폴더는 tree-entries 에서 실패하고 나머지는 not-run 이다', async (t) => {
  const plugin = mkdtempSync(path.join(tmpdir(), 'verify-permissions-'));
  const file = path.join(plugin, 'VERSION');
  const dir = path.join(plugin, 'assets');
  mkdirSync(dir);
  writeFileSync(file, '1.0.0\n');
  t.after(() => {
    chmodSync(file, 0o600);
    chmodSync(dir, 0o700);
    rmSync(plugin, { recursive: true, force: true });
  });

  chmodSync(file, 0o000);
  // root 나 Windows 에서는 chmod 000 이후에도 파일을 읽을 수 있다.
  try {
    readFileSync(file);
  } catch (error) {
    assert.equal(error.code, 'EACCES');
    chmodSync(dir, 0o000);
    const { results: [tree, ...rest] } = await verifyDistribution({ plugin, skipTests: true });
    assert.equal(tree.id, 'tree-entries');
    assert.equal(tree.status, 'fail');
    assert.match(tree.detail, /VERSION: 파일 읽기 실패 \(EACCES\)/);
    assert.match(tree.detail, /assets: 폴더 접근 실패 \(EACCES\)/);
    for (const result of rest) assert.equal(result.status, 'not-run', result.id);
    return;
  }
  assert.equal(treeEntries({ plugin }).status, 'pass');
});
