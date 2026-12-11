import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { run } from './issue-exec.mjs';

function herdr(root, args) {
  return run('herdr', args, { cwd: root, timeout: 10_000, maxBuffer: 1024 * 1024 });
}

function response(result) {
  if (result.code !== 0) return null;
  try {
    return JSON.parse(result.out);
  } catch {
    return null;
  }
}

function serverRunning(root) {
  if (process.env.SAMSARA_DISABLE_HERDR === '1' || process.env.NODE_TEST_CONTEXT) return false;
  return response(herdr(root, ['status', '--json']))?.server?.running === true;
}

export function openHerdrWorktree(root, worktree) {
  if (!worktree || !serverRunning(root)) return;
  const opened = herdr(root, ['worktree', 'open', '--cwd', root, '--path', worktree, '--no-focus']);
  if (opened.code !== 0) {
    console.error(`! Herdr workspace를 자동으로 열지 못했다. 워크트리는 유지된다: ${opened.err || `exit ${opened.code}`}`);
    return;
  }
  console.log('✓ Herdr workspace 준비 완료');
}

export function suggestHerdrWorkspaceClose(root, worktree) {
  if (!serverRunning(root)) return;
  const workspaces = response(herdr(root, ['workspace', 'list']))?.result?.workspaces;
  if (!Array.isArray(workspaces)) return;
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  if (git.status !== 0) return;
  const commonDir = git.stdout.replace(/\n$/, '');
  if (!path.isAbsolute(commonDir)) return;
  let repoKey;
  try {
    repoKey = realpathSync(commonDir);
  } catch {
    return;
  }
  const target = path.resolve(root, worktree);
  const matches = workspaces.filter((item) => item?.worktree?.is_linked_worktree === true
    && item.worktree.repo_key === repoKey && item.worktree.checkout_path === target);
  if (matches.length !== 1) return;
  const id = matches[0].workspace_id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) return;
  console.error(`! Herdr workspace가 남아 있다. 필요하면 직접 실행: herdr workspace close ${id}`);
}
