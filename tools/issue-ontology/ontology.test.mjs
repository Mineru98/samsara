import assert from 'node:assert/strict';
import { cpSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertAction,
  validateActionDocument,
} from './validate.mjs';
import { readyFact } from '../../skills/issue-start/scripts/issue-start.mjs';
import { predecessorNumbers } from '../../skills/issue-start/scripts/issue-common.mjs';
import { resolveSkillScript } from '../../skills/issue-create/scripts/issue-common.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
test('start requires an open tracker issue and a ready result when checked', () => {
  const base = {
    gitRepo: true,
    trackerAuth: true,
    issueExists: true,
    trackerStateOpen: true,
  };
  assert.doesNotThrow(() => assertAction('start', { ...base, readyChecked: false }));
  assert.doesNotThrow(() => assertAction('start', {
    ...base,
    readyChecked: true,
    ready: true,
  }));
  assert.throws(() => assertAction('start', { ...base, readyChecked: true }), /schema validation failed/);
  assert.throws(() => assertAction('start', {
    ...base,
    trackerStateOpen: false,
    readyChecked: false,
  }), /schema validation failed/);
});

test('create has only git and tracker preconditions', () => {
  const schema = JSON.parse(readFileSync(
    path.join(root, 'tools/issue-ontology/schemas/actions/create.schema.json'),
    'utf8',
  ));
  assert.equal(Object.hasOwn(schema.properties, 'issue'), false);
  assert.equal(validateActionDocument({
    action: 'create',
    observed: { gitRepo: true, trackerAuth: true },
  }).valid, true);
  assert.throws(() => assertAction('create', {
    gitRepo: true,
    trackerAuth: false,
  }), /schema validation failed/);
});

test('end and merge require complete before and after evidence', () => {
  const end = { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: false };
  assert.throws(() => assertAction('end', end), /schema validation failed/);
  assert.doesNotThrow(() => assertAction('end', { ...end, evidenceComplete: true }));

  const merge = {
    action: 'merge',
    observed: { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: false },
  };
  assert.throws(() => assertAction(merge), /schema validation failed/);
  assert.doesNotThrow(() => assertAction({
    ...merge,
    observed: { ...merge.observed, evidenceComplete: true },
  }));
});

test('missing island blocks the human end guard', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'issue-ontology-'));
  const script = path.join(root, 'skills/issue-end/scripts/issue-end.mjs');
  const result = spawnSync(process.execPath, [script, 'ontology-guard', '--issue', '261'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ISSUE_ONTOLOGY_ROOT: empty },
  });
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /ONTOLOGY_VALID=1/);
  assert.match(result.stderr, /온톨로지 검증기를 쓸 수 없어 막았습니다/);
});

test('end guard accepts comment-only evidence like merge and rejects a lone before capture', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'end-guard-'));
  const bin = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const sh = (cmd) => execFileSync('git', cmd, { cwd: repo, stdio: 'ignore' });
  sh(['init', '-q', '-b', 'main']);
  sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  sh(['switch', '-q', '-c', 'docs/999-only-docs']);
  const evidence = path.join(repo, '.issue', '999', 'evidence');
  mkdirSync(evidence, { recursive: true });
  writeFileSync(path.join(evidence, 'comment.md'), '## 작업 요약\n');

  const guard = () => spawnSync(process.execPath, [path.join(root, 'skills/issue-end/scripts/issue-end.mjs'), 'ontology-guard'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
  });
  const docsOnly = guard();
  assert.equal(docsOnly.status, 0, docsOnly.stderr);
  assert.match(docsOnly.stdout, /ONTOLOGY_VALID=1/);

  mkdirSync(path.join(evidence, 'before'));
  writeFileSync(path.join(evidence, 'before', 'state.txt'), 'before\n');
  assert.equal(guard().status, 2);
});

function pluginCacheCopy() {
  const plugin = mkdtempSync(path.join(tmpdir(), 'samsara-plugin-cache-'));
  const tracked = execFileSync('git', ['ls-files', '--', 'skills', 'tools'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  for (const rel of tracked) {
    mkdirSync(path.dirname(path.join(plugin, rel)), { recursive: true });
    cpSync(path.join(root, rel), path.join(plugin, rel));
  }
  return plugin;
}

function gateFrom(plugin, skill, document, env = {}) {
  const adapter = path.join(plugin, 'skills', skill, 'scripts', 'issue-ontology.mjs');
  const runner = 'const { gateAction } = await import(process.argv[1]);'
    + 'console.log(JSON.stringify(gateAction(JSON.parse(process.argv[2]))));';
  const { ISSUE_ONTOLOGY_ROOT, ...inherited } = process.env;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner, adapter, JSON.stringify(document)], {
    cwd: mkdtempSync(path.join(tmpdir(), 'user-repo-')),
    encoding: 'utf8',
    env: { ...inherited, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('start and merge guards validate inside a plugin cache copy without ajv', () => {
  const plugin = pluginCacheCopy();
  assert.throws(() => createRequire(path.join(plugin, 'tools/issue-ontology/validate.mjs')).resolve('ajv'));

  const start = { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: false };
  const merge = { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: true };
  assert.equal(gateFrom(plugin, 'issue-start', { action: 'start', observed: start }).ok, true);
  assert.equal(gateFrom(plugin, 'issue-start', { action: 'start', observed: { ...start, trackerStateOpen: false } }).ok, false);
  assert.equal(gateFrom(plugin, 'issue-start', { action: 'start', observed: { ...start, readyChecked: true, ready: false } }).ok, false);
  assert.equal(gateFrom(plugin, 'issue-merge', { action: 'merge', observed: merge }).ok, true);
  assert.equal(gateFrom(plugin, 'issue-merge', { action: 'merge', observed: { ...merge, evidenceComplete: false } }).ok, false);
});

test('start and merge guards fail closed when the validator cannot be used', () => {
  const plugin = pluginCacheCopy();
  const start = { action: 'start', observed: { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: false } };
  const merge = { action: 'merge', observed: { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: true } };
  const empty = { ISSUE_ONTOLOGY_ROOT: mkdtempSync(path.join(tmpdir(), 'issue-ontology-')) };
  assert.equal(gateFrom(plugin, 'issue-start', start, empty).ok, false);
  assert.equal(gateFrom(plugin, 'issue-merge', merge, empty).ok, false);
  assert.equal(gateFrom(plugin, 'issue-create', { action: 'create', observed: { gitRepo: true, trackerAuth: true } }, empty).ok, false);

  const schema = path.join(plugin, 'tools/issue-ontology/schemas/actions/start.schema.json');
  writeFileSync(schema, JSON.stringify({ ...JSON.parse(readFileSync(schema, 'utf8')), minProperties: 1 }));
  const unknownKeyword = gateFrom(plugin, 'issue-start', start);
  assert.equal(unknownKeyword.ok, false);
  assert.match(unknownKeyword.error, /minProperties/);
});

test('sibling skills resolve from the plugin root without hidden install directories', () => {
  const script = resolveSkillScript('', 'issue-end', 'issue-end.mjs', { root });
  assert.equal(script, path.join(root, 'skills/issue-end/scripts/issue-end.mjs'));
});

test('start ready is unchecked when the body has no predecessors', () => {
  const tracker = { issueView: () => { throw new Error('조회하면 안 된다'); } };
  assert.deepEqual(readyFact({ body: '## 선행 이슈\n\n없음\n' }, tracker), { readyChecked: false });
  assert.deepEqual(readyFact({ body: '' }, tracker), { readyChecked: false });
});

test('start ready follows predecessor issues read from the tracker', () => {
  const body = '## 배경\n\n- #9 참고\n\n## 선행 이슈\n\n- [x] [#12](https://github.com/o/r/issues/12) 앞 작업\n- [ ] #15\n- #12\n- [ ] [#<번호>](<이슈 URL>) <제목>\n\n## 후행 이슈\n\n- #20\n';
  assert.deepEqual(predecessorNumbers(body), [12, 15]);
  const states = {
    12: { state: 'CLOSED', labels: [] },
    15: { state: 'OPEN', labels: [{ name: 'status:close' }] },
  };
  const done = { issueView: (n) => states[n] ?? null };
  assert.deepEqual(readyFact({ body }, done), { readyChecked: true, ready: true });

  const open = { issueView: (n) => (n === 15 ? { state: 'OPEN', labels: [{ name: 'status:review' }] } : states[n]) };
  assert.deepEqual(readyFact({ body }, open), { readyChecked: true, ready: false });

  const broken = { issueView: (n) => (n === 15 ? null : states[n]) };
  assert.deepEqual(readyFact({ body }, broken), { readyChecked: false });
});

test('start ready does not treat a predecessor PR number as done, merged or closed without merge (#281)', () => {
  const body = '## 선행 이슈\n\n- [ ] #12\n- [ ] #58\n';
  const issue12 = { state: 'CLOSED', labels: [], url: 'https://github.com/o/r/issues/12' };
  for (const state of ['CLOSED', 'MERGED']) {
    const tracker = { issueView: (n) => (n === 12 ? issue12 : { state, labels: [], url: 'https://github.com/o/r/pull/58' }) };
    assert.deepEqual(readyFact({ body }, tracker), { readyChecked: true, ready: false }, state);
  }
});
