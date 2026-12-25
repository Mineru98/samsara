#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { run } from './issue-exec.mjs';
import { findAttribution, stripAttribution } from './issue-media.mjs';
import { readSettingsFile, repoSettingsLocation, reportSettingsError } from './issue-settings.mjs';
import { redact } from './issue-redact.mjs';
import { cmdAfter, cmdCleanup, cmdForget, cmdRun } from './issue-version-run.mjs';

// 버전이 박혀 있는 파일 전부. 하나라도 빠지면 태그와 매니페스트가 어긋난다.
// path 의 '*' 는 배열 전체를 뜻한다 (marketplace 의 plugins[] 처럼 항목이 늘 수 있다).
// 한 파일에 버전 자리가 여럿이면 paths 로 모두 적는다. 소스를 둘로 나누면 같은 파일을 두 번 쓰며 앞의 갱신을 덮는다.
export const VERSION_SOURCES = [
  { file: 'VERSION', kind: 'text' },
  { file: '.claude-plugin/plugin.json', kind: 'json', path: ['version'] },
  { file: '.claude-plugin/marketplace.json', kind: 'json', path: ['plugins', '*', 'version'] },
  { file: '.codex-plugin/plugin.json', kind: 'json', path: ['version'] },
  { file: 'tools/issue-ontology/package.json', kind: 'json', path: ['version'] },
  // 의존성 항목(node_modules/*)의 version 은 건드리지 않는다. 루트 패키지 자리 두 곳만.
  { file: 'tools/issue-ontology/package-lock.json', kind: 'json', paths: [['version'], ['packages', '', 'version']] },
];

// 표의 값 열을 맞추는 폭. 가장 긴 파일명에 맞춘다.
const FILE_COLUMN = Math.max(...VERSION_SOURCES.map((source) => source.file.length));

export const LEVELS = ['major', 'minor', 'patch'];
export const FIRST_VERSION = '0.1.0';

// conventional commit type -> 릴리즈 노트 섹션. 순서가 곧 노트의 순서다.
export const TYPE_SECTIONS = [
  ['feat', '✨ 기능'],
  ['fix', '🐛 버그 수정'],
  ['perf', '⚡ 성능'],
  ['refactor', '♻️ 리팩터링'],
  ['docs', '📝 문서'],
  ['test', '✅ 테스트'],
  ['build', '📦 빌드'],
  ['ci', '🤖 CI'],
  ['style', '💄 스타일'],
  ['revert', '⏪ 되돌림'],
  ['chore', '🧹 유지보수'],
];
export const OTHER_SECTION = '📌 기타';
export const BREAKING_SECTION = '💥 호환성이 깨지는 변경';

// ── semver ──────────────────────────────────────────────────────────────────

// 선행 0 과 안전 정수를 넘는 자리는 Number 로 바꾸면 다른 값(01 → 1, 20자리 → 1e20)이 되므로 거부한다.
// 앞뒤 공백도 다듬지 않는다. 받은 문자열과 다른 값을 조용히 쓰는 것은 같은 사고다.
export function parseSemver(input) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(input ?? ''));
  if (!match) return null;
  const [major, minor, patch] = match.slice(1).map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  return { major, minor, patch };
}

export function formatVersion(version) {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export function compareSemver(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function bumpVersion(version, level) {
  if (!LEVELS.includes(level)) throw new Error(`알 수 없는 단계: ${level}`);
  const next = level === 'major' ? { major: version.major + 1, minor: 0, patch: 0 }
    : level === 'minor' ? { major: version.major, minor: version.minor + 1, patch: 0 }
      : { major: version.major, minor: version.minor, patch: version.patch + 1 };
  if (![next.major, next.minor, next.patch].every(Number.isSafeInteger)) {
    throw new RangeError(`v${formatVersion(version)} 을 ${level} 로 올리면 안전 정수를 넘는다.`);
  }
  return next;
}

export function pickLatestTag(tags) {
  const parsed = tags
    .map((tag) => ({ tag, version: parseSemver(tag) }))
    .filter((entry) => entry.version);
  if (!parsed.length) return null;
  parsed.sort((a, b) => compareSemver(a.version, b.version));
  return parsed[parsed.length - 1];
}

// ── git ─────────────────────────────────────────────────────────────────────

export function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ...result, stderr: redact(result.stderr ?? '') };
}

export function gitOut(args, cwd) {
  const result = git(args, cwd);
  return result.status === 0 ? result.stdout.trim() : '';
}

export function repoRoot(cwd = process.cwd()) {
  const result = git(['rev-parse', '--show-toplevel'], cwd);
  if (result.status !== 0) fail('git 저장소가 아니다.', 3);
  return result.stdout.trim();
}

// issue-create/issue-start 와 같은 순서로 기본 브랜치를 정한다.
export function baseBranch(root) {
  const configured = readSettingsFile(repoSettingsLocation(root).file).git?.baseBranch;
  if (configured) return String(configured);
  const head = gitOut(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], root);
  if (head) return head.replace(/^origin\//, '');
  for (const candidate of ['main', 'master']) {
    if (git(['rev-parse', '--verify', '--quiet', candidate], root).status === 0) return candidate;
  }
  return 'main';
}

// 기본 브랜치에서 도달 가능한 태그만 센다. 다른 브랜치에만 달린 태그는 현재 버전이 아니다.
export function latestTag(root, base) {
  for (const ref of [base, `origin/${base}`]) {
    const result = git(['tag', '--list', '--merged', ref], root);
    if (result.status !== 0) continue;
    const picked = pickLatestTag(result.stdout.split('\n').map((line) => line.trim()).filter(Boolean));
    if (picked) return picked;
  }
  const all = gitOut(['tag', '--list'], root).split('\n').map((line) => line.trim()).filter(Boolean);
  return pickLatestTag(all);
}

// remote-tracking ref 는 refspec 이 없는 클론에서 만들어지지 않는다.
// 그 경우 빈 값을 "일치" 로 오해하면 대조가 통째로 무력화되므로 ls-remote 로 직접 묻는다.
export function remoteState(root, base, tag) {
  const tracking = gitOut(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`], root);
  const listed = spawnSync('git', ['ls-remote', 'origin', `refs/heads/${base}`, `refs/tags/${tag}`], {
    cwd: root, encoding: 'utf8',
  });
  const rows = listed.status === 0
    ? listed.stdout.split('\n').map((line) => line.trim().split(/\s+/)).filter((cols) => cols.length === 2)
    : [];
  const remoteBranch = rows.find((cols) => cols[1] === `refs/heads/${base}`)?.[0] ?? null;
  const tagExists = rows.some((cols) => cols[1] === `refs/tags/${tag}` || cols[1] === `refs/tags/${tag}^{}`);
  if (remoteBranch) return { head: remoteBranch, source: 'ls-remote', tagExists, tagChecked: true, reason: null };
  // 조회 자체가 실패했으면 stale 한 remote-tracking ref 로 대신하지 않는다.
  // 그 값은 원격의 지금 상태가 아니고, tagExists: false 도 한 번도 확인한 적 없는 단언이 된다.
  if (listed.status !== 0) {
    return {
      head: null,
      source: null,
      tagExists: false,
      tagChecked: false,
      reason: `ls-remote 실패: ${redact(listed.stderr.trim()) || '사유 미상'}`,
    };
  }
  if (tracking) {
    return { head: tracking, source: 'remote-tracking', tagExists, tagChecked: true, reason: null };
  }
  return { head: null, source: null, tagExists, tagChecked: true, reason: `origin 에 ${base} 브랜치가 없다` };
}

export function remoteSlug(root) {
  const url = gitOut(['remote', 'get-url', 'origin'], root);
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

// ── 버전 소스 파일 ───────────────────────────────────────────────────────────

function sourcePaths(source) {
  return source.paths ?? [source.path];
}

function walk(node, segments) {
  if (!segments.length) return [node];
  const [head, ...rest] = segments;
  if (node == null) return [];
  if (head === '*') return Array.isArray(node) ? node.flatMap((item) => walk(item, rest)) : [];
  return walk(node[head], rest);
}

function assign(node, segments, value) {
  if (node == null) return 0;
  const [head, ...rest] = segments;
  if (head === '*') {
    return Array.isArray(node) ? node.reduce((count, item) => count + assign(item, rest, value), 0) : 0;
  }
  if (!rest.length) {
    if (!Object.prototype.hasOwnProperty.call(node, head)) return 0;
    node[head] = value;
    return 1;
  }
  return assign(node[head], rest, value);
}

export function readSourceVersion(root, source) {
  const absolute = path.join(root, source.file);
  if (!existsSync(absolute)) return { file: source.file, missing: true, versions: [] };
  return parseSourceVersion(source, readFileSync(absolute, 'utf8'));
}

export function parseSourceVersion(source, raw) {
  if (source.kind === 'text') {
    // 빈 파일은 "버전이 없는" 것이지 "빈 문자열이라는 버전" 이 아니다.
    // 세어 버리면 값이 하나 더 있는 것으로 보여 files-inconsistent 로 오판한다.
    const text = raw.trim();
    return { file: source.file, missing: false, versions: text ? [text] : [], raw };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { file: source.file, missing: false, versions: [], parseError: error.message, raw };
  }
  return {
    file: source.file,
    missing: false,
    versions: sourcePaths(source).flatMap((segments) => walk(data, segments)).filter((value) => typeof value === 'string' && value.trim()),
    raw,
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// JSON 재직렬화가 원본 포맷을 보존하지 못할 때만 쓰는 폴백.
// "version" 필드의 값만 바꾸므로 본문의 다른 곳에 같은 숫자가 있어도 오염되지 않는다.
export function replaceVersionText(raw, previousValues, next, expected = null) {
  let output = raw;
  let replaced = 0;
  for (const previous of new Set(previousValues)) {
    const pattern = new RegExp(`("version"\\s*:\\s*")${escapeRegExp(previous)}(")`, 'g');
    output = output.replace(pattern, (_match, head, tail) => {
      replaced += 1;
      return `${head}${next}${tail}`;
    });
  }
  if (!replaced) throw new Error('version 문자열을 찾지 못했다.');
  // 경로 기반으로 센 개수와 다르면 경로 밖의 "version" 까지 건드렸거나 일부만 바꾼 것이다.
  // 어느 쪽이든 조용히 넘기면 version-sources.md 가 금지한 오염이 된다.
  if (expected != null && replaced !== expected) {
    throw new Error(`version 치환 개수가 다르다: 기대 ${expected}건, 실제 ${replaced}건`);
  }
  return output;
}

export function renderSourceVersion(source, raw, next) {
  if (source.kind === 'text') {
    return next + (raw.endsWith('\n') ? '\n' : '');
  }
  const data = JSON.parse(raw);
  const previousValues = sourcePaths(source).flatMap((segments) => walk(data, segments)).filter((value) => typeof value === 'string');
  const changed = sourcePaths(source).reduce((count, segments) => count + assign(data, segments, next), 0);
  if (!changed) throw new Error(`${source.file}: version 경로를 찾지 못했다.`);
  const trailing = raw.endsWith('\n') ? '\n' : '';
  // 원본을 그대로 다시 찍었을 때 바이트가 같아야 이 파일이 2-space 정규 포맷이라고 볼 수 있다.
  const control = JSON.stringify(JSON.parse(raw), null, 2) + trailing;
  if (control !== raw) return replaceVersionText(raw, previousValues, next, changed);
  return JSON.stringify(data, null, 2) + trailing;
}

export function writeSourceVersion(root, source, next) {
  const absolute = path.join(root, source.file);
  const raw = readFileSync(absolute, 'utf8');
  const rendered = renderSourceVersion(source, raw, next);
  if (rendered === raw) return false;
  writeFileSync(absolute, rendered);
  return true;
}

// 이 둘만 정상이다. 나머지 방향은 태그가 있든 없든 손대기 전에 사람이 봐야 한다.
const DRIFT_OK = new Set(['none', 'no-tag']);

// drift 는 방향에 따라 뜻이 정반대다. 방향 없이 "어긋났다" 만 알면
// 정상적인 2단계 진입(bump PR merge 완료)까지 사고로 오인하게 된다.
export function driftDirection(tagVersion, fileVersions) {
  if (fileVersions.length > 1) return 'files-inconsistent';
  if (!tagVersion) return fileVersions.length ? 'no-tag' : 'none';
  if (!fileVersions.length) return 'files-missing';
  if (fileVersions[0] === tagVersion) return 'none';
  const tag = parseSemver(tagVersion);
  const file = parseSemver(fileVersions[0]);
  if (!tag || !file) return 'unparseable';
  return compareSemver(file, tag) > 0 ? 'files-ahead' : 'tag-ahead';
}

export function collectVersionState(root) {
  const sources = VERSION_SOURCES.map((source) => ({ source, ...readSourceVersion(root, source) }));
  const values = new Set();
  const problems = [];
  for (const entry of sources) {
    if (entry.missing) { problems.push(`${entry.file}: 파일이 없다`); continue; }
    if (entry.parseError) { problems.push(`${entry.file}: JSON 파싱 실패 — ${entry.parseError}`); continue; }
    if (!entry.versions.length) { problems.push(`${entry.file}: version 값을 찾지 못했다`); continue; }
    for (const value of entry.versions) values.add(value);
  }
  return { sources, values: [...values], problems };
}

// ── 릴리즈 노트 ─────────────────────────────────────────────────────────────

// squash merge 가 제목 끝에 붙인 "(#39)" 는 설명이 아니라 PR 번호다.
// 떼어내지 않으면 참조 목록에서 한 번 더 찍혀 "(#39) (#39)" 가 된다.
// 이슈 번호를 단 PR 제목이 squash 되면 "(#220) (#343)" 처럼 둘 이상 붙으므로 끝의 묶음을 모두 뗀다.
export function stripTrailingReference(description) {
  return description.replace(/(?:\s*\(#\d+\))+\s*$/, '').trim() || description.trim();
}

// issue-start 10단계 evidence-mirror 가 기본 브랜치에 남기는 커밋(tools/shared/issue-common.mjs).
// 증거 파일만 담고 있어 사용자가 읽을 변경이 아니다.
export function isEvidenceMirrorSubject(subject) {
  return /^(?:docs\(issue-\d+\): |docs\(evidence\): \S+ )증거 자료 \S+ 반영$/.test(subject.trim());
}

export function parseCommitSubject(subject) {
  const match = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/.exec(subject);
  if (!match) {
    return { type: null, scope: null, breaking: false, description: stripTrailingReference(subject) };
  }
  return {
    type: match[1].toLowerCase(),
    scope: match[2] ?? null,
    breaking: Boolean(match[3]),
    description: stripTrailingReference(match[4]),
  };
}

export function extractReferences(text) {
  return [...new Set((text.match(/#\d+/g) ?? []))];
}

export function groupCommits(commits) {
  const sectionOrder = [BREAKING_SECTION, ...TYPE_SECTIONS.map(([, label]) => label), OTHER_SECTION];
  const typeLabels = new Map(TYPE_SECTIONS);
  const groups = new Map();
  for (const commit of commits) {
    if (isEvidenceMirrorSubject(commit.subject)) continue;
    const parsed = parseCommitSubject(commit.subject);
    // 제목이 attribution 푸터뿐인 커밋은 노트에 옮기면 그 줄이 그대로 게시된다(#187, #259).
    if (findAttribution(parsed.description).length) continue;
    const breaking = parsed.breaking || /^BREAKING[ -]CHANGE:/m.test(commit.body ?? '');
    const label = breaking
      ? BREAKING_SECTION
      : typeLabels.get(parsed.type) ?? OTHER_SECTION;
    const entry = {
      scope: parsed.scope,
      description: parsed.description,
      references: extractReferences(`${commit.subject}\n${commit.body ?? ''}`)
        .filter((reference) => !new RegExp(`(?<![\\w#])${reference}(?!\\d)`).test(parsed.description)),
      shortHash: (commit.hash ?? '').slice(0, 7),
    };
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(entry);
  }
  return sectionOrder
    .filter((label) => groups.has(label))
    .map((label) => ({ label, entries: groups.get(label) }));
}

export function renderNotes({ version, previousTag, commits, slug }) {
  const groups = groupCommits(commits);
  const lines = [];
  const previousLabel = previousTag ?? '최초 릴리즈';
  lines.push(`## ${version}`);
  lines.push('');
  const mirrored = commits.filter((commit) => isEvidenceMirrorSubject(commit.subject)).length;
  lines.push((previousTag
    ? `${previousTag} 이후 커밋 ${commits.length}건.`
    : `최초 릴리즈. 커밋 ${commits.length}건.`)
    + (mirrored ? ` 증거 미러 커밋 ${mirrored}건은 노트에서 뺐다.` : ''));
  lines.push('');
  if (!groups.length) {
    lines.push('기록할 변경이 없다.');
    lines.push('');
  }
  for (const group of groups) {
    lines.push(`### ${group.label}`);
    lines.push('');
    for (const entry of group.entries) {
      const scope = entry.scope ? `**${entry.scope}**: ` : '';
      const references = entry.references.length ? ` (${entry.references.join(', ')})` : '';
      lines.push(`- ${scope}${entry.description}${references}`);
    }
    lines.push('');
  }
  if (slug && previousTag) {
    lines.push(`**전체 변경**: https://github.com/${slug}/compare/${previousTag}...${version}`);
    lines.push('');
  }
  void previousLabel;
  return lines.join('\n');
}

export function readCommits(root, from, to) {
  const range = from ? `${from}..${to}` : to;
  const result = git(['log', '--no-merges', '--pretty=format:%H%x1f%s%x1f%b%x1e', range], root);
  if (result.status !== 0) fail(`커밋을 읽지 못했다: ${result.stderr.trim()}`, 3);
  return result.stdout
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.trim())
    .map((record) => {
      const [hash, subject, body] = record.split('\x1f');
      return { hash, subject: subject ?? '', body: body ?? '' };
    });
}

// ── 출력 ────────────────────────────────────────────────────────────────────

export function fail(message, code = 2) {
  console.error(`✗ ${redact(message)}`);
  process.exit(code);
}

function usage(exitCode = 2, reason = '') {
  const write = exitCode === 0 ? console.log : console.error;
  if (reason) console.error(`✗ ${redact(reason)}\n`);
  write(`사용법: issue-version.mjs <command> [options]

  current                          현재 버전 상태를 진단한다 (태그 · ${VERSION_SOURCES.length}개 파일)
  plan <major|minor|patch>         다음 버전을 계산만 한다 (파일을 건드리지 않는다)
  set <X.Y.Z> [--dry-run]          ${VERSION_SOURCES.length}개 파일을 지정한 버전으로 맞춘다 (올리지 않는다)
                                   파일끼리 값이 어긋났을 때 통일하는 용도
  bump <major|minor|patch> [opts]  버전 소스 파일을 새 버전으로 갱신한다
      --dry-run                    갱신 없이 대상과 전후 값만 출력
      --branch                     release/vX.Y.Z 브랜치를 만들고 그 위에서 갱신
      --force                      태그·파일 버전이 어긋나도 진행
  notes [opts]                     릴리즈 노트를 만든다
      --from <ref>                 시작 지점 (기본: 최신 태그)
      --to <ref>                   끝 지점 (기본: HEAD)
      --version <vX.Y.Z>           노트 제목에 쓸 버전
      --out <file>                 파일로 저장
  pr <vX.Y.Z> [--dry-run]          bump 결과를 커밋·push 하고 PR 을 만든다
  release <vX.Y.Z> [opts]          태그를 달고 GitHub 릴리즈를 낸다
      --notes-file <file>          쓸 노트 파일 (없으면 그 자리에서 만든다)
      --dry-run                    실제로 태그·릴리즈를 만들지 않는다
  run <major|minor|patch> [opts]   정한 단계까지 이어서 진행한다. 끊기면 다시 불러 남은 단계부터 잇는다
      --until <pr|merge|release>   멈출 단계 (기본: 저장소 설정 flow.until)
      --head <sha>                 바뀐 PR head 를 확인한 뒤 그 커밋으로 merge 한다
  forget                           run 의 진행 기록만 지운다 (PR·태그·릴리즈는 그대로)
  cleanup <vX.Y.Z>                 merge 된 release/vX.Y.Z 브랜치를 로컬과 origin 에서 지운다
  after [vX.Y.Z]                   저장소 설정의 릴리즈 후속 작업을 보여 준다. 버전을 주면 실행한다
      --approve <hash>             보여 준 내용을 승인한다 (내용이 바뀌면 다시 승인해야 한다)
`);
  process.exit(exitCode);
}

export function resolveCurrent(root) {
  const base = baseBranch(root);
  const tag = latestTag(root, base);
  const state = collectVersionState(root);
  const tagVersion = tag ? formatVersion(tag.version) : null;
  const fileVersions = state.values;
  const direction = driftDirection(tagVersion, fileVersions);
  // drift 를 `태그가 있고 그 값과 다른가` 로 계산하면, 태그가 없는 저장소에서
  // 단축 평가로 항상 false 가 되어 게이트가 통째로 무력해진다. 방향으로 판정한다.
  const drift = !DRIFT_OK.has(direction);
  return { base, tag, tagVersion, state, fileVersions, drift, direction };
}

const DRIFT_MEANING = {
  'files-ahead': 'bump PR 이 merge 됐고 태그가 아직 없다 — 릴리즈(2단계)로 이어갈 상태다',
  'tag-ahead': '태그만 달리고 파일이 갱신되지 않았다 — 손으로 맞춰야 한다',
  'files-inconsistent': '버전 소스 파일끼리 값이 다르다 — 어느 값으로 통일할지 정해야 한다',
  'files-missing': '버전 소스 파일에서 값을 읽지 못했다',
  unparseable: '버전 문자열이 semver 가 아니다',
};

export function printCurrent(context) {
  const { base, tag, tagVersion, state, fileVersions, drift, direction } = context;
  console.log(`기본 브랜치 : ${base}`);
  console.log(`최신 태그   : ${tag ? tag.tag : '(없음)'}`);
  for (const entry of state.sources) {
    const shown = entry.missing
      ? '(파일 없음)'
      : entry.parseError
        ? `(JSON 오류) ${entry.parseError}`
        : entry.versions.join(', ') || '(version 없음)';
    console.log(`  ${entry.file.padEnd(FILE_COLUMN)} ${shown}`);
  }
  for (const problem of state.problems) console.log(`  ! ${problem}`);
  if (drift) {
    console.log('');
    console.log(`! 태그(${tagVersion})와 파일 버전(${fileVersions.join(', ') || '없음'})이 어긋난다.`);
    if (DRIFT_MEANING[direction]) console.log(`  ${DRIFT_MEANING[direction]}`);
  }
  console.log('');
  console.log(`BASE_BRANCH=${base}`);
  console.log(`LATEST_TAG=${tag ? tag.tag : ''}`);
  console.log(`TAG_VERSION=${tagVersion ?? ''}`);
  console.log(`FILE_VERSIONS=${fileVersions.join(',')}`);
  console.log(`SOURCE_PROBLEMS=${state.problems.length}`);
  console.log(`VERSION_DRIFT=${drift ? 1 : 0}`);
  console.log(`DRIFT_DIRECTION=${direction}`);
  console.log(`RELEASE_READY=${direction === 'files-ahead' && !state.problems.length ? 1 : 0}`);
}

function cmdCurrent(root) {
  const context = resolveCurrent(root);
  printCurrent(context);
  return context;
}

export function computeNext(context, level) {
  // 파일 버전이 둘 이상이면 "버전이 없는" 것이 아니라 "어느 것이 맞는지 모르는" 상태다.
  // 이걸 첫 릴리즈로 해석하면 0.3.2/0.3.3 이 섞인 저장소가 v0.1.0 으로 되돌아간다.
  const inconsistent = context.fileVersions.length > 1;
  // 태그도 파일 버전도 없으면 첫 릴리즈다. 이때는 단계와 무관하게 v0.1.0 에서 시작한다.
  const baseVersion = context.tag
    ? context.tag.version
    : (inconsistent ? null : parseSemver(context.fileVersions[0] ?? ''));
  // 파일에 값은 있는데 semver 로 읽히지 않으면 버전이 "없는" 것이 아니다. 첫 릴리즈로 보면 v0.1.0 으로 되돌아간다.
  const unparseable = !baseVersion && !inconsistent && context.fileVersions.length === 1;
  if (!baseVersion) {
    const stop = inconsistent || unparseable;
    return {
      first: !stop,
      inconsistent,
      unparseable,
      current: null,
      next: stop ? null : parseSemver(FIRST_VERSION),
    };
  }
  // 태그가 있으면 base 는 정해지지만, 파일끼리 다르다는 사실이 사라지지는 않는다.
  // 여기서 false 로 덮으면 태그 있는 저장소에서 게이트가 발화하지 않는다.
  let next;
  try {
    next = bumpVersion(baseVersion, level);
  } catch (error) {
    if (error instanceof RangeError) fail(error.message, 3);
    throw error;
  }
  return { first: false, inconsistent, current: baseVersion, next };
}

export function failUnparseable(context) {
  console.error(`✗ 파일 버전(${context.fileVersions[0]})이 semver 가 아니다. 첫 릴리즈로 보고 v${FIRST_VERSION} 으로 되돌리지 않는다.`);
  console.error(`  맞는 값으로 맞춘 뒤 다시 부른다. 예: node ${path.basename(process.argv[1] ?? 'issue-version.mjs')} set <버전>`);
  process.exit(3);
}

export function requireLevel(level) {
  if (level === undefined) usage(2, `단계가 필요하다 (가능: ${LEVELS.join(' | ')})`);
  if (!LEVELS.includes(level)) usage(2, `단계는 ${LEVELS.join(' | ')} 중 하나여야 한다: ${level}`);
}

export function requireVersion(versionArg, shape) {
  if (versionArg === undefined) usage(2, `버전이 필요하다 (${shape})`);
  const version = parseSemver(versionArg);
  if (!version) usage(2, `버전은 ${shape} 형식이어야 한다 (각 자리는 선행 0 없는 안전 정수): ${versionArg}`);
  return version;
}

function cmdPlan(root, level) {
  requireLevel(level);
  const context = resolveCurrent(root);
  const { first, inconsistent, unparseable, current, next } = computeNext(context, level);
  if (unparseable) failUnparseable(context);
  if (inconsistent) {
    // 조회 명령이지만 틀린 답을 주는 것보다 멈추는 편이 낫다.
    printCurrent(context);
    console.error(`✗ 버전 소스 파일끼리 값이 다르다 (${context.fileVersions.join(', ')}). 어느 값으로 통일할지 먼저 정한다.`);
    console.error(`  통일한 뒤 다시 부른다. 예: node ${path.basename(process.argv[1] ?? 'issue-version.mjs')} set <통일할 버전>`);
    process.exit(3);
  }
  const nextVersion = formatVersion(next);
  if (first) {
    console.log('태그도 파일 버전도 없다. 첫 릴리즈이므로 단계와 무관하게 v0.1.0 에서 시작한다.');
  }
  console.log(`현재 : ${current ? `v${formatVersion(current)}` : '(없음)'}`);
  console.log(`다음 : v${nextVersion}  (${level})`);
  if (context.drift) console.log(`! 태그와 파일 버전이 어긋난다 — bump 전에 확인이 필요하다.`);
  console.log('');
  console.log(`LEVEL=${level}`);
  console.log(`CURRENT_VERSION=${current ? formatVersion(current) : ''}`);
  console.log(`NEXT_VERSION=${nextVersion}`);
  console.log(`NEXT_TAG=v${nextVersion}`);
  console.log(`FIRST_RELEASE=${first ? 1 : 0}`);
  console.log(`VERSION_DRIFT=${context.drift ? 1 : 0}`);
  console.log(`DRIFT_DIRECTION=${context.direction}`);
  return { context, next: nextVersion, first };
}

function cmdBump(root, level, options) {
  requireLevel(level);
  const context = resolveCurrent(root);
  if (context.state.problems.length) {
    for (const problem of context.state.problems) console.error(`✗ ${problem}`);
    fail('버전 소스 파일이 온전하지 않다. 먼저 고쳐야 한다.', 3);
  }
  if (context.drift && !options.force && !options.dryRun) {
    printCurrent(context);
    if (context.direction === 'files-ahead') {
      fail(`파일 버전(${context.fileVersions[0]})이 태그(${context.tagVersion})보다 앞선다. bump 가 아니라 release 로 이어갈 상태다.`, 3);
    }
    if (context.direction === 'files-inconsistent') {
      fail(`버전 소스 파일끼리 값이 다르다 (${context.fileVersions.join(', ')}). 어느 값으로 통일할지 먼저 정한다. 그대로 진행하면 첫 릴리즈로 오인해 v${FIRST_VERSION} 으로 되돌아간다.`, 3);
    }
    fail('태그와 파일 버전이 어긋난다. 확인 후 --force 로 진행한다.', 3);
  }
  const { first, inconsistent, unparseable, current, next } = computeNext(context, level);
  if (unparseable) failUnparseable(context);
  if (inconsistent) {
    console.error(`✗ 버전 소스 파일끼리 값이 다르다 (${context.fileVersions.join(', ')}). --force 로도 이 상태에서는 올리지 않는다.`);
    console.error(`  먼저 하나로 맞춘 뒤 올린다: set <통일할 버전>`);
    process.exit(3);
  }
  const nextVersion = formatVersion(next);

  if (options.branch && !options.dryRun) {
    const branch = `release/v${nextVersion}`;
    if (git(['rev-parse', '--verify', '--quiet', branch], root).status === 0) {
      fail(`브랜치 ${branch} 가 이미 있다.`, 3);
    }
    const created = git(['switch', '-c', branch], root);
    if (created.status !== 0) fail(`브랜치를 만들지 못했다: ${created.stderr.trim()}`, 3);
    console.log(`브랜치 생성 : ${branch}`);
  }

  // 파일을 하나씩 쓰다가 중간에서 실패하면 "일부 파일만 올라간" 트리가 남는다.
  // 그건 이 스킬이 막으려는 사고 그 자체다. 전부 렌더해 본 뒤에 한꺼번에 쓴다.
  const planned = [];
  for (const source of VERSION_SOURCES) {
    const before = readSourceVersion(root, source).versions.join(', ');
    if (options.dryRun) {
      console.log(`  ${source.file.padEnd(FILE_COLUMN)} ${before} -> ${nextVersion}`);
      continue;
    }
    const absolute = path.join(root, source.file);
    const raw = readFileSync(absolute, 'utf8');
    try {
      planned.push({ file: source.file, absolute, raw, rendered: renderSourceVersion(source, raw, nextVersion) });
    } catch (error) {
      fail(`${source.file}: ${error.message}\n  어떤 파일도 바꾸지 않았다.`, 3);
    }
  }

  // 렌더는 전부 성공했다. 쓰기 도중 실패(권한·디스크)해도 반쯤 bump 된 트리를
  // 남기지 않도록, 이미 쓴 파일을 원본 내용으로 되돌린다.
  const changed = [];
  const written = [];
  try {
    for (const entry of planned) {
      if (entry.rendered === entry.raw) continue;
      writeFileSync(entry.absolute, entry.rendered);
      written.push(entry);
      changed.push(entry.file);
    }
  } catch (error) {
    const restoreFailures = [];
    for (const entry of written) {
      try {
        writeFileSync(entry.absolute, entry.raw);
      } catch (restoreError) {
        restoreFailures.push(`${entry.file} (${restoreError.message})`);
      }
    }
    console.error(`✗ ${error.message}`);
    if (restoreFailures.length) {
      console.error(`  ! 되돌리지 못한 파일: ${restoreFailures.join(', ')}`);
      console.error(`    git checkout -- ${restoreFailures.map((line) => line.split(' ')[0]).join(' ')}`);
    } else {
      console.error(`  이미 쓴 ${written.length}개 파일을 원래대로 되돌렸다.`);
    }
    process.exit(3);
  }

  if (options.dryRun) {
    console.log('');
    console.log('(--dry-run — 파일을 건드리지 않았다)');
  } else {
    for (const file of changed) console.log(`  갱신 ${file}`);
  }
  console.log('');
  console.log(`LEVEL=${level}`);
  console.log(`CURRENT_VERSION=${current ? formatVersion(current) : ''}`);
  console.log(`NEXT_VERSION=${nextVersion}`);
  console.log(`NEXT_TAG=v${nextVersion}`);
  console.log(`FIRST_RELEASE=${first ? 1 : 0}`);
  console.log(`CHANGED_FILES=${options.dryRun ? '' : changed.join(',')}`);
  console.log(`DRY_RUN=${options.dryRun ? 1 : 0}`);
}

function buildNotes(root, options) {
  const context = resolveCurrent(root);
  const from = options.from ?? (context.tag ? context.tag.tag : null);
  const to = options.to ?? 'HEAD';
  const commits = readCommits(root, from, to);
  const version = options.version
    ? (options.version.startsWith('v') ? options.version : `v${options.version}`)
    : (context.fileVersions.length === 1 ? `v${context.fileVersions[0]}` : to);
  return {
    from,
    to,
    commits,
    body: renderNotes({ version, previousTag: from, commits, slug: remoteSlug(root) }),
  };
}

// files-inconsistent 상태의 유일한 출구. bump 는 "올리는" 일이라 어느 값이 맞는지
// 모르면 할 수 없지만, "맞추는" 일은 사용자가 값을 지정하면 할 수 있다.
export function cmdSet(root, versionArg, options) {
  const version = requireVersion(versionArg, 'X.Y.Z 또는 vX.Y.Z');
  const versionText = formatVersion(version);
  const state = collectVersionState(root);
  // set 이 고칠 수 없는 것만 막는다. 파일이 아예 없거나 JSON 이 깨졌으면 값을 써 넣을 자리가
  // 없다. 반면 "값이 비었다" 는 set 이 정확히 채울 수 있는 상태다 — 그것까지 거부하면
  // 손편집만 남고, 그건 이 스킬이 막으려는 사고와 같은 종류가 된다.
  const blockers = state.sources.filter((entry) => entry.missing || entry.parseError);
  if (blockers.length) {
    for (const entry of blockers) {
      console.error(`✗ ${entry.file}: ${entry.missing ? '파일이 없다' : `JSON 파싱 실패 — ${entry.parseError}`}`);
    }
    console.error('  set 으로는 고칠 수 없다. 파일을 되살리거나 JSON 을 고친 뒤 다시 부른다.');
    process.exit(3);
  }

  const planned = [];
  for (const source of VERSION_SOURCES) {
    const before = readSourceVersion(root, source).versions.join(', ') || '(없음)';
    if (options.dryRun) {
      console.log(`  ${source.file.padEnd(FILE_COLUMN)} ${before} -> ${versionText}`);
      continue;
    }
    const absolute = path.join(root, source.file);
    const raw = readFileSync(absolute, 'utf8');
    try {
      planned.push({ file: source.file, absolute, raw, rendered: renderSourceVersion(source, raw, versionText) });
    } catch (error) {
      console.error(`✗ ${source.file}: ${error.message}`);
      console.error(`  어떤 파일도 바꾸지 않았다. 이 파일에 version 필드를 만들어 준 뒤 다시 부른다.`);
      process.exit(3);
    }
  }

  const changed = [];
  const written = [];
  try {
    for (const entry of planned) {
      if (entry.rendered === entry.raw) continue;
      writeFileSync(entry.absolute, entry.rendered);
      written.push(entry);
      changed.push(entry.file);
    }
  } catch (error) {
    for (const entry of written) {
      try { writeFileSync(entry.absolute, entry.raw); } catch { /* 아래에서 알린다 */ }
    }
    fail(`${error.message}\n  이미 쓴 파일을 되돌렸다.`, 3);
  }

  if (options.dryRun) {
    console.log('');
    console.log('(--dry-run — 파일을 건드리지 않았다)');
  } else {
    for (const file of changed) console.log(`  맞춤 ${file}`);
  }
  console.log('');
  console.log(`SET_VERSION=${versionText}`);
  console.log(`CHANGED_FILES=${options.dryRun ? '' : changed.join(',')}`);
  console.log(`DRY_RUN=${options.dryRun ? 1 : 0}`);
}

function cmdNotes(root, options) {
  const { from, to, commits, body } = buildNotes(root, options);
  if (options.out) {
    writeFileSync(path.resolve(root, options.out), body.endsWith('\n') ? body : `${body}\n`);
  } else {
    console.log(body);
  }
  console.log(`NOTES_FROM=${from ?? ''}`);
  console.log(`NOTES_TO=${to}`);
  console.log(`NOTES_COMMITS=${commits.length}`);
  console.log(`NOTES_FILE=${options.out ?? ''}`);
}

export function requireGh() {
  const result = run('gh', ['auth', 'status']);
  if (result.timedOut) fail(`${result.err} 네트워크와 gh 상태를 확인한 뒤 다시 실행한다.`, 4);
  if (result.code !== 0) fail('gh 인증이 필요하다. gh-setup 스킬로 먼저 끝낸다.', 4);
}

export function requireClean(root) {
  const status = gitOut(['status', '--porcelain'], root);
  if (status) {
    console.error(status);
    fail('커밋되지 않은 변경이 남아 있다.', 3);
  }
}

export function cmdPr(root, versionArg, options) {
  const version = requireVersion(versionArg, 'vX.Y.Z');
  const versionText = formatVersion(version);
  const base = baseBranch(root);
  const branch = gitOut(['branch', '--show-current'], root);
  if (!branch) fail('브랜치가 없는 상태(detached HEAD)에서는 PR 을 만들지 않는다.', 3);
  if (branch === base) fail(`기본 브랜치(${base})에서 직접 커밋하지 않는다. release/v${versionText} 브랜치를 쓴다.`, 3);

  const state = collectVersionState(root);
  // 깨진 매니페스트를 담은 bump PR 을 만들면 main 에 올라간 뒤에야 release 게이트가 잡는다.
  // 여기서 먼저 막는다.
  if (state.problems.length) {
    for (const problem of state.problems) console.error(`✗ ${problem}`);
    fail('버전 소스 파일이 온전하지 않다. PR 을 만들지 않는다.', 3);
  }
  if (state.values.length !== 1 || state.values[0] !== versionText) {
    fail(`버전 소스 파일이 ${versionText} 로 맞춰져 있지 않다 (현재: ${state.values.join(', ') || '없음'}). bump 를 먼저 돌린다.`, 3);
  }

  const title = `chore(release): bump version to v${versionText}`;
  if (options.dryRun) {
    console.log(`(--dry-run) ${branch} -> ${base} PR 제목: ${title}`);
    console.log(`PR_DRY_RUN=1`);
    return;
  }
  requireGh();

  const staged = git(['add', '--', ...VERSION_SOURCES.map((source) => source.file)], root);
  if (staged.status !== 0) fail(`파일을 스테이지하지 못했다: ${staged.stderr.trim()}`, 3);
  if (gitOut(['diff', '--cached', '--name-only'], root)) {
    const committed = git(['commit', '-m', title], root);
    if (committed.status !== 0) fail(`커밋하지 못했다: ${committed.stderr.trim()}`, 3);
  }
  const pushed = git(['push', '-u', 'origin', branch], root);
  if (pushed.status !== 0) fail(`push 하지 못했다: ${pushed.stderr.trim()}`, 3);

  const notes = buildNotes(root, { version: `v${versionText}` });
  const body = `버전을 v${versionText} 로 올린다.\n\n${notes.body}\n\n---\n\n버전 소스 ${VERSION_SOURCES.length}개 파일을 함께 갱신했다.\n`;
  const created = run('gh', ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', stripAttribution(body).text], {
    cwd: root,
  });
  if (created.uncertain) {
    console.log('PR_CREATE_UNCERTAIN=1');
    fail(`${created.err}\n  다시 부르기 전에 gh pr list --head ${branch} 로 PR 이 이미 생겼는지 먼저 확인한다.`, 3);
  }
  if (created.code !== 0) fail(`PR 을 만들지 못했다: ${created.err}`, 3);
  const url = created.out.split('\n').filter(Boolean).pop() ?? '';
  console.log(`✓ PR 생성 — ${url}`);
  console.log(`PR_URL=${url}`);
  console.log(`PR_BRANCH=${branch}`);
  console.log(`PR_BASE=${base}`);
  if (!options.run) console.log('NEXT=PR 이 merge 된 뒤 release 로 이어간다');
}

/** 이미 push 한 태그로 GitHub 릴리즈를 만든다. 결과 처리는 호출자가 한다. */
export function createRelease(root, tag, body) {
  const notesFile = path.join(gitOut(['rev-parse', '--absolute-git-dir'], root), `issue-version-notes-${tag}.md`);
  writeFileSync(notesFile, body.endsWith('\n') ? body : `${body}\n`);
  return run('gh', ['release', 'create', tag, '--title', tag, '--notes-file', notesFile], { cwd: root });
}

export function cmdRelease(root, versionArg, options) {
  const version = requireVersion(versionArg, 'vX.Y.Z');
  const versionText = formatVersion(version);
  const tag = `v${versionText}`;
  const base = baseBranch(root);

  // 게이트는 로컬만으로 확정되는 것부터 본다. 원격을 물어보기 전에 걸릴 것을
  // 먼저 걸러야 진단이 정확하고, 네트워크 없이도 대부분의 실수를 잡는다.
  const branch = gitOut(['branch', '--show-current'], root);
  if (branch !== base) fail(`태그는 기본 브랜치(${base})에서 단다. 현재 브랜치: ${branch || '(없음)'}`, 3);
  requireClean(root);
  if (git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], root).status === 0) {
    fail(`태그 ${tag} 가 이미 있다.`, 3);
  }

  // bump PR 이 merge 됐는지는 파일 버전으로 확인한다. 안 맞으면 아직 merge 전이다.
  const state = collectVersionState(root);
  // 파일이 사라졌거나 JSON 이 깨졌으면 값이 하나로 보여도 릴리즈하면 안 된다.
  // 이 스킬이 막으려는 사고가 정확히 "파일 하나를 빠뜨린 릴리즈" 이기 때문이다.
  if (state.problems.length) {
    for (const problem of state.problems) console.error(`✗ ${problem}`);
    fail('버전 소스 파일이 온전하지 않다. 릴리즈하지 않는다.', 3);
  }
  if (state.values.length !== 1 || state.values[0] !== versionText) {
    fail(`${base} 의 버전 소스가 ${versionText} 가 아니다 (현재: ${state.values.join(', ') || '없음'}). bump PR 이 merge 됐는지 확인한다.`, 3);
  }

  // 여기부터는 원격을 봐야 한다. 태그는 원격에 실제로 올라간 커밋에만 단다 —
  // 로컬이 앞서 있으면 origin 에서 도달할 수 없는 커밋을 가리켜 릴리즈가 비어 보인다.
  if (!options.dryRun) {
    const fetched = git(['fetch', 'origin', base, '--tags'], root);
    if (fetched.status !== 0) fail(`origin 을 받아오지 못했다: ${fetched.stderr.trim()}`, 3);

    const remote = remoteState(root, base, tag);
    // 원격에만 있는 태그도 잡는다. 이걸 놓치면 push 단계에서 날 git 오류로 걸린다.
    if (remote.tagExists) {
      // 방금 fetch --tags 를 돌렸는데도 로컬에 없다는 건, 이 버전이 이미 발행됐고
      // 로컬 태그만 지워진 상태라는 뜻이다. 받아오라고 안내해도 상황이 달라지지 않는다.
      fail(`태그 ${tag} 가 origin 에 이미 있다. 그 버전은 이미 발행됐다 — 다음 버전으로 가거나, 잘못 올라간 태그라면 먼저 지운다: git push origin :refs/tags/${tag}`, 3);
    }
    if (!remote.head) {
      // remote-tracking ref 도 ls-remote 도 실패했다. 확인할 방법이 없으므로 막는다.
      // 확인 불가를 통과로 취급하면 hard-rule 이 조용히 무효화된다.
      fail(`origin/${base} 의 위치를 확인하지 못했다 (${remote.reason}). 확인 없이 태그를 달지 않는다.`, 3);
    }
    const localHead = gitOut(['rev-parse', 'HEAD'], root);
    if (localHead !== remote.head) {
      const ahead = gitOut(['rev-list', '--count', `${remote.head}..HEAD`], root);
      const behind = gitOut(['rev-list', '--count', `HEAD..${remote.head}`], root);
      fail(`로컬 ${base} 가 origin/${base} 와 다르다 (앞선 커밋 ${ahead || '?'}개 · 뒤처진 커밋 ${behind || '?'}개, 출처 ${remote.source}). 먼저 맞춘 뒤 릴리즈한다.`, 3);
    }
  }

  const previous = latestTag(root, base);
  const notesPath = options.notesFile ? path.resolve(root, options.notesFile) : null;
  const notes = notesPath && existsSync(notesPath)
    ? readFileSync(notesPath, 'utf8')
    : renderNotes({
        version: tag,
        previousTag: previous ? previous.tag : null,
        commits: readCommits(root, previous ? previous.tag : null, 'HEAD'),
        slug: remoteSlug(root),
      });
  const { text: body } = stripAttribution(notes);

  if (options.dryRun) {
    console.log(body);
    console.log('');
    console.log(`(--dry-run) 태그 ${tag} 와 릴리즈를 만들지 않았다.`);
    console.log('  원격 대조(origin 과의 일치·원격 태그 존재)는 건너뛰었다. 실제 실행에서 확인한다.');
    console.log(`RELEASE_DRY_RUN=1`);
    console.log(`REMOTE_CHECKED=0`);
    console.log(`RELEASE_TAG=${tag}`);
    return;
  }
  requireGh();

  const tagged = git(['tag', '-a', tag, '-m', tag], root);
  if (tagged.status !== 0) fail(`태그를 만들지 못했다: ${tagged.stderr.trim()}`, 3);
  const pushed = git(['push', 'origin', tag], root);
  if (pushed.status !== 0) {
    git(['tag', '-d', tag], root);
    fail(`태그를 push 하지 못했다: ${pushed.stderr.trim()}`, 3);
  }

  let released = createRelease(root, tag, body);
  if (released.code !== 0 && !released.uncertain) {
    // 겹쳐 실행한 쪽이 먼저 릴리즈를 냈을 수 있다. 게시된 릴리즈의 태그를 되돌리면 그 릴리즈가 깨진다.
    const seen = run('gh', ['release', 'view', tag, '--json', 'url,isDraft', '--jq', 'if .isDraft then "draft" else .url end'], { cwd: root });
    const exists = seen.code === 0 && seen.out !== '';
    if (exists && seen.out !== 'draft') released = seen;
    else if (exists || (seen.code !== 0 && !/release not found/i.test(seen.err))) {
      fail(`릴리즈를 만들지 못했다: ${released.err}\n  ${exists ? `릴리즈 ${tag} 가 초안으로 남아 있다.` : `릴리즈가 생겼는지 확인하지 못했다: ${seen.err}`} 태그 ${tag} 는 그대로 두었다. gh release view ${tag} 로 확인한다.`, 3);
    }
  }
  if (released.uncertain) {
    // 릴리즈가 서버에 이미 생겼을 수 있다. 태그를 되돌리면 그 릴리즈가 깨진다.
    console.log('RELEASE_UNCERTAIN=1');
    fail(`${released.err}\n  태그 ${tag} 는 그대로 두었다. gh release view ${tag} 로 릴리즈가 생겼는지 먼저 확인한다.`, 3);
  }
  if (released.code !== 0) {
    // 태그는 이미 원격에 올라갔다. 그대로 두면 다음 호출이 "태그가 이미 있다" 에
    // 영구히 막히고, 그 버전 번호는 아무도 쓸 수 없게 된다. 되돌린다.
    const removedRemote = git(['push', 'origin', `:refs/tags/${tag}`], root);
    console.error(`✗ 릴리즈를 만들지 못했다: ${released.err}`);
    if (removedRemote.status === 0) {
      git(['tag', '-d', tag], root);
      console.error(`  태그 ${tag} 를 원격·로컬에서 되돌렸다. 원인을 고친 뒤 다시 부르면 된다.`);
      console.log(`RELEASE_ROLLED_BACK=1`);
    } else {
      // 원격을 못 지웠으면 로컬 태그를 남긴다. 어느 커밋에 달렸는지가 유일한 단서다.
      const slug = remoteSlug(root);
      console.error(`  ! 원격 태그 ${tag} 를 지우지 못했다: ${removedRemote.stderr.trim()}`);
      console.error(`    로컬 태그는 남겨 두었다 (${gitOut(['rev-parse', tag], root).slice(0, 7)} 를 가리킨다).`);
      console.error(`    태그 보호 규칙이 걸린 경우 push 로는 지울 수 없다. 아래를 쓴다:`);
      console.error(`      gh api -X DELETE /repos/${slug ?? '<owner>/<repo>'}/git/refs/tags/${tag}`);
      console.error(`    또는 저장소 설정에서 태그 보호를 푼 뒤 git push origin :refs/tags/${tag}`);
      console.log(`RELEASE_ROLLED_BACK=0`);
    }
    console.log(`RELEASE_TAG=${tag}`);
    process.exit(3);
  }
  const url = released.out.split('\n').filter(Boolean).pop() ?? '';
  console.log(`✓ 릴리즈 발행 — ${tag}`);
  console.log(`RELEASE_TAG=${tag}`);
  console.log(`RELEASE_URL=${url}`);
  console.log(`PREVIOUS_TAG=${previous ? previous.tag : ''}`);
}

// 명령마다 받는 옵션. 다른 명령의 옵션이나 오타가 조용히 무시되지 않게 한다.
const COMMAND_OPTIONS = {
  current: [], plan: [], set: ['dry-run'], bump: ['dry-run', 'branch', 'force'],
  notes: ['from', 'to', 'version', 'out'], pr: ['dry-run'], release: ['notes-file', 'dry-run'],
  run: ['until', 'head'], forget: [], cleanup: [], after: ['approve'],
};

/** 값 옵션 뒤의 값을 돌려준다. 값이 없거나 빈 문자열이거나 다음 옵션(`--…`)이면 그 옵션을 값으로 삼키지 않고 사용법으로 멈춘다. */
function optionValue(argv, index, option) {
  const value = argv[index];
  if (value === undefined || value === '' || value.startsWith('--')) usage(2, `${option} 에 값이 필요하다`);
  return value;
}

function parseArgs(argv) {
  const options = { positional: [], given: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--') && arg !== '--help') options.given.push(arg.slice(2));
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--branch') options.branch = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--from') options.from = optionValue(argv, ++index, arg);
    else if (arg === '--to') options.to = optionValue(argv, ++index, arg);
    else if (arg === '--version') options.version = optionValue(argv, ++index, arg);
    else if (arg === '--out') options.out = optionValue(argv, ++index, arg);
    else if (arg === '--notes-file') options.notesFile = optionValue(argv, ++index, arg);
    else if (arg === '--until') options.until = optionValue(argv, ++index, arg);
    else if (arg === '--head') options.head = optionValue(argv, ++index, arg);
    else if (arg === '--approve') options.approve = optionValue(argv, ++index, arg);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--')) continue;
    else options.positional.push(arg);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const [command, ...rest] = options.positional;
  if (options.help) usage(0);
  if (!command) usage(2, '명령이 필요하다');
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) usage(2, `알 수 없는 명령: ${command}`);
  const unknown = [...new Set(options.given)].filter((name) => !COMMAND_OPTIONS[command].includes(name));
  if (unknown.length) {
    const accepted = COMMAND_OPTIONS[command].map((name) => `--${name}`).join(' ') || '없음';
    usage(2, `${command} 가 받지 않는 옵션이다: ${unknown.map((name) => `--${name}`).join(', ')} (받는 옵션: ${accepted})`);
  }
  if (options.version !== undefined && !parseSemver(options.version)) {
    usage(2, `--version 은 X.Y.Z 또는 vX.Y.Z 형식이어야 한다 (각 자리는 선행 0 없는 안전 정수): ${options.version}`);
  }
  const root = repoRoot();
  if (command === 'current') return cmdCurrent(root);
  if (command === 'plan') return cmdPlan(root, rest[0]);
  if (command === 'bump') return cmdBump(root, rest[0], options);
  if (command === 'set') return cmdSet(root, rest[0], options);
  if (command === 'notes') return cmdNotes(root, options);
  if (command === 'pr') return cmdPr(root, rest[0], options);
  if (command === 'run') return cmdRun(root, rest[0], options);
  if (command === 'forget') return cmdForget(root);
  if (command === 'cleanup') return cmdCleanup(root, rest[0]);
  if (command === 'after') return cmdAfter(root, rest[0], options);
  return cmdRelease(root, rest[0], options);
}

/**
 * 이 파일이 직접 실행된 진입점인지 본다. macOS 의 /var·/tmp 는 심볼릭 링크라 모듈 URL 은
 * realpath 로, process.argv[1] 은 준 경로 그대로 정규화된다. 양쪽 모두 realpath 로 풀어야
 * 임시 폴더에서 부른 명령이 조용히 아무 일도 하지 않고 exit 0 으로 끝나지 않는다.
 */
function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(import.meta.url);
  const resolved = path.resolve(entry);
  if (here === resolved) return true;
  try {
    return realpathSync(here) === realpathSync(resolved);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  reportSettingsError(() => main(process.argv.slice(2)));
}
