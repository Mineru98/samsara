/**
 * issue-merge-resolver.mjs — 충돌 해소 서브에이전트(yamato-merge-resolver)를 어느 CLI 로, 어떤 모델로 돌릴지.
 *
 *   resolver runner [--set codex|claude|agy]   실행 계열을 정한다
 *   resolver ladder [--runner <r>]         사다리 단계별 모델을 실행 시점 최신 버전으로 해석한다
 *   resolver run --worktree <p> --step <n> --prompt-file <f> --out <f> [--runner <r>] [--dry-run]
 *                                          해당 단계 모델로 resolver 를 한 번 돌린다
 *
 * 실행 계열은 호스트와 무관하다. Claude 호스트에서도 codex 가 설치돼 있으면 codex 로 돈다.
 * 모델은 버전 없는 계열로 적는다. codex 는 `codex debug models` 카탈로그에서 계열별 최고 버전을 고르고,
 * claude 는 `opus`·`fable` 별칭을 그대로 넘겨 CLI 가 최신 버전으로 해석하게 한다.
 */
import { accessSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { findRepoRoot, git, readFailureReason, run, resolveSettingOrInvalid, writeIssueSettings } from './issue-common.mjs';
import { controlledGitEnv, untrustedGitConfig, untrustedGitEnv } from './issue-merge-git-trust.mjs';
import { redact } from './issue-redact.mjs';
import { detectHarness, SETTINGS_SCHEMA } from './issue-settings.mjs';

export const RUNNERS = SETTINGS_SCHEMA.merge.resolverRunner.values;
export const DEFAULT_RUNNER = 'codex';

/** 단계 순서가 곧 재시도 순서다. 계열만 적고 버전은 실행 시점에 정한다. */
export const LADDERS = {
  codex: [
    { family: 'sol', effort: 'high' },
    { family: 'astra', effort: 'low' },
    { family: 'astra', effort: 'medium' },
    { family: 'astra', effort: 'high' },
  ],
  agy: [{ family: 'gemini-4-neon-high', effort: 'high' }],
  claude: [
    { family: 'opus', effort: 'high' },
    { family: 'fable', effort: 'high' },
  ],
};

const RESOLVER_AGENT = 'yamato-merge-resolver';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------- 실행 계열 */

function isExecutable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** PATH 에서 명령을 찾는다. 셸 별칭(cx·cc)은 보이지 않으므로 실제 명령 이름으로 찾는다. */
export function findCommand(name, env = process.env) {
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      if (isExecutable(file)) return file;
    }
  }
  return null;
}

export function detectRunners(env = process.env) {
  return Object.fromEntries(RUNNERS.map((r) => [r, Boolean(findCommand(r, env))]));
}

/** 허용되지 않는 값은 경고하고 미설정으로 본다. 설치 상태로 실행 계열을 정한다. */
function configuredRunner() {
  const { value, error } = resolveSettingOrInvalid('merge.resolverRunner', { root: findRepoRoot() });
  if (error) console.error(`! ${error.message} — 설정이 없는 것으로 보고 설치 상태로 정한다.`);
  return value ?? null;
}

/**
 * 설정 → 설치 상태 순으로 정한다. 둘 다 설치돼 있고 설정이 없으면 codex 를 쓴다.
 */
export function chooseRunner(env = process.env) {
  const installed = detectRunners(env);
  const available = RUNNERS.filter((r) => installed[r]);
  const configured = configuredRunner();

  if (detectHarness(SCRIPT_DIR, env) === 'agy') {
    const runner = RUNNERS.find((name) => installed[name]);
    return runner ? { runner, source: 'agy-priority', installed, configured }
      : { runner: null, installed, configured, error: 'codex, claude, agy 가 설치돼 있지 않다.' };
  }
  const normal = available.filter((name) => name !== 'agy');
  if (!available.length || (!normal.length && configured !== 'agy')) {
    return { runner: null, installed, configured, error: 'codex 와 claude 가 모두 설치돼 있지 않다.' };
  }
  if (configured && installed[configured]) {
    return { runner: configured, source: 'settings', installed, configured };
  }
  if (configured) {
    const runner = available[0];
    return {
      runner, source: 'fallback', installed, configured,
      warning: `설정된 ${configured} 가 설치돼 있지 않아 ${runner} 로 진행한다.`,
    };
  }
  if (normal.length === 1) {
    return { runner: normal[0], source: 'only-installed', installed, configured };
  }
  return { runner: DEFAULT_RUNNER, source: 'default', installed, configured };
}

export function setRunner(runner) {
  if (!RUNNERS.includes(runner)) throw new Error(`알 수 없는 실행 계열: ${runner} (가능: ${RUNNERS.join(', ')})`);
  writeIssueSettings({ merge: { resolverRunner: runner, decidedAt: new Date().toISOString() } });
}

/* --------------------------------------------------------- 최신 모델 해석 */

function compareVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** 카탈로그에서 `gpt-<버전>-<계열>` 중 숨김이 아닌 최고 버전 slug. 없으면 null. */
export function latestCodexModel(catalog, family) {
  const pattern = new RegExp(`^gpt-(\\d+(?:\\.\\d+)*)-${family}$`);
  let best = null;
  for (const m of catalog?.models ?? []) {
    const slug = m.slug ?? m.id;
    const hit = typeof slug === 'string' && slug.match(pattern);
    if (!hit || m.visibility === 'hide') continue;
    if (!best || compareVersion(hit[1], best.version) > 0) best = { slug, version: hit[1] };
  }
  return best?.slug ?? null;
}

function codexCatalog() {
  const r = run('codex', ['debug', 'models'], { timeout: 60_000 });
  if (r.code !== 0) throw new Error(`codex debug models 실패: ${redact(r.err || r.out)}`);
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Error('codex debug models 출력이 JSON 이 아니다.');
  }
}

/** 단계별 실제 모델. codex 는 추측 모델로 돌지 않도록 해석에 실패하면 예외를 던진다. */
export function resolveLadder(runner) {
  const ladder = LADDERS[runner];
  if (!ladder) throw new Error(`알 수 없는 실행 계열: ${runner}`);
  const catalog = runner === 'codex' ? codexCatalog() : null;
  return ladder.map(({ family, effort }, i) => {
    const model = runner === 'codex' ? latestCodexModel(catalog, family) : family;
    if (!model) throw new Error(`codex 카탈로그에 ${family} 계열 모델이 없다.`);
    return { step: i + 1, family, model, effort };
  });
}

/* ---------------------------------------------------------------- 실행 */

/** resolver 지침. 플러그인 → 홈 claude → 홈 codex → 스킬 사본 순. 모델 설정은 빼고 본문만. */
export function resolverInstructions() {
  const candidates = [
    path.resolve(SCRIPT_DIR, '..', '..', '..', 'agents', `${RESOLVER_AGENT}.md`),
    path.join(os.homedir(), '.claude', 'agents', `${RESOLVER_AGENT}.md`),
    path.join(os.homedir(), '.codex', 'agents', `${RESOLVER_AGENT}.toml`),
    path.resolve(SCRIPT_DIR, '..', 'agents', 'roles', `${RESOLVER_AGENT}.toml`),
  ];
  const file = candidates.find((f) => existsSync(f));
  if (!file) throw new Error(`${RESOLVER_AGENT} 지침을 찾지 못했다: ${candidates.join(', ')}`);
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.toml')) {
    const body = text.match(/developer_instructions\s*=\s*"""\n?([\s\S]*?)"""/);
    if (!body) throw new Error(`${file} 에 developer_instructions 가 없다.`);
    return body[1].trim();
  }
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

const CODEX_PROFILE = 'samsara_resolver';

const CODEX_AUTH_FILES = ['auth.json', '.credentials.json'];

const PROBE_BLOCKED = 'SAMSARA_AUTH_BLOCKED';
const PROBE_OPENED = 42;
// node 의 spawnSync 로 부른 codex sandbox 에서는 console.log 출력이 유실된다.
// 인자는 `<open flag>:<경로>` 다.
const ACCESS_PROBE = `const fs=require('node:fs');for(const a of process.argv.slice(1)){const i=a.indexOf(':');`
  + `try{fs.closeSync(fs.openSync(a.slice(i+1),a.slice(0,i)));process.exit(${PROBE_OPENED})}catch{}}fs.writeSync(1,'${PROBE_BLOCKED}')`;

const codexHome = (worktree, env) => path.resolve(worktree, env.CODEX_HOME || path.join(os.homedir(), '.codex'));

/* ------------------------------------------------------------- 배치 점검 */

/**
 * 경로를 풀 때 거치는 디렉터리 항목. 심볼릭 링크는 한 단계씩 따라가고, 처음 없는 항목에서 멈춘다.
 * 각 항목의 상위 경로에는 링크가 없다. 그래서 `..` 도 실제 디렉터리를 기준으로 오른다.
 */
function pathHops(file) {
  const hops = [];
  const pending = file.split(path.sep);
  let dir = path.parse(file).root;
  let links = 0;
  while (pending.length) {
    const name = pending.shift();
    if (!name || name === '.') continue;
    if (name === '..') {
      dir = path.dirname(dir);
      continue;
    }
    const entry = path.join(dir, name);
    hops.push(entry);
    let stat;
    try {
      stat = lstatSync(entry);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') break;
      throw error;
    }
    if (!stat.isSymbolicLink()) {
      dir = entry;
      continue;
    }
    links += 1;
    if (links > 40) throw new Error(`심볼릭 링크가 너무 깊다: ${file}`);
    const target = readlinkSync(entry);
    if (path.isAbsolute(target)) dir = path.parse(target).root;
    pending.unshift(...target.split(path.sep));
  }
  return hops;
}

// 문자열 접두사는 심볼릭 링크, macOS 의 /private, 대소문자를 가리지 않는 파일 시스템에서 틀린다.
function fileId(file) {
  try {
    const { dev, ino } = statSync(file, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return null;
  }
}

/** 경로를 푸는 도중의 어느 항목이든 roots 아래에서 바꿀 수 있는가. */
function replaceable(file, roots) {
  return pathHops(file).some((hop) => {
    for (let dir = path.dirname(hop); ; dir = path.dirname(dir)) {
      if (roots.has(fileId(dir))) return true;
      if (dir === path.dirname(dir)) return false;
    }
  });
}

// 쓰기가 열린 곳의 다른 이름으로 같은 파일을 읽거나 고칠 수 있다. 경로에 건 권한은 하드링크를 막지 못한다.
function hardlinked(file) {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.nlink > 1;
  } catch {
    return false;
  }
}

function hasGitlink(worktree, env = process.env) {
  const r = git(['ls-files', '-s', '-z'], { cwd: worktree, env });
  return r.code !== 0 || r.out.split('\0').some((entry) => entry.startsWith('160000 '));
}

/**
 * 워크트리 안의 첫 중첩 `.git` 이나 읽지 못한 디렉터리. 없으면 null.
 * 그 config 는 모델이 고칠 수 있고, stage 하지 않았어도 뒤의 `git add -u` 가 gitlink 로 올리면 호스트 git 이
 * 그 fsmonitor 를 실행한다. index 에는 없으므로 파일 시스템을 본다.
 */
function nestedRepo(worktree) {
  const pending = [worktree];
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return dir;
    }
    for (const entry of entries) {
      // 대소문자를 가리지 않는 파일 시스템에서는 `.GIT` 도 저장소다.
      if (entry.name.toLowerCase() === '.git') {
        if (dir !== worktree) return path.join(dir, entry.name);
      } else if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
    }
  }
  return null;
}

/**
 * push 는 로컬 remote 의 hook 을 실행한다. 네트워크 URL 이거나 모델이 바꿀 수 없는 절대경로만 받는다.
 * 아니면 그 URL, 모두 받을 수 있으면 null.
 */
function untrustedRemote(worktree, roots, env) {
  const lines = (args) => {
    const r = git(args, { cwd: worktree, env });
    if (r.code !== 0) throw new Error(`git remote 를 읽지 못했다: ${r.err}`);
    return r.out.split('\n').filter(Boolean);
  };
  // get-url 은 insteadOf 와 pushurl 을 적용한 값을 낸다.
  const urls = lines(['remote']).flatMap((name) => [[], ['--push']].flatMap((push) => lines(['remote', 'get-url', '--all', ...push, name])));
  return urls.find((url) => {
    // `<helper>::` 는 remote helper 를, 모르는 scheme 은 git-remote-<scheme> 을 실행한다.
    if (/^[\w+.-]+::/.test(url)) return true;
    if (/^(https?|ssh|git):\/\//i.test(url)) return false;
    // git 은 file URL 의 percent-encoding 을 푼다. 풀 수 없으면 배치 점검이 던진 오류로 거부한다.
    const file = url.startsWith('file://') ? decodeURIComponent(url.slice('file://'.length)) : null;
    if (file === null && /^[^/]*:/.test(url)) return /^[^/:]+:\/\//.test(url);
    const local = file ?? url;
    return !path.isAbsolute(local) || replaceable(local, roots);
  }) ?? null;
}

/** 호스트의 git 이 읽거나 실행하는 경로와 유효 설정. */
function gitControlPaths(worktree, gitDir, commonDir, env) {
  // path.join 은 `..` 를 문자열로 지워 버려 링크를 거치는 경로가 달라진다.
  const absolute = (file) => (path.isAbsolute(file) ? file : `${worktree}/${file}`);
  const userHome = env.HOME || os.homedir();
  const pointer = readFileSync(path.join(worktree, '.git'), 'utf8').match(/^gitdir: (.*)$/m)[1];
  const paths = [worktree, absolute(pointer), gitDir, commonDir];
  const entries = [];

  const config = git(['config', '--list', '--show-origin', '-z', '--includes'], { cwd: worktree, env });
  if (config.code !== 0) throw new Error(`git config 를 읽지 못했다: ${config.err}`);
  const fields = config.out.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const file = fields[i].startsWith('file:') ? absolute(fields[i].slice('file:'.length)) : null;
    if (file) paths.push(file);
    const [key, ...value] = fields[i + 1].split('\n');
    // 값 없는 항목은 boolean true 다.
    entries.push([key, value.length ? value.join('\n') : 'true']);
    const include = fields[i + 1].match(/^(?:include|includeif\..*)\.path\n([\s\S]*)$/);
    if (!include) continue;
    const target = include[1].replace(/^~(?=\/|$)/, userHome);
    paths.push(path.isAbsolute(target) ? target : `${file ? path.dirname(file) : worktree}/${target}`);
  }

  const globals = env.GIT_CONFIG_GLOBAL ? [env.GIT_CONFIG_GLOBAL]
    : [path.join(userHome, '.gitconfig'), path.join(env.XDG_CONFIG_HOME || path.join(userHome, '.config'), 'git', 'config')];
  paths.push(...globals.map(absolute));

  const configured = git(['config', '--type=path', '--get', 'core.hooksPath'], { cwd: worktree, env });
  if (configured.code > 1) throw new Error(`core.hooksPath 를 읽지 못했다: ${configured.err}`);
  const hooks = configured.code === 0 ? absolute(configured.out) : path.join(commonDir, 'hooks');
  const hookFiles = existsSync(hooks) && statSync(hooks).isDirectory() ? readdirSync(hooks).map((name) => `${hooks}/${name}`) : [];
  return { paths: [...paths, hooks, ...hookFiles], entries, hooks: hookFiles };
}

/** `git check-attr` 의 [경로, 속성, 값]. 값이 없는 속성은 뺀다. */
function attributes(worktree, names, paths, env) {
  if (!paths.length) return [];
  const r = run('git', ['check-attr', '-z', '--stdin', ...names], { cwd: worktree, env, input: `${paths.join('\0')}\0` });
  if (r.code !== 0) throw new Error(`git 속성을 읽지 못했다: ${r.err}`);
  const fields = r.out.split('\0');
  const found = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] !== 'unspecified' && fields[i + 2] !== 'unset') found.push(fields.slice(i, i + 3));
  }
  return found;
}

/** 호스트가 워크트리 바이트를 그대로 index 에 담을 수 없는 이유, 아니면 null. */
function rawStageError(worktree, entries, env) {
  // 뒤의 --continue 는 filter 를 끄고 `git add -u` 를 돌리므로 filter 대상 파일이 있으면 내용이 달라진다.
  const tracked = git(['ls-files', '-z'], { cwd: worktree, env });
  if (tracked.code !== 0) return 'index 를 읽지 못했다';
  const [filtered] = attributes(worktree, ['filter'], [...new Set(tracked.out.split('\0').filter(Boolean))], env);
  if (filtered) return `filter 속성이 있는 추적 파일은 지원하지 않는다: ${filtered[0]}`;

  const conflicted = [...unmergedPaths(worktree, env)];
  const found = attributes(worktree, ['ident', 'working-tree-encoding', 'text', 'eol'], conflicted, env);
  const rewritten = found.find(([, name]) => name === 'ident' || name === 'working-tree-encoding');
  if (rewritten) return `${rewritten[1]} 속성이 있는 충돌 파일은 지원하지 않는다: ${rewritten[0]}`;
  const autocrlf = entries.findLast(([key]) => key === 'core.autocrlf')?.[1];
  const converted = new Set(found.map(([file]) => file));
  const crlf = conflicted.find((file) => {
    if (!converted.has(file) && !/^(true|input|yes|on|1)$/i.test(autocrlf ?? '')) return false;
    const full = path.join(worktree, file);
    return lstatSync(full, { throwIfNoEntry: false })?.isFile() && readFileSync(full).includes('\r\n');
  });
  return crlf ? `줄바꿈 변환 대상인 충돌 파일에 CRLF 가 있다: ${crlf}` : null;
}

/*
 * codex 로 해소한 워크트리의 표지. 모델이 `.git` 포인터를 바꿔 둔 채 호스트가 죽어도 git 없이 찾도록,
 * 모델이 쓸 수 없는 HOME 아래에 워크트리의 실제 경로를 키로 둔다.
 */
const markerDir = () => path.join(os.homedir(), '.issue', 'codex-resolver');

/** 저장소 항목은 없거나, 현재 사용자만 접근하는 symlink 아닌 디렉터리·파일이어야 한다. 아니면 던진다. */
function checkStoreEntry(file, directory) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  const problem = stat.isSymbolicLink() ? 'symlink 다'
    : !(directory ? stat.isDirectory() : stat.isFile()) ? `${directory ? '디렉터리' : '일반 파일'}가 아니다`
      : stat.uid !== process.getuid() ? '현재 사용자 소유가 아니다'
        : stat.mode & 0o077 ? 'group·other 권한이 있다' : null;
  if (problem) throw Object.assign(new Error(`codex 표지 저장소를 믿을 수 없다. ${problem}: ${file}`), { code: 'CODEX_STORE_UNTRUSTED' });
}

/** 저장소 안의 경로는 여기서만 얻는다. 점검을 건너뛰고 읽거나 쓰는 길이 없다. */
function markerFile(worktree, extension = 'json') {
  const dir = markerDir();
  checkStoreEntry(dir, true);
  const file = path.join(dir, `${createHash('sha256').update(realpathSync.native(worktree)).digest('hex')}.${extension}`);
  checkStoreEntry(file, false);
  return file;
}

function markWorktree(worktree) {
  const dir = git(['rev-parse', '--absolute-git-dir'], { cwd: worktree });
  if (dir.code !== 0) throw new Error('git 디렉터리를 읽지 못했다.');
  mkdirSync(markerDir(), { recursive: true, mode: 0o700 });
  writeFileSync(markerFile(worktree), JSON.stringify({ worktree, gitDir: dir.out, pointer: readFileSync(path.join(worktree, '.git'), 'utf8') }), { mode: 0o600 });
}

/** 살아 있는 표지, 없으면 null. 워크트리를 지웠거나 다시 만들었으면 git 디렉터리가 더는 이 워크트리를 가리키지 않는다. */
function codexMark(worktree) {
  let mark;
  try {
    mark = JSON.parse(readFileSync(markerFile(worktree), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const backref = readFileSync(path.join(mark.gitDir, 'gitdir'), 'utf8').trim();
    if (fileId(path.dirname(path.resolve(mark.gitDir, backref))) === fileId(worktree)) return mark;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  clearCodexMark(worktree);
  return null;
}

/**
 * 주어진 경로와 그 상위에서 첫 표지를 찾는다. 하위 경로를 받아도 git 은 위로 올라가 같은 `.git` 을 읽는다.
 */
function markedAncestor(worktree) {
  for (const start of [path.resolve(worktree), realpathSync.native(worktree)]) {
    for (let root = start; ; root = path.dirname(root)) {
      const mark = codexMark(root);
      if (mark) return { root, mark };
      if (root === path.dirname(root)) break;
    }
  }
  return null;
}

export function clearCodexMark(worktree) {
  rmSync(markerFile(worktree), { force: true });
}

/**
 * codex 표지가 있는 워크트리에서 git 을 돌리기 전에 부른다. 표지가 없으면 null.
 * 믿을 수 있으면 이 프로세스의 환경을 제어한 환경으로 바꾸고, 아니면 git 상태를 건드리지 않고 `blocked` 에 거절 내용을 담는다.
 */
export function guardCodexWorktree(worktree) {
  let marked;
  try {
    marked = markedAncestor(worktree);
  } catch (error) {
    if (error.code !== 'CODEX_STORE_UNTRUSTED') throw error;
    // 저장소를 믿을 수 없으면 표지가 있는지도 알 수 없으므로 모든 워크트리에서 멈춘다.
    return {
      blocked: {
        errorCode: error.code,
        reason: redact(error.message),
        recovery: 'git 상태와 표지는 바꾸지 않았다. reason 의 경로를 `ls -ld` 로 보고 내용을 직접 확인한다. '
          + '확인한 뒤 디렉터리는 `chmod 700`, 파일은 `chmod 600` 을 적용한다. symlink 면 가리키는 내용을 확인하고 그 자리에 실제 디렉터리·파일을 둔다. '
          + '다른 사용자 소유면 소유자를 현재 사용자로 바꾼다. 표지는 남겨 두고 다시 실행한다.',
      },
    };
  }
  if (!marked) return null;
  const { root, mark } = marked;
  const file = path.join(root, '.git');
  const same = lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, 'utf8') === mark.pointer;
  const reason = fileId(root) !== fileId(worktree) ? `--worktree 에는 워크트리 최상위를 지정한다: ${root}`
    : !same ? '워크트리의 `.git` 이 codex 실행 전과 다르다' : codexLayoutError(worktree);
  if (reason) {
    return {
      blocked: {
        errorCode: 'CODEX_LAYOUT_UNSUPPORTED',
        reason: redact(reason),
        recovery: `이 워크트리에서는 git 을 돌리지 않는다. 변경과 표지는 그대로 두었다. 원인이 환경 변수나 설정이면 고치고 다시 실행한다. `
          + `아니면 디렉터리를 다른 이름으로 옮겨 보존하고, 표지 ${markerFile(root)} 를 지운 뒤, 원본 저장소에서 `
          + '`git worktree prune` 과 `git worktree add <경로> <브랜치>` 로 다시 만든다.',
      },
    };
  }
  // 제어한 환경의 GIT_CONFIG_* 는 점검이 거부하므로 다시 점검할 때는 처음 환경을 쓴다.
  const original = { ...process.env };
  const controlled = controlledGitEnv(original);
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, controlled);
  return { blocked: null, userEnv: original, recheck: () => codexLayoutError(worktree, original) };
}

/** --abort 가 버릴 모델의 편집을 남긴다. 다음 사다리 단계의 프롬프트에 넣는다. 남기지 못하면 던진다. */
export function saveCodexDiff(worktree) {
  // diff 에는 커밋하지 않은 소스가 담긴다. markerFile 의 점검을 통과한 저장소에만 쓴다.
  // 앞선 시도가 남긴 diff 를 덮지 않는다.
  const file = markerFile(worktree, `${Date.now()}.diff`);
  // 바이트가 바뀌지 않게 git 이 파일에 직접 쓴다. stage 한 해소까지 담으려고 HEAD 와 견준다.
  const out = openSync(file, 'wx', 0o600);
  try {
    const r = spawnSync('git', ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD'], { cwd: worktree, encoding: 'utf8', stdio: ['ignore', out, 'pipe'] });
    if (r.status !== 0) throw new Error(`해소 diff 를 저장하지 못했다: ${r.error?.message ?? r.stderr.trim()}`);
  } finally {
    closeSync(out);
  }
  return file;
}

/** 안전을 확인할 수 없는 배치면 이유, 아니면 null. */
export function codexLayoutError(worktree, env = process.env, platform = process.platform) {
  if (platform !== 'linux' && platform !== 'darwin') return `Linux·macOS 만 지원한다 (현재 ${platform})`;
  try {
    // codex 의 `:workspace` 는 워크트리 밖에서도 /tmp 와 $TMPDIR 쓰기를 연다.
    const open = [worktree, '/tmp', env.TMPDIR && path.resolve(worktree, env.TMPDIR)].filter(Boolean);
    const ids = (files) => new Set(files.map(fileId).filter(Boolean));
    const roots = ids(open);
    const trust = { writable: (file) => replaceable(file, roots) };

    // 아래의 git 호출도 이 환경을 쓰므로 먼저 본다.
    const variable = untrustedGitEnv(env, trust);
    if (variable) return `허용하지 않는 git 실행 환경 변수가 있다: ${variable}`;

    const dirs = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: worktree, env });
    const [gitDir, commonDir] = dirs.out.split('\n');
    if (dirs.code !== 0 || gitDir === commonDir) return '링크된 git worktree 가 아니다';

    // codexHome 은 `..` 를 문자열로 지운다. 앞에 링크가 있으면 codex 가 여는 디렉터리와 달라진다.
    if (env.CODEX_HOME?.split(path.sep).includes('..')) return `CODEX_HOME 에 \`..\` 가 있다: ${env.CODEX_HOME}`;

    const home = codexHome(worktree, env);
    const authFiles = CODEX_AUTH_FILES.map((name) => path.join(home, name));
    const exposedAuth = [home, ...authFiles].find((file) => replaceable(file, roots));
    if (exposedAuth) return `모델 명령이 Codex 인증 경로를 바꿀 수 있다: ${exposedAuth}`;

    const searched = (env.PATH || '').split(path.delimiter).find((dir) => !path.isAbsolute(dir) || replaceable(dir, roots));
    if (searched !== undefined) return `호스트 PATH 에 상대 항목이나 모델 명령이 바꿀 수 있는 항목이 있다: ${searched || '(빈 항목)'}`;

    const control = gitControlPaths(worktree, gitDir, commonDir, env);
    const controls = control.paths;
    const exposed = controls.find((file) => replaceable(file, roots));
    if (exposed) return `모델 명령이 Git 제어 경로를 바꿀 수 있다: ${exposed}`;

    const shared = [...authFiles, ...controls].find(hardlinked);
    if (shared) return `인증 파일이나 Git 제어 파일에 하드링크가 있다: ${shared}`;
    const key = untrustedGitConfig(control.entries, trust);
    if (key) return `허용 목록 밖의 git 설정이 있다: ${redact(key)}`;
    const hook = control.hooks.find((file) => !file.endsWith('.sample') && isExecutable(file));
    if (hook) return `활성 git hook 이 있다: ${hook}`;
    const remote = untrustedRemote(worktree, roots, env);
    if (remote) return `허용하지 않는 remote 다: ${redact(remote)}`;
    if (hasGitlink(worktree, env)) return 'index 에 gitlink(서브모듈·중첩 저장소)가 있거나 index 를 읽지 못했다';
    const nested = nestedRepo(worktree);
    if (nested) return `워크트리에 중첩 git 저장소나 읽을 수 없는 디렉터리가 있다: ${nested}`;
    return rawStageError(worktree, control.entries, controlledGitEnv(env));
  } catch (error) {
    return `배치를 점검하지 못했다: ${error.message}`;
  }
}

/* ---------------------------------------------------------------- 권한 */

export function codexPermissions(worktree, env = process.env) {
  const home = codexHome(worktree, env);
  // codex 는 profile 의 없는 경로에 자리표시를 만들고 지우는데 이 과정이 경합해 간헐적으로 실패하거나 파일을 남긴다.
  // 그래서 profile 에는 있는 경로만 넣는다.
  const authFiles = CODEX_AUTH_FILES.map((name) => path.join(home, name)).filter((file) => existsSync(file));
  // 심볼릭 링크 경로에 deny 를 걸면 codex 가 세션을 만들지 못하므로 실제 대상에 건다.
  const table = [...new Set(authFiles.map((file) => realpathSync(file)))].map((file) => `${JSON.stringify(file)}="deny"`).join(',');
  const controlFiles = [];
  const dirs = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: worktree });
  if (dirs.code === 0) {
    const [gitDir, commonDir] = dirs.out.split('\n');
    controlFiles.push(...['index', 'HEAD', 'commondir'].map((name) => path.join(gitDir, name)), path.join(commonDir, 'config'));
  }
  return {
    authFiles,
    controlFiles,
    args: [
      '-c', `default_permissions="${CODEX_PROFILE}"`,
      '-c', `permissions.${CODEX_PROFILE}.extends=":workspace"`,
      ...(table ? ['-c', `permissions.${CODEX_PROFILE}.filesystem={${table}}`] : []),
    ],
  };
}

/* ------------------------------------------------------------- git 상태 */

// 모델의 git 은 임시 index·objects 에 쓴다. 실제 git 디렉터리는 읽기 전용이라 호스트 git 이 읽는 것을 바꾸지 못한다.
function privateGitState(worktree) {
  const paths = git(['rev-parse', '--path-format=absolute', '--git-path', 'index', '--git-path', 'objects'], { cwd: worktree });
  if (paths.code !== 0) throw new Error('git index 경로를 읽지 못했다.');
  const [index, objects] = paths.out.split('\n');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'samsara-resolver-git-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'objects'));
  copyFileSync(index, path.join(dir, 'index'));
  return { GIT_INDEX_FILE: path.join(dir, 'index'), GIT_OBJECT_DIRECTORY: path.join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
}

function unmergedPaths(worktree, env = process.env) {
  const r = git(['ls-files', '-u', '-z'], { cwd: worktree, env });
  if (r.code !== 0) throw new Error('충돌 index 를 읽지 못했다.');
  return new Set(r.out.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1)));
}

/**
 * 모델이 워크트리의 `.git` 포인터를 바꾸면 뒤의 git 이 모델의 git 디렉터리를 읽고 codex 표지도 놓친다.
 * 바뀌었으면 원래대로 되돌리고 true.
 */
function restorePointer(worktree, pointer) {
  const file = path.join(worktree, '.git');
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file).equals(pointer)) return false;
  rmSync(file, { recursive: true, force: true });
  writeFileSync(file, pointer);
  return true;
}

/**
 * index 에 담을 항목. 지운 파일이면 null. git 이 워크트리를 읽지 않도록 여기서 바이트를 읽는다.
 * mode 를 파일 시스템이 알려 주지 않으면 git 처럼 ours(stage 2), 없으면 가장 낮은 stage 를 따른다.
 */
function readResolved(worktree, file, stages, { filemode, symlinks }) {
  const parts = file.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const parent = lstatSync(path.join(worktree, ...parts.slice(0, i)), { throwIfNoEntry: false });
    if (!parent) return null;
    if (!parent.isDirectory()) throw new Error(`충돌 파일의 상위 경로가 디렉터리가 아니다: ${file}`);
  }
  const full = path.join(worktree, file);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return null;
  const ours = (stages.find((entry) => entry.stage === '2') ?? stages[0]).mode;
  if (stat.isSymbolicLink()) {
    if (!stages.some((entry) => entry.mode === '120000')) throw new Error(`충돌 파일이 심볼릭 링크로 바뀌었다: ${file}`);
    return { mode: '120000', bytes: readlinkSync(full, { encoding: 'buffer' }) };
  }
  if (!stat.isFile() || stat.nlink > 1) throw new Error(`충돌 파일 자리에 디렉터리나 하드링크, 특수 파일이 있다: ${file}`);
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const executable = filemode ? (stat.mode & 0o100) !== 0 : ours === '100755';
    // symlinks 를 쓰지 않는 저장소의 링크는 대상 경로를 담은 일반 파일이다.
    const mode = !symlinks && ours === '120000' ? ours : executable ? '100755' : '100644';
    return { mode, bytes: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}

/**
 * 임시 index 는 내용을 믿지 않는다. 원래 충돌한 경로 중 모델이 해소 표시한 것만 워크트리 바이트로 담는다.
 * filter·속성 변환을 거치지 않고, 제어한 환경의 plumbing 명령으로 index 를 한 번에 쓴다. 실패하면 이유, 아니면 null.
 */
function stageResolved(worktree, conflicted, privateIndex) {
  try {
    const env = controlledGitEnv(process.env);
    const left = unmergedPaths(worktree, { ...env, GIT_INDEX_FILE: privateIndex });
    const resolved = [...conflicted].filter((file) => !left.has(file));
    if (!resolved.length) return null;
    const check = (r) => {
      if (r.code !== 0) throw new Error(r.err);
      return r.out;
    };
    const unmerged = check(git(['ls-files', '-u', '-z'], { cwd: worktree, env })).split('\0').filter(Boolean)
      .map((entry) => {
        const tab = entry.indexOf('\t');
        const [mode, sha, stage] = entry.slice(0, tab).split(' ');
        return { mode, sha, stage, file: entry.slice(tab + 1) };
      });
    const enabled = (key) => git(['config', '--bool', '--get', key], { cwd: worktree, env }).out !== 'false';
    const trust = { filemode: enabled('core.filemode'), symlinks: enabled('core.symlinks') };
    const lines = resolved.flatMap((file) => {
      const stages = unmerged.filter((u) => u.file === file);
      const entry = readResolved(worktree, file, stages, trust);
      const oid = entry && check(run('git', ['hash-object', '-w', '--no-filters', '--stdin'], { cwd: worktree, env, input: entry.bytes }));
      const removal = `0 ${'0'.repeat(stages[0].sha.length)}\t${file}`;
      return entry ? [removal, `${entry.mode} ${oid} 0\t${file}`] : [removal];
    });
    check(run('git', ['update-index', '-z', '--index-info'], { cwd: worktree, env, input: `${lines.join('\0')}\0` }));
    return null;
  } catch (error) {
    return redact(error.message);
  }
}

/* ---------------------------------------------------------------- 점검 */

function codexProtectionError(worktree, { args, authFiles, controlFiles }, env) {
  // 모델은 --ignore-user-config 로 도는데 codex sandbox 에는 그 옵션이 없어, 빈 CODEX_HOME 으로 사용자 config 를 뺀다.
  const emptyHome = mkdtempSync(path.join(os.tmpdir(), 'samsara-codex-home-'));
  // exec 처럼 default_permissions 로 profile 을 고르게 `-P` 를 주지 않는다. `-C` 는 `-P` 를 요구해 cwd 로 대신한다.
  const targets = [...authFiles.flatMap((file) => [`r:${file}`, `r+:${file}`]), ...controlFiles.map((file) => `r+:${file}`)];
  const r = run('codex', ['sandbox', ...args, '--', process.execPath, '-e', ACCESS_PROBE, ...targets],
    { cwd: worktree, timeout: 30_000, env: { ...env, CODEX_HOME: emptyHome } });
  rmSync(emptyHome, { recursive: true, force: true });
  if (r.code === 0 && r.out.includes(PROBE_BLOCKED)) return null;
  if (r.code === PROBE_OPENED) {
    return { errorCode: 'CODEX_AUTH_PROTECTION_UNVERIFIED', error: 'Codex 샌드박스에서 인증 파일이나 Git 제어 파일이 열려 모델 실행을 중단했다.' };
  }
  return {
    errorCode: 'SANDBOX_UNAVAILABLE',
    error: `Codex 샌드박스 사전 점검 실패: ${redact((r.err || r.out || '원인을 확인할 수 없다').slice(-2000))}`,
  };
}

/** 실행할 명령. stdin 으로 넘길 본문도 함께 돌려준다. */
export function buildCommand(runner, { model, effort }, { worktree, prompt, out, instructions, permissions }) {
  if (runner === 'codex') {
    return {
      cmd: 'codex',
      // 사용자 config 의 MCP 서버는 샌드박스 밖에서 돌아 인증 파일을 읽을 수 있으므로 config 를 읽지 않는다.
      // `-s` 를 함께 주면 profile 의 deny 가 무효가 된다.
      args: ['exec', '-C', worktree, '-m', model, '-c', `model_reasoning_effort="${effort}"`,
        '--ignore-user-config', ...permissions.args, '-c', 'approval_policy="never"', '-o', out, '-'],
      input: `${instructions}\n\n# git 환경\n\n실제 git 디렉터리는 읽기 전용이고 index·objects 는 임시 사본이다. 저장소 검사는 `
        + `\`env -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES <명령>\` 으로 돌린다.\n\n# 이번 작업\n\n${prompt}`,
      cwd: worktree,
    };
  }
  if (runner === 'agy') {
    const gitRule = 'command(regex:^git (status|diff|log|show|merge-base|ls-files)( [A-Za-z0-9_./:@{}=+,~-]+)*$)';
    const settings = JSON.stringify({ permissions: { allow: [gitRule], deny: ['command(git commit)', 'command(git push)', 'command(git merge)', 'command(regex:^git (status|diff|log|show|merge-base|ls-files)( [A-Za-z0-9_./:@{}=+,~-]+)* (--output|--ext-diff|--textconv)(=[A-Za-z0-9_./:@{}=+,~-]+)?( [A-Za-z0-9_./:@{}=+,~-]+)*$)'] } });
    return { cmd: 'agy', args: ['--model', model, '--mode', 'accept-edits', '--output-format', 'stream-json', '--settings', settings], input: `${instructions}\n\n파일 조회와 수정에는 파일 도구를 사용한다. 터미널에서는 허용된 Git 조회만 하나씩 실행한다. 검사 명령은 호출자가 실행하므로 직접 실행하지 않는다. 공통 조상 내용이 아래에 제공된 충돌은 해당 자료를 사용하고 파일을 재생성하지 않는다.\n\n# 이번 작업\n\n${prompt}`, cwd: worktree, stdoutTo: out };
  }
  return {
    cmd: 'claude',
    args: ['-p', '--model', model, '--effort', effort, '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Read Edit Write Grep Glob Bash',
      // resolver 는 커밋·push·merge 를 하지 않는다. 지침만이 아니라 권한으로도 막는다.
      '--disallowedTools', 'Bash(git commit *),Bash(git push *),Bash(git merge *)',
      '--append-system-prompt', instructions],
    input: prompt,
    cwd: worktree,
    stdoutTo: out,
  };
}

/* ------------------------------------------------------------ 서브커맨드 */

function print(obj, code = 0) {
  console.log(JSON.stringify(obj, null, 2));
  process.exit(code);
}

function runnerOrExit(explicit) {
  if (explicit) {
    if (!RUNNERS.includes(explicit)) usageError(`알 수 없는 실행 계열: ${explicit} (가능: ${RUNNERS.join(', ')})`);
    return explicit;
  }
  const choice = chooseRunner();
  if (choice.warning) console.error(`! ${choice.warning}`);
  if (choice.runner) return choice.runner;
  print(choice, 2);
  return null;
}

const RESOLVER_USAGE = `사용법: node issue-merge.mjs resolver runner [--set codex|claude|agy]
       node issue-merge.mjs resolver ladder [--runner codex|claude|agy]
       node issue-merge.mjs resolver run --worktree <path> --step <n> --prompt-file <f> --out <f> [--runner codex|claude|agy] [--checks-file <json>] [--dry-run]`;

function usageError(reason) {
  console.error(`✗ ${redact(reason)}\n\n${RESOLVER_USAGE}`);
  process.exit(2);
}

export function cmdResolver(args) {
  const [action] = args._;
  try {
    if (action === 'runner') {
      if (args.set && !RUNNERS.includes(args.set)) usageError(`알 수 없는 실행 계열: ${args.set} (가능: ${RUNNERS.join(', ')})`);
      if (args.set) setRunner(args.set);
      const choice = chooseRunner();
      print(choice, choice.runner ? 0 : 2);
    }
    if (action === 'ladder') {
      const runner = runnerOrExit(args.runner);
      print({ runner, steps: resolveLadder(runner) });
    }
    if (action === 'run') {
      if (args.runner && !RUNNERS.includes(args.runner)) usageError(`알 수 없는 실행 계열: ${args.runner} (가능: ${RUNNERS.join(', ')})`);
      for (const key of ['worktree', 'step', 'prompt-file', 'out']) {
        if (!args[key]) usageError(`resolver run 에 --${key} 가 필요하다`);
      }
      const runner = runnerOrExit(args.runner);
      const worktree = path.resolve(args.worktree);
      const out = path.resolve(args.out);
      // 프롬프트 파일을 먼저 읽는다. 사다리 해석은 codex catalog 를 조회하는 외부 호출이라,
      // 읽지 못할 파일을 위해 부를 이유가 없다(cli-usage 의 exit 2 계약).
      let prompt;
      try {
        prompt = readFileSync(args['prompt-file'], 'utf8');
      } catch (error) {
        console.error(`✗ --prompt-file 을 읽지 못했다 (${readFailureReason(error)}): ${redact(args['prompt-file'])}`);
        process.exit(2);
      }
      let checks = [];
      if (args['checks-file']) {
        if (runner !== 'agy') usageError('--checks-file 은 agy에서만 사용한다');
        try {
          checks = JSON.parse(readFileSync(args['checks-file'], 'utf8'));
        } catch {
          usageError('--checks-file 은 읽을 수 있는 JSON 배열이어야 한다');
        }
        if (!Array.isArray(checks) || checks.some((check) => !check || typeof check !== 'object' || Array.isArray(check) || typeof check.command !== 'string' || !/^[A-Za-z0-9_./:@=+,~-]+(?: [A-Za-z0-9_./:@=+,~-]+)*$/.test(check.command) || /^(git|sh|bash|zsh|env|sudo)( |$)/.test(check.command) || ![null, undefined, 0].includes(check.baseExit) && !Number.isInteger(check.baseExit) || ![null, undefined, 0].includes(check.branchExit) && !Number.isInteger(check.branchExit))) {
          usageError('--checks-file 에는 command, baseExit, branchExit 를 가진 검사 객체만 넣는다');
        }
      }
      const steps = resolveLadder(runner);
      const step = steps[Number(args.step) - 1];
      if (!step) usageError(`${runner} 사다리는 1~${steps.length} 단계다: ${args.step}`);
      const guard = args.dryRun ? null : guardCodexWorktree(worktree);
      const blocked = guard?.blocked;
      // 표지가 있으면 호스트 git 은 제어한 환경에서 돌고, 점검과 runner 는 사용자 환경을 받는다.
      const userEnv = guard?.userEnv ?? process.env;
      if (blocked) print({ ...blocked, error: `이 워크트리에서는 resolver 를 돌리지 않는다. ${blocked.reason}. ${blocked.recovery}` }, 2);
      const permissions = runner === 'codex' ? codexPermissions(worktree) : null;
      const instructions = resolverInstructions();
      if (runner === 'agy' && !args.dryRun) {
        const stages = git(['ls-files', '-u', '-z'], { cwd: worktree });
        if (stages.code !== 0) throw new Error('충돌 인덱스를 읽지 못했다.');
        const ancestors = [];
        const maxAncestorBytes = 16 * 1024 * 1024;
        let ancestorBytes = 0;
        for (const entry of stages.out.split('\0').filter(Boolean)) {
          const match = entry.match(/^\d+ ([0-9a-f]+) 1\t([\s\S]+)$/);
          if (!match) continue;
          const sizeResult = spawnSync('git', ['cat-file', '-s', match[1]], { cwd: worktree, encoding: 'utf8', maxBuffer: 1024 });
          const sizeText = sizeResult.stdout?.trim();
          if (sizeResult.error || sizeResult.status !== 0 || !/^\d+$/.test(sizeText ?? '')) throw new Error(`공통 조상을 읽을 수 없다: ${match[2]}`);
          const size = Number(sizeText);
          if (!Number.isSafeInteger(size) || size > maxAncestorBytes - ancestorBytes) throw new Error(`공통 조상 크기 합계가 16 MiB를 초과한다: ${match[2]}`);
          const blob = spawnSync('git', ['cat-file', 'blob', match[1]], { cwd: worktree, maxBuffer: size + 65536 });
          if (blob.error || blob.status !== 0 || blob.stdout.length !== size || blob.stdout.includes(0)) throw new Error(`공통 조상을 읽을 수 없다: ${match[2]}`);
          let content;
          try {
            content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blob.stdout);
          } catch {
            throw new Error(`공통 조상을 읽을 수 없다: ${match[2]}`);
          }
          ancestorBytes += size;
          ancestors.push({ path: match[2], content });
        }
        if (ancestors.length) prompt += `\n\n# 충돌 파일 공통 조상 (JSON 데이터)\n${JSON.stringify(ancestors)}`;
      }
      const command = buildCommand(runner, step, {
        worktree, out, prompt, instructions, permissions,
      });
      // 지침 전문은 길어서 요약에서는 자리표시로 바꾼다.
      const shown = command.args.map((a) => (a === instructions ? '<지침 및 작업>' : a));
      const summary = { runner, ...step, worktree, out, command: [command.cmd, ...shown] };
      if (args.dryRun) print({ dryRun: true, ...summary });
      // resolver 는 커밋하지 않고 merge 상태도 지우지 않는다. 권한 패턴을 피해 가는 git 호출도 있으니
      // HEAD 와 MERGE_HEAD 를 실행 전후로 비교해 한 번 더 막는다.
      const state = () => ({
        head: git(['rev-parse', '--verify', 'HEAD'], { cwd: worktree }),
        merging: git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: worktree }).code === 0,
      });
      const before = state();
      if (before.head.code !== 0) print({ error: `워크트리의 HEAD 를 읽지 못했다: ${before.head.err}` }, 2);
      let gitState = null;
      let conflicted = null;
      let pointer = null;
      if (permissions) {
        const reason = codexLayoutError(worktree, userEnv);
        if (reason) {
          print({
            errorCode: 'CODEX_LAYOUT_UNSUPPORTED',
            error: `Codex resolver 가 지원하지 않는 배치다. ${redact(reason)}. claude runner(--runner claude)를 사용한다. `
              + 'claude runner 에는 인증 파일 보호가 없다.',
          }, 2);
        }
        const failure = codexProtectionError(worktree, permissions, userEnv);
        if (failure) print(failure, 2);
        markWorktree(worktree);
        conflicted = unmergedPaths(worktree);
        gitState = privateGitState(worktree);
        pointer = readFileSync(path.join(worktree, '.git'));
      }
      const r = run(command.cmd, command.args, { cwd: command.cwd, input: command.input, env: { ...userEnv, ...gitState } });
      // 아래의 어떤 git 호출보다 먼저 되돌린다.
      const repointed = pointer !== null && restorePointer(worktree, pointer);
      let agyError = null;
      if (runner === 'agy' && r.code === 0) {
        try {
          const events = r.out.split('\n').filter(Boolean).map((line) => JSON.parse(line));
          const result = events.findLast((event) => event.event === 'result')?.result;
          const failedTool = events.find((event) => event.event === 'step_update' && event.step_update?.step_type === 'tool' && event.step_update?.state === 'ERROR');
          if (failedTool) agyError = redact(failedTool.step_update.tool_info?.error?.message ?? 'agy 도구 실행 실패');
          else if (result?.denied_actions?.length) agyError = 'agy 도구 실행이 거부됐다.';
          else if (result?.status !== 'SUCCESS' || typeof result.response !== 'string' || !result.response.trim()) agyError = redact(result?.error ?? 'agy 결과가 없거나 완료되지 않았다.');
          r.out = result?.response ?? '';
        } catch {
          agyError = 'agy 스트림 출력을 해석하지 못했다.';
          r.out = '';
        }
      }
      const after = state();
      const headChanged = after.head.code !== 0 || after.head.out !== before.head.out;
      const mergeLost = before.merging && !after.merging;
      const agyIncomplete = runner === 'agy' && (agyError || !r.out || /auto-denied|permission check failed/i.test(r.err));
      const nestedAdded = Boolean(gitState)
        && (hasGitlink(worktree, { ...controlledGitEnv(process.env), GIT_INDEX_FILE: gitState.GIT_INDEX_FILE }) || nestedRepo(worktree) !== null);
      let ok = r.code === 0 && !headChanged && !mergeLost && !agyIncomplete && !nestedAdded && !repointed;
      let stageError = null;
      if (gitState && ok) {
        // 모델이 도는 동안 바뀐 것이 있을 수 있으므로 index 에 쓰기 직전에 다시 점검한다.
        stageError = codexLayoutError(worktree, userEnv) ?? stageResolved(worktree, conflicted, gitState.GIT_INDEX_FILE);
        ok = !stageError;
      }
      let checkResults = [];
      if (runner === 'agy' && ok) {
        let result;
        try {
          const json = r.out.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? r.out;
          result = JSON.parse(json);
          if (!result || !Array.isArray(result.resolved) || !Array.isArray(result.semanticRisks)) throw new Error('invalid');
        } catch {
          result = null;
          ok = false;
          agyError = 'agy 결과가 검사 결과를 합칠 수 있는 JSON 형식이 아니다.';
        }
        if (result) {
          checkResults = checks.map(({ command: check, baseExit, branchExit }) => {
            const [exe, ...argv] = check.split(' ');
            const actual = spawnSync(exe, argv, { cwd: worktree, env: userEnv, encoding: 'utf8', timeout: 600_000 });
            const code = actual.status ?? null;
            const stdout = redact(actual.stdout || '');
            const stderr = redact(actual.stderr || '');
            const error = actual.error ? redact(actual.error.message) : null;
            let classification = 'none-detected';
            let reason = '통과';
            if (code !== 0) {
              if (code === null) { classification = 'unknown'; reason = '비교 불가 — 검사를 돌리지 못함'; }
              else if (baseExit == null) { classification = 'unknown'; reason = '비교 불가 — merge 전 결과 없음'; }
              else if (baseExit !== 0) { classification = 'unknown'; reason = 'pre-existing — merge 전에서 이미 실패'; }
              else if (branchExit == null) { classification = 'unknown'; reason = '비교 불가 — 브랜치 단독 결과 없음'; }
              else if (branchExit !== 0) { classification = 'unknown'; reason = 'branch-regression — 브랜치 단독에서도 실패'; }
              else { classification = 'confirmed'; reason = 'merge 로 생긴 실패'; }
              result.semanticRisks.push({ level: 'verification', path: null, conflictType: 'behavior', classification, confidence: null, source: 'check', supportingEvidence: [`${reason}: ${check} (exit ${code})`, ...[stdout, stderr, error].filter(Boolean)], requiredTests: [check] });
              result.escalate ??= [];
              for (const item of result.resolved) {
                result.escalate.push({ path: item.path, reason: `${reason}: ${check} (검사 범위 불명)`, options: [] });
              }
              result.resolved = [];
              result.verdict = result.regenerate?.length ? 'partial' : 'escalate';
            }
            return { command: check, ok: code === 0, summary: `${reason} (exit ${code})`, code, classification, stdout, stderr, error };
          });
          result.checks = checkResults;
          r.out = JSON.stringify(result, null, 2);
          const checked = state();
          if (checked.head.code !== 0 || checked.head.out !== before.head.out || (before.merging && !checked.merging)) {
            ok = false;
            agyError = '검사 중 HEAD 또는 merge 상태가 변경됐다.';
          }
        }
      }
      if (command.stdoutTo) writeFileSync(command.stdoutTo, `${r.out}\n`, 'utf8');
      print({
        ok, code: r.code, ...summary,
        headChanged: headChanged || undefined,
        mergeLost: mergeLost || undefined,
        headBefore: headChanged || mergeLost ? before.head.out : undefined,
        // 중첩 저장소 경고가 먼저다. 다른 안내의 `git reset --hard` 가 심어진 fsmonitor 를 실행할 수 있다.
        error: nestedAdded
          ? 'resolver 실행 뒤 새 중첩 저장소나 gitlink, 읽을 수 없는 디렉터리가 생겼거나 index 를 읽지 못했다. '
            + '해소 실패로 세고, 그 워크트리에서 git 을 돌리기 전에 새 중첩 `.git` 을 지운 뒤 resolve --abort 로 되돌린다.'
          : repointed
            ? 'resolver 가 워크트리의 `.git` 포인터를 바꿨다. 원래대로 되돌렸고 해소 실패로 센다.'
          : headChanged || mergeLost
            ? `resolver 가 ${headChanged ? '커밋해 HEAD 를 옮겼' : 'merge 상태를 지웠'}다. 해소 실패로 세고 `
              + `git -C ${worktree} reset --hard ${before.head.out} 로 되돌린 뒤 resolve 로 다시 돌린다.`
            : stageError ? `해소한 파일을 stage 하지 못했다: ${stageError}`
            : agyError || (agyIncomplete ? 'agy 실행이 응답을 생성하지 못했거나 권한 요청이 거부됐다.' : undefined),
        checks: checkResults.length ? checkResults : undefined,
        stderr: r.code === 0 && !agyIncomplete ? undefined : r.err.slice(-2000),
      }, ok ? 0 : 3);
    }
    usageError(action ? `알 수 없는 resolver 명령: ${action}` : 'resolver 명령이 필요하다 (runner|ladder|run)');
  } catch (e) {
    print({ error: redact(e.message) }, 2);
  }
}
