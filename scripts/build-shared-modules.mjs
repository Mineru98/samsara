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
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_DIR = 'tools/shared';
const ISSUE_SKILLS = ['issue-create', 'issue-end', 'issue-merge', 'issue-start'];

export const SHARED_MODULES = [
  { file: 'issue-common.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-exec.mjs', skills: [...ISSUE_SKILLS, 'issue-version'] },
  { file: 'issue-lock.mjs', skills: [...ISSUE_SKILLS, 'gh-setup', 'issue-review', 'issue-version'] },
  { file: 'issue-settings.mjs', skills: [...ISSUE_SKILLS, 'gh-setup', 'issue-review', 'issue-version'] },
  { file: 'issue-tracker.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-docs.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-media.mjs', skills: [...ISSUE_SKILLS, 'issue-version'] },
  { file: 'issue-ontology.mjs', skills: ISSUE_SKILLS },
  { file: 'issue-phase-contract.mjs', skills: ['issue-end', 'issue-merge', 'issue-start'] },
  { file: 'commit-check.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'capture.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'worktree-provider.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'worktree-environment.mjs', skills: ['issue-end', 'issue-start'] },
  { file: 'issue-journal.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-scheduler-store.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-redact.mjs', skills: [...ISSUE_SKILLS, 'issue-review'] },
  { file: 'issue-recovery.mjs', skills: ['issue-merge', 'issue-start'] },
  { file: 'issue-history.mjs', skills: [...ISSUE_SKILLS, 'issue-review'] },
  { file: 'prototype-serve.sh', skills: ISSUE_SKILLS },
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

export function buildShared(root) {
  const copies = sharedCopies();
  const missing = [...new Set(copies.map(({ source }) => source))]
    .filter((source) => !existsSync(path.join(root, source)));
  if (missing.length > 0) throw new Error(`missing source: ${missing.join(', ')}`);
  for (const { source, copy } of copies) copyFileSync(path.join(root, source), path.join(root, copy));
  return copies.length;
}

function main(argv) {
  const rootIndex = argv.indexOf('--root');
  const root = path.resolve(rootIndex >= 0
    ? argv[rootIndex + 1]
    : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));

  if (argv.includes('--check')) {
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
