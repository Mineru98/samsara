import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalJsonBytes } from './issue-phase-contract.mjs';

/*
 * T56. issue-end 가 PR 을 만드는 흐름을 오케스트레이터처럼 돌린다.
 * context 가 본 PR 로 phase issue-end.pr 입력을 만들고, phase 가 제안한 pr-create 만 가짜 gh 로 실행한다.
 * gh 는 상태 파일을 읽고 쓰는 가짜이고 호출을 모두 기록한다. git 은 실제 임시 저장소다.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'issue-end.mjs');

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const file = process.env.GH_STATE;
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(argv) + '\\n');
const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
const pick = (o) => { const f = flag('--json'); return f ? Object.fromEntries(f.split(',').map((k) => [k, o[k] ?? null])) : o; };
const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
switch (argv.slice(0, 2).join(' ')) {
  case 'auth status':
    if (flag('--json') === 'hosts') out(s.knownHosts ?? ['github.com']);
    else process.stderr.write('Logged in\\n');
    break;
  case 'issue view': out(pick({ number: 7, state: 'OPEN', title: 't', url: 'https://github.com/o/r/issues/7', body: '', labels: [] })); break;
  case 'repo view':
    if (s.repoViewFailed) process.exit(1);
    out(pick({ url: 'https://github.com/o/r', nameWithOwner: 'o/r', isPrivate: false })); break;
  case 'api --hostname': {
    if (s.pullsFailed || flag('--hostname') !== (s.host ?? 'github.com') || !argv.includes('repos/o/r/pulls') || flag('-X') !== 'GET') process.exit(1);
    const matches = s.prs.filter((p) => argv.includes('state=open') && p.state === 'OPEN' && argv.includes('head=o:' + p.headRefName));
    const rows = (s.unfiltered ? s.prs : matches).map((p) => ({ number: p.number, state: p.state.toLowerCase(), html_url: p.url,
      base: { ref: p.baseRefName, repo: { full_name: p.baseRepo } }, head: { ref: p.headRefName, repo: { full_name: p.headRepo }, sha: p.headRefOid }, draft: p.isDraft }));
    const pages = s.splitPages && rows.length ? rows.map((row) => [row]) : [rows];
    if (argv.includes('--paginate') && argv.includes('--slurp')) out(pages);
    else out(pages[0]);
    break;
  }
  case 'pr list': {
    const state = (flag('--state') ?? 'open').toUpperCase();
    out((s.unfiltered ? s.prs : s.prs.filter((p) => p.headRefName === flag('--head') && (state === 'ALL' || p.state === state)))
      .sort((a, b) => b.number - a.number).map(pick));
    break;
  }
  case 'pr create': {
    const number = Math.max(100, ...s.prs.map((p) => p.number)) + 1;
    const pr = { number, state: 'OPEN', url: 'https://github.com/o/r/pull/' + number, isDraft: false,
      mergeable: 'MERGEABLE', baseRefName: flag('--base'), baseRepo: 'o/r', headRepo: 'o/r', headRefName: flag('--head'), headRefOid: s.head };
    if (!s.createInvisible) { s.prs.push(pr); fs.writeFileSync(file, JSON.stringify(s)); }
    out(pr.url);
    break;
  }
  default: process.stderr.write('unstubbed ' + argv.join(' ')); process.exit(1);
}
`;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function world(t, prs = [], initArgs = []) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-end-phase-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  const bin = path.join(tmp, 'bin');
  const home = path.join(tmp, 'home');
  for (const d of [repo, bin, home]) mkdirSync(d);
  git(repo, 'init', ...initArgs, '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'fix/7-pr-once');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '## 작업 요약\n\n테스트\n');
  git(repo, 'add', '-f', '.');
  git(repo, 'commit', '-q', '-m', 'work');
  const head = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const stateFile = path.join(tmp, 'gh.json');
  const log = path.join(tmp, 'gh.log');
  writeFileSync(log, '');
  const state = { head, createInvisible: false, prs: prs.map((p) => ({ baseRepo: 'o/r', headRepo: 'o/r', baseRefName: 'main', headRefName: 'fix/7-pr-once', headRefOid: head, isDraft: false, mergeable: 'MERGEABLE', url: `https://github.com/o/r/pull/${p.number}`, ...p })) };
  const save = () => writeFileSync(stateFile, JSON.stringify(state));
  save();
  const { GH_REPO, GH_HOST, ...inherited } = process.env;
  const env = { ...inherited, HOME: home, PATH: `${bin}:${process.env.PATH}`, GH_STATE: stateFile, GH_LOG: log,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' };
  const end = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: repo, env, encoding: 'utf8' });
  let attempt = 0;
  return {
    repo, head, state, save, env,
    recover: () => end('pr-recover', '--repo', 'github.com/o/r', '--base', 'main', '--head', 'fix/7-pr-once'),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    context() {
      const r = end('context');
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    },
    phase(input, phaseId = 'issue-end.pr') {
      attempt += 1;
      const file = path.join(tmp, `request-${attempt}.json`);
      writeFileSync(file, canonicalJsonBytes({
        apiVersion: 'issue-phase/v1', contractId: 'issue-end-phase-api-v1', phaseId,
        checkpoint: { id: 'pr', owner: 'issue-end', attempt }, input,
      }));
      return end('phase', '--request', file);
    },
    phasePr(input) {
      const r = this.phase(input);
      assert.ok([0, 3].includes(r.status), r.stderr || r.stdout);
      return JSON.parse(r.stdout);
    },
    /** gh pr create 는 phase 가 승인 필요한 pr-create 를 제안했을 때만, 오케스트레이터가 승인받은 뒤 실행한다. */
    createPr: () => execFileSync('gh', ['pr', 'create', '--head', 'fix/7-pr-once', '--base', 'main', '--title', 't', '--body', 'b'], { cwd: repo, env, encoding: 'utf8' }),
  };
}

/** context 가 본 PR 로 phase 입력을 만든다. 브랜치는 push 됐고 리뷰 승인은 끝난 상태다. */
function prInput(w, ctx, patch = {}) {
  const openPr = ctx.openPr && { headSha: ctx.openPr.headRefOid, number: ctx.openPr.number, url: ctx.openPr.url };
  return {
    branchPushed: true, expectedHeadSha: w.head, headSha: w.head, openPr, openPrError: ctx.openPrError,
    prCreateApproved: false, reviewApproved: true, statusReview: false, ...patch,
  };
}

const prCreates = (w) => w.calls().filter((a) => a[0] === 'pr' && a[1] === 'create').length;

for (const [label, candidates] of [
  ['closed', [{ state: 'CLOSED' }]],
  ['wrong base', [{ baseRefName: 'release' }]],
  ['multiple pages', [{}, { baseRefName: 'release' }]],
  ['wrong base repository', [{ baseRepo: 'another/r' }]],
  ['fork with same branch', [{ headRepo: 'another/r' }]],
  ['wrong head', [{ headRefName: 'fix/other' }]],
]) {
  test(`#504 PR reuse rejects ${label}`, (t) => {
    const w = world(t, candidates.map((p, i) => ({ number: 41 + i, state: 'OPEN', ...p })));
    w.state.unfiltered = true;
    w.state.splitPages = true;
    w.save();
    const ctx = w.context();
    assert.equal(ctx.openPr?.number ?? null, null, 'must not adopt any returned PR');
    assert.ok(ctx.openPrError, 'a conflicting candidate is not an empty lookup');
    assertLookupHeld(w, ctx);
    const recovery = w.recover();
    assert.equal(recovery.status, 3, recovery.stderr);
    assert.equal(recovery.stdout, '');
    assert.ok(w.calls().filter(([cmd]) => cmd === 'api').every((args) => args.includes('GET')));
    assert.equal(prCreates(w), 0);
  });
}

function assertHeld(result, data) {
  assert.equal(result.status, 3, result.stderr);
  const envelope = JSON.parse(result.stdout);
  assert.deepEqual(envelope.handback, { disposition: 'held', resume: 'same', retry: 'reconcile' });
  assert.deepEqual(envelope.data, data);
  assert.equal(envelope.proposedEffect, null);
}

function assertLookupHeld(w, ctx, patch) {
  assertHeld(w.phase(prInput(w, ctx, patch)), { reason: 'pr-lookup-unconfirmed', openPrError: ctx.openPrError });
}

function assertNoRemoteWrites(w) {
  const unexpected = w.calls().filter((argv) => {
    if (argv[0] === 'api') return argv[argv.indexOf('-X') + 1] !== 'GET';
    return !['auth status', 'repo view', 'issue view', 'pr list'].includes(argv.slice(0, 2).join(' '));
  });
  assert.deepEqual(unexpected, []);
}

test('#504 auto PR holds a failed pulls GET before or after approval', (t) => {
  const w = world(t);
  w.state.pullsFailed = true;
  w.save();
  const ctx = w.context();
  assert.ok(w.calls().some((argv) => argv.includes('repos/o/r/pulls') && argv.includes('GET')));
  assert.ok(ctx.openPrError);
  const contextPhase = w.phase({ branch: ctx.branch, dirty: false, expectedHeadSha: w.head, headSha: w.head,
    isLinkedWorktree: true, issue: Number(ctx.issue), openPr: ctx.openPr, openPrError: ctx.openPrError }, 'issue-end.context');
  assert.equal(contextPhase.status, 0, contextPhase.stderr);
  const observed = JSON.parse(contextPhase.stdout).data;
  assert.equal(observed.openPrError, ctx.openPrError);
  for (const prCreateApproved of [false, true]) assertLookupHeld(w, observed, { prCreateApproved });
  assertNoRemoteWrites(w);
});

for (const [phaseId, fields] of [
  ['issue-end.context', { branch: 'fix/7-pr-once', dirty: false, isLinkedWorktree: true, issue: 7 }],
  ['issue-end.pr', { branchPushed: true, prCreateApproved: false, reviewApproved: true, statusReview: true }],
]) {
  test(`#504 ${phaseId} holds legacy v1 input missing openPrError`, (t) => {
    const w = world(t);
    for (const openPr of [null, { headSha: w.head, number: 41, url: 'https://github.com/o/r/pull/41' }]) {
      const input = { ...fields, expectedHeadSha: w.head, headSha: w.head, openPr };
      assertHeld(w.phase(input, phaseId), { reason: 'pr-lookup-input-missing', missingField: 'openPrError' });
    }
    assertNoRemoteWrites(w);
  });

  test(`#504 ${phaseId} rejects malformed v1 lookup input`, (t) => {
    const w = world(t);
    for (const lookup of [
      { openPrError: null }, { openPr: null, typo: true },
      { openPr: null, openPrError: '' }, { openPr: null, openPrError: false },
    ]) {
      const result = w.phase({ ...fields, expectedHeadSha: w.head, headSha: w.head, ...lookup }, phaseId);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /PHASE_REQUEST_INVALID/);
    }
  });
}

for (const [label, origin, host, env] of [
  ['HTTPS', 'https://github.com/o/r.git', 'github.com'],
  ['HTTPS with GH_REPO=o/r', 'https://github.com/o/r.git', 'github.com', { GH_REPO: 'o/r' }],
  ['SSH enterprise', 'git@code.example.test:o/r.git', 'code.example.test'],
  ['SSH enterprise with GH_REPO=o/r', 'git@code.example.test:o/r.git', 'code.example.test', { GH_HOST: 'code.example.test', GH_REPO: 'o/r' }],
]) {
  test(`#504 auto PR reuses an open PR from the ${label} origin when repo view fails`, (t) => {
    const w = world(t, [{ number: 41, state: 'OPEN', url: `https://${host}/o/r/pull/41` }]);
    git(w.repo, 'remote', 'add', 'origin', origin);
    Object.assign(w.env, env);
    Object.assign(w.state, { repoViewFailed: true, host, knownHosts: [host] });
    w.save();
    const ctx = w.context();
    assert.equal(ctx.prRepo, `${host}/o/r`);
    assert.equal(ctx.openPrError, null);
    assert.ok(w.calls().some((argv) => argv.includes('repos/o/r/pulls') && argv.includes('GET') && argv.includes(host)));
    assert.equal(w.phasePr(prInput(w, ctx, { statusReview: true })).data.adoptedPr.number, 41);
    w.state.prs = [];
    w.save();
    assert.equal(w.phasePr(prInput(w, w.context())).proposedEffect.type, 'pr-create');
    assert.equal(prCreates(w), 0);
  });
}

for (const [label, configure] of [
  ['local path', (w) => git(w.repo, 'remote', 'set-url', 'origin', '/local/o/r.git')],
  ['unknown host', (w) => git(w.repo, 'remote', 'set-url', 'origin', 'https://unknown.example.test/o/r.git')],
  ['ambiguous remotes', (w) => git(w.repo, 'remote', 'add', 'upstream', 'https://github.com/other/r.git')],
  ['different GH_REPO', (w) => { w.env.GH_REPO = 'github.com/other/r'; }],
  ['GH_REPO=other/r', (w) => { w.env.GH_REPO = 'other/r'; }],
  ['GH_REPO=o/r on an enterprise origin without GH_HOST', (w) => {
    git(w.repo, 'remote', 'set-url', 'origin', 'https://code.example.test/o/r.git');
    w.state.knownHosts = ['code.example.test'];
    w.env.GH_REPO = 'o/r';
  }],
  ['different push URL', (w) => git(w.repo, 'remote', 'set-url', '--push', 'origin', 'git@github.com:other/r.git')],
]) {
  test(`#504 auto PR holds without a pulls GET for ${label} when repo view fails`, (t) => {
    const w = world(t);
    git(w.repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    configure(w);
    w.state.repoViewFailed = true;
    w.save();
    const ctx = w.context();
    assert.equal(ctx.prRepo, null);
    assert.ok(ctx.openPrError);
    assertLookupHeld(w, ctx);
    assert.ok(!w.calls().some((argv) => argv.some((arg) => arg.endsWith('/pulls'))));
  });
}

test('SHA-256 저장소의 열린 PR 을 64자리 head 그대로 채택한다', (t) => {
  const w = world(t, [{ number: 41, state: 'OPEN' }], ['--object-format=sha256']);
  assert.equal(w.head.length, 64);
  const done = w.phasePr(prInput(w, w.context(), { statusReview: true }));
  assert.equal(done.handback.disposition, 'complete');
  assert.equal(done.data.adoptedPr.headSha, w.head);
});

test('T56 열린 PR 이 있으면 pr-create 를 제안하지 않고 그 PR 을 채택한다', (t) => {
  const w = world(t, [{ number: 41, state: 'OPEN' }]);
  const ctx = w.context();
  assert.equal(ctx.openPr?.number, 41);
  assert.equal(ctx.openPrError, null);
  const recovery = w.recover();
  assert.equal(recovery.status, 0, recovery.stderr);
  assert.equal(recovery.stdout.trim(), ctx.openPr.url);

  const held = w.phasePr(prInput(w, ctx));
  assert.equal(held.handback.disposition, 'held');
  assert.equal(held.data.reason, 'status-review-required');
  assert.equal(held.proposedEffect.type, 'status-review');
  assert.deepEqual(held.data.pr, { headSha: w.head, number: 41, url: 'https://github.com/o/r/pull/41' });

  const done = w.phasePr(prInput(w, ctx, { statusReview: true }));
  assert.equal(done.handback.disposition, 'complete');
  assert.equal(done.data.adoptedPr.number, 41);
  assert.equal(prCreates(w), 0, 'gh pr create 를 한 번도 부르지 않는다');
});

test('T56 승인 뒤 만든 PR 은 재실행에서 채택되고 두 번째 pr-create 가 나오지 않는다', (t) => {
  const w = world(t);
  const proposed = w.phasePr(prInput(w, w.context()));
  assert.equal(proposed.data.reason, 'pr-create-approval-required');
  assert.equal(proposed.proposedEffect.type, 'pr-create');
  assert.equal(proposed.proposedEffect.classification, 'approval-required');

  w.createPr();
  const rerun = w.phasePr(prInput(w, w.context(), { prCreateApproved: true }));
  assert.equal(rerun.data.reason, 'status-review-required');
  assert.equal(rerun.data.pr.number, 101);
  assert.notEqual(rerun.proposedEffect?.type, 'pr-create');
  assert.equal(prCreates(w), 1);
});

test('T56 생성 승인 뒤 PR 이 보이지 않으면 다시 만들자고 하지 않고 pr-outcome-uncertain 으로 멈춘다', (t) => {
  const w = world(t);
  w.state.createInvisible = true;
  w.save();
  w.phasePr(prInput(w, w.context()));
  w.createPr();
  const recovery = w.recover();
  assert.equal(recovery.status, 3, recovery.stderr);
  assert.equal(recovery.stdout, '');

  for (let i = 0; i < 2; i += 1) {
    const ctx = w.context();
    assert.equal(ctx.openPr, null);
    const held = w.phasePr(prInput(w, ctx, { prCreateApproved: true }));
    assert.equal(held.handback.disposition, 'held');
    assert.equal(held.data.reason, 'pr-outcome-uncertain');
    assert.equal(held.proposedEffect, null, '재실행해도 pr-create 를 다시 제안하지 않는다');
  }
  assert.equal(prCreates(w), 1);
});

test('T56 닫히거나 merge 된 PR 만 있는 브랜치는 열린 PR 로 보지 않는다', (t) => {
  const w = world(t, [{ number: 40, state: 'OPEN', headRefName: 'fix/other' }, { number: 41, state: 'CLOSED' }, { number: 39, state: 'MERGED' }]);
  const ctx = w.context();
  assert.equal(ctx.openPr, null, '닫힌 PR 을 채택하면 리뷰가 닫힌 PR 로 넘어간다');
  const held = w.phasePr(prInput(w, ctx));
  assert.equal(held.data.reason, 'pr-create-approval-required');
});

test('T56 같은 브랜치에 닫힌 PR 이 더 최근이어도 열린 PR 을 찾아 채택한다', (t) => {
  const w = world(t, [{ number: 41, state: 'OPEN' }, { number: 42, state: 'CLOSED' }]);
  const ctx = w.context();
  assert.equal(ctx.openPr?.number, 41);
  assert.equal(w.phasePr(prInput(w, ctx)).data.pr.number, 41);
});
