/**
 * 세션 시작 CLI 점검. check-cli.sh 가 node 18+ 를 확인한 뒤 실행한다.
 *
 * 점검 대상마다 설치 경로·버전·상태를 ~/.issue/settings.json 의 `cli` 키에 기록한다.
 * 모두 정상이면 아무것도 출력하지 않는다. 문제가 있으면 OS 별 설치·업데이트 명령을 출력하고,
 * 그 명령을 실행하지는 않는다.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { text as readText } from 'node:stream/consumers';
import { buildPlan, detectOs, detectPackageManagers, planContext } from '../skills/gh-setup/scripts/gh-env.mjs';
import { SETTINGS_PATH, findRepoRoot, readIssueSettings, resolveSetting } from '../skills/issue-start/scripts/issue-common.mjs';
import { LockError } from '../skills/issue-start/scripts/issue-lock.mjs';
import { SETTINGS_SCHEMA, SettingsError, updateSettingsFile } from '../skills/issue-start/scripts/issue-settings.mjs';
import { WORKTRUNK_MIN_VERSION } from '../skills/issue-start/scripts/worktree-provider.mjs';
import { GH_RELATIONS_MIN_VERSION } from '../skills/issue-start/scripts/issue-tracker.mjs';

const PROBE_TIMEOUT_MS = 3000;
// Antigravity 플러그인 hook 만 PLUGIN_ROOT 와 ANTIGRAVITY_CONVERSATION_ID 를 CLAUDE_PLUGIN_ROOT 없이 준다. 에이전트가 직접 실행한 셸에는 PLUGIN_ROOT 가 없다.
const ANTIGRAVITY = Boolean(process.env.PLUGIN_ROOT && process.env.ANTIGRAVITY_CONVERSATION_ID && !process.env.CLAUDE_PLUGIN_ROOT);

const GIT_INSTALL = {
  macos: 'brew install git',
  windows: 'winget install --id Git.Git -e --source winget',
  debian: 'sudo apt-get install -y git',
  fedora: 'sudo dnf install -y git',
  arch: 'sudo pacman -S --needed git',
  alpine: 'sudo apk add git',
  opensuse: 'sudo zypper install -y git',
};

/**
 * tier
 *   required  항상 필요하다
 *   feature   그 기능을 쓸 때만 필요하다
 *   optional  git.provider 를 worktrunk·auto 로 적었을 때만 필요하다. 미설정(기본 auto)이면 설치됐는데 버전이 낮을 때만 안내하고, 없으면 기록만 한다
 */
const TOOLS = [
  {
    name: 'git',
    tier: 'required',
    min: '2.41.0',
    guide: ({ family }) => [GIT_INSTALL[family] ?? 'https://git-scm.com/downloads 에서 설치합니다.'],
  },
  { name: 'node', tier: 'required', min: '18.0.0' },
  // 착수 게이트가 parent·subIssues·blockedBy 를 읽는다(#471). 낮으면 gate 가 UNVERIFIED 로 막는다.
  { name: 'gh', tier: 'required', min: GH_RELATIONS_MIN_VERSION, guide: (ctx) => buildPlan(ctx).map((step) => step.run) },
  {
    name: 'gh-attach',
    tier: 'feature',
    purpose: 'private 저장소 증거 이미지 업로드',
    probe: probeGhAttach,
    guide: () => ['gh extension install sudosubin/gh-attach'],
  },
  {
    name: 'herdr',
    tier: 'feature',
    purpose: 'herdr-orch·issue-watch',
    guide: ({ family }) => [
      family === 'windows'
        ? 'powershell -ExecutionPolicy Bypass -c "irm https://herdr.dev/install.ps1 | iex"'
        : 'curl -fsSL https://herdr.dev/install.sh | sh',
    ],
  },
  {
    name: 'ocr',
    tier: 'feature',
    purpose: 'issue-review 코드 리뷰',
    guide: () => ['npm install -g @alibaba-group/open-code-review'],
  },
  {
    name: 'wt',
    tier: 'optional',
    min: WORKTRUNK_MIN_VERSION,
    purpose: 'git.provider 가 worktrunk·auto(미설정 포함)',
    // Windows 의 wt 는 Windows Terminal 이고, winget 은 Worktrunk 를 git-wt 로 설치한다.
    probe: ({ os: osName }) => probeCommand(osName === 'windows' ? 'git-wt' : 'wt'),
    guide: ({ family, managers }) => {
      if (family === 'windows') return ['winget install max-sixty.worktrunk', 'git-wt config shell install'];
      if (family === 'arch') return ['sudo pacman -S worktrunk && wt config shell install'];
      if (managers.includes('brew')) return ['brew install worktrunk && wt config shell install'];
      return ['cargo install worktrunk && wt config shell install'];
    },
  },
];

const TIER_LABEL = { required: '필수', feature: '기능별', optional: '선택' };

function which(cmd) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, cmd + ext);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        /* 다음 후보 */
      }
    }
  }
  return null;
}

function run(file, args) {
  const res = spawnSync(file, args, { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS });
  return res.error || res.status !== 0 ? '' : `${res.stdout}\n${res.stderr}`;
}

function parseVersion(text) {
  return text.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? null;
}

function below(version, min) {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) < b[i];
  return false;
}

function probeCommand(name) {
  const file = which(name);
  return { path: file, version: file ? parseVersion(run(file, ['--version'])) : null };
}

/**
 * `gh extension list` 는 gh 로그인이 없으면 실패하므로 확장 폴더의 manifest 를 직접 읽는다.
 * 데이터 폴더는 gh(go-gh config.DataDir)와 같은 순서로 정한다. gh 는 GH_DATA_DIR 를 읽지 않는다.
 */
function probeGhAttach() {
  const dataDir = process.env.XDG_DATA_HOME
    ? path.join(process.env.XDG_DATA_HOME, 'gh')
    : process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'GitHub CLI')
      : path.join(os.homedir(), '.local', 'share', 'gh');
  const dir = path.join(dataDir, 'extensions', 'gh-attach');
  if (!existsSync(dir)) return { path: null, version: null };
  let manifest = '';
  try {
    manifest = readFileSync(path.join(dir, 'manifest.yml'), 'utf8');
  } catch {
    /* 로컬 개발 확장은 manifest 가 없다 */
  }
  return { path: dir, version: parseVersion(manifest.match(/^tag:\s*(.*)$/m)?.[1] ?? '') };
}

/**
 * status
 *   ok        설치됐고 최소 버전을 넘거나 최소 버전이 없다
 *   unknown   실행 파일은 있지만 버전을 읽지 못했다. 설치된 것으로 보고 안내하지 않는다
 *   outdated  최소 버전보다 낮다
 *   missing   찾지 못했다
 */
function check(tool, checkedAt, env) {
  const { path: file, version } = tool.probe ? tool.probe(env) : probeCommand(tool.name);
  const status = !file && !version ? 'missing' : !version ? 'unknown' : tool.min && below(version, tool.min) ? 'outdated' : 'ok';
  return { name: tool.name, path: file, version, checkedAt, status, tier: tool.tier };
}

function needsGuide(tool, record, records, { value: provider, source }) {
  if ((record.status !== 'missing' && record.status !== 'outdated') || !tool.guide) return false;
  if (tool.tier === 'optional') {
    if (provider !== 'worktrunk' && provider !== 'auto') return false;
    // 미설정이면 wt 가 없는 장비가 매 세션 안내를 받지 않는다. 설치했는데 못 쓰는 경우만 알린다(#435).
    return source !== 'default' || record.status === 'outdated';
  }
  if (tool.name === 'gh-attach') return records.gh.status !== 'missing';
  return true;
}

function describe(tool, record) {
  const tag = tool.purpose ? `${TIER_LABEL[tool.tier]}: ${tool.purpose}` : TIER_LABEL[tool.tier];
  if (record.status === 'outdated') {
    return `✗ ${tool.name} ${record.version}: 최소 ${tool.min} 이상이 필요합니다 (${tag})`;
  }
  return `✗ ${tool.name}: 설치되어 있지 않습니다 (${tag})`;
}

/**
 * 세션마다 기록하고 issue-*·gh-setup 도 같은 파일을 쓰므로, 공유 설정 저장(lock + 임시 파일 rename)으로 cli 키만 바꾼다.
 * cli 는 통째로 바꿔 TOOLS 에서 빠진 도구의 기록이 남지 않게 한다.
 * 쓰기 실패는 가이드를 막지 않도록 결과로 돌려준다.
 *
 * @returns {{ result: 'written' | 'written-lock-lost' | 'corrupt' | 'newer' | 'locked' | 'unknown-lock-owner' | 'lock-error' | 'unwritable' | 'stranded', error?: Error }}
 *   written-lock-lost: 기록은 했지만 놓을 때 lock 이 이미 다른 것으로 바뀌어 있었다(LOCK_NOT_OWNER)
 *   stranded: 기록도 못 했고 임시 파일도 지우지 못했다
 */
function recordResults(records) {
  try {
    updateSettingsFile(SETTINGS_PATH, (current) => ({ ...current, cli: records }), [{ scope: 'global-user-settings' }]);
    return { result: 'written' };
  } catch (error) {
    if (error instanceof SettingsError && error.code === 'SETTINGS_CORRUPT') return { result: 'corrupt', error };
    if (error instanceof SettingsError && error.code === 'SETTINGS_SCHEMA_NEWER') return { result: 'newer', error };
    // 설정 폴더에 쓸 수 없거나 폴더 자리에 파일이 있는 것은 lock 문제가 아니라 기록 불가다.
    if (error instanceof LockError && !UNWRITABLE_REASONS.includes(error.reason)) return { result: LOCK_RESULTS[error.code] ?? 'lock-error', error };
    return { result: leftoverTemp() ? 'stranded' : 'unwritable', error };
  }
}

const UNWRITABLE_REASONS = ['permission', 'read-only', 'not-directory', 'dangling'];

const LOCK_RESULTS = {
  LOCK_TIMEOUT: 'locked',
  LOCK_OWNER_UNKNOWN: 'unknown-lock-owner',
  LOCK_NOT_OWNER: 'written-lock-lost',
};

/** 이 프로세스가 쓰다 남긴 임시 파일. */
function leftoverTemp() {
  const dir = path.dirname(SETTINGS_PATH);
  const prefix = `.${path.basename(SETTINGS_PATH)}.${process.pid}.`;
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const name = names.find((entry) => entry.startsWith(prefix) && entry.endsWith('.tmp'));
  return name ? path.join(dir, name) : null;
}

function recordNote({ result, error }) {
  return {
    written: `점검 결과는 ${SETTINGS_PATH} 의 cli 키에 기록했습니다.`,
    'written-lock-lost': `! 점검 결과는 ${SETTINGS_PATH} 의 cli 키에 기록했지만, 기록하는 동안 설정 lock(${error?.path}) 이 다른 프로세스에 의해 지워지거나 바뀌었습니다 (${error?.code}).`,
    corrupt: `! ${SETTINGS_PATH} 의 JSON 이 깨져 있어 점검 결과를 기록하지 않았습니다.`,
    newer: `! ${SETTINGS_PATH} 가 이 플러그인보다 새 schemaVersion 이라 점검 결과를 기록하지 않았습니다. 플러그인을 업데이트하세요.`,
    locked: `! 다른 프로세스가 설정 lock(${error?.path}) 을 쥐고 있어 점검 결과를 기록하지 않았습니다 (${error?.code}).`,
    'unknown-lock-owner': `! 설정 lock 을 잡은 프로세스를 확인할 수 없어 점검 결과를 기록하지 않았습니다. 그 프로세스가 끝났다면 ${error?.claim ?? error?.path} 를 지우세요.`,
    'lock-error': `! 설정 lock(${error?.path}) 을 잡지 못해 점검 결과를 기록하지 않았습니다 (${error?.code}).`,
    unwritable: `! ${SETTINGS_PATH} 에 쓸 수 없어 점검 결과를 기록하지 않았습니다.`,
    stranded: `! ${SETTINGS_PATH} 에 쓸 수 없어 점검 결과를 기록하지 않았고, 임시 파일 ${leftoverTemp()} 도 지우지 못했습니다.`,
  }[result];
}

/**
 * 깨진 설정이어도 점검은 계속한다. 기록 단계가 같은 파일을 다시 읽고 깨졌다고 알린다.
 * EISDIR·권한 같은 파일 오류도 hook 을 멈추지 않는다. readError 로 돌려 한 줄로 알린다.
 */
function settingsForCheck() {
  try {
    return { settings: readIssueSettings() };
  } catch (error) {
    if (error?.code === 'SETTINGS_UNREADABLE' || error?.syscall) return { settings: {}, readError: error };
    if (error instanceof SettingsError) return { settings: {} };
    throw error;
  }
}

/** 세션을 연 저장소의 설정까지 본다. 읽지 못하거나 허용되지 않는 값이면 기본값으로 점검을 계속한다. */
function gitProvider(cwd) {
  try {
    return resolveSetting('git.provider', { root: findRepoRoot(cwd) ?? undefined });
  } catch (error) {
    if (!(error instanceof SettingsError) && !error?.syscall) throw error;
    return { value: SETTINGS_SCHEMA.git.provider.fallback, source: 'default' };
  }
}

/** Antigravity 는 hook 입력을 stdin JSON 으로 준다. 읽지 못하면 최상위 세션으로 본다. */
async function antigravityInput() {
  // 터미널에서 직접 실행하면 stdin 이 끝나지 않는다.
  if (process.stdin.isTTY) return {};
  try {
    // `import process from 'node:process'` 가 stdin 파이프를 non-blocking 으로 열어, readFileSync(0) 은 입력이 늦거나 크면 EAGAIN 으로 실패한다.
    return JSON.parse(await readText(process.stdin)) ?? {};
  } catch {
    return {};
  }
}

function main(input) {
  // Antigravity 는 subagent 대화에서도 SessionStart 를 부른다. 안내는 최상위 대화에 한 번만 낸다.
  // 두 ID 중 하나라도 없으면 최상위로 본다. check-cli.sh 의 subagent_input 과 같은 조건이다.
  const { conversationId, rootConversationId } = input;
  if ([conversationId, rootConversationId].every((id) => typeof id === 'string' && id) && conversationId !== rootConversationId) return;

  const checkedAt = new Date().toISOString();
  const { settings, readError } = settingsForCheck();
  // Antigravity hook 의 작업 폴더는 플러그인 폴더다. 세션 저장소는 입력의 cwd 다.
  const provider = gitProvider(input.cwd);

  const env = { os: settings.platform?.os ?? detectOs() };

  const records = Object.fromEntries(TOOLS.map((tool) => [tool.name, check(tool, checkedAt, env)]));
  const failing = TOOLS.filter((tool) => needsGuide(tool, records[tool.name], records, provider));

  const recorded = recordResults(records);

  if (!failing.length && recorded.result === 'written' && !readError) return;

  const lines = [];
  if (failing.length) {
    const ctx = planContext(
      { ...settings, packageManagers: settings.packageManagers ?? detectPackageManagers(settings.platform?.os ?? detectOs()) },
      {},
    );
    lines.push('[samsara] 세션 시작 CLI 점검: 설치나 업데이트가 필요한 도구가 있습니다. 설치는 자동으로 실행하지 않았습니다.', '');
    for (const tool of failing) {
      lines.push(describe(tool, records[tool.name]));
      for (const cmd of tool.guide(ctx)) lines.push(...cmd.split('\n').map((l) => `  ${l}`));
      lines.push('');
    }
  }
  if (readError) lines.push(`! ${SETTINGS_PATH} 설정을 읽지 못해(${readError.code}) git.provider 를 ${provider.value} 로 보고 점검했습니다.`);
  lines.push(recordNote(recorded));
  const text = lines.join('\n');

  // Claude Code·Codex 는 SessionStart 의 평문 stdout 을 모델에게만 넘긴다. systemMessage 라야 사용자 화면에 보인다.
  if (process.env.CLAUDE_PLUGIN_ROOT) {
    console.log(JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }));
  } else if (ANTIGRAVITY) {
    // 평문이나 Claude 형식 JSON 은 Antigravity 가 해석하지 못해 안내가 버려진다.
    console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }));
  } else {
    console.log(text);
  }
}

main(ANTIGRAVITY ? await antigravityInput() : {});
