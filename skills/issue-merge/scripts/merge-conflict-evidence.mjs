import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';

const decoder = new TextDecoder('utf-8', { fatal: true });

function git(root, deadline, env, ...args) {
  const timeout = deadline === undefined ? 2000 : Math.min(2000, deadline - Date.now());
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('git deadline expired');
  const result = spawnSync('git', args, { cwd: root, timeout, env, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw new Error('git query failed');
  return decoder.decode(result.stdout);
}

function line(root, deadline, env, ...args) {
  const output = git(root, deadline, env, ...args);
  if (!output.endsWith('\n')) throw new Error('invalid git output');
  return output.slice(0, -1);
}

function context(root, deadline, env) {
  const worktree = realpathSync(line(root, deadline, env, 'rev-parse', '--show-toplevel'));
  if (realpathSync(root) !== worktree) throw new Error('not a worktree root');
  const dir = realpathSync(line(root, deadline, env, 'rev-parse', '--absolute-git-dir'));
  const mergeFile = path.join(dir, 'MERGE_HEAD');
  if (['rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((name) => existsSync(path.join(dir, name)))) throw new Error('other operation in progress');
  const stat = lstatSync(mergeFile, { bigint: true });
  if (!stat.isFile()) throw new Error('invalid merge head');
  const raw = readFileSync(mergeFile, 'utf8');
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})\n$/.test(raw)) throw new Error('invalid merge head');
  const incoming = line(root, deadline, env, 'rev-parse', '--verify', 'MERGE_HEAD^{commit}');
  if (incoming !== raw.trim()) throw new Error('invalid merge commit');
  const head = line(root, deadline, env, 'rev-parse', '--verify', 'HEAD^{commit}');
  const branch = line(root, deadline, env, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  return { worktree, dir, branch, head, incoming, instance: { dev: String(stat.dev), ino: String(stat.ino), ctimeNs: String(stat.ctimeNs), birthtimeNs: String(stat.birthtimeNs) } };
}

function indexEntries(root, deadline, env) {
  const result = git(root, deadline, env, 'ls-files', '--stage', '-z');
  if (result && !result.endsWith('\0')) throw new Error('invalid index');
  return result.split('\0').filter(Boolean).map((entry) => {
    const tab = entry.indexOf('\t');
    const meta = entry.slice(0, tab);
    const file = entry.slice(tab + 1);
    const match = /^(?:100644|100755|120000|160000) (?:[0-9a-f]{40}|[0-9a-f]{64}) ([0-3])$/.exec(meta);
    if (tab < 0 || !match || !file) throw new Error('invalid index entry');
    return { file, stage: Number(match[1]) };
  });
}

function evidencePath(root) {
  return path.join(realpathSync(line(root, undefined, undefined, 'rev-parse', '--absolute-git-dir')), 'samsara', 'merge-conflicts.json');
}

export function clearMergeConflictEvidence(root) {
  const file = evidencePath(root);
  const parent = path.dirname(file);
  if (existsSync(parent) && !lstatSync(parent).isDirectory()) throw new Error('invalid evidence directory');
  rmSync(file, { force: true });
}

export function recordMergeConflictEvidence(root) {
  const current = context(root);
  const conflicts = [...new Set(indexEntries(root).filter(({ stage }) => stage > 0).map(({ file }) => file))];
  if (!conflicts.length) throw new Error('no unmerged paths');
  const file = path.join(current.dir, 'samsara', 'merge-conflicts.json');
  const parent = path.dirname(file);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!lstatSync(parent).isDirectory()) throw new Error('invalid evidence directory');
  const temp = path.join(parent, `.merge-conflicts-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...current, conflicts })}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function mergeEditAllowed(root, relativePath, { deadline } = {}) {
  try {
    if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= Date.now())) return false;
    if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath) || relativePath.split('/').some((part) => !part || part === '.' || part === '..')) return false;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    const current = context(root, deadline, env);
    const entries = indexEntries(root, deadline, env);
    if (deadline !== undefined && deadline <= Date.now()) return false;
    if (entries.some(({ file, stage }) => file === relativePath && stage > 0)) return true;
    if (!entries.some(({ file, stage }) => file === relativePath && stage === 0)) return false;
    const parent = path.join(current.dir, 'samsara');
    const file = path.join(parent, 'merge-conflicts.json');
    if (!lstatSync(parent).isDirectory() || !lstatSync(file).isFile()) return false;
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (record.version !== 1 || !Array.isArray(record.conflicts) || !record.conflicts.every((p) => typeof p === 'string')) return false;
    if (current.instance.ino === '0' || current.instance.ctimeNs === '0') return false;
    return (deadline === undefined || deadline > Date.now())
      && ['worktree', 'dir', 'branch', 'head', 'incoming'].every((key) => record[key] === current[key])
      && Object.keys(current.instance).every((key) => record.instance?.[key] === current.instance[key])
      && record.conflicts.includes(relativePath);
  } catch {
    return false;
  }
}
