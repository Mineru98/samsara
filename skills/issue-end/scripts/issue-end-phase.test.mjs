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
  case 'auth status': process.stderr.write('Logged in to github.com\\n'); break;
  case 'issue view': out(pick({ number: 7, state: 'OPEN', title: 't', url: 'https://github.com/o/r/issues/7', body: '', labels: [] })); break;
  case 'pr list': {
    const state = (flag('--state') ?? 'open').toUpperCase();
    out(s.prs.filter((p) => p.headRefName === flag('--head') && (state === 'ALL' || p.state === state))
      .sort((a, b) => b.number - a.number).map(pick));
    break;
  }
  case 'pr create': {
    const number = Math.max(100, ...s.prs.map((p) => p.number)) + 1;
    const pr = { number, state: 'OPEN', url: 'https://github.com/o/r/pull/' + number, isDraft: false,
      mergeable: 'MERGEABLE', headRefName: flag('--head'), headRefOid: s.head };
    if (!s.createInvisible) { s.prs.push(pr); fs.writeFileSync(file, JSON.stringify(s)); }
    out(pr.url);
    break;
  }
  default: process.stderr.write('unstubbed ' + argv.join(' ')); process.exit(1);
}
`;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function world(t, prs = []) {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'issue-end-phase-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  const bin = path.join(tmp, 'bin');
  const home = path.join(tmp, 'home');
  for (const d of [repo, bin, home]) mkdirSync(d);
  git(repo, 'init', '-q', '-b', 'main');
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
  const state = { head, createInvisible: false, prs: prs.map((p) => ({ headRefName: 'fix/7-pr-once', headRefOid: head, isDraft: false, mergeable: 'MERGEABLE', url: `https://github.com/o/r/pull/${p.number}`, ...p })) };
  const save = () => writeFileSync(stateFile, JSON.stringify(state));
  save();
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GH_STATE: stateFile, GH_LOG: log };
  const end = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: repo, env, encoding: 'utf8' });
  let attempt = 0;
  return {
    repo, head, state, save,
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    context() {
      const r = end('context');
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    },
    phasePr(input) {
      attempt += 1;
      const file = path.join(tmp, `request-${attempt}.json`);
      writeFileSync(file, canonicalJsonBytes({
        apiVersion: 'issue-phase/v1', contractId: 'issue-end-phase-api-v1', phaseId: 'issue-end.pr',
        checkpoint: { id: 'pr', owner: 'issue-end', attempt }, input,
      }));
      const r = end('phase', '--request', file);
      assert.ok([0, 3].includes(r.status), r.stderr);
      return JSON.parse(r.stdout);
    },
    /** gh pr create 는 phase 가 승인 필요한 pr-create 를 제안했을 때만, 오케스트레이터가 승인받은 뒤 실행한다. */
    createPr: () => execFileSync('gh', ['pr', 'create', '--head', 'fix/7-pr-once', '--base', 'main', '--title', 't', '--body', 'b'], { cwd: repo, env, encoding: 'utf8' }),
  };
}

/** context 가 본 PR 로 phase 입력을 만든다. 브랜치는 push 됐고 리뷰 승인은 끝난 상태다. */
function prInput(w, ctx, patch = {}) {
  const openPr = ctx.openPr && { headSha: w.head, number: ctx.openPr.number, url: ctx.openPr.url };
  return {
    branchPushed: true, expectedHeadSha: w.head, headSha: w.head, openPr,
    prCreateApproved: false, reviewApproved: true, statusReview: false, ...patch,
  };
}

const prCreates = (w) => w.calls().filter((a) => a[0] === 'pr' && a[1] === 'create').length;

test('T56 열린 PR 이 있으면 pr-create 를 제안하지 않고 그 PR 을 채택한다', (t) => {
  const w = world(t, [{ number: 41, state: 'OPEN' }]);
  const ctx = w.context();
  assert.equal(ctx.openPr?.number, 41);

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
