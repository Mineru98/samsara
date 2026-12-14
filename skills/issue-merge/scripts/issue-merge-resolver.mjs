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
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { findRepoRoot, git, readFailureReason, run, resolveSettingOrInvalid, writeIssueSettings } from './issue-common.mjs';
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

/* ------------------------------------------------------ Codex 인증 보호 (#573) */

const CODEX_PROFILE = 'samsara_resolver';
const CODEX_AUTH_FILES = ['auth.json', '.credentials.json'];
const PROBE_OK = 'SAMSARA_PROTECTED';
const PROBE_EXPOSED = 42;
// 모델과 같은 profile 의 샌드박스에서 돈다. 인증 파일은 열리지 않고, 보호 파일은 쓰기로 열리지 않고,
// 보호 디렉터리에는 새 파일을 만들 수 없어야 한다. node 의 spawnSync 로 부른 codex sandbox 에서는
// console.log 출력이 유실돼 fs.writeSync 로 쓴다.
const AUTH_PROBE = "const fs=require('node:fs'),path=require('node:path');const [r,w,d]=JSON.parse(process.argv[1]);"
  + `const exposed=(what,f)=>{fs.writeSync(2,what+' '+f);process.exit(${PROBE_EXPOSED})};`
  + "for(const f of r){try{fs.closeSync(fs.openSync(f,'r'))}catch{continue}exposed('read',f)}"
  + "for(const f of w){try{fs.closeSync(fs.openSync(f,'r+'))}catch{continue}exposed('write',f)}"
  + "for(const dir of d){const f=path.join(dir,'.samsara-probe-'+process.pid);try{fs.closeSync(fs.openSync(f,'wx'))}catch{continue}"
  + `fs.unlinkSync(f);exposed('create',dir)}fs.writeSync(1,'${PROBE_OK}')`;

const FALSE_VALUE = /^(false|no|off|0|)$/i;
/** git 이 환경 변수 불리언을 참으로 읽는 값 중 확실한 것(true·yes·on·0 이 아닌 십진 정수). 나머지는 거짓으로 보고 막는다. */
const gitTrue = (value = '') => /^(true|yes|on)$/i.test(value) || /^[-+]?\d+$/.test(value) && Number(value) !== 0;
// 호스트 git(commit 서명, --continue --push)이 워크트리를 cwd 로 부르는 프로그램 설정.
const PROGRAM_KEY = /^(gpg\.program|gpg\..+\.(program|defaultkeycommand)|core\.sshcommand|core\.askpass)$/;
const CREDENTIAL_KEY = /^credential\.(.+\.)?helper$/;
// 인자가 없는 절대 경로 하나만 받는다. 인자나 셸 구문이 있으면 모델이 고친 파일을 넘길 수 있다.
const SINGLE_PROGRAM = /^\/[^\s;&|<>()$`\\"'*?[\]{}#]+$/;
const BUNDLED_HELPER = /^(store|cache( --timeout=\d+)?|osxkeychain|manager|manager-core|libsecret)$/;
const GH_HELPER = /^!(\/[^\s;&|<>()$`\\"'*?[\]{}#]+\/(gh|glab)) auth git-credential$/;

/** 호스트 git 이 부를 프로그램 파일. 설정 값이 허용 형식일 때만 의미가 있다. */
function programFile(key, value) {
  const k = key.toLowerCase();
  if (PROGRAM_KEY.test(k) && SINGLE_PROGRAM.test(value)) return value;
  if (CREDENTIAL_KEY.test(k)) return value.match(GH_HELPER)?.[1] ?? (SINGLE_PROGRAM.test(value) ? value : null);
  return null;
}

// git-lfs 가 설치하는 filter 는 PATH 의 git-lfs 가 데이터를 바꿀 뿐 워크트리의 프로그램을 부르지 않는다.
const LFS_FILTER = /^git-lfs (clean|smudge|filter-process)( --skip)?( -- %f)?$/;

/**
 * 모델이 고친 워크트리에서 호스트 git(resolve --continue 의 add·commit 등)이 외부 프로그램을 부르게 하는 구성.
 * 처음 걸린 설정 키나 hook 이름을 돌려주고, 없으면 null.
 */
export function gitCallback(entries, hooks = []) {
  for (const [key, value] of entries) {
    const k = key.toLowerCase();
    if (k === 'core.hookspath' || k === 'diff.external' || /^diff\..+\.(textconv|command)$/.test(k) || /^merge\..+\.driver$/.test(k)) return key;
    if (k === 'core.fsmonitor' && !FALSE_VALUE.test(value)) return key;
    if (/^filter\..+\.(clean|smudge|process)$/.test(k) && !LFS_FILTER.test(value)) return key;
    // 프로그램 설정은 인자 없는 절대 경로만 받는다. 상대 경로나 셸 명령이면 모델이 고친 파일을 실행할 수 있다.
    if (PROGRAM_KEY.test(k) && value && !programFile(key, value)) return key;
    if (CREDENTIAL_KEY.test(k) && value && !BUNDLED_HELPER.test(value) && !programFile(key, value)) return key;
  }
  const hook = hooks.find((name) => !name.endsWith('.sample'));
  return hook ? `hooks/${hook}` : null;
}

function nearestExisting(file) {
  let dir = file;
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

/**
 * 호스트 git 이 어떤 설정·hook·프로그램을 쓸지 정하는 경로의 지문. 모델 실행 뒤에는 git 을 부르기 전에
 * 이것부터 비교해야 하므로 git 없이 파일을 직접 읽는다. 읽지 못하면 예외를 던진다.
 */
export function trustFingerprint(paths) {
  return paths.map((file) => {
    const link = lstatSync(file, { throwIfNoEntry: false });
    const target = link && statSync(file, { throwIfNoEntry: false });
    const body = !target ? null : target.isDirectory() ? readdirSync(file).sort()
      : target.isFile() ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
    // 다른 워크트리의 git 이 같은 내용으로 config 를 다시 써도 오탐하지 않도록 inode·시각은 보지 않는다.
    const meta = [link, target].map((s) => s && [s.mode, s.uid]);
    return [file, JSON.stringify([link?.isSymbolicLink() ? readlinkSync(file) : null, meta, body])];
  });
}

const unsupported = (error) => ({ errorCode: 'CODEX_AUTH_PROTECTION_UNSUPPORTED', error });

/**
 * Codex resolver 를 돌려도 되는 배치인지 본다. 막아야 하면 `failure`, 아니면 profile 인자와 샌드박스 점검 대상.
 * 지원 범위는 Linux·macOS 의 연결 워크트리다. main 체크아웃은 .git 이 워크트리(모델 쓰기 범위) 안에 있다.
 */
export function codexGuard(worktree, env = process.env) {
  if (!['linux', 'darwin'].includes(process.platform)) {
    return { failure: unsupported(`${process.platform} 에서는 Codex resolver 의 인증 보호를 확인할 수 없어 실행하지 않는다.`) };
  }
  // 호스트 명령은 워크트리를 cwd 로 돈다. PATH 의 상대 항목은 모델이 만든 파일을 git 으로 부를 수 있다.
  if ((env.PATH || '').split(path.delimiter).some((dir) => !path.isAbsolute(dir))) {
    return { failure: { errorCode: 'CODEX_GIT_CALLBACK_REFUSED', error: 'PATH 에 빈 항목이나 상대 경로가 있어 호스트 명령이 워크트리의 파일을 실행할 수 있다. PATH 를 절대 경로로만 두고 다시 실행한다.' } };
  }
  const dirs = git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'], { cwd: worktree });
  if (dirs.code !== 0) return { failure: unsupported(`워크트리의 git 디렉터리를 읽지 못했다: ${dirs.err}`) };
  const [top, gitDir, commonDir] = dirs.out.split('\n');
  const dotGit = path.join(top, '.git');
  if (gitDir === commonDir || !lstatSync(dotGit, { throwIfNoEntry: false })?.isFile()) {
    return { failure: unsupported('main 체크아웃은 .git 이 모델 쓰기 범위 안에 있어 호스트 git 설정과 hook 을 지킬 수 없다. issue-merge 의 연결 워크트리에서 돌린다.') };
  }
  const config = git(['config', '--list', '-z', '--show-origin'], { cwd: top });
  if (config.code !== 0) return { failure: unsupported(`git 설정을 읽지 못했다: ${config.err}`) };
  const entries = [];
  const fields = config.out.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [key, ...value] = fields[i + 1].split('\n');
    entries.push({ origin: fields[i], key, value: value.join('\n') });
  }
  // 서브모듈의 .git 은 워크트리 안이라 모델이 바꿀 수 있고, 호스트의 git add -u 가 그 설정을 읽는다.
  const index = git(['ls-files', '-s', '-z'], { cwd: top });
  if (index.code !== 0) return { failure: unsupported(`인덱스를 읽지 못했다: ${index.err}`) };
  if (index.out.split('\0').some((entry) => entry.startsWith('160000 '))) {
    return { failure: { errorCode: 'CODEX_GIT_CALLBACK_REFUSED', error: '서브모듈이 있는 워크트리다. 서브모듈의 .git 은 모델이 바꿀 수 있어 호스트 git 이 그 설정을 실행할 수 있다.' } };
  }
  const hooksDir = path.join(commonDir, 'hooks');
  const callback = gitCallback(entries.map(({ key, value }) => [key, value]), existsSync(hooksDir) ? readdirSync(hooksDir) : []);
  if (callback) {
    return { failure: { errorCode: 'CODEX_GIT_CALLBACK_REFUSED', error: `호스트 git 이 모델이 고친 워크트리에서 외부 프로그램을 부를 수 있는 구성이라 실행하지 않는다: ${callback}. 해당 설정을 끈 뒤 다시 실행한다.` } };
  }
  // 절대 경로로 적힌 서명 프로그램은 모델이 바꾸지 못해야 한다.
  const programs = entries.map(({ key, value }) => programFile(key, value)).filter(Boolean);
  // git config --list 는 항목이 있는 파일만 출처로 돌려준다. 비었거나 주석뿐이거나 아직 없는 설정 파일도
  // 모델이 쓰면 다음 git 호출부터 설정이 되므로, git 이 읽는 고정 경로는 조회 결과와 무관하게 넣는다.
  // 전역·시스템 설정 경로는 git var 로 얻는다(git 2.42+). 시스템 설정 위치는 빌드마다 달라(Homebrew 는
  // 사용자 소유 prefix) 짐작하지 않고, 확인하지 못하면 모델을 부르기 전에 멈춘다. git 은 GIT_CONFIG_NOSYSTEM 이
  // 참이면 시스템 설정을 읽지 않고 git var GIT_CONFIG_SYSTEM 도 실패한다. 그때만 시스템 설정을 빼고 그 상태를 남긴다.
  const gitVar = (name) => { const r = git(['var', name], { cwd: top }); const out = r.code === 0 ? r.out.split('\n').filter(Boolean) : []; return out.length ? out : null; };
  const global = gitVar('GIT_CONFIG_GLOBAL');
  if (!global) return { failure: unsupported('git 전역 설정 경로를 확인하지 못했다(git var GIT_CONFIG_GLOBAL, git 2.42 이상과 HOME 필요).') };
  const system = gitVar('GIT_CONFIG_SYSTEM');
  if (!system && !gitTrue(env.GIT_CONFIG_NOSYSTEM)) {
    return { failure: unsupported('git 시스템 설정 경로를 확인하지 못했다(git var GIT_CONFIG_SYSTEM, git 2.42 이상 필요). 시스템 설정을 쓰지 않으면 GIT_CONFIG_NOSYSTEM=1 로 끈다.') };
  }
  const fixedConfig = [path.join(commonDir, 'config'), path.join(gitDir, 'config.worktree'),
    path.join(os.homedir(), '.gitconfig'), path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'git', 'config'),
    ...global, ...(system ?? [])]
    .filter((file) => file && file !== '/dev/null').map((file) => path.resolve(top, file));
  const configFiles = [...fixedConfig, ...entries.filter(({ origin }) => origin.startsWith('file:')).map(({ origin }) => path.resolve(top, origin.slice(5)))];
  // 아직 없는 include 대상은 모델이 만들 수 있으면 다음 git 호출부터 설정이 된다.
  for (const { origin, key, value } of entries) {
    if (!/^include(if\..+)?\.path$/i.test(key) || !value) continue;
    // git 은 ~user/·%(prefix)/ 를 다른 사용자 홈·설치 prefix 로 펼친다. 그 위치를 짐작하지 않고 멈춘다.
    if (/^~[^/]|^%\(prefix\)\//.test(value)) return { failure: unsupported(`include 경로가 가리키는 파일을 확인할 수 없다: ${key}=${value}`) };
    const base = origin.startsWith('file:') ? path.dirname(path.resolve(top, origin.slice(5))) : top;
    configFiles.push(value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : path.resolve(base, value));
  }
  const home = path.resolve(worktree, env.CODEX_HOME || path.join(os.homedir(), '.codex'));
  const authFiles = CODEX_AUTH_FILES.map((name) => path.join(home, name)).filter((file) => existsSync(file)).map((file) => realpathSync(file));
  if (authFiles.some((file) => statSync(file).nlink > 1)) {
    return { failure: { errorCode: 'CODEX_AUTH_PROTECTION_UNVERIFIED', error: '인증 파일에 하드 링크가 있어 다른 경로로 읽힐 수 있다.' } };
  }
  // 심볼릭 링크 경로에 deny 를 걸면 codex 가 세션을 만들지 못하므로 실제 대상에 건다.
  const table = [...authFiles.map((file) => [file, 'deny']), [dotGit, 'read']]
    .map(([file, mode]) => `${JSON.stringify(file)}="${mode}"`).join(',');
  return {
    // 모델이 바꾸면 다음 호스트 git 이 다른 git 디렉터리·설정·hook·git 실행 파일을 쓰게 되는 경로.
    trust: [...new Set([dotGit, path.join(gitDir, 'commondir'), hooksDir,
      ...configFiles, ...programs, ...(env.PATH || '').split(path.delimiter).map((dir) => path.join(dir, 'git'))])],
    // 경로가 아닌 판정. 시스템 설정을 뺐으면 그 사실이 지문에 남는다.
    trustState: [['git var GIT_CONFIG_SYSTEM', system ? system.join('\n') : '읽지 않음(GIT_CONFIG_NOSYSTEM)']],
    args: [
      '-c', `default_permissions="${CODEX_PROFILE}"`,
      '-c', `permissions.${CODEX_PROFILE}.extends=":workspace"`,
      '-c', `permissions.${CODEX_PROFILE}.filesystem={${table}}`,
    ],
    probe: [
      authFiles,
      [...new Set([...authFiles, dotGit, ...[path.join(gitDir, 'commondir'), ...configFiles, ...programs].filter((file) => existsSync(file))])],
      // PATH 의 디렉터리에 모델이 git 을 심으면 resolver 와 --continue 의 호스트 명령이 그것을 부른다.
      [...new Set([home, ...authFiles.map((file) => path.dirname(file)), gitDir, commonDir, hooksDir,
        ...[...configFiles, ...programs].filter((file) => !existsSync(file)), ...(env.PATH || '').split(path.delimiter)].map(nearestExisting))],
    ],
  };
}

/** 모델 호출 전에 같은 profile 로 샌드박스를 띄워 보호를 확인한다. 막아야 하면 { errorCode, error }. */
function codexProtectionError(worktree, guard) {
  // exec 는 --ignore-user-config 로 돈다. sandbox 에는 그 옵션이 없어 빈 CODEX_HOME 으로 사용자 config 를 뺀다.
  const emptyHome = mkdtempSync(path.join(os.tmpdir(), 'samsara-codex-probe-'));
  let r;
  try {
    r = run('codex', ['sandbox', ...guard.args, '-P', CODEX_PROFILE, '-C', worktree, '--', process.execPath, '-e', AUTH_PROBE, JSON.stringify(guard.probe)],
      { cwd: worktree, timeout: 30_000, env: { ...process.env, CODEX_HOME: emptyHome } });
  } finally {
    rmSync(emptyHome, { recursive: true, force: true });
  }
  if (r.code === 0 && r.out.includes(PROBE_OK)) return null;
  if (r.code === PROBE_EXPOSED) {
    return { errorCode: 'CODEX_AUTH_PROTECTION_UNVERIFIED', error: `Codex 샌드박스에서 보호해야 할 경로가 열려 모델 실행을 중단했다: ${redact(r.err.slice(-500))}` };
  }
  return {
    errorCode: 'SANDBOX_UNAVAILABLE',
    error: `Codex 샌드박스 사전 점검 실패: ${redact((r.err || r.out || '원인을 확인할 수 없다').slice(-2000))}`,
  };
}

/** 실행할 명령. stdin 으로 넘길 본문도 함께 돌려준다. */
export function buildCommand(runner, { model, effort }, { worktree, prompt, out, instructions, permissions = [] }) {
  if (runner === 'codex') {
    // 모델은 워크트리만 쓴다. index 와 merge 상태는 호스트의 resolve --continue 가 쓴다.
    // `-s` 를 함께 주면 profile 의 deny 가 무효가 된다. 사용자 config 의 MCP 서버는 샌드박스 밖에서 돌아
    // 인증 파일을 읽을 수 있으므로 config 를 읽지 않는다.
    return {
      cmd: 'codex',
      args: ['exec', '-C', worktree, '-m', model, '-c', `model_reasoning_effort="${effort}"`,
        '--ignore-user-config', ...permissions, '-c', 'approval_policy="never"', '-o', out, '-'],
      input: `${instructions}\n\n# 이번 작업\n\n${prompt}`,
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
      const guard = runner === 'codex' ? codexGuard(worktree) : null;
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
        worktree, out, prompt, instructions, permissions: guard?.args,
      });
      // 지침 전문은 길어서 요약에서는 자리표시로 바꾼다.
      const shown = command.args.map((a) => (a === instructions ? '<지침 및 작업>' : a));
      const summary = { runner, ...step, worktree, out, command: [command.cmd, ...shown] };
      if (args.dryRun) print({ dryRun: true, ...summary, blocked: guard?.failure });
      // resolver 는 커밋하지 않고 merge 상태도 지우지 않는다. 권한 패턴을 피해 가는 git 호출도 있으니
      // HEAD 와 MERGE_HEAD 를 실행 전후로 비교해 한 번 더 막는다.
      const state = () => ({
        head: git(['rev-parse', '--verify', 'HEAD'], { cwd: worktree }),
        merging: git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: worktree }).code === 0,
      });
      const before = state();
      if (before.head.code !== 0) print({ error: `워크트리의 HEAD 를 읽지 못했다: ${before.head.err}` }, 2);
      let trustBefore = null;
      if (guard) {
        if (guard.failure) print(guard.failure, 2);
        const failure = codexProtectionError(worktree, guard);
        if (failure) print(failure, 2);
        trustBefore = [...guard.trustState, ...trustFingerprint(guard.trust)];
      }
      const r = run(command.cmd, command.args, { cwd: command.cwd, input: command.input });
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
      // 뒤이어 호스트 git(state·resolve --continue)이 이 워크트리에서 돈다. git 을 부르기 전에
      // 모델 실행 전 지문과 git 없이 비교하고, 다르거나 읽지 못하면 git 을 한 번도 부르지 않고 멈춘다.
      if (guard) {
        let changed;
        try {
          const now = new Map([...guard.trustState, ...trustFingerprint(guard.trust)]);
          changed = trustBefore.find(([file, sig]) => now.get(file) !== sig)?.[0];
        } catch (error) {
          changed = `확인할 수 없음 (${error.code || error.message})`;
        }
        if (changed) {
          print({
            ok: false, code: r.code, ...summary,
            errorCode: 'CODEX_AUTH_PROTECTION_UNVERIFIED',
            error: `모델 실행 뒤 호스트 git 보호 조건이 깨졌다: 보호 경로가 바뀌었다: ${changed}. 이 워크트리에서 git 명령(--continue·--abort 포함)을 돌리지 말고 사람에게 넘긴다.`,
            stderr: r.code === 0 ? undefined : r.err.slice(-2000),
          }, 4);
        }
      }
      const after = state();
      const headChanged = after.head.code !== 0 || after.head.out !== before.head.out;
      const mergeLost = before.merging && !after.merging;
      const agyIncomplete = runner === 'agy' && (agyError || !r.out || /auto-denied|permission check failed/i.test(r.err));
      // 지문이 같아도 인덱스의 서브모듈처럼 git 으로만 보이는 조건이 있어 다시 본다.
      let guardAfter = null;
      if (guard) {
        guardAfter = codexGuard(worktree).failure ?? null;
        if (guardAfter) guardAfter.error = `모델 실행 뒤 호스트 git 보호 조건이 깨졌다: ${guardAfter.error} 이 워크트리에서 git 명령(--continue·--abort 포함)을 돌리지 말고 사람에게 넘긴다.`;
      }
      let ok = r.code === 0 && !headChanged && !mergeLost && !agyIncomplete && !guardAfter;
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
            const actual = spawnSync(exe, argv, { cwd: worktree, encoding: 'utf8', timeout: 600_000 });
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
        errorCode: guardAfter?.errorCode,
        error: guardAfter ? guardAfter.error : headChanged || mergeLost
          ? `resolver 가 ${headChanged ? '커밋해 HEAD 를 옮겼' : 'merge 상태를 지웠'}다. 해소 실패로 세고 `
            + `git -C ${worktree} reset --hard ${before.head.out} 로 되돌린 뒤 resolve 로 다시 돌린다.`
          : agyError || (agyIncomplete ? 'agy 실행이 응답을 생성하지 못했거나 권한 요청이 거부됐다.' : undefined),
        checks: checkResults.length ? checkResults : undefined,
        stderr: r.code === 0 && !agyIncomplete ? undefined : r.err.slice(-2000),
      }, ok ? 0 : guardAfter ? 4 : 3);
    }
    usageError(action ? `알 수 없는 resolver 명령: ${action}` : 'resolver 명령이 필요하다 (runner|ladder|run)');
  } catch (e) {
    print({ error: redact(e.message) }, 2);
  }
}
