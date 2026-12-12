import './isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
const snapshot = repo => ({
  config: readFileSync(join(repo, '.git', 'config')),
  index: readFileSync(join(repo, '.git', 'index')),
  worktrees: git('-C', repo, 'worktree', 'list', '--porcelain'),
  status: git('-C', repo, 'status', '--porcelain=v1', '--untracked-files=all'),
  refs: git('-C', repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)'),
});

test('Git 하위 프로세스는 물리적 소스 체크아웃 하나만 safe.directory 로 받는다', t => {
  const root = mkdtempSync(join(tmpdir(), 'test-git-safe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = fileURLToPath(new URL('..', import.meta.url));
  const outside = join(root, 'outside');
  git('clone', '-q', '--no-local', '--no-checkout', '--template=', checkout, outside);
  git('config', '--file', join(root, '.gitconfig'), 'safe.directory', '*');
  const config = join(root, 'caller.gitconfig');
  git('config', '--file', config, 'safe.directory', outside);
  execFileSync(process.execPath, [
    '--import', new URL('./isolate-git-env.mjs', import.meta.url).href,
    '--eval', `
      const assert = require('node:assert/strict');
      const { execFileSync } = require('node:child_process');
      const git = cwd => execFileSync('git', ['-C', cwd, 'rev-parse', '--git-dir'], {
        encoding: 'utf8',
        env: { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', LC_ALL: 'C' },
      });
      git(process.argv[1]);
      assert.throws(() => git(process.argv[2]), { status: 128, stderr: /dubious ownership/ });
    `, checkout, outside,
  ], { cwd: root, env: {
    ...process.env, HOME: root, XDG_CONFIG_HOME: root,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: root,
  } });
});

for (const [file, target, inheritedGitEnv] of [
  ['../hooks/start-gate.test.mjs', 'R4b R4c resolve 최초 충돌 기록은 같은 병합의 stage 0 경로에만 적용된다', repo => ({
    GIT_DIR: join(repo, '.git'), GIT_INDEX_FILE: join(repo, '.git', 'index'),
  })],
  ['../hooks/check-cli.test.mjs', 'wt 가 없으면 사용자 설정보다 저장소 설정의 git.provider 로 가이드 여부를 정한다', repo => ({
    GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'init.defaultBranch', GIT_CONFIG_VALUE_0: 'invalid fixture branch',
  })],
  ['../scripts/platform-table.test.mjs', '측정한 행은 --check 를 통과한다'],
  ['../scripts/verify-distribution.test.mjs', 'linked worktree 검사에서 원본 Git 상태와 파일을 보존하고 보안 테스트를 실행한다'],
  ['../skills/issue-create/scripts/issue-create.test.mjs', 'detectCurrentVersion 은 태그와 버전 파일 중 높은 값을 고른다'],
]) {
  const expectation = inheritedGitEnv ? '상속 Git 환경이 가리키는 별도 복제본을 변경하지 않고' : '상속 Git 환경 없이 전역 서명이 켜져 있어도';
  test(`${file.split('/').at(-1)}: ${expectation} 통과한다`, t => {
    const root = mkdtempSync(join(tmpdir(), 'test-git-env-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const seed = join(root, 'seed');
    const repo = join(root, 'outside');
    const tmp = join(root, 'tmp');
    const home = join(root, 'home');
    const xdgGit = join(home, 'git');
    mkdirSync(tmp);
    mkdirSync(xdgGit, { recursive: true });
    writeFileSync(join(xdgGit, 'config'), '[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tprogram = samsara-fixture-missing-gpg\n');
    git('init', '-q', '--template=', seed);
    writeFileSync(join(seed, 'outside.txt'), 'outside\n');
    git('-C', seed, 'add', 'outside.txt');
    git('-C', seed, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed');
    git('clone', '-q', '--no-local', '--template=', seed, repo);
    const before = snapshot(repo);
    const env = {
      ...process.env,
      HOME: home, XDG_CONFIG_HOME: home,
      TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      ...inheritedGitEnv?.(repo),
    };
    delete env.GIT_CONFIG_GLOBAL;
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [
      '--test', '--test-reporter=tap', `--test-name-pattern=${target}`,
      fileURLToPath(new URL(file, import.meta.url)),
    ], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
    const targetPassed = result.stdout?.split('\n').some(line => line.match(/^ok \d+ - (.+)$/)?.[1] === target);
    if (result.status !== 0 || !targetPassed) {
      t.diagnostic([result.error, result.signal && `signal=${result.signal}`, result.stdout, result.stderr].filter(Boolean).join('\n'));
    }
    const after = snapshot(repo);
    assert.deepEqual(Object.keys(before).filter(key => !after[key].equals(before[key])), [], '변경된 복제본 상태');
    if (result.error) throw result.error;
    assert.equal(result.status, 0, '대상 테스트 프로세스 종료 코드');
    assert.ok(targetPassed, '대상 테스트가 건너뛰지 않고 통과해야 한다');
  });
}
