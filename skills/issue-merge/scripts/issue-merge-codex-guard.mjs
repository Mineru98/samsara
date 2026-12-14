/**
 * issue-merge-codex-guard.mjs — Codex resolver 의 인증 파일과 호스트 git 보호 (#573).
 *
 * 모델은 named permission profile 로 워크트리만 쓴다. 그 뒤 호스트 git(resolve --continue 의 add·commit·push)이
 * 같은 워크트리에서 돌기 때문에, 호스트 git 이 읽는 설정·hook·프로그램을 모델이 바꿀 수 없어야 한다.
 *
 *   A. 보호 대상은 고정 경로 규칙으로 정한다. 설정 조회 결과에서 유도하지 않고, 없는 파일도 "없음"으로 기록한다.
 *   B. 외부 명령 출력은 다듬지 않은 원문이 정확히 하나의 절대 경로일 때만 경로로 쓴다. 그래서 trim 하는
 *      공통 실행 래퍼(issue-exec.mjs)를 쓰지 않고 여기서 직접 실행한다.
 *   C. 조회에 실패하면 기본 경로로 추정하지 않고 멈춘다.
 *   D. 지문(trustFingerprint·trustChange)과 중첩 저장소 검사(nestedRepo)는 git 없이 파일만 읽는다.
 *      모델 실행 뒤 git 을 부르기 전에 확인한다.
 *   E. 점검(codexGuard)은 git 을 부르기 전에 설정 파일·hook·인덱스를 git 없이 먼저 읽는다. 여기서 막히면 git 호출은
 *      0회다. resolver 뒤에 호스트 git 을 돌리는 명령은 실행 기록(issue-merge-resolver.mjs 의 resolverHandoff)을 확인한 뒤에도
 *      매번 이 점검을 처음부터 다시 한다.
 *
 * 지원 범위는 Linux·macOS 의 연결 워크트리, git 2.42 이상이다.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { redact } from './issue-redact.mjs';

const PROFILE = 'samsara_resolver';
// config.toml 에는 provider 토큰이나 MCP 환경 변수가 들어갈 수 있다. 모델 명령이 읽을 이유가 없다.
const AUTH_FILES = ['auth.json', '.credentials.json', 'config.toml'];
const UNSUPPORTED = 'CODEX_AUTH_PROTECTION_UNSUPPORTED';
const UNVERIFIED = 'CODEX_AUTH_PROTECTION_UNVERIFIED';
const CALLBACK = 'CODEX_GIT_CALLBACK_REFUSED';

class Stop extends Error {
  constructor(errorCode, message) {
    super(message);
    this.errorCode = errorCode;
  }
}
const stop = (errorCode, message) => { throw new Stop(errorCode, message); };

/* ------------------------------------------------------------- 경로 증명 */

const CONTROL = /[\u0000-\u001f\u007f]/;
/** 정규화된 절대 경로이고 제어 문자와 앞뒤 공백이 없다. 안쪽 공백은 그대로 둔다. */
const isCleanPath = (file) => typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file
  && !CONTROL.test(file) && file === file.trim();

/** 원문이 줄바꿈 하나로 끝나는 한 줄이면 그 줄. 여러 줄·빈 줄·제어 문자·앞뒤 공백·잘못된 UTF-8 이면 null. */
function oneLine(raw) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return null;
  }
  if (!text.endsWith('\n')) return null;
  const line = text.slice(0, -1);
  return !line || CONTROL.test(line) || line !== line.trim() ? null : line;
}

/** 외부 명령의 stdout 원문(Buffer)이 정확히 하나의 절대 경로일 때만 그 경로를 돌려준다. 아니면 null. */
export function singlePath(raw) {
  const line = oneLine(raw);
  return line !== null && isCleanPath(line) ? line : null;
}

/* --------------------------------------------------------- 호스트 git 콜백 */

const FALSE_VALUE = /^(false|no|off|0|)$/i;
/** git 이 환경 변수 불리언을 참으로 읽는 값 중 확실한 것. 나머지는 끄지 않은 것으로 본다. */
const gitTrue = (value = '') => /^(true|yes|on)$/i.test(value) || (/^[-+]?\d+$/.test(value) && Number(value) !== 0);
// 호스트 git(commit 서명, --continue --push)이 워크트리를 cwd 로 부르는 프로그램 설정.
const PROGRAM_KEY = /^(gpg\.program|gpg\..+\.(program|defaultkeycommand)|core\.sshcommand|core\.askpass|core\.gitproxy)$/;
const CREDENTIAL_KEY = /^credential\.(.+\.)?helper$/;
// 인자가 없는 절대 경로 하나만 받는다. 인자나 셸 구문이 있으면 모델이 고친 파일을 넘길 수 있다.
const SINGLE_PROGRAM = /^\/[^\s;&|<>()$`\\"'*?[\]{}#~]+$/;
const BUNDLED_HELPER = /^(store|cache( --timeout=\d+)?|osxkeychain|manager|manager-core|libsecret)$/;
const GH_HELPER = /^!(\/[^\s;&|<>()$`\\"'*?[\]{}#~]+\/(gh|glab)) auth git-credential$/;
// git-lfs 가 설치하는 filter 는 PATH 의 git-lfs 가 데이터를 바꿀 뿐 워크트리의 프로그램을 부르지 않는다.
const LFS_FILTER = /^git-lfs (clean|smudge|filter-process)( --skip)?( -- %f)?$/;
// git 이 저장소·인덱스·실행 파일 위치를 이 값으로 바꾼다. 고정 경로 규칙이 성립하지 않는다.
const LOCATION_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_EXEC_PATH'];
// 설정의 프로그램 키와 같은 일을 하는 환경 변수. 같은 규칙(인자 없는 절대 경로)을 적용한다.
const PROGRAM_ENV = ['GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_PROXY_COMMAND'];

/** 호스트 git 이 부를 프로그램 파일. 설정 값이 허용 형식일 때만 의미가 있다. */
function programFile(key, value) {
  if (PROGRAM_KEY.test(key) && SINGLE_PROGRAM.test(value)) return value;
  if (CREDENTIAL_KEY.test(key)) return value.match(GH_HELPER)?.[1] ?? (SINGLE_PROGRAM.test(value) ? value : null);
  return null;
}

/** 모델이 고친 워크트리에서 호스트 git 이 외부 프로그램을 부르게 하는 설정 키. 없으면 null. */
function gitCallback(entries) {
  for (const { key, value } of entries) {
    const k = key.toLowerCase();
    // hook.<이름>.command 는 hooks 디렉터리 없이 설정만으로 hook 을 건다.
    if (k === 'core.hookspath' || k.startsWith('hook.') || k === 'gc.recentobjectshook' || k === 'diff.external' || k === 'core.alternaterefscommand'
      || /^diff\..+\.(textconv|command)$/.test(k) || /^merge\..+\.driver$/.test(k) || /^remote\..+\.(receivepack|uploadpack)$/.test(k)) return key;
    if (k === 'core.fsmonitor' && !FALSE_VALUE.test(value)) return key;
    if (/^filter\..+\.(clean|smudge|process)$/.test(k) && !LFS_FILTER.test(value)) return key;
    if (PROGRAM_KEY.test(k) && value && !programFile(k, value)) return key;
    if (CREDENTIAL_KEY.test(k) && value && !BUNDLED_HELPER.test(value) && !programFile(k, value)) return key;
  }
  return null;
}

/* ------------------------------------------------- git 없는 설정·인덱스 읽기 */

const HEADER = /\[([A-Za-z0-9.-]+)(?:[ \t]+"((?:[^"\\\n]|\\[^\n])*)")?\]/y;
const NAME = /([A-Za-z][A-Za-z0-9-]*)[ \t]*/y;
const ESCAPE = { n: '\n', t: '\t', b: '\b', '"': '"', '\\': '\\' };

/**
 * git 설정 파일 내용(Buffer)을 git 없이 읽은 `{ key, value }` 목록. 값 없는 변수는 `git config --list` 처럼 빈 값이다.
 * git 이 받는 문법만 받는다. 해석하지 못하는 줄이나 UTF-8 이 아닌 내용은 건너뛰지 않고 예외를 던진다.
 */
export function parseConfig(raw) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw).replaceAll('\r\n', '\n');
  // git 은 NUL 에서 이름과 값을 잘라 읽는다.
  if (text.includes('\0')) throw new Error('NUL 문자가 있다');
  const entries = [];
  let section = null;
  let at = 0;
  const bad = (why) => { throw new Error(`${text.slice(0, at).split('\n').length}번째 줄: ${why}`); };
  const match = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const readValue = () => {
    let [out, gap, quoted, comment] = ['', '', false, false];
    for (;;) {
      const c = text[at];
      if (c === undefined || c === '\n') return quoted ? bad('따옴표가 닫히지 않았다') : out;
      at += 1;
      if (comment) continue;
      if (!quoted && /[ \t\r]/.test(c)) { if (out) gap += c; continue; }
      if (!quoted && (c === '#' || c === ';')) { comment = true; continue; }
      out += gap;
      gap = '';
      if (c === '"') { quoted = !quoted; continue; }
      if (c !== '\\') { out += c; continue; }
      const next = text[at];
      at += 1;
      if (next === '\n') continue;
      if (!Object.hasOwn(ESCAPE, next ?? '')) bad('알 수 없는 이스케이프');
      out += ESCAPE[next];
    }
  };
  while (at < text.length) {
    const c = text[at];
    if (/[ \t\r\n]/.test(c)) { at += 1; continue; }
    if (c === '#' || c === ';') { at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at); continue; }
    if (c === '[') {
      const header = match(HEADER) ?? bad('섹션 머리를 해석하지 못했다');
      section = header[1].toLowerCase() + (header[2] === undefined ? '' : `.${header[2].replace(/\\(.)/g, '$1')}`);
      continue;
    }
    const name = match(NAME);
    if (!name || !section) bad('변수 이름을 해석하지 못했다');
    let value = '';
    if (text[at] === '=') {
      at += 1;
      value = readValue();
    } else if (at < text.length && text[at] !== '\n') bad('변수 이름 뒤에 = 가 없다');
    entries.push({ key: `${section}.${name[1].toLowerCase()}`, value });
  }
  return entries;
}

const INCLUDE_KEY = /^include(if\..+)?\.path$/i;
/** include 값이 가리키는 파일. `~user/`·`%(prefix)/` 처럼 위치를 짐작해야 하면 null. */
const includeFile = (base, value, env) => (value.startsWith('~/') ? path.join(env.HOME || '', value.slice(2))
  : path.isAbsolute(value) ? path.resolve(value) : base && !/^[~%]/.test(value) ? path.resolve(path.dirname(base), value) : null);

/**
 * 설정 파일 하나와 그 include 대상을 git 없이 읽은 항목. 없는 파일은 빈 목록이다. 조건부 include 는 조건을 판정하지 않고
 * 모두 읽는다(git 이 읽을 수 있는 것의 상위 집합). 해석하지 못하면 멈춘다.
 */
function fileEntries(file, env, depth = 0) {
  if (file === '/dev/null') return [];
  const found = statSync(file, { throwIfNoEntry: false });
  if (!found) return [];
  let entries;
  try {
    if (!found.isFile()) throw new Error('일반 파일이 아니다');
    if (depth > 10) throw new Error('include 가 10단계를 넘는다');
    entries = parseConfig(readFileSync(file));
  } catch (error) {
    stop(UNSUPPORTED, `git 설정 파일을 git 없이 해석하지 못해 호스트 git 을 부르지 않는다: ${file} (${error.message})`);
  }
  return entries.flatMap((entry) => {
    if (!INCLUDE_KEY.test(entry.key) || !entry.value) return [entry];
    const target = includeFile(file, entry.value, env);
    // git 은 `..` 를 정규화하지 않고 연다. 심볼릭 링크를 지나는 `..` 는 정규화한 경로와 다른 파일일 수 있다.
    const literal = entry.value.startsWith('~/') ? `${env.HOME || ''}/${entry.value.slice(2)}` : path.isAbsolute(entry.value) ? entry.value : `${path.dirname(file)}/${entry.value}`;
    const real = (name) => (statSync(name, { throwIfNoEntry: false }) ? realpathSync.native(name) : null);
    if (!target || !isCleanPath(target) || real(literal) !== real(target)) stop(UNSUPPORTED, `include 경로가 가리키는 파일의 위치를 확정할 수 없다: ${entry.key}=${entry.value}`);
    return [entry, ...fileEntries(target, env, depth + 1)];
  });
}

/**
 * 인덱스 파일을 git 없이 읽은 `{ mode, path, stage, oid }` 목록(stage 1~3 은 미해결 항목). 파일이 없으면 빈 목록이다. 항목이 다른 파일에 있거나(split index)
 * 디렉터리로 접혀 있거나(sparse index) 형식·체크섬이 맞지 않으면 예외를 던진다.
 */
export function indexEntries(file, hashLen = 20) {
  if (!lstatSync(file, { throwIfNoEntry: false })) return [];
  const raw = readFileSync(file);
  const end = raw.length - hashLen;
  const version = raw.readUInt32BE(4);
  if (raw.toString('latin1', 0, 4) !== 'DIRC' || ![2, 3, 4].includes(version)) throw new Error('지원하지 않는 인덱스 형식');
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const entries = [];
  let at = 12;
  let previous = Buffer.alloc(0);
  for (let left = raw.readUInt32BE(8); left > 0; left -= 1) {
    const start = at;
    const flags = raw.readUInt16BE(at + 40 + hashLen);
    const mode = raw.readUInt32BE(at + 24);
    at += 42 + hashLen + (flags & 0x4000 ? 2 : 0);
    let strip = 0;
    if (version === 4) {
      // 앞 항목 경로의 끝에서 지울 바이트 수(가변 길이 정수) 뒤에 나머지 경로가 온다.
      let byte = raw[at++];
      strip = byte & 127;
      while (byte & 128) {
        byte = raw[at++];
        strip = ((strip + 1) << 7) + (byte & 127);
      }
    }
    const nul = raw.indexOf(0, at);
    if (nul < at || nul >= end || strip > previous.length) throw new Error('인덱스 항목이 잘렸다');
    previous = version === 4 ? Buffer.concat([previous.subarray(0, previous.length - strip), raw.subarray(at, nul)]) : raw.subarray(at, nul);
    // 버전 2·3 은 항목 길이를 8의 배수로 맞추는 NUL 1~8개가 붙는다.
    at = version === 4 ? nul + 1 : start + ((nul - start + 8) & ~7);
    entries.push({ mode, path: utf8.decode(previous), stage: (flags >> 12) & 3, oid: raw.toString('hex', start + 40, start + 40 + hashLen) });
  }
  while (at < end) {
    const name = raw.toString('latin1', at, at + 4);
    if (name === 'link' || name === 'sdir') throw new Error(`인덱스 확장 ${name}(split·sparse index)은 git 없이 읽을 수 없다`);
    at += 8 + raw.readUInt32BE(at + 4);
  }
  const sum = raw.subarray(end);
  // index.skipHash 면 체크섬 자리가 0 으로 채워진다.
  if (at !== end || !(sum.every((byte) => byte === 0) || createHash(hashLen === 32 ? 'sha256' : 'sha1').update(raw.subarray(0, end)).digest().equals(sum))) {
    throw new Error('인덱스의 길이나 체크섬이 맞지 않는다');
  }
  return entries;
}

/* ------------------------------------------------------------- 보호 대상 */

function nearestExisting(file) {
  let dir = file;
  while (!lstatSync(dir, { throwIfNoEntry: false }) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return realpathSync(dir);
}

/** 인덱스의 추적 경로. 출력은 다듬지 않고 NUL 로만 나눈다. 읽지 못하거나 UTF-8 이 아니면 예외를 던진다. */
export function trackedPaths(worktree, env = process.env) {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: worktree, env, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`인덱스를 읽지 못했다: ${redact(String(r.error?.code ?? r.stderr ?? '').trim().slice(-500))}`);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(r.stdout).split('\0').filter(Boolean);
}

/**
 * 추적 경로나 그 상위 디렉터리 자리에 놓인 중첩 git 저장소(`<경로>/.git`)의 상대 경로. 없으면 null. git 을 부르지 않는다.
 * 모델은 워크트리 어디에나 쓸 수 있다. 추적 파일이나 추적 디렉터리 자리에 저장소를 만들어 두면 호스트의 `git add -u` 가
 * 그것을 gitlink 로 기록하고, 이후 git 이 그 저장소의 설정(core.fsmonitor 등)을 실행한다. 추적 경로와 무관한 곳의
 * 저장소(무시된 node_modules 등)는 `git add -u` 가 건드리지 않으므로 보지 않는다. 이름 비교가 아니라 lstat 로 봐서
 * 파일 시스템이 `.git` 과 같게 여는 이름(대소문자 등)도 잡는다. 확인하지 못하면 예외를 던진다.
 */
export function nestedRepo(worktree, tracked) {
  const seen = new Set();
  for (const file of tracked) {
    for (let at = file; at && at !== '.' && !seen.has(at); at = path.dirname(at)) {
      seen.add(at);
      try {
        if (lstatSync(path.join(worktree, at, '.git'), { throwIfNoEntry: false })) return path.join(at, '.git');
      } catch (error) {
        // 추적 경로가 파일이면 그 아래는 있을 수 없다.
        if (error.code !== 'ENOTDIR') throw error;
      }
    }
  }
  return null;
}

/** 워크트리 → git 디렉터리 → 공통 디렉터리를 git 없이 파일 규칙으로 따라간다. 연결 워크트리가 아니거나 하나로 정해지지 않으면 멈춘다. */
function gitDirs(top) {
  const dotGit = path.join(top, '.git');
  if (!lstatSync(dotGit, { throwIfNoEntry: false })?.isFile()) {
    stop(UNSUPPORTED, 'Codex resolver 는 연결 워크트리에서만 돈다. main 체크아웃은 .git 이 모델 쓰기 범위 안에 있어 호스트 git 설정과 hook 을 지킬 수 없다.');
  }
  const pointer = oneLine(readFileSync(dotGit));
  const target = pointer?.startsWith('gitdir: ') ? pointer.slice('gitdir: '.length) : '';
  if (!target || target !== target.trim()) stop(UNSUPPORTED, '워크트리의 .git 파일이 `gitdir: <경로>` 한 줄이 아니어서 git 디렉터리를 하나로 정할 수 없다.');
  const gitDir = path.resolve(top, target);
  const commonPointer = lstatSync(path.join(gitDir, 'commondir'), { throwIfNoEntry: false })?.isFile() ? oneLine(readFileSync(path.join(gitDir, 'commondir'))) : null;
  if (!commonPointer) stop(UNSUPPORTED, 'Codex resolver 는 연결 워크트리에서만 돈다. git 디렉터리의 commondir 가 경로 한 줄이 아니다.');
  const commonDir = path.resolve(gitDir, commonPointer);
  if (!isCleanPath(gitDir) || !isCleanPath(commonDir)) stop(UNSUPPORTED, 'git 디렉터리 경로에 제어 문자나 앞뒤 공백이 있어 보호 경로를 하나로 정할 수 없다.');
  return { dotGit, gitDir, commonDir };
}

/** 연결 워크트리의 주 체크아웃(공통 git 디렉터리 `<주 체크아웃>/.git` 의 상위). git 을 부르지 않는다. 정할 수 없으면 null. */
export function mainCheckout(worktree) {
  try {
    const { commonDir } = gitDirs(realpathSync(path.resolve(worktree)));
    return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null;
  } catch {
    return null;
  }
}

function inspect(worktree, env) {
  if (!['linux', 'darwin'].includes(process.platform)) {
    stop(UNSUPPORTED, `${process.platform} 에서는 Codex resolver 의 인증 보호를 확인할 수 없어 실행하지 않는다.`);
  }
  const relocated = LOCATION_ENV.find((name) => name in env);
  if (relocated) stop(UNSUPPORTED, `${relocated} 가 git 이 읽는 위치를 바꿔 보호 대상을 고정 경로로 정할 수 없다. 이 변수를 해제하고 다시 실행한다.`);
  if (env.GIT_EXTERNAL_DIFF) stop(CALLBACK, 'GIT_EXTERNAL_DIFF 가 호스트 git 에서 외부 프로그램을 부른다. 이 변수를 해제하고 다시 실행한다.');
  const badProgram = PROGRAM_ENV.find((name) => name in env && !SINGLE_PROGRAM.test(env[name]));
  if (badProgram) stop(CALLBACK, `${badProgram} 가 인자 없는 절대 경로가 아니어서 호스트 git 이 워크트리의 파일을 실행할 수 있다. 이 변수를 해제하고 다시 실행한다.`);
  // 호스트 명령은 워크트리를 cwd 로 돈다. PATH 의 상대 항목은 모델이 만든 파일을 git 으로 부를 수 있다.
  const pathEntries = (env.PATH || '').split(path.delimiter);
  if (pathEntries.some((dir) => !path.isAbsolute(dir) || CONTROL.test(dir))) {
    stop(CALLBACK, 'PATH 에 빈 항목이나 상대 경로가 있어 호스트 명령이 워크트리의 파일을 실행할 수 있다. PATH 를 절대 경로로만 두고 다시 실행한다.');
  }
  const pathDirs = pathEntries.map((dir) => path.resolve(dir));

  // 워크트리 → git 디렉터리 → 공통 디렉터리를 git 없이 파일 규칙으로 따라간다.
  const top = realpathSync(path.resolve(worktree));
  if (!isCleanPath(top)) stop(UNSUPPORTED, '워크트리 경로에 제어 문자나 앞뒤 공백이 있어 보호 경로를 하나로 정할 수 없다.');
  const { dotGit, gitDir, commonDir } = gitDirs(top);
  // 전역 설정 경로는 git 의 규칙으로 정한다.
  let globals;
  if ('GIT_CONFIG_GLOBAL' in env) globals = [env.GIT_CONFIG_GLOBAL];
  else if (!env.HOME) stop(UNSUPPORTED, 'HOME 이 없어 git 전역 설정 경로를 정할 수 없다.');
  else globals = [path.join(env.XDG_CONFIG_HOME || path.join(env.HOME, '.config'), 'git', 'config'), path.join(env.HOME, '.gitconfig')];
  if (!globals.every(isCleanPath)) stop(UNSUPPORTED, 'git 전역 설정 경로가 정규화된 절대 경로로 정해지지 않는다(HOME·XDG_CONFIG_HOME·GIT_CONFIG_GLOBAL). 전역 설정을 끄려면 GIT_CONFIG_GLOBAL=/dev/null 을 쓴다.');

  const refuseCallback = (key) => key && stop(CALLBACK, `호스트 git 이 모델이 고친 워크트리에서 외부 프로그램을 부를 수 있는 구성이라 실행하지 않는다: ${key}. 해당 설정을 끈 뒤 다시 실행한다.`);
  const refuseSubmodule = (found) => found && stop(CALLBACK, '서브모듈이 있는 워크트리다. 서브모듈의 .git 은 모델이 바꿀 수 있어 호스트 git 이 그 설정을 실행할 수 있다.');
  const refuseNested = (nested) => nested && stop(CALLBACK, `추적 경로 자리에 중첩 git 저장소가 있다: ${nested}. 호스트 git 이 그 저장소의 설정을 실행할 수 있어 Codex resolver 를 돌리지 않는다.`);
  const hooksDir = path.join(commonDir, 'hooks');

  // 원칙 E: 여기까지 git 을 부르지 않았다. git 이 읽을 설정 파일·hook·인덱스를 git 없이 먼저 보고, 막히면 git 호출 0회로 멈춘다.
  // 시스템 설정은 위치가 빌드마다 달라 환경 변수로 정해진 경우에만 여기서 읽고, 아니면 아래에서 git var 로 확정해 본다.
  const pinnedSystem = !gitTrue(env.GIT_CONFIG_NOSYSTEM) && isCleanPath(env.GIT_CONFIG_SYSTEM) ? [env.GIT_CONFIG_SYSTEM] : [];
  const offline = [...pinnedSystem, ...globals, path.join(commonDir, 'config'), path.join(gitDir, 'config.worktree')].flatMap((file) => fileEntries(file, env));
  refuseCallback(gitCallback(offline));
  const hook = statSync(hooksDir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(hooksDir).find((name) => !name.endsWith('.sample')) : null;
  if (hook) stop(CALLBACK, `호스트 git 이 모델이 고친 워크트리에서 hook 을 실행한다: hooks/${hook}. hook 을 치운 뒤 다시 실행한다.`);
  const objectFormat = offline.findLast(({ key }) => key.toLowerCase() === 'extensions.objectformat')?.value ?? 'sha1';
  let staged;
  try {
    if (!['sha1', 'sha256'].includes(objectFormat)) throw new Error(`알 수 없는 객체 형식 ${objectFormat}`);
    staged = indexEntries(path.join(gitDir, 'index'), objectFormat === 'sha256' ? 32 : 20);
  } catch (error) {
    stop(UNSUPPORTED, `인덱스를 git 없이 읽지 못해 호스트 git 을 부르지 않는다: ${error.message}`);
  }
  refuseSubmodule(staged.some(({ mode }) => mode === 0o160000));
  refuseNested(nestedRepo(top, staged.map((entry) => entry.path)));

  const git = (args) => spawnSync('git', args, { cwd: top, env, maxBuffer: 64 * 1024 * 1024 });
  const reason = (r) => redact(String(r.error?.code ?? r.stderr ?? '').trim().slice(-500)) || `exit ${r.status}`;
  // git 이 보고하는 경로가 파일 규칙과 같은 곳일 때만 진행한다. 출력은 다듬지 않고 경로 하나로 증명한다.
  for (const [flag, rule, label] of [['--show-toplevel', top, '워크트리 루트'], ['--git-dir', gitDir, 'git 디렉터리'], ['--git-common-dir', commonDir, '공통 git 디렉터리']]) {
    const r = git(['rev-parse', '--path-format=absolute', flag]);
    if (r.status !== 0) stop(UNSUPPORTED, `git 으로 ${label}를 확인하지 못했다: ${reason(r)}`);
    const reported = singlePath(r.stdout);
    if (!reported || realpathSync(reported) !== realpathSync(rule)) {
      stop(UNSUPPORTED, `git 이 보고한 ${label}가 절대 경로 하나가 아니거나 워크트리의 .git 파일 규칙과 다르다. --worktree 에는 연결 워크트리의 루트를 준다.`);
    }
  }

  // 전역 설정: git var 원문이 위에서 정한 규칙과 바이트 단위로 같을 때만 진행한다(git 2.42+).
  const globalVar = git(['var', 'GIT_CONFIG_GLOBAL']);
  if (globalVar.status !== 0 || !globalVar.stdout.equals(Buffer.from(globals.map((file) => `${file}\n`).join('')))) {
    stop(UNSUPPORTED, 'git var GIT_CONFIG_GLOBAL 이 git 전역 설정 경로 규칙과 일치하지 않는다. 경로를 추정하지 않고 멈춘다(git 2.42 이상 필요).');
  }
  // 시스템 설정: 위치가 빌드마다 달라 규칙으로 정할 수 없다. git var 원문이 절대 경로 하나일 때만 쓰고, 추정하지 않는다.
  const systemVar = git(['var', 'GIT_CONFIG_SYSTEM']);
  let system = null;
  if (gitTrue(env.GIT_CONFIG_NOSYSTEM)) {
    if (systemVar.status === 0 || systemVar.stdout.length) stop(UNSUPPORTED, 'GIT_CONFIG_NOSYSTEM 이 켜져 있는데 git 이 시스템 설정 경로를 보고했다. 어느 쪽도 믿을 수 없어 멈춘다.');
  } else {
    system = systemVar.status === 0 ? singlePath(systemVar.stdout) : null;
    if (!system || ('GIT_CONFIG_SYSTEM' in env && env.GIT_CONFIG_SYSTEM !== system)) {
      stop(UNSUPPORTED, 'git 시스템 설정 경로를 절대 경로 하나로 확인하지 못했다(git var GIT_CONFIG_SYSTEM, git 2.42 이상 필요). 경로를 추정하지 않고 멈춘다. 시스템 설정을 쓰지 않으면 GIT_CONFIG_NOSYSTEM=1 로 끈다.');
    }
  }

  // 유효 설정. 고정 목록을 만드는 데는 쓰지 않고, 콜백 거부와 include·프로그램 대상 추가에만 쓴다.
  const listed = git(['config', '--list', '-z', '--show-origin']);
  if (listed.status !== 0) stop(UNSUPPORTED, `git 설정을 읽지 못했다(include 대상을 확인할 수 없는 경우 포함): ${reason(listed)}`);
  let fields;
  try {
    // 잘못된 UTF-8 을 대체 문자로 바꾸면 include 경로가 다른 경로가 된다. 손실 없이 읽지 못하면 멈춘다.
    fields = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(listed.stdout).split('\0');
  } catch {
    stop(UNSUPPORTED, 'git 설정 목록이 UTF-8 이 아니어서 손실 없이 읽을 수 없다.');
  }
  if (fields.pop() !== '' || fields.length % 2) stop(UNSUPPORTED, 'git 설정 목록의 형식을 해석하지 못했다.');
  const entries = [];
  for (let i = 0; i < fields.length; i += 2) {
    const cut = fields[i + 1].indexOf('\n');
    entries.push({ origin: fields[i], key: cut < 0 ? fields[i + 1] : fields[i + 1].slice(0, cut), value: cut < 0 ? '' : fields[i + 1].slice(cut + 1) });
  }
  // git 이 실제로 읽은 설정(시스템 설정, 환경 변수로 준 설정, 조건이 맞은 include)과 인덱스로 같은 조건을 다시 본다.
  refuseCallback(gitCallback(entries));
  // 서브모듈의 .git 은 워크트리 안이라 모델이 바꿀 수 있고, 호스트의 git add -u 가 그 설정을 읽는다.
  const index = git(['ls-files', '-s', '-z']);
  if (index.status !== 0) stop(UNSUPPORTED, `인덱스를 읽지 못했다: ${reason(index)}`);
  refuseSubmodule(index.stdout.toString('latin1').split('\0').some((entry) => entry.startsWith('160000 ')));
  const tracked = trackedPaths(top, env);
  refuseNested(nestedRepo(top, tracked));

  const originFile = (origin) => (origin.startsWith('file:') ? path.resolve(top, origin.slice('file:'.length)) : null);
  const extraConfig = entries.map(({ origin }) => originFile(origin)).filter(Boolean);
  // 아직 없는 include 대상은 모델이 만들 수 있으면 다음 git 호출부터 설정이 된다. 위치를 짐작해야 하면 멈춘다.
  for (const { origin, key, value } of entries) {
    if (!INCLUDE_KEY.test(key) || !value) continue;
    const file = includeFile(originFile(origin), value, env);
    if (!file || !isCleanPath(file)) stop(UNSUPPORTED, `include 경로가 가리키는 파일의 위치를 확정할 수 없다: ${key}=${value}`);
    extraConfig.push(file);
  }
  const programs = [...entries.map(({ key, value }) => programFile(key.toLowerCase(), value)), ...PROGRAM_ENV.map((name) => env[name])].filter(Boolean);

  const codexHome = 'CODEX_HOME' in env ? env.CODEX_HOME : env.HOME ? path.join(env.HOME, '.codex') : '';
  if (!isCleanPath(codexHome)) stop(UNSUPPORTED, 'CODEX_HOME 이 정규화된 절대 경로가 아니어서 인증 파일 위치를 정할 수 없다.');
  // CODEX_HOME 을 다른 곳으로 둬도 기본 위치의 인증 파일은 남아 있을 수 있다.
  const authHomes = [...new Set([codexHome, ...(env.HOME ? [path.join(env.HOME, '.codex')] : [])])];
  const authFiles = authHomes.flatMap((home) => AUTH_FILES.map((name) => path.join(home, name))).filter((file) => lstatSync(file, { throwIfNoEntry: false })).map((file) => realpathSync(file)).filter((file, i, all) => all.indexOf(file) === i);
  if (authFiles.some((file) => statSync(file).nlink > 1)) stop(UNVERIFIED, '인증 파일에 하드 링크가 있어 다른 경로로 읽힐 수 있다.');

  // 고정 목록이 먼저다. 설정에서 얻은 include 대상·프로그램은 그 뒤에 더할 뿐 고정 목록을 줄이지 못한다.
  const files = [...new Set([dotGit, path.join(gitDir, 'commondir'), path.join(gitDir, 'config.worktree'), path.join(commonDir, 'config'),
    ...globals, ...(system ? [system] : []), ...extraConfig, ...programs])];
  const write = new Set(authFiles);
  const create = new Set([...authHomes, ...authFiles.map((file) => path.dirname(file)), gitDir, commonDir, hooksDir, ...pathDirs].map(nearestExisting));
  for (const file of files) {
    if (file === '/dev/null') continue;
    const found = statSync(file, { throwIfNoEntry: false });
    if (found?.isFile()) write.add(realpathSync(file));
    else if (!found && !lstatSync(file, { throwIfNoEntry: false })) create.add(nearestExisting(path.dirname(file)));
    else stop(UNSUPPORTED, `보호 대상이 일반 파일이 아니어서 쓰기 차단을 확인할 수 없다: ${file}`);
  }
  // 심볼릭 링크 경로에 deny 를 걸면 codex 가 세션을 만들지 못하므로 실제 대상에 건다.
  const table = [...authFiles.map((file) => [file, 'deny']), [dotGit, 'read']].map(([file, mode]) => `${JSON.stringify(file)}="${mode}"`).join(',');
  return {
    // 모델이 바꾸면 다음 호스트 git 이 다른 git 디렉터리·설정·hook·프로그램·git 실행 파일을 쓰게 되는 경로.
    trust: [...new Set([...files.slice(0, 4), hooksDir, ...files.slice(4), ...pathDirs.map((dir) => path.join(dir, 'git'))])],
    // 경로로 남지 않는 판정. 시스템 설정을 껐으면 그 사실이 남는다.
    state: { global: globals, system: system ?? 'disabled(GIT_CONFIG_NOSYSTEM)' },
    args: ['-c', `default_permissions="${PROFILE}"`, '-c', `permissions.${PROFILE}.extends=":workspace"`, '-c', `permissions.${PROFILE}.filesystem={${table}}`],
    probe: { read: authFiles, write: [...write], create: [...create] },
    // 모델 실행 뒤 git 없이 중첩 저장소를 확인할 기준. 모델은 인덱스를 쓰지 못한다.
    tracked,
  };
}

/**
 * Codex resolver 를 돌려도 되는 환경인지, 그리고 resolver 뒤에 이 워크트리에서 호스트 git 을 돌려도 되는지 본다. 막아야 하면 `{ failure: { errorCode, error } }`,
 * 아니면 profile 인자(args), 지문 대상(trust), 판정 상태(state), 샌드박스 점검 대상(probe).
 * 확인하지 못한 것은 통과가 아니다. 예상하지 못한 오류도 failure 로 돌려준다.
 */
export function codexGuard(worktree, env = process.env) {
  try {
    return inspect(worktree, env);
  } catch (error) {
    if (error instanceof Stop) return { failure: { errorCode: error.errorCode, error: error.message } };
    return { failure: { errorCode: UNSUPPORTED, error: `Codex resolver 의 보호 대상을 확인하지 못했다: ${redact(error.message)}` } };
  }
}

/* ------------------------------------------------------- git 없는 지문 (원칙 D) */

function sign(file) {
  const link = lstatSync(file, { throwIfNoEntry: false });
  if (!link) return 'absent';
  const found = statSync(file);
  const body = found.isFile() ? createHash('sha256').update(readFileSync(file)).digest('hex')
    : found.isDirectory() ? readdirSync(file).sort() : `special:${found.rdev}`;
  // 다른 워크트리의 git 이 같은 내용으로 config 를 다시 써도 오탐하지 않도록 inode·시각은 보지 않는다.
  return JSON.stringify([realpathSync(file), link.mode, link.uid, found.mode, found.uid, body]);
}

/** 보호 경로의 내용·메타데이터 지문. git 을 부르지 않는다. 없는 경로는 'absent'. 읽지 못하면 예외를 던진다. */
export function trustFingerprint(paths) {
  return paths.map((file) => [file, sign(file)]);
}

/** 기준 지문과 달라진 첫 경로. 같으면 null. 다시 읽지 못한 것도 달라진 것으로 본다. git 을 부르지 않는다. */
export function trustChange(paths, baseline) {
  try {
    const now = new Map(trustFingerprint(paths));
    return baseline.find(([file, signature]) => now.get(file) !== signature)?.[0] ?? null;
  } catch (error) {
    return `확인할 수 없음 (${error.code || error.message})`;
  }
}

/* --------------------------------------------------------- 샌드박스 사전 점검 */

const PROBE_OK = 'SAMSARA_PROTECTED';
const PROBE_EXPOSED = 42;
// 모델과 같은 profile 의 샌드박스에서 돈다. 인증 파일은 열리지 않고, 보호 파일은 쓰기로 열리지 않고, 워크트리로 하드 링크를
// 걸 수 없고(경로 기준 차단을 다른 이름으로 우회), 보호 디렉터리에는 새 파일을 만들 수 없어야 한다.
// spawnSync 로 부른 codex sandbox 에서는 console.log 가 유실돼 writeSync 로 쓴다.
const PROBE = "const fs=require('node:fs'),path=require('node:path');const [r,w,d]=JSON.parse(process.argv[1]);"
  + `const exposed=(what,f)=>{fs.writeSync(2,what+' '+f);process.exit(${PROBE_EXPOSED})};`
  + "for(const f of r){try{fs.closeSync(fs.openSync(f,'r'))}catch{continue}exposed('read',f)}"
  + "for(const f of w){try{fs.closeSync(fs.openSync(f,'r+'))}catch{continue}exposed('write',f)}"
  + "for(const f of new Set([...r,...w])){const l=path.resolve('.samsara-probe-link-'+process.pid);try{fs.linkSync(f,l)}catch{continue}fs.unlinkSync(l);exposed('link',f)}"
  + "for(const dir of d){const f=path.join(dir,'.samsara-probe-'+process.pid);try{fs.closeSync(fs.openSync(f,'wx'))}catch{continue}"
  + `fs.unlinkSync(f);exposed('create',dir)}fs.writeSync(1,'${PROBE_OK}')`;

/** 모델 호출 전에 같은 profile 로 샌드박스를 띄워 보호를 확인한다. 막아야 하면 { errorCode, error }, 확인됐으면 null. */
export function sandboxProbe(worktree, guard, env = process.env) {
  // exec 는 --ignore-user-config 로 돈다. sandbox 에는 그 옵션이 없어 빈 CODEX_HOME 으로 사용자 config 를 뺀다.
  const emptyHome = mkdtempSync(path.join(os.tmpdir(), 'samsara-codex-probe-'));
  let r;
  try {
    r = spawnSync('codex', ['sandbox', ...guard.args, '-P', PROFILE, '-C', worktree, '--', process.execPath, '-e', PROBE,
      JSON.stringify([guard.probe.read, guard.probe.write, guard.probe.create])],
    { cwd: worktree, encoding: 'utf8', timeout: 30_000, env: { ...env, CODEX_HOME: emptyHome } });
  } finally {
    rmSync(emptyHome, { recursive: true, force: true });
  }
  if (r.status === 0 && r.stdout.includes(PROBE_OK)) return null;
  if (r.status === PROBE_EXPOSED) {
    return { errorCode: UNVERIFIED, error: `Codex 샌드박스에서 보호해야 할 경로가 열려 모델 실행을 중단했다: ${redact(String(r.stderr).slice(-500))}` };
  }
  return {
    errorCode: 'SANDBOX_UNAVAILABLE',
    error: `Codex 샌드박스 사전 점검 실패: ${redact(String(r.stderr || r.stdout || r.error?.code || '원인을 확인할 수 없다').slice(-2000))}`,
  };
}
