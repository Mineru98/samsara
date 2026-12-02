#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BLOCKING_SEVERITIES, CODE_PATHS, reviewState } from './issue-history.mjs';
import { readSettingsFile, repoSettingsLocation, reportSettingsError } from './issue-settings.mjs';
import { redact } from './issue-redact.mjs';

const USAGE = `사용법:
  node issue-review.mjs target [--base <branch>]
  node issue-review.mjs record --issue <n> --target <sha> --input <findings.json> [--base <branch>]
  node issue-review.mjs skip   --issue <n> --reason <사유> [--base <branch>]
  node issue-review.mjs check  --issue <n> [--base <branch>]

target  리뷰 대상 커밋·기준 브랜치·ocr 설치 여부를 출력한다.
record  서브에이전트가 낸 findings JSON 을 .issue/<n>/evidence/review.json 으로 확정한다.
        --target 은 리뷰한 커밋(target 의 REVIEW_TARGET)이다. 그 뒤에 코드가 바뀌었으면 exit 4
skip    리뷰를 건너뛴 사실과 사유를 같은 파일에 남긴다.
check   review.json 이 현재 코드에 대한 것인지 확인한다.
        exit 0 최신 / exit 3 없음·손상 / exit 4 리뷰 뒤에 코드가 바뀜(미커밋 변경 포함)
        REVIEW_STATE= 는 reviewed · failed(critical·high 남음) · skipped-with-reason · stale · missing · unknown 이다.
        CHANGES= 는 리뷰한 커밋 뒤에 붙은 변경 유형(code, evidence, base, conflict-resolution),
        INVALIDATES= 는 그 변경으로 다시 검증할 상태다. 증거·base 변경만 있으면 리뷰는 유효하다
        exit 4 의 HISTORY= 는 리뷰한 커밋과 지금의 관계다. appended 는 커밋이 뒤에 붙었고,
        rewritten 은 rebase·amend 등으로 리뷰한 커밋이 조상이 아니고, unknown 은 리뷰한 커밋을 찾지 못했다.
        두 경우 REVALIDATE= 를 함께 낸다

exit 2 는 인자·입력 오류다.`;

const SEVERITIES = ['critical', 'high', 'medium', 'low'];

function fail(message, code = 2) {
  console.error(`✗ ${redact(message)}`);
  process.exit(code);
}

function usageError(message) {
  fail(`${message}\n\n${USAGE}`);
}

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    if (allowFail) return '';
    fail(`git ${args.join(' ')} 실패: ${String(error.stderr || error.message).trim()}`);
  }
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!['--issue', '--input', '--reason', '--base', '--target'].includes(arg)) usageError(`알 수 없는 인자: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value === '' || (value.startsWith('--') && arg !== '--reason')) usageError(`${arg} 에 값이 필요하다`);
    opts[arg.slice(2)] = value;
    i += 1;
  }
  return opts;
}

function recordedBase() {
  return readSettingsFile(repoSettingsLocation().file).git?.baseBranch ?? '';
}

function findBase(explicit) {
  const base = explicit
    || recordedBase()
    || git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true }).replace(/^origin\//, '');
  if (!base) return { error: '기준 브랜치를 판별하지 못했다. --base <branch> 로 넘긴다' };
  for (const ref of [`origin/${base}`, base]) {
    if (git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true })) return { base, ref };
  }
  return { error: `기준 브랜치 ${base} 를 찾지 못했다` };
}

function resolveBase(explicit) {
  const found = findBase(explicit);
  if (found.error) fail(found.error);
  return found;
}

/** 증거 커밋은 .issue 만 건드리므로 리뷰 대상에서 뺀다. */
function reviewTarget() {
  return git(['rev-list', '-1', 'HEAD', '--', ...CODE_PATHS]);
}

function uncommittedCode() {
  return git(['status', '--porcelain', '--', ...CODE_PATHS]).split('\n').filter(Boolean);
}

function hasOcr() {
  try {
    execFileSync('ocr', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function requireIssue(issue) {
  if (issue === undefined) usageError('--issue <번호> 가 필요하다');
  if (!/^\d+$/.test(issue) || Number(issue) < 1) usageError(`--issue 는 1 이상의 이슈 번호여야 한다: ${issue}`);
}

function reviewFile(issue) {
  requireIssue(issue);
  return path.join(git(['rev-parse', '--show-toplevel']), '.issue', String(Number(issue)), 'evidence', 'review.json');
}

function scope(explicitBase) {
  const { base, ref } = resolveBase(explicitBase);
  return { base, mergeBase: git(['merge-base', ref, 'HEAD']), reviewedSha: reviewTarget() };
}

function write(issue, body) {
  const file = reviewFile(issue);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, issue: Number(issue), mode: 'delegate', ...body }, null, 2)}\n`);
  return file;
}

function countBySeverity(findings) {
  return Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));
}

function printSummary(review, file) {
  const counts = countBySeverity(review.findings ?? []);
  console.log(`REVIEW_FILE=${path.relative(process.cwd(), file) || file}`);
  console.log(`STATUS=${review.status}`);
  console.log(`REVIEWED_SHA=${review.reviewedSha}`);
  if (review.status === 'skipped') console.log(`SKIP_REASON=${review.skipReason}`);
  console.log(`FINDINGS=${SEVERITIES.map((s) => `${s}:${counts[s]}`).join(',')}`);
  console.log(`BLOCKING=${BLOCKING_SEVERITIES.reduce((sum, s) => sum + counts[s], 0)}`);
}

function cmdTarget(opts) {
  const { base, mergeBase, reviewedSha } = scope(opts.base);
  console.log(`BASE=${base}`);
  console.log(`MERGE_BASE=${mergeBase}`);
  console.log(`REVIEW_TARGET=${reviewedSha}`);
  console.log(`OCR=${hasOcr() ? 1 : 0}`);
}

function cmdRecord(opts) {
  if (!opts.input) usageError('--input <findings.json> 이 필요하다');
  if (!opts.target) usageError('--target <리뷰한 커밋> 이 필요하다. target 의 REVIEW_TARGET 을 넘긴다');
  const current = reviewTarget();
  const reviewed = git(['rev-parse', '--verify', '--quiet', `${opts.target}^{commit}`], { allowFail: true });
  if (!reviewed) fail(`--target 의 커밋을 이 저장소에서 찾지 못했다: ${opts.target}. target 의 REVIEW_TARGET 값을 그대로 넘긴다`);
  if (reviewed !== current) fail(`리뷰한 커밋(${opts.target}) 뒤에 코드가 바뀌었다(현재 ${current}). 다시 리뷰한다`, 4);
  let text;
  try {
    text = readFileSync(opts.input, 'utf8');
  } catch (error) {
    fail(error.code === 'ENOENT'
      ? `--input 파일이 없다: ${opts.input}`
      : `--input 파일을 읽지 못했다(${error.code ?? error.message}): ${opts.input}`);
  }
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    fail(`--input 파일이 JSON 이 아니다: ${opts.input}. 서브에이전트가 낸 findings JSON 을 그대로 저장했는지 확인한다`);
  }
  const coverage = input?.coverage ?? {};
  const skippedFiles = coverage.skipped_files ?? [];
  const isCount = (value) => Number.isInteger(value) && value >= 0;
  if (!isCount(coverage.total_files) || !isCount(coverage.reviewed_files) || !Array.isArray(skippedFiles)) {
    fail('coverage.total_files · reviewed_files(0 이상의 정수)와 skipped_files(배열)가 필요하다');
  }
  if (coverage.reviewed_files + skippedFiles.length !== coverage.total_files) {
    fail(`커버리지가 맞지 않는다: reviewed ${coverage.reviewed_files} + skipped ${skippedFiles.length} ≠ total ${coverage.total_files}`);
  }
  if (skippedFiles.some((f) => !f?.path || !f?.reason)) fail('skipped_files 항목마다 path 와 reason 이 필요하다');
  const findings = input.findings ?? [];
  if (!Array.isArray(findings)) fail('findings 는 배열이어야 한다');
  for (const finding of findings) {
    if (!finding?.path || !finding?.content) fail('finding 마다 path 와 content 가 필요하다');
    if (!SEVERITIES.includes(finding.severity)) fail(`severity 는 ${SEVERITIES.join(' / ')} 중 하나여야 한다: ${finding.path}`);
  }
  const review = {
    status: 'reviewed',
    ...scope(opts.base),
    coverage: { total_files: coverage.total_files, reviewed_files: coverage.reviewed_files, skipped_files: skippedFiles },
    findings,
  };
  printSummary(review, write(opts.issue, review));
}

function cmdSkip(opts) {
  if (!opts.reason?.trim()) usageError('--reason <사유> 가 필요하다');
  const review = { status: 'skipped', skipReason: opts.reason.trim().replace(/\s+/g, ' '), ...scope(opts.base), findings: [] };
  printSummary(review, write(opts.issue, review));
}

function cmdCheck(opts) {
  const file = reviewFile(opts.issue);
  const dirty = uncommittedCode();
  const head = git(['rev-parse', 'HEAD']);
  let baseRef = null;
  try {
    baseRef = findBase(opts.base).ref ?? null;
  } catch {
    // 설정 파일을 읽지 못해도 check 의 exit 계약(0·3·4)을 지킨다. base 를 모르면 merge 커밋은 코드 변경으로 본다.
  }
  const verdict = reviewState(process.cwd(), existsSync(file) ? readFileSync(file, 'utf8') : null, {
    head, baseRef, dirty: dirty.length > 0,
  });
  console.log(`REVIEW_STATE=${verdict.state}`);
  if (verdict.state === 'missing') {
    console.log('STATUS=missing');
    fail(`리뷰 결과가 없다: ${file}`, 3);
  }
  if (verdict.reason === 'unreadable') fail(`review.json 을 읽지 못했다: ${verdict.error}`, 3);
  if (verdict.reason === 'malformed') {
    console.log('STATUS=missing');
    fail(`review.json 형식이 맞지 않는다: ${file}`, 3);
  }
  const changes = () => {
    if (verdict.changes?.length) console.log(`CHANGES=${verdict.changes.join(',')}`);
    if (verdict.revalidate?.length) console.log(`INVALIDATES=${verdict.revalidate.join(',')}`);
  };
  if (verdict.state === 'stale' || verdict.state === 'unknown') {
    console.log('STATUS=stale');
    console.log(`REVIEWED_SHA=${verdict.review.reviewedSha}`);
    console.log(`CURRENT_SHA=${reviewTarget()}`);
    console.log(`UNCOMMITTED=${dirty.length}`);
    console.log(`HISTORY=${verdict.history}`);
    if (verdict.history === 'rewritten' || verdict.history === 'unknown') {
      console.log(`REVALIDATE=${verdict.revalidate.join(',')}`);
      fail(verdict.history === 'rewritten'
        ? '리뷰한 커밋이 지금 브랜치의 조상이 아니다(rebase·amend 같은 history rewrite). 다시 리뷰하고 REVALIDATE 의 상태도 다시 확인한다'
        : '리뷰한 커밋을 이 저장소에서 찾지 못해 history 를 확인하지 못했다. 다시 리뷰하고 REVALIDATE 의 상태도 다시 확인한다', 4);
    }
    changes();
    if (verdict.reason === 'unclassified') fail('리뷰한 커밋 뒤의 커밋 목록을 읽지 못해 변경 유형을 판정하지 못했다. issue-review 를 다시 돌린다', 4);
    fail(verdict.changes?.includes('conflict-resolution')
      ? '리뷰 뒤에 base 를 합치며 코드를 손으로 고쳤다(충돌 해소). issue-review 를 다시 돌린다'
      : '리뷰 뒤에 코드가 바뀌었다. 변경을 커밋하고 issue-review 를 다시 돌린다', 4);
  }
  printSummary(verdict.review, file);
  console.log(`HEAD_SHA=${head}`);
  changes();
}

const [command, ...rest] = process.argv.slice(2);
const commands = { target: cmdTarget, record: cmdRecord, skip: cmdSkip, check: cmdCheck };
if ([command, ...rest].includes('--help') || [command, ...rest].includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (!Object.hasOwn(commands, command ?? '')) usageError(command ? `알 수 없는 명령: ${command}` : '명령이 필요하다');
reportSettingsError(() => {
  const opts = parseArgs(rest);
  // 기준 브랜치 판별·입력 검증보다 먼저 번호를 본다. 그래야 잘못된 번호가 다른 원인에 가려지지 않는다.
  if (opts.issue !== undefined) requireIssue(opts.issue);
  commands[command](opts);
});
