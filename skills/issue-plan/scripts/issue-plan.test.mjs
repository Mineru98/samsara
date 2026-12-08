import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listEvidence, issueWorkFiles, predecessorNumbers, successorNumbers } from './issue-common.mjs';

const script = fileURLToPath(new URL('./issue-plan.mjs', import.meta.url));
const issue = (key, milestone, predecessors = []) => ({ key, title: `[Plugin] 작업 ${key === 'P01' ? '기반' : key === 'P02' ? '확장' : key === 'P03' ? '검증' : '완성'}`, type: 'enhancement', milestone, predecessors, body: `${key}.md` });
const base = () => ({ version: 'version:0.4.5', milestones: [{ name: 'one', description: 'first', order: 1 }, { name: 'two', description: 'second', order: 2 }], issues: [issue('P01', 'one'), issue('P02', 'two', ['{{P01}}'])] });
const body = (pre = [], post = [], text = '설정을 검증한다.') => `## 설명\n\n${text}\n\n## 선행 이슈\n\n${pre.length ? pre.map((key) => `- {{${key}}}`).join('\n') : '없음'}\n\n## 후행 이슈\n\n${post.length ? post.map((key) => `- {{${key}}}`).join('\n') : '없음'}\n`;
function fixture(t, plan = base()) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.issue', 'plan', 'draft');
  mkdirSync(dir, { recursive: true });
  for (const i of plan.issues) {
    if (typeof i?.key !== 'string' || !/^P\d\d$/.test(i.key)) continue;
    const pre = (Array.isArray(i.predecessors) ? i.predecessors : []).map((p) => /^\{\{(P\d\d)\}\}$/.exec(p)?.[1]).filter(Boolean);
    const post = plan.issues.filter((other) => Array.isArray(other?.predecessors) && other.predecessors.includes(`{{${i.key}}}`)).map((other) => other.key);
    writeFileSync(path.join(dir, `${i.key}.md`), body(pre, post));
  }
  const file = path.join(dir, 'plan.json');
  const save = () => writeFileSync(file, JSON.stringify(plan));
  save();
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, HOME: root } });
  return { root, dir, file, plan, save, run, lint: () => run('lint', file), write: (key, text) => writeFileSync(path.join(dir, `${key}.md`), text) };
}
const values = (out, key) => out.split('\n').filter((line) => line.startsWith(`${key}=`)).map((line) => JSON.parse(line.slice(key.length + 1)));
const invalid = (r) => { assert.equal(r.status, 2, r.stdout + r.stderr); assert.deepEqual(values(r.stdout, 'RESULT'), ['invalid']); assert.deepEqual(values(r.stdout, 'WAVE'), []); };

function draftPreparation(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-ignore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nested = path.join(root, 'nested');
  mkdirSync(nested);
  const run = (cwd, command, args) => spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } });
  const git = (...args) => run(root, 'git', args);
  assert.equal(git('init', '-q').status, 0);
  const ignore = '.issue-start/\n';
  writeFileSync(path.join(root, '.gitignore'), ignore);
  assert.equal(git('add', '.gitignore').status, 0);
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  const command = /```sh\n([\s\S]*?)\n\s*```/.exec(skill)?.[1];
  assert.ok(command, '초안 작성 전 실행 명령이 필요하다');
  const prepare = (after = '') => run(nested, 'sh', ['-c', `${command}\n${after}`]);
  return { root, git, ignore, prepare };
}

test('초안 준비는 추적 중인 .gitignore를 바꾸지 않는다', (t) => {
  const f = draftPreparation(t);
  const result = f.prepare();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path.join(f.root, '.gitignore'), 'utf8'), f.ignore);
  assert.equal(f.git('diff', '--', '.gitignore').stdout, '');
  const exclude = path.resolve(f.root, f.git('rev-parse', '--git-path', 'info/exclude').stdout.trim());
  const before = readFileSync(exclude, 'utf8');
  assert.equal(f.prepare().status, 0);
  assert.equal(readFileSync(exclude, 'utf8'), before);
});

test('하위 디렉터리에서 시작해도 루트의 초안을 검사하고 저장한다', (t) => {
  const f = draftPreparation(t);
  const result = f.prepare('mkdir -p .issue/plan/example && printf draft > .issue/plan/example/plan.json && printf draft > .issue/plan/example/P01.md');
  assert.equal(result.status, 0, result.stderr);
  for (const file of ['.issue/plan/example/plan.json', '.issue/plan/example/P01.md']) {
    assert.equal(readFileSync(path.join(f.root, file), 'utf8'), 'draft');
    assert.equal(f.git('check-ignore', '-q', '--', file).status, 0, file);
  }
  assert.equal(f.git('status', '--short', '--untracked-files=all').stdout, 'A  .gitignore\n');
});

test('연결된 워크트리의 준비는 공통 Git 제외 파일에 적용된다', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-worktree-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env });
  assert.equal(git(root, 'init', '-q').status, 0);
  writeFileSync(path.join(root, '.gitignore'), '.issue-start/\n');
  assert.equal(git(root, 'add', '.gitignore').status, 0);
  assert.equal(git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture').status, 0);
  const linked = path.join(root, 'linked');
  assert.equal(git(root, 'worktree', 'add', '-q', '--detach', linked).status, 0);
  const nested = path.join(linked, 'nested');
  mkdirSync(nested);
  const exclude = (cwd) => path.resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'info/exclude').stdout.trim());
  assert.equal(exclude(linked), exclude(root));
  const before = readFileSync(exclude(root), 'utf8');
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  const command = /```sh\n([\s\S]*?)\n\s*```/.exec(skill)?.[1];
  assert.ok(command);
  const result = spawnSync('sh', ['-c', command], { cwd: nested, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(readFileSync(exclude(root), 'utf8'), before);
  for (const cwd of [root, linked]) {
    assert.equal(git(cwd, 'check-ignore', '-q', '--', '.issue/plan/example/plan.json').status, 0);
    assert.equal(readFileSync(path.join(cwd, '.gitignore'), 'utf8'), '.issue-start/\n');
  }
});

test('이미 추적 중인 초안이 있으면 작성 전에 중단한다', (t) => {
  const f = draftPreparation(t);
  const dir = path.join(f.root, '.issue', 'plan', 'example');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'plan.json'), 'tracked');
  assert.equal(f.git('add', '.issue/plan/example/plan.json').status, 0);
  const result = f.prepare('printf overwritten > .issue/plan/example/plan.json');
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(path.join(dir, 'plan.json'), 'utf8'), 'tracked');
  assert.equal(readFileSync(path.join(f.root, '.gitignore'), 'utf8'), f.ignore);
});

test('정상 다이아몬드와 길이가 다른 분기는 최장 선행 wave를 결정적으로 계산한다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'one'), issue('P02', 'one', ['{{P01}}']), issue('P03', 'two', ['{{P01}}']), issue('P04', 'two', ['{{P02}}', '{{P03}}'])];
  const f = fixture(t, plan); const before = readFileSync(f.file);
  const r = f.lint();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(values(r.stdout, 'WAVE'), [{ key: 'P01', wave: 1 }, { key: 'P02', wave: 2 }, { key: 'P03', wave: 2 }, { key: 'P04', wave: 3 }]);
  assert.equal(f.lint().stdout, r.stdout); assert.deepEqual(readFileSync(f.file), before);
  plan.issues[2].predecessors = ['{{P02}}']; f.save(); f.write('P01', body([], ['P02'])); f.write('P02', body(['P01'], ['P03', 'P04'])); f.write('P03', body(['P02'], ['P04']));
  const longer = f.lint(); assert.equal(longer.status, 0, longer.stdout); assert.equal(values(longer.stdout, 'WAVE').at(-1).wave, 4);
});

test('세 관계 출처의 단독·누락 조합은 빠진 구역을 각각 보고한다', async (t) => {
  for (let mask = 1; mask < 7; mask++) await t.test(`출처 ${mask}`, (t) => {
    const plan = base(); plan.issues[1].predecessors = mask & 1 ? ['{{P01}}'] : [];
    const f = fixture(t, plan); f.write('P01', body([], mask & 4 ? ['P02'] : [])); f.write('P02', body(mask & 2 ? ['P01'] : []));
    const r = f.lint(); invalid(r);
    const errors = values(r.stdout, 'ERROR').join('\n');
    for (const [bit, source] of [[1, 'JSON predecessors'], [2, '본문 선행'], [4, '본문 후행']]) if (!(mask & bit)) assert.ok(errors.includes(source), errors);
    assert.deepEqual(values(r.stdout, 'SUGGESTION'), []);
  });
});

test('JSON 판정 불가에도 두 본문의 불일치를 보고한다', (t) => {
  const plan = base(); plan.issues[1].predecessors = null;
  const f = fixture(t, plan); f.write('P01', body([], ['P02'])); f.write('P02', body());
  const r = f.lint(); invalid(r); assert.match(r.stdout, /본문 선행.*누락/);
});

test('빈 마일스톤, 중복 제목, 성격 라벨과 독립 필드 오류를 모은다', (t) => {
  const plan = base(); plan.milestones.push({ name: 'unused', description: 'unused', order: 3 });
  plan.issues[1].title = plan.issues[0].title; plan.issues[1].type = 'status:open';
  const r = fixture(t, plan).lint(); invalid(r);
  for (const text of ['제목 중복', '성격 라벨', '빈 마일스톤']) assert.match(r.stdout, new RegExp(text));
});

test('대칭인 순환과 자기 순환은 제안과 wave를 내지 않는다', (t) => {
  const plan = base(); plan.issues[0].predecessors = ['{{P02}}']; plan.issues.push(issue('P03', 'two', ['{{P03}}']));
  const r = fixture(t, plan).lint(); invalid(r); assert.match(r.stdout, /순환.*P01.*P02/); assert.match(r.stdout, /순환.*P03/); assert.deepEqual(values(r.stdout, 'SUGGESTION'), []);
});

test('대칭인 역전의 재배정은 연쇄 선행까지 전파한다', (t) => {
  const plan = base(); plan.issues = [issue('P01', 'two'), issue('P02', 'one', ['{{P01}}']), issue('P03', 'one', ['{{P02}}'])];
  const r = fixture(t, plan).lint(); invalid(r);
  assert.deepEqual(values(r.stdout, 'SUGGESTION'), [{ key: 'P02', from: 'one', to: 'two' }, { key: 'P03', from: 'one', to: 'two' }]);
});

test('제목과 목록의 Markdown 변형 및 허용되지 않은 블록을 거부한다', async (t) => {
  const variants = [
    ['닫는 제목', body(['P01']).replace('## 선행 이슈', '## 선행 이슈 ##')],
    ['setext', body(['P01']).replace('## 선행 이슈', '선행 이슈\n---')],
    ['별표', body(['P01']).replace('- {{P01}}', '* {{P01}}')],
    ['번호', body(['P01']).replace('- {{P01}}', '1. {{P01}}')],
    ['들여쓰기', body(['P01']).replace('- {{P01}}', '  - {{P01}}')],
    ['펜스', body(['P01'], [], '```md\n코드\n```')],
    ['주석', body(['P01'], [], '<!-- 내용 -->')],
    ['알 수 없는 HTML', body(['P01'], [], '<custom>내용</custom>')],
    ['중복 구역', `${body(['P01'])}\n## 선행 이슈\n\n- {{P01}}\n`],
    ['후행 자기 참조', body(['P01'], ['P02'])],
  ];
  for (const [name, text] of variants) await t.test(name, (t) => { const f = fixture(t); f.write('P02', text); invalid(f.lint()); });
});

test('허용 HTML, URL, 인라인 코드 및 관계가 아닌 자연어를 받아들인다', (t) => {
  const f = fixture(t);
  f.write('P02', body(['P01'], [], '선행 작업을 먼저 완료한다.\n<table><tr><td>내용</td></tr></table>\n<div style="color: #123">설명</div>\n`설정` [문서](#789) https://example.com/TODO'));
  const r = f.lint(); assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('정규 치환 관계는 등록 후 공용 파서에서 같은 방향으로 읽힌다', () => {
  const registered = body(['P01'], ['P03']).replace('- {{P01}}', '- [#1](https://example.com/issues/1) 기반').replace('- {{P03}}', '- [#3](https://example.com/issues/3) 확장');
  assert.deepEqual(predecessorNumbers(registered), [1]); assert.deepEqual(successorNumbers(registered), [3]);
});

test('본문 경로, 파일 누락, 잘못된 JSON 및 설정을 실패 처리한다', (t) => {
  const f = fixture(t); symlinkSync(path.join(f.dir, 'P02.md'), path.join(f.dir, 'link.md'));
  f.plan.issues[0].body = 'link.md'; f.plan.issues[1].body = '../missing.md'; f.save(); invalid(f.lint());
  writeFileSync(f.file, '{'); invalid(f.lint());
  writeFileSync(path.join(f.root, '.issue', 'settings.json'), '{'); invalid(f.lint());
});

test('Jira 설정은 읽기 전용으로 거부하고 도움말과 인자 오류를 처리한다', (t) => {
  const f = fixture(t); const settings = path.join(f.root, '.issue', 'settings.json'); writeFileSync(settings, JSON.stringify({ provider: { type: 'jira' } }));
  const r = f.lint(); invalid(r); assert.match(r.stdout, /GitHub 전용.*Jira/);
  assert.equal(f.run('--help').status, 0); assert.equal(f.run().status, 2); assert.equal(f.run('lint').status, 2); assert.equal(f.run('bogus').status, 2);
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { provider: { type: 'jira' } });
});

test('JSON 필드의 전체 문자열과 안전 정수 및 닫힌 스키마를 검사한다', async (t) => {
  const cases = [
    ['버전 줄바꿈', (p) => { p.version += '\n'; }], ['버전 선행 0', (p) => { p.version = 'version:01.2.3'; }],
    ['key 줄바꿈', (p) => { p.issues[0].key += '\n'; }], ['토큰 줄바꿈', (p) => { p.issues[1].predecessors[0] += '\n'; }],
    ['순서 안전 정수', (p) => { p.milestones[0].order = Number.MAX_SAFE_INTEGER + 1; }],
    ['성격 라벨 version', (p) => { p.issues[0].type = 'VERSION:1'; }],
    ['마일스톤 미등록 필드', (p) => { p.milestones[0].extra = true; }],
    ['유니코드 공백', (p) => { p.milestones[0].description = '앞 뒤'; }],
  ];
  for (const [name, mutate] of cases) await t.test(name, (t) => { const f = fixture(t); mutate(f.plan); f.save(); invalid(f.lint()); });
});

test('닫힌 인라인과 제목 문법의 경계를 검사한다', async (t) => {
  const cases = [
    ['코드의 각괄호', '`[작성]`'], ['행을 가로지르는 관계 이름', '선행\n이슈를 확인한다.'],
    ['목록 안 HTML', '- <p>설명</p>'], ['여러 HTML 요소', '<p>하나</p><p>둘</p>'],
    ['잘못된 HTML 속성', '<div class="x">설명</div>'], ['이스케이프 URL', 'https://example.com/%31'],
    ['URL 사용자 정보', 'https://user@example.com/doc'], ['PR 경로', 'https://example.com/PULL/1'],
    ['중첩 목록', '- - 내용'], ['구분선', '- - -'], ['괄호 없는 마크업', '[문서]'],
  ];
  for (const [name, text] of cases) await t.test(name, (t) => { const f = fixture(t); f.write('P02', body(['P01'], [], text)); invalid(f.lint()); });
  const f = fixture(t); f.plan.issues[1].title = '[Plugin]  추가 공백'; f.save(); invalid(f.lint());
});

test('계획 폴더는 기존 이슈 증거 및 작업 파일 탐색에 섞이지 않는다', (t) => {
  const f = fixture(t); const evidence = path.join(f.root, '.issue', '17', 'evidence');
  mkdirSync(evidence, { recursive: true }); writeFileSync(path.join(evidence, 'comment.md'), '증거');
  const before = listEvidence(f.root, 17); mkdirSync(path.join(f.root, '.issue', 'plan', 'evidence'), { recursive: true });
  writeFileSync(path.join(f.root, '.issue', 'plan', 'evidence', 'unrelated.md'), '계획');
  assert.deepEqual(listEvidence(f.root, 17), before); assert.deepEqual(before, ['.issue/17/evidence/comment.md']);
  assert.deepEqual(issueWorkFiles(['?? .issue/17/evidence/pr-body.md', '?? .issue/plan/draft/plan.json']), ['.issue/17/evidence/pr-body.md']);
});
