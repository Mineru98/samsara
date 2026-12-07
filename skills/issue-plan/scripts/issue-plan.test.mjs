import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listEvidence, issueWorkFiles } from './issue-common.mjs';

const script = fileURLToPath(new URL('./issue-plan.mjs', import.meta.url));
const issue = (key, milestone, predecessors = []) => ({ key, title: `[Plugin] ${key}`, type: 'enhancement', milestone, predecessors, body: `${key}.md` });
const base = () => ({ version: 'version:0.4.5', milestones: [{ name: 'one', description: 'first', order: 1 }, { name: 'two', description: 'second', order: 2 }], issues: [issue('P01', 'one'), issue('P02', 'two', ['{{P01}}'])] });
function fixture(t, plan = base()) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.issue', 'plan', 'draft');
  mkdirSync(dir, { recursive: true });
  for (const i of plan.issues) if (i?.body) writeFileSync(path.join(dir, i.body), `## 선행 이슈\n${(i.predecessors ?? []).map((p) => `- ${p}`).join('\n')}\n`);
  const file = path.join(dir, 'plan.json');
  const save = () => writeFileSync(file, JSON.stringify(plan));
  save();
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, HOME: root } });
  return { root, dir, file, plan, save, run, lint: () => run('lint', file) };
}
const values = (out, key) => out.split('\n').filter((line) => line.startsWith(`${key}=`)).map((line) => JSON.parse(line.slice(key.length + 1)));

test('정상 다이아몬드 계획은 1 기반 최장 선행 wave를 계산하며 파일을 수정하지 않는다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'one'), issue('P02', 'one', ['{{P01}}']), issue('P03', 'two', ['{{P01}}']), issue('P04', 'two', ['{{P02}}', '{{P03}}'])];
  const f = fixture(t, plan);
  const before = readFileSync(f.file, 'utf8');
  const r = f.lint();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(values(r.stdout, 'WAVE'), [{ key: 'P01', wave: 1 }, { key: 'P02', wave: 2 }, { key: 'P03', wave: 2 }, { key: 'P04', wave: 3 }]);
  assert.equal(readFileSync(f.file, 'utf8'), before);
  assert.equal(f.lint().stdout, r.stdout);
});

test('본문 선행과 predecessors의 양방향 불일치를 거부하고 잘못된 wave를 내지 않는다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'two'), issue('P02', 'one')];
  const f = fixture(t, plan);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n');
  let r = f.lint();
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, /선행.*불일치/);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);

  plan.issues[1].predecessors = ['{{P01}}'];
  f.save();
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n없음\n## 후행 이슈\n- {{P01}}\n');
  r = f.lint();
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, /선행.*불일치/);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);

  plan.issues[1].predecessors = [];
  f.save();
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n없음\n## 설명\n본문\n## 선행 이슈\n- {{P01}}\n');
  r = f.lint();
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, /선행.*불일치/);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);
});

test('Markdown 선행 제목 변형은 하위 파서가 읽지 못하므로 안전하게 거부한다', async (t) => {
  const headings = [
    ['닫는 #', '## 선행 이슈 ##'],
    ['앞 공백 1', ' ## 선행 이슈'],
    ['앞 공백 2', '  ## 선행 이슈'],
    ['앞 공백 3', '   ## 선행 이슈'],
    ['앞뒤 공백과 닫는 #', '  ##  선행 이슈  ##  '],
    ['setext 2단계', '선행 이슈\n---'],
    ['setext 1단계', '선행 이슈\n==='],
  ];
  for (const [name, heading] of headings) await t.test(name, (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.dir, 'P02.md'), `${heading}\n- {{P01}}\n`);
    const r = f.lint();
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(values(r.stdout, 'RESULT')[0], 'invalid');
    assert.deepEqual(values(r.stdout, 'WAVE'), []);
    f.plan.issues[1].predecessors = [];
    f.save();
    const missing = f.lint();
    assert.equal(missing.status, 2, missing.stdout + missing.stderr);
    assert.equal(values(missing.stdout, 'RESULT')[0], 'invalid');
    assert.deepEqual(values(missing.stdout, 'WAVE'), []);
  });
});

test('목록 표기와 가짜 제목 경계에서 하위 단계 선행을 보존한다', async (t) => {
  const cases = [
    ['정규 목록', '## 선행 이슈\n- {{P01}}\n', true],
    ['제목 뒤 공백', '## 선행 이슈  \n- {{P01}}\n', true],
    ['별표 목록', '## 선행 이슈\n* {{P01}}\n', true],
    ['더하기 목록', '## 선행 이슈\n+ {{P01}}\n', false],
    ['번호 목록', '## 선행 이슈\n1. {{P01}}\n', false],
    ['기호 없는 토큰', '## 선행 이슈\n{{P01}}\n', false],
    ['펜스 안 가짜 제목', '```md\n## 선행 이슈\n```\n## 선행 이슈\n- {{P01}}\n', false],
    ['인용 안 가짜 제목', '> ## 선행 이슈\n> - {{P02}}\n\n## 선행 이슈\n- {{P01}}\n', true],
    ['목록 안 가짜 제목', '- ## 선행 이슈\n  - {{P02}}\n\n## 선행 이슈\n- {{P01}}\n', true],
    ['4칸 들여쓴 가짜 제목', '    ## 선행 이슈\n    - {{P02}}\n\n## 선행 이슈\n- {{P01}}\n', true],
    ['다음 setext 섹션', '## 선행 이슈\n- {{P01}}\n\n설명\n---\n다른 내용\n', true],
    ['다음 setext 섹션의 목록 참조', '## 선행 이슈\n- {{P01}}\n\n설명\n---\n- {{P02}}\n', false],
  ];
  for (const [name, body, valid] of cases) await t.test(name, (t) => {
    const f = fixture(t);
    writeFileSync(path.join(f.dir, 'P02.md'), body);
    const r = f.lint();
    assert.equal(r.status, valid ? 0 : 2, r.stdout + r.stderr);
    assert.equal(values(r.stdout, 'RESULT')[0], valid ? 'valid' : 'invalid');
    assert.deepEqual(values(r.stdout, 'WAVE'), valid ? [{ key: 'P01', wave: 1 }, { key: 'P02', wave: 2 }] : []);
  });
});

test('선행 섹션의 토큰 없는 참조를 거부한다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'two'), issue('P02', 'one')];
  const f = fixture(t, plan);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- P01\n');
  const r = f.lint();
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(values(r.stdout, 'RESULT')[0], 'invalid');
  assert.match(r.stdout, /선행.*토큰/);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);
});

test('영문 이슈 제목 자리표시자는 거부하고 HTML은 허용한다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\n<issue title>\n');
  const r = f.lint();
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(values(r.stdout, 'RESULT')[0], 'invalid');
  assert.match(r.stdout, /자리표시자 <issue title>/);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\n<details open><summary>설명</summary></details>\n');
  const html = f.lint();
  assert.equal(html.status, 0, html.stdout + html.stderr);
  assert.equal(values(html.stdout, 'RESULT')[0], 'valid');
});

test('일반 URL의 TODO는 허용하고 본문의 TODO는 거부한다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\nhttps://example.com/TODO [링크](https://example.com/FIXME)\n');
  const r = f.lint();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(values(r.stdout, 'RESULT')[0], 'valid');
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\nhttps://example.com/TODO\nTODO\n');
  const unfinished = f.lint();
  assert.equal(unfinished.status, 2, unfinished.stdout + unfinished.stderr);
  assert.match(unfinished.stdout, /자리표시자 TODO/);
});

test('HTML 속성과 URL fragment의 숫자는 이슈 참조가 아니다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\n<div style="color: #123">설명</div> https://example.com/#123 [링크](https://example.com/#456) [문서](#789)\n');
  const r = f.lint();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(values(r.stdout, 'RESULT')[0], 'valid');
  writeFileSync(path.join(f.dir, 'P02.md'), '## 선행 이슈\n- {{P01}}\n## 설명\n이슈 #123\n');
  const reference = f.lint();
  assert.equal(reference.status, 2, reference.stdout + reference.stderr);
  assert.match(reference.stdout, /#숫자 이슈 참조/);
});

test('문자열이 아닌 key는 거부하고 wave를 출력하지 않는다', (t) => {
  const plan = base();
  plan.milestones = [plan.milestones[0]];
  plan.issues = [issue(['P01'], 'one')];
  const r = fixture(t, plan).lint();
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(values(r.stdout, 'RESULT')[0], 'invalid');
  assert.match(r.stdout, /key 형식 오류/);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);
});

test('정상 Markdown과 HTML은 자리표시자가 아니며 선행 섹션 밖의 토큰은 선행이 아니다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.dir, 'P02.md'), '```md\n### 선행 이슈\n- {{P02}}\n```\n## 선행 이슈\n- {{P01}}\n<!-- {{P02}} <작성> -->\n~~~\n{{P02}}\n~~~\n## 후행 이슈\n- {{P02}}\n<table><tr><td>내용</td></tr></table>\n<p><code>예시</code></p>\n<custom-element title="a > b">내용</custom-element>\n<https://example.com>\n<user@example.com>\n');
  const r = f.lint();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(values(r.stdout, 'WAVE'), [{ key: 'P01', wave: 1 }, { key: 'P02', wave: 2 }]);
});

test('모든 위반과 마일스톤 재배정안을 함께 보고한다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'two'), issue('P02', 'one', ['{{P01}}', '{{MISSING}}'])];
  plan.milestones.push({ name: 'unused', description: 'unused', order: 3 });
  plan.issues[1].title = plan.issues[0].title;
  plan.issues[1].type = '';
  const f = fixture(t, plan);
  writeFileSync(path.join(f.dir, 'P02.md'), '본문 <작성> {{P01}} {{미작성}} #123');
  const r = f.lint();
  assert.equal(r.status, 2);
  for (const text of ['제목 중복', '성격 라벨', '없는 선행 key', '빈 마일스톤', '자리표시자', '#숫자', '마일스톤 순서 위반']) assert.match(r.stdout, new RegExp(text));
  assert.deepEqual(values(r.stdout, 'SUGGESTION'), [{ key: 'P02', from: 'one', to: 'two' }]);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);
});

test('순환과 자기 순환을 검출하고 wave는 내지 않는다', (t) => {
  const plan = base();
  plan.issues[0].predecessors = ['{{P02}}'];
  plan.issues.push(issue('P03', 'two', ['{{P03}}']));
  const r = fixture(t, plan).lint();
  assert.equal(r.status, 2);
  assert.deepEqual(values(r.stdout, 'ERROR').filter((x) => x.startsWith('순환:')), ['순환: P01, P02', '순환: P03']);
  assert.deepEqual(values(r.stdout, 'WAVE'), []);
  assert.deepEqual(values(r.stdout, 'SUGGESTION'), [{ key: 'P01', from: 'one', to: 'two' }]);
});

test('재배정안은 연쇄 선행까지 전파한다', (t) => {
  const plan = base();
  plan.issues = [issue('P01', 'two'), issue('P02', 'one', ['{{P01}}']), issue('P03', 'one', ['{{P02}}'])];
  const r = fixture(t, plan).lint();
  assert.equal(r.status, 2);
  assert.deepEqual(values(r.stdout, 'SUGGESTION'), [{ key: 'P02', from: 'one', to: 'two' }, { key: 'P03', from: 'one', to: 'two' }]);
});

test('중복 key, 누락 및 잘못된 필드와 숫자 참조를 검증한다', (t) => {
  const plan = base();
  plan.issues[1] = { ...issue('P01', 'absent', ['P01', '#123']), title: '태그 없음 #123', type: 'status:open', body: 'missing.md' };
  const r = fixture(t, plan).lint();
  assert.equal(r.status, 2);
  for (const text of ['key 중복', '세그먼트', '#숫자', '성격 라벨', '정의되지 않은 마일스톤', '토큰이어야']) assert.match(r.stdout, new RegExp(text));
});

test('본문 경계 탈출과 누락, 잘못된 JSON 및 설정을 실패 처리한다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.root, 'outside.md'), '외부');
  symlinkSync(path.join(f.root, 'outside.md'), path.join(f.dir, 'link.md'));
  f.plan.issues[0].body = 'link.md';
  f.plan.issues[1].body = 'missing.md';
  f.save();
  const r = f.lint();
  assert.equal(r.status, 2);
  assert.equal(values(r.stdout, 'ERROR').filter((s) => s.includes('본문을 읽을 수 없다')).length, 2);
  writeFileSync(f.file, '{');
  assert.equal(f.lint().status, 2);
  mkdirSync(path.join(f.root, '.issue'), { recursive: true });
  writeFileSync(path.join(f.root, '.issue', 'settings.json'), '{');
  assert.equal(f.lint().status, 2);
});

test('Jira 설정은 읽기 전용으로 거부하고 도움말과 인자 오류를 처리한다', (t) => {
  const f = fixture(t);
  const settings = path.join(f.root, '.issue', 'settings.json');
  writeFileSync(settings, JSON.stringify({ provider: { type: 'jira' } }));
  const r = f.lint();
  assert.equal(r.status, 2);
  assert.match(r.stdout, /GitHub 전용.*Jira/);
  assert.equal(f.run('--help').status, 0);
  assert.equal(f.run().status, 2);
  assert.equal(f.run('lint').status, 2);
  assert.equal(f.run('bogus').status, 2);
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { provider: { type: 'jira' } });
});

test('계획 폴더는 기존 이슈 증거 및 작업 파일 탐색에 섞이지 않는다', (t) => {
  const f = fixture(t);
  const evidence = path.join(f.root, '.issue', '17', 'evidence');
  mkdirSync(evidence, { recursive: true });
  writeFileSync(path.join(evidence, 'comment.md'), '증거');
  const before = listEvidence(f.root, 17);
  mkdirSync(path.join(f.root, '.issue', 'plan', 'evidence'), { recursive: true });
  writeFileSync(path.join(f.root, '.issue', 'plan', 'evidence', 'unrelated.md'), '계획');
  assert.deepEqual(listEvidence(f.root, 17), before);
  assert.deepEqual(before, ['.issue/17/evidence/comment.md']);
  assert.deepEqual(issueWorkFiles(['?? .issue/17/evidence/pr-body.md', '?? .issue/plan/draft/plan.json']), ['.issue/17/evidence/pr-body.md']);
});
