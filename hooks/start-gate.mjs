import { readFileSync, realpathSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellCommands } from './issue-create.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function physicalPath(file, cwd) {
  const root = path.isAbsolute(file) ? path.parse(file).root : '';
  let current = root || realpathSync(cwd);
  for (const part of file.slice(root.length).split(path.sep)) {
    if (!part || part === '.') continue;
    if (part === '..') { current = path.dirname(current); continue; }
    current = path.join(current, part);
    try { current = realpathSync(current); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return current;
}

function isGateFile(file) {
  let current = path.dirname(file);
  while (path.dirname(current) !== current) {
    if (path.basename(current) === 'gates' && path.basename(path.dirname(current)) === 'samsara') {
      const candidate = path.dirname(path.dirname(current));
      try {
        if (realpathSync(git(candidate, 'rev-parse', '--path-format=absolute', '--git-common-dir')) === candidate) return true;
      } catch { return false; }
    }
    current = path.dirname(current);
  }
  return false;
}

function existingDirectory(directory) {
  for (;;) {
    const info = statSync(directory, { throwIfNoEntry: false });
    if (info?.isDirectory()) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error('directory not found');
    directory = parent;
  }
}

function inside(file, directory) {
  const relative = path.relative(directory, file);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function deny(message) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message,
  } }));
  return true;
}

function shellAction(raw, cwd) {
  const words = raw.map(word => word.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/gs, (_, single, double, escaped) => single ?? double?.replace(/\\([$`"\\])/g, '$1') ?? escaped));
  if (words.includes('--allow-pending-predecessors')
    && words.some(word => ['issue-start.mjs', 'issue-start'].includes(path.basename(word)))) return { directory: cwd, override: true };
  if (words[0] === 'command') words.shift();
  if (words[0] === 'wt' && words[1] === 'switch' && words.includes('--create')) {
    return { directory: cwd, branch: words[words.indexOf('--create') + 1] };
  }
  if (words.shift() !== 'git') return;
  while (words[0]?.startsWith('-')) {
    const flag = words.shift();
    if (flag === '-C' && words.length) cwd = physicalPath(words.shift(), cwd);
    else if (flag.startsWith('-C') && flag.length > 2) cwd = physicalPath(flag.slice(2), cwd);
    else if (['-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(flag)) words.shift();
  }
  const command = words.shift();
  if (command === 'commit') return { directory: cwd, commit: true };
  if (command === 'checkout' || command === 'switch' || (command === 'worktree' && words.shift() === 'add')) {
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (['-b', '-B', '-c', '-C', '--create', '--force-create'].includes(word)) return { directory: cwd, branch: words[i + 1] };
      const attached = word.match(/^(?:-[bBcC](.+)|--(?:create|force-create)=(.+))$/);
      if (attached) return { directory: cwd, branch: attached[1] ?? attached[2] };
    }
  }
  if (command === 'branch' && !words.some(word => ['-d', '-D', '--delete', '-m', '-M', '--move'].includes(word))) {
    const branch = words.find(word => /^[^/]+\/\d+-[^/]+$/.test(word));
    if (branch) return { directory: cwd, branch };
  }
}

function check(input, action) {
  const tool = input.tool_name ?? input.toolName;
  const args = input.tool_input ?? input.toolInput ?? {};
  if (typeof input.cwd !== 'string') return;
  if (['Bash', 'run_terminal_command'].includes(tool) && typeof args.command === 'string' && !action) {
    for (const { cwd, words } of shellCommands(args.command, input.cwd)) {
      const next = shellAction(words, cwd);
      if (next && check(input, next)) return true;
    }
    return;
  }
  let directory;
  let branch;
  let override = false;
  let commit = false;
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const target = args.file_path ?? args.notebook_path;
    if (typeof target !== 'string') return;
    const file = physicalPath(target, input.cwd);
    if (isGateFile(file)) return deny('gate 기록은 편집 도구로 직접 수정할 수 없습니다.');
    directory = existingDirectory(path.dirname(file));
  } else if (['Bash', 'run_terminal_command'].includes(tool) && typeof args.command === 'string') {
    ({ directory, branch, override = false, commit = false } = action);
  } else return;
  let root;
  try { root = git(directory, 'rev-parse', '--show-toplevel'); } catch { return; }
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const main = git(root, 'worktree', 'list', '--porcelain').split('\n')[0]?.replace(/^worktree /, '');
  if (![root, main].filter(Boolean).some(directory => statSync(path.join(directory, '.issue'), { throwIfNoEntry: false })?.isDirectory())) return;
  if (override) {
    return deny('우회 확인을 보장할 수 없습니다. 사용자가 직접 터미널에서 실행하세요.');
  }
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)
    && inside(physicalPath(args.file_path ?? args.notebook_path, input.cwd), path.join(root, '.issue'))) return;
  branch ??= git(root, 'branch', '--show-current');
  const issue = branch.match(/^[^/]+\/(\d+)-[^/]+$/)?.[1];
  if (!issue) return;
  if (statSync(git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'), { throwIfNoEntry: false })) {
    if (commit) return;
    if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
      const file = physicalPath(args.file_path ?? args.notebook_path, input.cwd);
      const changed = git(root, 'diff', '--name-only', '-z', 'HEAD', 'MERGE_HEAD').split('\0');
      if (changed.includes(path.relative(root, file))) return;
    }
  }
  const record = path.join(common, 'samsara', 'gates', `${issue}.json`);
  let ready = false;
  try {
    const value = JSON.parse(readFileSync(record, 'utf8'));
    ready = value !== null && typeof value === 'object' && !Array.isArray(value)
      && value.schemaVersion === 1 && ['gate', 'fetch', 'worktree'].includes(value.command)
      && value.issue === Number(issue) && value.gate === 'ready'
      && Array.isArray(value.reasons) && value.reasons.length === 0 && Array.isArray(value.bypassed)
      && value.bypassed.every(reason => reason && typeof reason.code === 'string'
        && !['ISSUE_CLOSED', 'PARENT_CLOSED'].includes(reason.code))
      && Array.isArray(value.warnings) && Array.isArray(value.blockers)
      && typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt));
  } catch (error) {
    if (!['ENOENT', 'EISDIR'].includes(error.code) && !(error instanceof SyntaxError)) throw error;
  }
  if (!ready) {
    const script = fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url));
    return deny(`착수 또는 병합 후 보정 편집 전 node ${JSON.stringify(script)} gate ${issue} 를 실행하세요.`);
  }
}

try { check(JSON.parse(readFileSync(0, 'utf8'))); }
catch { console.error('start-gate hook: inspection failed'); }
