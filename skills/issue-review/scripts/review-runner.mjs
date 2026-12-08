import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexConfig } from './codex-config.mjs';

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

async function executable(name) {
  for (const candidate of name.includes('/') ? [name] : (process.env.PATH || '').split(path.delimiter).map((dir) => path.resolve(dir, name))) {
    try { await access(candidate, 1); return candidate; } catch {}
  }
  throw new Error('executable_missing');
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

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const helper = fileURLToPath(new URL('./review-tab-helper.mjs', import.meta.url));

async function relay(request, workspace, bwrap, host, timeoutMs, preparedConfig, codexHome) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'review-relay-'));
  const socketPath = path.join(dir, 'socket');
  const token = randomBytes(32).toString('hex');
  const args = request.host === 'claude'
    ? ['-p', '--restricted', '--tools', 'Read,Glob,Grep', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-session-persistence', '--output-format', 'text']
    : ['exec', '--ignore-rules', '--ephemeral', '-s', 'read-only', '-c', 'approval_policy="never"', '-'];
  const input = `Review the following request. Do not modify files. Return only a JSON object with coverage and findings, without Markdown. coverage must contain total_files, reviewed_files, reviewed_paths (an array of reviewed paths), and skipped_files (each skip has path and reason). The reviewed and skipped paths must partition the preview files exactly. Each finding must contain path, start_line and end_line (positive safe integers with start_line <= end_line), category (bug, security, performance, maintainability, test, style, documentation or other), severity (critical, high, medium or low), and content.\n${JSON.stringify(request.input)}\n`;
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  let stop;
  const outcome = new Promise((resolve) => {
    let finished = false;
    let connection;
    let timer;
    let output = [];
    let size = 0;
    const done = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      connection?.destroy();
      resolve(value);
    };
    stop = () => done(null);
    timer = setTimeout(() => done(null), timeoutMs);
    server.on('connection', (socket) => {
      if (connection) { socket.destroy(); return; }
      connection = socket;
      let buffer = '';
      let authenticated = false;
      socket.on('error', () => done(null));
      socket.on('close', () => done(null));
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        if (buffer.length > 2 * 1024 * 1024) return done(null);
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
          let message;
          try { message = JSON.parse(buffer.slice(0, end)); } catch { return done(null); }
          buffer = buffer.slice(end + 1);
          if (!authenticated) {
            if (message.token !== token) return done(null);
            authenticated = true;
            const environment = request.host === 'codex' ? { ...Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR'].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])), ...preparedConfig.environment } : undefined;
            socket.write(`${JSON.stringify({ bwrap, host, hostKind: request.host, args, cwd: workspace, input, preparedConfig: preparedConfig?.toml, protectedValues: preparedConfig?.protectedValues, bindAuth: preparedConfig?.bindAuth, authVersion: preparedConfig?.authVersion, secretNames: Object.keys(preparedConfig?.environment ?? {}), codexHome, environment })}\n`);
          } else if (typeof message.stdout === 'string') {
            const data = Buffer.from(message.stdout, 'base64');
            size += data.length;
            if (size > 1024 * 1024) return done(null);
            output.push(data);
          } else if (Object.hasOwn(message, 'exit')) {
            if (!Number.isInteger(message.exit) && typeof message.signal !== 'string') return done(null);
            if (message.exit !== 0 || message.signal) return done({ result: null });
            try {
              const result = JSON.parse(Buffer.concat(output).toString('utf8'));
              if (!validResult(result, request.input.preview)) return done({ result: null });
              done({ result: { runId: request.runId, targetSha: request.targetSha, coverage: result.coverage, findings: result.findings } });
            } catch { done({ result: null }); }
          } else return done(null);
        }
      });
    });
  });
  return {
    command: [process.execPath, helper, socketPath, token].map(quote).join(' '),
    outcome,
    close: async () => { stop(); server.close(); await rm(dir, { recursive: true, force: true }); },
  };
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

export function createReviewRunner({ herdr = 'herdr', timeoutMs = 10000, reviewTimeoutMs = 300000, secureStarter = null, bwrap = 'bwrap', hostBinaries = {} } = {}) {
  if (![timeoutMs, reviewTimeoutMs].every((n) => Number.isSafeInteger(n) && n > 0)) throw new TypeError('invalid timeout');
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
    const fallback = async (reason) => {
      if (!await targetMatches(request, workspace, timeoutMs)) return release('hold', 'target_mismatch');
      return { state: 'fallback', reason, token };
    };
    if (request.host === 'agy') return fallback('host_fallback');
    const invoke = (args) => command(herdr, args, timeoutMs);
    let status;
    try { status = await invoke(['status', '--json']); }
    catch (error) {
      if (error.code === 'ENOENT') return fallback('herdr_missing');
      return release('hold', 'status_unknown');
    }
    if (status?.server?.running === false || status?.server?.compatible === false || status?.server?.endpoint_compatible === false) return fallback('herdr_unavailable');
    if (status?.server?.running !== true || status?.server?.compatible !== true || status?.server?.endpoint_compatible !== true) return release('hold', 'status_unknown');
    let list;
    try { list = await invoke(['workspace', 'list']); }
    catch { return release('hold', 'workspace_unknown'); }
    const workspaces = list?.result?.workspaces;
    if (!Array.isArray(workspaces) || workspaces.some((item) => typeof item?.workspace_id !== 'string')) return release('hold', 'workspace_unknown');
    if (!workspaces.some((item) => item.workspace_id === request.workspaceId)) return fallback('workspace_unavailable');
    let channel;
    if (!secureStarter) {
      if (process.platform !== 'linux') return fallback('read_only_unavailable');
      let sandbox, host;
      try {
        sandbox = await executable(bwrap);
        host = await executable(hostBinaries[request.host] || request.host);
        const runtime = request.host === 'codex' ? ['--perms', '0700', '--tmpfs', '/dev/shm', '--perms', '0600', '--ro-bind-data', '0', '/dev/shm/probe'] : [];
        await command(sandbox, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--die-with-parent', ...runtime, '--', 'true'], timeoutMs, false);
      } catch { return fallback('read_only_unavailable'); }
      let preparedConfig;
      let codexHome = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
      try {
        if (request.host === 'codex') {
          preparedConfig = codexConfig(codexHome);
          const home = await realpath(codexHome);
          codexHome = home;
          const auth = await lstat(path.join(home, 'auth.json')).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
          if (auth && !auth.isFile()) throw new Error('Unsupported Codex authentication file');
          if (!auth && (home === '/' || workspace === home || workspace.startsWith(`${home}/`) || '/dev/shm'.startsWith(`${home}/`))) throw new Error('Cannot isolate Codex home');
          if (preparedConfig.bindAuth) {
            if (['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_OPENAI_BASE_URL'].some((key) => process.env[key] !== undefined)) throw new Error('Environment-based Codex authentication or endpoint');
            preparedConfig.authVersion = auth && [auth.dev, auth.ino, auth.size, auth.mtimeMs, auth.ctimeMs];
          }
        }
      } catch { return fallback('codex_config_unsupported'); }
      try { channel = await relay(request, workspace, sandbox, host, reviewTimeoutMs, preparedConfig, codexHome); }
      catch { return fallback('relay_unavailable'); }
    }
    if (!await targetMatches(request, workspace, timeoutMs)) {
      await channel?.close();
      return release('hold', 'target_mismatch');
    }
    let created;
    try {
      created = await invoke(['tab', 'create', '--workspace', request.workspaceId, '--cwd', workspace, '--label', `review-${request.runId}`, '--no-focus']);
    } catch { await channel?.close(); return { state: 'hold', reason: 'tab_creation_unknown' }; }
    const tabId = created?.result?.tab?.tab_id;
    const paneId = created?.result?.root_pane?.pane_id;
    if (typeof tabId !== 'string' || !tabId || typeof paneId !== 'string' || !paneId) {
      await channel?.close();
      return { state: 'hold', reason: 'tab_creation_unknown' };
    }
    if (channel) {
      let exited = false;
      try {
        await command(herdr, ['pane', 'run', paneId, channel.command], timeoutMs, false);
        const outcome = await channel.outcome;
        if (!outcome) return { state: 'hold', reason: 'review_incomplete', tabId, paneId };
        exited = true;
        if (!outcome.result) return release('failed', 'review_result_invalid');
        if (!await targetMatches(request, workspace, timeoutMs)) return release('failed', 'target_mismatch');
        const file = await open(request.resultPath, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const current = await file.stat();
          if (!current.isFile() || current.dev !== reserved.dev || current.ino !== reserved.ino || (current.mode & 0o777) !== 0o600 || current.size !== 0) throw new Error('result reservation changed');
          await file.writeFile(JSON.stringify(outcome.result));
        } finally { await file.close(); }
        await writeFile(path.join(claim, 'ready'), '', { flag: 'wx', mode: 0o600 });
        return { state: 'completed', tabId, paneId, resultPath: request.resultPath, token };
      } catch {
        return exited ? release('failed', 'review_result_invalid') : { state: 'hold', reason: 'review_incomplete', tabId, paneId };
      } finally { await channel.close(); }
    }
    let timer;
    try {
      const result = await Promise.race([
        secureStarter({ request, tabId, paneId, invoke }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
      ]);
      if (result?.state === 'started') return { state: 'started', tabId, paneId };
      return { state: 'hold', reason: result?.reason || 'launch_unknown', tabId, paneId };
    } catch { return { state: 'hold', reason: 'launch_unknown', tabId, paneId }; }
    finally { clearTimeout(timer); }
  };
}
