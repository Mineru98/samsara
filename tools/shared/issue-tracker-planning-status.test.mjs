import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTracker, setTrackerStatus } from './issue-tracker.mjs';

// #623. 진행 상태 라벨을 옮기면 GitHub 이슈 상태도 맞춘다. 가짜 gh 는 이슈 5 하나를 $HOME/issue.json 에 두고,
// GitHub 처럼 열린 이슈용 상태를 쓰면 이슈를 다시 연다.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const file = process.env.HOME + '/issue.json';
const issue = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(issue));
const out = (value) => { console.log(JSON.stringify(value)); process.exit(0); };
const die = (text) => { console.error(text); process.exit(1); };
const valueOf = (flag) => args[args.indexOf(flag) + 1];
if (args[0] === 'issue' && args[1] === 'view') out({ number: 5, title: 't', state: issue.state.toUpperCase(), body: '', labels: issue.labels, url: 'https://github.com/o/n/issues/5' });
if (args[0] === 'issue' && args[1] === 'edit') {
  if (args.includes('--remove-label')) issue.labels = issue.labels.filter((l) => l.name !== valueOf('--remove-label'));
  if (args.includes('--add-label')) issue.labels.push({ name: valueOf('--add-label') });
  save();
  process.exit(0);
}
if (args[0] !== 'api') process.exit(0);
fs.appendFileSync(process.env.HOME + '/api', args.join(' ') + '\\n');
if (args[1] === 'repos/o/n') out({ full_name: 'o/n' });
if (args[1] === 'repos/o/n/planning-statuses') {
  if (process.env.LIST_ERR) die(process.env.LIST_ERR);
  out(JSON.parse(process.env.STATUSES));
}
if (args[1] === 'repos/o/n/issues/5') out({ number: 5, ...issue });
if (args.slice(1, 4).join(' ') === '-X PATCH repos/o/n/issues/5') {
  if (process.env.PATCH_ERR) die(process.env.PATCH_ERR);
  if (!process.env.PATCH_IGNORED) {
    issue.status = { name: args[5].replace(/^status=/, '') };
    issue.state = 'open';
    save();
  }
  out({ number: 5, ...issue });
}
die('gh: Not Found (HTTP 404)');
`;

const STATUSES = [
  ['Backlog', 'backlog'], ['Todo', 'planned'], ['In progress', 'started'], ['In review', 'started'], ['Done', 'completed'],
].map(([name, category], id) => ({ id, name, category }));

function setup(t, { state = 'open', label = 'status:open', status = { name: 'Backlog' }, env = {} } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tracker-planning-'));
  writeFileSync(path.join(dir, 'gh'), FAKE_GH);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const file = path.join(dir, 'issue.json');
  writeFileSync(file, JSON.stringify({ state, status, labels: [{ name: label }] }));
  const next = {
    PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, STATUSES: JSON.stringify(STATUSES),
    LIST_ERR: '', PATCH_ERR: '', PATCH_IGNORED: '', ...env,
  };
  const saved = Object.fromEntries(Object.keys(next).map((k) => [k, process.env[k]]));
  Object.assign(process.env, next);
  const warnings = [];
  t.mock.method(console, 'error', (line) => warnings.push(line));
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });
  const api = path.join(dir, 'api');
  return {
    warnings,
    move: (to, opts) => setTrackerStatus(createTracker(dir, { settings: {}, repo: 'o/n' }), 5, to, { quiet: true, ...opts }),
    issue: () => {
      const { state: now, status: planning, labels } = JSON.parse(readFileSync(file, 'utf8'));
      return [now, planning?.name ?? null, ...labels.map((l) => l.name)];
    },
    calls: () => (existsSync(api) ? readFileSync(api, 'utf8').trim().split('\n') : []),
  };
}

test('plan → in-process → review 로 옮기면 상태가 Todo → In progress → In review 로 바뀌고, close 는 상태를 바꾸지 않는다', (t) => {
  const { move, issue, calls, warnings } = setup(t);
  for (const [to, name] of [['plan', 'Todo'], ['in-process', 'In progress'], ['review', 'In review']]) {
    assert.equal(move(to).ok, true);
    assert.deepEqual(issue(), ['open', name, `status:${to}`]);
  }
  const before = calls().length;
  assert.equal(move('close').ok, true);
  assert.deepEqual(issue(), ['open', 'In review', 'status:close']);
  assert.equal(calls().length, before);
  assert.deepEqual(warnings, []);
});

test('라벨이 이미 맞아도 상태가 다르거나 없으면 맞추고, 상태까지 맞으면 쓰지 않는다', (t) => {
  const { move, issue, calls } = setup(t, { label: 'status:in-process', status: null });
  const patches = () => calls().filter((c) => c.includes('PATCH')).length;
  assert.deepEqual(move('in-process'), { ok: true, changed: false, status: 'status:in-process', previous: 'status:in-process' });
  assert.deepEqual(issue(), ['open', 'In progress', 'status:in-process']);
  move('in-process');
  assert.equal(patches(), 1);
});

test('상태 이름이 달라도 목록의 category 로 고른다', (t) => {
  const { move, issue } = setup(t, { env: { STATUSES: JSON.stringify([
    { name: 'Up next', category: 'planned' }, { name: 'Code review', category: 'started' }, { name: 'Doing', category: 'started' },
  ]) } });
  const names = ['plan', 'in-process', 'review'].map((to) => { move(to); return issue()[1]; });
  assert.deepEqual(names, ['Up next', 'Doing', 'Code review']);
});

test('닫힌 이슈는 상태를 쓰지 않아 다시 열리지 않는다', (t) => {
  const { move, issue, warnings } = setup(t, { state: 'closed', label: 'status:close', status: { name: 'Done' } });
  assert.equal(move('in-process').ok, true);
  assert.deepEqual(issue(), ['closed', 'Done', 'status:in-process']);
  assert.deepEqual(warnings, []);
});

test('dry-run 은 라벨도 상태도 바꾸지 않는다', (t) => {
  for (const label of ['status:open', 'status:plan']) {
    const { move, issue, calls } = setup(t, { label });
    assert.equal(move('plan', { dryRun: true }).ok, true);
    assert.deepEqual(issue(), ['open', 'Backlog', label]);
    assert.deepEqual(calls(), []);
  }
});

for (const [scenario, env, cause] of [
  ['상태 기능이 없는 서버', { LIST_ERR: 'gh: Not Found (HTTP 404)' }, /HTTP 404/],
  ['빈 상태 목록', { STATUSES: '[]' }, /planned/],
  ['권한 없음', { PATCH_ERR: 'gh: Must have triage access (HTTP 403)' }, /HTTP 403/],
  ['값을 무시한 200 응답', { PATCH_IGNORED: '1' }, /바뀌지 않음/],
]) {
  test(`${scenario}이면 라벨은 옮기고 경고만 남긴다`, (t) => {
    const { move, issue, warnings } = setup(t, { env });
    assert.deepEqual(move('plan'), { ok: true, changed: true, status: 'status:plan', previous: 'status:open' });
    assert.deepEqual(issue(), ['open', 'Backlog', 'status:plan']);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], cause);
  });
}
