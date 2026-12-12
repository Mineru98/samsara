import { execFile, execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { access, lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

function command(binary, args, timeout, json = true, buffer = false) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { timeout, maxBuffer: 1024 * 1024 + 1, ...(buffer ? { encoding: 'buffer' } : {}) }, (error, stdout) => {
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

const validSha = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);

function validate(request) {
  const target = request?.target;
  const validTarget = target === undefined
    ? Number.isSafeInteger(request?.issue) && request.issue > 0
    : target?.kind === 'pr' && validSha(target.headSha) && validSha(target.baseSha) &&
      (request.issue === undefined || (Number.isSafeInteger(request.issue) && request.issue > 0));
  if (!request || typeof request !== 'object' || !validTarget ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(request.runId ?? '') ||
      !validSha(request.targetSha) ||
      !['claude', 'codex', 'agy'].includes(request.host) ||
      typeof request.workspaceId !== 'string' || !request.workspaceId ||
      !path.isAbsolute(request.workspacePath ?? '') || !path.isAbsolute(request.resultPath ?? '') || request.input == null) {
    throw new TypeError('invalid review request');
  }
}

export function findingLocationError(finding) {
  if (!Number.isSafeInteger(finding?.start_line) || finding.start_line < 1) return 'invalid_start_line';
  if (!Number.isSafeInteger(finding.end_line) || finding.end_line < 1) return 'invalid_end_line';
  if (finding.end_line < finding.start_line) return 'reversed_line_range';
  if (!['bug', 'security', 'performance', 'maintainability', 'test', 'style', 'documentation', 'other'].includes(finding.category)) return 'invalid_category';
  return null;
}

export function validFindingLocation(finding) {
  return findingLocationError(finding) === null;
}

export const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;

function validResultEnvelope(result, preview) {
  const files = preview?.reviewable_files;
  const coverage = result?.coverage;
  if (!Array.isArray(files) || !Number.isSafeInteger(preview.reviewable_count) || preview.reviewable_count !== files.length ||
      !Array.isArray(coverage?.reviewed_paths) || !Array.isArray(coverage?.skipped_files) || !Array.isArray(result?.findings)) return false;
  const expected = files.map((file) => file?.path);
  const reviewed = coverage.reviewed_paths;
  const skipped = coverage.skipped_files;
  const actual = [...reviewed, ...skipped.map((file) => file?.path)];
  return expected.length > 0 && expected.every(nonempty) && new Set(expected).size === expected.length &&
    reviewed.every(nonempty) && skipped.every((file) => nonempty(file?.path) && nonempty(file?.reason)) &&
    coverage.total_files === expected.length && coverage.reviewed_files === reviewed.length &&
    actual.length === expected.length && new Set(actual).size === actual.length && actual.every((file) => expected.includes(file));
}

async function lineCount(workspace, sha, file, timeoutMs) {
  if (file.includes('\0') || file.split('/').some((part) => !part || part === '.' || part === '..')) return { reason: 'invalid_path' };
  const entry = await command('git', ['-C', workspace, '--literal-pathspecs', 'ls-tree', '-z', sha, '--', file], timeoutMs, false);
  if (!entry || /^040000 tree [a-f0-9]+\t([^\0]+)\0$/.exec(entry)?.[1] === file) return { reason: 'missing_file' };
  const match = /^(100644|100755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(entry);
  if (!match || match[3] !== file) return { reason: 'not_regular_file' };
  const size = Number((await command('git', ['-C', workspace, 'cat-file', '-s', match[2]], timeoutMs, false)).trim());
  if (!Number.isSafeInteger(size)) return { reason: 'git_lookup_failed' };
  if (size > 1024 * 1024) return { reason: 'file_too_large' };
  const bytes = await command('git', ['-C', workspace, 'cat-file', 'blob', match[2]], timeoutMs, false, true);
  if (bytes.includes(0)) return { reason: 'binary_file' };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return { reason: 'invalid_utf8' }; }
  return { lines: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0 };
}

export function isGitLookupFailure(reason) {
  return reason === 'git_lookup_failed' || reason === 'git_timeout';
}

export function validateResultFindings(result, scope, timeoutMs) {
  return validFindingLocations(result.findings, scope, timeoutMs, (finding) => {
    if (!nonempty(finding?.path)) return 'invalid_path';
    if (!nonempty(finding.content)) return 'invalid_content';
    if (!SEVERITIES.includes(finding.severity)) return 'invalid_severity';
    if (scope.sided && !result.coverage.reviewed_paths.includes(finding.path)) return 'unreviewed_path';
    return findingLocationError(finding);
  });
}

export async function validFindingLocations(findings, { workspace, head, base, sided }, timeoutMs = 10000, checkFields) {
  const counts = new Map();
  const count = async (sha, file) => {
    const key = JSON.stringify([sha, file]);
    if (!counts.has(key)) counts.set(key, await lineCount(workspace, sha, file, timeoutMs)
      .catch((error) => ({ reason: error.killed && error.signal === 'SIGTERM' ? 'git_timeout' : 'git_lookup_failed' })));
    return counts.get(key);
  };
  for (const [index, finding] of findings.entries()) {
    const reason = checkFields?.(finding);
    if (reason) return { ok: false, index, reason };
    if (sided && !['base', 'head'].includes(finding.side)) return { ok: false, index, reason: 'invalid_side' };
    let result = await count(sided && finding.side === 'base' ? base : head, finding.path);
    if (!sided && result.reason === 'missing_file') result = await count(base, finding.path);
    if (result.reason) return { ok: false, index, reason: result.reason };
    if (finding.end_line > result.lines) return { ok: false, index, reason: 'line_out_of_range' };
  }
  return { ok: true };
}

async function targetMatches(request, workspace, timeoutMs) {
  if (request.input?.targetSha !== request.targetSha || request.input?.preview?.to !== request.targetSha) return false;
  const paths = [':/', ':(top,exclude).issue'];
  try {
    const bare = (await command('git', ['-C', workspace, 'rev-parse', '--is-bare-repository'], timeoutMs, false)).trim() === 'true';
    if (!bare) {
      const dirty = await command('git', ['-C', workspace, '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all', '--', ...paths], timeoutMs, false);
      if (dirty.trim()) return false;
    } else if (request.target === undefined) return false;
    if (request.target === undefined) {
      const target = (await command('git', ['-C', workspace, 'rev-list', '-1', 'HEAD', '--', ...paths], timeoutMs, false)).trim();
      return target === request.targetSha;
    }
    const { headSha, baseSha } = request.target;
    if (headSha !== request.targetSha) return false;
    const head = (await command('git', ['-C', workspace, 'rev-parse', '--verify', 'HEAD^{commit}'], timeoutMs, false)).trim();
    const mergeBase = (await command('git', ['-C', workspace, 'merge-base', baseSha, headSha], timeoutMs, false)).trim();
    const preview = request.input.preview;
    const files = preview?.reviewable_files;
    if (head !== headSha || preview?.merge_base !== mergeBase || !Array.isArray(files) ||
        !Number.isSafeInteger(preview.reviewable_count) || preview.reviewable_count !== files.length || files.length === 0) return false;
    const names = files.map((file) => file?.path);
    if (names.some((name) => typeof name !== 'string' || !name.trim()) || new Set(names).size !== names.length) return false;
    const changed = await command('git', ['-C', workspace, 'diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', '--no-renames', mergeBase, headSha, '--'], timeoutMs, false);
    const changedPaths = new Set(changed.split('\0').filter(Boolean));
    return names.length === changedPaths.size && names.every((name) => changedPaths.has(name));
  } catch { return false; }
}

const identity = file => ({ dev: String(file.dev), ino: String(file.ino) });

async function stillReserved(resultPath, reserved) {
  const current = await lstat(resultPath, { bigint: true }).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return current?.isFile() && String(current.dev) === reserved.dev && String(current.ino) === reserved.ino;
}

async function releaseClaim(request, claim, reserved, state, reason) {
  try {
    if (reserved && await stillReserved(request.resultPath, reserved)) await rm(request.resultPath);
    await rm(claim, { recursive: true });
    return { state, reason };
  } catch { return { state: 'hold', reason: 'claim_release_failed' }; }
}

export function lockReviewClaim(claim, isolated = existsSync(path.join(claim, 'tab-pending.json'))) {
  if (isolated && process.platform === 'linux') {
    const fd = openSync(claim, 'r');
    try {
      // flock inherits the same open file description. Closing our fd releases the lock, even on process exit.
      execFileSync('/usr/bin/flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
      return () => closeSync(fd);
    } catch (error) { closeSync(fd); throw error; }
  }
  const dir = path.join(claim, 'finishing');
  mkdirSync(dir);
  return removed => { if (!removed) rmSync(dir, { recursive: true, force: true }); };
}

export function finishFallback(request, token, options) {
  return finishResult(request, token, options);
}

async function finishResult(request, token, { timeoutMs = 10000, agentExited = false } = {}, collected) {
  validate(request);
  if (!agentExited) return { state: 'hold', reason: 'agent_exit_unconfirmed' };
  const workspace = await realpath(request.workspacePath);
  const claim = path.join(workspace, '.issue', 'review-runner', 'active');
  let unlock;
  try { if (!collected) unlock = lockReviewClaim(claim); } catch { return { state: 'hold', reason: 'finish_conflict' }; }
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
      const file = collected ? await collected.handle.stat() : await lstat(request.resultPath);
      if (file.isFile() && (file.mode & 0o777) === 0o600) {
        result = JSON.parse(await (collected ? collected.handle.readFile('utf8') : readFile(request.resultPath, 'utf8')));
      }
    } catch {}
    let failure;
    if (result?.runId !== request.runId || result?.targetSha !== request.targetSha ||
        !validResultEnvelope(result, request.input.preview)) failure = { reason: 'fallback_result_invalid' };
    else if (!await targetMatches(request, workspace, timeoutMs)) failure = { reason: 'target_mismatch' };
    else {
      const location = await validateResultFindings(result, { workspace, head: request.targetSha,
        base: request.input.preview.merge_base, sided: request.target?.kind === 'pr' }, timeoutMs);
      if (!location.ok) {
        failure = isGitLookupFailure(location.reason)
          ? { reason: location.reason }
          : { reason: 'fallback_result_invalid', findingNumber: location.index + 1, locationReason: location.reason };
      }
    }
    if (collected && !await stillReserved(request.resultPath, collected.reserved)) failure = { reason: 'result_reservation_lost' };
    if (failure) {
      try { await rm(claim, { recursive: true }); }
      catch { return { state: 'hold', reason: 'claim_release_failed' }; }
      removed = true;
      return { state: 'failed', ...failure };
    }
    await writeFile(path.join(claim, 'ready'), '', { flag: 'wx', mode: 0o600 });
    return { state: 'completed', resultPath: request.resultPath, token };
  } catch { return { state: 'hold', reason: 'fallback_result_invalid' }; }
  finally { unlock?.(removed); }
}

export async function discardCompleted(request, token) {
  validate(request);
  const workspace = await realpath(request.workspacePath);
  const claim = path.join(workspace, '.issue', 'review-runner', 'active');
  let unlock;
  try { unlock = lockReviewClaim(claim); } catch { return { state: 'hold', reason: 'finish_conflict' }; }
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
  finally { unlock(removed); }
}

export async function recheckTab(request, token, recheck) {
  validate(request);
  const claim = path.join(await realpath(request.workspacePath), '.issue', 'review-runner', 'active');
  let unlock, released = false;
  try {
    const readTicket = async () => JSON.parse(await readFile(path.join(claim, 'tab-pending.json'), 'utf8'));
    if ((await readTicket()).recheckToken !== token) return { state: 'hold', reason: 'ownership_invalid' };
    try { unlock = lockReviewClaim(claim, true); } catch { return { state: 'hold', reason: 'launch_in_progress' }; }
    const current = await readTicket();
    if (current.recheckToken !== token || await readFile(path.join(claim, 'request.json'), 'utf8') !== JSON.stringify(request)) {
      return { state: 'hold', reason: 'ownership_invalid' };
    }
    if (existsSync(path.join(claim, 'ready'))) {
      return { state: 'completed', resultPath: request.resultPath, token: await readFile(path.join(claim, 'fallback-token'), 'utf8') };
    }
    const outcome = current.tab ? await recheck(request, claim, current.tab) : { state:'not_started' };
    if (!['exited', 'not_started'].includes(outcome.state)) return pendingOutcome(current, outcome.state);
    // The original result handle is gone. A matching inode may have been reused.
    const result = outcome.state === 'exited' ? await releaseClaim(request, claim, null, 'failed', 'isolated_tab_failed')
      : await releaseClaim(request, claim, null, 'hold', 'isolated_tab_unavailable');
    released = result.reason !== 'claim_release_failed';
    return result;
  } catch { return { state: 'hold', reason: 'ownership_invalid' }; }
  finally { unlock?.(released); }
}

function pendingOutcome({ recheckToken, tab }, state) {
  return { state: 'hold', reason: state === 'cleanup_pending' ? 'isolated_tab_cleanup_pending' : 'agent_exit_unconfirmed', tabId: tab?.tabId, paneId: tab?.paneId, recheckToken };
}

export function createReviewRunner({ timeoutMs = 10000, isolatedTab } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('invalid timeout');
  return async function runReview(request) {
    validate(request);
    let workspace;
    try { workspace = await realpath(request.workspacePath); }
    catch { return { state: 'hold', reason: 'workspace_path_unknown' }; }

    const stateDirectory = path.join(workspace, '.issue', 'review-runner');
    const claim = path.join(stateDirectory, 'active');
    try {
      await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
      await mkdir(claim, { mode: 0o700 });
    } catch (error) { return { state:'hold', reason:error.code === 'EEXIST' ? 'launch_conflict' : 'claim_failed' }; }
    let unlock;
    try { if (isolatedTab) unlock = lockReviewClaim(claim, true); }
    catch { return releaseClaim(request, claim, null, 'hold', 'isolated_tab_unavailable'); }
    return runClaimed(request, workspace, claim, timeoutMs, isolatedTab, unlock);
  };
}

async function runClaimed(request, workspace, claim, timeoutMs, isolatedTab, unlock) {
  let removed = false;
  try {
    const pending = isolatedTab && { recheckToken: randomBytes(32).toString('hex'), tab: null };
    const saveOwner = async tab => {
      const next = path.join(claim, 'tab-pending.next');
      await writeFile(next, JSON.stringify({ ...pending, tab }), { mode: 0o600 });
      await rename(next, path.join(claim, 'tab-pending.json'));
      pending.tab = tab;
    };
    let reserved;
    const release = async (state, reason) => {
      const out = await releaseClaim(request, claim, reserved, state, reason);
      removed = out.reason !== 'claim_release_failed';
      return out;
    };
    const token = randomBytes(32).toString('hex');
    try {
      await writeFile(path.join(claim, 'request.json'), JSON.stringify(request), { flag:'wx', mode:0o600 });
      if (pending) await saveOwner(null);
      await writeFile(path.join(claim, 'fallback-token'), token, { flag:'wx', mode:0o600 });
    } catch { return await release('hold', 'claim_failed'); }
    if (!await targetMatches(request, workspace, timeoutMs)) return await release('hold', 'target_mismatch');
    let file;
    try {
      file = await open(request.resultPath, isolatedTab ? 'wx+' : 'wx', 0o600);
      reserved = identity(await file.stat({ bigint: true }));
      await file.chmod(0o600);
    } catch (error) {
      try { return await release('hold', error.code === 'EEXIST' ? 'result_exists' : 'result_create_failed'); }
      finally { await file?.close(); }
    }
    try {
      if (!await targetMatches(request, workspace, timeoutMs)) return await release('hold', 'target_mismatch');
      if (!isolatedTab) return { state: 'fallback', reason: 'independent_review', token };
      let tab;
      try { tab = await isolatedTab(request, claim, saveOwner); } catch {}
      if (tab?.state === 'not_started') return await release('hold', 'isolated_tab_unavailable');
      if (tab?.state !== 'exited') return pendingOutcome(pending, tab?.state);
      if (!tab.output) return await release('failed', 'isolated_tab_failed');
      if (!await stillReserved(request.resultPath, reserved)) return await release('failed', 'result_reservation_lost');
      try {
        const info = await file.stat();
        if ((info.mode & 0o777) !== 0o600 || info.size !== 0 || info.nlink !== 1) return await release('failed', 'result_reservation_lost');
        const bytes = Buffer.from(tab.output);
        const { bytesWritten } = await file.write(bytes, 0, bytes.length, 0);
        if (bytesWritten !== bytes.length) return await release('failed', 'result_write_failed');
      } catch { return await release('failed', 'result_write_failed'); }
      const outcome = await finishResult(request, token, { timeoutMs, agentExited: true }, { handle: file, reserved });
      removed = outcome.state === 'failed';
      return outcome;
    } finally { await file.close(); }
  } finally { unlock?.(removed); }
}
