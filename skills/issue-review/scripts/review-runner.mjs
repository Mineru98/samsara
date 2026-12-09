import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, lstat, mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

function command(binary, args, timeout, json = true) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else if (!json) resolve(stdout);
      else {
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('invalid_json')); }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

function validate(request) {
  if (!request || typeof request !== 'object' || !Number.isSafeInteger(request.issue) || request.issue < 1 ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(request.runId ?? '') ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(request.targetSha ?? '') ||
      !['claude', 'codex', 'agy'].includes(request.host) ||
      typeof request.workspaceId !== 'string' || !request.workspaceId ||
      !path.isAbsolute(request.workspacePath ?? '') || !path.isAbsolute(request.resultPath ?? '') || request.input == null) {
    throw new TypeError('invalid review request');
  }
}

export function validFindingLocation(finding) {
  return Number.isSafeInteger(finding?.start_line) && finding.start_line > 0 &&
    Number.isSafeInteger(finding?.end_line) && finding.end_line >= finding.start_line &&
    ['bug', 'security', 'performance', 'maintainability', 'test', 'style', 'documentation', 'other'].includes(finding?.category);
}

function validResult(result, preview) {
  const files = preview?.reviewable_files;
  const coverage = result?.coverage;
  if (!Array.isArray(files) || !Number.isSafeInteger(preview.reviewable_count) || preview.reviewable_count !== files.length ||
      !Array.isArray(coverage?.reviewed_paths) || !Array.isArray(coverage?.skipped_files) || !Array.isArray(result?.findings)) return false;
  const validPath = (value) => typeof value === 'string' && value.trim().length > 0;
  const expected = files.map((file) => file?.path);
  const reviewed = coverage.reviewed_paths;
  const skipped = coverage.skipped_files;
  const actual = [...reviewed, ...skipped.map((file) => file?.path)];
  return expected.length > 0 && expected.every(validPath) && new Set(expected).size === expected.length &&
    result.findings.every((finding) => validPath(finding?.path) && validPath(finding?.content) &&
      ['critical', 'high', 'medium', 'low'].includes(finding?.severity) && validFindingLocation(finding)) &&
    reviewed.every(validPath) && skipped.every((file) => validPath(file?.path) && validPath(file?.reason)) &&
    coverage.total_files === expected.length && coverage.reviewed_files === reviewed.length &&
    actual.length === expected.length && new Set(actual).size === actual.length && actual.every((file) => expected.includes(file));
}

async function targetMatches(request, workspace, timeoutMs) {
  if (request.input?.targetSha !== request.targetSha || request.input?.preview?.to !== request.targetSha) return false;
  const paths = [':/', ':(top,exclude).issue'];
  try {
    const target = (await command('git', ['-C', workspace, 'rev-list', '-1', 'HEAD', '--', ...paths], timeoutMs, false)).trim();
    const dirty = await command('git', ['-C', workspace, 'status', '--porcelain', '--untracked-files=all', '--', ...paths], timeoutMs, false);
    return target === request.targetSha && !dirty.trim();
  } catch { return false; }
}

export async function finishFallback(request, token, { timeoutMs = 10000, agentExited = false } = {}) {
  validate(request);
  if (!agentExited) return { state: 'hold', reason: 'agent_exit_unconfirmed' };
  const workspace = await realpath(request.workspacePath);
  const claim = path.join(workspace, '.issue', 'review-runner', 'active');
  const finishLock = path.join(claim, 'finishing');
  try { await mkdir(finishLock); } catch { return { state: 'hold', reason: 'finish_conflict' }; }
  let removed = false;
  try {
    const [saved, expected] = await Promise.all([
      readFile(path.join(claim, 'request.json'), 'utf8'),
      readFile(path.join(claim, 'fallback-token'), 'utf8'),
    ]);
    if (saved !== JSON.stringify(request) || typeof token !== 'string' || token !== expected) {
      return { state: 'hold', reason: 'fallback_result_invalid' };
    }
    let result;
    try {
      const file = await lstat(request.resultPath);
      if (file.isFile() && (file.mode & 0o777) === 0o600) result = JSON.parse(await readFile(request.resultPath, 'utf8'));
    } catch {}
    let failure;
    if (result?.runId !== request.runId || result?.targetSha !== request.targetSha ||
        !validResult(result, request.input.preview)) failure = 'fallback_result_invalid';
    else if (!await targetMatches(request, workspace, timeoutMs)) failure = 'target_mismatch';
    if (failure) {
      try { await rm(claim, { recursive: true }); }
      catch { return { state: 'hold', reason: 'claim_release_failed' }; }
      removed = true;
      return { state: 'failed', reason: failure };
    }
    await writeFile(path.join(claim, 'ready'), '', { flag: 'wx', mode: 0o600 });
    return { state: 'completed', resultPath: request.resultPath, token };
  } catch { return { state: 'hold', reason: 'fallback_result_invalid' }; }
  finally { if (!removed) await rm(finishLock, { recursive: true, force: true }); }
}

export async function discardCompleted(request, token) {
  validate(request);
  const workspace = await realpath(request.workspacePath);
  const claim = path.join(workspace, '.issue', 'review-runner', 'active');
  const lock = path.join(claim, 'finishing');
  try { await mkdir(lock); } catch { return { state: 'hold', reason: 'finish_conflict' }; }
  let removed = false;
  try {
    const [saved, expected] = await Promise.all([
      readFile(path.join(claim, 'request.json'), 'utf8'),
      readFile(path.join(claim, 'fallback-token'), 'utf8'),
      access(path.join(claim, 'ready')),
    ]);
    if (saved !== JSON.stringify(request) || typeof token !== 'string' || token !== expected) {
      return { state: 'hold', reason: 'ownership_invalid' };
    }
    await rm(claim, { recursive: true });
    removed = true;
    return { state: 'discarded' };
  } catch { return { state: 'hold', reason: 'ownership_invalid' }; }
  finally { if (!removed) await rm(lock, { recursive: true, force: true }); }
}

export function createReviewRunner({ timeoutMs = 10000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('invalid timeout');
  return async function runReview(request) {
    validate(request);
    let workspace;
    try { workspace = await realpath(request.workspacePath); }
    catch { return { state: 'hold', reason: 'workspace_path_unknown' }; }

    const stateDirectory = path.join(workspace, '.issue', 'review-runner');
    const claim = path.join(stateDirectory, 'active');
    let ownsClaim = false;
    try {
      await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
      await mkdir(claim, { mode: 0o700 });
      ownsClaim = true;
      await writeFile(path.join(claim, 'request.json'), JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (ownsClaim) {
        try { await rm(claim, { recursive: true }); } catch { return { state: 'hold', reason: 'claim_release_failed' }; }
      }
      return { state: 'hold', reason: !ownsClaim && error.code === 'EEXIST' ? 'launch_conflict' : 'claim_failed' };
    }
    let reserved;
    const release = async (state, reason) => {
      try {
        if (reserved) {
          const current = await lstat(request.resultPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
          if (current?.dev === reserved.dev && current?.ino === reserved.ino) await rm(request.resultPath);
        }
        await rm(claim, { recursive: true });
        return { state, reason };
      } catch { return { state: 'hold', reason: 'claim_release_failed' }; }
    };
    if (!await targetMatches(request, workspace, timeoutMs)) return release('hold', 'target_mismatch');
    const token = randomBytes(32).toString('hex');
    try { await writeFile(path.join(claim, 'fallback-token'), token, { flag: 'wx', mode: 0o600 }); }
    catch { return release('hold', 'claim_failed'); }
    let file;
    try {
      file = await open(request.resultPath, 'wx', 0o600);
      reserved = await file.stat();
      await file.chmod(0o600);
      await file.close();
    } catch (error) {
      await file?.close().catch(() => {});
      return release('hold', error.code === 'EEXIST' ? 'result_exists' : 'result_create_failed');
    }
    if (!await targetMatches(request, workspace, timeoutMs)) return release('hold', 'target_mismatch');
    return { state: 'fallback', reason: 'independent_review', token };
  };
}
