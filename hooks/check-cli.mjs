/**
 * 세션 시작 CLI 점검. check-cli.sh 가 node 18+ 를 확인한 뒤 실행한다.
 *
 * 점검 대상마다 설치 경로·버전·상태를 ~/.issue/settings.json 의 `cli` 키에 기록한다.
 * 모두 정상이면 아무것도 출력하지 않는다. 문제가 있으면 OS 별 설치·업데이트 명령을 출력하고,
 * 그 명령을 실행하지는 않는다.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildPlan, detectOs, detectPackageManagers, planContext } from '../skills/gh-setup/scripts/gh-env.mjs';
import { SETTINGS_PATH, readIssueSettings } from '../skills/issue-start/scripts/issue-common.mjs';

const PROBE_TIMEOUT_MS = 3000;
const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-cli.sh');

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
 *   optional  git.provider 가 worktrunk·auto 일 때만 필요하다. 아니면 기록만 한다
 */
const TOOLS = [
  {
    name: 'git',
    tier: 'required',
    min: '2.41.0',
    guide: ({ family }) => [GIT_INSTALL[family] ?? 'https://git-scm.com/downloads 에서 설치합니다.'],
  },
  { name: 'node', tier: 'required', min: '18.0.0' },
  { name: 'gh', tier: 'required', guide: (ctx) => buildPlan(ctx).map((step) => step.run) },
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
    purpose: 'git.provider 가 worktrunk·auto',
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

/** `gh extension list` 는 gh 로그인이 없으면 실패하므로 확장 폴더의 manifest 를 직접 읽는다. */
function probeGhAttach() {
  const dataDir =
    process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'GitHub CLI')
      : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'gh');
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

function check(tool, checkedAt) {
  const { path: file, version } = (tool.probe ?? (() => probeCommand(tool.name)))();
  const installed = Boolean(file) || Boolean(version);
  const status = !installed ? 'missing' : tool.min && version && below(version, tool.min) ? 'outdated' : 'ok';
  return { name: tool.name, path: file, version, checkedAt, status, tier: tool.tier };
}

function needsGuide(tool, record, records, provider) {
  if (record.status === 'ok' || !tool.guide) return false;
  if (tool.tier === 'optional') return provider === 'worktrunk' || provider === 'auto';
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
 * 세션마다 기록하므로 동시에 시작한 세션이 반쯤 쓰인 파일을 읽을 수 있다.
 * 쓰기 직전에 다시 읽어 JSON 이 깨져 있으면 기록을 건너뛰고, 임시 파일을 rename 해 다른 키를 잃지 않는다.
 */
function recordResults(records) {
  let prev = {};
  if (existsSync(SETTINGS_PATH)) {
    try {
      prev = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'));
    } catch {
      return false;
    }
  }
  mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  const tmp = `${SETTINGS_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...prev, cli: records, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  renameSync(tmp, SETTINGS_PATH);
  return true;
}

function main() {
  const checkedAt = new Date().toISOString();
  const settings = readIssueSettings();
  const provider = settings.git?.provider ?? 'native';

  const records = Object.fromEntries(TOOLS.map((tool) => [tool.name, check(tool, checkedAt)]));
  const failing = TOOLS.filter((tool) => needsGuide(tool, records[tool.name], records, provider));

  const unreadable = !recordResults(records);

  if (!failing.length && !unreadable) return;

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
  lines.push(
    unreadable
      ? `! ${SETTINGS_PATH} 의 JSON 이 깨져 있어 점검 결과를 기록하지 않았습니다.`
      : `점검 결과는 ${SETTINGS_PATH} 의 cli 키에 기록했습니다.`,
  );
  console.log(lines.join('\n'));

  if (process.env.GROK_HOOK_EVENT) {
    const problems = failing.map((tool) => {
      const { status, version } = records[tool.name];
      return status === 'outdated' ? `${tool.name} ${version} < ${tool.min}` : `${tool.name} 미설치`;
    });
    if (unreadable) problems.push('settings.json 이 깨져 기록 못 함');
    console.error(
      `[samsara] CLI 점검: ${problems.join(', ')}. 설치 안내는 sh "${ENTRY}" 를 직접 실행해 확인하세요 (기록: ${SETTINGS_PATH} 의 cli 키)`,
    );
    process.exitCode = 1;
  }
}

main();
