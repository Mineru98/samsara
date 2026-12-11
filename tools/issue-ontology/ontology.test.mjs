import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertAction,
  validateActionDocument,
} from './validate.mjs';
import { evaluateGate } from '../../skills/issue-start/scripts/issue-relations.mjs';
import { gateAction } from '../../skills/issue-start/scripts/issue-ontology.mjs';
import { predecessorNumbers } from '../../skills/issue-start/scripts/issue-common.mjs';
import { resolveSkillScript } from '../../skills/issue-create/scripts/issue-common.mjs';
import { canonicalJsonBytes, PHASE_API_VERSION } from '../../skills/issue-end/scripts/issue-phase-contract.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const scratch = mkdtempSync(path.join(tmpdir(), 'issue-ontology-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
// 기계의 전역·시스템 git 설정(서명, hook)과 상속된 git 환경 변수가 결과를 바꾸지 않게 한다.
for (const key of Object.keys(process.env)) {
  if (/^GIT_(CONFIG_(PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)|DIR|WORK_TREE)$/.test(key)) delete process.env[key];
}
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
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
  const empty = mkdtempSync(path.join(scratch, 'issue-ontology-'));
  const script = path.join(root, 'skills/issue-end/scripts/issue-end.mjs');
  const result = spawnSync(process.execPath, [script, 'ontology-guard', '--issue', '261'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ISSUE_ONTOLOGY_ROOT: empty },
  });
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /ONTOLOGY_VALID=1/);
  assert.match(result.stderr, /온톨로지 검증기를 쓸 수 없어 막았다/);
});

const HEAD = 'a'.repeat(40);
const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "pr view") h=$(git rev-parse HEAD); b=$(git rev-parse main); st=OPEN; mc=null
    if [ -f .git/merged ]; then st=MERGED; mc="\\"$h\\""; fi
    printf '{"state":"%s","headRefName":"docs/999-only-docs","baseRefName":"main","headRefOid":"%s","baseRefOid":"%s","title":"PR","body":"","commits":[],"closingIssuesReferences":[],"mergeCommit":{"oid":%s}}\\n' "$st" "$h" "$b" "$mc" ;;
  "pr merge") touch .git/merged ;;
  "pr checks") printf '%s\\n' '[{"name":"ci","bucket":"pass"}]' ;;
esac
exit 0
`;

function evidenceRepo(files) {
  const tmp = mkdtempSync(path.join(scratch, 'evidence-repo-'));
  const repo = path.join(tmp, 'repo');
  const bin = path.join(tmp, 'bin');
  const home = path.join(tmp, 'home');
  for (const dir of [repo, bin, home]) mkdirSync(dir);
  writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
  const sh = (cmd) => execFileSync('git', cmd, { cwd: repo, stdio: 'ignore' });
  sh(['init', '-q', '-b', 'main']);
  sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  sh(['init', '-q', '--bare', path.join(tmp, 'origin.git')]);
  sh(['remote', 'add', 'origin', path.join(tmp, 'origin.git')]);
  sh(['push', '-q', 'origin', 'main']);
  sh(['switch', '-q', '-c', 'docs/999-only-docs']);
  const reviewedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const review = path.join('.issue', '999', 'evidence', 'review.json');
  mkdirSync(path.join(repo, path.dirname(review)), { recursive: true });
  writeFileSync(path.join(repo, review),
    JSON.stringify({ schemaVersion: 1, issue: 999, mode: 'delegate', status: 'reviewed', reviewedSha, findings: [] }));
  sh(['add', '-f', review]);
  sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'record review']);
  for (const rel of files) {
    const file = path.join(repo, '.issue', '999', 'evidence', rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'evidence\n');
  }
  const { ISSUE_ONTOLOGY_ROOT, ...inherited } = process.env;
  const env = { ...inherited, HOME: home, PATH: bin + path.delimiter + process.env.PATH };
  const run = (skill, args) => spawnSync(process.execPath, [path.join(root, 'skills', skill, 'scripts', `${skill}.mjs`), ...args], {
    cwd: repo,
    encoding: 'utf8',
    env,
  });
  return { repo, run };
}

function verdicts(ctx) {
  const { run } = ctx;
  const context = run('issue-end', ['context']);
  assert.equal(context.status, 0, context.stderr);
  const guard = run('issue-end', ['ontology-guard']);
  // #206: merge 는 승인 레코드가 있어야 실행되고, approve 는 base 와 head 를 실제로 합쳐 본다.
  // 증거 판정만 비교하도록 저장소의 실제 커밋으로 승인을 먼저 기록한다.
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ctx.repo, encoding: 'utf8' }).trim();
  const batch = path.join(ctx.repo, '..', 'batch.txt');
  writeFileSync(batch, `MERGE-BATCH pr=#42 head=${head} preflight=clean ci=success critic=proceed\n`);
  const approve = run('issue-merge', ['approve', '--operation', 'pr-merge', '--batch-file', batch]);
  assert.equal(approve.status, 0, approve.stdout + approve.stderr);
  const merge = run('issue-merge', ['merge', '--pr', '42', '--head', head]);
  if (merge.status !== 0) assert.match(merge.stderr, /merge 온톨로지 guard 실패/);
  return {
    context: JSON.parse(context.stdout).evidenceComplete,
    endGuard: guard.status === 0,
    mergeGuard: merge.status === 0,
  };
}

test('context, end guard and merge guard agree on evidence completeness', () => {
  const all = (value) => ({ context: value, endGuard: value, mergeGuard: value });
  assert.deepEqual(verdicts(evidenceRepo(['comment.md'])), all(true));
  assert.deepEqual(verdicts(evidenceRepo(['before/state.txt', 'after/state.txt', 'comment.md'])), all(true));
  assert.deepEqual(verdicts(evidenceRepo(['pr-comment.md'])), all(false));
  assert.deepEqual(verdicts(evidenceRepo(['before/state.txt', 'comment.md'])), all(false));
});

test('end guard rejects a lone before capture for its evidence, not tracker auth', () => {
  const docsOnly = evidenceRepo(['comment.md']).run('issue-end', ['ontology-guard']);
  assert.equal(docsOnly.status, 0, docsOnly.stderr);
  assert.match(docsOnly.stdout, /ONTOLOGY_VALID=1/);

  const lone = evidenceRepo(['before/state.txt', 'comment.md']).run('issue-end', ['ontology-guard']);
  assert.equal(lone.status, 2);
  assert.match(lone.stderr, /\/observed\/evidenceComplete/);
  assert.doesNotMatch(lone.stderr, /trackerAuth/);
  assert.match(lone.stderr, /증거가 아직 완성되지 않았다\.\n {2}다음 행동: /);
});

test('issue-end.pr phase runs the end guard before the PR handler', () => {
  const pr = (ctx) => {
    const request = path.join(ctx.repo, '..', 'request.json');
    writeFileSync(request, canonicalJsonBytes({
      apiVersion: PHASE_API_VERSION,
      contractId: 'issue-end-phase-api-v1',
      phaseId: 'issue-end.pr',
      checkpoint: { id: 'issue-end.pr', owner: 'issue-end', attempt: 1 },
      input: {
        branchPushed: true,
        expectedHeadSha: HEAD,
        headSha: HEAD,
        openPr: null,
        openPrError: null,
        prCreateApproved: false,
        reviewApproved: true,
        statusReview: false,
      },
    }));
    const result = ctx.run('issue-end', ['phase', '--request', request]);
    return { status: result.status, envelope: JSON.parse(result.stdout) };
  };

  const docsOnly = pr(evidenceRepo(['comment.md']));
  assert.equal(docsOnly.status, 3);
  assert.equal(docsOnly.envelope.data.reason, 'pr-create-approval-required');

  const lone = pr(evidenceRepo(['before/state.txt', 'comment.md']));
  assert.equal(lone.status, 2);
  assert.equal(lone.envelope.error.code, 'ONTOLOGY_GUARD');
  assert.match(lone.envelope.error.message, /\/observed\/evidenceComplete/);
});

function pluginCacheCopy() {
  const plugin = mkdtempSync(path.join(scratch, 'samsara-plugin-cache-'));
  const tracked = execFileSync('git', ['ls-files', '--', 'skills', 'tools'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((rel) => rel && existsSync(path.join(root, rel)));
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
    cwd: mkdtempSync(path.join(scratch, 'user-repo-')),
    encoding: 'utf8',
    env: { ...inherited, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('start and merge guards validate inside a plugin cache copy without ajv', () => {
  const plugin = pluginCacheCopy();
  // 사본 안의 ajv 가 조상 node_modules 의 ajv 보다 먼저 풀리므로, 어디서 돌리든 ajv 를 불러오면 실패한다.
  mkdirSync(path.join(plugin, 'node_modules/ajv'), { recursive: true });
  writeFileSync(path.join(plugin, 'node_modules/ajv/package.json'), '{"name":"ajv","main":"index.js"}');
  writeFileSync(path.join(plugin, 'node_modules/ajv/index.js'), "throw new Error('ajv must not be loaded');\n");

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
  const empty = { ISSUE_ONTOLOGY_ROOT: mkdtempSync(path.join(scratch, 'issue-ontology-')) };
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

test('a failed guard names the unmet fact and the next action in Korean, keeping the schema detail', () => {
  const start = { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: true, ready: false };
  const blocked = gateAction('start', start);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /^선행 이슈가 아직 끝나지 않았다\.\n {2}다음 행동: .*--allow-pending-predecessors/);
  assert.match(blocked.error, /검증 원문: start schema validation failed: \/observed\/ready/);

  const missing = gateAction('create', { gitRepo: true });
  assert.match(missing.error, /^트래커 인증이 없다\./);
});

/**
 * #471: start 의 ready 는 착수 게이트(evaluateGate)가 정한다. 이슈 #7 의 본문만 바꿔 가며 본문 선행 판정을 본다(관계는 비어 있다).
 * issues[n] 이 없으면 조회 실패, url 이 /pull/ 이면 이슈가 아닌 PR 번호다.
 */
const gateTracker = (body, issues) => ({
  issueLookup: (n) => {
    if (n === 7) return { issue: { number: 7, state: 'OPEN', labels: [], body, url: 'https://github.com/o/r/issues/7' } };
    const it = issues[n];
    if (!it) return { error: '조회 실패' };
    return /\/pull\//.test(it.url ?? '') ? { notIssue: true } : { issue: { number: n, ...it } };
  },
  issueRelations: (n) => ({ relations: {
    url: `https://github.com/o/r/issues/${n}`, parent: null,
    subIssues: { nodes: [], totalCount: 0 }, blockedBy: { nodes: [], totalCount: 0 }, blocking: { nodes: [], totalCount: 0 },
  } }),
});
const gateOf = (body, issues) => evaluateGate(gateTracker(body, issues), 7).gate;

test('start ready is ready without looking up predecessors when the body has none', () => {
  const throwing = new Proxy({}, { get: () => { throw new Error('조회하면 안 된다'); } });
  assert.equal(gateOf('## 선행 이슈\n\n없음\n', throwing), 'ready');
  assert.equal(gateOf('', throwing), 'ready');
});

test('start ready follows predecessor issues read from the tracker, and a failed lookup is unverified (#471)', () => {
  const body = '## 배경\n\n- #9 참고\n\n## 선행 이슈\n\n- [x] [#12](https://github.com/o/r/issues/12) 앞 작업\n- [ ] #15\n- #12\n- [ ] [#<번호>](<이슈 URL>) <제목>\n\n## 후행 이슈\n\n- #20\n';
  assert.deepEqual(predecessorNumbers(body), [12, 15]);
  const states = {
    12: { state: 'CLOSED', labels: [] },
    15: { state: 'OPEN', labels: [{ name: 'status:close' }] },
  };
  assert.equal(gateOf(body, states), 'ready');
  assert.equal(gateOf(body, { ...states, 15: { state: 'OPEN', labels: [{ name: 'status:review' }] } }), 'blocked');
  // 예전에는 조회 실패를 readyChecked:false 로 통과시켰다. 이제는 통과가 아니다.
  assert.equal(gateOf(body, { 12: states[12] }), 'unverified');
});

test('start ready does not treat a predecessor PR number as done, merged or closed without merge (#281)', () => {
  const body = '## 선행 이슈\n\n- [ ] #12\n- [ ] #58\n';
  const issue12 = { state: 'CLOSED', labels: [], url: 'https://github.com/o/r/issues/12' };
  for (const state of ['CLOSED', 'MERGED']) {
    assert.equal(gateOf(body, { 12: issue12, 58: { state, labels: [], url: 'https://github.com/o/r/pull/58' } }), 'blocked', state);
  }
});
