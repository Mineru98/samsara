import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { parseIssueRef, parseGateRecord, sameTarget } from '../skills/issue-start/scripts/issue-gate-contract.mjs';
import { gateTarget } from '../skills/issue-start/scripts/issue-tracker.mjs';
import { mergeEditAllowed } from '../skills/issue-merge/scripts/merge-conflict-evidence.mjs';
import { shellActions } from './start-gate-shell.mjs';
import { existingDirectory, inside, originalDirectory, resolveTarget } from './start-gate-path.mjs';
import { patchTargets } from './start-gate-patch.mjs';

const deadline = Date.now() + 4000;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
env.LC_ALL = 'C';
env.GIT_TERMINAL_PROMPT = '0';
env.GIT_OPTIONAL_LOCKS = '0';
const cache = new Map();

function git(cwd, ...args) {
  const timeout = Math.min(600, deadline - Date.now());
  if (timeout <= 0) throw new Error('git deadline expired');
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    if (!result.error && /not a git repository|must be run in a work tree/i.test(result.stderr || '')) return null;
    throw new Error('git inspection failed');
  }
  return result.stdout;
}

function realDirectory(directory) {
  try { return lstatSync(directory).isDirectory(); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

function context(location) {
  const directory = realpathSync(existingDirectory(location));
  if (cache.has(directory)) return cache.get(directory);
  const top = git(directory, 'rev-parse', '--show-toplevel');
  const line = value => {
    if (value === null || !value.endsWith('\n')) throw new Error('invalid git output');
    return value.slice(0, -1);
  };
  if (top === null) {
    const metadata = git(directory, 'rev-parse', '--absolute-git-dir');
    if (metadata === null) { cache.set(directory, null); return null; }
    const gitdir = realpathSync(line(metadata));
    const common = realpathSync(line(git(directory, 'rev-parse', '--path-format=absolute', '--git-common-dir')));
    const result = { root: null, gitdir, common, managed: false };
    cache.set(directory, result);
    return result;
  }
  const root = realpathSync(line(top));
  const gitdir = realpathSync(line(git(root, 'rev-parse', '--absolute-git-dir')));
  const common = realpathSync(line(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')));
  const list = git(root, 'worktree', 'list', '--porcelain', '-z');
  const [first, ...fields] = list.split('\0\0', 1)[0].split('\0');
  if (!first?.startsWith('worktree ')) throw new Error('worktree inspection failed');
  const main = realpathSync(first.slice(9));
  const mainCommon = realpathSync(line(git(main, 'rev-parse', '--path-format=absolute', '--git-common-dir')));
  if (common !== mainCommon) throw new Error('worktree mismatch');
  const projectFile = path.join(main, fields.includes('bare') ? 'samsara' : '.issue', 'settings.json');
  const result = { root, gitdir, common, projectFile, managed: realDirectory(path.join(root, '.issue')) || realDirectory(path.join(main, '.issue')) };
  cache.set(directory, result);
  return result;
}

function deny(message) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } }));
  return true;
}

const uncertainMessage = '명령 또는 실행 위치를 확인할 수 없습니다. 리터럴 명령으로 분리하거나 사용자가 직접 터미널에서 실행하세요. 착수 판정은 issue-start.mjs gate를 사용하세요.';
const protectedMessage = 'gate 및 병합 충돌 증거 기록은 편집 도구로 직접 수정할 수 없습니다.';

function recordReady(repo, issue) {
  let fd;
  try {
    const samsara = path.join(repo.common, 'samsara');
    const gates = path.join(samsara, 'gates');
    if (!realDirectory(samsara) || !realDirectory(gates)) return false;
    const file = path.join(gates, `${issue}.json`);
    if (!lstatSync(file).isFile()) return false;
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!fstatSync(fd).isFile()) return false;
    const record = parseGateRecord(readFileSync(fd, 'utf8'), issue);
    if (record?.gate !== 'ready') return false;
    const origin = git(repo.root, 'config', '--get', 'remote.origin.url');
    return sameTarget(record.target, gateTarget(origin, { projectFile: repo.projectFile }));
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function checkGate(repo, ref) {
  const parsed = parseIssueRef(ref);
  if (parsed.kind === 'other') return false;
  if (parsed.kind === 'invalid') return deny('유효한 이슈 번호의 브랜치명을 사용하세요.');
  if (recordReady(repo, parsed.number)) return false;
  const script = fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url));
  return deny(`착수 또는 병합 후 보정 편집 전 node ${JSON.stringify(script)} gate ${parsed.number} 를 실행하세요.`);
}

function currentRef(repo) {
  const branch = git(repo.root, 'branch', '--show-current');
  if (branch === null) throw new Error('branch inspection failed');
  if (branch.trimEnd()) return branch.trimEnd();
  for (const operation of ['rebase-merge', 'rebase-apply']) {
    try {
      const head = readFileSync(path.join(repo.gitdir, operation, 'head-name'), 'utf8').trimEnd();
      if (head.startsWith('refs/heads/')) return head.slice('refs/heads/'.length);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return '';
}

function mergeAllowed(repo, relative) {
  try {
    if (!lstatSync(path.join(repo.gitdir, 'MERGE_HEAD')).isFile()) return false;
  } catch { return false; }
  return mergeEditAllowed(repo.root, relative, { deadline });
}

function protectedTarget(file, repo) {
  if (inside(file, path.join(repo.common, 'samsara', 'gates'))) return true;
  if (inside(file, path.join(repo.gitdir, 'samsara', 'merge-conflicts.json'))) return true;
  const worktrees = path.join(repo.common, 'worktrees');
  if (inside(file, worktrees, true)) {
    const segments = path.relative(worktrees, file).split(path.sep);
    if (segments.length >= 3 && segments[1] === 'samsara' && segments[2] === 'merge-conflicts.json') return true;
  }
  return false;
}

function editTarget(target, cwd, switched = null) {
  let resolved;
  try { resolved = resolveTarget(target, cwd); } catch { return deny(uncertainMessage); }
  let source, destination, cwdRepo;
  try {
    cwdRepo = context(cwd);
    source = context(originalDirectory(resolved.original));
    destination = context(path.dirname(resolved.resolved));
  } catch { return deny(uncertainMessage); }
  const repos = [cwdRepo, source, destination].filter(Boolean);
  const paths = [resolved.original, resolved.resolved, ...resolved.visited];
  if (repos.some(repo => paths.some(file => protectedTarget(file, repo)))) return deny(protectedMessage);
  if (resolved.uncertain) return deny(uncertainMessage);
  const targets = [...new Map([source, destination].filter(repo => repo && repo.managed).map(repo => [repo.root, repo])).values()];
  for (const repo of targets) {
    const issueDir = path.join(repo.root, '.issue');
    const issueException = source?.root === repo.root && destination?.root === repo.root
      && realDirectory(issueDir) && inside(resolved.original, issueDir, true) && inside(resolved.resolved, issueDir, true)
      && !resolved.visited.some((file, index, all) => index > all.findIndex(p => inside(p, issueDir)) && !inside(file, issueDir));
    if (issueException) continue;
    let ref;
    try { ref = switched?.get(repo.root) ?? currentRef(repo); } catch { return deny(uncertainMessage); }
    if (source?.root === repo.root && destination?.root === repo.root && resolved.original === resolved.resolved && inside(resolved.resolved, repo.root, true)) {
      if (mergeAllowed(repo, path.relative(repo.root, resolved.resolved))) continue;
    }
    if (checkGate(repo, ref)) return true;
  }
  return false;
}

// 셸 인자가 관리 저장소 안의 경로를 가리키는지 본다. 확인하지 못하면 가리킨다고 본다.
function managedPath(text, cwd) {
  const value = (text.startsWith('-') && text.includes('=')) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(text) ? text.slice(text.indexOf('=') + 1) : text;
  if (!value.includes('/') && !value.includes(path.sep) && !value.startsWith('~')) return false;
  const expanded = value === '~' || value.startsWith('~/') ? path.join(homedir(), value.slice(1)) : value;
  // `.git` 안쪽은 작업 트리가 아니라 비관리로 보이므로 그 바깥 작업 트리로 판정한다.
  const resolved = path.resolve(cwd, expanded).split(path.sep);
  const gitIndex = resolved.indexOf('.git');
  const target = gitIndex > 0 ? resolved.slice(0, gitIndex).join(path.sep) || path.sep : resolved.join(path.sep);
  try { return Boolean(context(target)?.managed); } catch { return true; }
}

function shellAction(action) {
  if (action.kind === 'override') return deny('우회 확인을 보장할 수 없습니다. 사용자가 직접 터미널에서 실행하세요.');
  if (['unresolved', 'patch-ambiguous'].includes(action.kind)) return deny(uncertainMessage);
  let repo;
  try { repo = context(action.cwd); } catch { return deny(uncertainMessage); }
  if (['ambiguous', 'managed-ambiguous', 'unresolved-managed'].includes(action.kind)) {
    // 비관리 위치의 일반 실행은 위임한다. 재해석 명령과 커밋·생성 후보는 대상 저장소를 확정할 수 없어 기존 판정을 유지한다(#595).
    if (!repo?.managed && !action.strict && !action.candidate) return false;
    if (!repo) return action.kind !== 'managed-ambiguous' ? deny(uncertainMessage) : false;
    if (!repo.managed) {
      if (action.kind !== 'managed-ambiguous') return deny(uncertainMessage);
      try { return repo.root && parseIssueRef(currentRef(repo)).kind !== 'other' ? deny(uncertainMessage) : false; }
      catch { return deny(uncertainMessage); }
    }
    try {
      if (action.candidate === 'create') return action.ref ? checkGate(repo, action.ref) : deny(uncertainMessage);
      return checkGate(repo, currentRef(repo));
    } catch { return deny(uncertainMessage); }
  }
  if (!repo?.managed) return false;
  try { return checkGate(repo, action.kind === 'create' ? action.ref : currentRef(repo)); }
  catch { return deny(uncertainMessage); }
}

function check(input) {
  const tool = input.tool_name ?? input.toolName;
  const args = input.tool_input ?? input.toolInput ?? {};
  if (['Bash', 'run_terminal_command'].includes(tool)) {
    if (typeof input.cwd !== 'string' || typeof args.command !== 'string') { deny(uncertainMessage); return; }
    for (const action of shellActions(args.command, input.cwd, { deadline, worktree: cwd => context(cwd)?.root, managedPath })) {
      if (action.kind === 'target' ? editTarget(action.target, action.cwd, action.switched) : shellAction(action)) return;
    }
  } else if (tool === 'apply_patch') {
    if (typeof input.cwd !== 'string') { deny(uncertainMessage); return; }
    const targets = patchTargets(args.command);
    if (!targets) { shellAction({ kind: 'patch-ambiguous', cwd: input.cwd }); return; }
    for (const target of targets) if (editTarget(target, input.cwd)) return;
  } else if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const target = args.file_path ?? args.notebook_path;
    if (typeof input.cwd !== 'string' || typeof target !== 'string' || !target) { deny(uncertainMessage); return; }
    editTarget(target, input.cwd);
  }
}

// readFileSync(0) 은 non-blocking stdin 파이프에서 입력이 늦으면 EAGAIN 으로 실패한다(#602).
// 입력이 끝내 닫히지 않으면 hook 제한 시간에 걸려 판정 없이 끝나므로, 판정 기한에서 읽기를 멈추고 거부한다.
function readInput() {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('stdin deadline expired')), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([readText(process.stdin), expired]).finally(() => clearTimeout(timer));
}

try { check(JSON.parse(await readInput())); }
catch { console.error('start-gate hook: inspection failed'); deny(uncertainMessage); }
process.stdin.destroy();
