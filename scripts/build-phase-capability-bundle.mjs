#!/usr/bin/env node
/**
 * Rebuilds skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json.
 *
 * Closure covers SKILL.md and references/*.md of each phase skill. Paths are relative to the plugin root (`skills/<name>/...`), which is the layout
 * both Claude Code and Codex install. Phases and fixed fields are carried over from the
 * existing bundle; only the closure, mirrors and digests are recomputed.
 *
 *   node scripts/build-phase-capability-bundle.mjs                 # write the three copies
 *   node scripts/build-phase-capability-bundle.mjs --check         # compare only, exit 1 on drift
 *   node scripts/build-phase-capability-bundle.mjs --check --root <plugin-root>
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sharedCopies } from './build-shared-modules.mjs';

const SKILLS = ['issue-start', 'issue-end', 'issue-merge'];
const BUNDLE = 'contracts/issue-phase-capability-bundle-v1.json';
const GENERATOR = 'scripts/build-phase-capability-bundle.mjs';
const MIRRORS = [{ id: 'claude', root: '.' }, { id: 'codex', root: '.' }];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const posix = (...parts) => path.posix.join(...parts);

function listFiles(root, rel, accept) {
  const dir = path.join(root, rel);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = posix(rel, entry.name);
    if (entry.isDirectory()) return listFiles(root, child, accept);
    return entry.isFile() && accept(entry.name) ? [child] : [];
  });
}

export function closurePaths(root) {
  const paths = [GENERATOR, ...sharedCopies().map(({ copy }) => copy)];
  for (const skill of SKILLS) {
    const base = posix('skills', skill);
    paths.push(
      posix(base, 'SKILL.md'),
      // SKILL.md 가 "먼저 읽는다" 로 지정하는 reference 도 같은 raw-byte 폐쇄로 묶는다(분할 뒤 절차 변조·누락 탐지).
      ...listFiles(root, posix(base, 'references'), (name) => name.endsWith('.md')),
      posix(base, 'contracts', `${skill}-phase-api-v1.json`),
      ...listFiles(root, posix(base, 'schemas', 'issue-phase'), () => true),
      ...listFiles(root, posix(base, 'scripts'), (name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs')),
    );
  }
  return [...new Set(paths)].sort();
}

async function loadCanonical(root) {
  const contract = path.join(root, 'skills', 'issue-merge', 'scripts', 'issue-phase-contract.mjs');
  return import(pathToFileURL(contract).href);
}

export async function buildBundle(root) {
  const { canonicalJsonBytes, canonicalJsonSha256 } = await loadCanonical(root);
  const previous = JSON.parse(readFileSync(path.join(root, 'skills', 'issue-merge', BUNDLE), 'utf8'));
  const missing = [];
  const entries = closurePaths(root).flatMap((rel) => {
    const file = path.join(root, rel);
    if (!existsSync(file)) {
      missing.push(rel);
      return [];
    }
    return [{ path: rel, sha256: sha256(readFileSync(file)) }];
  });
  if (missing.length > 0) throw new Error(`closure files missing: ${missing.join(', ')}`);

  const capabilities = {
    apiVersion: previous.apiVersion,
    bundleId: previous.bundleId,
    mirrors: MIRRORS,
    phases: previous.phases,
    repositoryOrigin: previous.repositoryOrigin,
    schemaVersion: previous.schemaVersion,
  };
  const algorithm = 'sha256-raw-bytes';
  const bundle = {
    ...capabilities,
    capabilitySetSha256: canonicalJsonSha256(capabilities),
    closure: { algorithm, entries, sha256: canonicalJsonSha256({ algorithm, entries }) },
  };
  return canonicalJsonBytes(bundle);
}

export async function checkBundle(root) {
  const problems = [];
  const expected = await buildBundle(root);
  const { entries } = JSON.parse(expected.toString('utf8')).closure;
  for (const skill of SKILLS) {
    const rel = posix('skills', skill, BUNDLE);
    const file = path.join(root, rel);
    if (!existsSync(file)) problems.push(`missing bundle: ${rel}`);
    else if (!readFileSync(file).equals(expected)) problems.push(`stale bundle: ${rel}`);
  }
  if (problems.length === 0) return { ok: true, problems, total: entries.length, matched: entries.length };

  // Report which closure entries the shipped bundle no longer matches.
  const shipped = JSON.parse(readFileSync(path.join(root, 'skills', 'issue-merge', BUNDLE), 'utf8'));
  const actual = new Map(entries.map((entry) => [entry.path, entry.sha256]));
  let matched = 0;
  for (const entry of shipped.closure?.entries ?? []) {
    if (actual.get(entry.path) === entry.sha256) matched += 1;
    else problems.push(`closure drift: ${entry.path}`);
  }
  for (const rel of actual.keys()) {
    if (!(shipped.closure?.entries ?? []).some((entry) => entry.path === rel)) problems.push(`closure missing: ${rel}`);
  }
  return { ok: false, problems, total: entries.length, matched };
}

const USAGE = `사용법: node scripts/build-phase-capability-bundle.mjs [--check] [--root <plugin-root>]

  (옵션 없음)           세 스킬의 phase capability bundle 사본을 다시 쓴다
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

async function main(argv) {
  const { check, root } = parseArgs(argv);

  if (check) {
    const result = await checkBundle(root);
    for (const problem of result.problems) console.error(problem);
    console.log(`closure: ${result.matched}/${result.total} match`);
    if (!result.ok) {
      console.error('capability bundle is stale — run: node scripts/build-phase-capability-bundle.mjs');
      process.exit(1);
    }
    console.log('capability bundle: 3 copies match');
    return;
  }

  const bytes = await buildBundle(root);
  for (const skill of SKILLS) writeFileSync(path.join(root, 'skills', skill, BUNDLE), bytes);
  const { closure } = JSON.parse(bytes.toString('utf8'));
  console.log(`capability bundle written: ${closure.entries.length} entries, sha256 ${sha256(bytes)}`);
}

/**
 * 이 파일이 직접 실행된 진입점인지 본다. macOS 의 /var·/tmp 는 심볼릭 링크라 모듈 URL 은
 * realpath 로, process.argv[1] 은 준 경로 그대로 정규화된다. 양쪽 모두 realpath 로 풀어야
 * 임시 폴더에서 부른 검사가 조용히 아무 일도 하지 않고 exit 0 으로 끝나지 않는다.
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
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
