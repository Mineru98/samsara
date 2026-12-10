#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BLOCKING_SEVERITIES, CODE_PATHS, reviewState } from './issue-history.mjs';
import { readSettingsFile, repoSettingsLocation, reportSettingsError } from './issue-settings.mjs';
import { redact } from './issue-redact.mjs';
import { isGitLookupFailure, SEVERITIES, validateResultFindings } from './review-runner.mjs';

const USAGE = `사용법:
  node issue-review.mjs target [--base <branch>]
  node issue-review.mjs record --issue <n> --target <sha> --input <findings.json> [--run-id <id> --preview <preview.json> --token <token>] [--base <branch>]
  node issue-review.mjs skip   --issue <n> --reason <사유> [--target <sha>] [--base <branch>]
  node issue-review.mjs check  --issue <n> [--base <branch>]

target  리뷰 대상 커밋·기준 브랜치·ocr 설치 여부를 출력한다.
record  서브에이전트가 낸 findings JSON 을 .issue/<n>/evidence/review.json 으로 확정한다.
        --target 은 리뷰한 커밋(target 의 REVIEW_TARGET)이다. 그 뒤에 코드가 바뀌었으면 exit 4
        --run-id 를 넘기면 부모가 생성한 OCR preview 와 실행기의 소유 token 을 --preview, --token 으로 함께 넘긴다.
        실행별 결과는 검증과 기록이 끝날 때까지 예약을 유지하며, 기록이 성공하면 예약을 해제한다.
        입력은 {runId, targetSha, coverage, findings} 봉투다. coverage.reviewed_paths 는 리뷰했다고 보고한 경로 배열이다.
        실행 ID, 전체 대상 SHA, preview.to·merge_base 와 커버리지가 일치해야 한다.
        실행별 finding 검증 실패는 stdout 에 REVIEW_RECORD_ERROR=<사유> 를 출력한다.
        git_lookup_failed · git_timeout 은 exit 3, 잘못된 finding 은 exit 2 다.
skip    리뷰를 건너뛴 사실과 사유를 같은 파일에 남긴다.
        --target 을 넘기면 현재 대상과 다를 때 exit 4 로 기록을 거부한다.
check   review.json 이 현재 코드에 대한 것인지 확인한다.
        exit 0 최신 / exit 3 없음·손상 / exit 4 리뷰 뒤에 코드가 바뀜(미커밋 변경 포함)
        REVIEW_STATE= 는 reviewed · failed(critical·high 남음) · skipped-with-reason · incomplete · stale · missing · unknown 이다.
        CHANGES= 는 리뷰한 커밋 뒤에 붙은 변경 유형(code, evidence, base, conflict-resolution),
        INVALIDATES= 는 그 변경으로 다시 검증할 상태다. 증거·base 변경만 있으면 리뷰는 유효하다
        exit 4 의 HISTORY= 는 리뷰한 커밋과 지금의 관계다. appended 는 커밋이 뒤에 붙었고,
        rewritten 은 rebase·amend 등으로 리뷰한 커밋이 조상이 아니고, unknown 은 리뷰한 커밋을 찾지 못했다.
        두 경우 REVALIDATE= 를 함께 낸다

exit 2 는 인자·입력 오류다.`;

const FINDING_ERRORS = {
  invalid_content: 'content는 빈 값이 아닌 문자열이어야 한다',
  invalid_severity: `severity 는 ${SEVERITIES.join(' / ')} 중 하나여야 한다`,
  invalid_start_line: 'start_line은 양의 안전한 정수여야 한다',
  invalid_end_line: 'end_line은 양의 안전한 정수여야 한다',
  reversed_line_range: 'end_line이 start_line보다 작다',
  invalid_category: '허용되지 않은 category다',
  invalid_path: '저장소 기준의 파일 경로가 아니다',
  missing_file: '대상 커밋과 merge-base에 파일이 없다',
  line_out_of_range: '파일의 줄 범위를 벗어났다',
  not_regular_file: '심볼릭 링크 등 일반 파일이 아닌 경로다',
  file_too_large: '파일이 1 MiB를 초과한다',
  binary_file: '바이너리 파일이다',
  invalid_utf8: 'UTF-8 텍스트 파일이 아니다',
  git_lookup_failed: 'Git 조회 실패. 저장소를 확인한 뒤 다시 시도한다',
  git_timeout: 'Git 조회 시간 초과. 다시 시도한다',
};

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
    if (!['--issue', '--input', '--reason', '--base', '--target', '--run-id', '--preview', '--token'].includes(arg)) usageError(`알 수 없는 인자: ${arg}`);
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
  const temporary = path.join(path.dirname(file), `.review-${randomBytes(16).toString('hex')}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, `${JSON.stringify({ schemaVersion: 1, issue: Number(issue), mode: 'delegate', ...body }, null, 2)}\n`);
    } finally { closeSync(fd); }
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
  return file;
}

function writeLegacy(issue, review) {
  requireIssue(issue);
  const claim = path.join(git(['rev-parse', '--show-toplevel']), '.issue', 'review-runner', 'active');
  mkdirSync(path.dirname(claim), { recursive: true, mode: 0o700 });
  try { mkdirSync(claim, { mode: 0o700 }); } catch { fail('리뷰 실행 예약이 있어 기록할 수 없다'); }
  try { return write(issue, review); }
  finally { rmSync(claim, { recursive: true }); }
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
  if (opts['run-id'] !== undefined && !opts.preview) usageError('--run-id 에는 부모가 생성한 --preview <preview.json> 이 필요하다');
  if (opts.preview !== undefined && opts['run-id'] === undefined) usageError('--preview 에는 --run-id 가 필요하다');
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
  if (opts['run-id'] !== undefined) {
    if (!opts['run-id'].trim() || input?.runId !== opts['run-id']) fail('결과의 runId 가 --run-id 와 일치하지 않는다');
    if (input?.targetSha !== reviewed) fail('결과의 targetSha 가 리뷰 대상 커밋과 일치하지 않는다');
    if (!Array.isArray(input?.findings) || !Array.isArray(input?.coverage?.skipped_files)
      || !Array.isArray(input?.coverage?.reviewed_paths)) {
      fail('실행별 결과에 coverage.reviewed_paths, coverage.skipped_files 와 findings 배열이 필요하다');
    }
    const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
    if (input.coverage.reviewed_paths.some((file) => !nonempty(file))
      || input.coverage.skipped_files.some((f) => !nonempty(f?.path) || !nonempty(f?.reason))) {
      fail('실행별 커버리지의 path 와 reason 은 빈 값이 아닌 문자열이어야 한다');
    }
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
  let preview;
  if (opts['run-id'] !== undefined) {
    try {
      preview = JSON.parse(readFileSync(opts.preview, 'utf8'));
    } catch {
      fail(`--preview 파일을 읽거나 JSON 으로 해석하지 못했다: ${opts.preview}`);
    }
    if (preview?.to !== reviewed) fail('--preview 의 to 가 리뷰 대상 전체 커밋 SHA 와 일치하지 않는다');
    if (!isCount(preview?.reviewable_count) || !Array.isArray(preview?.reviewable_files)
      || preview.reviewable_files.length !== preview.reviewable_count
      || preview.reviewable_files.some((file) => typeof file?.path !== 'string' || !file.path.trim())) {
      fail('--preview 의 reviewable_count 와 reviewable_files 형식이 맞지 않는다');
    }
    if (preview.reviewable_count === 0) fail('리뷰 대상 파일이 0개다. record 대신 skip 으로 사유를 기록한다');
    const paths = new Set(preview.reviewable_files.map((file) => file.path));
    if (paths.size !== preview.reviewable_count) fail('--preview 의 reviewable_files 경로가 중복된다');
    if (coverage.total_files !== preview.reviewable_count) fail('커버리지 total_files 가 --preview 의 reviewable_count 와 일치하지 않는다');
    const reviewedPaths = new Set(coverage.reviewed_paths);
    if (reviewedPaths.size !== coverage.reviewed_paths.length || reviewedPaths.size !== coverage.reviewed_files
      || [...reviewedPaths].some((file) => !paths.has(file))) {
      fail('reviewed_paths 경로가 중복되거나 reviewed_files 또는 --preview 의 reviewable_files 와 맞지 않는다');
    }
    const skippedPaths = new Set(skippedFiles.map((file) => file.path));
    if (skippedPaths.size !== skippedFiles.length || [...skippedPaths].some((file) => !paths.has(file) || reviewedPaths.has(file))) {
      fail('skipped_files 경로가 중복되거나 reviewed_paths 와 겹치거나 --preview 의 reviewable_files 에 없다');
    }
    if (reviewedPaths.size + skippedPaths.size !== paths.size) fail('reviewed_paths 와 skipped_files 가 --preview 의 reviewable_files 를 모두 포함해야 한다');
  }
  if (coverage.total_files === 0) fail('리뷰 대상 파일이 0개다. record 대신 skip 으로 사유를 기록한다');
  const findings = input.findings ?? [];
  if (!Array.isArray(findings)) fail('findings 는 배열이어야 한다');
  if (opts['run-id'] === undefined) {
    for (const finding of findings) {
      if (!finding?.path || !finding?.content) fail('finding 마다 path 와 content 가 필요하다');
      if (!SEVERITIES.includes(finding.severity)) fail(`severity 는 ${SEVERITIES.join(' / ')} 중 하나여야 한다: ${finding.path}`);
    }
  }
  const review = {
    status: coverage.reviewed_files === 0 ? 'incomplete' : 'reviewed',
    ...scope(opts.base),
    coverage: { total_files: coverage.total_files, reviewed_files: coverage.reviewed_files, skipped_files: skippedFiles },
    findings,
  };
  if (opts['run-id'] !== undefined) {
    if (review.reviewedSha !== reviewed) {
      fail(`리뷰한 커밋(${opts.target}) 뒤에 코드가 바뀌었다(현재 ${review.reviewedSha}). 다시 리뷰한다`, 4);
    }
    if (preview.merge_base !== review.mergeBase) fail('--preview 의 merge_base 가 기록할 리뷰 범위와 일치하지 않는다');
    const workspace = git(['rev-parse', '--show-toplevel']);
    return validateResultFindings(input, { workspace, head: reviewed, base: preview.merge_base }).then((location) => {
      if (!location.ok) {
        const finding = findings[location.index];
        const file = typeof finding?.path === 'string' ? ` ${JSON.stringify(finding.path)}` : '';
        const range = file && Number.isSafeInteger(finding.start_line) && Number.isSafeInteger(finding.end_line)
          ? `:${finding.start_line}-${finding.end_line}` : '';
        console.log(`REVIEW_RECORD_ERROR=${location.reason}`);
        fail(`finding #${location.index + 1}${file}${range}: ${FINDING_ERRORS[location.reason]}`, isGitLookupFailure(location.reason) ? 3 : 2);
      }
      const claim = path.join(workspace, '.issue', 'review-runner', 'active');
      const lock = path.join(claim, 'finishing');
      try { mkdirSync(lock); } catch { fail('실행 예약을 잠그지 못했다'); }
      let committed = false;
      try {
        const request = JSON.parse(readFileSync(path.join(claim, 'request.json'), 'utf8'));
        const token = readFileSync(path.join(claim, 'fallback-token'), 'utf8');
        const resultFile = lstatSync(opts.input);
        if (!resultFile.isFile() || (resultFile.mode & 0o777) !== 0o600 ||
            !opts.token || opts.token !== token || !existsSync(path.join(claim, 'ready')) ||
            request.issue !== Number(opts.issue) || request.runId !== opts['run-id'] || request.targetSha !== reviewed ||
            realpathSync(opts.input) !== realpathSync(request.resultPath) ||
            JSON.stringify(request.input?.preview) !== JSON.stringify(preview)) {
          throw new Error('실행 예약이나 결과가 일치하지 않는다');
        }
        if (reviewTarget() !== reviewed || uncommittedCode().length) throw new Error('리뷰 뒤 코드가 바뀌었다');
        const file = write(opts.issue, review);
        committed = true;
        rmSync(claim, { recursive: true });
        printSummary(review, file);
      } catch (error) {
        if (!committed) rmSync(lock, { recursive: true, force: true });
        fail(`실행 결과를 확정하지 못했다: ${error.message}`);
      }
    });
  }
  printSummary(review, writeLegacy(opts.issue, review));
}

function cmdSkip(opts) {
  if (!opts.reason?.trim()) usageError('--reason <사유> 가 필요하다');
  const reviewed = opts.target === undefined ? null : git(['rev-parse', '--verify', '--quiet', `${opts.target}^{commit}`], { allowFail: true });
  if (opts.target !== undefined && !reviewed) fail(`--target 의 커밋을 이 저장소에서 찾지 못했다: ${opts.target}. target 의 REVIEW_TARGET 값을 그대로 넘긴다`);
  const review = { status: 'skipped', skipReason: opts.reason.trim().replace(/\s+/g, ' '), ...scope(opts.base), findings: [] };
  if (reviewed !== null && reviewed !== review.reviewedSha) {
    fail(`리뷰한 커밋(${opts.target}) 뒤에 코드가 바뀌었다(현재 ${review.reviewedSha}). 다시 리뷰한다`, 4);
  }
  printSummary(review, writeLegacy(opts.issue, review));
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
  if (verdict.state === 'incomplete') {
    console.log('REVIEW_STATE=incomplete');
    console.log('STATUS=incomplete');
    fail('리뷰 대상 파일을 전부 건너뛰어 결과가 불완전하다', 3);
  }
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
