#!/usr/bin/env node
/**
 * issue-create.mjs — 착수 전에 이슈를 만드는 보조 스크립트 (저장소·트래커 비종속).
 *
 * 열한 가지 모드로 나뉜다.
 *
 *   1) mode      : 암묵적인 issue-create 개입 여부를 사용자 설정에서 읽는다.
 *   2) gate      : "이슈를 만들 만큼 자리 잡은 프로젝트인가"를 신호로 판정한다.
 *   3) search    : 같은 내용의 이슈가 이미 있는지 찾는다.
 *   4) labels    : 저장소에 실제로 존재하는 라벨만 쓰기 위해 목록을 뽑는다.
 *   5) create    : 이슈를 만들고 issue-start 가 이어받을 request.md 를 남긴다.
 *   6) unlabeled : 라벨이 하나도 없는 기존 이슈를 찾는다.
 *   7) label     : 기존 이슈에 라벨을 붙인다.
 *   8) ensure-label : 표준 라벨이 없을 때 만든다 (사용자 승인 후에만 호출).
 *   9) status    : 진행 상태 라벨을 상호배타적으로 전환한다.
 *  10) version-label : 현재 버전에서 다음 대상 버전 라벨(version:X.Y.Z)을 계산한다.
 *  11) link      : 본문 선행·후행과 Parent 를 GitHub Relationships 에 채운다(멱등).
 *
 * 사용:
 *   node issue-create.mjs mode
 *   node issue-create.mjs gate
 *   node issue-create.mjs search "탭 활성 상태"
 *   node issue-create.mjs labels
 *   node issue-create.mjs create --title "..." --body-file draft.md --label bug --no-parent
 *   node issue-create.mjs unlabeled --state open
 *   node issue-create.mjs label 59 --label bug
 *   node issue-create.mjs ensure-label enhancement
 *   node issue-create.mjs version-label
 *   node issue-create.mjs link 59 --parent 40
 *
 * 이슈 백엔드는 ~/.issue/settings.json 의 provider 설정이 정한다 (github 기본 | jira).
 * 트래커 호출은 전부 issue-tracker.mjs 를 거친다. 이 파일은 gh 를 직접 부르지 않는다.
 *
 * 요구사항: git, Node 18+, (github 면 gh 로그인 / jira 면 baseUrl·projectKey·토큰)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { bodyErrors, bodySections } from './issue-body.mjs';
import { redact } from './issue-redact.mjs';
import {
  git, repoRoot, findRepoRoot, issueDir, ensureIgnoreBlock, parseIssueNumber, resolveSettingOrInvalid,
  WORKSPACE_DIR, STATUS_ORDER, STATUS_LABELS, typeLabels, isStatusLabel,
  predecessorNumbers, successorNumbers, relationMarkdown, dependencyGraph, analyzeDependencies, isIssueDone,
} from './issue-common.mjs';
import { createTracker, gitHost, reportStatusFailure, resolveProviderConfig, setTrackerStatus } from './issue-tracker.mjs';
import { gateAction } from './issue-ontology.mjs';
import { memoTracker, relationFacts } from './issue-relations.mjs';
import { stripAttribution } from './issue-media.mjs';
import { SETTINGS_SCHEMA, reportSettingsError } from './issue-settings.mjs';

export { parseIssueNumber };

/** 성숙도 판정 임계값 */
const THRESHOLD = {
  commits: 20,
  scaffoldCommits: 2, // 이하이면 신호 수와 무관하게 skip
  sourceFiles: 10,
  ready: 4, // 이 점수 이상이면 바로 진행
  ask: 2, // 이 점수 이상이면 사용자에게 한 번 확인
};

const BUILD_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'Makefile',
];

const SOURCE_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|swift|c|cc|cpp|h|hpp|cs|scala|vue|svelte)$/i;
/** 허용되지 않는 값이면 경고할 사유와 함께 안전한 기본값(issue-first)으로 동작한다. */
export function resolveCreateMode({ root, settings } = {}) {
  const { value, source, error } = resolveSettingOrInvalid('issue.createMode', { root, settings });
  if (!error) return { mode: value, source, valid: true };
  return { mode: SETTINGS_SCHEMA.issue.createMode.fallback, source, valid: false, reason: error.message };
}

function usage(exitCode = 2, reason = '') {
  const write = exitCode === 0 ? console.log : console.error;
  if (reason) console.error(`✗ ${redact(reason)}\n`);
  write(`사용법:
  node issue-create.mjs mode
  node issue-create.mjs gate
  node issue-create.mjs search "<질의>" [--repo <owner/name>] [--limit <n>]
  node issue-create.mjs labels [--repo <owner/name>]
  node issue-create.mjs create --title <제목> --body-file <파일> (--parent <번호> | --no-parent) [options]
  node issue-create.mjs unlabeled [--state open|closed|all] [--limit <n>] [--repo <o/n>]
  node issue-create.mjs label <issue-number> --label <name> [--label <name>...]
  node issue-create.mjs ensure-label <name> [--color <hex>] [--desc <설명>]
  node issue-create.mjs status <issue-number> <${STATUS_ORDER.map((s) => s.slice(7)).join('|')}>
  node issue-create.mjs version-label [--bump patch|minor|major]
  node issue-create.mjs link <issue-number> [--parent <번호>]

gate:
  커밋 수·원격·이슈 이력·빌드 설정·소스 규모를 확인해
  READY / ASK / SKIP 중 하나를 출력한다.

create options:
  --title <t>          이슈 제목 (필수)
  --body-file <f>      이슈 본문 마크다운 파일 (필수)
  --parent <번호>      새 이슈를 이 이슈의 sub-issue 로 연결한다 (--no-parent 와 둘 중 하나 필수)
  --no-parent          Parent 없이 만든다고 명시한다
  --no-dependencies    본문에 \`## 선행 이슈\`·\`## 후행 이슈\` 가 없을 때(저장소 템플릿) 선후 관계가 없다고 명시한다
                       본문 선행은 Blocked by, 후행은 Blocking 으로 생성 뒤 연결하고 되읽어 확인한다
                       연결에 실패하면 RELATIONS=incomplete 와 exit 3 — link 로 다시 채운다
  --label <name>       라벨 (필수, 여러 번 지정 가능, 저장소에 있는 것만. version:X.Y.Z 는 없으면 만든다)
  --no-label           성격 라벨 없이 만든다. 의도적으로 규칙을 벗어날 때만 쓴다
  --no-status          생성 시 status:open 자동 부착을 생략한다
  --bump <단계>        대상 버전 라벨의 단계 (patch 기본 | minor | major). major 는 사용자가 명시했을 때만
  --require-existing-version-label  버전 라벨이 없거나 조회할 수 없으면 생성하지 않고 중단한다
  --no-version         대상 버전 라벨(version:X.Y.Z) 자동 부착을 생략한다
                       --label version:X.Y.Z 를 직접 넘기면 --bump·--no-version 보다 그 값이 우선한다
                       현재 origin과 다른 저장소에는 자동으로 붙이지 않는다
  --assignee <login>   담당자 (@me 가능)
  --request-file <f>   원본 요청 기록. 생략 시 --body-file 을 복사
  --skip-body-validation <사유>  본문 규격 검사를 생략하고 요청 기록에 사유를 남김
  --duplicate-review-file <f>  candidate/targets JSON으로 생성 전 중복을 검토
  --duplicate-decision-id <id> 사람이 GitHub에 남긴 duplicate-of 결정 식별자
  --skip-duplicate-review       검토 불가 사유가 있는 명시적 예외
  --repo <[host/]o/n>  대상 저장소 (github 트래커 전용); origin과 일치함을 확인할 수 없으면 --skip-body-validation "사유" 필수

link:
  이슈 본문의 선행·후행을 Blocked by·Blocking 으로, --parent 를 Parent 로 채운다.
  이미 있는 관계는 건드리지 않아 여러 번 실행해도 결과가 같다. Jira 는 건너뛴다.

request.md 는 ${WORKSPACE_DIR}/<번호>/ 에 남고, ${WORKSPACE_DIR} 는 .gitignore 에 자동 등록된다.
  --dry-run            트래커를 호출하지 않고 실행 계획만 출력
  -h, --help           이 도움말

이슈 백엔드는 ~/.issue/settings.json 의 provider.type 이 정한다 (github 기본 | jira).
암묵적인 이슈 등록 여부는 issue.createMode 가 정한다 (issue-first 기본 | direct).
`);
  process.exit(exitCode);
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (res.error) throw res.error;
  return { ...res, stderr: redact(res.stderr ?? '') };
}

/* ------------------------------------------------------------------- mode */

function cmdMode() {
  const result = resolveCreateMode({ root: findRepoRoot() });
  if (!result.valid) console.warn(`! ${result.reason} — ${result.mode} 로 동작한다.`);
  console.log(`MODE=${result.mode}`);
  console.log(`MODE_SOURCE=${result.source}`);
  if (!result.valid) console.log('INVALID_MODE=1');
}

/* ------------------------------------------------------------------- gate */

export function verdictOf({ score, commits }) {
  if (commits <= THRESHOLD.scaffoldCommits) return 'SKIP';
  if (score >= THRESHOLD.ready) return 'READY';
  if (score >= THRESHOLD.ask) return 'ASK';
  return 'SKIP';
}

function cmdGate(root, tracker) {
  const commits = Number(run('git', ['rev-list', '--count', 'HEAD'], { cwd: root }).stdout?.trim() || 0);

  const remotes = (run('git', ['remote'], { cwd: root }).stdout ?? '').trim().split('\n').filter(Boolean);
  const repo = remotes.length ? gitHost.repoInfo(root) : null;
  const hasRemote = Boolean(repo?.nameWithOwner);

  // 이슈 이력은 트래커에, PR 이력은 코드 호스트에 있다. 트래커가 Jira 여도 둘 다 본다.
  let hasHistory = false;
  if (hasRemote) {
    hasHistory = tracker.hasIssueHistory() || gitHost.hasPrHistory({ cwd: root });
  }

  const tracked = (run('git', ['ls-files'], { cwd: root }).stdout ?? '').split('\n').filter(Boolean);
  const hasBuildFile = BUILD_FILES.some((f) => existsSync(path.join(root, f)));
  const sourceFiles = tracked.filter((f) => SOURCE_RE.test(f)).length;

  const signals = [
    [`commits>=${THRESHOLD.commits}`, commits >= THRESHOLD.commits, `${commits}개`],
    ['remote+gh', hasRemote, hasRemote ? repo.nameWithOwner : '없음'],
    ['issue/pr-history', hasHistory, hasHistory ? '있음' : '없음'],
    ['build-config', hasBuildFile, BUILD_FILES.filter((f) => existsSync(path.join(root, f))).join(', ') || '없음'],
    [`source>=${THRESHOLD.sourceFiles}`, sourceFiles >= THRESHOLD.sourceFiles, `${sourceFiles}개`],
  ];
  const score = signals.filter(([, ok]) => ok).length;
  const verdict = verdictOf({ score, commits });

  for (const [name, ok, detail] of signals) {
    console.log(`  ${ok ? '✓' : '·'} ${name.padEnd(20)} ${detail}`);
  }
  console.log('');
  console.log(`SIGNALS=${signals.filter(([, ok]) => ok).map(([n]) => n).join(',') || '(없음)'}`);
  console.log(`SCORE=${score}/${signals.length}`);
  console.log(`VERDICT=${verdict}`);
}

/* ----------------------------------------------------------------- search */

function cmdSearch(query, opts, tracker) {
  if (!query) {
    console.error('✗ 검색어가 필요하다 (예: search "탭 활성 상태")');
    usage();
  }
  const list = tracker.issueList({ state: 'open', limit: Number(opts.limit ?? 5), search: query });
  if (list === null) {
    console.log('MATCHES=0');
    console.log('SEARCH_FAILED=1');
    return;
  }
  const tokens = new Set(String(query).toLowerCase().split(/\s+/).filter((token) => token.length > 1));
  const score = (it) => {
    const titleTokens = new Set(String(it.title ?? '').toLowerCase().split(/\s+/).filter((token) => token.length > 1));
    const shared = [...tokens].filter((token) => titleTokens.has(token)).length;
    return tokens.size ? Number((shared / tokens.size).toFixed(3)) : 0;
  };
  const candidates = list.map((it) => ({ ...it, duplicateScore: score(it) }));
  for (const it of candidates) {
    const labels = (it.labels ?? []).map((l) => l.name).join(', ');
    console.log(`  ${it.key ?? `#${it.number}`} ${it.title}${labels ? `  [${labels}]` : ''}`);
    console.log(`     duplicate-candidate=${it.duplicateScore >= 0.72 ? 'review' : 'distinct'} score=${it.duplicateScore}`);
    console.log(`     ${it.url}`);
  }
  if (!list.length) console.log('  (유사한 열린 이슈 없음)');
  console.log('');
  console.log(`MATCHES=${list.length}`);
  console.log(`MATCH_NUMBERS=${list.map((i) => i.number).join(' ')}`);
  console.log(`DUPLICATE_REVIEW_NUMBERS=${candidates.filter((it) => it.duplicateScore >= 0.72).map((it) => it.number).join(' ')}`);
}

/* ----------------------------------------------------------------- labels */

function cmdLabels(tracker) {
  const list = tracker.labelList();
  if (list === null) {
    console.error('✗ 라벨 목록을 읽지 못했다. 트래커 인증·네트워크를 확인한다.');
    console.log('LABELS_FAILED=1');
    process.exit(2);
  }
  for (const l of list) console.log(`  ${l.name}${l.description ? `  — ${l.description}` : ''}`);
  console.log('');
  console.log(`LABELS=${list.map((l) => l.name).join(',')}`);
}

/* -------------------------------------------------------- label 점검·부착 */

/** 표준 라벨과 GitHub 기본 색상. ensure-label 이 만들 때 쓴다. */
const STANDARD_LABELS = {
  bug: { color: 'd73a4a', description: "Something isn't working" },
  enhancement: { color: 'a2eeef', description: 'New feature or request' },
  documentation: { color: '0075ca', description: 'Improvements or additions to documentation' },
  chore: { color: 'cfd3d7', description: 'Maintenance and cleanup' },
};

function cmdUnlabeled(opts, tracker) {
  const list = tracker.issueList({ state: opts.state ?? 'open', limit: Number(opts.limit ?? 50) });
  if (list === null) {
    console.log('UNLABELED=0');
    console.log('LIST_FAILED=1');
    return;
  }
  const names = (it) => (it.labels ?? []).map((label) => label.name);
  const bare = list.filter((it) => !natureLabels(names(it)).length);
  const noStatus = list.filter((it) => !names(it).some(isStatusLabel));
  console.log('성격 라벨 없음:');
  for (const it of bare) {
    console.log(`  ${it.key ?? `#${it.number}`} ${it.title}`);
    console.log(`     ${it.url}`);
  }
  if (!bare.length) console.log('  (없음)');
  console.log('');
  console.log('진행 상태 라벨 없음:');
  for (const it of noStatus) console.log(`  ${it.key ?? `#${it.number}`} ${it.title}`);
  if (!noStatus.length) console.log('  (없음)');
  console.log('');
  console.log(`SCANNED=${list.length}`);
  console.log(`UNLABELED=${bare.length}`);
  console.log(`UNLABELED_NUMBERS=${bare.map((i) => i.number).join(' ')}`);
  console.log(`NO_STATUS=${noStatus.length}`);
  console.log(`NO_STATUS_NUMBERS=${noStatus.map((i) => i.number).join(' ')}`);
}

function cmdLabel(number, opts, tracker) {
  if (!number) {
    console.error('✗ 이슈 번호가 필요하다 (예: label 59 --label bug)');
    usage();
  }
  if (!opts.labels.length && !opts.removeLabels.length) {
    console.error('✗ --label 또는 --remove-label 이 하나 이상 필요하다.');
    usage();
  }
  const display = tracker.displayKey(number);

  if (opts.dryRun) {
    console.log(`(dry-run) ${tracker.provider}: ${display} ← ${opts.labels.join(', ')}`);
    return;
  }
  const res = opts.labels.length
    ? tracker.issueAddLabels(number, opts.labels)
    : tracker.issueRemoveLabels(number, opts.removeLabels);
  if (!res.ok) {
    console.log(`LABELED=0`);
    console.log(`FAILED_ISSUE=${number}`);
    return;
  }
  console.log(`✓ ${display} ${opts.labels.length ? `← ${opts.labels.join(', ')}` : `✂ ${opts.removeLabels.join(', ')}`}`);
  console.log('');
  console.log('LABELED=1');
  console.log(`ISSUE_NUMBER=${number}`);
}

function cmdEnsureLabel(name, opts, tracker) {
  if (!name) {
    console.error('✗ 라벨 이름이 필요하다 (예: ensure-label enhancement)');
    usage();
  }
  const existing = (tracker.labelList() ?? []).map((l) => l.name);
  if (existing.includes(name)) {
    console.log(`✓ 이미 있다: ${name}`);
    console.log('');
    console.log('CREATED=0');
    console.log(`LABEL=${name}`);
    return;
  }

  const preset = STANDARD_LABELS[name] ?? {};
  const spec = {
    color: opts.color ?? preset.color ?? 'ededed',
    description: opts.desc ?? preset.description,
  };

  if (opts.dryRun) {
    console.log(`(dry-run) ${tracker.provider}: 라벨 생성 ${name} (color=${spec.color})`);
    return;
  }
  const res = tracker.labelCreate(name, spec);
  // Jira 는 라벨을 미리 만들지 않는다. 실패가 아니라 "할 일이 없다"이므로 그렇게 보고한다.
  if (res.noop) {
    console.log(`· 생성 생략: ${name} — ${res.note}`);
    console.log('');
    console.log('CREATED=0');
    console.log(`NOOP=1`);
    console.log(`LABEL=${name}`);
    return;
  }
  console.log(res.created ? `✓ 라벨 생성: ${name}` : `✗ 라벨 생성 실패: ${name}`);
  console.log('');
  console.log(`CREATED=${res.created ? 1 : 0}`);
  console.log(`LABEL=${name}`);
}

/* ---------------------------------------------------------- 대상 버전 라벨 */

const VERSION_LABEL_COLOR = 'fbca04';
const BUMP_LEVELS = ['patch', 'minor', 'major'];

const jsonVersion = (raw) => JSON.parse(raw)?.version;
// 의존성·도구 설정 테이블의 version 은 프로젝트 버전이 아니다. 패키지 테이블 안에서만 읽는다.
const tomlVersion = (raw) => {
  let inPackage = false;
  for (const line of raw.split('\n')) {
    const table = /^\s*\[([^\]]+)\]/.exec(line);
    if (table) inPackage = ['package', 'project', 'tool.poetry'].includes(table[1].trim());
    else if (inPackage) {
      const version = /^\s*version\s*=\s*"([^"]+)"/.exec(line);
      if (version) return version[1];
    }
  }
  return undefined;
};

/** 버전이 적혀 있을 만한 파일. 저장소마다 다르므로 흔한 것만 본다. */
const VERSION_FILES = [
  ['VERSION', (raw) => raw.trim()],
  ['package.json', jsonVersion],
  ['.claude-plugin/plugin.json', jsonVersion],
  ['pyproject.toml', tomlVersion],
  ['Cargo.toml', tomlVersion],
];

export function parseSemver(input) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(input ?? '').trim());
  return match ? match.slice(1).map(Number) : null;
}

const compareSemver = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export function isVersionLabel(name) {
  return /^version:/i.test(String(name ?? ''));
}

/** status·version 을 걸러낸 성격 라벨만 남긴다. 버전 라벨만으로는 성격 라벨 게이트를 통과하지 못한다. */
export function natureLabels(labels = []) {
  return typeLabels(labels).filter((l) => !isVersionLabel(l));
}

/** "0.3.8" + patch → "version:0.3.9" */
export function versionLabelFor(current, level = 'patch') {
  const version = parseSemver(current);
  if (!version || !BUMP_LEVELS.includes(level)) return null;
  const [major, minor, patch] = version;
  const next = level === 'major' ? [major + 1, 0, 0] : level === 'minor' ? [major, minor + 1, 0] : [major, minor, patch + 1];
  return `version:${next.join('.')}`;
}

/**
 * 지금 체크아웃의 현재 버전. HEAD 에서 도달 가능한 semver 태그와 버전 파일 중 가장 높은 값을 쓴다.
 * bump 는 merge 됐는데 태그가 아직 없는 상태에서도 파일 쪽이 이기므로 다음 버전이 밀리지 않는다.
 * 둘 다 없으면 버전 관리를 하지 않는 저장소로 보고 null 을 돌려준다.
 */
export function detectCurrentVersion(root) {
  const candidates = [];
  const tags = run('git', ['tag', '--list', '--merged', 'HEAD'], { cwd: root }).stdout ?? '';
  for (const tag of tags.split('\n').map((line) => line.trim()).filter(Boolean)) {
    candidates.push({ raw: tag, source: `tag ${tag}` });
  }
  for (const [file, read] of VERSION_FILES) {
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    try { candidates.push({ raw: read(readFileSync(full, 'utf8')), source: file }); } catch { /* 못 읽는 파일은 버전 소스가 아니다 */ }
  }
  let best = null;
  for (const { raw, source } of candidates) {
    const parsed = parseSemver(raw);
    if (!parsed) continue;
    if (!best || compareSemver(parsed, best.parsed) > 0) best = { parsed, version: parsed.join('.'), source };
  }
  return best ? { version: best.version, source: best.source } : null;
}

function cmdVersionLabel(root, opts) {
  const current = detectCurrentVersion(root);
  if (!current) {
    console.log('  (버전 태그·버전 파일 없음 — 버전 라벨을 붙이지 않는다)');
    console.log('');
    console.log('VERSIONED=0');
    return;
  }
  console.log(`  현재 버전 ${current.version}  (${current.source})`);
  console.log('');
  console.log('VERSIONED=1');
  console.log(`CURRENT_VERSION=${current.version}`);
  console.log(`VERSION_LABEL=${versionLabelFor(current.version, opts.bump ?? 'patch')}`);
  console.log(`PATCH_LABEL=${versionLabelFor(current.version, 'patch')}`);
  console.log(`MINOR_LABEL=${versionLabelFor(current.version, 'minor')}`);
}

/**
 * 버전 라벨이 저장소에 없으면 노란색으로 만든다. 붙여도 되는 상태면 true.
 * 라벨 목록은 100개까지만 오므로 목록에 없다고 없는 것이 아니다. "이미 있다"는 생성 실패는 성공으로 본다.
 */
export function ensureVersionLabel(tracker, name) {
  if ((tracker.labelList() ?? []).some((l) => l.name === name)) return true;
  const res = tracker.labelCreate(name, {
    color: VERSION_LABEL_COLOR,
    description: `v${name.slice('version:'.length)} 릴리즈 대상 작업`,
  });
  return Boolean(res.noop || res.created || /already exists/i.test(String(res.err ?? '')));
}

/* ----------------------------------------------------------------- create */

function ensureInitialStatusLabel(tracker) {
  const label = 'status:open';
  const exists = () => {
    const { labels, error } = tracker.labelListResult(label);
    if (error) {
      console.error(`✗ ${label} 라벨 조회 실패: ${error}`);
      process.exit(2);
    }
    return labels.some(item => item.name === label);
  };
  if (exists()) return;
  const { created, err } = tracker.labelCreate(label, STATUS_LABELS[label]);
  if (created) return;
  if (/already exists/i.test(err ?? '')) {
    if (exists()) return;
    console.error(`✗ 중복 응답 뒤 정확한 이름의 ${label} 라벨을 찾지 못했다. 저장소 라벨의 대소문자를 확인한다.`);
  } else {
    console.error(`✗ ${label} 라벨 생성 실패: ${redact(err || '알 수 없는 오류')}`);
  }
  process.exit(2);
}

function reviewDuplicates(file) {
  const source = path.resolve(file);
  if (!existsSync(source)) throw new Error(`중복 검토 파일이 없다: ${source}`);
  const input = JSON.parse(readFileSync(source, 'utf8'));
  if (!input?.candidate || !Array.isArray(input.targets)) throw new Error('중복 검토 JSON은 candidate와 targets 배열이 필요하다');
  return input.targets.map((target) => evaluateDuplicate(input.candidate, target));
}

function evaluateDuplicate(candidate, target) {
  const conditions = Object.fromEntries(['subject', 'outcome', 'scope', 'acceptance'].map((field) => {
    const left = candidate[field];
    const right = target[field];
    const known = left != null && left !== 'unknown' && right != null && right !== 'unknown';
    return [field, { result: !known ? 'unknown' : left === right ? 'match' : 'mismatch' }];
  }));
  const results = Object.values(conditions).map((condition) => condition.result);
  const allMatch = target.status === 'open' && results.every((result) => result === 'match');
  return {
    candidate: target.number ?? null,
    conditions,
    verdict: allMatch ? 'duplicate-review-required' : results.includes('unknown') ? 'review-or-create' : 'distinct',
  };
}

/**
 * 등록 전에 본문의 선행·후행이 만들 의존을 검사한다. 번호가 아직 없는 새 이슈는 0 으로 둔다.
 * 이미 있는 이슈에 관계를 채울 때(link)는 self 에 그 번호를 넘긴다.
 * 연결은 양쪽에 남기므로 `## 후행 이슈` 의 이슈는 새 이슈를 선행으로 갖게 된다. 그 간선까지 넣어 순환을 본다.
 * 그래프는 본문 선행과 GitHub Blocked by 를 함께 따라가므로 Relationships 로만 건 의존이 만드는 순환도 잡힌다.
 * 막을 것은 새 이슈가 낀 순환(newCycles), 본문에 적은 없는 번호(writtenMissing), 이슈가 아닌 PR 번호(writtenNotIssue)다.
 * 나머지는 기존 이슈의 문제라 경고만 한다.
 * 선행·후행이 없으면 null.
 */
export function dependencyCheck(tracker, body, self = 0) {
  const predecessors = predecessorNumbers(body);
  const successors = successorNumbers(body);
  if (!predecessors.length && !successors.length) return null;
  // 이미 있는 이슈면 그 이슈부터 따라가 자기 Blocked by 로 생기는 순환도 본다.
  const graph = dependencyGraph(tracker, [...(self ? [self] : []), ...predecessors, ...successors]);
  const known = graph.get(self)?.predecessors ?? [];
  graph.set(self, { status: 'open', predecessors: [...new Set([...known, ...predecessors])] });
  for (const s of successors) {
    const node = graph.get(s);
    if (!node.predecessors.includes(self)) node.predecessors.push(self);
  }
  const result = analyzeDependencies(graph, [self]);
  const written = [...predecessors, ...successors];
  return {
    ...result,
    newCycles: result.cycles.filter((cycle) => cycle.includes(self)),
    writtenMissing: result.missing.filter((n) => written.includes(n)),
    writtenNotIssue: result.notIssue.filter((n) => written.includes(n)),
  };
}

function relationshipBody(body) {
  const { sections } = bodySections(relationMarkdown(body));
  return ['선행 이슈', '후행 이슈']
    .filter(heading => sections.has(heading))
    .map(heading => [`## ${heading}`, ...sections.get(heading)].join('\n'))
    .join('\n');
}

/** 본문에 선후 관계 섹션(`## 선행 이슈`·`## 후행 이슈`)이 하나라도 있는가. 없으면 --no-dependencies 로 명시해야 한다. */
export function hasDependencySections(body) {
  return Boolean(relationshipBody(body));
}

/** 본문과 --parent 가 선언한 관계. 선행 → Blocked by, 후행 → Blocking. */
export function declaredRelations(body, parent = null) {
  const visible = relationshipBody(body);
  return { parent: parent ?? null, blockedBy: predecessorNumbers(visible), blocking: successorNumbers(visible) };
}

const hasRelations = (want) => Boolean(want.parent) || want.blockedBy.length > 0 || want.blocking.length > 0;
const issueRepo = (url) => String(url ?? '').replace(/\/issues\/\d+\/?$/, '').toLowerCase();
const sameIssueRepo = (issue, node) => !node.url || !issue.url || issueRepo(node.url) === issueRepo(issue.url);
const localIssueNumber = (value) => /^#?\d+$/.test(String(value ?? '')) && Number.isSafeInteger(Number(String(value).replace(/^#/, '')))
  ? Number(String(value).replace(/^#/, '')) : null;

function relationLinkProblems(tracker, body) {
  const lines = body.split(/\r?\n/);
  const problems = [];
  for (const heading of ['선행 이슈', '후행 이슈']) {
    const start = lines.findIndex(line => new RegExp(`^##\\s+${heading}\\s*$`).test(line));
    if (start === -1) continue;
    for (const line of lines.slice(start + 1)) {
      if (/^#{1,2}\s/.test(line)) break;
      const link = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?\[#(\d+)\]\(<?([^\s)>]+)/.exec(line);
      if (!link) continue;
      const [, number, url] = link;
      const found = tracker.issueLookup(Number(number));
      const normalize = value => String(value ?? '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();
      if (!found.issue?.url || normalize(url) !== normalize(found.issue.url)) {
        problems.push(`${heading} #${number} 의 링크가 대상 저장소의 같은 이슈를 가리켜야 한다: ${url}`);
      }
    }
  }
  return problems;
}

/** 선언한 관계 중 관계 응답에 아직 없는 것. 다른 저장소의 같은 번호는 있는 것으로 치지 않는다. */
export function missingRelations(relations, want) {
  const has = (list, n) => list.nodes.some((node) => node.number === n && sameIssueRepo(relations, node));
  return {
    parent: want.parent && !(relations.parent?.number === want.parent && sameIssueRepo(relations, relations.parent)) ? want.parent : null,
    blockedBy: want.blockedBy.filter((n) => !has(relations.blockedBy, n)),
    blocking: want.blocking.filter((n) => !has(relations.blocking, n)),
  };
}

/** 사람이 읽을 관계 목록. */
export function describeRelations(r) {
  return [
    ...(r.parent ? [`Parent #${r.parent}`] : []),
    ...r.blockedBy.map((n) => `Blocked by #${n}`),
    ...r.blocking.map((n) => `Blocking #${n}`),
  ];
}

function proposedRelationships(tracker, want, number, oldParent, repo) {
  const newIssue = { number, url: `${repo}/issues/${number}`, state: 'OPEN', body: '', labels: [] };
  const empty = { nodes: [], totalCount: 0 };
  const node = (id) => {
    if (id === 0) return newIssue;
    const found = tracker.issueLookup(id).issue;
    return { number: id, state: found?.state ?? 'OPEN', url: found?.url ?? `${repo}/issues/${id}` };
  };
  const update = (list, additions, remove = null) => {
    const nodes = list.nodes.filter(item => item.number !== remove || !sameIssueRepo(newIssue, item));
    for (const id of additions) {
      if (!nodes.some(item => item.number === id && sameIssueRepo(newIssue, item))) nodes.push(node(id));
    }
    return { nodes, totalCount: list.totalCount + nodes.length - list.nodes.length };
  };
  return memoTracker({
    provider: tracker.provider,
    issueLookup(id) {
      return id === 0 ? { issue: newIssue } : tracker.issueLookup(id);
    },
    issueRelations(id) {
      const result = id === 0
        ? { relations: { url: newIssue.url, parent: null, subIssues: empty, blockedBy: empty, blocking: empty } }
        : tracker.issueRelations(id);
      if (!result.relations) return result;
      const current = result.relations;
      const parent = id === number && want.parent ? node(want.parent) : current.parent;
      const subIssues = id === want.parent ? update(current.subIssues, [number])
        : id === oldParent && want.parent ? update(current.subIssues, [], number) : current.subIssues;
      const blockers = id === number ? want.blockedBy : want.blocking.includes(id) ? [number] : [];
      return { relations: { ...current, parent, subIssues, blockedBy: update(current.blockedBy, blockers) } };
    },
  });
}

function gateGraph(tracker, roots) {
  const graph = new Map();
  const pending = [...roots];
  let problem;
  while (pending.length) {
    const number = pending.pop();
    if (graph.has(number)) continue;
    const found = tracker.issueLookup(number);
    const issue = found.issue;
    if (!issue || isIssueDone(issue)) {
      graph.set(number, { status: issue ? 'done' : 'missing', predecessors: [] });
      if (!issue && !found.missing && !found.notIssue) problem ??= `#${number} 이슈 조회 실패: ${found.error ?? '이슈 응답 없음'}`;
      continue;
    }
    const facts = relationFacts(tracker, number, issue);
    const subIssueReason = facts.reasons.find(reason => reason.code === 'HAS_OPEN_SUB_ISSUES');
    const unknown = facts.reasons.find(reason => reason.code === 'UNVERIFIED');
    if (unknown) problem ??= unknown.detail;
    if (facts.externalParent) problem ??= `#${number} 의 다른 저장소 Parent 사슬을 확인할 수 없다: ${facts.externalParent}`;
    const external = facts.external.find(node => String(node.state).toUpperCase() !== 'CLOSED')?.url ?? facts.inheritedExternal[0];
    if (external) problem ??= `#${number} 의 다른 저장소 선행 관계를 확인할 수 없다: ${external}`;
    const subIssues = tracker.issueRelations(number).relations?.subIssues.nodes ?? [];
    const openChildren = new Set(subIssueReason?.issues);
    const children = subIssues.filter(node => openChildren.has(node.number) && sameIssueRepo(issue, node)).map(node => node.number);
    if (subIssues.some(node => openChildren.has(node.number) && !sameIssueRepo(issue, node))) {
      problem ??= `#${number} 의 다른 저장소 하위 이슈를 확인할 수 없다.`;
    }
    const predecessors = [...new Set([...facts.numbers, ...facts.inherited, ...children])];
    graph.set(number, { status: 'open', predecessors });
    pending.push(...predecessors);
  }
  return { graph, problem };
}

/**
 * 관계를 걸기 전에 막을 것을 찾는다. 반환: 문제 문장 배열(비면 통과).
 * gh 가 관계를 읽을 수 있는지, Parent 가 열린 이슈인지, 선행에 Parent·조상이 있지 않은지(교착)를 본다.
 * 조상의 하위 이슈가 그 조상을 기다리면 조상은 하위 이슈가 끝나기 전에 끝날 수 없어 둘 다 멈춘다.
 * self 는 관계를 걸 이슈 번호다(새 이슈면 null). 순환은 dependencyCheck 가 본다.
 */
export function relationPreflight(tracker, want, { self = null } = {}) {
  const t = memoTracker(tracker);
  const numbers = [...(want.parent ? [want.parent] : []), ...want.blockedBy, ...want.blocking];
  if (!numbers.length) return [];
  const p = want.parent;
  if (p) {
    if (p === self) return [`Parent #${p} 가 이슈 자신이다.`];
    const found = t.issueLookup(p);
    if (!found.issue) {
      const why = found.missing ? '없는 이슈' : found.notIssue ? '이슈가 아닌 PR 번호' : `조회 실패: ${found.error}`;
      return [`Parent #${p}: ${why}`];
    }
    if (String(found.issue.state).toUpperCase() === 'CLOSED') return [`Parent #${p} 가 닫혔다. 열린 이슈만 Parent 로 쓴다.`];
  }
  const probe = t.issueRelations(numbers[0]);
  if (probe.code === 'GH_TOO_OLD') return [`gh 가 관계를 지원하지 않는다: ${probe.error}`];
  if (probe.unsupported) return ['서버에 GitHub Relationships 필드가 없어 관계를 등록할 수 없다(GHES 는 sub-issue 3.17+, blocked-by 3.19+).'];
  if (probe.error) return [`#${numbers[0]} 관계 조회 실패: ${probe.error}`];
  if (!probe.relations) return [`#${numbers[0]} 관계 응답이 없다.`];
  const original = memoTracker({
    provider: t.provider,
    issueLookup(number) {
      const found = t.issueLookup(number);
      return found.issue ? { issue: { ...found.issue, body: relationshipBody(found.issue.body) } } : found;
    },
    issueRelations: t.issueRelations,
  });
  const old = self && p ? t.issueRelations(self) : null;
  if (old && !old.relations) return [`#${self} 관계 조회 실패: ${old.error ?? '관계 응답 없음'}`];
  const oldParent = old?.relations.parent;
  if (oldParent && !sameIssueRepo(old.relations, oldParent)) return [`#${self} 의 다른 저장소 Parent 사슬을 확인할 수 없다: ${oldParent.url}`];

  const id = self ?? 0;
  const projected = proposedRelationships(original, want, id, oldParent?.number, issueRepo(probe.relations.url));
  const previousIssue = self && p ? original.issueLookup(self).issue : null;
  const oldAncestors = previousIssue ? relationFacts(original, self, previousIssue).ancestors : [];
  const projectedIssue = projected.issueLookup(id).issue;
  const newAncestors = projectedIssue ? relationFacts(projected, id, projectedIssue).ancestors : [];
  const roots = [id, ...numbers, ...oldAncestors, ...newAncestors];
  const after = gateGraph(projected, roots);
  if (after.problem) return [after.problem];
  const cycles = analyzeDependencies(after.graph, []).cycles;
  if (!cycles.length) return [];
  const before = gateGraph(original, roots.filter(number => number !== 0));
  const existing = analyzeDependencies(before.graph, []).cycles;
  const blockingCycle = cycles.find(cycle => cycle.includes(id)
    || !existing.some(previous => cycle.every(number => previous.includes(number))));
  if (!blockingCycle) return [];
  const members = blockingCycle.map(number => number ? `#${number}` : '새 이슈').join(', ');
  return [`교착: 착수 게이트의 선행·상위·하위 관계가 순환한다(${members}).`];
}

/**
 * 선언한 관계를 채우고 되읽어 확인한다. 이미 있는 관계는 다시 걸지 않는다(멱등).
 * 반환: { ok, linked: 이번에 건 관계, missing: 되읽은 뒤에도 없는 관계, err }
 */
export function linkRelations(tracker, number, want) {
  const before = tracker.issueRelations(number);
  if (!before.relations) return { ok: false, linked: [], missing: describeRelations(want), err: before.error ?? '관계 조회 실패' };
  const todo = missingRelations(before.relations, want);
  if (!hasRelations(todo)) return { ok: true, linked: [], missing: [], err: null };
  const r = tracker.issueLink(number, todo);
  const after = tracker.issueRelations(number);
  if (!after.relations) return { ok: false, linked: [], missing: describeRelations(todo), err: r.err ?? after.error ?? '관계 되읽기 실패' };
  const left = missingRelations(after.relations, want);
  const ok = !hasRelations(left);
  const missing = describeRelations(left);
  return { ok, linked: describeRelations(todo).filter((relation) => !missing.includes(relation)), missing, err: ok ? null : r.err };
}

/** 관계 검사 결과를 출력하고, 막을 것이 있으면 exit 2. */
function stopOnRelationProblems(deps, problems) {
  if (deps) {
    const name = (n) => (n === 0 ? '새 이슈' : `#${n}`);
    const { newCycles: cycles, writtenMissing: missing, writtenNotIssue: notIssue } = deps;
    for (const cycle of cycles) console.error(`✗ 선행·후행 의존이 순환한다: ${cycle.map(name).join(', ')}`);
    if (missing.length) console.error(`✗ 없는 이슈를 선행·후행으로 적었다: ${missing.map(name).join(', ')}`);
    if (notIssue.length) console.error(`✗ 이슈가 아닌 PR 번호를 선행·후행으로 적었다: ${notIssue.map(name).join(', ')}`);
    if (cycles.length || missing.length || notIssue.length) process.exit(2);
    for (const cycle of deps.cycles) console.warn(`  ! 기존 이슈끼리 순환한다(이번 등록과 무관): ${cycle.map(name).join(', ')}`);
    if (deps.missing.length) console.warn(`  ! 기존 이슈가 없는 번호를 선행으로 적었다: ${deps.missing.map(name).join(', ')}`);
    if (deps.notIssue.length) console.warn(`  ! 기존 이슈가 PR 번호를 선행으로 적었다: ${deps.notIssue.map(name).join(', ')}`);
    if (deps.unknown.length) console.warn(`  ! ${deps.unknown.map(name).join(', ')} 조회 실패로 순환 검사를 끝내지 못했다. 완료로 보지 않는다.`);
    console.log(`DEPENDENCY_CHECK=${deps.unknown.length ? 'incomplete' : 'ok'}`);
  }
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    console.error('  관계를 걸 수 없는 상태라 등록하지 않았다.');
    process.exit(2);
  }
}

/** 관계 연결 결과를 출력한다. 반환: exit 코드(0 | 3). */
function reportLink(number, result, { parent, url }) {
  for (const item of result.linked) console.log(`  관계 연결: ${item}`);
  if (result.ok) {
    console.log('RELATIONS=ok');
    return 0;
  }
  console.error(`✗ #${number} 관계 연결이 끝나지 않았다: ${result.missing.join(', ')}${result.err ? ` — ${result.err}` : ''}`);
  const repo = /^https?:\/\/([a-z0-9.-]+\/[a-z0-9_.-]+\/[a-z0-9_.-]+)\/issues\/\d+\/?$/i.exec(url)?.[1];
  const target = repo ? ` --repo ${repo}` : ' --repo HOST/OWNER/REPO';
  console.error(`  이슈를 다시 만들지 말고 link 로 채운다: issue-create.mjs link ${number}${parent ? ` --parent ${parent}` : ''}${target}`);
  console.log('RELATIONS=incomplete');
  return 3;
}

function githubRemote(root, name) {
  const remote = git(['remote', 'get-url', name], { cwd: root }).out.trim();
  let host;
  let pathname;
  try {
    const url = new URL(remote);
    if (!['https:', 'http:', 'ssh:', 'git:', 'git+ssh:'].includes(url.protocol)) return null;
    host = url.hostname;
    pathname = url.pathname;
    if (['ssh:', 'git+ssh:'].includes(url.protocol) && host.toLowerCase() === 'ssh.github.com') host = 'github.com';
  } catch {
    const scp = remote.match(/^(?:[^@/]+@)?([^/:]+):(.+)$/);
    if (!scp) return null;
    [, host, pathname] = scp;
    if (host.toLowerCase() === 'ssh.github.com') host = 'github.com';
  }
  if (host.toLowerCase() === 'www.github.com') host = 'github.com';
  const match = pathname.replace(/\/+$/, '').match(/^\/?([^/]+)\/([^/]+?)(?:\.git)?$/);
  return match ? { host, slug: `${match[1]}/${match[2]}` } : null;
}

function qualifyGithubTarget(root, target) {
  if (target && target.split('/').length !== 2) {
    return { target: target.replace(/^www\.github\.com\//i, 'github.com/') };
  }
  const args = ['browse', '--settings'];
  if (target) args.push('--repo', target);
  const browser = `${JSON.stringify(process.execPath.replace(/\\/g, '/'))} -p process.argv[1]`;
  const result = spawnSync('gh', args, {
    cwd: root, encoding: 'utf8', timeout: 5000, env: { ...process.env, GH_BROWSER: browser, BROWSER: browser, GH_NO_UPDATE_NOTIFIER: '1', GH_TELEMETRY: '0', GH_FORCE_TTY: '', GH_TOKEN: 'local-probe', GITHUB_TOKEN: 'local-probe', GH_ENTERPRISE_TOKEN: 'local-probe', GITHUB_ENTERPRISE_TOKEN: 'local-probe' },
  });
  if (result.error?.code === 'ENOENT') return { error: 'gh가 설치되어 있지 않거나 PATH에서 찾을 수 없다' };
  if (result.error?.code === 'ETIMEDOUT') return { error: 'gh 조회 시간이 초과되었다' };
  if (result.status !== 0 || result.error) return { error: `gh 조회가 비정상 종료되었다 (종료 코드: ${result.status ?? '없음'}${result.signal ? `, 신호: ${result.signal}` : ''})` };
  try {
    const url = new URL(result.stdout.trim());
    const match = url.pathname.match(/^\/([^/]+\/[^/]+)\/settings$/);
    if (url.protocol !== 'https:' || !match || (target && match[1].toLowerCase() !== target.toLowerCase())) return { error: 'gh 조회 결과가 올바르지 않다' };
    return { target: `${url.host}/${match[1]}`.replace(/^www\.github\.com\//i, 'github.com/') };
  } catch {
    return { error: 'gh 조회 결과가 올바르지 않다' };
  }
}

function matchesOrigin(target, origin) {
  if (!target || !origin) return false;
  const parts = target.split('/');
  const host = parts.length === 3 ? parts.shift() : null;
  return parts.length === 2 && host && host.toLowerCase() === origin.host.toLowerCase()
    && parts.join('/').toLowerCase() === origin.slug.toLowerCase();
}

function cmdCreate(root, opts, tracker) {
  opts.labels = [...new Set(opts.labels.flatMap(label => label.split(',').map(name => name.trim()).filter(Boolean)))];
  if (!opts.title || !opts.bodyFile) {
    console.error('✗ --title 과 --body-file 이 모두 필요하다.');
    usage();
  }
  // Parent 를 정하지 않은 등록을 문서 규칙에만 맡기면 관계가 빠진 이슈가 조용히 생긴다. 여기서 막는다.
  if (!opts.parent && !opts.noParent) {
    console.error('✗ --parent <번호> 또는 --no-parent 중 하나가 필요하다. Parent 를 정하지 않은 이슈는 만들지 않는다.');
    process.exit(2);
  }
  // "만든 이슈에는 라벨을 반드시 하나 이상 붙인다"는 규칙을 문서에만 두면
  // --label 을 빠뜨린 호출이 조용히 통과한다. 여기서 막는다.
  if (!natureLabels(opts.labels).length && !opts.noLabel) {
    console.error('✗ 성격 라벨(--label)이 하나 이상 필요하다. 라벨 없는 이슈는 만들지 않는다.');
    console.error('  쓸 수 있는 라벨: node issue-create.mjs labels');
    console.error('  없으면 만들기:   node issue-create.mjs ensure-label <이름>   (사용자 승인 후)');
    console.error('  의도적으로 생략하려면 --no-label 을 명시하라.');
    process.exit(2);
  }
  if (!opts.duplicateReviewFile && !opts.skipDuplicateReview) {
    console.error('✗ --duplicate-review-file 또는 --skip-duplicate-review가 필요하다.');
    console.error('  자동 차단은 하지 않으며, 완전 일치 후보에는 사람이 남긴 --duplicate-decision-id가 필요하다.');
    process.exit(2);
  }
  if (opts.duplicateReviewFile) {
    let reviews;
    try { reviews = reviewDuplicates(opts.duplicateReviewFile); } catch (error) {
      console.error(`✗ 중복 검토를 읽을 수 없다: ${error.message}`);
      process.exit(2);
    }
    const confirmed = reviews.filter((review) => review.verdict === 'duplicate-review-required');
    console.log(`DUPLICATE_REVIEW_RESULTS=${reviews.map((review) => `${review.candidate}:${review.verdict}`).join(',')}`);
    if (confirmed.length && !opts.duplicateDecisionId) {
      console.error(`✗ 완전 일치 후보 ${confirmed.map((review) => `#${review.candidate}`).join(', ')}: GitHub 구조화 결정 id가 필요하다.`);
      console.error('  중복이면 existing issue에 duplicate-of 승인 결정을 남기고 --duplicate-decision-id를 지정하라.');
      process.exit(2);
    }
  }
  const bodyPath = path.resolve(opts.bodyFile);
  if (!existsSync(bodyPath)) {
    console.error(`✗ 본문 파일이 없다: ${bodyPath}`);
    process.exit(1);
  }

  // 지시문만 두면 런타임 지시를 따라 푸터가 다시 붙는다. 등록 직전에 걷어낸다.
  const sanitized = stripAttribution(readFileSync(bodyPath, 'utf8'));
  if (opts.skipBodyValidation) {
    console.log(`본문 규격 검사 생략: ${opts.skipBodyValidation}`);
  } else {
    if (tracker.provider === 'github' && !opts.sameOrigin) {
      console.error(`✗ ${redact(opts.targetRepo ?? '(미확인)')} 저장소의 이슈 템플릿을 확인할 수 없다. 현재 origin과 일치하지 않거나 origin을 식별할 수 없으며, 원격 조회는 하지 않는다.`);
      console.error('  대상 저장소 양식을 직접 확인한 뒤 --skip-body-validation "사유"를 지정하면 본문 검사를 생략하고 요청 기록에 사유를 남긴다.');
      process.exit(2);
    }
    const errors = bodyErrors(sanitized.text, root, opts.labels);
    if (errors.length) {
      for (const error of errors) console.error('✗ ' + error);
      process.exit(2);
    }
  }
  if (sanitized.removed.length) {
    const verb = opts.dryRun ? '제거 예정' : '제거';
    console.log(`  본문에서 Claude Code attribution 푸터·세션 링크 ${sanitized.removed.length}줄 ${verb}:`);
    for (const item of sanitized.removed) console.log(`    ${item.line}행: ${item.text}`);
    console.log(`ATTRIBUTION_REMOVED=${sanitized.removed.length}`);
  }

  if (tracker.provider === 'jira' && !opts.dryRun) {
    const auth = tracker.auth();
    if (!auth.ok) {
      console.error(`✗ ${tracker.provider} 인증 실패: ${auth.detail}`);
      if (auth.hint) console.error(`  ${auth.hint}`);
      process.exit(4);
    }
  }

  if (sanitized.removed.length && !opts.dryRun) writeFileSync(bodyPath, sanitized.text);

  const relationsBody = relationshipBody(sanitized.text);
  if (!relationsBody && !opts.noDependencies) {
    console.error('✗ 본문에 `## 선행 이슈`·`## 후행 이슈` 가 없다. 선후 관계가 없으면 --no-dependencies 를 명시한다.');
    process.exit(2);
  }
  const want = declaredRelations(relationsBody, opts.parent);
  if (opts.noDependencies && (want.blockedBy.length || want.blocking.length)) {
    console.error('✗ --no-dependencies 를 줬는데 본문에 선행·후행 이슈 번호가 있다. 둘 중 하나만 남긴다.');
    process.exit(2);
  }
  const linkable = tracker.provider === 'github';
  const read = memoTracker(tracker);
  if (linkable) stopOnRelationProblems(null, relationLinkProblems(read, relationsBody));
  const deps = dependencyCheck(read, relationsBody);
  stopOnRelationProblems(deps, linkable ? relationPreflight(read, want) : []);

  const explicitVersions = opts.labels.filter(isVersionLabel);
  if (explicitVersions.length > 1 || explicitVersions.some((label) => !parseSemver(label.slice('version:'.length)))) {
    console.error(`✗ 버전 라벨은 version:X.Y.Z 형식으로 하나만 넘길 수 있다: ${redact(explicitVersions.join(', '))}`);
    process.exit(2);
  }
  const current = opts.noVersion || (tracker.provider === 'github' && !opts.sameOrigin) || explicitVersions.length ? null : detectCurrentVersion(root);
  const versionLabels = explicitVersions.length
    ? explicitVersions
    : current ? [versionLabelFor(current.version, opts.bump ?? 'patch')] : [];
  const initialStatus = linkable && !opts.noStatus;
  const labels = opts.labels.filter((label) => !isVersionLabel(label) && !(initialStatus && isStatusLabel(label)));
  if (initialStatus) labels.push('status:open');

  if (opts.dryRun) {
    const args = ['issue', 'create', '--title', opts.title, '--body-file', bodyPath];
    for (const label of [...labels, ...versionLabels]) args.push('--label', label);
    if (opts.assignee) args.push('--assignee', opts.assignee);
    console.log(`(dry-run) gh ${args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`);
    if (linkable) console.log(`(dry-run) 생성 뒤 연결할 관계: ${describeRelations(want).join(', ') || '없음'}`);
    console.log('\n아무것도 생성하지 않았다.');
    console.log(`VERSION_LABEL=${versionLabels.join(',')}`);
    return;
  }

  const guard = gateAction('create', {
    gitRepo: git(['rev-parse', '--show-toplevel'], { cwd: root }).code === 0,
    trackerAuth: tracker.auth().ok,
  });
  if (!guard.ok) {
    console.error('✗ create 온톨로지 guard 실패: ' + guard.error);
    process.exit(2);
  }

  if (initialStatus) ensureInitialStatusLabel(tracker);
  const attachedVersions = versionLabels.filter((label) => {
    if (opts.requireExistingVersionLabel) {
      if ((tracker.labelList(label) ?? []).some(item => item.name === label)) return true;
      console.error(`✗ 버전 라벨 생성 승인 필요 또는 라벨 조회 실패: ${label}`);
      process.exit(2);
    }
    if (ensureVersionLabel(tracker, label)) return true;
    console.warn(`  ! ${label} 라벨을 만들지 못해 버전 라벨 없이 등록한다.`);
    return false;
  });

  const snapshotDir = mkdtempSync(path.join(tmpdir(), 'issue-create-body-'));
  let res;
  try {
    const snapshotPath = path.join(snapshotDir, 'body.md');
    writeFileSync(snapshotPath, sanitized.text, { mode: 0o600 });
    res = tracker.issueCreate({
      title: opts.title,
      bodyFile: snapshotPath,
      labels: [...labels, ...attachedVersions],
      assignee: opts.assignee,
    });
  } finally {
    rmSync(snapshotDir, { recursive: true, force: true });
  }
  if (res.uncertain) {
    console.error(`✗ 이슈 생성 결과가 불확실하다: ${res.err}`);
    console.error(`  다시 실행하기 전에 같은 제목의 열린 이슈가 이미 생겼는지 먼저 확인한다: issue-create.mjs search ${JSON.stringify(opts.title)}`);
    console.log('CREATE_UNCERTAIN=1');
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`✗ 이슈 생성 실패: ${res.err}`);
    process.exit(1);
  }
  const { number, url } = res;
  const display = res.key ?? `#${number}`;

  const dir = issueDir(root, number);
  mkdirSync(dir, { recursive: true });
  const requestSrc = path.resolve(opts.requestFile ?? bodyPath);
  const request = existsSync(requestSrc) ? readFileSync(requestSrc, 'utf8') : '';
  writeFileSync(
    path.join(dir, 'request.md'),
    `# ${display} 착수 요청 기록\n\n- 이슈: ${url}\n- 트래커: ${tracker.provider}\n- 생성: issue-create\n${opts.skipBodyValidation ? `- 본문 규격 검사 생략: ${opts.skipBodyValidation}\n` : ''}- 중복 검토: ${opts.duplicateReviewFile ?? '명시적 예외'}\n- 중복 결정: ${opts.duplicateDecisionId ?? '없음'}\n\n---\n\n${request.trim()}\n`,
  );

  // 경고만 하지 않고 직접 등록한다. 사용자가 손댈 일을 남기지 않는다.
  if (ensureIgnoreBlock(root)) console.log(`  .gitignore 에 ${WORKSPACE_DIR} 블록을 추가했다.`);
  if (!linkable && !opts.noStatus) {
    const status = setTrackerStatus(tracker, number, 'open', { quiet: true });
    if (!status.ok) console.warn(`  ! status:open 전환을 건너뛴다: ${status.err ?? '알 수 없는 오류'}`);
  }

  console.log(`✓ 이슈 생성 완료 — ${display} ${opts.title}`);
  console.log(`  요청 기록: ${path.relative(root, path.join(dir, 'request.md'))}`);
  console.log('');
  console.log(`ISSUE_NUMBER=${number}`);
  console.log(`ISSUE_URL=${url}`);
  console.log(`VERSION_LABEL=${attachedVersions.join(',')}`);
  // 생성과 연결을 나눈다. 연결이 실패해도 이슈는 이미 있으므로 다시 만들지 않고 link 로 채운다.
  let code = 0;
  if (!linkable) console.log(`  ${tracker.provider} 트래커는 GitHub Relationships 가 없어 관계 등록을 건너뛴다.\nRELATIONS=skipped`);
  else if (!hasRelations(want)) console.log('RELATIONS=none');
  else code = reportLink(number, linkRelations(tracker, number, want), { parent: want.parent, url });
  console.log(`NEXT=/issue-start #${number}`);
  if (code) process.exit(code);
}

/* ------------------------------------------------------------------- link */

function cmdLink(raw, opts, tracker) {
  const number = tracker.provider === 'github' ? localIssueNumber(raw) : parseIssueNumber(raw);
  if (!number) usage(2, `이슈 번호가 필요하다: ${raw ?? '(없음)'}`);
  if (tracker.provider !== 'github') {
    console.log(`  ${tracker.provider} 트래커는 GitHub Relationships 가 없어 관계 등록을 건너뛴다.`);
    console.log('RELATIONS=skipped');
    return;
  }
  const read = memoTracker(tracker);
  const found = read.issueLookup(number);
  if (!found.issue) {
    console.error(`✗ #${number}: ${found.missing ? '없는 이슈' : found.notIssue ? '이슈가 아닌 PR 번호' : `조회 실패: ${found.error}`}`);
    process.exit(found.error ? 1 : 2);
  }
  const relationsBody = relationshipBody(found.issue.body);
  const want = declaredRelations(relationsBody, opts.parent);
  if (!hasRelations(want)) {
    console.log(`  #${number} 본문에 선행·후행이 없고 --parent 도 없다. 걸 관계가 없다.`);
    console.log('RELATIONS=none');
    return;
  }
  stopOnRelationProblems(null, relationLinkProblems(read, relationsBody));
  stopOnRelationProblems(dependencyCheck(read, relationsBody, number), relationPreflight(read, want, { self: number }));
  const code = reportLink(number, linkRelations(tracker, number, want), { parent: want.parent, url: found.issue.url });
  if (code) process.exit(code);
}

/* ------------------------------------------------------------------- main */

const ISSUE_STATES = ['open', 'closed', 'all'];

/** 값 옵션 뒤의 값을 돌려준다. 값이 없거나 빈 문자열이거나 다음 옵션(`--…`)이면 그 옵션을 값으로 삼키지 않고 사용법으로 멈춘다. */
function optionValue(argv, index, option) {
  const value = argv[index];
  if (value === undefined || value === '' || value.startsWith('--')) usage(2, `${option} 에 값이 필요하다`);
  return value;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) usage(0);
  if (!argv.length) usage(2, '명령이 필요하다');

  const mode = argv[0];
  if (!['mode', 'gate', 'search', 'labels', 'create', 'unlabeled', 'label', 'ensure-label', 'status', 'version-label', 'link'].includes(mode)) {
    usage(2, `알 수 없는 명령: ${mode}`);
  }

  const opts = { dryRun: false, labels: [], removeLabels: [] };
  const positionals = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-label') opts.noLabel = true;
    else if (arg === '--no-status') opts.noStatus = true;
    else if (arg === '--no-version') opts.noVersion = true;
    else if (arg === '--require-existing-version-label') opts.requireExistingVersionLabel = true;
    else if (arg === '--no-parent') opts.noParent = true;
    else if (arg === '--no-dependencies') opts.noDependencies = true;
    else if (arg === '--parent') {
      const value = optionValue(argv, ++i, arg);
      opts.parent = localIssueNumber(value);
      if (!opts.parent) usage(2, `--parent 는 이슈 번호다: ${value}`);
    }
    else if (arg === '--bump') opts.bump = optionValue(argv, ++i, arg);
    else if (arg === '--title') opts.title = optionValue(argv, ++i, arg);
    else if (arg === '--skip-body-validation') {
      opts.skipBodyValidation = optionValue(argv, ++i, arg).trim();
      if (!opts.skipBodyValidation) usage(2, arg + ' 에 사유가 필요하다');
    }
    else if (arg === '--body-file') opts.bodyFile = optionValue(argv, ++i, arg);
    else if (arg === '--request-file') opts.requestFile = optionValue(argv, ++i, arg);
    else if (arg === '--duplicate-review-file') opts.duplicateReviewFile = optionValue(argv, ++i, arg);
    else if (arg === '--duplicate-decision-id') opts.duplicateDecisionId = optionValue(argv, ++i, arg);
    else if (arg === '--skip-duplicate-review') opts.skipDuplicateReview = true;
    else if (arg === '--label') opts.labels.push(optionValue(argv, ++i, arg));
    else if (arg === '--remove-label') opts.removeLabels.push(optionValue(argv, ++i, arg));
    else if (arg === '--assignee') opts.assignee = optionValue(argv, ++i, arg);
    else if (arg === '--limit') opts.limit = optionValue(argv, ++i, arg);
    else if (arg === '--state') opts.state = optionValue(argv, ++i, arg);
    else if (arg === '--color') opts.color = optionValue(argv, ++i, arg);
    else if (arg === '--desc') opts.desc = optionValue(argv, ++i, arg);
    else if (arg === '--repo') opts.repo = optionValue(argv, ++i, arg);
    else if (arg.startsWith('-')) usage(2, `알 수 없는 옵션: ${arg}`);
    else positionals.push(arg);
  }

  const positional = positionals[0] ?? null;
  if (opts.bump !== undefined && !BUMP_LEVELS.includes(opts.bump)) usage(2, `--bump 은 ${BUMP_LEVELS.join(' | ')} 중 하나여야 한다: ${opts.bump}`);
  if (opts.limit !== undefined && !(/^\d+$/.test(opts.limit) && Number(opts.limit) > 0 && Number.isSafeInteger(Number(opts.limit)))) {
    usage(2, `--limit 는 1 이상의 정수다: ${opts.limit}`);
  }
  if (opts.state !== undefined && !ISSUE_STATES.includes(opts.state)) usage(2, `--state 는 ${ISSUE_STATES.join('|')} 중 하나다: ${opts.state}`);
  if (opts.color !== undefined && !/^#?[0-9a-fA-F]{6}$/.test(opts.color)) usage(2, `--color 는 6자리 16진 색이다(예: d73a4a): ${opts.color}`);
  if (opts.parent && opts.noParent) usage(2, '--parent 와 --no-parent 는 함께 쓸 수 없다');
  if (mode === 'link' && opts.dryRun) usage(2, 'link 는 --dry-run 을 지원하지 않는다');

  if (mode === 'mode') {
    cmdMode();
    return;
  }

  const root = repoRoot();
  if (mode === 'version-label') {
    cmdVersionLabel(root, opts);
    return;
  }
  const provider = resolveProviderConfig(undefined, { root });
  if (mode === 'create' && provider.type === 'github') {
    const configuredRepo = provider.github.repo;
    if (configuredRepo != null && typeof configuredRepo !== 'string') {
      console.error('✗ provider.github.repo 설정은 저장소 문자열이어야 한다.');
      process.exit(2);
    }
    const origin = githubRemote(root, 'origin');
    const explicit = opts.repo || configuredRepo || process.env.GH_REPO;
    const result = explicit || origin ? qualifyGithubTarget(root, explicit) : {};
    opts.targetRepo = result.target;
    if (result.error) {
      console.error(`✗ 대상 저장소의 호스트를 확인할 수 없다: ${result.error}. --repo HOST/OWNER/REPO 형식으로 지정하라.`);
      process.exit(2);
    }
    opts.sameOrigin = matchesOrigin(opts.targetRepo, origin);
  }
  const tracker = createTracker(root, { repo: mode === 'create' ? opts.targetRepo : opts.repo });

  if (!['gate', 'create', 'link'].includes(mode) && tracker.provider === 'jira' && !opts.dryRun) {
    const auth = tracker.auth();
    if (!auth.ok) {
      console.error(`✗ ${tracker.provider} 인증 실패: ${auth.detail}`);
      if (auth.hint) console.error(`  ${auth.hint}`);
      process.exit(4);
    }
  }

  if (mode === 'gate') cmdGate(root, tracker);
  else if (mode === 'search') cmdSearch(positional, opts, tracker);
  else if (mode === 'labels') cmdLabels(tracker);
  else if (mode === 'unlabeled') cmdUnlabeled(opts, tracker);
  else if (mode === 'label') cmdLabel(parseIssueNumber(positional), opts, tracker);
  else if (mode === 'ensure-label') cmdEnsureLabel(positional, opts, tracker);
  else if (mode === 'link') cmdLink(positional, opts, tracker);
  else if (mode === 'status') {
    const result = setTrackerStatus(tracker, positional, positionals[1], { dryRun: opts.dryRun });
    if (!result.status) usage(2, `상태 전환 실패: ${result.err}`);
    if (!result.ok) reportStatusFailure(result);
  }
  else cmdCreate(root, opts, tracker);
}

/**
 * 이 파일이 직접 실행된 진입점인지 판별한다.
 *
 * 경로 문자열끼리 비교한다. `file://` 를 손으로 이어붙이면 공백·특수문자가 든 경로에서
 * 퍼센트 인코딩이 빠져 어긋나므로 fileURLToPath 를 쓴다.
 *
 * 심볼릭 링크로 설치된 스킬(`~/.claude/skills/<name>` → 저장소)에서는 두 값의 기준이 다르다.
 * Node ESM 로더는 모듈 URL 을 realpath 로 정규화하는 반면 `process.argv[1]` 은 링크 경로
 * 그대로다. 그래서 **양쪽 모두** realpath 로 풀어 비교한다. 한쪽만 풀면
 * `--preserve-symlinks-main` 으로 실행할 때 반대 방향으로 다시 어긋난다.
 */
function isMainModule(metaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(metaUrl);
  const resolved = path.resolve(entry);
  if (here === resolved) return true;   // 일반 실행 — 파일시스템 접근 없이 끝난다
  try {
    return realpathSync(here) === realpathSync(resolved);
  } catch {
    // 같은 경로였다면 위에서 이미 true 다. 여기서 실패했다면 진입점이 아니다.
    return false;
  }
}

if (isMainModule(import.meta.url)) reportSettingsError(main);
