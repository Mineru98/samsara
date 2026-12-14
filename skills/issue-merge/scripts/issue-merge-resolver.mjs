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
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { findRepoRoot, git, inferIssue, readFailureReason, run, resolveSettingOrInvalid, writeIssueSettings } from './issue-common.mjs';
import { codexGuard, indexEntries, mainCheckout, nestedRepo, sandboxProbe, trustChange, trustFingerprint } from './issue-merge-codex-guard.mjs';
import { beginOperation, listOperations, transition, TRANSITIONS } from './issue-journal.mjs';
import { withLocks } from './issue-lock.mjs';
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

/** 허용되지 않는 값은 경고하고 미설정으로 본다. 설치 상태로 실행 계열을 정한다.
 * projectFile 을 주면 git 없이 읽는다: 경로면 그 파일을 저장소 설정으로, null 이면 사용자 설정만. */
function configuredRunner(projectFile) {
  const { value, error } = resolveSettingOrInvalid('merge.resolverRunner', projectFile === undefined ? { root: findRepoRoot() } : { projectFile: projectFile ?? undefined });
  if (error) console.error(`! ${error.message} — 설정이 없는 것으로 보고 설치 상태로 정한다.`);
  return value ?? null;
}

/**
 * 설정 → 설치 상태 순으로 정한다. 둘 다 설치돼 있고 설정이 없으면 codex 를 쓴다.
 */
export function chooseRunner(env = process.env, projectFile) {
  const installed = detectRunners(env);
  const available = RUNNERS.filter((r) => installed[r]);
  const configured = configuredRunner(projectFile);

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

/**
 * 이 워크트리의 resolver 가 codex 로 정해지는 환경인가. 그렇다면 resolve 는 호스트 git 을 부르기 전에 codexGuard 를 다시 통과해야 한다.
 * 실행 기록 확인(resolverHandoff)과 별개의 이중 방어라 기록에 기대지 않고, `resolver runner` 와 같은 규칙(설정 → 설치 상태)으로 판정하되 git 을 부르지 않는다.
 * codex 가 아니라는 판정은 사용자 설정과 설치 상태로만 내린다. 주 체크아웃의 저장소 설정은 워크트리의 .git 파일을 따라가 찾으므로
 * codex 로 올리는 데만 쓴다. 주 체크아웃을 정할 수 없거나 설정을 읽지 못하면 codex 로 본다.
 */
export function codexExpected(worktree, env = process.env) {
  if (!findCommand('codex', env)) return false;
  try {
    if (chooseRunner(env, null).runner === 'codex') return true;
    const main = mainCheckout(worktree);
    return !main || chooseRunner(env, path.join(main, '.issue', 'settings.json')).runner === 'codex';
  } catch {
    return true;
  }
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

/** 실행할 명령. stdin 으로 넘길 본문도 함께 돌려준다. */
export function buildCommand(runner, { model, effort }, { worktree, prompt, out, instructions, permissions = [] }) {
  if (runner === 'codex') {
    // 모델은 워크트리만 쓴다. index 와 merge 상태는 호스트의 resolve --continue 가 쓴다.
    // `-s` 를 함께 주면 profile 의 deny 가 무효가 된다(#573). 사용자 config 의 MCP 서버는 샌드박스 밖에서 돌아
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

/* ------------------------------------------------- 실행 기록 (Journal) */

/**
 * resolver 실행의 결과를 기존 Operation Journal 에 남기고, 뒤이어 이 워크트리에서 호스트 git 을 돌리는 명령이 그 기록을 본다(#573).
 * 실행 계열과 무관하다. 모델을 부르기 전에 running 으로 열어 두므로, 사후 보호 확인을 거치지 않고 끝난 실행은 통과로 남지 않는다.
 *   completed · postCheck passed   사후 확인을 통과했고 해소도 끝났다. 그때의 HEAD·MERGE_HEAD·인덱스의 미해결 항목과 runner 를 함께 적는다
 *   failed                         보호는 확인했지만 해소가 실패했다(exit 3)
 *   recovery-required              사후 보호 확인이 실패했다(exit 4)
 *   running · interrupted          끝을 확인하지 못했다
 * 기록과 현재 상태는 git 을 부르지 않고 읽는다. 읽지 못한 것은 통과가 아니다.
 * 실행(기록 열기 → 모델 → 사후 확인 → 기록 닫기)과 그 기록을 보는 후속 명령은 같은 워크트리 lock(withResolverHandoff)을 쥐고 돈다.
 * 그래서 한 워크트리에서 둘이 겹치지 않고, lock 을 쥔 쪽이 보는 끝나지 않은 기록은 죽은 실행의 것이다.
 */
const RESOLVER_OPERATION = 'conflict-resolver';
const HANDOFF_BLOCKED = '이 워크트리에서 git 명령을 돌리지 말고 사람에게 넘긴다. 워크트리는 버리고 다시 만든다.';
/** 막힌 이유에 맞는 조치. */
export const handoffAction = (history) => (history.unlocated ? '--worktree 에는 워크트리의 루트를 준다. 호스트 git 은 돌리지 않았다.'
  : history.busy ? '그 전에는 이 워크트리에서 git 명령을 돌리지 않는다. 호스트 git 은 돌리지 않았다.'
  : history.unreadable ? '그 기록을 쓰는 작업이 없는지와 이 워크트리의 resolver 실행이 어떻게 끝났는지 사람이 확인하고, 파일을 옮긴 뒤 다시 실행한다. 그 전에는 이 워크트리에서 git 명령을 돌리지 않는다.'
    : HANDOFF_BLOCKED);
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** 워크트리 루트 → git 디렉터리 → 공통 git 디렉터리를 `.git`·`commondir` 파일 규칙으로 따라간다. */
function gitDirsOf(worktree) {
  const top = realpathSync(worktree);
  const dotGit = path.join(top, '.git');
  if (lstatSync(dotGit).isDirectory()) return { top, gitDir: dotGit, commonDir: realpathSync(dotGit) };
  const pointer = readFileSync(dotGit, 'utf8').match(/^gitdir: (.+)\n$/)?.[1];
  if (!pointer) throw new Error('.git 파일이 `gitdir: <경로>` 한 줄이 아니다');
  const gitDir = path.resolve(top, pointer);
  const common = readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
  return { top, gitDir, commonDir: realpathSync(path.resolve(gitDir, common)) };
}

/**
 * HEAD 커밋, 진행 중인 merge 의 상대 커밋, 인덱스의 미해결 항목(단계·모드·객체·경로. stat 정보는 뺀다).
 * 미해결 항목은 항목별 sha256 으로 적는다. 경로를 그대로 적으면 Journal 의 비밀값 가림이 기록을 바꿔 대조가 어긋난다.
 * 브랜치 ref 는 loose 파일, 없으면 packed-refs 에서 읽는다. 커밋 하나로 읽히지 않거나 인덱스를 git 없이 읽을 수 없으면 예외.
 */
function handoffState({ gitDir, commonDir }) {
  const read = (file) => {
    try {
      return readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  let head = read(path.join(gitDir, 'HEAD'))?.trim() ?? '';
  const ref = head.match(/^ref: (refs\/heads\/\S+)$/)?.[1];
  if (ref) {
    head = read(path.join(commonDir, ref))?.trim()
      ?? read(path.join(commonDir, 'packed-refs'))?.split('\n').find((line) => line.endsWith(` ${ref}`))?.split(' ')[0] ?? '';
  }
  const mergeHead = read(path.join(gitDir, 'MERGE_HEAD'))?.trim() ?? null;
  if (!COMMIT_ID.test(head)) throw new Error('HEAD 커밋을 git 없이 읽지 못했다(reftable 등 파일로 읽을 수 없는 ref 저장 방식 포함)');
  if (mergeHead !== null && !COMMIT_ID.test(mergeHead)) throw new Error('MERGE_HEAD 가 커밋 하나가 아니다');
  const unmerged = indexEntries(path.join(gitDir, 'index'), head.length === 64 ? 32 : 20)
    .filter((entry) => entry.stage).map((entry) => createHash('sha256').update(`${entry.stage} ${entry.mode.toString(8)} ${entry.oid} ${entry.path}`).digest('hex'));
  return { head, mergeHead, unmerged };
}

/** 모델을 부르기 직전에 연다. git 을 부르지 않는다. 현재 상태를 git 없이 읽을 수 없는 저장소면 모델을 부르기 전에 예외로 멈춘다. */
function beginResolverRecord(worktree) {
  const dirs = gitDirsOf(worktree);
  handoffState(dirs);
  const key = `${RESOLVER_OPERATION}:${dirs.top}`;
  // 이 실행이 허용됐다는 것은 앞선 미완료 기록의 워크트리가 이미 버려졌다는 뜻이다(resolverHandoff). 복구 대기로 남기지 않는다.
  // 남겨 두면 경계가 된 worktree-create·cleanup 기록이 보존 정리로 지워진 뒤 새 워크트리를 다시 막는다.
  for (const { record } of listOperations(dirs.top, { gitCommonDir: dirs.commonDir })) {
    if (record?.idempotencyKey !== key || !['requested', 'prepared', 'running', 'interrupted', 'recovery-required'].includes(record.status)) continue;
    transition(record, record.status === 'recovery-required' ? 'cancelled' : 'failed', { recoveryAction: '워크트리를 다시 만든 뒤의 새 resolver 실행이 닫음' });
  }
  const op = beginOperation({ gitCommonDir: dirs.commonDir, operationType: RESOLVER_OPERATION, idempotencyKey: key, worktreePath: dirs.top });
  return transition(transition(op, 'prepared'), 'running');
}

/** verdict: passed(사후 확인 통과·해소 완료) | failed(해소 실패) | unverified(사후 보호 확인 실패). git 을 부르지 않는다. */
function finishResolverRecord(op, runner, verdict, errorCode) {
  if (verdict === 'passed') {
    return transition(op, 'completed', { observedState: { postCheck: 'passed', runner, ...handoffState(gitDirsOf(op.worktreePath)) } });
  }
  return transition(op, verdict === 'failed' ? 'failed' : 'recovery-required', { errorCode, observedState: { postCheck: verdict === 'failed' ? 'passed' : 'failed', runner } });
}

/**
 * 지금 상태를 통과로 기록한다. resolve --continue 가 앞선 통과 기록을 확인하고 직접 커밋해 HEAD 를 옮긴 뒤에 부른다.
 * 그래야 뒤따르는 --continue --push 와 보정 커밋이 같은 기록 사슬로 이어진다.
 */
export function recordResolverPass(worktree, runner) {
  return finishResolverRecord(beginResolverRecord(worktree), runner, 'passed');
}

/**
 * 이 워크트리의 resolver 실행 기록으로 호스트 git 을 이어서 돌려도 되는지 본다. git 을 부르지 않는다.
 * 워크트리 lock 을 쥔 쪽이 부른다(withResolverHandoff 안, 또는 그 안에서 한 번 더 볼 때).
 *   { ok: true, runner }        끝나지 않은 실행이 없고, 최근 실행이 통과로 기록됐고, 지금 HEAD·MERGE_HEAD 가 그 기록과 같고 인덱스에 그때 없던 미해결 항목이 없다
 *   { ok: false, reason }       기록이 없거나, 해소 실패로 끝났거나, 기록과 지금 상태가 다르거나 대조할 수 없다. 다시 깔고 resolver 를 돌리면 된다
 *   { blocked: true, reason }   끝나지 않은 실행이 하나라도 있거나, 최근 실행의 사후 보호 확인이 통과로 남지 않았거나, 기록을 읽지 못했다. 이 워크트리에서는 어떤 git 도 돌리지 않는다
 * 이 경로의 워크트리를 지우거나(worktree-cleanup) 새로 만든(worktree-create) 완료 기록보다 앞선 기록은 버려진 워크트리의 것이라 보지 않는다.
 */
export function resolverHandoff(worktree) {
  let dirs;
  try {
    dirs = gitDirsOf(worktree);
  } catch (error) {
    return unlocatedHandoff(error);
  }
  return handoffAt(dirs);
}

const blocked = (reason) => ({ ok: false, blocked: true, reason });
// 기록 위치를 정할 수 없으면 기록을 열 수도 없어 모델이 돌지 않는다. resolver run 은 이 경우를 뒤의 점검에 맡긴다.
const unlocatedHandoff = (error) => ({ ...blocked(`resolver 실행 기록의 위치를 정하지 못했다: ${redact(error.message)}`), unlocated: true });

function handoffAt(dirs) {
  let latest = null;
  let unsettled = null;
  try {
    const here = (file) => typeof file === 'string' && (existsSync(file) ? realpathSync(file) : path.resolve(file)) === dirs.top;
    for (const { record, file, error } of listOperations(dirs.top, { gitCommonDir: dirs.commonDir }).reverse()) {
      // 읽는 사이 사라진 파일은 보존 정리가 지운 끝난 기록이다. 끝나지 않은 기록은 정리 대상이 아니다.
      if (error === 'JOURNAL_NOT_FOUND') continue;
      if (error) return { ...blocked(`Journal 기록을 읽지 못해 이 워크트리의 resolver 실행 결과를 알 수 없다: ${file} (${error})`), unreadable: true };
      if (!here(record.worktreePath)) continue;
      if (record.operationType === RESOLVER_OPERATION) {
        latest ??= record;
        // 최근 기록이 통과여도 그 앞에 끝나지 않은 실행이 남아 있으면 이 워크트리의 상태는 확정되지 않았다.
        if (TRANSITIONS[record.status]?.length !== 0) unsettled ??= record;
      } else if (['worktree-create', 'worktree-cleanup'].includes(record.operationType) && record.status === 'completed') break;
    }
  } catch (error) {
    return blocked(`resolver 실행 기록을 확인하지 못했다: ${redact(error.message)}`);
  }
  if (!latest) return { ok: false, reason: '이 워크트리의 resolver 실행 기록이 없다' };
  if (unsettled && unsettled !== latest) return blocked(`끝을 확인하지 못한 resolver 실행(${unsettled.operationId}, ${unsettled.status})이 이 워크트리에 남아 있다`);
  const what = `최근 resolver 실행(${latest.operationId})`;
  if (latest.status === 'failed') return { ok: false, reason: `${what}이 해소 실패로 끝났다` };
  if (latest.status !== 'completed' || latest.observedState?.postCheck !== 'passed') {
    return blocked(`${what}의 사후 보호 확인이 통과로 기록되지 않았다(${latest.status}${latest.errorCode ? ` ${latest.errorCode}` : ''})`);
  }
  let now;
  try {
    now = handoffState(dirs);
  } catch (error) {
    return { ok: false, reason: `지금 상태를 확인하지 못했다: ${redact(error.message)}` };
  }
  const then = latest.observedState;
  if (now.head !== then.head || now.mergeHead !== then.mergeHead) {
    return { ok: false, reason: `${what} 뒤에 HEAD 나 진행 중인 merge 가 바뀌었다` };
  }
  // 한쪽 경로 결정(git add·git rm)은 미해결 항목을 줄이기만 한다. 그때 없던 항목이 있으면 다른 merge 상태다.
  if (!Array.isArray(then.unmerged)) return { ok: false, reason: `${what}의 기록에 인덱스 상태가 없어 지금 상태와 대조할 수 없다` };
  if (now.unmerged.some((entry) => !then.unmerged.includes(entry))) {
    return { ok: false, reason: `${what} 뒤에 인덱스의 미해결 항목이 그때 없던 것으로 바뀌었다` };
  }
  return { ok: true, runner: then.runner };
}

/**
 * 이 워크트리의 worktree lock(issue-lock.mjs)을 쥔 채 실행 기록을 확인하고 fn(history, held) 을 돌린다. lock 도 git 없이 잡는다.
 * resolver 실행과 후속 명령이 모두 이것을 거치므로 한 워크트리에서 겹치지 않는다. fn 이 끝나거나 프로세스가 끝나면 놓는다.
 * lock 을 잡지 못하면(다른 실행이 쥐고 있거나 소유자를 확인할 수 없음) 기록을 보지 않고 { blocked, busy } 를 넘긴다.
 * pushing 이면 해소 push 가 함께 쥐는 issue lock 을 lock 순서대로 먼저 잡는다. 이슈 번호는 HEAD 파일의 브랜치에서 읽어 held.issue 로 넘긴다.
 */
export function withResolverHandoff(worktree, { operation, pushing = false }, fn) {
  let dirs;
  try {
    dirs = gitDirsOf(worktree);
  } catch (error) {
    return fn(unlocatedHandoff(error), {});
  }
  let entered = false;
  try {
    const issue = pushing ? inferIssue(readFileSync(path.join(dirs.gitDir, 'HEAD'), 'utf8').match(/^ref: refs\/heads\/(\S+)$/m)?.[1]) : null;
    return withLocks([...(issue ? [{ scope: 'issue', id: issue }] : []), { scope: 'worktree', id: dirs.top }], () => {
      entered = true;
      return fn(handoffAt(dirs), { issue });
    }, { gitCommonDir: dirs.commonDir, operation });
  } catch (error) {
    if (entered) throw error;
    return fn({ ...blocked(`이 워크트리의 lock 을 잡지 못했다: ${redact(error.message)}`), busy: true }, {});
  }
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
      // 여기서 끝까지 워크트리 lock 을 쥔다. 같은 워크트리의 다른 실행·후속 명령과 겹치지 않는다.
      // 보호를 확인하지 못했거나 끝나지 않은 실행이 있는 워크트리에서는 다시 돌리지 않는다. 이 워크트리에서 도는 git 보다 먼저 본다.
      withResolverHandoff(worktree, { operation: 'issue-merge resolver run' }, (history) => {
        const refuse = () => print({ errorCode: 'RESOLVER_HANDOFF_BLOCKED', error: `${history.reason}. ${handoffAction(history)}` }, 2);
        if (history.blocked && !history.unlocated) refuse();
        const steps = resolveLadder(runner);
        const step = steps[Number(args.step) - 1];
        if (!step) usageError(`${runner} 사다리는 1~${steps.length} 단계다: ${args.step}`);
        // codex 는 인증 파일과 호스트 git 보호를 확인할 수 있는 환경에서만 돈다(issue-merge-codex-guard.mjs).
        const guard = runner === 'codex' ? codexGuard(worktree) : null;
        const instructions = resolverInstructions();
        // 기록 위치를 정할 수 없으면(.git 파일 변조, 워크트리 루트가 아닌 경로) 기록을 볼 수도 열 수도 없다. 이 경로에서 git 을 부르기 전에 멈춘다.
        // codex 는 위 codexGuard 가 git 없이 같은 것을 잡아 그 errorCode 로 멈춘다.
        if (history.unlocated && !guard && !args.dryRun) refuse();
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
        // 보호를 확인하지 못한 환경에서는 HEAD 조회를 포함해 더 진행하지 않는다.
        if (guard?.failure) print(guard.failure, 2);
        const before = state();
        if (before.head.code !== 0) print({ error: `워크트리의 HEAD 를 읽지 못했다: ${before.head.err}` }, 2);
        let trustBefore = null;
        if (guard) {
          const exposed = sandboxProbe(worktree, guard);
          if (exposed) print(exposed, 2);
          // 모델 실행 뒤 git 을 부르기 전에 비교할 기준. git 없이 파일만 읽는다.
          trustBefore = trustFingerprint(guard.trust);
        }
        // 여기서부터 끝을 기록하지 못하고 죽으면 통과가 아니다. 기록을 열 수 없으면 모델을 부르지 않는다.
        const record = beginResolverRecord(worktree);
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
        if (guard) {
          // 뒤이어 호스트 git(state·resolve --continue)이 이 워크트리에서 돈다. git 을 부르기 전에 기준부터 git 없이
          // 확인하고, 다르거나 읽지 못하면 git 을 한 번도 부르지 않고 멈춘다. 통과하면 git 으로만 보이는 조건을 다시 본다.
          const handoff = '이 워크트리에서 git 명령(--continue·--abort·reset 포함)을 돌리지 말고 사람에게 넘긴다.';
          const stopped = (errorCode, error) => {
            // 기록하지 못해도 running 으로 남아 통과가 되지 않는다.
            try { finishResolverRecord(record, runner, 'unverified', errorCode); } catch { /* 아래 exit 4 가 먼저다 */ }
            print({
              ok: false, code: r.code, ...summary, errorCode, error: `${error} ${handoff}`,
              stderr: r.code === 0 ? undefined : r.err.slice(-2000),
            }, 4);
          };
          const changed = trustChange(guard.trust, trustBefore);
          if (changed) stopped('CODEX_AUTH_PROTECTION_UNVERIFIED', `모델 실행 뒤 보호 경로가 바뀌었다: ${changed}.`);
          // 모델이 워크트리에 만든 저장소는 호스트의 git add -u 가 gitlink 로 기록해 그 설정이 실행된다.
          let nested;
          try {
            nested = nestedRepo(worktree, guard.tracked);
          } catch (error) {
            nested = `확인할 수 없음 (${error.code || error.message})`;
          }
          if (nested) stopped('CODEX_GIT_CALLBACK_REFUSED', `모델 실행 뒤 추적 경로 자리에 중첩 git 저장소가 생겼다: ${nested}.`);
          const again = codexGuard(worktree);
          if (again.failure) stopped(again.failure.errorCode, `모델 실행 뒤 호스트 git 보호 조건이 깨졌다: ${again.failure.error}`);
          if (JSON.stringify([again.trust, again.state]) !== JSON.stringify([guard.trust, guard.state])) {
            stopped('CODEX_AUTH_PROTECTION_UNVERIFIED', '모델 실행 뒤 보호 대상이 실행 전과 달라졌다.');
          }
        }
        const after = state();
        const headChanged = after.head.code !== 0 || after.head.out !== before.head.out;
        const mergeLost = before.merging && !after.merging;
        const agyIncomplete = runner === 'agy' && (agyError || !r.out || /auto-denied|permission check failed/i.test(r.err));
        let ok = r.code === 0 && !headChanged && !mergeLost && !agyIncomplete;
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
        finishResolverRecord(record, runner, ok ? 'passed' : 'failed', ok ? undefined : 'RESOLVER_FAILED');
        print({
          ok, code: r.code, ...summary,
          headChanged: headChanged || undefined,
          mergeLost: mergeLost || undefined,
          headBefore: headChanged || mergeLost ? before.head.out : undefined,
          error: headChanged || mergeLost
            ? `resolver 가 ${headChanged ? '커밋해 HEAD 를 옮겼' : 'merge 상태를 지웠'}다. 해소 실패로 세고 `
              + `git -C ${worktree} reset --hard ${before.head.out} 로 되돌린 뒤 resolve 로 다시 돌린다.`
            : agyError || (agyIncomplete ? 'agy 실행이 응답을 생성하지 못했거나 권한 요청이 거부됐다.' : undefined),
          checks: checkResults.length ? checkResults : undefined,
          stderr: r.code === 0 && !agyIncomplete ? undefined : r.err.slice(-2000),
        }, ok ? 0 : 3);
      });
    }
    usageError(action ? `알 수 없는 resolver 명령: ${action}` : 'resolver 명령이 필요하다 (runner|ladder|run)');
  } catch (e) {
    print({ error: redact(e.message) }, 2);
  }
}
