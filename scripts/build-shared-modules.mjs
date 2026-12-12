#!/usr/bin/env node
/**
 * Vendors tools/shared/<file> into skills/<skill>/scripts/<file>.
 *
 * Skills install one folder at a time and cannot import across skills, so each skill
 * carries its own copy. tools/shared/ is the only place to edit; the copies are output.
 *
 *   node scripts/build-shared-modules.mjs                         # rewrite every copy
 *   node scripts/build-shared-modules.mjs --check                 # compare only, exit 1 on drift
 *   node scripts/build-shared-modules.mjs --check --root <plugin-root>
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_DIR = 'tools/shared';
const ISSUE_SKILLS = ['issue-create', 'issue-end', 'issue-merge', 'issue-start'];

export const SHARED_MODULES = [
  { file: 'issue-common.mjs', skills: [...ISSUE_SKILLS, 'issue-plan'] },
  { file: 'herdr-worktree.mjs', skills: [...ISSUE_SKILLS, 'issue-plan'] },
  { file: 'issue-relations.mjs', skills: [...ISSUE_SKILLS, 'issue-plan'] },
  { file: 'issue-gate-contract.mjs', skills: [...ISSUE_SKILLS, 'issue-plan'] },
  { file: 'issue-exec.mjs', skills: [...ISSUE_SKILLS, 'issue-plan', 'issue-version'] },
  { file: 'issue-lock.mjs', skills: [...ISSUE_SKILLS, 'gh-setup', 'herdr-orch', 'issue-plan', 'issue-review', 'issue-version'] },
  { file: 'issue-settings.mjs', skills: [...ISSUE_SKILLS, 'gh-setup', 'herdr-orch', 'issue-plan', 'issue-review', 'issue-version'] },
  { file: 'issue-tracker.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-docs.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-media.mjs', skills: [...ISSUE_SKILLS, 'issue-plan', 'issue-version'] },
  { file: 'issue-ontology.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-phase-contract.mjs', skills: ['issue-end', 'issue-merge', 'issue-start'] },
  { file: 'commit-check.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'capture.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'worktree-provider.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'worktree-environment.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'issue-journal.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-scheduler-store.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-redact.mjs', skills: [...ISSUE_SKILLS, 'gh-setup', 'github-issue-pr-convention', 'herdr-orch', 'issue-plan', 'issue-review', 'issue-version'] },
  { file: 'issue-recovery.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-history.mjs', skills: [...ISSUE_SKILLS, 'issue-plan', 'issue-review'] },
  { file: 'review-runner.mjs', skills: ['issue-review', 'pr-review'] },
  { file: 'review-label-evidence.mjs', skills: ['herdr-orch', 'pr-review'] },
  { file: 'prototype-serve.sh', skills: ISSUE_SKILLS },
  { file: 'issue-redact.sh', skills: ['herdr-orch', 'issue-watch'] },
];

export function sharedCopies() {
  return SHARED_MODULES.flatMap(({ file, skills }) => skills.map((skill) => ({
    source: path.posix.join(SOURCE_DIR, file),
    copy: path.posix.join('skills', skill, 'scripts', file),
  })));
}

export function checkShared(root) {
  const problems = new Set();
  const copies = sharedCopies();
  for (const { source, copy } of copies) {
    const from = path.join(root, source);
    const to = path.join(root, copy);
    if (!existsSync(from)) problems.add(`missing source: ${source}`);
    else if (!existsSync(to)) problems.add(`missing copy: ${copy}`);
    else if (!readFileSync(from).equals(readFileSync(to))) problems.add(`shared module drift: ${copy}`);
  }

  const listed = new Set(copies.map(({ copy }) => copy));
  for (const skill of readdirSync(path.join(root, 'skills'))) {
    for (const { file } of SHARED_MODULES) {
      const copy = path.posix.join('skills', skill, 'scripts', file);
      if (!listed.has(copy) && existsSync(path.join(root, copy))) problems.add(`unlisted copy: ${copy}`);
    }
  }
  return { ok: problems.size === 0, problems: [...problems], copies: copies.length };
}

export function buildShared(root, file) {
  const copies = sharedCopies().filter(copy => file === undefined || copy.source === `${SOURCE_DIR}/${file}`);
  if (!copies.length) throw new Error('unknown shared module');
  const missing = [...new Set(copies.map(({ source }) => source))]
    .filter((source) => !existsSync(path.join(root, source)));
  if (missing.length > 0) throw new Error(`missing source: ${missing.join(', ')}`);
  for (const { source, copy } of copies) copyFileSync(path.join(root, source), path.join(root, copy));
  return copies.length;
}

const USAGE = `사용법: node scripts/build-shared-modules.mjs [--check] [--root <plugin-root>]

  (옵션 없음)           tools/shared/ 원본으로 스킬별 사본을 모두 다시 쓴다
  --check               쓰지 않고 비교만 한다. 어긋나면 exit 1
  --root <plugin-root>  이 플러그인 루트를 대상으로 한다
  -h, --help            이 사용법을 보인다`;

function usageError(reason) {
  console.error(`✗ ${reason}\n\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { check: false, root: path.join(path.dirname(fileURLToPath(import.meta.url)), '..') };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--check') opts.check = true;
    else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) usageError('--root 에 플러그인 루트 경로가 필요하다');
      opts.root = value;
      i += 1;
    } else usageError(`알 수 없는 옵션: ${arg}`);
  }
  return { ...opts, root: path.resolve(opts.root) };
}

function main(argv) {
  const { check, root } = parseArgs(argv);

  if (check) {
    const result = checkShared(root);
    for (const problem of result.problems) console.error(problem);
    if (!result.ok) {
      console.error('shared modules are stale — edit tools/shared/ and run: node scripts/build-shared-modules.mjs');
      process.exit(1);
    }
    console.log(`shared modules: ${SHARED_MODULES.length} sources, ${result.copies} copies match`);
    return;
  }

  const written = buildShared(root);
  console.log(`shared modules written: ${SHARED_MODULES.length} sources, ${written} copies`);
}

/**
 * 이 파일이 직접 실행된 진입점인지 본다.
 *
 * macOS 의 /var·/tmp 는 /private/var·/private/tmp 로 가는 심볼릭 링크다. Node ESM 로더는 모듈
 * URL 을 realpath 로 정규화하는 반면 process.argv[1] 은 준 경로 그대로라, 한쪽만 풀어 비교하면
 * 임시 폴더(/var/folders/...)에서 부른 검사가 본문을 건너뛰고 exit 0 으로 조용히 끝난다.
 * 그래서 양쪽 모두 realpath 로 풀어 비교한다.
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
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
