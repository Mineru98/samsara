#!/usr/bin/env node
// 29.4 유지보수성 지표를 두 커밋에서 같은 방식으로 센다. 사용: node metrics.mjs <base> <head>
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const [base = '58c9350', head = 'HEAD'] = process.argv.slice(2);

function files(ref) {
  return git('ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean);
}

function generatedCopies(ref, all) {
  const sources = all.filter((f) => f.startsWith('tools/shared/') && !f.includes('.test.'));
  const names = new Set(sources.map((f) => f.slice('tools/shared/'.length)));
  if (!names.size) {
    return all.filter((f) => /^skills\/[^/]+\/scripts\/issue-common\.mjs$/.test(f)).slice(1);
  }
  return all.filter((f) => {
    const m = f.match(/^skills\/[^/]+\/scripts\/(.+)$/);
    return m && names.has(m[1]);
  });
}

function lines(ref, f) {
  return git('show', `${ref}:${f}`).split('\n').length;
}

function measure(ref) {
  const all = files(ref);
  const code = all.filter((f) => /^(skills|tools|scripts|hooks)\//.test(f) && /\.(mjs|js|sh|py|ps1)$/.test(f));
  const tests = code.filter((f) => f.endsWith('.test.mjs'));
  const copies = new Set(generatedCopies(ref, all));
  const handwritten = code.filter((f) => !tests.includes(f) && !copies.has(f));
  const testCases = tests.reduce((n, f) => n + (git('show', `${ref}:${f}`).match(/^\s*(?:test|it)\(/gm) || []).length, 0);
  const pkgs = all.filter((f) => f.endsWith('package.json'));
  const deps = pkgs.flatMap((f) => {
    const p = JSON.parse(git('show', `${ref}:${f}`));
    return Object.keys({ ...p.dependencies, ...p.devDependencies }).map((d) => `${d}(${f})`);
  });
  const settingsSrc = all.includes('tools/shared/issue-settings.mjs') ? git('show', `${ref}:tools/shared/issue-settings.mjs`) : '';
  const errorCodes = new Set();
  for (const f of handwritten.filter((x) => x.endsWith('.mjs'))) {
    for (const m of git('show', `${ref}:${f}`).matchAll(/['"`]([A-Z][A-Z0-9]+(?:_[A-Z0-9]+){1,})['"`]/g)) {
      if (/(REQUIRED|FAILED|INVALID|MISSING|CONFLICT|MISMATCH|STALE|BLOCKED|DENIED|TIMEOUT|UNKNOWN|EXPIRED|BUSY|HELD|DRIFT|ESCAPE|REJECTED|UNSUPPORTED|CORRUPT|ABORTED|LOCKED)$/.test(m[1])) errorCodes.add(m[1]);
    }
  }
  return {
    ref: git('rev-parse', '--short', ref).trim(),
    handwrittenFiles: handwritten.length,
    handwrittenLines: handwritten.reduce((n, f) => n + lines(ref, f), 0),
    sharedSources: all.filter((f) => f.startsWith('tools/shared/') && !f.includes('.test.')).length,
    generatedCopies: copies.size,
    testFiles: tests.length,
    testLines: tests.reduce((n, f) => n + lines(ref, f), 0),
    testCaseDeclarations: testCases,
    externalDeps: deps,
    settingsSchemaLeaves: settingsSrc
      ? (settingsSrc.slice(settingsSrc.indexOf('SETTINGS_SCHEMA = {'), settingsSrc.indexOf('\n};', settingsSrc.indexOf('SETTINGS_SCHEMA = {'))).match(/^\s+\w+: (?!\{$).+$/gm) || []).length
      : 'schema 없음',
    failureCodes: errorCodes.size,
  };
}

const rows = [measure(base), measure(head)];
for (const key of Object.keys(rows[0])) {
  const v = rows.map((r) => (Array.isArray(r[key]) ? `${r[key].length} [${r[key].join(', ')}]` : r[key]));
  console.log(`${key}\t${v[0]}\t${v[1]}`);
}
