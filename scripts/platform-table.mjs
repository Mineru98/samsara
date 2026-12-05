#!/usr/bin/env node
/**
 * platform-table.mjs — docs/platforms.md `저장소 검사` 표의 행을 실측으로 다시 쓴다 (#220).
 *
 *   node scripts/platform-table.mjs           HEAD 에서 전체 `*.test.mjs` 와 verify-distribution 을 돌려 행을 다시 쓴다
 *   node scripts/platform-table.mjs --check   테스트를 돌리지 않고 행의 파일 수·코드 트리가 HEAD 와 같은지만 본다
 *
 * 테스트는 저장소 밖 임시 TMPDIR 에서 돌리고 끝나면 지운다.
 * 코드 트리는 README.md·docs/platforms.md·.issue/ 를 뺀 HEAD 트리의 해시다. squash merge 로 측정한 커밋이 사라져도 트리가 같으면 --check 가 통과한다.
 * 테스트·배포 검사에 실패가 있거나 --check 가 어긋나면 exit 1.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROWS = /^\| [^|\n]+ · 저장소 검사 \|.*$/gm;
const LABEL = `${os.type()} ${os.machine()}`;
const rowOf = (label) => new RegExp(`^\\| ${label} · 저장소 검사 \\|.*$`, 'm');
const TABLE = 'docs/platforms.md';
const DOC_FILES = ['README.md', TABLE];
const OUTSIDE_DOCS = ['--', '.', ...DOC_FILES.map((f) => `:(exclude)${f}`), ':(exclude).issue'];

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const testFiles = (root) => git(root, 'ls-files', '*.test.mjs').split('\n').filter(Boolean);

function codeTree(root) {
  const entries = git(root, 'ls-tree', '-r', 'HEAD').split('\n').filter((l) => {
    const file = l.slice(l.indexOf('\t') + 1);
    return !DOC_FILES.includes(file) && !file.startsWith('.issue/');
  });
  return createHash('sha256').update(entries.join('\n')).digest('hex').slice(0, 12);
}

/** HEAD 가 기본 브랜치에서 갈라진 지점. HEAD 가 기본 브랜치 위에 있으면 null. */
function defaultBase(root) {
  const r = spawnSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const ref = r.stdout.trim();
  const mb = spawnSync('git', ['merge-base', 'HEAD', ref], { cwd: root, encoding: 'utf8' });
  const fork = mb.stdout.trim();
  if (mb.status !== 0 || fork === git(root, 'rev-parse', 'HEAD')) return null;
  return { name: ref.replace(/^origin\//, ''), sha: fork.slice(0, 7) };
}

function measure(root) {
  const base = defaultBase(root);
  const files = testFiles(root);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'platform-table-'));
  if (realpathSync(tmp).startsWith(realpathSync(root) + path.sep)) throw new Error(`TMPDIR 이 저장소 안이다: ${tmp}`);
  try {
    const { NODE_TEST_CONTEXT, ...inherited } = process.env;
    const env = { ...inherited, TMPDIR: tmp };
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    const total = (name) => Number(run.stdout?.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))?.[1] ?? NaN);
    if (Number.isNaN(total('tests'))) throw new Error(`node --test 집계를 읽지 못했다(exit ${run.status}): ${run.error?.message ?? run.stderr.slice(-500)}`);
    for (const [line] of run.stdout.matchAll(/^\s*not ok \d+ - .*$/gm)) console.error(line.trim());
    const skipReasons = new Map();
    for (const [, reason] of run.stdout.matchAll(/^\s*ok \d+ - .* # SKIP(?: (.*))?$/gm)) {
      const key = (reason ?? '사유 없음').replace(/^not-run: /, '').split('. ')[0];
      skipReasons.set(key, (skipReasons.get(key) ?? 0) + 1);
    }
    const vd = spawnSync(process.execPath, ['scripts/verify-distribution.mjs', '--json'], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26 });
    let dist;
    try { dist = JSON.parse(vd.stdout); } catch { throw new Error(`verify-distribution 출력을 읽지 못했다(exit ${vd.status}): ${vd.stderr.slice(-500)}`); }
    const by = (s) => dist.results.filter((r) => r.status === s);
    return {
      sha: git(root, 'rev-parse', '--short=7', 'HEAD'), base, tree: codeTree(root),
      files: files.length, tests: total('tests'), pass: total('pass'), fail: total('fail'), cancelled: total('cancelled'), skipped: total('skipped'), skipReasons, exit: run.status,
      dist: { pass: by('pass').length, fail: by('fail').length, notRun: by('not-run').length, notRunT: [...new Set(by('not-run').flatMap((r) => r.t))] },
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function renderRow(m) {
  const ok = m.exit === 0 && m.fail === 0 && m.cancelled === 0 && m.dist.fail === 0;
  const reasons = [...m.skipReasons].map(([r, n]) => `${r} ${n}건`).join(', ');
  return `| ${LABEL} · 저장소 검사 | ${ok ? '확인' : '실패'} | 기준 커밋 \`${m.sha}\`${m.base ? `(${m.base.name} \`${m.base.sha}\` 에 이 브랜치를 얹은 커밋)` : ''}, 코드 트리 \`${m.tree}\`. 전체 \`*.test.mjs\` ${m.files}개 파일 ${m.tests}건 중 ${m.pass} 통과, 실패 ${m.fail}${m.cancelled ? `, 취소 ${m.cancelled}` : ''}, skip ${m.skipped}. `
    + `\`node scripts/verify-distribution.mjs\` 는 pass ${m.dist.pass}, fail ${m.dist.fail}, not-run ${m.dist.notRun}${m.dist.notRunT.length ? `(${m.dist.notRunT.join(' ')})` : ''}.`
    + `${reasons ? ` skip 사유는 ${reasons}` : ''} |`;
}

function check(root, doc) {
  const rows = doc.match(ROWS);
  if (!rows) return [`${TABLE} 에 저장소 검사 행이 없다`];
  return rows.flatMap((row) => checkRow(root, row).map((p) => `${row.split(' | ')[0].slice(2)}: ${p}`));
}

function checkRow(root, row) {
  const tree = row.match(/코드 트리 `([0-9a-f]{12})`/)?.[1];
  const files = Number(row.match(/`\*\.test\.mjs` (\d+)개 파일/)?.[1]);
  const problems = [];
  if (!/ · 저장소 검사 \| 확인 \|/.test(row)) problems.push('측정 결과가 확인이 아니다');
  const head = testFiles(root).length;
  if (files !== head) problems.push(`테스트 파일 수가 다르다: ${TABLE} ${files}, HEAD ${head}`);
  const current = codeTree(root);
  if (!tree) problems.push('코드 트리가 없다');
  else if (tree !== current) problems.push(`코드 트리가 다르다: ${TABLE} ${tree}, HEAD ${current}. 다시 측정한다`);
  return problems;
}

const USAGE = `사용법: node scripts/platform-table.mjs [--check]

  (옵션 없음)  HEAD 에서 전체 *.test.mjs 와 verify-distribution 을 돌려 docs/platforms.md 의 저장소 검사 행을 다시 쓴다
  --check      테스트를 돌리지 않고 행의 파일 수·코드 트리가 HEAD 와 같은지만 본다
  -h, --help   이 사용법을 보인다`;

const args = process.argv.slice(2);
if (args.some((a) => a === '--help' || a === '-h')) {
  console.log(USAGE);
  process.exit(0);
}
const unknown = args.find((a) => a !== '--check');
if (unknown !== undefined) {
  console.error(`✗ 알 수 없는 옵션: ${unknown}\n\n${USAGE}`);
  process.exit(2);
}

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (top.status !== 0) {
  console.error(`✗ git 저장소 안에서 실행해야 한다: ${process.cwd()}`);
  process.exit(1);
}
const root = top.stdout.trim();
const tablePath = path.join(root, TABLE);
if (!existsSync(tablePath)) {
  console.error(`✗ ${TABLE} 가 없다: ${tablePath}`);
  process.exit(1);
}
const doc = readFileSync(tablePath, 'utf8');

if (args.includes('--check')) {
  const problems = check(root, doc);
  console.log(problems.length ? problems.map((p) => `✗ ${p}`).join('\n') : doc.match(ROWS).map((r) => `✓ ${r}`).join('\n'));
  process.exit(problems.length ? 1 : 0);
}

if (!rowOf(LABEL).test(doc)) {
  console.error(`✗ ${TABLE} 에 "${LABEL} · 저장소 검사" 행이 없다. 표에 그 행을 먼저 더한다`);
  process.exit(1);
}
const dirty = git(root, 'status', '--porcelain', ...OUTSIDE_DOCS);
if (dirty) {
  console.error(`커밋하지 않은 변경이 있어 HEAD 를 잴 수 없다:\n${dirty}`);
  process.exit(1);
}
const m = measure(root);
const row = renderRow(m);
writeFileSync(tablePath, doc.replace(rowOf(LABEL), row));
console.log(row);
process.exit(row.includes('| 확인 |') ? 0 : 1);
