// !!! SHARED MODULE — edit tools/shared/issue-common.mjs only !!!
// rebuild: node scripts/build-shared-modules.mjs
// verify : sh scripts/check-shared.sh
/**
 * issue-common.mjs — issue-create / issue-start / issue-end / issue-merge 공용 모듈.
 *
 * 원본은 tools/shared/issue-common.mjs 하나다. 각 스킬의 scripts/ 사본은
 * scripts/build-shared-modules.mjs 가 만들고, scripts/check-shared.sh 가 파일 전체를 비교한다.
 *
 * 스킬은 폴더 단위로 독립 설치되므로 스킬 간 import 는 불가능하다.
 *
 * 의존성 없음. Node 18+.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync, cpSync, readdirSync, rmSync, realpathSync, statSync, lstatSync,
  closeSync, constants, copyFileSync, openSync, readlinkSync, renameSync, rmdirSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  SETTINGS_SCHEMA, SettingsError, copySettingsIfAbsent, readSettingsFile, repoSettingsLocation, resolveSettingValue, settingsFileExists, updateSettingsFile,
} from './issue-settings.mjs';
import { leasePush, pushTracked, remoteBranchHead } from './issue-history.mjs';
import { readWorktreeList, withLocks } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';
import { GH_TIMEOUT_MS, isGhWrite, run } from './issue-exec.mjs';
import { evaluateGate, memoTracker, relationFacts } from './issue-relations.mjs';
import { markdownLines } from './issue-media.mjs';
import { closeHerdrWorkspace } from './herdr-worktree.mjs';

/* ------------------------------------------------------------------ 상수 */

/** 작업 폴더. `.issue-start` / `.issue-evidence` 를 통합한 결과다. */
export const WORKSPACE_DIR = '.issue';

/** 하위호환용 구 경로. 한 릴리스 동안만 읽기 폴백으로 인정한다. */
export const LEGACY_WORKSPACE_DIR = '.issue-start';
export const LEGACY_EVIDENCE_DIR = '.issue-evidence';

export const IGNORE_MARKER = '# issue-* workspace — evidence only stays committed so issue comments render';

/**
 * 검증된 .gitignore 블록. scripts/verify-ignore.sh 가 실제 저장소에서 확인한다.
 *
 * `.issue/` 뒤에 `!.issue/` 를 두는 순진한 형태는 동작하지 않는다.
 * .gitignore 는 마지막 매치가 이기므로 `!.issue/` 가 앞줄을 무효화해
 * plan.md·issue.json 이 전부 추적 대상이 되어버린다.
 * 그래서 git 문서의 정석 우회를 쓴다 — 디렉터리 전체를 무시한 뒤,
 * 한 단계씩 되살려 내려가며 마지막에 evidence 하위만 예외로 연다.
 */
export const IGNORE_BLOCK = [
  IGNORE_MARKER,
  `${WORKSPACE_DIR}/**`,
  `!${WORKSPACE_DIR}/*/`,
  `!${WORKSPACE_DIR}/*/evidence/`,
  `!${WORKSPACE_DIR}/*/evidence/**`,
  `${WORKSPACE_DIR}/**/.auth.json`,
  `${WORKSPACE_DIR}/**/storage-state.json`,
];

/** 라벨 → 브랜치 prefix 매핑 (우선순위 순) */
export const LABEL_PREFIX = [
  [/^(bug|fix)$/i, 'fix'],
  [/^(enhancement|feature|feat)$/i, 'feat'],
  [/^(documentation|docs)$/i, 'docs'],
  [/^(chore|maintenance)$/i, 'chore'],
];

/** 성격 라벨의 색·설명 프리셋. ensureLabel 이 만들 때 쓴다. */
export const STANDARD_LABELS = {
  bug: { color: 'd73a4a', description: "Something isn't working" },
  enhancement: { color: 'a2eeef', description: 'New feature or request' },
  documentation: { color: '0075ca', description: 'Improvements or additions to documentation' },
  chore: { color: 'cfd3d7', description: 'Maintenance and cleanup' },
};

/**
 * 진행 상태 라벨. 파이프라인 순서대로.
 *
 * 성격 라벨(bug 등)과 축이 다르다. 한 이슈에 성격 라벨 하나 + status 하나가 공존하고,
 * status 끼리는 상호배타다 — 전환은 항상 "기존 status 전부 제거 + 새 것 하나 추가".
 */
export const STATUS_ORDER = [
  'status:open',
  'status:plan',
  'status:in-process',
  'status:review',
  'status:close',
];

export const STATUS_LABELS = {
  'status:open': { color: 'ededed', description: '등록됨 — 아직 착수 전' },
  'status:plan': { color: 'fbca04', description: 'issue-start 가 분석·계획 중' },
  'status:in-process': { color: '0e8a16', description: '워크트리에서 구현 중' },
  'status:review': { color: '5319e7', description: 'PR 이 열려 리뷰·merge 대기 중' },
  'status:close': { color: '6a737d', description: 'merge 되어 종료됨' },
};

/**
 * 워크트리 배치.
 *
 *   sibling  : 저장소 폴더 옆에 나란히      <repo 부모>/<repo>-issue-<번호>
 *   children : 저장소 폴더 안에 모여서      <repo>/.issue/worktrees/<번호>-<slug>
 *
 * 예전 이름 `nested` 는 더 쓰지 않는다. 화이트리스트에 없으므로 `getWorktreeLayout()` 이
 * null 을 돌려주고, 스킬이 배치를 한 번 더 묻는다.
 */
export const WORKTREE_LAYOUTS = SETTINGS_SCHEMA.worktree.layout.values;

/** 프로젝트 단위 설정 파일. `.issue/settings.json` — 기존 `.issue/**` 무시 규칙에 그대로 걸린다. */
export const PROJECT_SETTINGS_FILE = 'settings.json';
export const PROJECT_SETTINGS_REL = `${WORKSPACE_DIR}/${PROJECT_SETTINGS_FILE}`;

/* ------------------------------------------------------------- 프로세스 */

export { GH_TIMEOUT_MS, isGhWrite, run };

export function git(args, opts = {}) {
  return run('git', args, opts);
}

export function removeTemporaryWorktree(root, target) {
  const checkout = canonical(path.join(canonical(path.dirname(target)), path.basename(target)));
  const removed = git(['worktree', 'remove', '--force', '--', target], { cwd: root });
  if (removed.code === 0) {
    closeHerdrWorkspace(root, checkout);
    return null;
  }
  const listed = readWorktreeList(root, ['-z']);
  if (listed.code !== 0 || listed.out.split('\0').some((row) => row === `worktree ${target}` || row === `worktree ${checkout}`)) {
    return removed.err || removed.out || `git worktree remove exit ${removed.code}`;
  }
  rmSync(target, { recursive: true, force: true });
  return null;
}

export function fail(msg) {
  console.error(`✗ ${redact(msg)}`);
  process.exit(1);
}

/** 실패하면 즉시 종료하고 stdout 을 돌려준다. */
export function must(cmd, args, opts = {}) {
  const r = run(cmd, args, opts);
  if (r.code !== 0) fail(`${cmd} ${args.join(' ')} 실패: ${r.err || r.out}`);
  return r.out;
}

/* --------------------------------------------------- 스킬 간 스크립트 해석 */

/** 스킬이 설치될 수 있는 flavor 디렉터리. 우선순위 순. */
export const SKILL_FLAVORS = ['.claude', '.codex'];

/**
 * 형제 스킬의 스크립트 절대경로를 찾는다. 없으면 null.
 *
 * 스킬은 폴더 단위로 독립 설치되므로 스킬 간 import 가 불가능하다.
 * 그래서 서로를 자식 프로세스로 띄우는데, 그러려면 경로를 직접 알아내야 한다.
 * 설치 형태는 플러그인 루트(`<repo>/skills/`), 프로젝트 로컬
 * (`<repo>/.claude/skills/`), 홈 전역(`~/.claude/skills/`), 그리고
 * 저장소를 홈 아래로 링크한 개발 설치다.
 *
 * 예전에는 프로젝트 로컬만 뒤졌다. 그래서 홈 전역으로만 깐 환경에서는
 * 형제 스킬끼리 서로를 못 찾고 죽었고,
 * 사용자가 `.claude/skills/` 에 링크를 손으로 걸어야 굴러갔다.
 *
 * 그래서 "자기 자신의 형제" 를 가장 먼저 본다. 호출자가 넘긴 selfUrl 로
 * `<base>/<자기이름>/scripts/` 를 역산해 그 옆을 뒤지면, 설치 위치와
 * flavor 가 무엇이든 같이 깔린 한 벌끼리 짝이 맞는다. 링크 설치를 대비해
 * 링크를 푼 경로(import.meta.url)와 실행된 경로(argv[1])를 둘 다 후보에 넣는다.
 * 그다음이 프로젝트 로컬, 마지막이 홈 전역이다.
 *
 * @param {string} selfUrl 호출하는 스크립트의 `import.meta.url`
 * @param {string} skill   찾을 스킬 이름 (예: 'issue-end')
 * @param {string} script  그 스킬의 scripts/ 아래 파일명
 * @param {{root?: string}} [opts] root 는 저장소 루트. 주면 프로젝트 로컬도 본다.
 */
export function resolveSkillScript(selfUrl, skill, script, { root } = {}) {
  const bases = [];
  const add = (base) => {
    if (base && !bases.includes(base)) bases.push(base);
  };

  // `<base>/<자기이름>/scripts/<파일>` 에서 <base> 를 역산한다.
  const siblingBase = (file) => (file ? path.resolve(path.dirname(file), '..', '..') : null);

  let selfFile = null;
  try {
    if (selfUrl) selfFile = fileURLToPath(selfUrl);
  } catch {
    selfFile = null;
  }
  add(siblingBase(selfFile));
  add(siblingBase(process.argv[1] ? path.resolve(process.argv[1]) : null));

  if (root) add(path.join(root, 'skills'));
  for (const dir of [root, os.homedir()]) {
    if (!dir) continue;
    for (const flavor of SKILL_FLAVORS) add(path.join(dir, flavor, 'skills'));
  }

  for (const base of bases) {
    const file = path.join(base, skill, 'scripts', script);
    if (existsSync(file)) return file;
  }
  return null;
}

/** resolveSkillScript 와 같지만 못 찾으면 어디를 뒤졌는지 알리고 종료한다. */
export function requireSkillScript(selfUrl, skill, script, opts = {}) {
  const file = resolveSkillScript(selfUrl, skill, script, opts);
  if (file) return file;
  fail(
    `${skill} 스킬을 찾지 못했다. 플러그인의 skills/ 또는 사용자 스킬 디렉터리에 `
    + `${skill} 이 설치돼 있는지 확인하라.`,
  );
  return null;
}

/**
 * 현재 프로세스를 소유한 VS Code 통합 터미널의 제목을 바꾼다.
 *
 * 활성 터미널을 찾는 명령 대신 현재 TTY에 OSC를 쓰므로 다른 세션은 건드리지 않는다.
 * tmux 안에서도 TERM_PROGRAM과 출력 스트림이 상속되므로 현재 pane을 통해 전달된다.
 * 터미널 이름 변경은 보조 기능이므로 미지원 환경이나 쓰기 실패를 호출부에 전파하지 않는다.
 */
export function setTerminalTitle(title, { env = process.env, stream = process.stdout } = {}) {
  if (env.TERM_PROGRAM !== 'vscode' || !stream?.isTTY) return false;

  const safeTitle = String(title).replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  if (!safeTitle) return false;

  try {
    stream.write(`\x1b]2;${safeTitle}\x07`);
    return true;
  } catch {
    return false;
  }
}

/**
 * 값 옵션의 값이 없거나 다음 옵션(`--…`)이면 그 옵션을 삼키지 않고 값을 undefined 로 남긴다. 호출부가 값이 빠졌다고 알린다.
 * 빈 문자열 값(`--base ''`)도 값이 빠진 것으로 본다. 그 '' 는 위치 인자로 남기지 않고 소비한다.
 */
export function parseArgs(argv, flags = ['push', 'json', 'dry-run', 'force']) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--') && flags.includes(a.slice(2))) out[a.slice(2)] = true;
    else if (a.startsWith('--')) {
      const value = argv[i + 1];
      out[a.slice(2)] = value === undefined || value === '' || value.startsWith('--') ? undefined : value;
      if (value === '' || out[a.slice(2)] !== undefined) i += 1;
    } else out._.push(a);
  }
  if (out['dry-run']) out.dryRun = true;
  return out;
}

/** 명령이 받지 않는 옵션이 있으면 원인 한 줄을, 없으면 null 을 돌려준다. 옵션 이름은 `--` 를 뗀 값이다. */
export function unknownOptionReason(command, given, accepted) {
  const unknown = [...new Set(given)].filter((name) => !accepted.includes(name));
  if (!unknown.length) return null;
  const list = (names) => names.map((name) => `--${name}`).join(' ');
  return `${command} 가 받지 않는 옵션이다: ${unknown.map((name) => `--${name}`).join(', ')} (받는 옵션: ${list(accepted) || '없음'})`;
}

const READ_FAILURE_REASONS = { ENOENT: '파일이 없다', EISDIR: '파일이 아니라 폴더다', EACCES: '읽을 권한이 없다', EPERM: '읽을 권한이 없다' };

/** 파일 읽기 오류를 Node 원문 대신 한국어 사유로 바꾼다. */
export function readFailureReason(error) {
  return READ_FAILURE_REASONS[error?.code] ?? `읽지 못했다 (${error?.code ?? '알 수 없는 오류'})`;
}

/* ------------------------------------------------------------------- git */

/** cwd 가 git 저장소 안이면 최상위 경로, 아니면 null. */
export function findRepoRoot(cwd) {
  const r = git(['rev-parse', '--show-toplevel'], cwd ? { cwd } : {});
  return r.code === 0 ? r.out : null;
}

export function repoRoot(cwd) {
  return findRepoRoot(cwd) ?? fail('git 저장소가 아니다. 저장소 안에서 실행한다.');
}

export function currentBranch(cwd) {
  return git(['branch', '--show-current'], cwd ? { cwd } : {}).out || null;
}

/** 현재 체크아웃이 링크된 워크트리인지 판별 */
export function isLinkedWorktree(cwd) {
  const opts = cwd ? { cwd } : {};
  const gitDir = git(['rev-parse', '--absolute-git-dir'], opts).out;
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], opts).out;
  if (!gitDir || !commonDir) return false;
  return path.resolve(gitDir) !== path.resolve(commonDir);
}

export function detectRemote(root) {
  const list = git(['remote'], { cwd: root }).out.split('\n').filter(Boolean);
  return list.includes('origin') ? 'origin' : list[0] || 'origin';
}

/**
 * 기본 브랜치 판별. main 인지 master 인지를 매번 다시 알아내지 않게 한다.
 *
 *   1. explicit 인자                                    이번 실행만
 *   2. 저장소 설정(projectSettingsPath) git.baseBranch  프로젝트 기록 — 있으면 여기서 끝
 *   3. origin/HEAD → main → master                      실제 저장소에서 판별
 *   4. ~/.issue/settings.json  git.defaultBaseBranch   사용자 습관, 최후 폴백
 *
 * 3 으로 알아낸 값은 2 에 적어 둔다. 다음 실행부터는 판별 비용이 사라진다.
 * 저장소 상태가 사용자 습관보다 우선이므로 4 는 3 이 아무것도 못 찾을 때만 쓴다.
 */
export function detectBase(root, remote = 'origin', explicit, { persist = true } = {}) {
  if (explicit) return String(explicit).replace(new RegExp(`^${remote}/`), '');

  const section = readProjectSettings(root).git;
  const recorded = section?.baseBranch;
  if (typeof recorded === 'string' && recorded) return recorded;
  const [key, value] = section != null && (typeof section !== 'object' || Array.isArray(section)) ? ['git', section] : ['git.baseBranch', recorded];
  if (value != null && value !== '') {
    // 잘못 쓴 기록을 판별 결과로 덮지 않는다. 사용자가 고칠 파일을 알 수 있게 남겨 둔다.
    console.error(`! SETTINGS_INVALID: ${projectSettingsPath(root)} — ${key}: ${key === 'git' ? '객체여야' : 'string 이어야'} 한다 — 원격에서 판별한 브랜치를 쓰고 기록하지 않는다. 이 값을 고치거나 지운다.`);
    persist = false;
  }

  const opts = root ? { cwd: root } : {};
  let detected = null;
  const head = git(['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`], opts).out;
  if (head) detected = head.replace(`refs/remotes/${remote}/`, '');
  else {
    for (const b of ['main', 'master']) {
      if (git(['show-ref', '--verify', '--quiet', `refs/remotes/${remote}/${b}`], opts).code === 0) {
        detected = b;
        break;
      }
    }
  }

  if (detected) {
    if (persist) {
      try {
        recordBaseBranch(root, detected);
      } catch (error) {
        console.error(error.code === 'LOCK_NOT_OWNER'
          ? `! 기준 브랜치 ${detected} 를 ${projectSettingsPath(root)} 에 기록했지만, 기록하는 동안 설정 lock 이 다른 프로세스에 의해 지워지거나 바뀌었다(${error.code}: ${error.path}). 다음 실행에서 다시 판별한다.`
          : `! 기준 브랜치 ${detected} 를 판별했지만 기록하지 못했다. 다음 실행에서 다시 판별한다: ${error.message}`);
      }
    }
    return detected;
  }
  return getDefaultBaseBranch({ persist }) ?? 'main';
}

/**
 * 판별한 기본 브랜치를 프로젝트 설정에 남긴다.
 *
 * detectBase 는 읽기처럼 보이는 함수이므로 여기서 `.gitignore` 를 건드리지 않는다.
 * `.issue/settings.json` 이 아직 무시 대상이 아니면 조용히 넘어가고,
 * `issue-create` 가 `ensureIgnoreBlock` 을 돌린 뒤 다음 호출에서 기록된다.
 */
function recordBaseBranch(root, branch) {
  if (!root) return;
  if (readProjectSettings(root).git?.baseBranch === branch) return;
  writeProjectSettings(root, { git: { baseBranch: branch, detectedAt: new Date().toISOString() } }, { ensureIgnored: false });
}

/** 주 체크아웃 경로. `git worktree list` 의 첫 항목이 항상 주 체크아웃이다. */
export function mainCheckout(root) {
  return listWorktrees(root)[0]?.path ?? null;
}

export function branchExists(root, branch) {
  return git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root }).code === 0;
}

export function remoteBranchExists(root, remote, branch) {
  return git(['show-ref', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], { cwd: root }).code === 0;
}

export function existingWorktreeFor(root, branch) {
  const out = readWorktreeList(root).out;
  let current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length).trim();
    else if (line.trim() === `branch refs/heads/${branch}`) return current;
  }
  return null;
}

export function listWorktrees(root) {
  return readWorktreeList(root).out
    .split('\n\n')
    .map((block) => {
      const p = block.match(/^worktree (.+)$/m)?.[1];
      const br = block.match(/^branch (.+)$/m)?.[1]?.replace('refs/heads/', '');
      const head = block.match(/^HEAD (.+)$/m)?.[1] ?? null;
      if (!p) return null;
      return { path: p, branch: br ?? null, head, detached: /^detached$/m.test(block) };
    })
    .filter(Boolean);
}

/** origin URL만으로 owner/name을 뽑는다. private 여부는 gitHost가 보강한다. */
export function repoSlugFromRemote(root) {
  const url = git(['remote', 'get-url', 'origin'], root ? { cwd: root } : {}).out;
  const m = url.match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  return m ? { nameWithOwner: `${m[1]}/${m[2]}`, isPrivate: null } : null;
}

/** 하위호환용 이름. 호스트 CLI를 직접 부르지 않는다. */
export function repoSlug(root) {
  return repoSlugFromRemote(root);
}

/** 경로가 실제로 git 에게 무시되는지 확인. children 워크트리 안전장치의 근거. */
export function isIgnored(root, relPath) {
  return git(['check-ignore', '-q', '--', relPath], { cwd: root }).code === 0;
}

/**
 * `ensureIgnoreBlock(root)` 를 돌린 뒤라면 relPath 가 무시되는지 본다. 저장소에는 아무것도 쓰지 않는다.
 *
 * 블록이 아직 없으면 임시 작업 트리에 블록을 더한 루트 `.gitignore` 와 relPath 경로상의
 * 하위 `.gitignore` 를 옮겨 두고 실제 git 디렉터리로 `check-ignore` 를 돌린다.
 * 하위 negation 과 info/exclude·전역 exclude 까지 git 이 직접 판정하므로 실제 실행과 결과가 같다.
 */
export function isIgnoredWithBlock(root, relPath) {
  if (hasIgnoreBlock(root)) return isIgnored(root, relPath);

  const lstatIfPresent = (p) => {
    try {
      return lstatSync(p, { throwIfNoEntry: false });
    } catch (error) {
      if (error.code === 'ENOTDIR') return undefined;
      throw error;
    }
  };
  const isLink = (rel) => lstatIfPresent(path.join(root, rel))?.isSymbolicLink() ?? false;
  const dirs = relPath.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
  // 경로 중간 디렉터리가 링크면 git 이 블록과 무관하게 판정을 거부하므로 지금 저장소 그대로 물어도 결과가 같다.
  if (dirs.some(isLink)) return isIgnored(root, relPath);

  const gitDir = must('git', ['rev-parse', '--absolute-git-dir'], { cwd: root });
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'issue-ignore-'));
  // git 은 일반 파일이 아닌 .gitignore(심볼릭 링크·디렉터리)를 읽지 않는다. 링크를 옮기면 ensureIgnoreBlock 이 저장소 파일까지 고치므로 건너뛴다.
  const copyContent = (rel) => {
    const from = path.join(root, rel);
    if (!lstatIfPresent(from)?.isFile()) return;
    mkdirSync(path.dirname(path.join(sandbox, rel)), { recursive: true });
    writeFileSync(path.join(sandbox, rel), readFileSync(from));
  };
  try {
    if (!isLink('.gitignore')) {
      copyContent('.gitignore');
      ensureIgnoreBlock(sandbox);
    }
    for (const dir of dirs) copyContent(`${dir}/.gitignore`);
    const args = [`--git-dir=${gitDir}`, `--work-tree=${sandbox}`, 'check-ignore', '-q', '--', relPath];
    return git(args, { cwd: sandbox }).code === 0;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ 표시 */

/** 저장소 웹 주소. slug 를 못 알아내면 null. */
export function repoWebUrl(root) {
  const slug = repoSlug(root)?.nameWithOwner;
  return slug ? `https://github.com/${slug}` : null;
}

export function issueUrl(root, number) {
  const base = repoWebUrl(root);
  return base ? `${base}/issues/${number}` : null;
}

export function prUrl(root, number) {
  const base = repoWebUrl(root);
  return base ? `${base}/pull/${number}` : null;
}

/** 마크다운 링크. url 이 없으면 설명만 남긴다 — 깨진 링크를 만들지 않는다. */
export function mdLink(text, url) {
  return url ? `[${text}](${url})` : String(text);
}

/**
 * 워크트리 경로가 저장소 안에 있는지 밖에 있는지를 실제 경로로 판별한다.
 *
 * 설정값(`worktree.layout`)이 아니라 경로를 믿는다. 설정은 새로 만들 때만 쓰이고,
 * 이미 있는 워크트리는 그때의 설정으로 만들어졌을 수 있다.
 */
export function detectLayoutFromPath(root, wtPath) {
  const rel = path.relative(canonical(root), canonical(wtPath));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? 'children' : 'sibling';
}

/**
 * 심볼릭 링크를 푼 절대 경로.
 *
 * macOS 의 `/tmp` → `/private/tmp` 처럼 같은 폴더가 두 이름을 갖는 경우가 있다.
 * 한쪽만 풀린 상태로 비교하면 저장소 안에 있는 워크트리를 바깥이라고 판정한다.
 */
function canonical(p) {
  const abs = path.resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * 터미널에서 `ctrl+클릭` 으로 열리는 형태의 워크트리 경로를 만든다.
 *
 *   children  저장소 안  → 상대 경로   .issue/worktrees/59-tab-active-state
 *   sibling   저장소 밖  → 절대 경로   /Users/me/work/repo-issue-59
 *
 * sibling 을 상대 경로로 적으면 `../` 가 붙어 없는 경로로 열린다. 그래서 절대 경로를 쓴다.
 */
export function worktreeDisplayPath(root, wtPath) {
  const anchor = mainCheckout(root) ?? root;
  const abs = canonical(wtPath);
  if (detectLayoutFromPath(anchor, abs) === 'sibling') return abs;
  return path.relative(canonical(anchor), abs).split(path.sep).join('/');
}

/* --------------------------------------------------------------- 문자열 */

export function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function prefixFromLabels(labels = []) {
  // status 라벨은 브랜치 prefix 결정에 관여하지 않는다. 두 축은 직교다.
  const types = typeLabels(labels);
  for (const [re, prefix] of LABEL_PREFIX) {
    if (types.some((l) => re.test(l))) return prefix;
  }
  return 'fix';
}

/* ----------------------------------------------------------------- 라벨 */

export function isStatusLabel(name) {
  return /^status:/i.test(String(name ?? ''));
}

export function ensureInitialStatusLabel(listLabels, createLabel) {
  const label = 'status:open';
  const exists = () => {
    try { return listLabels(label).some(item => item.name === label); }
    catch (error) { throw new Error(`${label} 라벨 조회 실패: ${redact(error.message)}`); }
  };
  if (exists()) return;
  try { createLabel(label, STATUS_LABELS[label]); }
  catch (error) {
    if (!/already exists/i.test(error.message)) throw new Error(`${label} 라벨 생성 실패: ${redact(error.message)}`);
    if (!exists()) throw new Error(`중복 응답 뒤 정확한 이름의 ${label} 라벨을 찾지 못했다. 저장소 라벨의 대소문자를 확인한다.`);
  }
}

/** status 를 걸러낸 성격 라벨만 남긴다. */
export function typeLabels(labels = []) {
  return labels.filter((l) => !isStatusLabel(l));
}

/** "plan", "status:plan", "STATUS:PLAN" 을 모두 정규 이름으로 바꾼다. 모르면 null. */
export function resolveStatus(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  const full = s.startsWith('status:') ? s : `status:${s}`;
  return STATUS_ORDER.includes(full) ? full : null;
}

/** "59", "#59", GitHub 이슈 URL, Jira 키("ACME-59")에서 번호를 뽑는다. */
/** 본문 `## 선행 이슈` 섹션의 이슈 번호를 순서대로 뽑는다. 섹션이 없거나 `없음` 이면 빈 배열. */
export function predecessorNumbers(body) {
  return sectionIssueNumbers(body, '선행 이슈');
}

/** 본문 `## 후행 이슈` 섹션의 이슈 번호. 줄 규칙은 predecessorNumbers 와 같다. */
export function successorNumbers(body) {
  return sectionIssueNumbers(body, '후행 이슈');
}

export function relationMarkdown(body) {
  return [...markdownLines(body, { hideComments: true })].map(({ line, code }) => code ? '' : line).join('\n');
}

function sectionIssueNumbers(body, title) {
  const lines = relationMarkdown(body).split(/\r?\n/);
  const at = lines.findIndex((line) => new RegExp(`^##\\s+${title}\\s*$`).test(line));
  if (at < 0) return [];
  const numbers = [];
  for (const line of lines.slice(at + 1)) {
    if (/^ {0,3}#{1,2}\s/.test(line)) break;
    const m = line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?\[?#(\d+)\b/);
    if (m && !numbers.includes(Number(m[1]))) numbers.push(Number(m[1]));
  }
  return numbers;
}

/** gh issue view 는 PR 번호도 실패 없이 읽는다. 이슈와는 url 이 /pull/N 으로 끝나는 것만 다르다. */
export function isPullRequestUrl(url) {
  return /\/pull\/\d+$/.test(String(url ?? ''));
}

/**
 * 트래커 이슈가 끝났는지. 닫혔거나 `status:close` 라벨이면 끝난 것이다.
 * PR 번호는 이슈가 아니므로 merge 했든 merge 없이 닫혔든 끝난 선행으로 보지 않는다.
 */
export function isIssueDone(issue) {
  if (isPullRequestUrl(issue?.url)) return false;
  return String(issue?.state ?? '').toUpperCase() === 'CLOSED'
    || (issue?.labels ?? []).some((label) => (label?.name ?? label) === 'status:close');
}

/**
 * 닫은 이슈를 `## 선행 이슈` 에 적었거나 Blocked by 로 건 열린 이슈를 찾고, 착수 게이트(evaluateGate)로 ready 를 판정한다.
 * 본문 검색은 번호가 언급된 이슈를 넓게 잡고 선행 섹션으로 다시 거른다. Blocked by 는 닫은 이슈의 blocking 목록이다.
 * 반환: { ok, issue, candidates: [{ number, title, url, predecessors: [{ number | url, done }], reasons, ready }], ready: [번호] }
 */
export function unblockedSuccessors(tracker, number, { limit = 100 } = {}) {
  const n = Number(number);
  const t = memoTracker(tracker);
  const list = tracker.issueList({
    state: 'open', limit, search: `"#${n}" in:body`, fields: 'number,title,url,body,state,labels',
  });
  if (!list) return { ok: false, issue: n, candidates: [], ready: [], err: '열린 이슈 검색 실패' };
  const rel = t.issueRelations(n);
  if (rel.error) return { ok: false, issue: n, candidates: [], ready: [], err: `#${n} 관계 조회 실패: ${rel.error}` };
  const found = new Map();
  for (const item of list) if (predecessorNumbers(item.body).includes(n)) found.set(Number(item.number), item);
  const home = String(rel.relations?.url ?? '').replace(/\/issues\/\d+$/, '');
  for (const node of rel.relations?.blocking.nodes ?? []) {
    const sameRepo = !node.url || !home || node.url.startsWith(`${home}/`);
    if (sameRepo && String(node.state).toUpperCase() === 'OPEN' && !found.has(node.number)) found.set(node.number, node);
  }
  const candidates = [...found.values()].sort((a, b) => a.number - b.number).map((item) => {
    const gate = evaluateGate(t, item.number);
    return {
      number: Number(item.number), title: item.title, url: item.url,
      predecessors: gate.blockers, reasons: gate.reasons.map((r) => r.code), ready: gate.gate === 'ready',
    };
  });
  return { ok: true, issue: n, candidates, ready: candidates.filter((c) => c.ready).map((c) => c.number) };
}

/**
 * roots 에서 선행(본문 `## 선행 이슈` ∪ GitHub Blocked by)을 따라 닿는 이슈를 트래커에서 읽어 의존 그래프를 만든다.
 * 정본은 이슈 본문과 트래커의 관계이고 그래프는 매번 계산하는 값이다(ADR-020).
 * 노드: { status, predecessors, external?, reasons? }. status 는 done | open | missing(없는 번호) | not-issue(PR 번호) | unknown(조회 실패).
 * external 은 끝나지 않은 다른 저장소 blocker URL, reasons 는 착수 게이트의 관계 사유(HAS_OPEN_SUB_ISSUES·PARENT_*·UNVERIFIED)다.
 * 열린 이슈 자신의 관계를 확인하지 못하면 그 노드는 unknown 이다. 조상만 확인하지 못하면 open 이되 UNVERIFIED 사유로 ready 가 아니다.
 * 끝난 이슈는 선행 없는 노드로 둔다. 지난 기록의 순환·빠진 번호가 지금 순서를 막지 않게 한다.
 */
export function dependencyGraph(tracker, roots) {
  const t = memoTracker(tracker);
  const graph = new Map();
  const queue = roots.map(Number);
  while (queue.length) {
    const n = queue.shift();
    if (graph.has(n)) continue;
    const found = t.issueLookup(n);
    if (!found.issue) {
      let status = 'unknown';
      if (found.missing) status = 'missing';
      else if (found.notIssue) status = 'not-issue';
      graph.set(n, { status, predecessors: [] });
      continue;
    }
    if (isIssueDone(found.issue)) {
      graph.set(n, { status: 'done', predecessors: [] });
      continue;
    }
    const facts = relationFacts(t, n, found.issue);
    const unverified = facts.reasons.filter((r) => r.code === 'UNVERIFIED');
    const held = facts.reasons.filter((r) => r.code !== 'UNVERIFIED');
    // 자기 관계(선행 목록)를 확인하지 못했을 때만 unknown 이다. 조상만 확인하지 못했으면 선행은 확실하므로
    // open 으로 두고 UNVERIFIED 사유로 ready 에서 뺀다(scheduler 의 merge 순서는 선행만 본다).
    const node = { status: unverified.some((r) => !r.ancestor) ? 'unknown' : 'open', predecessors: facts.numbers };
    const external = facts.external.filter((e) => String(e.state).toUpperCase() !== 'CLOSED').map((e) => e.url);
    if (external.length) node.external = external;
    if (held.length || unverified.length) node.reasons = [...held, ...unverified].map((r) => ({ code: r.code, detail: r.detail, issues: r.issues }));
    graph.set(n, node);
    queue.push(...facts.numbers);
  }
  return graph;
}

/**
 * 의존 그래프를 판정한다. done 이 아닌 선행(open·missing·not-issue·unknown)은 모두 후행을 막는다.
 * 끝나지 않은 다른 저장소 blocker(external)나 관계 사유(reasons)가 있는 열린 이슈도 ready 가 아니라 blocked 다.
 * order 는 선행이 항상 앞에 오는 위상 정렬이고(동률은 번호 순), 순환이 있으면 null 이다.
 */
export function analyzeDependencies(graph, roots = [...graph.keys()]) {
  const numbers = [...graph.keys()].sort((a, b) => a - b);
  const withStatus = (status) => numbers.filter((n) => graph.get(n).status === status);
  const blocked = [];
  const ready = [];
  for (const n of numbers) {
    const node = graph.get(n);
    if (node.status !== 'open') continue;
    const waitingOn = node.predecessors.filter((p) => graph.get(p)?.status !== 'done');
    const extra = {
      ...(node.external?.length ? { external: node.external } : {}),
      ...(node.reasons?.length ? { reasons: node.reasons.map((r) => r.code) } : {}),
    };
    if (waitingOn.length || Object.keys(extra).length) blocked.push({ number: n, waitingOn, ...extra });
    else ready.push(n);
  }
  const cycles = dependencyCycles(graph);
  return {
    nodes: numbers.length,
    edges: numbers.reduce((sum, n) => sum + graph.get(n).predecessors.length, 0),
    missing: withStatus('missing'),
    notIssue: withStatus('not-issue'),
    unknown: withStatus('unknown'),
    // 관계를 확인하지 못한 노드와, 확인하려면 더 읽어야 하는 이슈 번호(조상 등). watchdog 이 facts 를 보충할 때 쓴다.
    unverified: numbers.filter((n) => graph.get(n).reasons?.some((r) => r.code === 'UNVERIFIED')).map((n) => ({
      number: n,
      issues: [...new Set(graph.get(n).reasons.filter((r) => r.code === 'UNVERIFIED').flatMap((r) => r.issues))].sort((a, b) => a - b),
    })),
    cycles,
    blocked,
    ready,
    transitive: Object.fromEntries(roots.map((n) => [n, transitivePredecessors(graph, n)])),
    order: cycles.length ? null : topologicalOrder(graph, numbers),
  };
}

/** n 이 직간접으로 기다리는 이슈 번호. 순환에 들어 있으면 n 자신도 나온다. */
export function transitivePredecessors(graph, n) {
  const seen = new Set();
  const stack = [...(graph.get(n)?.predecessors ?? [])];
  while (stack.length) {
    const k = stack.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    stack.push(...(graph.get(k)?.predecessors ?? []));
  }
  return [...seen].sort((a, b) => a - b);
}

/** 강한 연결 요소(Tarjan) 중 둘 이상이 묶였거나 자기 자신을 선행으로 둔 것. 각 순환은 번호 순. */
function dependencyCycles(graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];
  const visit = (n) => {
    index.set(n, index.size);
    low.set(n, index.get(n));
    stack.push(n);
    onStack.add(n);
    for (const p of graph.get(n).predecessors) {
      if (!graph.has(p)) continue;
      if (!index.has(p)) {
        visit(p);
        low.set(n, Math.min(low.get(n), low.get(p)));
      } else if (onStack.has(p)) {
        low.set(n, Math.min(low.get(n), index.get(p)));
      }
    }
    if (low.get(n) !== index.get(n)) return;
    const members = [];
    let k;
    do {
      k = stack.pop();
      onStack.delete(k);
      members.push(k);
    } while (k !== n);
    if (members.length > 1 || graph.get(n).predecessors.includes(n)) cycles.push(members.sort((a, b) => a - b));
  };
  for (const n of [...graph.keys()].sort((a, b) => a - b)) if (!index.has(n)) visit(n);
  return cycles.sort((a, b) => a[0] - b[0]);
}

function topologicalOrder(graph, numbers) {
  const waiting = new Map(numbers.map((n) => [n, graph.get(n).predecessors.filter((p) => graph.has(p)).length]));
  const successors = new Map(numbers.map((n) => [n, []]));
  for (const n of numbers) for (const p of graph.get(n).predecessors) successors.get(p)?.push(n);
  const order = [];
  let free = numbers.filter((n) => waiting.get(n) === 0);
  while (free.length) {
    const n = free.shift();
    order.push(n);
    for (const s of successors.get(n)) {
      waiting.set(s, waiting.get(s) - 1);
      if (waiting.get(s) === 0) free = [...free, s].sort((a, b) => a - b);
    }
  }
  return order;
}

export function parseIssueNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  const url = s.match(/\/issues\/(\d+)/);
  if (url) return Number(url[1]);
  const m = s.match(/^#?(\d{1,6})$/);
  if (m) return Number(m[1]);
  const jira = s.match(/^[A-Za-z][A-Za-z0-9_]*-(\d{1,6})$/);
  return jira ? Number(jira[1]) : null;
}

/**
 * 브랜치 이름에서 이슈 번호를 추론한다. (fix/59-foo → 59)
 *
 * 숫자 앞은 `/` 또는 `_` 또는 문자열 시작만 인정한다.
 * `-` 를 인정하면 `worktree-cc-20260726-044434-14199` 같은 타임스탬프 브랜치에서
 * 엉뚱한 숫자를 이슈 번호로 집어내고, 그대로 두면 없는 이슈에 코멘트하거나
 * 남의 이슈를 close 하는 사고로 이어진다.
 */
export function inferIssue(branch) {
  if (!branch) return null;
  const m = branch.match(/(?:^|[/_])(\d{1,6})(?:[-_/]|$)/);
  return m ? m[1] : null;
}

/** 이슈 번호가 없을 때도 안정적인 작업 키를 만든다. */
export function evidenceKey(args, branch) {
  if (args && Object.hasOwn(args, 'issue')) {
    const n = parseIssueNumber(args.issue);
    if (!n) fail(`INVALID_REQUEST: --issue 는 이슈 번호여야 한다: ${args.issue ?? '(없음)'}`);
    return { key: String(n), issue: String(n) };
  }
  const issue = inferIssue(branch);
  if (issue) return { key: String(issue), issue: String(issue) };
  const slug = (branch || 'detached').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return { key: `no-issue-${slug || 'work'}`, issue: null };
}

/* ------------------------------------------------------------------ 경로 */

export function workspaceDir() {
  return WORKSPACE_DIR;
}

/**
 * 이슈 작업 디렉터리. `.issue/<key>`
 * `.issue/<key>` 가 없고 구 `.issue-start/<key>` 만 있으면 후자를 돌려주고 1회 경고한다.
 */
let legacyWarned = false;
export function issueDir(root, key) {
  const next = path.resolve(root, WORKSPACE_DIR, String(key));
  if (existsSync(next)) return next;
  const legacy = path.resolve(root, LEGACY_WORKSPACE_DIR, String(key));
  if (existsSync(legacy)) {
    if (!legacyWarned) {
      legacyWarned = true;
      console.error(`! ${LEGACY_WORKSPACE_DIR}/ 는 폐기 예정이다. \`node issue-start.mjs migrate\` 를 실행한다.`);
    }
    return legacy;
  }
  return next;
}

/** 증거 디렉터리 절대경로. `.issue/<key>/evidence` */
export function evidenceDir(root, key) {
  return path.join(issueDir(root, key), 'evidence');
}

/** git 명령에 넘길 저장소 상대 증거 경로. */
export function evidenceRel(root, key) {
  return path.relative(root, evidenceDir(root, key)).split(path.sep).join('/');
}

const IMAGE_EVIDENCE_EXT = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif']);
// 로그인 세션·자격 증명을 담는 json 이름의 끝말. token-usage.json 처럼 내용이 다른 증거가 걸리지 않게 끝말만 본다.
const SESSION_JSON_STEM = /(^|[-_.])(auth|auth-?state|storage-?state|state|sessions?|cookies?|cookie-?jar|credentials?|creds?|secrets?|tokens?)$/i;
const SESSION_JSON_MAX_BYTES = 5_000_000;

/** 로그인 세션 json 인지 본다. 이름이 달라도 Playwright storageState 모양(cookies·origins 배열)이면 세션으로 본다. */
function isSessionJson(full, name) {
  const ext = path.extname(name);
  if (ext.toLowerCase() !== '.json') return false;
  if (SESSION_JSON_STEM.test(path.basename(name, ext))) return true;
  try {
    if (statSync(full).size > SESSION_JSON_MAX_BYTES) return false;
    const body = JSON.parse(readFileSync(full, 'utf8'));
    return Array.isArray(body?.cookies) || Array.isArray(body?.origins);
  } catch {
    return false;
  }
}

/** 이미지 증거인지 본다. GitHub 첨부 업로드는 이 파일만 대상으로 한다. */
export function isImageEvidence(file) {
  return IMAGE_EVIDENCE_EXT.has(path.extname(file).toLowerCase());
}

/** issue-end 가 증거 폴더 바로 아래에 두는 작업 파일. PR 본문 원고라 증거가 아니다. */
export const EVIDENCE_WORK_FILES = Object.freeze(['pr-body.md']);

/** 저장소 기준 경로가 `.issue/<key>/evidence/` 바로 아래의 작업 파일인지. */
export function isEvidenceWorkFile(rel) {
  const parts = rel.split('/');
  return parts.length === 4 && parts[0] === WORKSPACE_DIR && parts[2] === 'evidence' && EVIDENCE_WORK_FILES.includes(parts[3]);
}

/**
 * `git status --porcelain -uall` 줄 중 untracked 작업 파일의 경로. 코드 변경도 증거도 아니다.
 * candidates·cleanup·context 가 같은 규칙으로 판정한다. `-uall` 이 아니면 폴더째 한 줄로 접혀 걸러지지 않는다.
 */
export function issueWorkFiles(lines) {
  return lines.filter((line) => line.startsWith('?? ') && isEvidenceWorkFile(line.slice(3))).map((line) => line.slice(3));
}

/**
 * 증거 폴더에서 업로드·커밋·미러 대상 파일을 모은다.
 * 로그인 세션 파일이 섞이지 않도록 숨김 항목(.auth.json 등)과 세션 json 은 건너뛴다. 작업 파일(EVIDENCE_WORK_FILES)도 뺀다.
 * 재현 스크립트 같은 그 밖의 증거 파일은 그대로 남긴다.
 */
export function listEvidence(root, key) {
  const base = evidenceDir(root, key);
  const files = [];
  const walk = (p) => {
    if (!existsSync(p)) return;
    for (const e of readdirSync(p, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else if (isSessionJson(full, e.name)) continue;
      else {
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (!isEvidenceWorkFile(rel)) files.push(rel);
      }
    }
  };
  walk(base);
  return files.sort();
}

/**
 * before·after 가 둘 다 있거나, 둘 다 없고 리포트(comment.md)만 있으면 증거가 완결이다.
 * 문서·설정 이슈는 캡처 없이 리포트로 근거를 남긴다. issue-end 와 issue-merge 가 이 판정만 쓴다.
 */
export function evidenceSummary(root, key) {
  const files = listEvidence(root, key);
  const before = files.filter((f) => f.includes('/before/')).length;
  const after = files.filter((f) => f.includes('/after/')).length;
  const hasComment = files.some((f) => f.endsWith('/comment.md'));
  return {
    total: files.length,
    before,
    after,
    hasComment,
    complete: (before > 0 && after > 0) || (before === 0 && after === 0 && hasComment),
    files,
  };
}

/**
 * 증거 파일을 파일 단위로 강제 스테이징한다. 폴더 단위로 넣으면 .gitignore 의 세션 파일 제외가 무력화된다.
 * 디스크에서 사라진 추적 중 증거 파일은 삭제로 스테이징한다(폴더 단위 add 가 하던 동작을 유지).
 */
export function stageEvidence(root, key, files, cwd = root) {
  const add = git(['add', '-f', '--', ...files, '.gitignore'], { cwd });
  if (add.code !== 0) return add;
  const tracked = git(['ls-files', '-z', '--', evidenceRel(root, key)], { cwd }).out.split('\0');
  const gone = tracked.filter((f) => f && !existsSync(path.join(cwd, f)));
  return gone.length ? git(['rm', '--cached', '-q', '--', ...gone], { cwd }) : add;
}

/** 루트 .gitignore 에 `.issue` 블록이 이미 있는지. */
export function hasIgnoreBlock(root) {
  const file = path.join(root, '.gitignore');
  return existsSync(file) && readFileSync(file, 'utf8').includes(IGNORE_MARKER);
}

/**
 * 프로젝트 .gitignore 에 `.issue` 블록을 보장한다.
 * 구 `.issue-start` 줄과 구 issue-end 예외 블록은 함께 정리한다.
 */
export function ensureIgnoreBlock(root) {
  const file = path.join(root, '.gitignore');
  let body = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (body.includes(IGNORE_MARKER)) return false;

  const legacy = new Set([
    LEGACY_WORKSPACE_DIR,
    `${LEGACY_WORKSPACE_DIR}/`,
    '# issue-end evidence (must stay committed so issue comments render)',
    `!${LEGACY_EVIDENCE_DIR}/`,
    `!${LEGACY_EVIDENCE_DIR}/**`,
  ]);
  const kept = body.split('\n').filter((line) => !legacy.has(line.trim()));
  body = kept.join('\n').replace(/\n{3,}$/, '\n\n');
  if (body && !body.endsWith('\n')) body += '\n';

  writeFileSync(file, `${body}\n${IGNORE_BLOCK.join('\n')}\n`, 'utf8');
  return true;
}

/* --------------------------------------------------------------- settings */

/** 사용자 환경 설정의 정본. 기존 ~/.issue-plugin 은 한 번만 읽어 이곳으로 복사한다. */
export const SETTINGS_DIR = path.join(os.homedir(), '.issue');
export const SETTINGS_PATH = path.join(SETTINGS_DIR, 'settings.json');
export const LEGACY_SETTINGS_PATH = path.join(os.homedir(), '.issue-plugin', 'settings.json');

/**
 * persist: false 면 legacy 를 옮기지 않고 그 자리에서 읽는다. dry-run 이 홈 디렉터리를 바꾸지 않게 한다.
 * JSON 이 깨진 파일은 SettingsError 로 멈춘다. {} 로 읽으면 승인 설정이 기본값으로 풀린다.
 */
export function readIssueSettings({ persist = true } = {}) {
  if (!persist && !existsSync(SETTINGS_PATH) && settingsFileExists(LEGACY_SETTINGS_PATH)) {
    return readSettingsFile(LEGACY_SETTINGS_PATH);
  }
  if (persist) adoptLegacySettings();
  return readSettingsFile(SETTINGS_PATH);
}

/**
 * 기존 내용에 patch 를 중첩 병합해 저장한다. 호출부는 바꿀 키만 넘긴다.
 * gh-setup 이 같은 파일을 쓰므로 사용자 설정 lock(global-user-settings) 안에서 다시 읽고 쓴다.
 */
export function writeIssueSettings(patch) {
  adoptLegacySettings();
  return updateSettingsFile(SETTINGS_PATH, patch, [{ scope: 'global-user-settings' }]);
}

function adoptLegacySettings() {
  if (existsSync(SETTINGS_PATH) || !settingsFileExists(LEGACY_SETTINGS_PATH)) return;
  if (copySettingsIfAbsent(LEGACY_SETTINGS_PATH, SETTINGS_PATH)) {
    console.error(`! 기존 설정을 ${SETTINGS_PATH} 로 한 번 옮겼다.`);
  }
}

/* ------------------------------------------------------- 프로젝트 settings */

/**
 * 저장소별 설정. 위치는 repoSettingsLocation 이 정한다(보통 `<주 체크아웃>/.issue/settings.json`).
 *
 * 홈 설정(`~/.issue/settings.json`)은 "사용자가 보통 어떻게 하는가"를 담고,
 * 이 파일은 "이 저장소에서는 실제로 무엇을 쓰는가"를 담는다. 저장소 쪽이 우선이다.
 *
 * 저장소에 하나만 둔다. 링크된 워크트리에서 불러도 같은 파일을 읽고 쓴다.
 * 워크트리마다 따로 두면 `base --set` 기록을 못 보고 기준 브랜치를 다시 판별해 서로 어긋난다.
 */
export function projectSettingsPath(root) {
  return repoSettingsLocation(root).file;
}

export function readProjectSettings(root) {
  if (!root) return {};
  return readSettingsFile(projectSettingsPath(root));
}

/**
 * 기존 내용에 patch 를 중첩 병합해 저장한다. 같은 저장소의 워크트리끼리는 shared-settings lock 으로 줄 세운다.
 *
 * `.issue/settings.json` 이 실제로 무시되는지 확인한 뒤에만 쓴다.
 * 무시되지 않는 상태에서 쓰면 사용자의 커밋에 설정 파일이 딸려 들어간다.
 *
 * ensureIgnored: false 면 `.gitignore` 를 건드리지 않고, 이미 무시 중일 때만 기록한다.
 */
export function writeProjectSettings(root, patch, { ensureIgnored = true } = {}) {
  if (!root) return null;
  const { file, checkout } = repoSettingsLocation(root);
  if (checkout && !isIgnored(checkout, PROJECT_SETTINGS_REL)) {
    if (!ensureIgnored) return null;
    ensureIgnoreBlock(checkout);
    if (!isIgnored(checkout, PROJECT_SETTINGS_REL)) {
      console.error(`! ${PROJECT_SETTINGS_REL} 이 .gitignore 에 걸리지 않아 설정을 기록하지 않는다.`);
      return null;
    }
  }
  return updateSettingsFile(file, patch, [{ scope: 'shared-settings' }], { cwd: root });
}

/**
 * 설정 키 하나를 명시적 override → 저장소 설정 → 사용자 설정 → 기본값 순서로 정한다.
 * 결과는 { value, source: 'override'|'repo'|'user'|'default', file? }. 값이 스키마에 맞지 않으면 SettingsError.
 * override 가 있으면 파일을 읽지 않는다. 손상된 설정이 명시적 값을 막지 않게 한다.
 * 정책 키의 override 는 안전값만 허용되므로 파일에 안전값이 있는지 볼 필요가 없다.
 * settings 를 넘기면 파일을 읽지 않고 그 객체 하나를 사용자 설정으로 본다.
 * persist 면 legacy 사용자 설정을 ~/.issue 로 옮긴 뒤 읽는다(readIssueSettings 와 같다).
 */
export function resolveSetting(key, { root, projectFile, override, settings, persist = false } = {}) {
  if (override != null) return resolveSettingValue(key, { override });
  const user = settings ?? readIssueSettings({ persist });
  if (!settings && root) projectFile ??= projectSettingsPath(root);
  const sources = settings ? [{ source: 'user', file: 'settings', settings }] : [
    ...(projectFile ? [{ source: 'repo', file: projectFile, settings: readSettingsFile(projectFile) }] : []),
    {
      source: 'user',
      file: !existsSync(SETTINGS_PATH) && existsSync(LEGACY_SETTINGS_PATH) ? LEGACY_SETTINGS_PATH : SETTINGS_PATH,
      settings: user,
    },
  ];
  return resolveSettingValue(key, { override, sources });
}

/**
 * resolveSetting 과 같지만 허용되지 않는 값이면 던지지 않고 { value: null, source: 'invalid', error } 를 돌려준다.
 * 잘못된 값을 미설정처럼 다루고 기본값이나 질문으로 넘어가는 reader 가 쓴다. 손상·읽기 오류는 그대로 던진다.
 */
/** 경고 뒤 계속하는 caller 용. SETTINGS_INVALID 의 '다시 실행한다' 조치는 그 경로에서 맞지 않아 떼고, 나머지 오류는 그대로 둔다. */
export function continueError(error) {
  return error instanceof SettingsError && error.code === 'SETTINGS_INVALID'
    ? new SettingsError(error.code, error.file, error.detail)
    : error;
}

export function resolveSettingOrInvalid(key, opts) {
  try {
    return resolveSetting(key, opts);
  } catch (error) {
    if (error instanceof SettingsError && error.code === 'SETTINGS_INVALID') {
      return { value: null, source: 'invalid', error: continueError(error) };
    }
    throw error;
  }
}

const warnedRepoOnly = new Set();

/**
 * 사용자 설정에서만 읽는 하위 키(접속 설정)가 저장소 설정에 있으면 반영되지 않는다고 알린다.
 * 저장소 설정을 읽지 못하면 조용히 넘어간다. 그 오류는 같은 파일을 읽는 type 해석이 알린다.
 */
export function warnRepoOnlyKeys(root, section, keys, projectFile) {
  if (!root && !projectFile) return;
  let repo;
  try {
    projectFile ??= projectSettingsPath(root);
    repo = readSettingsFile(projectFile)[section];
  } catch {
    return;
  }
  const found = keys.filter((k) => repo?.[k] != null).map((k) => `${section}.${k}`);
  if (!found.length) return;
  // overview 처럼 한 명령이 트래커를 여러 번 만들어도 같은 경고는 한 번만 낸다.
  const message = `! ${projectFile} 의 ${found.join(', ')} 는 읽지 않는다. 접속 설정은 사용자 설정(${SETTINGS_PATH})에 둔다.`;
  if (warnedRepoOnly.has(message)) return;
  warnedRepoOnly.add(message);
  console.error(message);
}

/** 사용자가 보통 쓰는 기본 브랜치. 미결정이면 null — 호출부가 1회만 물어야 한다. */
export function getDefaultBaseBranch(opts) {
  const branch = readIssueSettings(opts).git?.defaultBaseBranch;
  return typeof branch === 'string' && branch ? branch : null;
}

export function setDefaultBaseBranch(branch) {
  if (!branch || typeof branch !== 'string') fail(`기본 브랜치 이름이 필요하다: ${branch}`);
  return writeIssueSettings({ git: { defaultBaseBranch: branch, decidedAt: new Date().toISOString() } });
}

/**
 * 미결정이거나 허용되지 않는 값이면 null. 호출부가 AskUserQuestion 으로 1회만 물어야 한다.
 * 답은 사용자 설정에 저장되므로, 저장소 설정의 잘못된 값은 고칠 파일을 경고로 알린다.
 */
export function getWorktreeLayout({ root, override, persist } = {}) {
  const { value, error } = resolveSettingOrInvalid('worktree.layout', { root, override, persist });
  if (error) console.error(`! ${error.message} — 배치를 다시 정해야 한다. 이 파일의 값을 고치거나 지운다.`);
  return value ?? null;
}

export function setWorktreeLayout(layout) {
  if (!WORKTREE_LAYOUTS.includes(layout)) {
    fail(`알 수 없는 워크트리 배치: ${layout} (가능: ${WORKTREE_LAYOUTS.join(', ')})`);
  }
  return writeIssueSettings({ worktree: { layout, decidedAt: new Date().toISOString() } });
}

export function getSubagentModel(flavor) {
  const configured = readIssueSettings().issue?.subagentModel ?? {};
  const defaults = { claude: 'haiku', codex: 'gpt-6.1-terra' };
  return configured[flavor] ?? defaults[flavor] ?? null;
}

/**
 * 워크트리 경로를 settings 에 따라 결정한다.
 *
 *   sibling  : <repo 부모>/<repo>-issue-<번호>
 *   children : <repo>/.issue/worktrees/<번호>-<slug>
 *
 * layout 이 미결정이면 null 을 돌려준다. 호출부가 사용자에게 물어야 한다.
 */
export function resolveWorktreePath(root, number, slug, layout = getWorktreeLayout({ root })) {
  // 모르는 값(예: 폐기된 `nested`)은 조용히 sibling 으로 떨어뜨리지 않는다.
  // 사용자가 기대한 위치와 다른 곳에 워크트리가 생기는 것이 더 나쁘다.
  if (!WORKTREE_LAYOUTS.includes(layout)) return null;
  if (layout === 'children') {
    const slugText = slug ? slugify(slug) : '';
    const name = slugText ? `${number}-${slugText}` : String(number);
    return path.join(root, WORKSPACE_DIR, 'worktrees', name);
  }
  return path.join(path.dirname(root), `${path.basename(root)}-issue-${number}`);
}

/* --------------------------------------------------------------- 증거 미러 */

/** 증거 캡처 형식. secret 검사가 읽지 못해도 미러를 막지 않는 유일한 파일이다. 확장자와 파일 시그니처가 모두 맞아야 한다. */
const EVIDENCE_IMAGE = [
  { ext: /\.webp$/i, sig: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { ext: /\.png$/i, sig: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: /\.jpe?g$/i, sig: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: /\.gif$/i, sig: (b) => /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')) },
];

function isEvidenceImage(dir, rel) {
  const kind = EVIDENCE_IMAGE.find(({ ext }) => ext.test(rel));
  if (!kind) return false;
  try {
    return kind.sig(readFileSync(path.join(dir, rel)));
  } catch {
    return false;
  }
}

/**
 * 기본 브랜치 사본에 증거 파일만 담은 커밋을 만든다.
 *
 * 사용자의 작업 트리를 건드리지 않으려고 임시 detached 워크트리에서 수행한다.
 * push 가 base 에서 거부되면 evidence/issue-<n> 브랜치로 폴백한다
 * (이 경우 이미지 URL 기준이 base 가 아니므로 호출부가 코멘트에 그 사실을 남겨야 한다).
 * 폴백 브랜치가 이미 있으면 그 위에 커밋을 쌓아 이전 증거 커밋을 지우지 않는다(#212).
 * push 는 ls-remote 로 직접 읽은 원격 SHA 를 명시한 lease 라서, 그 사이 원격이 바뀌면 덮어쓰지 않는다.
 * push 전에 미러 커밋을 secretCheck(commit-check 의 scanMirror)로 검사한다. 검출이 있거나 scanner 가 돌지
 * 못했으면 held(SUSPECTED_SECRET), 이미지가 아닌 파일을 읽지 못했으면 held(UNSCANNED_FILE)로 push 하지 않는다.
 * issue-common 은 commit-check 사본이 없는 스킬에도 실리므로 검사 함수를 호출부가 넘긴다.
 */
export function mirrorEvidence({ root, key, issue, push = false, base: explicitBase, extraFiles = [], secretCheck }) {
  const files = [...new Set([...listEvidence(root, key), ...extraFiles])];
  if (files.length === 0) fail(`증거 파일이 없다: ${evidenceRel(root, key)}`);
  if (push && typeof secretCheck !== 'function') fail('증거 미러 push 에는 secret 검사(secretCheck)가 필요하다.');

  const base = detectBase(root, 'origin', explicitBase);
  const tmp = path.join(os.tmpdir(), `issue-mirror-${key}-${process.pid}`);
  const tmpBranch = `issue-mirror/${key}`;
  const result = { base, mirrorRef: null, pushed: false, fallback: false, files };
  // 받아오기·임시 워크트리·임시 브랜치는 Git 공용 디렉터리를 바꾼다. push 는 lock 밖이다(#320).
  const gitAdmin = (fn) => withLocks([{ scope: 'git-admin' }], fn, { cwd: root, operation: 'evidence-mirror' });

  const add = gitAdmin(() => {
    const fetched = git(['fetch', 'origin', base, '--prune'], { cwd: root });
    if (fetched.code !== 0) return fetched;
    const added = git(['worktree', 'add', '--detach', tmp, `origin/${base}`], { cwd: root });
    if (added.code === 0) git(['checkout', '-B', tmpBranch], { cwd: tmp });
    return added;
  });
  if (add.code !== 0) fail(`미러용 워크트리 생성 실패: ${add.err}`);

  const cleanup = () => {
    gitAdmin(() => {
      const error = removeTemporaryWorktree(root, tmp);
      if (error) console.error(`! 미러 워크트리를 지우지 못했다: ${redact(error)}`);
      else git(['branch', '-D', tmpBranch], { cwd: root });
    });
  };

  const owner = currentBranch(root);
  const ownerHold = () => {
    const rel = evidenceRel(root, key);
    const tree = git(['ls-tree', 'HEAD', '--', rel], { cwd: tmp });
    if (tree.code !== 0) throw new Error('미러 증거 트리 조회 실패');
    if (!owner) return { held: true, holdCode: 'EVIDENCE_OWNER_CONFLICT', owner: null };
    if (!tree.out) return null;
    const last = git(['log', '-1', '--format=%(trailers:key=Evidence-Branch,valueonly)', '--', rel], { cwd: tmp });
    if (last.code !== 0 || last.out.trim() !== owner) {
      return { held: true, holdCode: 'EVIDENCE_OWNER_CONFLICT', owner: last.out.trim() || null };
    }
    return null;
  };

  const commitEvidence = () => {
    for (const rel of files) {
      const src = path.join(root, rel);
      if (!existsSync(src)) continue;
      const dest = path.join(tmp, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(src, dest);
    }
    ensureIgnoreBlock(tmp);
    const a = git(['add', '-f', '--', ...files, '.gitignore'], { cwd: tmp });
    if (a.code !== 0) throw new Error(`미러 add 실패: ${a.err}`);

    if (git(['diff', '--cached', '--quiet'], { cwd: tmp }).code !== 0) {
      const subject = issue
        ? `docs(issue-${issue}): 증거 자료 ${base} 반영`
        : `docs(evidence): ${key} 증거 자료 ${base} 반영`;
      const c = git(['commit', '-m', subject, '-m', `Evidence-Branch: ${owner}`], { cwd: tmp });
      if (c.code !== 0) throw new Error(`미러 commit 실패: ${c.err || c.out}`);
      return true;
    }
    return false;
  };

  const checkEvidence = (parent) => {
    const secrets = redact(secretCheck(tmp, parent));
    result.secrets = secrets;
    if (!secrets.scanner.ran || secrets.findings.length > 0) {
      return { holdCode: 'SUSPECTED_SECRET', hint: '증거 파일에 secret 으로 보이는 내용이 있거나 검사를 끝내지 못해 push 하지 않았다. findings 의 파일에서 값을 지우거나 파일을 빼고 다시 실행한다' };
    }
    const unscanned = (secrets.scanner.notScanned ?? []).filter((file) => !isEvidenceImage(tmp, file));
    return unscanned.length > 0
      ? { holdCode: 'UNSCANNED_FILE', hint: '내용을 검사하지 못한 이미지 아닌 파일이 있어 push 하지 않았다. unscanned 의 파일을 텍스트로 바꾸거나 증거에서 빼고 다시 실행한다', unscanned }
      : null;
  };

  try {
    const parent = push ? git(['rev-parse', 'HEAD'], { cwd: tmp }).out : null;
    const ownership = ownerHold();
    if (ownership) {
      if (!push) cleanup();
      return { ...result, ...ownership };
    }
    if (!commitEvidence()) result.noChange = true;

    if (push) {
      const hold = checkEvidence(parent);
      if (hold) return { ...result, held: true, ...hold };
      const p = pushTracked(tmp, 'origin', { ref: `refs/heads/${base}`, src: 'HEAD' });
      if (p.code === 0) {
        result.mirrorRef = base;
        result.pushed = true;
        if (p.trackingError) result.trackingError = p.trackingError;
      } else {
        const evidenceBranch = issue ? `evidence/issue-${issue}` : `evidence/${key}`;
        const expected = remoteBranchHead(tmp, evidenceBranch);
        if (expected) {
          const { f, co } = gitAdmin(() => {
            const fetched = git(['fetch', '--quiet', 'origin', `refs/heads/${evidenceBranch}`], { cwd: tmp });
            return { f: fetched, co: fetched.code === 0 ? git(['checkout', '-B', tmpBranch, expected], { cwd: tmp }) : null };
          });
          if (f.code !== 0) throw new Error(`${evidenceBranch} 를 받아 오지 못했다: ${f.err}`);
          if (co.code !== 0) throw new Error(`${evidenceBranch} 위로 옮기지 못했다: ${co.err}`);
          const fallbackOwner = ownerHold();
          if (fallbackOwner) return { ...result, ...fallbackOwner };
          if (commitEvidence()) delete result.noChange;
          else result.noChange = true;
          const fallbackHold = checkEvidence(expected);
          if (fallbackHold) return { ...result, held: true, ...fallbackHold };
        }
        const p2 = leasePush(tmp, evidenceBranch, expected);
        if (p2.code !== 0) {
          throw new Error(`${base} 는 거부됐고 ${evidenceBranch} 는 원격이 ${expected ?? '(없음)'} 에서 바뀌었거나 push 가 거부돼 덮어쓰지 않았다:\n${p.err}\n${p2.err}`);
        }
        result.mirrorRef = evidenceBranch;
        result.pushed = true;
        result.fallback = true;
        result.baseRejectReason = p.err;
        if (p2.trackingError) result.trackingError = p2.trackingError;
      }
    } else {
      result.mirrorRef = `${tmpBranch} (local only)`;
      result.localWorktree = tmp;
      result.cleanupHint = `git worktree remove --force ${tmp} && git branch -D ${tmpBranch}`;
    }
  } catch (e) {
    cleanup();
    fail(e.message);
  } finally {
    if (push) cleanup();
  }

  return result;
}

/* ----------------------------------------------------------- 기본 브랜치 동기화 */

// 아래 함수들은 파일 이름과 커밋 내용을 git 이 낸 바이트 그대로(latin1 문자열) 다룬다. UTF-8 이 아니어도 다른 이름으로 잘못 보거나 깨뜨리지 않는다.
const utf8 = (text) => Buffer.from(text, 'latin1').toString();
const inTree = (target, rel) => Buffer.concat([Buffer.from(`${target}/`), Buffer.from(rel, 'latin1')]);

/** git 출력을 앞뒤 공백까지 바이트 그대로 받는다. 잘린 결과로 판단하지 않게 실패하면 던진다. */
function gitBytes(target, args, opts) {
  const r = spawnSync('git', args, { cwd: target, encoding: 'latin1', maxBuffer: Infinity, ...opts });
  if (r.status !== 0) throw new Error(`git ${args.find((arg) => /^[a-z][a-z-]*$/.test(arg))} 실패(${r.error?.code ?? `exit ${r.status}`}): ${redact(utf8(r.stderr ?? '').trim())}`);
  return r.stdout;
}

/** `git status` 에 나온 것. 추적하지 않는 중첩 저장소는 안의 파일 대신 `n/` 하나로 나온다. head 는 HEAD 에 있는 항목이다. 설정으로 숨긴 서브모듈의 수정도 담는다. */
function uncommitted(target) {
  const items = [];
  for (const row of gitBytes(target, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none']).split('\0')) {
    const f = row.split(' ');
    if (f[0] === '?') items.push({ path: row.slice(2), untracked: true });
    else if (f[0] === '1') items.push({ path: f.slice(8).join(' '), head: { mode: f[3], oid: f[6] } });
    else if (f[0] === 'u') items.push({ path: f.slice(10).join(' '), head: { mode: f[4], oid: f[8] } });
  }
  return items;
}

/** 비교 명령(diff-tree, diff-files)이 낸 바뀐 항목. 경로 → { mode, oid, was }. 없는 쪽의 mode 는 000000 이다. */
function rawDiff(target, args) {
  const rows = gitBytes(target, [args[0], '-z', '--no-renames', '--ignore-submodules=none', ...args.slice(1)]).split('\0');
  const changes = new Map();
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const [wasMode, mode, wasOid, oid] = rows[i].slice(1).split(' ');
    changes.set(rows[i + 1], { mode, oid, was: { mode: wasMode, oid: wasOid } });
  }
  return changes;
}

/**
 * 작업 트리의 파일이 커밋의 항목과 같은가. 실행 권한은 보지 않는다. 다르거나 비교하지 못하면 null 이다.
 * 'checkout' 은 checkout 한 그대로, 'blob' 은 줄바꿈·ident 를 변환하기 전 그대로다. 내용은 크기 제한이 없게 git 이 읽어 해시한다.
 */
function sameAs(target, rel, { mode, oid }) {
  const hash = (from) => gitBytes(target, ['hash-object', '--stdin'], from).trim();
  const link = mode === '120000';
  let fd;
  try {
    const full = inTree(target, rel);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) return link && hash({ input: readlinkSync(full, { encoding: 'buffer' }) }) === oid ? 'checkout' : null;
    // core.symlinks=false 면 링크를 대상 경로가 적힌 일반 파일로 checkout 한다.
    if (!stat.isFile() || !(link ? git(['config', '--bool', 'core.symlinks'], { cwd: target }).out === 'false' : mode.startsWith('100'))) return null;
    fd = openSync(full, 'r');
    const bytes = hash({ stdio: [fd, 'pipe', 'pipe'] });
    if (link) return bytes === oid ? 'checkout' : null;
    const out = spawnSync('git', ['cat-file', '--filters', `--path=${utf8(rel)}`, oid], { cwd: target, maxBuffer: Infinity });
    if (!out.error && out.status === 0 && hash({ input: out.stdout }) === bytes) return 'checkout';
    return bytes === oid ? 'blob' : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** rel 이 git 이 commit 의 파일을 checkout 한 그대로이거나 쓰다 만 것인가. 그사이 사용자가 고친 파일이면 false 다. */
function writtenFrom(target, rel, commit, { oid }) {
  try {
    const full = inTree(target, rel);
    const link = lstatSync(full).isSymbolicLink();
    const bytes = link ? readlinkSync(full, { encoding: 'buffer' }) : readFileSync(full);
    const args = link ? ['cat-file', 'blob', oid] : [`--attr-source=${commit}`, 'cat-file', '--filters', `--path=${utf8(rel)}`, oid];
    return spawnSync('git', args, { cwd: target, maxBuffer: Infinity }).stdout.subarray(0, bytes.length).equals(bytes);
  } catch {
    return false;
  }
}

/** rel 자리나 그 상위 경로를 이미 차지한 것. 비어 있으면 vacant 이고 path 는 없는 경로 중 맨 위다. */
function occupant(target, rel) {
  const names = rel.split('/');
  for (let i = 1; ; i += 1) {
    const at = names.slice(0, i).join('/');
    const stat = lstatSync(inTree(target, at), { throwIfNoEntry: false });
    if (!stat) return { path: at, vacant: true };
    if (!stat.isDirectory() || i === names.length) return { path: at, dir: stat.isDirectory() };
  }
}

const entriesOf = (target, rel) => readdirSync(inTree(target, rel), { withFileTypes: true, encoding: 'latin1' });

/** rel 폴더 안의 저장소들. bare 저장소와, 무시 대상이라 `git status` 에 나오지 않는 것도 찾는다. */
function repositoriesIn(target, rel) {
  const entries = entriesOf(target, rel);
  const has = (name) => entries.some((entry) => entry.name === name);
  if (has('.git') || ['HEAD', 'objects', 'refs'].every(has)) return [`${rel}/`];
  return entries.filter((entry) => entry.isDirectory()).flatMap((entry) => repositoriesIn(target, `${rel}/${entry.name}`));
}

/** rel 폴더 안의 파일들. */
function filesIn(target, rel) {
  return entriesOf(target, rel).flatMap((entry) => (entry.isDirectory() ? filesIn(target, `${rel}/${entry.name}`) : [`${rel}/${entry.name}`]));
}

/**
 * 바뀔 경로 중 sparse checkout 의 패턴 밖이라 git 이 작업 트리에 쓰지 않을 것.
 * git 은 디스크에 폴더가 있으면 파일도 폴더 패턴(`/n/`)에 맞는 것으로 보고, 이때는 추적하지 않는 파일이 있어도 덮는다. 그래서 파일과 폴더 두 가지로 물어 모두 밖일 때만 넣는다.
 */
function outsideSparse(target, changes) {
  if (git(['config', '--bool', 'core.sparseCheckout'], { cwd: target }).out !== 'true') return new Set();
  const rels = [...changes.keys()];
  const asked = rels.flatMap((rel) => [rel, `${rel}/x`]).map((rel) => `${rel}\0`).join('');
  try {
    const inside = new Set(gitBytes(target, ['sparse-checkout', 'check-rules', '-z'], { input: Buffer.from(asked, 'latin1') }).split('\0'));
    return new Set(rels.filter((rel) => !inside.has(rel) && !inside.has(`${rel}/x`)));
  } catch {
    return new Set(); // 규칙 파일이 없거나 읽지 못하면 git 은 모든 파일을 쓴다
  }
}

/**
 * 바뀔 경로와 겹치는 추적하지 않는 파일·중첩 저장소와, 폴더째 지워질 수정된 서브모듈을 찾는다. 지우기만 하는 경로는 git 이 추적하는 그 파일이나 빈 폴더만 없애므로 보지 않는다.
 * 빈 자리, 서브모듈 자리의 폴더(git 이 건드리지 않는다), git 이 쓰지 않을 자리, 받아온 결과나 원격의 파일과 내용이 같은 파일만 안전하다.
 * 남길 파일은 same 에, 나머지는 `git status` 에 나온 이름으로 blocked 에 담는다.
 * 파일이 폴더를 대신하면 git 이 폴더째 지운다. 그 안의 저장소는 push 하지 않은 커밋까지 잃으므로 무시 대상이어도 막는다.
 */
function overlaps(target, items, changes, theirs) {
  const listed = items.filter((item) => item.untracked || item.head.mode === '160000').map((item) => item.path);
  const parents = (rel) => rel.split('/').slice(0, -1).map((_, i, names) => names.slice(0, i + 1).join('/'));
  const own = new Map(listed.map((rel) => [rel.replace(/\/$/, ''), rel]));
  const above = new Set([...own.keys()].flatMap(parents));
  const unwritten = outsideSparse(target, changes);
  const same = [];
  const blocked = new Set();
  for (const [rel, change] of changes) {
    if (unwritten.has(rel) && own.get(rel) !== rel) continue;
    const holder = [rel, ...parents(rel)].find((at) => own.has(at));
    const mine = holder !== undefined || above.has(rel);
    if (change.mode === '000000' || (!mine && !['000000', '160000'].includes(change.was.mode))) continue;
    const found = occupant(target, rel);
    if (found.vacant || (found.dir && change.mode === '160000')) continue;
    for (const repo of found.dir ? repositoriesIn(target, rel) : []) {
      // 서브모듈의 커밋은 `.git/modules` 에 남는다. 다만 `.git` 이 파일이 아니라 폴더면 커밋도 그 안에 있다.
      const linked = changes.get(repo.slice(0, -1))?.was.mode === '160000' && lstatSync(inTree(target, `${repo}.git`)).isFile();
      if (!linked) blocked.add(repo);
    }
    if (!mine) continue;
    const kind = !found.dir && found.path === rel
      ? sameAs(target, rel, change) ?? (theirs.has(rel) ? sameAs(target, rel, theirs.get(rel)) : null)
      : null;
    if (kind || unwritten.has(rel)) same.push({ path: rel, kind });
    else if (holder !== undefined) blocked.add(own.get(holder));
    else for (const at of listed) if (at.startsWith(`${rel}/`)) blocked.add(at);
  }
  return { same, blocked: [...blocked] };
}

/**
 * merge driver 명령을 감싼다. driver 는 합친 결과(%A) 말고도 작업 트리의 그 파일(%P)과 stdout 에 쓸 수 있다.
 * 다시 얹는 동안 작업 트리는 실행 전 그대로여야 하므로 파일은 driver 가 돌기 전으로 되돌리고, stdout 은 merge-tree 의 출력과 섞이지 않게 stderr 로 보낸다.
 * 누가 썼는지는 알 수 없어, driver 가 도는 바로 그때 사용자가 그 파일에 저장한 내용도 되돌아간다.
 */
const contained = (command) => `f=./%P; t=$(mktemp)
if [ -f "$f" ]; then was=file; cp -p "$f" "$t"; elif [ -e "$f" ] || [ -L "$f" ]; then was=other; else was=none; fi
(
${command}
) >&2
code=$?
case $was in file) cmp -s "$t" "$f" || cp -p "$t" "$f" ;; none) rm -f "$f" ;; esac
rm -f "$t"
exit $code`;

/** 커밋의 트리, 작성자 줄, 인코딩 이름, 메시지. */
function readCommit(target, oid) {
  const text = gitBytes(target, ['cat-file', 'commit', oid]);
  const end = text.indexOf('\n\n');
  const line = (key) => text.slice(0, end).split('\n').find((row) => row.startsWith(`${key} `));
  return { oid, tree: line('tree').slice('tree '.length), author: line('author'), encoding: line('encoding')?.slice('encoding '.length), message: text.slice(end + 2) };
}

/** pick 의 작성자와 메시지를 그대로 두고 트리와 부모만 바꾼 커밋을 만든다. commit.gpgSign 이면 서명한다. */
function recommit(target, pick, tree, parent) {
  const config = (...args) => git(['config', ...args], { cwd: target }).out;
  const sign = config('--bool', 'commit.gpgSign') === 'true';
  let { author, message, encoding } = pick;
  // 커밋의 인코딩이 지금 설정과 다르면 rebase 처럼 UTF-8 로 옮긴다. 서명할 때는 작성자를 환경 변수로 넘겨야 해서 늘 옮긴다.
  if (encoding && (sign || encoding !== config('i18n.commitEncoding'))) {
    const [name, email, body] = gitBytes(target, ['rev-list', '--no-commit-header', '--max-count=1', '--encoding=UTF-8', '--format=%an%x00%ae%x00%B', pick.oid]).split('\0');
    author = `author ${name} <${email}>${author.slice(author.lastIndexOf(' ', author.lastIndexOf(' ') - 1))}`;
    message = body.slice(0, -1);
    encoding = undefined;
  }
  if (!sign) {
    const head = [`tree ${tree}`, `parent ${parent}`, author, `committer ${gitBytes(target, ['var', 'GIT_COMMITTER_IDENT']).trim()}`, ...(encoding ? [`encoding ${encoding}`] : [])];
    // 이미 있는 커밋의 줄이라 git 이 새로 만들어 주지 않는 모양(어긋난 시간대 등)이어도 그대로 적는다.
    return gitBytes(target, ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], { input: Buffer.from(`${head.join('\n')}\n\n${message}`, 'latin1') }).trim();
  }
  const [, name, email, date] = author.match(/^author (.*?) ?<(.*)> (.*)$/);
  const signed = gitBytes(target, ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', '-S', tree, '-p', parent], {
    input: Buffer.from(message, 'latin1'),
    env: { ...process.env, GIT_AUTHOR_NAME: utf8(name), GIT_AUTHOR_EMAIL: utf8(email), GIT_AUTHOR_DATE: `@${date}` },
  }).trim();
  // git 은 환경 변수로 받은 이름의 앞뒤에서 따옴표 같은 글자를 떼어 낸다.
  if (readCommit(target, signed).author !== author) throw new Error(`서명하면 로컬 커밋 ${pick.oid.slice(0, 8)} 의 작성자 이름이 달라진다. 직접 rebase 한다.`);
  return signed;
}

/** 작업 트리의 .gitattributes 로 봐도 이 경로들을 합치는 방식이 커밋의 .gitattributes 로 볼 때와 같은가. */
function mergesAlike(target, commit, rels) {
  const input = Buffer.from(rels.map((rel) => `${rel}\0`).join(''), 'latin1');
  const rules = (...source) => gitBytes(target, [...source, 'check-attr', '-z', '--stdin', 'merge'], { input });
  return rules() === rules(`--attr-source=${commit}`);
}

/**
 * before 의 로컬 커밋을 tip 위에 다시 얹은 커밋을 구한다. `git rebase --fork-point` 와 같은 커밋을 같은 방식(기본인 merge backend)으로 합치되 작업 트리와 index 를 쓰지 않는다.
 * 주 체크아웃에서 rebase 하면 중간 커밋의 파일과 `.gitignore` 가 작업 트리를 거쳐 가서, `git status` 에 나왔던 파일이 무시 대상이 되어 사라진다(#632).
 * 임시 워크트리에서 rebase 하면 모든 파일이 필터를 타고, 서브모듈·merge driver·조건부 설정이 주 체크아웃과 달라 멈춘다.
 * rewritten 은 새로 만든 커밋의 "<옛 oid> <새 oid>" 다.
 */
function replay(target, base, tip, before) {
  if (git(['merge-base', '--is-ancestor', before, tip], { cwd: target }).code === 0) return { commit: tip, rewritten: [] };
  const fork = git(['merge-base', '--fork-point', `refs/remotes/origin/${base}`, before], { cwd: target }).out;
  const list = (...args) => gitBytes(target, ['rev-list', '--right-only', ...args, `${tip}...${before}`, ...(fork ? [`^${fork}`] : [])]).split('\n').filter(Boolean);
  const merges = git(['config', '--bool', 'rebase.rebaseMerges'], { cwd: target }); // 없으면 exit 1 이고, rebase-cousins 같은 값이면 exit 128 이다
  if (merges.code !== 1 && merges.out !== 'false' && list('--min-parents=2', '--max-count=1').length) {
    throw new Error('rebase.rebaseMerges 를 켠 저장소의 로컬 merge 커밋은 다시 얹지 않는다. 직접 rebase 한다.');
  }
  const object = (type, text) => gitBytes(target, ['hash-object', '-t', type, '-w', '--stdin'], { input: Buffer.from(text) }).trim();
  const drivers = git(['config', '-z', '--get-regexp', '^merge\\..*\\.driver$'], { cwd: target }).out.split('\0').map((row) => row.split(/\n([^]+)/)) // <이름> 줄바꿈 <명령>
    .filter(([, command]) => command).flatMap(([name, command]) => ['-c', `${name}=${contained(command)}`]);
  // git 2.41 과 2.42 의 merge-tree 는 --attr-source 를 주면 양쪽이 고친 파일을 합치다 죽는다.
  const crashes = / 2\.4[12]\./.test(git(['--version']).out);
  let onto = { oid: tip };
  const rewritten = [];
  // 줄마다 "<표시><커밋> <부모>" 다. 표시가 = 면 원격에 같은 변경이 있다.
  for (const row of list('--reverse', '--topo-order', '--max-parents=1', '--cherry-mark', '--parents')) {
    const [oid, parentOid] = row.slice(1).split(' ');
    if (row[0] !== '=' && parentOid === onto.oid) {
      onto = { oid };
      continue;
    }
    const pick = readCommit(target, oid);
    // 첫 커밋이면 빈 트리를 부모로 삼는다.
    const parent = readCommit(target, parentOid ?? object('commit', `tree ${object('tree', '')}\nauthor - <-> 0 +0000\ncommitter - <-> 0 +0000\n\n`));
    const empty = pick.tree === parent.tree;
    if (row[0] === '=' && !empty) continue;
    if (parentOid === onto.oid) {
      onto = pick;
      continue;
    }
    onto.tree ??= readCommit(target, onto.oid).tree;
    // 속성은 rebase 처럼 그때까지 얹은 커밋의 .gitattributes 를 본다. 커밋하지 않은 .gitattributes 는 보지 않는다.
    // 죽는 git 에서는 어느 쪽이든 바꾼 경로를 합치는 방식이 같을 때만 작업 트리의 것을 보게 한다.
    const same = crashes && mergesAlike(target, onto.oid, [pick, onto].flatMap(({ oid: to }) => [...rawDiff(target, ['diff-tree', '-r', parent.oid, to]).keys()]));
    const r = git([...drivers, ...(same ? [] : [`--attr-source=${onto.oid}`]), 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${parent.oid}`, onto.oid, pick.oid],
      { cwd: target, encoding: 'latin1', maxBuffer: Infinity });
    const [tree, ...conflicts] = r.out.split('\0').filter(Boolean);
    if (r.code === 1 && /^[0-9a-f]{40,}$/.test(tree)) return { conflict: `로컬 커밋 ${pick.oid.slice(0, 8)} 이 받아올 내용과 충돌한다: ${conflicts.map(utf8).join(' ')}` };
    if (r.code !== 0) throw new Error(utf8(r.err) || `git merge-tree 실패(exit ${r.code})${crashes ? '. git 을 2.43 이상으로 올리거나 직접 rebase 한다.' : ''}`);
    if (tree === onto.tree && !empty) continue; // 원격에 이미 들어 있어 바꿀 것이 없어졌다
    onto = { oid: recommit(target, pick, tree, onto.oid), tree };
    rewritten.push(`${pick.oid} ${onto.oid}`);
  }
  return { commit: onto.oid, rewritten };
}

/**
 * 작업 트리·index·브랜치를 before 에서 after 로 한 번에 옮긴다. 옮기면 null, 못 옮기면 실행 전 상태로 되돌리고 { reason, lost } 를 돌려준다.
 * keep 은 작업 트리에 둔 채 index 만 맞출 경로다. keep 을 after 와 같게 맞춘 index 의 트리에서 옮기므로 git 에게는 바뀌지 않는 경로다.
 * index 는 git 의 lock 파일에서 바꾸고 끝까지 성공했을 때만 제자리에 놓는다.
 * 되돌릴 때는 git 이 쓴 것만 치우고 없어진 것만 다시 쓴다. 그사이 사용자가 고치거나 만든 파일은 건드리지 않는다.
 * lost 는 쓰다가 막혔을 때 이미 덮였거나 다시 쓰지 못해 되돌리지 못한 파일이다. 아무것도 쓰기 전에 멈췄으면 없다.
 */
function moveCheckout(target, base, before, after, changes, keep) {
  const index = path.resolve(target, git(['rev-parse', '--git-path', 'index'], { cwd: target }).out);
  const lock = `${index}.lock`;
  try {
    copyFileSync(index, lock, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== 'EEXIST') return { reason: error.message };
    return { reason: `다른 git 명령이 index 를 쓰고 있거나 끊긴 실행이 lock 을 남겼다. 돌고 있는 git 이 없으면 지우고 다시 실행한다: ${lock}` };
  }
  rmSync(`${lock}.lock`, { force: true }); // 이 lock 을 쥔 것은 이 실행뿐이므로, 전에 강제로 끝난 git 이 남긴 것이다
  const head = () => git(['rev-parse', 'HEAD'], { cwd: target }).out;
  const locked = { cwd: target, env: { ...process.env, GIT_INDEX_FILE: lock } };
  const input = (rows) => Buffer.from(rows.map((row) => `${row}\0`).join(''), 'latin1');
  // HEAD 로 옮겨야 그사이 `git switch -c`(index lock 을 잡지 않는다)가 끝나도 브랜치와 작업 트리가 어긋나지 않는다.
  const moveHead = (to, from) => git(['update-ref', '-m', `sync-base: origin/${base}`, 'HEAD', to, from], { cwd: target });
  const stamp = (rel) => {
    try {
      const { ino, ctimeMs } = lstatSync(inTree(target, rel));
      return `${ino} ${ctimeMs}`;
    } catch {
      return null;
    }
  };
  const others = [...changes].filter(([rel]) => !keep.has(rel));
  const stamps = new Map(); // 옮기기 직전의 파일
  const made = new Map(); // git 이 새로 만들 경로 → 그중 맨 위
  const covered = new Map(); // git 이 덮거나 지울, index 에 없는 파일
  let started = false;

  const move = () => {
    // index 가 commit 과 다른 항목. `git add -N` 으로 이름만 올린 것은 세지 않고, git status 가 숨기는 서브모듈(ignore=all)은 센다.
    const compare = (commit) => git(['-c', 'core.quotePath=false', 'diff-index', '--cached', '--exit-code', '--name-only', '--ita-invisible-in-index', '--ignore-submodules=none', commit], locked);
    const switched = { code: 1, err: '실행하는 사이 브랜치가 바뀌었다. 다시 실행한다.' };
    // stage 된 변경이 있으면 옮길 기준에 들어가 지워진다. 살핀 뒤에 stage 할 수도 있으므로 lock 을 잡고 확인한다.
    let r = compare(before);
    if (r.code !== 0) return { code: 1, err: r.err || `stage 된 변경이 있다: ${r.out.replaceAll('\n', ' ')}` };
    if (currentBranch(target) !== base) return switched;
    // keep 의 stat 은 옮긴 뒤에 채운다. sparse checkout 이면 git 이 패턴 밖의 깨끗한 파일을 작업 트리에서 지우기 때문이다.
    git(['update-index', '-q', '--refresh'], locked);
    r = git(['update-index', '-z', '--index-info'], { ...locked, input: input([...keep].map((rel) => `${changes.get(rel).mode} ${changes.get(rel).oid}\t${rel}`)) });
    if (r.code === 0) r = git(['write-tree'], locked);
    const from = r.out;
    if (r.code === 0) r = git(['update-ref', '--stdin'], { cwd: target, input: `start\nupdate HEAD ${after} ${before}\nprepare\nabort\n` });
    if (r.code !== 0) return r;

    for (const [rel, { mode, was }] of others) {
      stamps.set(rel, stamp(rel));
      const leaving = was.mode === '160000' && mode !== '160000';
      if (was.mode !== '000000' && !leaving) {
        if (mode === '160000') made.set(rel, rel);
        continue;
      }
      const found = occupant(target, rel);
      if (!found.dir) made.set(rel, found.path);
      if (found.vacant) continue;
      // 서브모듈은 `.git` 하나로 대신한다. 받지 않은 서브모듈의 폴더면 사용자가 넣어 둔 파일이 있을 수 있다.
      const inside = leaving && stamp(`${rel}/.git`) ? [`${rel}/.git`] : found.dir ? filesIn(target, rel) : [found.path];
      for (const at of inside) if (!changes.has(at) || at === rel) covered.set(at, stamp(at));
    }
    started = true;
    r = git(['read-tree', '-m', '-u', '--no-recurse-submodules', from, after], locked);
    if (r.code === 0) {
      // git 이 성공이라면서 항목을 빠뜨린 index 를 쓰는 일이 있다(2.43 에서 split index 와 sparse index 를 함께 켠 저장소).
      r = compare(after);
      r.err ||= r.out && `git 이 쓴 index 가 결과와 다르다: ${r.out.replaceAll('\n', ' ')}`;
    }
    if (r.code !== 0) return r;
    git(['update-index', '-q', '--refresh'], locked);
    if (currentBranch(target) !== base) return switched;
    // 이 둘 사이에 강제로 끝나면 받아온 커밋을 되돌리는 변경이 stage 된 채 남으므로 사이에 아무것도 두지 않는다.
    r = moveHead(after, before);
    if (r.code === 0) renameSync(lock, index);
    return r;
  };

  const gone = () => others.map(([rel]) => rel).filter((rel) => stamps.get(rel) && !stamp(rel)); // 옮기기 전에는 있던 것
  let r;
  try {
    r = move();
  } catch (error) {
    r = { code: 1, err: error.message };
  }
  if (r.code === 0) return null;
  if (started) {
    // 쓰다가 막혔거나(권한, 공간, 필터), 브랜치까지 옮긴 뒤 index 를 제자리에 놓지 못했다.
    if (head() === after) moveHead(before, after);
    const attempt = (undo, rel) => {
      try {
        undo(inTree(target, rel));
      } catch { /* 남은 파일은 호출부가 git status 로 찾아 알린다 */ }
    };
    for (const [rel, change] of others) {
      if (change.mode !== '000000' && stamp(rel) !== stamps.get(rel) && writtenFrom(target, rel, after, change)) attempt(rmSync, rel);
    }
    for (const [rel, top] of made) for (let at = rel; at.startsWith(top); at = path.posix.dirname(at)) attempt(rmdirSync, at);
    const restore = (rels) => git(['checkout-index', '--ignore-skip-worktree-bits', '-z', '--stdin'], { cwd: target, input: input(rels) });
    restore(gone());
    for (const rel of gone()) restore([rel]); // 필터가 실패하면 git 은 그 파일에서 끝난다
  }
  rmSync(lock, { force: true });
  return {
    reason: r.err || r.out || `exit ${r.code}`,
    lost: started && [...[...covered].filter(([rel, was]) => stamp(rel) !== was).map(([rel]) => rel), ...gone()],
  };
}

/**
 * 증거 미러 push 뒤에 주 체크아웃의 기본 브랜치를 최신으로 맞춘다.
 *
 * 미러는 임시 워크트리에서 `origin/<base>` 로 곧장 push 하므로 사용자의 주 체크아웃은
 * 그 커밋을 모른 채 남는다. 이슈를 여러 번 돌리면 로컬이 몇 커밋씩 뒤처지고,
 * 그 사이 로컬 커밋이 하나라도 생기면 갈라져서 나중에 pull 이 실패한다.
 *
 * 이 함수는 안전한 경우에만 받아온다. 위험한 판단은 전부 호출부(사람)에게 넘긴다.
 *   - 브랜치를 갈아타지 않는다
 *   - stash 를 자동으로 하지 않는다
 *   - 로컬 커밋을 다시 얹은 결과를 먼저 만들고, 주 체크아웃에는 그 결과만 한 번에 옮긴다. 실패하면 실행 전 상태로 되돌린다
 *   - 성공하든 실패하든, 실행 전 `git status` 에 나온 파일은 작업 트리의 내용·권한·링크 대상이 그대로다. 중첩 저장소는 `.git` 까지 그대로다
 *
 * 이 스킬군은 `.gitignore` 에 `.issue` 블록을 넣고 증거를 `.issue/<n>/evidence/` 에 쌓은 뒤 바로 그 둘을 미러 커밋으로 올린다.
 * 그래서 받아올 내용과 같은 미커밋 파일이 늘 생긴다. 바이트가 같으면 파일은 그대로 두고 index 만 맞춘다. 한 바이트라도 다르면 `dirty` 로 멈춘다.
 * 추적하지 않는 파일은 받아올 커밋과 경로가 겹칠 때만 막는다. 무시 대상 파일은 git 과 같이 겹쳐도 막지 않지만, 무시 대상 저장소가 통째로 지워질 때는 막는다.
 *
 * 훅은 rebase 처럼 주 체크아웃에서 pre-rebase(다시 얹을 커밋이 있을 때)와 post-checkout 만 부른다. 커밋을 만들 때 도는 훅은 부르지 않는다.
 *
 * skipped 값: 'no-main-checkout' | 'other-branch' | 'dirty' | 'conflict' | 'error'
 */
export function syncBaseCheckout({ root, base: explicitBase } = {}) {
  const base = detectBase(root, 'origin', explicitBase);
  const result = {
    ok: false, base, path: null, branch: null, skipped: null, reason: null, received: 0,
  };

  const main = mainCheckout(root);
  if (!main) {
    result.skipped = 'no-main-checkout';
    result.reason = '주 체크아웃을 찾지 못했다.';
    return result;
  }
  // 저장소가 다른 저장소의 서브모듈이면 worktree 목록에는 작업 폴더가 아니라 git 폴더가 나온다.
  const target = git(['rev-parse', '--show-toplevel'], { cwd: main }).out || main;
  result.path = target;

  const branch = currentBranch(target);
  result.branch = branch;
  if (branch !== base) {
    result.skipped = 'other-branch';
    result.reason = `주 체크아웃이 ${branch ?? '이름 없는 상태'} 에 있어 ${base} 를 받아오지 않았다.`;
    return result;
  }

  // 받아오기부터 옮기기까지 git-admin lock 안에서 하고, 받아 온 ref 위로 얹는다(#320).
  // pull 로 다시 받아오면 막는 파일을 살핀 뒤에 push 된 커밋이 섞여, 확인하지 않은 파일을 덮어쓰려다 실패한다.
  return withLocks([{ scope: 'git-admin' }], () => {
    const fetched = git(['fetch', 'origin', base, '--prune'], { cwd: target });
    if (fetched.code !== 0) {
      result.skipped = 'error';
      result.reason = fetched.err || fetched.out;
      return result;
    }

    const tip = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`], { cwd: target }).out;
    const before = git(['rev-parse', 'HEAD'], { cwd: target }).out;
    const dirty = (rels) => {
      result.skipped = 'dirty';
      result.reason = '주 체크아웃에 저장하지 않은 변경이 있다.';
      result.dirtyPaths = rels.map(utf8);
      return result;
    };
    /** left 는 되돌리지 못해 실행 전과 달라진 것이다. */
    const stop = (skipped, reason, left = []) => {
      result.skipped = skipped;
      result.reason = left.length ? `${reason}\n실행 전 상태로 되돌리지 못했다: ${left.join(' ')}` : reason;
      result.localOnly = git(['log', '--oneline', `${tip}..${before}`], { cwd: target }).out;
      result.restored = left.length === 0;
      if (left.length) result.unrestored = left;
      result.discarded = [];
      return result;
    };

    let next;
    let mine;
    try {
      if (!tip) throw new Error(`받아온 origin/${base} 를 찾지 못했다.`);
      const items = uncommitted(target);
      const theirs = rawDiff(target, ['diff-tree', '-r', before, tip]);
      const tracked = items.filter((item) => !item.untracked);
      // 추적하는 파일의 변경은 원격의 파일과 같을 때만 넘어간다. 원격이 바꾸지 않은 파일은 HEAD 에 있는 것과 같다.
      for (const item of tracked) item.kind = sameAs(target, item.path, theirs.get(item.path) ?? item.head);
      const changed = tracked.filter((item) => !item.kind && item.head.mode !== '160000').map((item) => item.path);
      if (changed.length) return dirty([...changed, ...overlaps(target, items, theirs, theirs).blocked]);

      next = replay(target, base, tip, before);
      if (next.conflict) return stop('conflict', next.conflict);
      const changes = rawDiff(target, ['diff-tree', '-r', before, next.commit]);
      const { same, blocked } = overlaps(target, items, changes, theirs);
      if (blocked.length) return dirty(blocked);
      mine = [...tracked.filter((item) => item.kind), ...same];

      if (next.commit !== before) {
        // git am 은 멈춘 뒤 HEAD 가 움직이면 --abort 로 되감지 못한다.
        if (existsSync(path.resolve(target, git(['rev-parse', '--git-path', 'rebase-apply/applying'], { cwd: target }).out))) {
          return stop('error', 'git am 이 멈춰 있다. 끝내거나 중단한 뒤 다시 실행한다.');
        }
        const hook = next.rewritten.length ? git(['hook', 'run', '--ignore-missing', 'pre-rebase', '--', `origin/${base}`], { cwd: target }) : { code: 0 };
        if (hook.code !== 0) return stop('error', `pre-rebase 훅이 거부했다: ${hook.err || hook.out}`);
        const failed = moveCheckout(target, base, before, next.commit, changes, new Set(mine.map((item) => item.path).filter((rel) => changes.has(rel))));
        if (failed?.lost) {
          const was = new Set(items.map((item) => item.path));
          const fresh = uncommitted(target).map((item) => item.path).filter((rel) => !was.has(rel));
          return stop('error', failed.reason, [...new Set([...fresh, ...failed.lost])].map(utf8));
        }
        if (failed) return stop('error', failed.reason);
      }
    } catch (error) {
      return stop('error', error.message);
    }

    result.ok = true;
    result.before = before;
    result.after = next.commit;
    result.received = before === next.commit
      ? 0
      : Number(git(['rev-list', '--count', `${before}..${next.commit}`], { cwd: target }).out || 0);

    // 받아온 내용과 달라 실행 전 상태로 남은 파일. 줄바꿈·ident 만 달라 git status 가 깨끗한 파일도 알린다.
    const modified = rawDiff(target, ['diff-files', '--ignore-submodules=all']);
    const kept = mine.filter((item) => item.kind !== 'checkout' || modified.has(item.path)).map((item) => utf8(item.path));
    if (kept.length) result.kept = kept;
    result.discarded = mine.map((item) => utf8(item.path)).filter((rel) => !kept.includes(rel));

    if (next.rewritten.length) git(['notes', 'copy', '--for-rewrite=rebase', '--stdin'], { cwd: target, input: `${next.rewritten.join('\n')}\n` });
    if (before !== next.commit) git(['hook', 'run', '--ignore-missing', 'post-checkout', '--', before, next.commit, '1'], { cwd: target });
    return result;
  }, { cwd: target, operation: 'sync-base' });
}
