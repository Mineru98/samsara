import './isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
const snapshot = repo => ({
  config: readFileSync(join(repo, '.git', 'config')),
  worktrees: git('-C', repo, 'worktree', 'list', '--porcelain'),
  status: git('-C', repo, 'status', '--porcelain=v1', '--untracked-files=all'),
});

for (const [file, target, inheritWorktree] of [
  ['start-gate.test.mjs', 'R4b R4c resolve 최초 충돌 기록은 같은 병합의 stage 0 경로에만 적용된다', false],
  ['check-cli.test.mjs', 'wt 가 없으면 사용자 설정보다 저장소 설정의 git.provider 로 가이드 여부를 정한다', true],
]) {
  test(`${file}은 상속 Git 환경이 가리키는 별도 복제본을 변경하지 않고 통과한다`, t => {
    const root = mkdtempSync(join(tmpdir(), 'test-git-env-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const seed = join(root, 'seed');
    const repo = join(root, 'outside');
    const tmp = join(root, 'tmp');
    mkdirSync(tmp);
    git('init', '-q', '--template=', seed);
    git('-C', seed, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'seed');
    git('clone', '-q', '--no-local', '--template=', seed, repo);
    const before = snapshot(repo);
    const env = {
      ...process.env,
      TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      GIT_DIR: join(repo, '.git'),
      ...(inheritWorktree && {
        GIT_WORK_TREE: repo,
        GIT_INDEX_FILE: join(repo, '.git', 'index'),
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'false',
      }),
    };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [
      '--test', '--test-reporter=tap', `--test-name-pattern=${target}`,
      fileURLToPath(new URL(`../hooks/${file}`, import.meta.url)),
    ], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
    const after = snapshot(repo);
    assert.deepEqual(Object.keys(before).filter(key => !after[key].equals(before[key])), [], '변경된 복제본 상태');
    if (result.error) throw result.error;
    assert.equal(result.status, 0, '대상 테스트 프로세스 종료 코드');
    assert.ok(result.stdout.split('\n').some(line => line.match(/^ok \d+ - (.+)$/)?.[1] === target), '대상 테스트가 건너뛰지 않고 통과해야 한다');
  });
}
