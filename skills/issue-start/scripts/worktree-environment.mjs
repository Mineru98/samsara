/**
 * worktree-environment.mjs — 워크트리 환경 준비(승인된 setup hook, cache 복사, 포트)와 before 증거 차단.
 *
 * Provider 계약(worktree-provider.mjs)과 분리돼 있다. Provider 는 워크트리를 만들고 지울 뿐이고,
 * Worktrunk 는 언제나 --no-hooks 로 부른다(ADR-002). hook 은 Worktrunk 가 아니라 이 모듈이 SAMSARA 승인 기록으로 실행한다(ADR-011).
 * 기본은 꺼져 있다. git.worktrunk.hooksEnabled 가 hook 실행을, git.worktrunk.autoSetup 이 worktree 직후 자동 실행을 연다.
 *
 * 환경 기록 <worktree>/.issue/<n>/environment.json 이 상태 기계다.
 *   running → completed | failed      setup
 *   completed | failed → torn-down    teardown
 * before 증거는 이 기록이 completed 일 때만 수집한다(beforeEvidenceGate). 기록이 없으면 autoSetup 이 꺼진 저장소에서만 통과한다.
 *
 * 승인 기록 <git-common-dir>/samsara/environment-approvals.json 은 저장소 트리 밖에 있어 커밋·복사로 들어오지 않는다.
 * Worktrunk 의 approvals.toml 은 읽지 않는다. hook 승인은 hook 종류·이름·명령 sha256 이 모두 같아야 유효하다.
 *
 * 신뢰 경계와 근거는 docs/architecture/0.4.0/15-environment-trust-boundary.md.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { isSensitiveName } from './commit-check.mjs';
import {
  git, listWorktrees, mainCheckout, projectSettingsPath, readProjectSettings, resolveSetting, WORKSPACE_DIR,
} from './issue-common.mjs';
import { repoIdentity, withLocks, writeFileAtomic } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';

export const ENVIRONMENT_VERSION = 1;

/**
 * 실측으로 실행 시점을 확인한 Worktrunk hook 만 지원한다(04 매트릭스 hook-control-yes: pre-start 는 생성 중 foreground 로 돈다).
 * post-start 등 나머지는 실측이 없어 실행하지 않고 HOOK_CONFIG_UNSUPPORTED 로 보고한다.
 */
export const SUPPORTED_SETUP_HOOKS = ['pre-start'];
export const DEFAULT_HOOK_TIMEOUT_MS = 10 * 60 * 1000;
/** setTimeout 은 2^31-1ms 를 넘으면 1ms 로 줄인다. 승인 단계에서 하루로 막는다. */
export const MAX_HOOK_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const PROJECT_HOOK_CONFIG = path.join('.config', 'wt.toml');
const HOOK_KEY = /^(?:pre|post)-[a-z]+$/;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/* ------------------------------------------------------------ project hooks */

const BARE_KEY = '[A-Za-z0-9_-]+';
const STRING = String.raw`"(?:[^"\\]|\\.)*"|'[^']*'`;
const KEY_VALUE = new RegExp(`^(${BARE_KEY})\\s*=\\s*(${STRING})\\s*(?:#.*)?$`);
const TABLE = new RegExp(`^\\[(${BARE_KEY})\\]\\s*(?:#.*)?$`);

function tomlString(raw) {
  if (raw.startsWith("'")) return raw.slice(1, -1);
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * .config/wt.toml 에서 hook 선언만 읽는다. `pre-start = "cmd"` 와 `[pre-start]` 아래 `name = "cmd"` 두 형식만 해석한다.
 * hook 자리에서 그 밖의 형식(배열, 여러 줄 문자열, 템플릿)을 만나면 실행하지 않도록 unsupported 로 돌린다.
 */
export function parseProjectHooks(text) {
  const hooks = [];
  const unsupported = [];
  const add = (type, name, raw) => {
    const command = raw === null ? null : tomlString(raw);
    if (command === null) unsupported.push({ type, name, reason: 'unparseable' });
    else if (/\{[{%#]/.test(command)) unsupported.push({ type, name, reason: 'template' });
    else if (!SUPPORTED_SETUP_HOOKS.includes(type)) unsupported.push({ type, name, reason: 'hook-type-unverified' });
    else hooks.push({ type, name, command, commandSha256: sha256(command) });
  };
  let table = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(TABLE);
    if (header) {
      table = header[1];
      continue;
    }
    if (line.startsWith('[')) {
      table = null;
      const name = line.match(/^\[+\s*([^\]\s.]+)/)?.[1];
      if (name && HOOK_KEY.test(name)) unsupported.push({ type: name, name: null, reason: 'unparseable' });
      continue;
    }
    const pair = line.match(KEY_VALUE);
    const lead = line.match(/^["']?([A-Za-z0-9_-]+)/)?.[1] ?? null;
    if (table && HOOK_KEY.test(table)) add(table, pair ? pair[1] : lead, pair ? pair[2] : null);
    else if (!table && lead && HOOK_KEY.test(lead)) add(lead, null, pair ? pair[2] : null);
  }
  return { hooks, unsupported };
}

export function readProjectHooks(worktree) {
  const file = path.join(worktree, PROJECT_HOOK_CONFIG);
  if (!fs.existsSync(file)) return { file, hooks: [], unsupported: [] };
  return { file, ...parseProjectHooks(fs.readFileSync(file, 'utf8')) };
}

export const hookLabel = (hook) => (hook.name ? `${hook.type}:${hook.name}` : hook.type);

/* ---------------------------------------------------------------- approvals */

export function approvalsPath(cwd) {
  return path.join(repoIdentity(cwd), 'samsara', 'environment-approvals.json');
}

/** 승인 기록을 읽는다. 없으면 빈 기록이다. 깨진 파일은 승인이 없는 것으로 넘기지 않고 던진다. */
export function readApprovals(cwd) {
  const file = approvalsPath(cwd);
  if (!fs.existsSync(file)) return { version: ENVIRONMENT_VERSION, hooks: [], cache: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed?.version !== ENVIRONMENT_VERSION || !Array.isArray(parsed.hooks) || !Array.isArray(parsed.cache)) {
    throw new Error(`승인 기록 형식을 알 수 없다: ${file}`);
  }
  return parsed;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function updateApprovals(cwd, apply) {
  return withLocks([{ scope: 'shared-settings' }], () => {
    const approvals = readApprovals(cwd);
    apply(approvals);
    writeJsonAtomic(approvalsPath(cwd), approvals);
    return approvals;
  }, { cwd, operation: 'environment approve', brief: true });
}

/** hook 하나를 지금 명령 그대로 승인한다. 같은 종류·이름의 이전 승인은 바뀐다. */
export function approveHook(cwd, hook, { timeoutMs = DEFAULT_HOOK_TIMEOUT_MS, now = new Date() } = {}) {
  if (!validTimeout(timeoutMs)) {
    throw new Error(`timeout 은 1ms~${MAX_HOOK_TIMEOUT_MS}ms 사이 정수여야 한다: ${timeoutMs}`);
  }
  const record = {
    type: hook.type, name: hook.name, command: hook.command, commandSha256: hook.commandSha256, timeoutMs, approvedAt: now.toISOString(),
  };
  updateApprovals(cwd, (approvals) => {
    approvals.hooks = approvals.hooks.filter((h) => !(h.type === hook.type && h.name === hook.name));
    approvals.hooks.push(record);
  });
  return record;
}

/**
 * 원본 체크아웃(source)에 있고 git 이 무시하는 경로만 승인한다. 추적 파일을 승인하면 이 저장소의 모든 환경 준비가 CACHE_DENIED 로 멈춘다.
 * source 는 cache 를 복사해 올 주 체크아웃이다.
 */
export function approveCache(cwd, relPath, { source = mainCheckout(cwd) ?? cwd, now = new Date() } = {}) {
  const problem = cacheEntryProblem(relPath) ?? sourceEntryProblem(source, normalizeCachePath(relPath));
  if (problem) throw new Error(`cache 경로로 승인할 수 없다(${problem}): ${relPath}`);
  const record = { path: normalizeCachePath(relPath), approvedAt: now.toISOString() };
  updateApprovals(cwd, (approvals) => {
    approvals.cache = approvals.cache.filter((c) => c.path !== record.path);
    approvals.cache.push(record);
  });
  return record;
}

/** 승인한 cache 경로를 지운다. 지금 규칙으로는 승인할 수 없는 경로(예전에 기록된 추적 파일)도 지울 수 있다. 지운 개수를 돌려준다. */
export function revokeCache(cwd, relPath) {
  const target = normalizeCachePath(relPath);
  let removed = 0;
  updateApprovals(cwd, (approvals) => {
    const kept = approvals.cache.filter((c) => c.path !== target);
    removed = approvals.cache.length - kept.length;
    approvals.cache = kept;
  });
  return removed;
}

/** `종류` 또는 `종류:이름` 으로 hook 승인을 지운다. 워크트리의 wt.toml 에 그 hook 이 없어도 지운다. 지운 개수를 돌려준다. */
export function revokeHook(cwd, label) {
  let removed = 0;
  updateApprovals(cwd, (approvals) => {
    const kept = approvals.hooks.filter((h) => hookLabel(h) !== label);
    removed = approvals.hooks.length - kept.length;
    approvals.hooks = kept;
  });
  return removed;
}

const validTimeout = (ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= MAX_HOOK_TIMEOUT_MS;

/** 기록 파일을 손으로 고쳐 timeout 이 범위를 벗어나면 승인으로 보지 않는다. */
const approvalFor = (approvals, hook) => approvals.hooks.find((a) => a.type === hook.type
  && a.name === hook.name && a.commandSha256 === hook.commandSha256 && validTimeout(a.timeoutMs));

/* -------------------------------------------------------------- hook runner */

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

const killGroup = (pgid, signal) => {
  try {
    process.kill(-pgid, signal);
  } catch {
    // 이미 끝난 그룹이다.
  }
};

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 신호를 받고 SIGKILL 한 sh 의 exit 를 기다리는 상한. 넘기면 거두지 못한 채 다시 끝낸다. */
const SIGNAL_REAP_MS = 1_000;

/**
 * 명령 하나를 자기 프로세스 그룹에서 실행하고 그룹이 빌 때까지 기다린다.
 * sh 가 끝나도 그룹에 남은 프로세스(백그라운드로 띄운 서버·watcher)가 있으면 완료가 아니다. 그 그룹만 정리하고 실패로 돌린다.
 * 정리 대상은 이 함수가 띄운 그룹 하나뿐이다.
 */
export async function runHookCommand(command, { cwd, env, timeoutMs, logFile, graceMs = 500 }) {
  if (process.platform === 'win32') {
    return { ok: false, reason: 'platform-unsupported', exitCode: null, durationMs: 0 };
  }
  const started = Date.now();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const chunks = [];
  // 이 프로세스가 신호로 끝나면 hook 그룹이 고아로 남는다. 그룹을 먼저 정리하고 같은 신호로 다시 끝낸다.
  // sh 는 이 프로세스가 거둬야 사라진다. 먼저 끝나면 sh 는 입양한 프로세스가 거둘 때까지 좀비로 남으므로(#373),
  // sh 의 exit 를 받은 뒤에 다시 끝낸다. 그 사이 setup 흐름은 exit 를 기다리고 있어 environment.json 을 쓰지 않는다.
  // environment.json 은 running 으로 남고, pid 가 죽었으므로 gate 는 SETUP_INTERRUPTED 로 막는다.
  // 처리기는 spawn 전에 단다. spawn 이 돌아오면 sh 는 이미 돌고 있어, 뒤에 달면 그 사이 온 신호가 기본 동작으로
  // 이 프로세스만 끝내고 hook 그룹을 남긴다(#373 M02). 처리기는 이 동기 구간이 끝난 뒤에만 돌므로 그때 child 는 정해져 있다.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let child;
  let childExited = false;
  const onSignal = (signal) => {
    for (const name of signals) process.removeListener(name, onSignal);
    killGroup(child.pid, 'SIGKILL');
    const reraise = () => process.kill(process.pid, signal);
    if (childExited) return reraise();
    child.once('exit', reraise);
    setTimeout(reraise, SIGNAL_REAP_MS);
  };
  for (const name of signals) process.on(name, onSignal);
  try {
    child = spawn('sh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    for (const name of signals) process.removeListener(name, onSignal);
    throw error;
  }
  child.stdout.on('data', (d) => chunks.push(d));
  child.stderr.on('data', (d) => chunks.push(d));
  child.once('exit', () => { childExited = true; });
  const exited = new Promise((resolve) => {
    child.on('error', (error) => resolve({ code: null, error }));
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  let timer;
  const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  const first = await Promise.race([exited, timedOut]);

  let reason = null;
  let exitCode = null;
  if (first === 'timeout') {
    reason = 'timeout';
  } else if (first.error) {
    reason = 'spawn-error';
  } else {
    exitCode = first.code;
    const settleBy = Math.min(started + timeoutMs, Date.now() + graceMs);
    while (groupAlive(child.pid) && Date.now() < settleBy) await delay(50);
    if (groupAlive(child.pid)) reason = 'background-process';
    else if (exitCode !== 0) reason = 'exit-code';
  }
  clearTimeout(timer);
  if (reason && child.pid) {
    killGroup(child.pid, 'SIGTERM');
    await delay(200);
    killGroup(child.pid, 'SIGKILL');
  }
  for (const name of signals) process.removeListener(name, onSignal);
  child.stdout.destroy();
  child.stderr.destroy();
  const durationMs = Date.now() - started;
  fs.writeFileSync(logFile, `${redact(Buffer.concat(chunks).toString('utf8'), env)}`
    + `\n[samsara] exit=${exitCode ?? '-'} reason=${reason ?? 'ok'} durationMs=${durationMs}\n`);
  return { ok: reason === null, reason, exitCode, durationMs };
}

/**
 * 워크트리의 지원 hook 을 승인된 것만 순서대로 실행한다. 하나라도 승인이 없으면 아무것도 실행하지 않는다.
 * 결과의 errorCode 는 HOOK_NOT_APPROVED | HOOK_CONFIG_UNSUPPORTED | HOOK_FAILED | null.
 */
export async function runApprovedHooks({ worktree, issue, env = process.env, approvals, extraEnv = {} }) {
  const { hooks, unsupported } = readProjectHooks(worktree);
  const reported = unsupported.map((u) => ({ type: u.type, name: u.name, outcome: 'unsupported', reason: u.reason }));
  // 실측하지 않은 종류(post-start 등)는 실행하지 않고 보고만 한다. 지원 종류인데 해석하지 못하면 setup 을 그대로 재현할 수 없어 멈춘다.
  if (unsupported.some((u) => SUPPORTED_SETUP_HOOKS.includes(u.type))) return { errorCode: 'HOOK_CONFIG_UNSUPPORTED', hooks: reported };
  const missing = hooks.filter((hook) => !approvalFor(approvals, hook));
  if (missing.length > 0) {
    return {
      errorCode: 'HOOK_NOT_APPROVED',
      hooks: [...hooks.map((hook) => ({
        type: hook.type, name: hook.name, commandSha256: hook.commandSha256, outcome: missing.includes(hook) ? 'not-approved' : 'skipped',
      })), ...reported],
    };
  }
  const hookEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('WORKTRUNK_')));
  Object.assign(hookEnv, { SAMSARA_ISSUE: String(issue), SAMSARA_ENV_ID: `issue-${issue}`, SAMSARA_WORKTREE: worktree, ...extraEnv });
  const out = [];
  for (const hook of hooks) {
    const { timeoutMs } = approvalFor(approvals, hook);
    const logFile = path.join(worktree, WORKSPACE_DIR, String(issue), 'environment', `${hookLabel(hook).replace(/[^A-Za-z0-9_-]/g, '_')}.log`);
    const run = await runHookCommand(hook.command, { cwd: worktree, env: hookEnv, timeoutMs, logFile });
    out.push({
      type: hook.type, name: hook.name, commandSha256: hook.commandSha256, outcome: run.ok ? 'ran' : 'failed',
      reason: run.reason, exitCode: run.exitCode, durationMs: run.durationMs, log: path.relative(worktree, logFile),
    });
    if (!run.ok) return { errorCode: 'HOOK_FAILED', hooks: [...out, ...reported] };
  }
  return { errorCode: null, hooks: [...out, ...reported] };
}

/* -------------------------------------------------------------- cache copy */

const DENY_NAMES = new Set([WORKSPACE_DIR, '.git', '.claude', '.codex', '.omc']);
const CACHE_ONLY = [/^id_(?:rsa|dsa|ecdsa|ed25519)/, /^\.env\./];

/**
 * 복사하지 않는 이름. 이슈 메타데이터·증거·복구 데이터(.issue), 에이전트 세션, commit-check 가 민감으로 보는 인증 상태·키.
 * `id_rsa*`·`.env.*` 전체는 소스 파일·템플릿 이름과 겹쳐 commit-check 는 좁게 보고, cache 는 넓게 막는다.
 * cache 는 경로의 모든 조각에 이 규칙을 쓰고(`src/credentials/`), commit-check 는 파일 이름과 인증 디렉터리(`.aws/` 등)에만 쓴다.
 */
export const isDeniedName = (name) => DENY_NAMES.has(name) || CACHE_ONLY.some((re) => re.test(name)) || isSensitiveName(name);

const normalizeCachePath = (relPath) => path.posix.normalize(String(relPath).replace(/\\/g, '/')).replace(/\/+$/, '');

export function cacheEntryProblem(relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '') return 'empty';
  const normal = normalizeCachePath(relPath);
  if (path.posix.isAbsolute(normal) || path.win32.isAbsolute(relPath)) return 'absolute';
  if (normal === '.' || normal.split('/').includes('..')) return 'outside';
  if (normal.split('/').some(isDeniedName)) return 'denied';
  return null;
}

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
};

/**
 * 승인된 cache 경로 하나를 원본 체크아웃에서 워크트리로 복사한다. 대상이 이미 있으면 건드리지 않는다.
 * 원본은 git 이 무시하는 경로여야 한다(추적 파일을 복사하면 소스 트리가 바뀐다).
 * 금지 이름은 어느 깊이에서든 빼고, 복사 대상 밖을 가리키는 링크는 옮기지 않는다(파일 수정이 공유되지 않게).
 * 가능하면 copy-on-write 로 복제하고, 안 되는 파일시스템에서는 일반 복사로 바뀐다. 실제 바이트 수를 돌려준다.
 */
export function copyCacheEntry({ source, worktree, relPath }) {
  const problem = cacheEntryProblem(relPath);
  const entry = normalizeCachePath(relPath);
  if (problem) return { path: entry, outcome: 'denied', reason: problem };
  const from = path.join(source, entry);
  const to = path.join(worktree, entry);
  const sourceProblem = sourceEntryProblem(source, entry);
  if (sourceProblem === 'missing') return { path: entry, outcome: 'missing' };
  if (sourceProblem) return { path: entry, outcome: 'denied', reason: sourceProblem };
  if (fs.lstatSync(to, { throwIfNoEntry: false })) return { path: entry, outcome: 'skipped-exists' };
  if (!targetInside(worktree, to)) return { path: entry, outcome: 'denied', reason: 'target-outside' };

  const stats = { files: 0, bytes: 0, denied: 0, linksSkipped: 0 };
  const copy = (src, dst, top) => {
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink()) {
      const target = fs.readlinkSync(src);
      if (path.isAbsolute(target) || !inside(top, path.resolve(path.dirname(src), target))) {
        stats.linksSkipped += 1;
        return;
      }
      fs.symlinkSync(target, dst);
      stats.files += 1;
    } else if (st.isDirectory()) {
      fs.mkdirSync(dst);
      for (const name of fs.readdirSync(src)) {
        if (isDeniedName(name)) stats.denied += 1;
        else copy(path.join(src, name), path.join(dst, name), top);
      }
    } else if (st.isFile()) {
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      stats.files += 1;
      stats.bytes += st.size;
    }
  };
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    copy(from, to, from);
  } catch (error) {
    // to 는 복사 전에 없었으므로 이 호출이 만든 것이다. 반쯤 복사된 채 남기면 다음 실행이 skipped-exists 로 넘긴다.
    fs.rmSync(to, { recursive: true, force: true });
    return { path: entry, outcome: 'failed', reason: error.code ?? error.message };
  }
  return { path: entry, outcome: 'copied', ...stats };
}

/** 원본 체크아웃에서 entry 를 복사해도 되는지: 없음(missing), 추적 파일이거나 무시 대상이 아님, 원본 밖을 가리킴. 되면 null. */
function sourceEntryProblem(source, entry) {
  const from = path.join(source, entry);
  if (!fs.existsSync(from)) return 'missing';
  const probe = fs.lstatSync(from).isDirectory() ? `${entry}/` : entry;
  if (git(['check-ignore', '-q', '--', probe], { cwd: source }).code !== 0) return 'tracked-or-not-ignored';
  if (!inside(fs.realpathSync(source), fs.realpathSync(from))) return 'outside';
  return null;
}

/** target 의 가장 가까운 기존 조상을 실제 경로로 풀어 워크트리 안인지 본다. 워크트리 안의 링크가 밖을 가리키면 false. */
function targetInside(worktree, target) {
  let existing = target;
  while (!fs.lstatSync(existing, { throwIfNoEntry: false }) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  return inside(fs.realpathSync(worktree), fs.realpathSync(existing));
}

/* -------------------------------------------------------------------- ports */

const PORT_BASE = 20000;
const PORT_SPAN = 10000;

const portFree = (port) => new Promise((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
});

/** 같은 저장소의 다른 워크트리 환경 기록이 쥔 포트. 정리된 기록은 뺀다. */
function portsHeldByOtherWorktrees(worktree) {
  const held = new Set();
  const self = path.resolve(worktree);
  for (const { path: other } of listWorktrees(worktree)) {
    if (path.resolve(other) === self) continue;
    const dir = path.join(other, WORKSPACE_DIR);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(dir, name, 'environment.json'), 'utf8'));
        if (record.status !== 'torn-down' && Number.isInteger(record.resources?.port)) held.add(record.resources.port);
      } catch {
        // 기록이 없거나 읽을 수 없는 폴더다.
      }
    }
  }
  return held;
}

/**
 * 이슈 번호로 시작 위치를 정하되 해시가 충돌하지 않는다고 가정하지 않는다.
 * 다른 워크트리가 기록한 포트를 건너뛰고, 실제로 bind 해 비어 있는지 확인한 포트를 돌려준다.
 */
export async function allocatePort({ worktree, issue, attempts = 64 }) {
  const held = portsHeldByOtherWorktrees(worktree);
  const start = Number.parseInt(sha256(`${repoIdentity(worktree)}#${issue}`).slice(0, 8), 16) % PORT_SPAN;
  for (let i = 0; i < attempts; i += 1) {
    const port = PORT_BASE + ((start + i) % PORT_SPAN);
    if (!held.has(port) && await portFree(port)) return port;
  }
  return null;
}

/* ------------------------------------------------------------ setup record */

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

export const environmentPath = (worktree, issue) => path.join(worktree, WORKSPACE_DIR, String(issue), 'environment.json');

export function readEnvironment(worktree, issue) {
  const file = environmentPath(worktree, issue);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * 소스 트리 상태. 무시되는 파일(cache)은 들어가지 않는다.
 * .issue/ 는 .gitignore 블록이 워크트리 커밋에 아직 없을 수 있어 경로로 뺀다.
 */
export function sourceTreeState(worktree) {
  const head = git(['rev-parse', 'HEAD'], { cwd: worktree });
  const status = git(['status', '--porcelain=v1', '--untracked-files=all', '--', '.', `:(exclude)${WORKSPACE_DIR}`], { cwd: worktree });
  if (head.code !== 0 || status.code !== 0) return null;
  return { head: head.out, status: status.out };
}

let warnedIgnoredRepoKeys = false;

/**
 * 두 키의 true 는 사용자 설정에서만 받는다(policy.userOnly). 저장소 설정에만 켜 둔 저장소가 조용히 꺼지지 않게 프로세스마다 한 번 알린다.
 * 사용자 설정이 그 키를 직접 정했으면 사용자의 뜻이므로 알리지 않는다.
 */
export function environmentSettings(root) {
  const settings = {
    hooksEnabled: resolveSetting('git.worktrunk.hooksEnabled', { root }).value === true,
    autoSetup: resolveSetting('git.worktrunk.autoSetup', { root }).value === true,
  };
  if (!warnedIgnoredRepoKeys) {
    const repo = readProjectSettings(root).git?.worktrunk;
    const ignored = Object.keys(settings).filter((key) => repo?.[key] === true
      && resolveSetting(`git.worktrunk.${key}`, { root }).source === 'default');
    if (ignored.length) {
      warnedIgnoredRepoKeys = true;
      console.error(`! ${projectSettingsPath(root)} 의 ${ignored.map((key) => `git.worktrunk.${key}`).join(', ')} = true 는 반영하지 않는다. `
        + '저장소 설정은 커밋으로 들어오므로 이 키는 사용자 설정(~/.issue/settings.json)에서만 켠다.');
    }
  }
  return settings;
}

/**
 * 15.4 의 순서대로 환경을 준비한다: 무결성 기준 → cache 복사 → 포트 → 승인 hook → 그룹 종료 확인 → 무결성 재확인.
 * 이미 completed 면 다시 하지 않는다. 실패하면 기록이 failed 로 남고 before 증거·커밋이 막힌다.
 * source 는 cache 를 가져올 원본 체크아웃이다.
 */
export async function setupEnvironment({ worktree, issue, source, settings, env = process.env, now = () => new Date() }) {
  const existing = readEnvironment(worktree, issue);
  if (existing?.status === 'completed') return existing;
  if (existing?.status === 'running' && existing.pid !== process.pid && pidAlive(existing.pid)) {
    throw new Error(`환경 준비가 이미 실행 중이다(pid ${existing.pid}). 끝난 뒤 다시 확인한다.`);
  }
  // 앞선 준비가 끝나지 못하고(failed·멈춘 running) 남긴 cache 는 이번에 skipped-exists 로 보여도 이 이슈 소유다. teardown 이 지울 수 있게 기록을 잇는다.
  // torn-down 뒤의 같은 경로는 사용자가 다시 만든 것일 수 있으므로 잇지 않는다.
  const unfinished = existing?.status === 'failed' || existing?.status === 'running';
  const ownedBefore = new Map((unfinished ? existing.cache ?? [] : []).filter((c) => c.outcome === 'copied').map((c) => [c.path, c]));
  const file = environmentPath(worktree, issue);
  const record = {
    version: ENVIRONMENT_VERSION, issue, status: 'running', errorCode: null, pid: process.pid,
    startedAt: now().toISOString(), finishedAt: null, settings, hooks: [], cache: [], resources: { port: null }, integrity: null,
  };
  const finish = (errorCode, extra = {}) => {
    Object.assign(record, extra, { status: errorCode ? 'failed' : 'completed', errorCode, finishedAt: now().toISOString() });
    writeJsonAtomic(file, record);
    return record;
  };
  writeJsonAtomic(file, record);
  try {
    return await prepare();
  } catch (error) {
    return finish('SETUP_ERROR', { errorSummary: redact(error.message, env) });
  }

  async function prepare() {
    const before = sourceTreeState(worktree);
    if (!before || before.status !== '') return finish('SOURCE_TREE_CHANGED', { integrity: { before, after: null } });

    const approvals = readApprovals(worktree);
    // 하나씩 기록에 쌓는다. 도중에 예외가 나도 이미 복사한 경로가 SETUP_ERROR 기록에 남아 teardown 이 지울 수 있다.
    for (const { path: relPath } of approvals.cache) {
      const result = copyCacheEntry({ source, worktree, relPath });
      record.cache.push(result.outcome === 'skipped-exists' && ownedBefore.has(result.path) ? ownedBefore.get(result.path) : result);
    }
    if (record.cache.some((c) => c.outcome === 'denied')) return finish('CACHE_DENIED');
    if (record.cache.some((c) => c.outcome === 'failed')) return finish('CACHE_FAILED');

    if (settings.hooksEnabled) {
      record.resources.port = await allocatePort({ worktree, issue });
      const extraEnv = record.resources.port ? { SAMSARA_ENV_PORT: String(record.resources.port) } : {};
      writeJsonAtomic(file, record);
      const run = await runApprovedHooks({ worktree, issue, env, approvals, extraEnv });
      record.hooks = run.hooks;
      if (run.errorCode) return finish(run.errorCode);
    }

    const after = sourceTreeState(worktree);
    const intact = after && after.head === before.head && after.status === before.status;
    return finish(intact ? null : 'SOURCE_TREE_CHANGED', { integrity: { before, after } });
  }
}

/**
 * 이 이슈의 환경 기록이 소유한 것만 되돌린다: 이 setup 이 복사한 cache 와 기록한 포트.
 * hook 프로세스는 setup 이 끝날 때 그룹째 정리했으므로 남아 있지 않다.
 */
export function teardownEnvironment({ worktree, issue, now = () => new Date() }) {
  const record = readEnvironment(worktree, issue);
  if (!record || record.status === 'torn-down') return record;
  if (record.status === 'running') throw new Error(`환경 준비가 아직 실행 중이다(pid ${record.pid}). 끝난 뒤 정리한다.`);
  const removed = [];
  for (const entry of record.cache) {
    if (entry.outcome !== 'copied') continue;
    const target = path.join(worktree, entry.path);
    // 기록 파일은 무시 대상이라 손으로 바뀔 수 있다. 승인 규칙과 워크트리 경계를 다시 확인한 경로만 지운다.
    if (cacheEntryProblem(entry.path) || !targetInside(worktree, path.dirname(target))) continue;
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(entry.path);
  }
  const next = {
    ...record, status: 'torn-down', resources: { port: null }, tornDownAt: now().toISOString(), removed,
  };
  writeJsonAtomic(environmentPath(worktree, issue), next);
  return next;
}

/**
 * before 증거를 지금 수집해도 되는지. 환경 기록이 completed 여야 한다.
 * 기록이 없으면 autoSetup 이 꺼진 저장소(기본값)에서만 통과한다. 그래서 기능을 끈 저장소의 흐름은 바뀌지 않는다.
 */
export function beforeEvidenceGate({ worktree, issue, root = worktree }) {
  const record = readEnvironment(worktree, issue);
  if (!record) {
    return environmentSettings(root).autoSetup
      ? { ok: false, code: 'SETUP_NOT_RUN', detail: 'git.worktrunk.autoSetup 이 켜져 있는데 환경 준비 기록이 없다' }
      : { ok: true, code: null, detail: 'environment setup disabled' };
  }
  if (record.status === 'completed') return { ok: true, code: null, detail: 'environment setup completed' };
  if (record.status === 'running') {
    return pidAlive(record.pid)
      ? { ok: false, code: 'SETUP_RUNNING', detail: `환경 준비가 실행 중이다(pid ${record.pid})` }
      : { ok: false, code: 'SETUP_INTERRUPTED', detail: `환경 준비가 끝나지 않고 멈췄다(pid ${record.pid})` };
  }
  if (record.status === 'torn-down') return { ok: false, code: 'SETUP_TORN_DOWN', detail: '환경이 이미 정리됐다' };
  return { ok: false, code: record.errorCode ?? 'HOOK_FAILED', detail: `환경 준비가 실패했다(${record.errorCode})` };
}

/** before 증거 경로(.issue/<n>/evidence/before/...)면 이슈 번호를, 아니면 null 을 돌려준다. */
export function beforeEvidenceIssue(file) {
  const parts = path.resolve(file).split(path.sep);
  for (let i = parts.length - 4; i >= 0; i -= 1) {
    if (parts[i] === WORKSPACE_DIR && /^\d+$/.test(parts[i + 1]) && parts[i + 2] === 'evidence' && parts[i + 3] === 'before') {
      return { issue: Number(parts[i + 1]), worktree: parts.slice(0, i).join(path.sep) || path.sep };
    }
  }
  return null;
}
