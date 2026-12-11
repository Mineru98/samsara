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

export function closeHerdrWorktree(root, worktree) {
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
  if (typeof id !== 'string' || !id || id.startsWith('-') || id.includes('\0')) return;
  if (process.env.HERDR_PANE_ID || process.env.HERDR_WORKSPACE_ID) {
    const currentId = response(herdr(root, ['pane', 'current', '--current']))?.result?.pane?.workspace_id;
    if (typeof currentId !== 'string' || !currentId || currentId.startsWith('-') || /[\s\0]/.test(currentId)) {
      console.error('! Herdr workspace를 닫지 않았다. 현재 pane의 workspace ID를 확인하지 못했다.');
      return;
    }
    if (id === currentId) {
      console.error(`! Herdr workspace를 닫지 않았다. 현재 pane의 workspace ID: ${id}`);
      return;
    }
  }
  const panes = response(herdr(root, ['pane', 'list', '--workspace', id]))?.result?.panes;
  if (!Array.isArray(panes) || panes.length === 0 || panes.some((pane) =>
    typeof pane?.pane_id !== 'string' || !pane.pane_id || /[\s\0]/.test(pane.pane_id)
    || pane.workspace_id !== id || !['idle', 'done', 'working', 'blocked'].includes(pane.agent_status))) {
    console.error('! Herdr workspace를 닫지 않았다. 대상 workspace의 pane 목록 또는 상태를 확인하지 못했다.');
    return;
  }
  const active = panes.find(({ agent_status }) => agent_status !== 'idle' && agent_status !== 'done');
  if (active) {
    console.error(`! Herdr workspace를 닫지 않았다. 대상 workspace에 ${active.agent_status} 상태의 pane이 있다.`);
    return;
  }
  const closed = herdr(root, ['workspace', 'close', id]);
  if (closed.code !== 0) {
    console.error(`! Herdr workspace를 닫지 못했다. Git 워크트리는 제거됐다: ${closed.err || `exit ${closed.code}`}`);
  }
}
