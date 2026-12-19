import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { predecessorNumbers, successorNumbers } from './issue-common.mjs';

const script = fileURLToPath(new URL('./issue-plan.mjs', import.meta.url));
// 테스트가 거의 다 spawnSync 라 이벤트 루프가 돌 틈이 없다. 그러면 결과 보고가 파일이 끝날 때까지 밀려 멈춘 것처럼 보인다(#596).
beforeEach(() => new Promise(resolve => setImmediate(resolve)));

test('등록 전 status는 다섯 항목을 미완료로 보고한다', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-plan-register-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 99\n');
  chmodSync(path.join(bin, 'gh'), 0o755);
  const plan = { version: 'version:1.2.3', milestones: [{ name: '기반', description: '기반 작업', order: 1 }], issues: [] };
  for (let n = 1; n <= 5; n++) {
    const key = `P0${n}`;
    const before = n === 1 ? '없음' : `- {{P0${n - 1}}}`;
    const after = n === 5 ? '없음' : `- {{P0${n + 1}}}`;
    plan.issues.push({ key, title: `[Plugin] 작업 ${n}`, type: 'enhancement', milestone: '기반', predecessors: n === 1 ? [] : [`{{P0${n - 1}}}`], body: `${key}.md` });
    writeFileSync(path.join(root, `${key}.md`), `## 설명\n\n작업을 구현한다.\n\n## 선행 이슈\n\n${before}\n\n## 후행 이슈\n\n${after}\n`);
  }
  const file = path.join(root, 'plan.json');
  writeFileSync(file, JSON.stringify(plan));
  const result = spawnSync(process.execPath, [script, 'status', file], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PLAN_COMPLETE=0/);
  for (const issue of plan.issues) assert.match(result.stdout, new RegExp(issue.key));
});

const fakeGh = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const stateFile = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const value = (flag) => args[args.indexOf(flag) + 1];
const values = (flag) => args.flatMap((arg, i) => arg === flag ? [args[i + 1]] : []);
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const json = (data) => process.stdout.write(JSON.stringify(data) + '\n');
const fail = (message) => { process.stderr.write(message + '\n'); process.exit(1); };
const sub = args.slice(0, 2).join(' ');
const lockFile = require('node:path').join(process.cwd(), '.git', 'samsara', 'locks', 'repository.lock');
const lockToken = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')).token : '';
const call = { args, repositoryLocked: !!lockToken && (process.env.SAMSARA_LOCK_OWNERS || '').split(',').includes(lockToken) };
if (args.includes('--body-file')) call.body = fs.readFileSync(value('--body-file'), 'utf8');
state.calls.push(call);
save();
if (sub === 'auth status') {
  if (state.authStatus) process.stderr.write(state.authStatus + '\n');
  process.exit(state.authExitCode || 0);
}
if (sub === 'repo view') return json({ nameWithOwner: 'fixture/example' });
if (sub === 'label list') {
  if (state.statusLookupError && args.includes('status:open') && (!state.concurrentStatusLabel || state.statusLabel)) fail(state.statusLookupError);
  if (state.failNextLabelList) { delete state.failNextLabelList; save(); fail('HTTP 503: label list unavailable'); }
  const labels = ['enhancement', ...(state.statusLabel ? [state.statusLabel] : []), ...(state.versionExists === false ? [] : ['version:1.2.3'])];
  if (state.removeStatusAfterLookup && args.includes('status:open')) {
    state.statusLabel = null; delete state.removeStatusAfterLookup; save();
  }
  return json(labels.map((name) => ({ name, description: '' })));
}
if (sub === 'label create') {
  if (args[2] === 'status:open') {
    if (state.denyStatus) fail('HTTP 403: status label creation denied');
    if (state.concurrentStatusLabel) { state.statusLabel = state.concurrentStatusLabel; save(); }
    if (state.statusLabel) fail('label already exists');
    state.statusLabel = args[2]; save();
  }
  if (args[2] === 'version:1.2.3' && state.denyVersion) fail('HTTP 403: version label creation denied');
  if (args[2] === 'version:1.2.3') { state.versionExists = true; save(); }
  process.exit(0);
}
if (sub === 'issue list') {
  const search = args.includes('--search') ? value('--search').replace(/^"|"$/g, '') : '';
  return json(state.issues.filter((issue) => !search || issue.title.includes(search) || (state.similar && search.includes('확장') && issue.title === '[Plugin] 기초')));
}
const node = (n) => { const it = state.issues.find((item) => item.number === n); return { number: n, state: it?.state ?? 'OPEN', url: it?.url }; };
const list = (numbers = []) => ({ nodes: numbers.map(node), totalCount: numbers.length });
if (sub === 'issue view') {
  if (state.removeAfterLastCheck?.ready) {
    const target = state.issues.find(issue => issue.number === state.removeAfterLastCheck.target);
    if (state.removeAfterLastCheck.failView) state.failViewNumber = target.number;
    else target.labels = target.labels.filter(label => label.name !== 'version:1.2.3');
    const { marker, killParent } = state.removeAfterLastCheck;
    delete state.removeAfterLastCheck; save();
    if (marker) fs.writeFileSync(marker, 'final check');
    if (killParent) process.kill(process.ppid, 'SIGKILL');
  }
  if (state.removeAfterLastCheck && Number(args[2]) === state.removeAfterLastCheck.trigger) {
    const ledger = JSON.parse(fs.readFileSync(state.removeAfterLastCheck.ledger, 'utf8'));
    if (Object.values(ledger.entries).every(entry => entry.versionLabelDone === true) && ledger.tracking?.versionLabelDone !== true) {
      state.removeAfterLastCheck.views = (state.removeAfterLastCheck.views || 0) + 1;
      if (state.removeAfterLastCheck.views === 2) {
        state.removeAfterLastCheck.ready = true;
        if (state.removeAfterLastCheck.beforeFinalSave) {
          const target = state.issues.find(issue => issue.number === state.removeAfterLastCheck.target);
          target.labels = target.labels.filter(label => label.name !== 'version:1.2.3');
          fs.writeFileSync(state.removeAfterLastCheck.beforeFinalSave, 'before final save');
        }
      }
      save();
    }
  }
  if (state.removeTrackingOnView) {
    const target = state.issues.find(issue => issue.number === state.removeTrackingOnView);
    target.labels = target.labels.filter(label => label.name !== 'version:1.2.3');
    delete state.removeTrackingOnView; save();
  }
  if (state.failViewNumber === Number(args[2])) fail('HTTP 503: issue lookup unavailable');
  const issue = state.issues.find((item) => item.number === Number(args[2]));
  if (!issue) fail('GraphQL: Could not resolve to an issue or pull request');
  if (value('--json').includes('blockedBy')) return json({ url: issue.url, parent: null, subIssues: list(), blockedBy: list(issue.blockedBy), blocking: list(issue.blocking) });
  if (state.concurrentStatus?.number === issue.number) {
    const snapshot = JSON.parse(JSON.stringify(issue));
    issue.labels.push({ name: state.concurrentStatus.label });
    delete state.concurrentStatus; save();
    return json(snapshot);
  }
  if (state.raceEdit && !state.raceEdit.injected && issue.title === state.raceEdit.title && state.issues.length === 5) {
    const snapshot = { ...issue };
    issue.body += state.raceEdit.text;
    state.raceEdit.injected = true;
    save();
    return json(snapshot);
  }
  return json(issue);
}
if (sub === 'issue create') {
  const title = value('--title');
  if (state.failTitle === title && !state.failed) {
    state.failed = true; save(); fail(state.failMessage || 'HTTP 422: Validation Failed');
  }
  const number = state.issues.length + 101;
  const issue = { id: 'ISSUE_' + number, number, title, body: call.body, state: 'OPEN', labels: values('--label').map((name) => ({ name })), milestone: null, url: 'https://github.com/fixture/example/issues/' + number };
  state.issues.push(issue);
  if (state.failLabelListAfterTitle === title) { state.failNextLabelList = true; delete state.failLabelListAfterTitle; }
  if (state.removeTrackingLabelAfterCreate && title.startsWith('[Docs] ')) state.removeTrackingOnView = number;
  save();
  if (state.uncertainTitle === title && !state.uncertain) {
    state.uncertain = true; save(); setTimeout(() => {}, 60000); return;
  }
  if (state.malformedTitle === title) {
    if (state.malformedMissingStatus) { issue.labels = issue.labels.filter(label => label.name !== 'status:open'); save(); }
    process.stdout.write('invalid response\n'); return;
  }
  process.stdout.write(issue.url + '\n'); return;
}
if (sub === 'issue edit') {
  const issue = state.issues.find((item) => item.number === Number(args[2]));
  if (!issue) fail('unknown issue');
  if (args.includes('--add-blocked-by') && state.failLinkTitle === issue.title) fail('relationship update failed');
  if (values('--add-label').includes('version:1.2.3') && state.versionExists === false) fail('version label does not exist');
  if (args.includes('--body-file')) issue.body = call.body;
  if (args.includes('--milestone')) {
    issue.milestone = { title: value('--milestone') };
    if (state.removeLabelAfterMilestone === issue.title) {
      issue.labels = issue.labels.filter(label => label.name !== 'version:1.2.3');
      delete state.removeLabelAfterMilestone;
    }
  }
  for (const name of values('--add-label')) if (!issue.labels.some((label) => label.name === name)) issue.labels.push({ name });
  for (const name of values('--remove-label')) issue.labels = issue.labels.filter((label) => label.name !== name);
  if (values('--add-label').includes('version:1.2.3') && state.deleteVersionAfterRepair) {
    const target = state.issues.find(item => item.number === state.deleteVersionAfterRepair);
    target.labels = target.labels.filter(label => label.name !== 'version:1.2.3');
    delete state.deleteVersionAfterRepair;
  }
  const link = (from, to, key, back) => {
    const other = state.issues.find((item) => item.number === to);
    if (!other) fail('unknown issue #' + to);
    from[key] = [...new Set([...(from[key] ?? []), to])];
    other[back] = [...new Set([...(other[back] ?? []), from.number])];
  };
  for (const n of values('--add-blocked-by').flatMap((v) => v.split(',')).map(Number)) link(issue, n, 'blockedBy', 'blocking');
  for (const n of values('--add-blocking').flatMap((v) => v.split(',')).map(Number)) link(issue, n, 'blocking', 'blockedBy');
  save(); return;
}
if (args[0] === 'api' && args[1] === 'graphql') {
  const request = JSON.parse(fs.readFileSync(0, 'utf8'));
  const op = /^\s*(?:query|mutation)\s+(\w+)/.exec(request.query)[1];
  const vars = request.variables, input = vars.input;
  call.graphql = { op, variables: vars, query: request.query };
  const project = state.project;
  const connection = (nodes) => {
    const start = vars.after ? Number(vars.after) : 0;
    const page = nodes.slice(start, start + 2);
    return { nodes: page, pageInfo: { hasNextPage: start + page.length < nodes.length, endCursor: String(start + page.length) } };
  };
  let data;
  if (op === 'Issue') {
    const issue = state.issues.find(issue => issue.number === vars.number);
    data = { repository: { issue: issue ? { id: issue.id, number: issue.number, state: issue.state, body: issue.body, labels: connection(issue.labels) } : null } };
  } else if (op === 'Repository') data = { repository: { id: 'REPO', owner: { id: 'OWNER' } } };
  else if (op === 'Projects') data = { node: { projectsV2: connection([...(state.extraProjects || []), ...(project ? [{ id: project.id, title: project.title, closed: false }] : [])]) } };
  else if (op === 'Project') data = { node: { id: project.id, title: project.title, closed: false, readme: project.readme } };
  else if (op === 'Fields') data = { node: { fields: connection(project.fields) } };
  else if (op === 'Repositories') data = { node: { repositories: connection(project.repositories.map(id => ({ id }))) } };
  else if (op === 'Views') data = { node: { views: connection(project.views.map(({ visible, ...view }) => view)) } };
  else if (op === 'VisibleFields') data = { node: { configuration: { visibleFields: connection(project.views.find(view => view.id === vars.id).visible.map(id => project.fields.find(field => field.id === id))) } } };
  else if (op === 'Items') data = { node: { items: connection(project.items.map(({ values, isArchived = false, ...item }) => request.query.includes('isArchived') ? { ...item, isArchived } : item)) } };
  else if (op === 'ItemValues') data = { node: { fieldValues: connection(project.items.find(item => item.id === vars.id).values) } };
  else if (op === 'createProjectV2') {
    state.project = { id: 'PROJECT', title: input.title, readme: '', repositories: [], views: [], items: [], fields: [
      { __typename: 'ProjectV2Field', id: 'TITLE', name: 'Title', dataType: 'TITLE' },
      { __typename: 'ProjectV2SingleSelectField', id: 'STATUS', name: 'Status', dataType: 'SINGLE_SELECT', options: [
        { id: 'todo', name: 'Todo', color: 'GRAY', description: '' }, { id: 'doing', name: 'In Progress', color: 'YELLOW', description: '' }, { id: 'done', name: 'Done', color: 'GREEN', description: '' },
      ] },
      { __typename: 'ProjectV2Field', id: 'MILESTONE', name: 'Milestone', dataType: 'MILESTONE' },
    ] };
    data = { [op]: { projectV2: { id: 'PROJECT', title: input.title } } };
  } else if (op === 'linkProjectV2ToRepository') { project.repositories.push(input.repositoryId); data = { [op]: { repository: { id: input.repositoryId } } }; }
  else if (op === 'updateProjectV2') { project.readme = input.readme; data = { [op]: { projectV2: { id: project.id } } }; }
  else if (op === 'updateProjectV2Field') {
    const field = project.fields.find(field => field.id === input.fieldId);
    field.options = input.singleSelectOptions.map(option => ({ ...option, id: option.id || 'option-' + option.name }));
    data = { [op]: { projectV2Field: { id: field.id } } };
  } else if (op === 'createProjectV2Field') {
    const field = { __typename: input.dataType === 'SINGLE_SELECT' ? 'ProjectV2SingleSelectField' : 'ProjectV2Field', id: input.name.toUpperCase(), name: input.name, dataType: input.dataType };
    if (input.singleSelectOptions) field.options = input.singleSelectOptions.map(option => ({ ...option, id: 'area-option' }));
    project.fields.push(field); data = { [op]: { projectV2Field: field } };
  } else if (op === 'createProjectV2View') {
    const view = { id: 'VIEW_' + project.views.length, name: input.name, layout: input.layout, filter: '', visible: input.configuration.visibleFieldIds };
    project.views.push(view); data = { [op]: { projectV2View: { id: view.id } } };
  } else if (op === 'updateProjectV2View') {
    const view = project.views.find(view => view.id === input.viewId);
    Object.assign(view, { name: input.name || view.name, layout: input.layout, filter: input.filter, visible: input.configuration.visibleFieldIds });
    data = { [op]: { projectV2View: { id: view.id } } };
  } else if (op === 'addProjectV2ItemById') {
    const issue = state.issues.find(issue => issue.id === input.contentId);
    const item = { id: 'ITEM_' + issue.number, content: { id: issue.id, number: issue.number }, values: [{ field: { id: 'STATUS' }, optionId: 'option-Ready' }] };
    project.items.push(item); data = { [op]: { item: { id: item.id } } };
  } else if (op === 'updateProjectV2ItemFieldValue') {
    const item = project.items.find(item => item.id === input.itemId);
    item.values = item.values.filter(value => value.field.id !== input.fieldId);
    item.values.push(input.value.number !== undefined ? { field: { id: input.fieldId }, number: input.value.number } : { field: { id: input.fieldId }, optionId: input.value.singleSelectOptionId });
    data = { [op]: { projectV2Item: { id: item.id } } };
  } else fail('unsupported graphql operation ' + op);
  save(); return json({ data });
}
if (args[0] === 'api' && args.some((arg) => /\/milestones(?:\?|$)/.test(arg))) {
  const method = args.includes('-X') ? value('-X') : args.includes('--method') ? value('--method') : 'GET';
  if (method.toUpperCase() === 'GET' && !args.some((arg) => arg === '-f' || arg === '-F' || arg === '--input')) {
    if (state.deleteVersionOnMilestones) {
      state.versionExists = false;
      for (const issue of state.issues) issue.labels = issue.labels.filter(label => label.name !== 'version:1.2.3');
      delete state.deleteVersionOnMilestones;
      save();
    }
    return json(state.milestones);
  }
  const fields = [...values('-f'), ...values('-F')];
  let data = Object.fromEntries(fields.map((field) => { const i = field.indexOf('='); return [field.slice(0, i), field.slice(i + 1)]; }));
  if (args.includes('--input')) data = JSON.parse(fs.readFileSync(value('--input'), 'utf8'));
  const milestone = { number: state.milestones.length + 1, title: data.title, description: data.description, state: 'open' };
  state.milestones.push(milestone); save(); return json(milestone);
}
fail('unsupported fake gh command: ' + args.join(' '));
`;

function registrationFixture(t, options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'issue-plan-gh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home');
  const dir = path.join(root, '.issue', 'plan', 'fixture');
  mkdirSync(bin); mkdirSync(home); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(bin, 'gh'), fakeGh); chmodSync(path.join(bin, 'gh'), 0o755);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', 'https://github.com/fixture/example.git');
  const definitions = [
    ['P04', '마무리', '후반', ['P03']], ['P02', '확장', '기반', ['P01']],
    ['P05', '별도 검증', '후반', ['P01']], ['P01', '기초', '기반', []], ['P03', '연결', '후반', ['P02']],
  ];
  const plan = {
    version: 'version:1.2.3',
    milestones: [{ name: '기반', description: '기반 작업', order: 1 }, { name: '후반', description: '후반 작업', order: 2 }],
    issues: definitions.map(([key, title, milestone, pre]) => ({ key, title: `[Plugin] ${title}`, type: 'enhancement', milestone, predecessors: pre.map((p) => `{{${p}}}`), body: `${key}.md` })),
  };
  const body = (pre, post) => `## 배경\n\n작업이 필요하다.\n\n## 요구사항\n\n기능을 구현한다.\n\n## 현재 동작 / 기대 동작\n\n기능을 제공한다.\n\n## 완료 기준\n\n- [ ] 기능을 검증한다.\n\n## 선행 이슈\n\n${pre.length ? pre.map((p) => `- {{${p}}}`).join('\n') : '없음'}\n\n## 후행 이슈\n\n${post.length ? post.map((p) => `- {{${p}}}`).join('\n') : '없음'}\n`;
  for (const [key, , , pre] of definitions) {
    const post = definitions.filter(([, , , deps]) => deps.includes(key)).map(([k]) => k);
    writeFileSync(path.join(dir, `${key}.md`), body(pre, post));
  }
  const file = path.join(dir, 'plan.json'); writeFileSync(file, JSON.stringify(plan));
  const stateFile = path.join(root, 'remote.json');
  const save = (state) => writeFileSync(stateFile, JSON.stringify(state));
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  save({ issues: [], calls: [], statusLabel: 'status:open', milestones: [{ number: 1, title: '기반', description: '기반 작업', state: 'open' }], ...options });
  const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_GH_STATE: stateFile, SAMSARA_GH_TIMEOUT_MS: '500' };
  delete env.GH_TOKEN; delete env.GITHUB_TOKEN;
  const raw = (command, ...args) => spawnSync(process.execPath, [script, command, file, ...args], { cwd: root, encoding: 'utf8', env, timeout: 30000 });
  const run = (command, ...args) => {
    if (command === 'register' && !args.includes('--dry-run') && !args.includes('--approve-label-plan')) {
      const preview = raw('register', '--dry-run');
      const token = /^VERSION_LABEL_APPROVAL=(.*)$/m.exec(preview.stdout)?.[1];
      if (token) args.push('--approve-label-plan', token);
    }
    return raw(command, ...args);
  };
  return { root, dir, file, plan, run, raw, state, save, env };
}

test('issue-create가 없는 독립 설치에서도 status를 조회한다', (t) => {
  const f = registrationFixture(t);
  const scripts = path.join(f.root, 'standalone', 'scripts');
  cpSync(path.dirname(script), scripts, { recursive: true });
  const result = spawnSync(process.execPath, [path.join(scripts, 'issue-plan.mjs'), 'status', f.file], { cwd: f.root, encoding: 'utf8', env: f.env });
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /PLAN_COMPLETE=0/);
});

test('issue-create가 없는 독립 설치에서 이전 ledger의 정리된 본문만 채택한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const state = f.state(), remote = issueFor(f, state, 'P03');
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
  ledger.entries.P03.initialBody = remote.body.replace('작업이 필요하다.', '작업이 필요하다.\nGenerated with Claude Code');
  writeFileSync(ledgerFile, JSON.stringify(ledger));
  const originalLedger = readFileSync(ledgerFile);
  const scripts = path.join(f.root, 'standalone', 'scripts');
  cpSync(path.dirname(script), scripts, { recursive: true });
  assert.ok(existsSync(path.join(scripts, 'issue-media.mjs')));
  assert.ok(!existsSync(path.resolve(scripts, '../../issue-create/scripts/issue-create.mjs')));
  const run = () => spawnSync(process.execPath, [path.join(scripts, 'issue-plan.mjs'), 'resolve', f.file, 'P03', '--adopt', String(remote.number)], { cwd: f.root, encoding: 'utf8', env: f.env });
  const originalBody = remote.body;
  remote.body += '\n사용자 편집\n'; f.save(state);
  const rejected = run();
  assert.notEqual(rejected.status, 0, output(rejected));
  assert.match(output(rejected), /원격 본문/);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  remote.body = originalBody; f.save(state);
  const before = f.state().calls.length;
  const adopted = run();
  assert.equal(adopted.status, 0, output(adopted));
  const entry = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03;
  assert.equal(entry.state, 'created');
  assert.equal(entry.number, remote.number);
  assert.equal(entry.initialBody, originalBody);
  const after = f.state();
  assert.equal(issueFor(f, after, 'P03').body, originalBody);
  assert.ok(!after.calls.slice(before).some(({ args }) => args[0] === 'issue' && ['create', 'edit'].includes(args[1])));
});

test('Project 권한이 없으면 쓰기 전에 중단하고 갱신 명령을 안내한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo'"; f.save(state);
  const before = f.state().calls.length;
  const result = f.run('project', '--name', '계획');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /gh auth refresh -h github\.com -s project/);
  const calls = f.state().calls.slice(before);
  assert.ok(calls.some(({ args }) => args[0] === 'auth' && args[1] === 'status'));
  assert.ok(calls.every(({ args }) => args[0] !== 'api' || !args.some(arg => /mutation/.test(arg))));
});

test('project와 sync는 정확한 project scope만 허용한다', (t) => {
  const f = registrationFixture(t);
  for (const command of ['project', 'sync']) {
    const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'read:project'"; f.save(state);
    const before = state.calls.length;
    const result = f.run(command, ...(command === 'project' ? ['--name', '계획', '--dry-run'] : ['--dry-run']));
    assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /gh auth refresh -h github\.com -s project/);
    const calls = f.state().calls.slice(before);
    assert.deepEqual(calls.map(({ args }) => args.slice(0, 2)), [['auth', 'status']]);
    assert.ok(calls[0].args.includes('--active'));
  }
});

test('새 프로젝트 dry-run은 Status 옵션 변경 계획을 표시한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  const before = state.calls.length;
  const result = f.run('project', '--name', '계획', '--dry-run');
  assert.equal(result.status, 0, output(result));
  const plans = result.stdout.split('\n').filter(line => line.startsWith('PLAN=')).map(line => JSON.parse(line.slice(5)));
  const status = plans.find(plan => plan.action === 'updateStatus');
  assert.ok(status, result.stdout);
  assert.match(status.note, /기존 ID를 보존/);
  assert.deepEqual(status.desiredOptions, ['Backlog', 'Ready', 'In Progress', 'In Review', 'Done']);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
});

test('scope 정보가 없는 환경 토큰은 권한 미확인으로 중단하고 토큰별 안내만 출력한다', (t) => {
  const f = registrationFixture(t);
  for (const variable of ['GH_TOKEN', 'GITHUB_TOKEN']) for (const command of ['project', 'sync']) {
    f.env[variable] = 'test-secret-token';
    const state = f.state(); state.authStatus = `  - Token: ${variable}`; f.save(state);
    const before = state.calls.length;
    const result = f.run(command, ...(command === 'project' ? ['--name', '계획'] : []));
    assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /확인할 수 없/);
    assert.match(output(result), new RegExp(variable));
    assert.doesNotMatch(output(result), /gh auth refresh|test-secret-token/);
    assert.deepEqual(f.state().calls.slice(before).map(call => call.args.slice(0, 2)), [['auth', 'status']]);
    const denied = f.state(); denied.authStatus = "  - Token scopes: 'repo'"; f.save(denied);
    const missing = f.run(command, ...(command === 'project' ? ['--name', '계획'] : []));
    assert.notEqual(missing.status, 0, output(missing));
    assert.match(output(missing), new RegExp(variable));
    assert.doesNotMatch(output(missing), /gh auth refresh|test-secret-token/);
    delete f.env[variable];
  }
  const state = f.state(); state.authStatus = '  - Logged in'; f.save(state);
  const unknown = f.run('project', '--name', '계획');
  assert.notEqual(unknown.status, 0, output(unknown));
  assert.match(output(unknown), /권한을 확인할 수 없/);
  assert.doesNotMatch(output(unknown), /gh auth refresh/);
});

test('보관된 등록 항목은 활성 항목으로 취급하지 않고 쓰기 전에 중단한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  let state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  const created = f.run('project', '--name', '계획'); assert.equal(created.status, 0, output(created));
  state = f.state(); const archived = state.project.items[0]; archived.isArchived = true;
  state.project.readme = '변경된 README'; f.save(state);
  for (const command of ['project', 'sync']) {
    const before = f.state().calls.length;
    const result = f.run(command, ...(command === 'project' ? ['--name', '계획'] : []));
    assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /보관/);
    const calls = f.state().calls.slice(before);
    assert.ok(calls.some(call => call.graphql?.op === 'Items' && /\bisArchived\b/.test(call.graphql.query)));
    assert.ok(!calls.some(call => /^mutation\b/.test(call.graphql?.query || '')));
  }
});

test('공개 CLI는 프로젝트를 생성하고 재실행 쓰기 없이 이슈 상태와 Wave를 동기화한다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'";
  state.extraProjects = [{ id: 'OTHER1', title: '다른 프로젝트', closed: false }, { id: 'OTHER2', title: '또 다른 프로젝트', closed: false }];
  f.save(state);
  const mutations = calls => calls.filter(call => /^mutation\b/.test(call.graphql?.query || ''));
  let before = f.state().calls.length;
  const dry = f.run('project', '--name', '계획', '--dry-run');
  assert.equal(dry.status, 0, output(dry));
  assert.equal(mutations(f.state().calls.slice(before)).length, 0);
  assert.equal(existsSync(path.join(f.dir, 'project.json')), false);
  before = f.state().calls.length;
  const created = f.run('project', '--name', '계획');
  assert.equal(created.status, 0, output(created));
  assert.equal((created.stdout.match(/MANUAL_GROUP_BY=/g) || []).length, 3);
  let current = f.state();
  const writes = mutations(current.calls.slice(before));
  const ops = writes.map(call => call.graphql.op);
  for (const op of ['createProjectV2', 'linkProjectV2ToRepository', 'updateProjectV2Field', 'createProjectV2Field', 'createProjectV2View', 'updateProjectV2View', 'addProjectV2ItemById', 'updateProjectV2ItemFieldValue']) assert.ok(ops.includes(op), op);
  const statusInput = writes.find(call => call.graphql.op === 'updateProjectV2Field').graphql.variables.input.singleSelectOptions;
  assert.deepEqual(statusInput.map(({ name }) => name), ['Backlog', 'Ready', 'In Progress', 'In Review', 'Done']);
  assert.equal(statusInput[0].id, 'todo'); assert.equal(statusInput[2].id, 'doing'); assert.equal(statusInput[4].id, 'done');
  assert.equal(current.project.items.length, 5);
  const rootNumber = issueFor(f, current, 'P01').number;
  assert.ok(!writes.some(call => call.graphql.op === 'updateProjectV2ItemFieldValue' && call.graphql.variables.input.itemId === `ITEM_${rootNumber}` && call.graphql.variables.input.fieldId === 'STATUS'));
  assert.equal(current.project.fields.find(field => field.name === 'Area').options[0].name, 'Unspecified');
  assert.ok(current.project.items.every(item => item.values.every(value => value.field.id !== 'AREA')));
  assert.equal(current.project.views.length, 3);
  assert.equal(current.project.views.find(view => view.name === '착수 가능').filter, 'status:"Ready"');
  for (const call of writes.filter(call => call.graphql.op === 'createProjectV2View')) {
    assert.equal(Object.hasOwn(call.graphql.variables.input, 'filter'), false);
    assert.equal(call.graphql.variables.input.configuration.visibleFieldIds.length, 5);
  }
  assert.equal(writes.find(call => call.graphql.op === 'updateProjectV2View').graphql.variables.input.filter, 'status:"Ready"');
  current.project.items[0].values.push({ field: { id: 'AREA' }, optionId: 'area-option' });
  f.save(current);
  before = current.calls.length;
  const repeated = f.run('project', '--name', '계획');
  assert.equal(repeated.status, 0, output(repeated));
  current = f.state();
  assert.equal(mutations(current.calls.slice(before)).length, 0);
  assert.ok(current.calls.slice(before).some(call => call.graphql?.op === 'Items' && call.graphql.variables.after));
  assert.ok(current.calls.slice(before).some(call => call.graphql?.op === 'Issue' && call.graphql.variables.after));
  assert.ok(current.calls.slice(before).some(call => call.graphql?.op === 'Projects' && call.graphql.variables.after));
  assert.ok(current.calls.slice(before).some(call => call.graphql?.op === 'ItemValues' && call.graphql.variables.after));
  assert.equal(current.project.items[0].values.find(value => value.field.id === 'AREA').optionId, 'area-option');

  const first = issueFor(f, current, 'P01'), second = issueFor(f, current, 'P02');
  first.state = 'CLOSED'; second.labels = [{ name: 'status:review' }]; f.save(current);
  const sync = f.run('sync'); assert.equal(sync.status, 0, output(sync));
  current = f.state();
  const item = number => current.project.items.find(item => item.content.number === number);
  const value = (number, field) => item(number).values.find(value => value.field.id === field);
  assert.equal(value(first.number, 'STATUS').optionId, 'done');
  assert.equal(value(second.number, 'STATUS').optionId, 'option-In Review');
  assert.equal(value(issueFor(f, current, 'P05').number, 'STATUS').optionId, 'option-Ready');
  current.issues.find(issue => issue.number === second.number).labels = [{ name: 'status:close' }]; f.save(current);
  const close = f.run('sync'); assert.equal(close.status, 0, output(close));
  current = f.state(); assert.equal(value(second.number, 'STATUS').optionId, 'done');
  current.issues.find(issue => issue.number === second.number).labels = [{ name: 'status:open' }];
  const changed = current.issues.find(issue => issue.number === second.number);
  changed.body = changed.body.replace(/(## 선행 이슈\n\n)[\s\S]*?(?=\n\n## 후행 이슈)/, '$1없음');
  f.save(current); before = current.calls.length;
  const preview = f.run('sync', '--dry-run'); assert.equal(preview.status, 0, output(preview));
  assert.equal(mutations(f.state().calls.slice(before)).length, 0);
  const updated = f.run('sync'); assert.equal(updated.status, 0, output(updated));
  current = f.state();
  assert.equal(value(second.number, 'STATUS').optionId, 'option-Ready');
  assert.equal(value(second.number, 'WAVE').number, 1);
  before = current.calls.length;
  const again = f.run('sync'); assert.equal(again.status, 0, output(again));
  current = f.state();
  assert.equal(mutations(current.calls.slice(before)).length, 0);
  rmSync(path.join(f.dir, 'project.json'));
  before = current.calls.length;
  const reused = f.run('project', '--name', '계획'); assert.equal(reused.status, 0, output(reused));
  current = f.state();
  assert.equal(mutations(current.calls.slice(before)).length, 0);
  assert.ok(existsSync(path.join(f.dir, 'project.json')));
  current.project.fields.find(field => field.name === 'Status').options.push({ id: 'unexpected', name: 'Blocked', color: 'RED', description: '' });
  current.project.readme = '변경된 README'; f.save(current); before = current.calls.length;
  const blocked = f.run('project', '--name', '계획');
  assert.notEqual(blocked.status, 0, output(blocked));
  assert.match(output(blocked), /예상 밖/);
  assert.equal(mutations(f.state().calls.slice(before)).length, 0);
});

test('sync는 사용자가 바꾼 보기 설정을 보존하며 상태를 갱신한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  let state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  let result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  state = f.state();
  Object.assign(state.project.views[0], { layout: 'BOARD_LAYOUT', filter: 'status:"Done"', visible: ['TITLE', 'WAVE'] });
  state.project.views.pop();
  const views = structuredClone(state.project.views);
  const first = issueFor(f, state, 'P01'); first.state = 'CLOSED';
  f.save(state); const before = state.calls.length;
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state();
  assert.deepEqual(state.project.views, views);
  assert.ok(!state.calls.slice(before).some(call => ['createProjectV2View', 'updateProjectV2View'].includes(call.graphql?.op)));
  assert.equal(state.project.items.find(item => item.content.number === first.number).values.find(value => value.field.id === 'STATUS').optionId, 'done');
});

test('라벨 없는 계획 밖 선행이 열려 있으면 Backlog, 닫히면 Ready로 동기화한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  let state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'";
  const first = issueFor(f, state, 'P01');
  first.body = first.body.replace('## 선행 이슈\n\n없음', '## 선행 이슈\n\n- [#900](https://github.com/fixture/example/issues/900)');
  state.issues.push({ id: 'EXT_900', number: 900, state: 'OPEN', labels: [{ name: 'enhancement' }], body: '일반 이슈 본문' });
  f.save(state);
  let result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  state = f.state();
  const status = () => state.project.items.find(item => item.content.number === first.number).values.find(value => value.field.id === 'STATUS').optionId;
  assert.equal(status(), 'todo');
  assert.ok(!state.project.items.some(item => item.content.number === 900));
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state(); assert.equal(status(), 'todo');
  state.issues.find(issue => issue.number === 900).state = 'CLOSED'; f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state(); assert.equal(status(), 'option-Ready');

  for (const labels of [[{ name: 'status:unknown' }], [{ name: 'status:open' }, { name: 'status:review' }]]) {
    const external = state.issues.find(issue => issue.number === 900);
    external.state = 'OPEN'; external.labels = labels; f.save(state);
    const before = state.calls.length;
    result = f.run('sync'); assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /상태 라벨/);
    state = f.state(); assert.ok(!state.calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
  }
  state.issues.find(issue => issue.number === 900).labels = [];
  state.issues.find(issue => issue.number === first.number).labels = []; f.save(state);
  const before = state.calls.length;
  result = f.run('sync'); assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /상태 라벨/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
});

test('계획 밖 선행의 누락된 선행 구역은 빈 관계로 처리한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  let state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  let result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  state = f.state();
  const first = issueFor(f, state, 'P01');
  first.body = first.body.replace('## 선행 이슈\n\n없음', '## 선행 이슈\n\n- [#900](https://github.com/fixture/example/issues/900)');
  state.issues.push({ id: 'EXT_900', number: 900, state: 'OPEN', labels: [{ name: 'status:open' }], body: '일반 이슈 본문' });
  f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state();
  let item = state.project.items.find(item => item.content.number === first.number);
  assert.equal(item.values.find(value => value.field.id === 'STATUS').optionId, 'todo');
  state.issues.find(issue => issue.number === 900).state = 'CLOSED'; f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state();
  item = state.project.items.find(item => item.content.number === first.number);
  assert.equal(item.values.find(value => value.field.id === 'STATUS').optionId, 'option-Ready');
  assert.equal(item.values.find(value => value.field.id === 'WAVE').number, 2);
  assert.ok(!state.project.items.some(item => item.content.number === 900));
  const external = state.issues.find(issue => issue.number === 900);
  external.state = 'OPEN'; external.labels = [{ name: 'status:close' }]; f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state(); state.issues.find(issue => issue.number === 900).labels = [{ name: 'status:open' }]; f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  state = f.state();
  assert.equal(state.project.items.find(item => item.content.number === first.number).values.find(value => value.field.id === 'STATUS').optionId, 'todo');
  state.issues.find(issue => issue.number === 900).state = 'CLOSED';
  let before;
  state.issues.find(issue => issue.number === 900).body = '## 선행 이슈\n\n잘못된 내용'; f.save(state);
  before = state.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /선행 이슈 구역 오류/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
  state = f.state(); state.issues.find(issue => issue.number === 900).body = '## 선행 이슈\n\n없음\n\n## 선행 이슈\n\n없음'; f.save(state);
  before = state.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /선행 이슈 구역 누락 또는 중복/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
  state = f.state(); state.issues.find(issue => issue.number === 900).body = '본문';
  state.issues.find(issue => issue.number === first.number).body = '본문'; state.issues.find(issue => issue.number === first.number).state = 'CLOSED'; f.save(state);
  before = state.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /선행 이슈 구역 누락/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
});

test('계획 밖 선행을 재귀 조회하되 작업 이슈만 프로젝트에 넣는다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'";
  const first = issueFor(f, state, 'P01');
  const dependency = (number, predecessors, closed = false) => ({ id: `EXT_${number}`, number, state: closed ? 'CLOSED' : 'OPEN', labels: closed ? [] : [{ name: 'status:open' }], body: `## 선행 이슈\n\n${predecessors.length ? predecessors.map(n => `- [#${n}](https://github.com/fixture/example/issues/${n})`).join('\n') : '없음'}\n\n## 후행 이슈\n\n없음` });
  first.body = first.body.replace('## 선행 이슈\n\n없음', '## 선행 이슈\n\n- [#900](https://github.com/fixture/example/issues/900)');
  const other = issueFor(f, state, 'P05');
  other.body = other.body.replace(/(## 선행 이슈\n\n)[^\n]+/, '$1- [#900](https://github.com/fixture/example/issues/900)');
  state.issues.push(dependency(900, [901], true), dependency(901, [], true)); f.save(state);
  let result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  let current = f.state();
  assert.equal(current.project.items.length, 5);
  assert.ok(current.project.items.every(item => item.content.number < 900));
  const value = field => current.project.items.find(item => item.content.number === first.number).values.find(v => v.field.id === field);
  assert.equal(value('STATUS').optionId, 'option-Ready'); assert.equal(value('WAVE').number, 3);
  assert.equal(current.calls.filter(call => call.graphql?.op === 'Issue' && call.graphql.variables.number === 901).length, 1);
  current.issues.find(issue => issue.number === 900).state = 'OPEN'; current.issues.find(issue => issue.number === 900).labels = [{ name: 'status:open' }]; f.save(current);
  result = f.run('sync'); assert.equal(result.status, 0, output(result)); current = f.state();
  assert.equal(value('STATUS').optionId, 'todo');
  current.issues.find(issue => issue.number === 900).body = dependency(900, [901, 901]).body; f.save(current);
  let before = current.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /선행 이슈 구역 오류/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
  current = f.state(); current.issues.find(issue => issue.number === 900).body = dependency(900, [901]).body;
  current.issues.find(issue => issue.number === 901).body = dependency(901, [900], true).body; f.save(current);
  before = current.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /순환/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
  current = f.state(); current.issues = current.issues.filter(issue => issue.number !== 901); f.save(current);
  before = current.calls.length; result = f.run('sync'); assert.notEqual(result.status, 0); assert.match(output(result), /#901/);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
});

test('실제 동기화의 이슈 조회는 repository lock 안에서 수행한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  for (const args of [['--name', '계획', '--dry-run'], ['--name', '계획']]) {
    const before = f.state().calls.length, result = f.run('project', ...args);
    assert.equal(result.status, 0, output(result));
    const reads = f.state().calls.slice(before).filter(call => call.graphql?.op === 'Issue');
    assert.ok(reads.length); assert.ok(reads.every(call => call.repositoryLocked));
  }
});

test('repository lock 대기 중 바뀐 ledger를 획득 뒤 다시 읽는다', async (t) => {
  const f = registrationFixture(t); registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  const ready = path.join(f.root, 'held'), release = path.join(f.root, 'release');
  const lockModule = new URL('./issue-lock.mjs', import.meta.url).href;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withLocks } from ${JSON.stringify(lockModule)};
    import { existsSync, writeFileSync } from 'node:fs';
    await withLocks([{ scope: 'repository' }], async () => {
      writeFileSync(${JSON.stringify(ready)}, 'held');
      while (!existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 20));
      writeFileSync(${JSON.stringify(path.join(f.dir, 'ledger.json'))}, '{}');
    });
  `], { cwd: f.root, stdio: 'ignore' });
  t.after(() => holder.kill());
  const waitFor = async predicate => {
    const deadline = Date.now() + 8000;
    while (!predicate()) { if (Date.now() > deadline) throw new Error('대기 시간 초과'); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  await waitFor(() => existsSync(ready));
  const before = state.calls.length;
  const child = spawn(process.execPath, [script, 'project', f.file, '--name', '계획'], { cwd: f.root, env: { ...process.env, HOME: path.join(f.root, 'home'), PATH: `${path.join(f.root, 'bin')}${path.delimiter}${process.env.PATH}`, FAKE_GH_STATE: path.join(f.root, 'remote.json'), SAMSARA_GH_TIMEOUT_MS: '500' } });
  t.after(() => child.kill());
  let outputText = ''; child.stdout.on('data', data => { outputText += data; }); child.stderr.on('data', data => { outputText += data; });
  const done = new Promise(resolve => child.on('close', resolve));
  await waitFor(() => f.state().calls.slice(before).some(call => call.args[0] === 'auth'));
  writeFileSync(release, 'release');
  assert.notEqual(await done, 0); assert.match(outputText, /ledger 또는 계획이 바뀌었다/);
  assert.ok(!f.state().calls.slice(before).some(call => call.graphql?.op === 'Issue'));
});

test('기존 README는 보존하고 project만 작업 흐름을 한 번 추가한다', (t) => {
  const f = registrationFixture(t); registerAll(f);
  let state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  let result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  state = f.state(); state.project.readme = '# 사용자 안내\n\n보존할 내용'; f.save(state);
  result = f.run('sync'); assert.equal(result.status, 0, output(result));
  assert.equal(f.state().project.readme, '# 사용자 안내\n\n보존할 내용');
  result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  state = f.state(); assert.ok(state.project.readme.startsWith('# 사용자 안내\n\n보존할 내용'));
  assert.match(state.project.readme, /issue-plan sync/);
  const before = state.calls.length, readme = state.project.readme;
  result = f.run('project', '--name', '계획'); assert.equal(result.status, 0, output(result));
  assert.equal(f.state().project.readme, readme);
  assert.ok(!f.state().calls.slice(before).some(call => /^mutation\b/.test(call.graphql?.query || '')));
});

test('계획이 등록 이후 변경되면 프로젝트 조회 전에 중단한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state(); state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  writeFileSync(f.file, JSON.stringify({ ...f.plan, version: 'version:2.0.0' }));
  const before = state.calls.length;
  const result = f.run('project', '--name', '계획');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /ledger 또는 계획이 바뀌었다/);
  assert.deepEqual(f.state().calls.slice(before).map(({ args }) => args.slice(0, 2)), [['auth', 'status']]);
});

test('인증 확인 실패와 잘못된 인자는 쓰기 전에 중단한다', (t) => {
  const f = registrationFixture(t, { authExitCode: 1, authStatus: '인증 실패' });
  const result = f.run('sync');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /인증 상태 확인 실패/);
  assert.deepEqual(f.state().calls.map(({ args }) => args.slice(0, 2)), [['auth', 'status']]);
  for (const args of [['sync', '--name', '계획'], ['project', '--name'], ['project', '--dry-run', '--dry-run']]) {
    const invalid = f.run(...args);
    assert.equal(invalid.status, 2, output(invalid));
  }
  assert.equal(f.state().calls.length, 1);
});

test('project와 sync는 Jira를 인증 확인 전에 거부한다', (t) => {
  const f = registrationFixture(t);
  writeFileSync(path.join(f.root, '.issue', 'settings.json'), JSON.stringify({ provider: { type: 'jira' } }));
  for (const command of ['project', 'sync']) {
    const result = f.run(command);
    assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /jira/i);
  }
  assert.deepEqual(f.state().calls, []);
});

const output = (r) => `${r.stdout || ''}\n${r.stderr || ''}`;
const titleFor = (f, key) => f.plan.issues.find((issue) => issue.key === key).title;
const createCalls = (state) => state.calls.filter(({ args }) => args[0] === 'issue' && args[1] === 'create');
const issueFor = (f, state, key) => state.issues.find((issue) => issue.title === titleFor(f, key));

function resolveBodies(f) {
  const state = f.state();
  for (const remote of state.issues) {
    remote.body = remote.body.replace(/\{\{(P\d\d)\}\}/g, (token, key) => {
      const target = issueFor(f, state, key);
      return target ? `[#${target.number}](${target.url}) ${target.title}` : token;
    });
  }
  f.save(state);
}

function resumeAfterManualRelations(f) {
  const before = f.state();
  const pending = f.run('register');
  assert.notEqual(pending.status, 0, output(pending));
  assert.match(output(pending), /본문을 자동 갱신하지 않는다/);
  const after = f.state();
  for (const issue of before.issues) {
    assert.equal(after.issues.find(remote => remote.number === issue.number).body, issue.body);
  }
  assert.ok(!after.calls.slice(before.calls.length).some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const replaced = f.state();
  const result = f.run('register');
  const resumed = f.state();
  assert.ok(!resumed.calls.slice(replaced.calls.length).some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  for (const issue of replaced.issues) {
    assert.equal(resumed.issues.find(remote => remote.number === issue.number).body, issue.body);
  }
  return result;
}

function registerAll(f) {
  const lint = f.run('lint');
  assert.equal(lint.status, 0, output(lint));
  let result = f.run('register');
  if (result.status !== 0) {
    resolveBodies(f);
    result = f.run('register');
  }
  assert.equal(result.status, 0, output(result));
  return f.state();
}

test('등록 승인 전 dry-run은 본문 호환성을 검사하고 원격이나 ledger를 바꾸지 않는다', (t) => {
  const f = registrationFixture(t);
  const plan = readFileSync(f.file);
  const ignore = path.join(f.root, '.gitignore');
  assert.equal(existsSync(ignore), false);
  const lint = f.run('lint');
  assert.equal(lint.status, 0, output(lint));
  assert.equal(existsSync(ignore), false);
  const result = f.run('register', '--dry-run');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /REGISTER_PREFLIGHT=ok/);
  assert.equal(existsSync(ignore), false);
  assert.deepEqual(readFileSync(f.file), plan);
  assert.equal(existsSync(path.join(f.dir, 'ledger.json')), false);
  assert.equal(createCalls(f.state()).length, 0);
  assert.equal(f.state().milestones.length, 1);
});

test('다섯 건을 위상 순서로 등록하고 링크와 마일스톤을 완성한다', (t) => {
  const f = registrationFixture(t);
  const initial = f.run('status');
  assert.equal(initial.status, 0, output(initial)); assert.match(initial.stdout, /PLAN_COMPLETE=0/);
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  assert.match(output(first), /치환/);
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  const state = f.state();
  const calls = createCalls(state);
  assert.equal(calls.length, 5);
  for (const [from, to] of [['P01', 'P02'], ['P02', 'P03'], ['P03', 'P04'], ['P01', 'P05']]) {
    const earlier = calls.findIndex(({ args }) => args.includes(titleFor(f, from)));
    const later = calls.findIndex(({ args }) => args.includes(titleFor(f, to)));
    assert.ok(earlier >= 0 && earlier < later, `${from} → ${to}`);
    const a = issueFor(f, state, from), b = issueFor(f, state, to);
    assert.ok(calls[later].body.includes(`[#${a.number}](${a.url}) ${a.title}`), calls[later].body);
    assert.ok(a.body.includes(`[#${b.number}](${b.url}) ${b.title}`), a.body);
    assert.ok(b.body.includes(`[#${a.number}](${a.url}) ${a.title}`), b.body);
    assert.ok(a.blocking.includes(b.number));
    assert.ok(b.blockedBy.includes(a.number));
  }
  for (const issue of f.plan.issues) {
    const remote = issueFor(f, state, issue.key);
    assert.ok(remote.labels.some(({ name }) => name === 'version:1.2.3'));
    assert.equal(remote.milestone?.title, issue.milestone);
    assert.doesNotMatch(remote.body, /\{\{[^}]+\}\}/);
  }
  assert.equal(state.milestones.filter(({ title }) => title === '기반').length, 1);
  assert.equal(state.milestones.filter(({ title }) => title === '후반').length, 1);
  const done = f.run('status'); assert.equal(done.status, 0, output(done)); assert.match(done.stdout, /PLAN_COMPLETE=1/);
  const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
  const again = f.run('register'); assert.equal(again.status, 0, output(again)); assert.equal(createCalls(f.state()).length, 5);
});

test('본문 조회 직후 다른 사용자가 편집한 내용은 등록 중 보존된다', (t) => {
  const text = '\n다른 사용자의 원격 편집\n';
  const f = registrationFixture(t, { raceEdit: { title: '[Plugin] 기초', text } });
  const result = f.run('register');
  const state = f.state();
  assert.equal(state.raceEdit.injected, true, '본문 조회 직후 원격 편집이 주입되어야 한다');
  assert.ok(issueFor(f, state, 'P01').body.includes(text), `원격 편집이 유실되었다. CLI 종료 상태: ${result.status}\n${output(result)}`);
});

test('수동 치환 재개는 다른 편집을 보존하고 잘못된 관계를 완료로 표시하지 않는다', (t) => {
  const f = registrationFixture(t);
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  let state = f.state();
  const a = issueFor(f, state, 'P01'), b = issueFor(f, state, 'P02');
  assert.ok(output(first).includes(a.url));
  assert.ok(output(first).includes(`{{P02}} → [#${b.number}](${b.url}) ${b.title}`));
  a.body += '\n다른 사용자의 변경\n'; f.save(state);
  resolveBodies(f);
  state = f.state();
  const remote = issueFor(f, state, 'P01');
  const correct = remote.body;
  remote.body = correct.replace(b.url, `https://github.com/wrong/repo/issues/${b.number}`);
  f.save(state);
  const bad = f.run('register');
  assert.notEqual(bad.status, 0, output(bad));
  assert.match(output(bad), /링크|관계/);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  for (const body of [
    correct + '\n{{UNKNOWN}}\n',
    correct.replace('## 선행 이슈\n', '## 선행 이슈\n\n{{UNKNOWN}}\n'),
    correct.replace(`- [#${b.number}](${b.url}) ${b.title}`, `- #${b.number}`),
    correct.replace(`- [#${b.number}](${b.url}) ${b.title}`, `- [#${b.number}](${b.url}) ${b.title}\n- [#${b.number}](${b.url}) ${b.title}`),
    correct.replace(`- [#${b.number}](${b.url}) ${b.title}`, `- [#${b.number}](${b.url}) ${b.title} #999`),
    correct.replace('## 선행 이슈', '## 삭제된 구역'),
  ]) {
    state = f.state(); issueFor(f, state, 'P01').body = body; f.save(state);
    const invalid = f.run('register'); assert.notEqual(invalid.status, 0, output(invalid));
    assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  }
  state = f.state(); issueFor(f, state, 'P01').body = correct; f.save(state);
  const done = f.run('register'); assert.equal(done.status, 0, output(done));
  assert.ok(issueFor(f, f.state(), 'P01').body.includes('다른 사용자의 변경'));
  assert.equal(f.run('verify').status, 0);
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
});

test('관계 밖 중괄호가 있어도 편집을 보존하며 재개하고 빠진 관계는 거부한다', (t) => {
  const f = registrationFixture(t);
  assert.notEqual(f.run('register').status, 0);
  resolveBodies(f);
  let state = f.state();
  const remote = issueFor(f, state, 'P01');
  const target = issueFor(f, state, 'P02');
  const link = `- [#${target.number}](${target.url}) ${target.title}`;
  const edited = remote.body.replace('작업이 필요하다.', '사용자 편집과 템플릿 예시 {{P01}} 및 {{ 그대로 보존한다.')
    + '\n## 추가 설명\n\n예시 {{UNKNOWN}} 보존\n';
  assert.ok(edited.includes(link));
  remote.body = edited.replace(link, '');
  f.save(state);
  const missing = f.run('register');
  assert.notEqual(missing.status, 0, output(missing));
  assert.match(output(missing), /관계 누락/);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  assert.equal(issueFor(f, f.state(), 'P01').body, edited.replace(link, ''));

  state = f.state(); issueFor(f, state, 'P01').body = edited; f.save(state);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  assert.match(resumed.stdout, /PLAN_COMPLETE=1/);
  assert.equal(issueFor(f, f.state(), 'P01').body, edited);
  const verified = f.run('verify');
  assert.equal(verified.status, 0, output(verified));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
});

test('들여쓴 일반 제목은 관계 구역의 경계다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const original = issueFor(f, f.state(), 'P04').body;
  for (const spaces of [1, 2, 3]) for (const hashes of ['#', '##']) {
    const state = f.state();
    const edited = `${original}\n${' '.repeat(spaces)}${hashes} 추가 설명\n\n템플릿 예시 {{name}}\n`;
    issueFor(f, state, 'P04').body = edited;
    f.save(state);
    const verified = f.run('verify');
    const registered = f.run('register');
    t.diagnostic(`indent=${spaces} heading=${hashes}\nverify exit=${verified.status}\n${output(verified)}register exit=${registered.status}\n${output(registered)}`);
    assert.equal(verified.status, 0, output(verified));
    assert.equal(registered.status, 0, output(registered));
    assert.equal(issueFor(f, f.state(), 'P04').body, edited);
  }
  const state = f.state();
  issueFor(f, state, 'P04').body = `${original}\n    ## 코드 예시\n\n템플릿 예시 {{name}}\n`;
  f.save(state);
  const verified = f.run('verify');
  const registered = f.run('register');
  assert.notEqual(verified.status, 0, output(verified));
  assert.match(output(verified), /자리표시자 잔존/);
  assert.notEqual(registered.status, 0, output(registered));
  assert.match(output(registered), /자리표시자 잔존/);
});

test('수동 재개는 의존성 파서와 같은 관계 제목을 인식한다', (t) => {
  const f = registrationFixture(t);
  assert.notEqual(f.run('register').status, 0);
  resolveBodies(f);
  let state = f.state();
  const correct = issueFor(f, state, 'P02').body;

  for (const heading of ['선행 이슈', '후행 이슈']) {
    for (const replacement of [`  ## ${heading}`, `##  ${heading}`, `##\t${heading}`, `##  ${heading}\n\n없음\n\n## ${heading}`, `  ## ${heading}\n\n없음\n\n## ${heading}`]) {
      state = f.state();
      issueFor(f, state, 'P02').body = correct.replace(`## ${heading}`, replacement);
      f.save(state);
      const invalid = f.run('register');
      assert.notEqual(invalid.status, 0, output(invalid));
      assert.match(invalid.stdout, /PLAN_COMPLETE=0/);
      assert.match(output(invalid), new RegExp(`${heading} 구역 누락 또는 중복`));
      assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P02.bodyDone, false);
    }
  }

  for (const body of [correct, correct.replace('## 선행 이슈', '## 선행 이슈 ').replace('## 후행 이슈', '## 후행 이슈\t')]) {
    state = f.state(); issueFor(f, state, 'P02').body = body; f.save(state);
    const resumed = f.run('register');
    assert.equal(resumed.status, 0, output(resumed));
    assert.match(resumed.stdout, /PLAN_COMPLETE=1/);
    const verified = f.run('verify');
    assert.equal(verified.status, 0, output(verified));
  }
});

test('코드 펜스의 관계 제목과 예시는 보존하고 실제 중복만 거부한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const original = issueFor(f, f.state(), 'P02').body;
  for (const fence of ['```', '~~~', '````']) {
    const example = `${fence}md\n## 선행 이슈\n- #999\n## 후행 이슈\n{{example}}\n${fence}\n`;
    const edited = `${example}\n${original.replace('## 후행 이슈', `${example}\n## 후행 이슈`)}\n## 예시\n\n${example}`;
    let state = f.state();
    issueFor(f, state, 'P02').body = edited;
    f.save(state);
    const registered = f.run('register');
    assert.equal(registered.status, 0, output(registered));
    const verified = f.run('verify');
    assert.equal(verified.status, 0, output(verified));
    assert.equal(issueFor(f, f.state(), 'P02').body, edited);

    state = f.state();
    const duplicate = `${edited}\n  ## 선행 이슈\n\n없음\n`;
    issueFor(f, state, 'P02').body = duplicate;
    f.save(state);
    const invalid = f.run('register');
    assert.notEqual(invalid.status, 0, output(invalid));
    assert.match(output(invalid), /선행 이슈 구역 누락 또는 중복/);
    const failed = f.run('verify');
    assert.notEqual(failed.status, 0, output(failed));
    assert.match(output(failed), /선행 이슈 구역 누락 또는 중복/);
    assert.equal(issueFor(f, f.state(), 'P02').body, duplicate);
  }
});

test('펜스 예시는 공용 선후행 파서와 등록 검증에서 무시한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state();
  const remote = issueFor(f, state, 'P02');
  const before = predecessorNumbers(remote.body);
  const after = successorNumbers(remote.body);
  remote.body = `\`\`\`md\n## 선행 이슈\n- #999\n## 후행 이슈\n- #998\n\`\`\`\n\n${remote.body}`;
  const edited = remote.body;
  f.save(state);
  assert.deepEqual(predecessorNumbers(edited), before);
  assert.deepEqual(successorNumbers(edited), after);
  assert.equal(f.run('register').status, 0);
  assert.equal(f.run('verify').status, 0);
});

test('주석 안 펜스는 실제 중복 제목을 숨기지 않는다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state();
  const remote = issueFor(f, state, 'P02');
  remote.body += '\n## 별도 구역\n\n<!--\n```\n-->\n\n## 선행 이슈\n\n없음\n';
  f.save(state);
  const verified = f.run('verify');
  assert.notEqual(verified.status, 0, output(verified));
  assert.match(output(verified), /선행 이슈 구역 누락 또는 중복/);
  const registered = f.run('register');
  assert.notEqual(registered.status, 0, output(registered));
  assert.match(output(registered), /선행 이슈 구역 누락 또는 중복/);
});

test('목록 안 들여쓴 펜스의 관계 제목을 무시한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state();
  const remote = issueFor(f, state, 'P02');
  const before = predecessorNumbers(remote.body);
  remote.body = `- 예시\n\n    \`\`\`md\n    ## 선행 이슈\n    - #999\n    \`\`\`\n\n${remote.body}`;
  const edited = remote.body;
  f.save(state);
  assert.deepEqual(predecessorNumbers(edited), before);
  const registered = f.run('register');
  assert.equal(registered.status, 0, output(registered));
  const verified = f.run('verify');
  assert.equal(verified.status, 0, output(verified));
});

test('들여쓴 일반 제목 뒤 번호는 관계에 속하지 않는다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state();
  const remote = issueFor(f, state, 'P04');
  const before = successorNumbers(remote.body);
  remote.body += '\n  ## 추가 설명\n\n- #999\n';
  const edited = remote.body;
  f.save(state);
  assert.deepEqual(successorNumbers(edited), before);
  const registered = f.run('register');
  assert.equal(registered.status, 0, output(registered));
  const verified = f.run('verify');
  assert.equal(verified.status, 0, output(verified));
});

test('들여쓴 중복 관계 제목은 등록과 검증에서 거부한다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const original = issueFor(f, f.state(), 'P02').body;
  for (const heading of ['선행 이슈', '후행 이슈']) {
    for (const duplicate of [`  ## ${heading}`, `  ##  ${heading}`, `##  ${heading}`, `## ${heading} ##`]) {
      const state = f.state();
      const changed = `${original}\n## 별도 구역\n\n${duplicate}\n\n- #999\n`;
      issueFor(f, state, 'P02').body = changed;
      f.save(state);
      const verified = f.run('verify');
      const registered = f.run('register');
      t.diagnostic(`${duplicate}\nverify exit=${verified.status}\n${output(verified)}register exit=${registered.status}\n${output(registered)}`);
      assert.notEqual(verified.status, 0, output(verified));
      assert.match(verified.stdout, /VERIFY=failed/);
      assert.match(verified.stdout, new RegExp(`${heading} 구역 누락 또는 중복`));
      assert.notEqual(registered.status, 0, output(registered));
      assert.match(registered.stdout, /PLAN_COMPLETE=0/);
      assert.match(output(registered), new RegExp(`${heading} 구역 누락 또는 중복`));
      assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P02.bodyDone, false);
      assert.equal(issueFor(f, f.state(), 'P02').body, changed);
    }
  }
  const state = f.state();
  issueFor(f, state, 'P02').body = original;
  f.save(state);
  assert.equal(f.run('register').status, 0);
  assert.equal(f.run('verify').status, 0);
});

test('수동 재개는 중첩 JSON을 보존하고 미해결 관계 토큰은 거부한다', (t) => {
  const f = registrationFixture(t);
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  resolveBodies(f);

  let state = f.state();
  const remote = issueFor(f, state, 'P01');
  const body = remote.body.replace('작업이 필요하다.', '작업이 필요하다.\n\nJSON 예시: {"outer":{"inner":1}}');
  remote.body = `${body}\n{{P02}}\n`;
  f.save(state);
  const unresolved = f.run('register');
  assert.notEqual(unresolved.status, 0, output(unresolved));
  assert.match(output(unresolved), /자리표시자 잔존/);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  assert.equal(issueFor(f, f.state(), 'P01').body, `${body}\n{{P02}}\n`);

  state = f.state(); issueFor(f, state, 'P01').body = body; f.save(state);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  assert.match(resumed.stdout, /PLAN_COMPLETE=1/);
  assert.equal(issueFor(f, f.state(), 'P01').body, body);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, true);
  const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
});

test('URL이 포함된 제목의 수동 치환은 재개하되 추가 관계와 중복은 거부한다', (t) => {
  const f = registrationFixture(t);
  f.plan.issues.find(issue => issue.key === 'P01').title = '[Plugin] https://example.com 기초';
  f.plan.issues.find(issue => issue.key === 'P02').title = '[Plugin] https://example.com 지원';
  writeFileSync(f.file, JSON.stringify(f.plan));
  const lint = f.run('lint'); assert.equal(lint.status, 0, output(lint));
  const first = f.run('register'); assert.notEqual(first.status, 0, output(first));
  let state = f.state();
  const b = issueFor(f, state, 'P02');
  assert.ok(output(first).includes(`{{P02}} → [#${b.number}](${b.url}) ${b.title}`));
  resolveBodies(f);
  state = f.state();
  const correct = issueFor(f, state, 'P01').body;
  const link = `- [#${b.number}](${b.url}) ${b.title}`;
  assert.ok(correct.includes(link));
  for (const extra of [' #999', ' https://example.org/extra', ` [#${b.number}](${b.url})`]) {
    state = f.state(); issueFor(f, state, 'P01').body = correct.replace(link, link + extra); f.save(state);
    const invalid = f.run('register'); assert.notEqual(invalid.status, 0, output(invalid));
    assert.match(output(invalid), /^ERROR=P01:.*링크 또는 관계 불일치/m);
    assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  }
  state = f.state(); issueFor(f, state, 'P01').body = correct.replace(link, `${link}\n${link}`); f.save(state);
  const duplicate = f.run('register'); assert.notEqual(duplicate.status, 0, output(duplicate));
  assert.match(output(duplicate), /^ERROR=P01:.*링크 또는 관계 불일치/m);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P01.bodyDone, false);
  state = f.state(); issueFor(f, state, 'P01').body = correct; f.save(state);
  const resumed = f.run('register'); assert.equal(resumed.status, 0, output(resumed));
  assert.match(resumed.stdout, /PLAN_COMPLETE=1/);
  assert.equal(createCalls(f.state()).length, 5);
  const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
});

test('중간 실패는 후행을 차단하고 독립 분기를 계속한 뒤 재개한다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 연결' });
  const first = f.run('register'); assert.notEqual(first.status, 0, output(first));
  const partial = f.state();
  assert.ok(issueFor(f, partial, 'P01')); assert.ok(issueFor(f, partial, 'P02')); assert.ok(issueFor(f, partial, 'P05'));
  assert.equal(issueFor(f, partial, 'P03'), undefined); assert.equal(issueFor(f, partial, 'P04'), undefined);
  assert.match(output(first), /P03/); assert.match(output(first), /P04/);
  const status = f.run('status'); assert.equal(status.status, 0, output(status)); assert.match(status.stdout, /PLAN_COMPLETE=0/);
  const missing = JSON.parse(/^UNREGISTERED=(.*)$/m.exec(status.stdout)[1]);
  const unresolved = JSON.parse(/^UNRESOLVED=(.*)$/m.exec(status.stdout)[1]);
  assert.ok(missing.includes('P03') && missing.includes('P04'));
  assert.ok(!unresolved.includes('P03') && !unresolved.includes('P04'));
  const second = f.run('register'); assert.notEqual(second.status, 0, output(second));
  resolveBodies(f);
  const resumed = f.run('register'); assert.equal(resumed.status, 0, output(resumed));
  const final = f.state(); assert.equal(final.issues.length, 5);
  for (const key of ['P01', 'P02', 'P05']) assert.equal(createCalls(final).filter(({ args }) => args.includes(titleFor(f, key))).length, 1, key);
  assert.match(f.run('status').stdout, /PLAN_COMPLETE=1/);
});

test('관계 연결 실패 뒤 기존 이슈 번호로 재개하고 후행을 등록한다', (t) => {
  const f = registrationFixture(t, { failLinkTitle: '[Plugin] 연결' });
  const body = path.join(f.dir, 'P03.md');
  writeFileSync(body, readFileSync(body, 'utf8').replace('작업이 필요하다.', '작업이 필요하다.\n\nGenerated with Claude Code'));
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  const partial = f.state();
  const created = issueFor(f, partial, 'P03');
  assert.ok(created);
  assert.equal(issueFor(f, partial, 'P04'), undefined);
  assert.ok(issueFor(f, partial, 'P05'));
  const ledger = JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8'));
  assert.equal(ledger.entries.P03.number, created.number);
  assert.match(f.run('status').stdout, /PLAN_COMPLETE=0/);

  const retry = f.run('register');
  assert.notEqual(retry.status, 0, output(retry));
  assert.equal(issueFor(f, f.state(), 'P04'), undefined);
  const remote = f.state();
  delete remote.failLinkTitle;
  f.save(remote);
  const recovered = f.run('register');
  assert.notEqual(recovered.status, 0, output(recovered));
  resolveBodies(f);
  const completed = f.run('register');
  assert.equal(completed.status, 0, output(completed));

  const final = f.state();
  assert.equal(createCalls(final).filter(({ args }) => args.includes(created.title)).length, 1);
  assert.equal(issueFor(f, final, 'P03').number, created.number);
  assert.doesNotMatch(issueFor(f, final, 'P03').body, /Generated with Claude Code/);
  assert.ok(issueFor(f, final, 'P03').blockedBy.includes(issueFor(f, final, 'P02').number));
  assert.ok(issueFor(f, final, 'P04').blockedBy.includes(created.number));
  assert.match(f.run('status').stdout, /PLAN_COMPLETE=1/);
});

test('같은 계획에서 이미 만든 이슈도 검색 후보이면 검토 없이 생성하지 않는다', (t) => {
  const f = registrationFixture(t, { similar: true });
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /중복 후보/);
  const existing = issueFor(f, f.state(), 'P01');
  assert.ok(existing);
  assert.equal(issueFor(f, f.state(), 'P02'), undefined);
  const candidate = { title: titleFor(f, 'P02'), subject: '대상', outcome: '확장', scope: '범위', acceptance: '완료' };
  const target = { ...candidate, number: existing.number, status: 'open', outcome: '기초' };
  writeFileSync(path.join(f.dir, 'P02-duplicate-review.json'), JSON.stringify({ candidate, targets: [target] }));
  const resumed = f.run('register');
  assert.notEqual(resumed.status, 0, output(resumed));
  assert.ok(issueFor(f, f.state(), 'P02'));
  resolveBodies(f);
  assert.equal(f.run('register').status, 0);
});

test('추적 이슈에는 계획 키와 Wave 대응이 있고 삭제되면 verify가 실패한다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const preview = f.run('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  assert.match(preview.stdout, /TRACKING_DRAFT_BEGIN[\s\S]*P01[\s\S]*남은 결정 항목/);
  const state = registerAll(f);
  const tracking = state.issues.find(issue => issue.title === '[Docs] fixture 계획 추적');
  assert.ok(tracking);
  assert.match(tracking.body, /\| Wave \| 계획 키 \| 이슈 \|/);
  for (const issue of f.plan.issues) assert.ok(tracking.body.includes(issue.key));
  assert.match(tracking.body, /남은 결정 항목/);
  const one = issueFor(f, state, 'P01'), two = issueFor(f, state, 'P02');
  const original = tracking.body;
  tracking.body = tracking.body.replace(one.url, 'SWAP_URL').replace(two.url, one.url).replace('SWAP_URL', two.url);
  f.save(state);
  const wrong = f.run('verify');
  assert.notEqual(wrong.status, 0, output(wrong));
  assert.match(output(wrong), /대응|불일치/);
  tracking.body = original;
  const labels = tracking.labels;
  tracking.labels = labels.filter(label => label.name !== f.plan.version);
  f.save(state);
  assert.match(output(f.run('verify')), /추적 이슈 라벨 누락/);
  tracking.labels = labels;
  f.save({ ...state, issues: state.issues.filter(issue => issue.number !== tracking.number) });
  const verified = f.run('verify');
  assert.notEqual(verified.status, 0, output(verified));
  assert.match(output(verified), /추적 이슈/);
});

function approvalToken(preview) {
  assert.equal(preview.status, 0, output(preview));
  const token = /^VERSION_LABEL_APPROVAL=([a-f0-9]{64})$/m.exec(preview.stdout)?.[1];
  assert.ok(token, output(preview));
  return token;
}

function fixtureWithMissingVersionLabels(t) {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  for (const issue of state.issues) issue.labels = issue.labels.filter(label => label.name !== f.plan.version);
  state.versionExists = false;
  f.save(state);
  return f;
}

test('미리보기 승인 값이 없으면 중단하고 그대로 승인하면 등록한다', (t) => {
  const f = registrationFixture(t);
  const preview = f.raw('register', '--dry-run');
  const token = approvalToken(preview);
  const before = f.state().calls.length;
  const denied = f.raw('register');
  assert.notEqual(denied.status, 0, output(denied));
  assert.ok(f.state().calls.slice(before).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
  const legacyStart = f.state().calls.length;
  const legacy = f.raw('register', '--approve-version-label', f.plan.version, '--approve-label-plan', token);
  assert.notEqual(legacy.status, 0, output(legacy));
  assert.match(output(legacy), /알 수 없거나 중복된 인자/);
  assert.equal(f.state().calls.length, legacyStart);
  const approved = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(approved.status, 0, output(approved));
  assert.match(output(approved), /본문을 자동 갱신하지 않는다/);
  assert.equal(f.state().issues.length, f.plan.issues.length);
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  assert.match(output(resumed), /PLAN_COMPLETE=1/);
});

test('첫 등록 미리보기 뒤 저장소 라벨이 삭제되면 원격 쓰기 전에 중단한다', (t) => {
  const f = registrationFixture(t);
  const preview = f.run('register', '--dry-run');
  const token = approvalToken(preview);
  const state = f.state(); state.versionExists = false; f.save(state);
  const before = state.calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /미리보기/);
  assert.ok(f.state().calls.slice(before).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
});

for (const duringCheck of [false, true]) test(`최초 상태 라벨이 ${duringCheck ? '승인 확인 직후' : '미리보기 뒤'} 삭제되면 새 승인 없이 생성하지 않는다`, t => {
  const f = registrationFixture(t, duringCheck ? { failTitle: '[Plugin] 기초' } : {});
  const ledger = path.join(f.dir, 'ledger.json');
  if (duringCheck) assert.notEqual(f.run('register').status, 0);
  const original = duringCheck ? readFileSync(ledger) : null;
  const preview = f.raw('register', '--dry-run');
  const token = approvalToken(preview);
  const state = f.state();
  if (duringCheck) state.removeStatusAfterLookup = true;
  else state.statusLabel = null;
  f.save(state);
  const result = f.raw('register', '--approve-label-plan', token);
  const after = f.state();
  assert.deepEqual(remoteWrites(after.calls.slice(state.calls.length)).map(call => call.args.slice(0, 3)), []);
  assert.equal(after.statusLabel, null);
  if (original) assert.deepEqual(readFileSync(ledger), original);
  else assert.equal(existsSync(ledger), false);
  assert.notEqual(result.status, 0, output(result));
  assert.match(result.stderr, /미리보기/);
  const refreshed = f.raw('register', '--dry-run');
  const newToken = approvalToken(refreshed);
  assert.notEqual(newToken, token);
  const plan = r => JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(r.stdout)[1]);
  assert.equal(plan(preview).createInitialStatusLabel, null);
  assert.equal(plan(refreshed).createInitialStatusLabel, 'status:open');
  if (!duringCheck) {
    const approved = f.raw('register', '--approve-label-plan', newToken);
    assert.match(output(approved), /본문을 자동 갱신하지 않는다/);
    assert.equal(f.state().statusLabel, 'status:open');
    assert.equal(createCalls(f.state()).length, f.plan.issues.length);
  }
});

test('재개 미리보기 뒤 복구 대상이 바뀌면 원격 쓰기 전에 중단한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  const preview = f.run('register', '--dry-run');
  const token = approvalToken(preview);
  const current = f.state();
  const issue = issueFor(f, current, 'P01');
  issue.labels = issue.labels.filter(label => label.name !== f.plan.version);
  f.save(current);
  const before = current.calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /미리보기/);
  assert.ok(f.state().calls.slice(before).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
});

test('실행 검사 뒤 새로 빠진 기존 이슈 라벨은 승인 없이 복구하지 않는다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  state.deleteVersionOnMilestones = true;
  f.save(state);
  const token = approvalToken(f.raw('register', '--dry-run'));
  const before = f.state().calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /라벨 계획이 승인된 미리보기와 다르다/);
  const calls = f.state().calls.slice(before);
  assert.ok(!calls.some(({ args }) => args[0] === 'label' && args[1] === 'create'));
  assert.ok(!calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--add-label')));
});

test('마일스톤 조회 중 라벨이 삭제되면 마일스톤 생성 전에 중단한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  state.milestones = state.milestones.filter(milestone => milestone.title !== '후반');
  f.save(state);
  const token = approvalToken(f.raw('register', '--dry-run'));
  const changed = f.state(); changed.deleteVersionOnMilestones = true; f.save(changed);
  const before = changed.calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  const calls = f.state().calls.slice(before);
  assert.ok(!calls.some(({ args }) => args[0] === 'api' && args.includes('POST')), JSON.stringify(calls));
  assert.ok(!calls.some(({ args }) => args[0] === 'issue' && ['edit', 'create'].includes(args[1])));
  assert.ok(!f.state().milestones.some(milestone => milestone.title === '후반'));
});

test('마일스톤 조회 중 라벨이 삭제되면 기존 이슈의 마일스톤 변경도 중단한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  const target = issueFor(f, state, 'P01'); target.milestone = null;
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')); ledger.entries.P01.milestoneDone = false;
  writeFileSync(ledgerFile, JSON.stringify(ledger)); f.save(state);
  const token = approvalToken(f.raw('register', '--dry-run'));
  const changed = f.state(); changed.deleteVersionOnMilestones = true; f.save(changed);
  const before = changed.calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  assert.ok(!f.state().calls.slice(before).some(({ args }) => args[0] === 'issue' && args[1] === 'edit'));
  assert.equal(issueFor(f, f.state(), 'P01').milestone, null);
});

test('승인된 복구 후 다른 이슈의 라벨이 빠지면 다음 복구 전에 중단한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  const first = issueFor(f, state, 'P01'), second = issueFor(f, state, 'P02'), other = issueFor(f, state, 'P03');
  for (const issue of [first, second]) issue.labels = issue.labels.filter(label => label.name !== f.plan.version);
  f.save(state);
  const token = approvalToken(f.raw('register', '--dry-run'));
  const changed = f.state(); changed.deleteVersionAfterRepair = other.number; f.save(changed);
  const before = changed.calls.length;
  const result = f.raw('register', '--approve-label-plan', token);
  assert.notEqual(result.status, 0, output(result));
  const repairs = f.state().calls.slice(before).filter(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--add-label'));
  assert.deepEqual(repairs.map(({ args }) => Number(args[2])), [first.number]);
  assert.ok(issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
  assert.ok(!issueFor(f, f.state(), 'P02').labels.some(label => label.name === f.plan.version));
});

test('재개 미리보기는 저장소에 존재하는 누락 라벨의 복구 대상을 읽기 전용으로 표시한다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  const targets = [issueFor(f, state, 'P01'), state.issues.find(issue => issue.title === '[Docs] fixture 계획 추적')];
  for (const issue of targets) issue.labels = issue.labels.filter(label => label.name !== f.plan.version);
  f.save(state);
  const before = state.calls.length;
  const preview = f.run('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const plan = JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(preview.stdout)?.[1] || 'null');
  assert.deepEqual(plan, { createInitialStatusLabel: null, label: f.plan.version, create: false, repairs: [{ key: 'P01', number: targets[0].number }, { key: 'tracking', number: targets[1].number }] });
  assert.ok(f.state().calls.slice(before).every(({ args }) => ['view', 'list', 'status'].includes(args[1])), JSON.stringify(f.state().calls.slice(before)));
  const result = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.equal(result.status, 0, output(result));
  for (const issue of targets) assert.ok(f.state().issues.find(item => item.number === issue.number).labels.some(label => label.name === f.plan.version));
});

test('완료 후 미리보기와 달라진 누락 라벨은 승인 불일치 시 미완료로 남는다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  registerAll(f);
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
  const preview = f.raw('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const state = f.state();
  const targets = [issueFor(f, state, 'P01'), state.issues.find(issue => issue.title === '[Docs] fixture 계획 추적')];
  for (const issue of targets) issue.labels = issue.labels.filter(label => label.name !== f.plan.version);
  f.save(state);
  const start = state.calls.length;
  const denied = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.notEqual(denied.status, 0, output(denied));
  assert.match(output(denied), /미리보기/);
  assert.ok(f.state().calls.slice(start).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  assert.deepEqual(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).sort(), ['P01', 'tracking']);
  const refreshed = f.raw('register', '--dry-run');
  assert.equal(refreshed.status, 0, output(refreshed));
  const recovered = f.raw('register', '--approve-label-plan', approvalToken(refreshed));
  assert.equal(recovered.status, 0, output(recovered));
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
  for (const issue of targets) assert.ok(f.state().issues.find(item => item.number === issue.number).labels.some(label => label.name === f.plan.version));
});

test('완료 후 라벨 조회 실패는 미완료로 남고 복구 후 완료된다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  registerAll(f);
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
  const preview = f.raw('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const state = f.state();
  const target = issueFor(f, state, 'P01');
  target.labels = target.labels.filter(label => label.name !== f.plan.version);
  state.failViewNumber = target.number;
  f.save(state);
  const start = state.calls.length;
  const failed = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.notEqual(failed.status, 0, output(failed));
  assert.match(output(failed), /HTTP 503/);
  assert.ok(f.state().calls.slice(start).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
  const status = f.run('status');
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  assert.ok(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).includes('P01'));
  const restored = f.state();
  delete restored.failViewNumber;
  f.save(restored);
  const recovered = f.run('register');
  assert.equal(recovered.status, 0, output(recovered));
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
  assert.ok(issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
});

test('삭제된 저장소 라벨의 재개는 생성 미리보기와 명시적 승인 전에 쓰지 않는다', (t) => {
  const f = fixtureWithMissingVersionLabels(t);
  const state = f.state();
  const before = state.calls.length;
  const preview = f.run('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const plan = JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(preview.stdout)?.[1] || 'null');
  assert.deepEqual(plan, { createInitialStatusLabel: null, label: f.plan.version, create: true, repairs: [...f.plan.issues.map(issue => ({ key: issue.key, number: issueFor(f, state, issue.key).number })), { key: 'tracking', number: state.issues.find(issue => issue.title === '[Docs] fixture 계획 추적').number }] });
  assert.ok(f.state().calls.slice(before).every(({ args }) => ['view', 'list', 'status'].includes(args[1])), JSON.stringify(f.state().calls.slice(before)));
  const start = f.state().calls.length;
  const denied = f.raw('register');
  assert.notEqual(denied.status, 0, output(denied));
  assert.ok(f.state().calls.slice(start).every(({ args }) => ['view', 'list', 'status'].includes(args[1])), JSON.stringify(f.state().calls.slice(start)));
  const token = approvalToken(preview);
  const wrongStart = f.state().calls.length;
  const wrong = f.raw('register', '--approve-label-plan', '0'.repeat(64));
  assert.notEqual(wrong.status, 0, output(wrong));
  assert.match(output(wrong), /미리보기/);
  assert.ok(f.state().calls.slice(wrongStart).every(({ args }) => ['view', 'list', 'status'].includes(args[1])));
  const approved = f.raw('register', '--approve-label-plan', token);
  assert.equal(approved.status, 0, output(approved));
  assert.ok(f.state().issues.every(issue => issue.labels.some(label => label.name === f.plan.version)));
});

test('첫 이슈 생성 실패 후 재개는 삭제된 버전 라벨의 승인을 요구한다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 기초' });
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  assert.equal(f.state().issues.length, 0);
  const state = f.state(); state.versionExists = false; f.save(state);
  const preview = f.run('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  assert.equal(JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(preview.stdout)[1]).create, true);
  const start = f.state().calls.length;
  const denied = f.raw('register');
  const calls = f.state().calls.slice(start);
  assert.notEqual(denied.status, 0, output(denied));
  assert.match(output(denied), /미리보기/);
  assert.ok(!calls.some(({ args }) => args[0] === 'label' && args[1] === 'create'));
  assert.ok(!calls.some(({ args }) => args[0] === 'issue' && args[1] === 'create'));
  const approved = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.notEqual(approved.status, 0, output(approved));
  assert.match(output(approved), /본문을 자동 갱신하지 않는다/);
  assert.ok(f.state().issues.every(issue => issue.labels.some(label => label.name === f.plan.version)));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
});

test('재개 승인 검사 후 삭제된 라벨을 이슈 생성 경로에서 무승인 생성하지 않는다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 확장' });
  assert.notEqual(f.run('register').status, 0);
  assert.ok(issueFor(f, f.state(), 'P01'));
  assert.equal(issueFor(f, f.state(), 'P02'), undefined);
  const preview = f.run('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  assert.equal(JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(preview.stdout)[1]).create, false);
  const token = approvalToken(preview);
  const state = f.state(); state.deleteVersionOnMilestones = true; f.save(state);
  const start = state.calls.length;
  const denied = f.raw('register', '--approve-label-plan', token);
  const calls = f.state().calls.slice(start);
  assert.notEqual(denied.status, 0, output(denied));
  assert.match(output(denied), /버전 라벨 생성 승인 필요|미리보기/);
  assert.ok(!calls.some(({ args }) => args[0] === 'label' && args[1] === 'create'));
  assert.equal(issueFor(f, f.state(), 'P02'), undefined);
  const refreshed = f.raw('register', '--dry-run');
  const approved = f.raw('register', '--approve-label-plan', approvalToken(refreshed));
  assert.notEqual(approved.status, 0, output(approved));
  assert.match(output(approved), /본문을 자동 갱신하지 않는다/);
  assert.ok(f.state().issues.every(issue => issue.labels.some(label => label.name === f.plan.version)));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
});

test('새 일반 이슈 라벨이 삭제되면 후속 쓰기와 무승인 복구를 중단한다', (t) => {
  const f = registrationFixture(t, { removeLabelAfterMilestone: '[Plugin] 기초' });
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  const state = f.state();
  assert.equal(state.issues.length, 1);
  assert.ok(!state.issues[0].labels.some(label => label.name === f.plan.version));
  assert.ok(!state.calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.some((arg, i) => arg === '--add-label' && args[i + 1] === f.plan.version)));
});

test('새 추적 이슈 라벨이 삭제되면 무승인 복구를 중단한다', (t) => {
  const f = registrationFixture(t, { removeTrackingLabelAfterCreate: true });
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  const state = f.state();
  const tracking = state.issues.find(issue => issue.title.startsWith('[Docs] '));
  assert.ok(tracking);
  assert.ok(!tracking.labels.some(label => label.name === f.plan.version));
  assert.ok(!state.calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.some((arg, i) => arg === '--add-label' && args[i + 1] === f.plan.version)));
});

for (const tracking of [false, true]) test(`생성 직후 라벨 조회 실패에도 ${tracking ? '추적' : '일반'} 이슈를 재생성 없이 재개한다`, (t) => {
  const title = tracking ? '[Docs] fixture 계획 추적' : '[Plugin] 기초';
  const f = registrationFixture(t, tracking ? { failTitle: title } : { versionExists: false, failLabelListAfterTitle: title });
  f.plan.trackingIssue = tracking; writeFileSync(f.file, JSON.stringify(f.plan));
  if (tracking) {
    assert.notEqual(f.run('register').status, 0);
    const state = f.state();
    Object.assign(state, { versionExists: false, denyVersion: true, failLabelListAfterTitle: title });
    f.save(state);
  }
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  const remote = f.state().issues.find(issue => issue.title === title);
  assert.ok(remote, output(first));
  const ledger = JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8'));
  const entry = tracking ? ledger.tracking : ledger.entries.P01;
  assert.equal(entry.state, 'created');
  assert.equal(entry.number, remote.number);
  assert.equal(entry.url, remote.url);
  const state = f.state(); state.denyVersion = false; f.save(state);
  const retry = f.run('register');
  assert.notEqual(retry.status, 0, output(retry));
  assert.match(output(retry), /본문을 자동 갱신하지 않는다/);
  assert.ok(f.state().issues.every(issue => issue.labels.some(label => label.name === f.plan.version)));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  assert.equal(f.state().issues.filter(issue => issue.title === title).length, 1);
});

for (const tracking of [false, true]) test(`생성 직후 라벨 목록 조회 실패 후 ${tracking ? '추적' : '일반'} 이슈 라벨 누락을 감지한다`, (t) => {
  const title = tracking ? '[Docs] fixture 계획 추적' : '[Plugin] 기초';
  const f = registrationFixture(t, tracking ? { failTitle: title } : {
    versionExists: false, denyVersion: true, failLabelListAfterTitle: title, removeLabelAfterMilestone: title,
  });
  f.plan.trackingIssue = tracking; writeFileSync(f.file, JSON.stringify(f.plan));
  if (tracking) {
    assert.notEqual(f.run('register').status, 0);
    const state = f.state();
    Object.assign(state, { versionExists: false, denyVersion: true, failLabelListAfterTitle: title, removeTrackingLabelAfterCreate: true });
    f.save(state);
  }
  const start = f.state().calls.length;
  const result = f.run('register');
  const state = f.state();
  assert.notEqual(result.status, 0, output(result));
  assert.ok(!state.calls.slice(start).some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.some((arg, index) => arg === '--add-label' && args[index + 1] === f.plan.version)), output(result));
  if (!tracking) assert.equal(state.issues.length, 1, output(result));
  assert.match(output(result), /라벨 계획이 승인된 미리보기와 다르다/);
});

for (const mode of ['일반 누락', '추적 누락', '조회 실패']) test(`마지막 이슈 확인 후 ${mode}이면 완료로 표시하지 않는다`, (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  const tracking = state.issues.find(issue => issue.title.startsWith('[Docs] '));
  const target = mode === '추적 누락' ? tracking : issueFor(f, state, 'P01');
  state.removeAfterLastCheck = { trigger: tracking.number, target: target.number, ledger: path.join(f.dir, 'ledger.json'), failView: mode === '조회 실패' };
  f.save(state);
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  const status = f.run('status');
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m);
  assert.ok(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).includes(mode === '추적 누락' ? 'tracking' : 'P01'));
  if (mode !== '조회 실패') assert.ok(!f.state().issues.find(issue => issue.number === target.number).labels.some(label => label.name === f.plan.version));
});

for (const mode of ['저장 실패', '프로세스 중단']) test(`최종 라벨 확인 중 ${mode}에도 이전 완료 상태가 남지 않는다`, (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  const tracking = state.issues.find(issue => issue.title.startsWith('[Docs] '));
  const target = issueFor(f, state, 'P01');
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const marker = path.join(f.root, 'final-check');
  state.removeAfterLastCheck = { trigger: tracking.number, target: target.number, ledger: ledgerFile, marker, killParent: mode === '프로세스 중단' };
  f.save(state);
  const preview = f.raw('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  if (mode === '저장 실패') {
    const preload = path.join(f.root, 'fail-final-save.cjs');
    writeFileSync(preload, `
      const fs = require('node:fs');
      const rename = fs.renameSync;
      fs.renameSync = function (from, to) {
        if (to === ${JSON.stringify(ledgerFile)} && fs.existsSync(${JSON.stringify(marker)})) throw new Error('injected final ledger save failure');
        return rename.apply(this, arguments);
      };
    `);
    f.env.NODE_OPTIONS = `--require=${preload}`;
  }
  const result = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.ok(existsSync(marker), '최종 라벨 확인에 도달하지 않았다');
  if (mode === '저장 실패') {
    assert.notEqual(result.status, 0, output(result));
    assert.match(output(result), /injected final ledger save failure/);
  } else assert.equal(result.signal, 'SIGKILL', output(result));
  assert.ok(!issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  assert.ok(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).includes('P01'));
});

test('최종 확인 전 무효화 저장이 실패해도 오래된 완료 상태를 보고하지 않는다', (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  const tracking = state.issues.find(issue => issue.title.startsWith('[Docs] '));
  const target = issueFor(f, state, 'P01');
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const beforeFinalSave = path.join(f.root, 'before-final-save');
  const finalCheck = path.join(f.root, 'final-check');
  state.removeAfterLastCheck = { trigger: tracking.number, target: target.number, ledger: ledgerFile, beforeFinalSave, marker: finalCheck };
  f.save(state);
  const preview = f.raw('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const preload = path.join(f.root, 'fail-invalidation.cjs');
  writeFileSync(preload, `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = function (from, to) {
      if (to === ${JSON.stringify(ledgerFile)} && fs.existsSync(${JSON.stringify(beforeFinalSave)})) {
        const ledger = JSON.parse(fs.readFileSync(from, 'utf8'));
        if (Object.values(ledger.entries).every(entry => entry.versionLabelDone === false) && ledger.tracking?.versionLabelDone === false) throw new Error('injected invalidation failure');
      }
      return rename.apply(this, arguments);
    };
  `);
  f.env.NODE_OPTIONS = `--require=${preload}`;
  const result = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.ok(existsSync(beforeFinalSave));
  assert.ok(!existsSync(finalCheck));
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /injected invalidation failure/);
  assert.ok(!issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  delete f.env.NODE_OPTIONS;
  const recovered = f.run('register');
  assert.equal(recovered.status, 0, output(recovered));
  assert.ok(issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
});

for (const target of ['P01', 'tracking']) test(`완료 ledger 이후 ${target} 원격 라벨이 제거되면 status는 미완료다`, (t) => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f);
  const issue = target === 'tracking' ? state.issues.find(item => item.title.startsWith('[Docs] ')) : issueFor(f, state, target);
  issue.labels = issue.labels.filter(label => label.name !== f.plan.version); f.save(state);
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  assert.ok(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).includes(target), output(status));
  assert.match(output(status), /라벨 누락/);
});

test('등록은 별도 라벨 확인 표식을 만들지 않고 원격 라벨을 복구한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  const issue = issueFor(f, state, 'P01');
  issue.labels = issue.labels.filter(label => label.name !== f.plan.version); f.save(state);
  const preview = f.raw('register', '--dry-run');
  assert.equal(preview.status, 0, output(preview));
  const preload = path.join(f.root, 'deny-label-marker.cjs');
  writeFileSync(preload, `
    const fs = require('node:fs');
    const write = fs.writeFileSync;
    fs.writeFileSync = function (file) {
      if (String(file).endsWith('.label-check-pending')) throw new Error('marker creation denied');
      return write.apply(this, arguments);
    };
  `);
  f.env.NODE_OPTIONS = `--require=${preload}`;
  const result = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.equal(result.status, 0, output(result));
  assert.ok(issueFor(f, f.state(), 'P01').labels.some(label => label.name === f.plan.version));
  assert.match(f.run('status').stdout, /^PLAN_COMPLETE=1$/m);
});

test('완료 ledger 이후 원격 조회 실패는 status에서 미완료와 사유를 보고한다', (t) => {
  const f = registrationFixture(t);
  const state = registerAll(f);
  state.failViewNumber = issueFor(f, state, 'P01').number; f.save(state);
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /^PLAN_COMPLETE=0$/m, output(status));
  assert.ok(JSON.parse(/^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout)[1]).includes('P01'), output(status));
  assert.match(output(status), /조회 실패/);
});

test('버전 라벨 생성 권한이 없으면 등록 실패를 노출한다', (t) => {
  const f = registrationFixture(t, { denyVersion: true, versionExists: false });
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const result = f.run('register');
  const state = f.state();
  assert.ok(state.calls.some(({ args }) => args[0] === 'label' && args[1] === 'create' && args.includes(f.plan.version)));
  assert.notEqual(result.status, 0, output(result));
  const status = f.run('status');
  assert.ok(status.status !== 0 || /PLAN_COMPLETE=0/.test(status.stdout), output(status));
});

test('버전 라벨 생성 권한 복구 후 재실행하여 기존 이슈를 복구한다', (t) => {
  const f = registrationFixture(t, { denyVersion: true, versionExists: false });
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  const before = f.state();
  assert.ok(before.calls.some(({ args }) => args[0] === 'label' && args[1] === 'create' && args.includes(f.plan.version)));
  assert.ok(before.issues.length > 0);
  assert.deepEqual(before.issues.filter(issue => issue.labels.some(label => label.name === f.plan.version)).map(issue => issue.title), []);
  const numbers = new Map(before.issues.map(issue => [issue.title, issue.number]));
  before.denyVersion = false;
  f.save(before);
  const recovered = f.run('register');
  assert.notEqual(recovered.status, 0, output(recovered));
  assert.match(output(recovered), /본문을 자동 갱신하지 않는다/);
  assert.ok(f.state().issues.every(issue => issue.labels.some(label => label.name === f.plan.version)));
  assert.ok(!f.state().calls.some(({ args }) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')));
  resolveBodies(f);
  const resumed = f.run('register');
  assert.equal(resumed.status, 0, output(resumed));
  const after = f.state();
  assert.equal(after.issues.length, f.plan.issues.length + 1);
  assert.deepEqual(after.issues.filter(issue => !issue.labels.some(label => label.name === f.plan.version)).map(issue => issue.title), []);
  for (const issue of after.issues) if (numbers.has(issue.title)) assert.equal(issue.number, numbers.get(issue.title));
  for (const issue of after.issues) assert.equal(createCalls(after).filter(({ args }) => args.includes(issue.title)).length, 1);
  const verified = f.run('verify');
  assert.equal(verified.status, 0, output(verified));
});

test('누락 라벨 복구 권한이 없으면 재등록을 완료로 보고하지 않는다', (t) => {
  const f = fixtureWithMissingVersionLabels(t);
  const state = f.state(); state.denyVersion = true; f.save(state);
  const verified = f.run('verify');
  assert.notEqual(verified.status, 0, output(verified));
  for (const issue of f.plan.issues) assert.ok(output(verified).includes(`${issue.key}: 라벨 누락 ${f.plan.version}`), output(verified));
  assert.ok(output(verified).includes(`추적 이슈 라벨 누락 ${f.plan.version}`), output(verified));
  const retry = f.run('register');
  assert.notEqual(retry.status, 0, output(retry));
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /PLAN_COMPLETE=0/);
  const pending = /^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout);
  assert.ok(pending, output(status));
  assert.deepEqual(JSON.parse(pending[1]).sort(), [...f.plan.issues.map(issue => issue.key), 'tracking'].sort());
});

test('버전 라벨 확인 후 ledger 저장에 실패하면 완료로 표시하지 않는다', (t) => {
  const f = registrationFixture(t);
  registerAll(f);
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const firstKey = Object.keys(JSON.parse(readFileSync(ledgerFile, 'utf8')).entries)[0];
  const marker = path.join(f.root, 'ledger-save-failed');
  const preload = path.join(f.root, 'fail-ledger-save.cjs');
  writeFileSync(preload, `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = function (from, to) {
      if (to === ${JSON.stringify(ledgerFile)} && !fs.existsSync(${JSON.stringify(marker)})) {
        const ledger = JSON.parse(fs.readFileSync(from, 'utf8'));
        const confirmed = Object.values(ledger.entries).filter(entry => entry.versionLabelDone === true);
        if (confirmed.length === 1) {
          fs.writeFileSync(${JSON.stringify(marker)}, 'failed');
          throw new Error('injected ledger save failure');
        }
      }
      return rename.apply(this, arguments);
    };
  `);
  f.env.NODE_OPTIONS = `--require=${preload}`;
  const retry = f.run('register');
  assert.ok(existsSync(marker), '버전 라벨 확인 후 저장 실패가 주입되지 않았다');
  assert.notEqual(retry.status, 0, output(retry));
  assert.match(output(retry), /injected ledger save failure/);
  assert.match(retry.stdout, /^PLAN_COMPLETE=0$/m, output(retry));
  assert.doesNotMatch(retry.stdout, /^PLAN_COMPLETE=1$/m, output(retry));
  const status = f.run('status');
  assert.equal(status.status, 0, output(status));
  assert.match(status.stdout, /PLAN_COMPLETE=0/);
  const pending = /^VERSION_LABEL_PENDING=(.*)$/m.exec(status.stdout);
  assert.ok(pending, output(status));
  assert.ok(JSON.parse(pending[1]).includes(firstKey), output(status));
});

test('재등록은 일반 이슈와 추적 이슈의 누락된 버전 라벨을 복구하고 중복 생성하지 않는다', (t) => {
  const f = fixtureWithMissingVersionLabels(t);
  const before = f.state();
  const numbers = before.issues.map(issue => issue.number).sort((a, b) => a - b);
  assert.equal(numbers.length, f.plan.issues.length + 1);
  const recovered = f.run('register');
  assert.equal(recovered.status, 0, output(recovered));
  const after = f.state();
  assert.deepEqual(after.issues.filter(issue => !issue.labels.some(label => label.name === f.plan.version)).map(issue => issue.title), []);
  assert.equal(f.run('verify').status, 0);
  const repeated = f.run('register');
  assert.equal(repeated.status, 0, output(repeated));
  const final = f.state();
  assert.deepEqual(final.issues.map(issue => issue.number).sort((a, b) => a - b), numbers);
  assert.equal(createCalls(final).length, createCalls(before).length);
  assert.deepEqual(final.issues.filter(issue => !issue.labels.some(label => label.name === f.plan.version)).map(issue => issue.title), []);
  assert.match(f.run('status').stdout, /PLAN_COMPLETE=1/);
});

test('추적 이슈의 확정 생성 실패는 다시 실행하면 재개한다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Docs] fixture 계획 추적' });
  f.plan.trackingIssue = true;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  resolveBodies(f);
  const second = f.run('register');
  assert.equal(second.status, 0, output(second));
  assert.equal(f.state().issues.filter(issue => issue.title === '[Docs] fixture 계획 추적').length, 1);
  assert.match(f.run('status').stdout, /PLAN_COMPLETE=1/);
});

test('생성 응답이 불확실하면 제목 검색 없이 재생성하지 않는다', (t) => {
  const f = registrationFixture(t, { uncertainTitle: '[Plugin] 연결' });
  const first = f.run('register'); assert.notEqual(first.status, 0, output(first));
  assert.match(output(first), /CREATE_UNCERTAIN|불확실/);
  const before = f.state(); assert.ok(issueFor(f, before, 'P03'));
  const second = f.run('register');
  const after = f.state();
  assert.equal(after.issues.filter(({ title }) => title === titleFor(f, 'P03')).length, 1);
  assert.equal(createCalls(after).filter(({ args }) => args.includes(titleFor(f, 'P03'))).length, 1);
  const newCalls = after.calls.slice(before.calls.length);
  assert.ok(newCalls.some(({ args }) => args[0] === 'issue' && args[1] === 'list' && args.includes('--search')), output(second));
});

test('불확실한 이슈를 채택하면 최초 본문과 관계를 보존하며 중복 생성 없이 재개한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const remote = issueFor(f, f.state(), 'P03');
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const initialBody = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03.initialBody;
  const before = f.state().calls.length;
  const resolved = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(resolved.status, 0, output(resolved));
  const entry = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03;
  assert.equal(entry.initialBody, initialBody);
  assert.ok(f.state().calls.slice(before).filter(call => call.args[0] === 'issue' && call.args[1] === 'view').every(call => call.repositoryLocked));
  const resumed = resumeAfterManualRelations(f); assert.equal(resumed.status, 0, output(resumed));
  const state = f.state();
  assert.equal(createCalls(state).filter(call => call.args.includes(remote.title)).length, 1);
  assert.ok(issueFor(f, state, 'P03').blockedBy.includes(issueFor(f, state, 'P02').number));
  assert.ok(issueFor(f, state, 'P04').blockedBy.includes(remote.number));
  const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
});

test('불확실한 이슈 채택 후 누락 버전 라벨은 미리보고 승인한 뒤 복구한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const state = f.state(), remote = issueFor(f, state, 'P03');
  remote.labels = remote.labels.filter(label => label.name !== f.plan.version);
  f.save(state);
  const adopted = f.raw('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(adopted.status, 0, output(adopted));
  const preview = f.raw('register', '--dry-run');
  const plan = JSON.parse(/^VERSION_LABEL_PLAN=(.*)$/m.exec(preview.stdout)?.[1] || 'null');
  assert.ok(plan.repairs.some(item => item.key === 'P03' && item.number === remote.number));
  const denied = f.raw('register');
  assert.notEqual(denied.status, 0, output(denied));
  assert.ok(!issueFor(f, f.state(), 'P03').labels.some(label => label.name === f.plan.version));
  const approved = f.raw('register', '--approve-label-plan', approvalToken(preview));
  assert.ok(issueFor(f, f.state(), 'P03').labels.some(label => label.name === f.plan.version), output(approved));
  const resumed = resumeAfterManualRelations(f);
  assert.equal(resumed.status, 0, output(resumed));
  assert.match(f.raw('status').stdout, /PLAN_COMPLETE=1/);
  assert.equal(createCalls(f.state()).filter(call => call.args.includes(remote.title)).length, 1);
});

test('attribution이 있는 불확실 생성은 채택 후 실제 전송 본문을 보존하며 재개한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  const body = path.join(f.dir, 'P03.md');
  writeFileSync(body, readFileSync(body, 'utf8').replace('작업이 필요하다.', '작업이 필요하다.\n\nGenerated with Claude Code'));
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  assert.match(output(first), /CREATE_UNCERTAIN/);
  const created = issueFor(f, f.state(), 'P03');
  assert.ok(created);
  assert.doesNotMatch(created.body, /Generated with Claude Code/);
  const resolved = f.run('resolve', 'P03', '--adopt', String(created.number));
  assert.equal(resolved.status, 0, output(resolved));
  const resumed = resumeAfterManualRelations(f);
  assert.equal(resumed.status, 0, output(resumed));
  const state = f.state();
  assert.equal(createCalls(state).filter(call => call.args.includes(created.title)).length, 1);
  assert.ok(issueFor(f, state, 'P03').blockedBy.includes(issueFor(f, state, 'P02').number));
  assert.ok(issueFor(f, state, 'P04').blockedBy.includes(created.number));
  const verified = f.run('verify');
  assert.equal(verified.status, 0, output(verified));
});

test('불확실한 본문 불일치는 ledger를 보존하며 원상 복구 후 채택을 재시도한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const ledgerFile = path.join(f.dir, 'ledger.json'), originalLedger = readFileSync(ledgerFile);
  const state = f.state(), remote = issueFor(f, state, 'P03'), originalBody = remote.body;
  remote.body += '\n사용자 편집\n'; f.save(state);
  const rejected = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.notEqual(rejected.status, 0, output(rejected));
  assert.match(output(rejected), /원격 본문/);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  const restored = f.state(); issueFor(f, restored, 'P03').body = originalBody; f.save(restored);
  assert.equal(f.run('resolve', 'P03', '--adopt', String(remote.number)).status, 0);
  const registered = resumeAfterManualRelations(f); assert.equal(registered.status, 0, output(registered));
  assert.equal(f.run('verify').status, 0);
  assert.equal(createCalls(f.state()).filter(call => call.args.includes(remote.title)).length, 1);
});

const remoteWrites = (calls) => calls.filter(({ args, graphql }) => ['label create', 'label edit', 'label delete', 'issue edit', 'issue create'].includes(args.slice(0, 2).join(' ')) || /^mutation\b/.test(graphql?.query || '') || (args[0] === 'api' && args[1] !== 'graphql' && args.some((arg, i) => ['-X', '--method'].includes(arg) && !['GET', 'HEAD'].includes(args[i + 1]))));
const statusOf = (f, key) => issueFor(f, f.state(), key).labels.map(label => label.name).filter(name => name.startsWith('status:'));

test('상태 라벨이 없는 불확실 이슈는 원격 쓰기 없이 채택을 멈추고 status:open 수동 복구를 안내한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결', malformedMissingStatus: true });
  assert.notEqual(f.run('register').status, 0);
  const state = f.state(), remote = issueFor(f, state, 'P03');
  assert.ok(!remote.labels.some(label => label.name.startsWith('status:')));
  state.authStatus = "  - Token scopes: 'repo', 'project'"; f.save(state);
  const ledgerFile = path.join(f.dir, 'ledger.json'), originalLedger = readFileSync(ledgerFile), before = state.calls.length;
  const rejected = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.notEqual(rejected.status, 0, output(rejected));
  assert.ok(output(rejected).includes(`gh issue edit ${remote.number} --repo github.com/fixture/example --add-label status:open`), output(rejected));
  assert.deepEqual(remoteWrites(f.state().calls.slice(before)), []);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  assert.deepEqual(statusOf(f, 'P03'), []);
  const manual = f.state(); issueFor(f, manual, 'P03').labels.push({ name: 'status:open' }); f.save(manual);
  const adopted = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(adopted.status, 0, output(adopted));
  assert.deepEqual(statusOf(f, 'P03'), ['status:open']);
  assert.equal(JSON.parse(readFileSync(path.join(f.dir, 'ledger.json'), 'utf8')).entries.P03.number, remote.number);
  const registered = resumeAfterManualRelations(f); assert.equal(registered.status, 0, output(registered));
  const broken = f.state(); issueFor(f, broken, 'P03').labels = issueFor(f, broken, 'P03').labels.filter(label => label.name !== 'status:open'); f.save(broken);
  const verifyMissing = f.run('verify'); assert.notEqual(verifyMissing.status, 0, output(verifyMissing)); assert.match(output(verifyMissing), /상태 라벨/);
  const repaired = f.state(); issueFor(f, repaired, 'P03').labels.push({ name: 'status:open' }); f.save(repaired);
  const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
  const project = f.run('project', '--name', '계획'); assert.equal(project.status, 0, output(project));
  const sync = f.run('sync'); assert.equal(sync.status, 0, output(sync));
  assert.equal(createCalls(f.state()).filter(call => call.args.includes(remote.title)).length, 1);
});

test('채택 중 다른 작업자가 상태 라벨을 붙여도 그 라벨을 건드리지 않고 ledger를 확정하지 않는다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결', malformedMissingStatus: true });
  assert.notEqual(f.run('register').status, 0);
  const ledgerFile = path.join(f.dir, 'ledger.json'), originalLedger = readFileSync(ledgerFile);
  const state = f.state(), remote = issueFor(f, state, 'P03'), before = state.calls.length;
  state.concurrentStatus = { number: remote.number, label: 'status:review' }; f.save(state);
  const rejected = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.notEqual(rejected.status, 0, output(rejected));
  assert.deepEqual(remoteWrites(f.state().calls.slice(before)), []);
  assert.deepEqual(statusOf(f, 'P03'), ['status:review']);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  assert.match(output(rejected), /수동/);
  const adopted = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(adopted.status, 0, output(adopted));
  assert.deepEqual(statusOf(f, 'P03'), ['status:review']);
});

test('채택은 유효한 현재 상태를 보존하고 중복 또는 알 수 없는 상태를 거부한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const ledgerFile = path.join(f.dir, 'ledger.json'), originalLedger = readFileSync(ledgerFile);
  const state = f.state(), remote = issueFor(f, state, 'P03');
  for (const labels of [['status:open', 'status:review'], ['status:unknown']]) {
    remote.labels = labels.map(name => ({ name })); f.save(state);
    const rejected = f.run('resolve', 'P03', '--adopt', String(remote.number));
    assert.notEqual(rejected.status, 0, output(rejected)); assert.match(output(rejected), /상태 라벨/);
    assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  }
  remote.labels = [{ name: 'status:review' }]; f.save(state);
  const adopted = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(adopted.status, 0, output(adopted));
  assert.deepEqual(issueFor(f, f.state(), 'P03').labels, [{ name: 'status:review' }]);
});

for (const scenario of ['채택 전 편집', '채택 후 편집']) {
  test(`attribution이 있는 불확실 생성에서 ${scenario} 본문은 덮어쓰지 않는다`, (t) => {
    const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
    const body = path.join(f.dir, 'P03.md');
    writeFileSync(body, readFileSync(body, 'utf8').replace('작업이 필요하다.', '작업이 필요하다.\n\nGenerated with Claude Code'));
    assert.notEqual(f.run('register').status, 0);
    const state = f.state(), remote = issueFor(f, state, 'P03');
    if (scenario === '채택 전 편집') { remote.body += '\n사용자 편집\n'; f.save(state); }
    const resolved = f.run('resolve', 'P03', '--adopt', String(remote.number));
    if (scenario === '채택 전 편집') {
      assert.notEqual(resolved.status, 0, output(resolved));
      assert.match(output(resolved), /원격 본문/);
      return;
    }
    assert.equal(resolved.status, 0, output(resolved));
    const changed = f.state(); issueFor(f, changed, 'P03').body += '\n사용자 편집\n'; f.save(changed);
    const before = f.state(), expectedBody = issueFor(f, before, 'P03').body;
    const resumed = f.run('register');
    assert.notEqual(resumed.status, 0, output(resumed));
    assert.match(output(resumed), /원격 본문이 변경되어 관계를 자동 연결하지 않는다/);
    const after = f.state();
    assert.equal(issueFor(f, after, 'P03').body, expectedBody);
    assert.equal(issueFor(f, after, 'P04'), undefined);
    assert.equal(createCalls(after).filter(call => call.args.includes(remote.title)).length, 1);
    assert.ok(!after.calls.slice(before.calls.length).some(call => call.args[0] === 'issue' && call.args[1] === 'edit' && call.args[2] === String(remote.number)));
  });
}

for (const stage of ['채택 전', '채택 후']) {
  test(`이전 ledger를 ${stage} 정리하고 관계 실패 후 재개한다`, (t) => {
    const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
    assert.notEqual(f.run('register').status, 0);
    const remote = issueFor(f, f.state(), 'P03');
    const ledgerFile = path.join(f.dir, 'ledger.json');
    if (stage === '채택 후') assert.equal(f.run('resolve', 'P03', '--adopt', String(remote.number)).status, 0);
    const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    ledger.entries.P03.initialBody = remote.body.replace('작업이 필요하다.', '작업이 필요하다.\nGenerated with Claude Code');
    writeFileSync(ledgerFile, JSON.stringify(ledger));
    if (stage === '채택 전') {
      const resolved = f.run('resolve', 'P03', '--adopt', String(remote.number));
      assert.equal(resolved.status, 0, output(resolved));
      assert.equal(JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03.initialBody, remote.body);
    }
    const failing = f.state(); failing.failLinkTitle = remote.title; f.save(failing);
    const interrupted = f.run('register');
    assert.notEqual(interrupted.status, 0, output(interrupted));
    const pending = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03;
    assert.equal(pending.initialBody, remote.body);
    assert.equal(pending.relationsPending, true);
    assert.equal(issueFor(f, f.state(), 'P04'), undefined);
    const retryState = f.state(); delete retryState.failLinkTitle; f.save(retryState);
    const resumed = resumeAfterManualRelations(f);
    assert.equal(resumed.status, 0, output(resumed));
    const final = f.state();
    assert.equal(createCalls(final).filter(call => call.args.includes(remote.title)).length, 1);
    assert.ok(issueFor(f, final, 'P03').blockedBy.includes(issueFor(f, final, 'P02').number));
    assert.ok(issueFor(f, final, 'P04').blockedBy.includes(remote.number));
    assert.equal(f.run('verify').status, 0);
  });
}

for (const edit of ['일반 편집', 'attribution 추가 편집']) {
  test(`이전 ledger의 ${edit}은 정리하지 않고 재개를 막는다`, (t) => {
    const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
    assert.notEqual(f.run('register').status, 0);
    const state = f.state(), remote = issueFor(f, state, 'P03');
    const ledgerFile = path.join(f.dir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    const original = remote.body.replace('작업이 필요하다.', '작업이 필요하다.\nGenerated with Claude Code');
    ledger.entries.P03.initialBody = original;
    writeFileSync(ledgerFile, JSON.stringify(ledger));
    remote.body += edit === '일반 편집' ? '\n사용자 편집\n' : 'Generated with Claude Code\n';
    f.save(state);
    const resolved = f.run('resolve', 'P03', '--adopt', String(remote.number));
    assert.notEqual(resolved.status, 0, output(resolved));
    assert.match(output(resolved), /원격 본문/);
    assert.equal(JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03.initialBody, original);
    const before = f.state();
    const resumed = f.run('register');
    assert.notEqual(resumed.status, 0, output(resumed));
    assert.match(output(resumed), /CREATE_UNCERTAIN/);
    const after = f.state();
    assert.equal(issueFor(f, after, 'P03').body, remote.body);
    assert.equal(issueFor(f, after, 'P04'), undefined);
    assert.ok(!after.calls.slice(before.calls.length).some(call => call.args[0] === 'issue' && call.args[1] === 'edit' && call.args[2] === String(remote.number)));
  });
}

test('원격 본문이 이전 ledger 원본과 같으면 attribution을 보존한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const state = f.state(), remote = issueFor(f, state, 'P03');
  const original = remote.body.replace('작업이 필요하다.', '작업이 필요하다.\nGenerated with Claude Code');
  remote.body = original; f.save(state);
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
  ledger.entries.P03.initialBody = original;
  writeFileSync(ledgerFile, JSON.stringify(ledger));
  const resolved = f.run('resolve', 'P03', '--adopt', String(remote.number));
  assert.equal(resolved.status, 0, output(resolved));
  assert.equal(JSON.parse(readFileSync(ledgerFile, 'utf8')).entries.P03.initialBody, original);
  const resumed = resumeAfterManualRelations(f);
  assert.equal(resumed.status, 0, output(resumed));
  assert.match(issueFor(f, f.state(), 'P03').body, /Generated with Claude Code/);
});

test('creating 상태의 관계 없는 이슈도 채택 후 재개한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 기초' });
  assert.notEqual(f.run('register').status, 0);
  const remote = issueFor(f, f.state(), 'P01');
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
  ledger.entries.P01.state = 'creating'; writeFileSync(ledgerFile, JSON.stringify(ledger));
  const resolved = f.run('resolve', 'P01', '--adopt', String(remote.number));
  assert.equal(resolved.status, 0, output(resolved));
  const resumed = resumeAfterManualRelations(f); assert.equal(resumed.status, 0, output(resumed));
  assert.equal(createCalls(f.state()).filter(call => call.args.includes(remote.title)).length, 1);
  assert.equal(f.run('verify').status, 0);
});

test('원격 미생성을 확인하고 폐기하면 재생성한다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 연결', failMessage: 'connection reset' });
  assert.notEqual(f.run('register').status, 0);
  assert.equal(issueFor(f, f.state(), 'P03'), undefined);
  const discarded = f.run('resolve', 'P03', '--discard'); assert.equal(discarded.status, 0, output(discarded));
  const resumed = resumeAfterManualRelations(f); assert.equal(resumed.status, 0, output(resumed));
  assert.ok(issueFor(f, f.state(), 'P03'));
  assert.equal(createCalls(f.state()).filter(call => call.args.includes(titleFor(f, 'P03'))).length, 2);
});

test('잘못된 채택과 CLI 인자는 ledger 바이트를 바꾸지 않는다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const ledgerFile = path.join(f.dir, 'ledger.json');
  const original = readFileSync(ledgerFile);
  const state = f.state(), remote = issueFor(f, state, 'P03'), number = String(remote.number);
  for (const [field, value] of [['title', '[Plugin] 다른 제목'], ['url', `https://github.com/other/repo/issues/${number}`], ['number', 999]]) {
    const saved = remote[field]; remote[field] = value; f.save(state);
    const result = f.run('resolve', 'P03', '--adopt', number);
    assert.notEqual(result.status, 0, output(result)); assert.deepEqual(readFileSync(ledgerFile), original);
    remote[field] = saved;
  }
  f.save(state);
  const used = issueFor(f, state, 'P02').number;
  for (const args of [
    ['P03', '--adopt', String(used)], ['P03', '--adopt', '9999'], ['P99', '--discard'], ['P02', '--discard'],
    ['P03', '--adopt'], ['P03', '--adopt', '--discard'], ['P03', '--discard', '--adopt', number],
    ['P03', '--adopt', '0'], ['P03', '--adopt', '1.5'], ['P03', '--adopt', '9007199254740992'], ['P03'],
  ]) {
    const result = f.run('resolve', ...args);
    assert.notEqual(result.status, 0, output(result)); assert.deepEqual(readFileSync(ledgerFile), original);
  }
  writeFileSync(f.file, JSON.stringify({ ...f.plan, version: 'version:2.0.0' }));
  assert.notEqual(f.run('resolve', 'P03', '--discard').status, 0);
  assert.deepEqual(readFileSync(ledgerFile), original);
});

test('불확실한 추적 이슈는 본문이 맞지 않거나 상태 라벨이 없으면 원격과 기록을 그대로 두고 수동 복구 뒤 채택한다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Docs] fixture 계획 추적', malformedMissingStatus: true });
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  assert.notEqual(f.run('register').status, 0);
  const state = f.state(), remote = state.issues.find(issue => issue.title === '[Docs] fixture 계획 추적');
  const ledgerFile = path.join(f.dir, 'ledger.json'), originalLedger = readFileSync(ledgerFile), originalBody = remote.body;
  const statusLabels = () => f.state().issues.find(issue => issue.number === remote.number).labels.map(label => label.name).filter(name => name.startsWith('status:'));
  remote.body += '\n사용자 편집\n'; f.save(state);
  let result = f.run('resolve', 'tracking', '--adopt', String(remote.number));
  assert.notEqual(result.status, 0, output(result)); assert.match(output(result), /원격 본문/);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  assert.deepEqual(statusLabels(), []);
  remote.body = originalBody; f.save(state);
  const before = f.state().calls.length;
  result = f.run('resolve', 'tracking', '--adopt', String(remote.number));
  assert.notEqual(result.status, 0, output(result)); assert.match(output(result), /--add-label status:open/);
  assert.deepEqual(remoteWrites(f.state().calls.slice(before)), []);
  assert.deepEqual(readFileSync(ledgerFile), originalLedger);
  assert.deepEqual(statusLabels(), []);
  remote.labels.push({ name: 'status:open' }); f.save(state);
  result = f.run('resolve', 'tracking', '--adopt', String(remote.number)); assert.equal(result.status, 0, output(result));
  assert.deepEqual(statusLabels(), ['status:open']);
  result = resumeAfterManualRelations(f); assert.equal(result.status, 0, output(result));
  result = f.run('verify'); assert.equal(result.status, 0, output(result));
});

test('불확실한 추적 이슈는 채택 또는 폐기 후 재개한다', (t) => {
  for (const action of ['adopt', 'discard']) {
    const f = registrationFixture(t, action === 'adopt' ? { malformedTitle: '[Docs] fixture 계획 추적' } : { failTitle: '[Docs] fixture 계획 추적', failMessage: 'connection reset' });
    f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
    assert.notEqual(f.run('register').status, 0);
    const tracking = f.state().issues.find(issue => issue.title === '[Docs] fixture 계획 추적');
    const resolved = f.run('resolve', 'tracking', ...(action === 'adopt' ? ['--adopt', String(tracking.number)] : ['--discard']));
    assert.equal(resolved.status, 0, output(resolved));
    const resumed = resumeAfterManualRelations(f); assert.equal(resumed.status, 0, output(resumed));
    assert.equal(f.state().issues.filter(issue => issue.title === '[Docs] fixture 계획 추적').length, 1);
    const verified = f.run('verify'); assert.equal(verified.status, 0, output(verified));
  }
});

test('생성 요청의 일반 네트워크 오류는 미생성으로 단정하지 않는다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 연결', failMessage: 'connection reset' });
  assert.match(output(f.run('register')), /CREATE_UNCERTAIN/);
  const count = createCalls(f.state()).filter(({ args }) => args.includes(titleFor(f, 'P03'))).length;
  assert.notEqual(f.run('register').status, 0);
  assert.equal(createCalls(f.state()).filter(({ args }) => args.includes(titleFor(f, 'P03'))).length, count);
});

test('생성 성공 뒤 번호를 읽지 못하면 재실행해도 중복 생성하지 않는다', (t) => {
  const f = registrationFixture(t, { malformedTitle: '[Plugin] 연결' });
  const first = f.run('register');
  assert.notEqual(first.status, 0, output(first));
  assert.match(output(first), /CREATE_UNCERTAIN|불확실/);
  const second = f.run('register');
  assert.notEqual(second.status, 0, output(second));
  assert.equal(f.state().issues.filter(issue => issue.title === titleFor(f, 'P03')).length, 1);
});

for (const [name, mutate, diagnostic] of [
  ['잘못된 관계 링크', (f, s) => { const a = issueFor(f, s, 'P01'), b = issueFor(f, s, 'P02'); a.body = a.body.replace(b.url, 'https://github.com/wrong/repo/issues/' + b.number); }, /링크|불일치/i],
  ['대칭 누락', (f, s) => { const a = issueFor(f, s, 'P01'), b = issueFor(f, s, 'P02'); a.body = a.body.replace(`- [#${b.number}](${b.url}) ${b.title}\n`, ''); }, /대칭|불일치|누락|asymmetr/i],
  ['순환', (f, s) => { const a = issueFor(f, s, 'P01'), b = issueFor(f, s, 'P04'); a.body = a.body.replace('## 선행 이슈\n\n없음', `## 선행 이슈\n\n- [#${b.number}](${b.url}) ${b.title}`); b.body = b.body.replace('## 후행 이슈\n\n없음', `## 후행 이슈\n\n- [#${a.number}](${a.url}) ${a.title}`); }, /순환|cycle/i],
  ['마일스톤 순서', (f, s) => { issueFor(f, s, 'P01').milestone = { title: '후반' }; issueFor(f, s, 'P02').milestone = { title: '기반' }; }, /마일스톤.*순서|milestone.*order/i],
  ['자리표시자', (f, s) => { issueFor(f, s, 'P02').body += '\n{{P01}}\n'; }, /자리표시자|\{\{P01\}\}|placeholder/i],
]) {
  test(`verify는 원격 ${name} 오류를 읽기 전용으로 보고한다`, (t) => {
    const f = registrationFixture(t); const state = registerAll(f);
    mutate(f, state); f.save(state);
    const count = state.calls.length; const result = f.run('verify');
    assert.notEqual(result.status, 0, output(result)); assert.match(output(result), diagnostic);
    const calls = f.state().calls.slice(count);
    assert.ok(calls.length > 0, 'verify가 원격 상태를 읽어야 한다');
    assert.ok(calls.every(({ args }) => !(['create', 'edit', 'delete'].includes(args[1]) || args.includes('-X') && !/^(GET)$/i.test(args[args.indexOf('-X') + 1]))), JSON.stringify(calls));
  });
}

test('계획이 바뀌면 기존 ledger로 재개하지 않는다', (t) => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 연결' });
  assert.notEqual(f.run('register').status, 0);
  const count = createCalls(f.state()).length;
  f.plan.version = 'version:2.0.0';
  writeFileSync(f.file, JSON.stringify(f.plan));
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /ledger|계획/);
  assert.equal(createCalls(f.state()).length, count);
});

test('sources 경로는 등록된 본문에 정확히 명시되어야 한다', (t) => {
  const f = registrationFixture(t);
  f.plan.sources = ['docs/source.md'];
  writeFileSync(f.file, JSON.stringify(f.plan));
  const body = path.join(f.dir, 'P01.md');
  writeFileSync(body, readFileSync(body, 'utf8').replace('작업이 필요하다.', 'docs/source.md.bak 문서를 참고한다.'));
  registerAll(f);
  const bad = f.run('verify');
  assert.notEqual(bad.status, 0, output(bad));
  assert.match(output(bad), /문서 대응 누락/);
  const state = f.state();
  issueFor(f, state, 'P01').body += '\n`docs/source.md`\n';
  f.save(state);
  assert.equal(f.run('verify').status, 0);
});

test('Jira 공급자는 등록 전에 이유를 밝히고 중단한다', (t) => {
  const f = registrationFixture(t);
  writeFileSync(path.join(f.root, '.issue', 'settings.json'), JSON.stringify({ provider: { type: 'jira' } }));
  const result = f.run('register'); assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /jira/i); assert.equal(createCalls(f.state()).length, 0);
});

test('본문이 issue-create 형식에 맞지 않으면 첫 생성 전 전체 등록을 중단한다', (t) => {
  const f = registrationFixture(t);
  writeFileSync(path.join(f.dir, 'P05.md'), '## 설명\n\n기능을 구현한다.\n\n## 선행 이슈\n\n- {{P01}}\n\n## 후행 이슈\n\n없음\n');
  const lint = f.run('lint'); assert.equal(lint.status, 0, output(lint));
  const result = f.run('register'); assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /본문|섹션|body/i); assert.equal(createCalls(f.state()).length, 0);
});

for (const type of ['enhancement,status:review', '"status:review"']) test(`후행 이슈의 type이 ${type}이면 첫 원격 쓰기와 ledger 생성 전에 등록을 막는다`, t => {
  const f = registrationFixture(t);
  f.plan.issues.find(issue => issue.key === 'P02').type = type;
  writeFileSync(f.file, JSON.stringify(f.plan));
  const lint = f.raw('lint');
  assert.equal(lint.status, 2, output(lint));
  assert.match(lint.stdout, /^RESULT="invalid"$/m);
  const diagnostic = JSON.parse(/^ERROR=(.*)$/m.exec(lint.stdout)[1]);
  assert.match(diagnostic, /P02\.type:.*쉼표.*큰따옴표.*성격 라벨/);
  const preview = f.raw('register', '--dry-run');
  const registration = f.run('register');
  const state = f.state();
  assert.equal(createCalls(state).length, 0);
  assert.deepEqual(remoteWrites(state.calls), []);
  assert.equal(existsSync(path.join(f.dir, 'ledger.json')), false);
  for (const result of [preview, registration]) {
    assert.notEqual(result.status, 0, output(result));
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});

test('완료 ledger의 열린 이슈에 유효한 상태 라벨이 없으면 status는 읽기 전용으로 미완료를 보고한다', t => {
  const f = registrationFixture(t);
  f.plan.trackingIssue = true; writeFileSync(f.file, JSON.stringify(f.plan));
  const state = registerAll(f), ledger = path.join(f.dir, 'ledger.json'), before = readFileSync(ledger);
  const issue = issueFor(f, state, 'P01');
  const tracking = state.issues.find(item => item.title.startsWith('[Docs] '));
  issue.labels = issue.labels.filter(label => label.name !== 'status:open');
  tracking.labels.find(label => label.name === 'status:open').name = 'Status:Open';
  f.save(state);
  const invalid = f.run('status');
  assert.equal(invalid.status, 0, output(invalid));
  assert.match(invalid.stdout, /^PLAN_COMPLETE=0$/m);
  for (const key of ['P01', 'tracking']) assert.match(invalid.stdout, new RegExp(`^ERROR=.*${key}:.*상태 라벨`, 'm'));
  assert.match(invalid.stdout, /^VERSION_LABEL_PENDING=\[\]$/m);
  assert.deepEqual(remoteWrites(f.state().calls.slice(state.calls.length)), []);
  assert.deepEqual(readFileSync(ledger), before);

  issue.labels.push({ name: 'status:review' }); tracking.state = 'CLOSED'; f.save(state);
  const recovered = f.run('status');
  assert.equal(recovered.status, 0, output(recovered));
  assert.match(recovered.stdout, /^PLAN_COMPLETE=1$/m);
  assert.deepEqual(readFileSync(ledger), before);
});

test('정상 등록은 생성 요청에 상태를 싣고 기존 이슈의 누락은 원격 쓰기 없이 보고한다', t => {
  const f = registrationFixture(t);
  registerAll(f);
  const state = f.state(); assert.ok(createCalls(state).every(call => call.args.includes('status:open')));
  const remote = issueFor(f, state, 'P01'); remote.labels = remote.labels.filter(label => label.name !== 'status:open'); f.save(state);
  const ledger = path.join(f.dir, 'ledger.json'), before = readFileSync(ledger);
  const result = f.run('register'); assert.notEqual(result.status, 0, output(result));
  assert.ok(output(result).includes('gh label create status:open'), output(result));
  assert.ok(output(result).includes(`gh issue edit ${remote.number}`), output(result));
  assert.deepEqual(readFileSync(ledger), before); assert.deepEqual(remoteWrites(f.state().calls.slice(state.calls.length)), []);
  const repaired = f.state(); repaired.authStatus = "  - Token scopes: 'repo', 'project'"; issueFor(f, repaired, 'P01').labels.push({ name: 'status:review' }); f.save(repaired);
  for (const args of [['register'], ['project', '--name', '계획'], ['sync']]) { const r = f.run(...args); assert.equal(r.status, 0, output(r)); }
  assert.deepEqual(statusOf(f, 'P01'), ['status:review']);
});

test('최초 상태 라벨 준비는 중복만 허용하고 다른 실패 원인은 생성 전에 보고한다', t => {
  const f = registrationFixture(t, { statusLabel: null, denyStatus: true });
  const rejected = f.run('register'); assert.notEqual(rejected.status, 0, output(rejected));
  assert.match(output(rejected), /HTTP 403: status label creation denied/); assert.equal(createCalls(f.state()).length, 0);
  assert.equal(existsSync(path.join(f.dir, 'ledger.json')), false);
  const state = f.state(); state.denyStatus = false; state.concurrentStatusLabel = 'status:open'; f.save(state);
  registerAll(f); assert.ok(createCalls(f.state()).every(call => call.args.includes('status:open')));
  assert.equal(f.state().statusLabel, 'status:open');
});

test('최초 상태 라벨의 대소문자가 다르면 이슈나 ledger를 만들지 않는다', t => {
  const f = registrationFixture(t, { statusLabel: 'Status:Open' });
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /status:open/);
  assert.equal(createCalls(f.state()).length, 0);
  assert.equal(existsSync(path.join(f.dir, 'ledger.json')), false);
});

test('재개 중 다른 대소문자로 최초 상태 라벨이 생성되면 기존 ledger를 보존한다', t => {
  const f = registrationFixture(t, { failTitle: '[Plugin] 기초' });
  assert.notEqual(f.run('register').status, 0);
  const ledger = path.join(f.dir, 'ledger.json'), before = readFileSync(ledger);
  const state = f.state(); state.statusLabel = null; state.concurrentStatusLabel = 'Status:Open'; f.save(state);
  const result = f.run('register');
  assert.notEqual(result.status, 0, output(result));
  assert.match(output(result), /status:open/);
  assert.equal(createCalls(f.state()).length, createCalls(state).length);
  assert.deepEqual(readFileSync(ledger), before);
});

for (const concurrent of [false, true]) test(`최초 상태 라벨 ${concurrent ? '중복 응답 뒤 ' : ''}조회 실패 원인을 보이고 이슈를 만들지 않는다`, t => {
  const f = registrationFixture(t, { statusLabel: null, concurrentStatusLabel: concurrent ? 'status:open' : null,
    statusLookupError: 'HTTP 503: status lookup unavailable TOKEN=private-example' });
  const result = f.run('register'); assert.notEqual(result.status, 0, output(result));
  assert.match(result.stderr, /status:open 라벨 조회 실패: .*HTTP 503: status lookup unavailable/);
  assert.doesNotMatch(output(result), /private-example/);
  assert.equal(createCalls(f.state()).length, 0);
  assert.equal(existsSync(path.join(f.dir, 'ledger.json')), false);
  assert.equal(f.state().calls.some(({ args }) => args.slice(0, 3).join(' ') === 'label create status:open'), concurrent);
});
