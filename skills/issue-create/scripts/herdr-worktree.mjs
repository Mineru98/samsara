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

const disabled = () => process.env.SAMSARA_DISABLE_HERDR === '1' || Boolean(process.env.NODE_TEST_CONTEXT);

function serverRunning(root) {
  if (disabled()) return false;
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

/** 제거한 워크트리에 연결된 workspace 의 ID. pane 의 cwd 가 아니라 herdr 가 기록한 연결 워크트리로 찾는다. 연결된 것이 없으면 id 가 null 이다. */
function linkedWorkspace(root, worktree) {
  const workspaces = response(herdr(root, ['workspace', 'list']))?.result?.workspaces;
  if (!Array.isArray(workspaces)) return { id: null, reason: 'workspace 목록을 읽지 못함' };
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  const commonDir = git.status === 0 ? git.stdout.replace(/\n$/, '') : '';
  let repoKey;
  try {
    repoKey = path.isAbsolute(commonDir) ? realpathSync(commonDir) : null;
  } catch {
    repoKey = null;
  }
  if (!repoKey) return { id: null, reason: '저장소의 git 폴더를 확인하지 못함' };
  const target = path.resolve(root, worktree);
  const matches = workspaces.filter((item) => item?.worktree?.is_linked_worktree === true
    && item.worktree.repo_key === repoKey && item.worktree.checkout_path === target);
  if (!matches.length) return { id: null, reason: null };
  if (matches.length > 1) return { id: null, reason: `연결된 workspace 가 ${matches.length}개라 하나로 특정하지 못함` };
  const id = matches[0].workspace_id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) return { id: null, reason: 'workspace ID 형식을 알 수 없음' };
  return { id, reason: null };
}

/** 닫으면 안 되는 사유. agent 가 모두 끝난 상태(idle·done)일 때만 null 이다. */
function busyReason(root, id) {
  if (process.env.HERDR_WORKSPACE_ID === id) return '지금 이 명령을 실행한 workspace 임';
  const agents = response(herdr(root, ['agent', 'list']))?.result?.agents;
  if (!Array.isArray(agents)) return 'agent 상태를 읽지 못함';
  const busy = agents.find((agent) => agent?.workspace_id === id && !['idle', 'done'].includes(agent.agent_status));
  return busy ? `작업 중인 agent 가 있음(${busy.agent_status ?? 'unknown'})` : null;
}

/**
 * 워크트리를 지우기 전에 보는 사유. 연결된 workspace 나 이 워크트리를 작업 폴더로 쓰는 다른 workspace 에서 agent 가 끝나지 않았거나,
 * herdr 가 설치돼 있는데 상태를 읽지 못하면 사유다. herdr 가 없거나 서버가 꺼져 있으면 null 이다.
 */
export function herdrWorktreeBusy(root, worktree) {
  if (disabled()) return null;
  const status = herdr(root, ['status', '--json']);
  if (status.missing) return null;
  const server = response(status)?.server;
  if (!server) return 'herdr 상태를 읽지 못함';
  if (server.running !== true) return null;
  const found = linkedWorkspace(root, worktree);
  const linked = found.id ? busyReason(root, found.id) : found.reason;
  if (linked) return linked;
  const agents = response(herdr(root, ['agent', 'list']))?.result?.agents;
  if (!Array.isArray(agents)) return 'agent 상태를 읽지 못함';
  const target = path.resolve(root, worktree);
  const inside = (cwd) => typeof cwd === 'string' && (cwd === target || cwd.startsWith(`${target}${path.sep}`));
  const busy = agents.find((agent) => !['idle', 'done'].includes(agent?.agent_status) && (inside(agent?.cwd) || inside(agent?.foreground_cwd)));
  return busy ? `이 워크트리에서 작업 중인 agent 가 있음(${busy.agent_status ?? 'unknown'})` : null;
}

/**
 * 워크트리를 실제로 제거한 뒤 그 경로에 연결된 Herdr workspace 를 닫는다.
 * herdr 가 없거나 서버가 꺼져 있거나 연결된 workspace 가 없으면 null 이다. 닫지 못해도 워크트리 정리는 실패로 보지 않고 사유만 알린다.
 */
export function closeHerdrWorkspace(root, worktree) {
  if (!serverRunning(root)) return null;
  const found = linkedWorkspace(root, worktree);
  if (!found.id && !found.reason) return null;
  let reason = found.reason ?? busyReason(root, found.id);
  if (!reason) {
    const closed = herdr(root, ['workspace', 'close', found.id]);
    if (closed.code !== 0) reason = `닫기 실패: ${closed.err || `exit ${closed.code}`}`;
  }
  if (reason) {
    console.error(`! Herdr workspace를 닫지 않았다: ${reason}${found.id ? `. 필요하면 직접 실행: herdr workspace close ${found.id}` : ''}`);
  }
  return { id: found.id, closed: !reason, reason };
}
