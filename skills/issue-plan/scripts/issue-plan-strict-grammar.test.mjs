import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./issue-plan.mjs', import.meta.url));
const values = (output, key) => output.split('\n').filter((line) => line.startsWith(`${key}=`)).map((line) => JSON.parse(line.slice(key.length + 1)));
const body = (pre = '없음', post = '없음', narrative = '설정을 검증한다.') => `## 설명\n\n${narrative}\n\n## 선행 이슈\n\n${pre}\n\n## 후행 이슈\n\n${post}\n`;

function fixture(t, linked = false) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'issue-plan-strict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.issue', 'plan', 'draft');
  mkdirSync(dir, { recursive: true });
  const plan = {
    version: 'version:0.4.5',
    milestones: [{ name: 'one', description: 'first', order: 1 }, { name: 'two', description: 'second', order: 2 }],
    issues: [
      { key: 'P01', title: '[Plugin] 기반 구현', type: 'enhancement', milestone: 'one', predecessors: [], body: 'P01.md' },
      { key: 'P02', title: '[Plugin] 기능 확장', type: 'enhancement', milestone: 'two', predecessors: linked ? ['{{P01}}'] : [], body: 'P02.md' },
    ],
  };
  const file = path.join(dir, 'plan.json');
  const save = () => writeFileSync(file, JSON.stringify(plan));
  const writeBody = (key, text) => writeFileSync(path.join(dir, `${key}.md`), text);
  save();
  writeBody('P01', body('없음', linked ? '- {{P02}}' : '없음'));
  writeBody('P02', body(linked ? '- {{P01}}' : '없음'));
  const lint = () => spawnSync(process.execPath, [script, 'lint', file], { encoding: 'utf8', env: { ...process.env, HOME: root } });
  return { root, dir, file, plan, save, writeBody, lint };
}

function invalid(result, location, reason) {
  const errors = values(result.stdout, 'ERROR');
  const checks = [
    ['exit', result.status === 2],
    ['RESULT=invalid', JSON.stringify(values(result.stdout, 'RESULT')) === '["invalid"]'],
    ['WAVE 없음', values(result.stdout, 'WAVE').length === 0],
    [`오류 위치 ${location}`, errors.some((error) => location.test(error))],
    [`실패 원인 ${reason}`, errors.some((error) => location.test(error) && reason.test(error))],
  ];
  assert.deepEqual(checks.filter(([, passed]) => !passed).map(([name]) => name), [], `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
}

const bodyLocation = (line) => new RegExp(`P02\\.md.*(?:[:( ]${line}\\b|줄\\s*${line}\\b|line\\s*${line}\\b)`, 'i');
const syntaxReason = /문법|형식|구조|허용|제목|목록|토큰|구문|문자|공백|탭|줄|syntax|invalid/i;
const reservedReason = /예약|참조|자리표시자|관계|허용|식별자|토큰|placeholder|reserved/i;

test('정규 독립·관계 계획과 허용 HTML, URL, anchor, 일반 서술은 통과한다', async (t) => {
  const narratives = [
    '선행 작업을 먼저 완료한다.',
    '<table><tr><td>내용</td></tr></table>',
    '<p><code>예시</code></p>',
    '<div style="color: #123">설명</div>',
    'https://example.com/TODO',
    '[문서](#789) https://example.com/#123',
  ];
  for (const linked of [false, true]) for (const narrative of narratives) await t.test(`${linked ? '관계' : '독립'}: ${narrative}`, (t) => {
    const f = fixture(t, linked);
    f.writeBody('P02', body(linked ? '- {{P01}}' : '없음', '없음', narrative));
    const before = [f.file, path.join(f.dir, 'P01.md'), path.join(f.dir, 'P02.md')].map((file) => readFileSync(file));
    const result = f.lint();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(values(result.stdout, 'RESULT'), ['valid']);
    assert.deepEqual(values(result.stdout, 'WAVE'), [{ key: 'P01', wave: 1 }, { key: 'P02', wave: linked ? 2 : 1 }]);
    assert.equal(f.lint().stdout, result.stdout);
    assert.deepEqual([f.file, path.join(f.dir, 'P01.md'), path.join(f.dir, 'P02.md')].map((file) => readFileSync(file)), before);
  });
});

test('제목은 목록이나 구분선 형태로 시작할 수 없다', async (t) => {
  for (const title of ['- nested', '+ nested', '1. nested', '1) nested', '- - -', '= = =']) await t.test(`거부: ${title}`, (t) => {
    const f = fixture(t);
    f.plan.issues[1].title = `[Plugin] ${title}`;
    f.save();
    invalid(f.lint(), /issues\[1\]\.title/, /형식|예약|자리표시자/);
  });
  for (const title of ['nested', '-named', '1.version']) await t.test(`허용: ${title}`, (t) => {
    const f = fixture(t);
    f.plan.issues[1].title = `[Plugin] ${title}`;
    f.save();
    const result = f.lint();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(values(result.stdout, 'RESULT'), ['valid']);
  });
});

test('헤더와 목록 문법은 관계 유무와 무관하게 원인과 위치를 보고한다', async (t) => {
  const cases = [
    ['헤더 뒤 공백', (s) => s.replace('## 선행 이슈\n', '## 선행 이슈 \n')],
    ['닫는 제목', (s) => s.replace('## 선행 이슈\n', '## 선행 이슈 ##\n')],
    ['제목 들여쓰기', (s) => s.replace('## 선행 이슈\n', ' ## 선행 이슈\n')],
    ['setext', (s) => s.replace('## 선행 이슈\n', '선행 이슈\n---\n')],
    ['탭', (s) => s.replace('## 선행 이슈\n', '## 선행 이슈\t\n')],
    ['CRLF', (s) => s.replaceAll('\n', '\r\n')],
    ['숨긴 제목', (s) => s.replace('## 선행 이슈\n', '<!-- ## 선행 이슈 -->\n')],
    ['숨긴 토큰', (s) => s.replace('없음\n\n## 후행', '<!-- {{P01}} -->\n\n## 후행').replace('- {{P01}}\n\n## 후행', '<!-- {{P01}} -->\n\n## 후행')],
    ['별표 목록', (s) => s.replace(/(?:없음|- \{\{P01\}\})\n\n## 후행/, '* {{P01}}\n\n## 후행')],
    ['더하기 목록', (s) => s.replace(/(?:없음|- \{\{P01\}\})\n\n## 후행/, '+ {{P01}}\n\n## 후행')],
    ['맨 key', (s) => s.replace(/(?:없음|- \{\{P01\}\})\n\n## 후행/, '- P01\n\n## 후행')],
    ['잘못된 중괄호', (s) => s.replace(/(?:없음|- \{\{P01\}\})\n\n## 후행/, '- {{P01}\n\n## 후행')],
  ];
  for (const [name, mutate] of cases) for (const linked of [false, true]) await t.test(`${name} / ${linked ? '관계' : '독립'}`, (t) => {
    const f = fixture(t, linked);
    f.writeBody('P02', mutate(body(linked ? '- {{P01}}' : '없음')));
    const line = name === 'CRLF' ? 1 : /목록|맨 key|중괄호|숨긴 토큰/.test(name) ? 7 : 5;
    invalid(f.lint(), bodyLocation(line), syntaxReason);
  });
});

test('설명 구역의 예약 관계 표기는 관계 유무와 무관하게 거부한다', async (t) => {
  const cases = ['선행 이슈: 123', '후행 이슈: CORE', 'P99 작업 이후 시작한다.', '<issue title>', 'https://example.com/TODO TODO', '이슈 #123', '[문서](#P01)', 'https://example.com/issues/123'];
  for (const narrative of cases) for (const linked of [false, true]) await t.test(`${narrative} / ${linked ? '관계' : '독립'}`, (t) => {
    const f = fixture(t, linked);
    f.writeBody('P02', body(linked ? '- {{P01}}' : '없음', '없음', narrative));
    invalid(f.lint(), bodyLocation(3), reservedReason);
  });
});

test('중복 및 존재하지 않는 관계는 출처와 원인을 보고한다', async (t) => {
  for (const [name, pre, reason] of [
    ['중복 토큰', '- {{P01}}\n- {{P01}}', /중복|duplicate/i],
    ['없는 key', '- {{P99}}', /없|미정의|unknown|존재/i],
  ]) await t.test(name, (t) => {
    const f = fixture(t, true);
    f.writeBody('P02', body(pre));
    invalid(f.lint(), bodyLocation(name === '중복 토큰' ? 8 : 7), reason);
  });
});

test('JSON 필드의 타입, 미등록 필드와 디코딩 후 중복 키를 거부한다', async (t) => {
  const cases = [
    ['key 배열', (f) => { f.plan.issues[0].key = ['P01']; f.save(); }, /issues\[0\].*key/i, /타입|문자열|형식|type|string/i],
    ['최상위 미등록 필드', (f) => { f.plan.extra = true; f.save(); }, /extra|최상위|\$/i, /필드|속성|허용|unknown|field/i],
    ['항목 미등록 필드', (f) => { f.plan.issues[0].extra = true; f.save(); }, /issues\[0\]/i, /extra|필드|속성|허용|unknown/i],
    ['일반 중복 필드', (f) => writeFileSync(f.file, readFileSync(f.file, 'utf8').replace('"version":', '"version":"version:0.4.5","version":')), /version/i, /중복|duplicate/i],
    ['escape된 중복 필드', (f) => writeFileSync(f.file, readFileSync(f.file, 'utf8').replace('"predecessors":', '"predecessors":[],"prede\\u0063essors":')), /predecessors/i, /중복|duplicate/i],
  ];
  for (const [name, mutate, location, reason] of cases) await t.test(name, (t) => {
    const f = fixture(t);
    mutate(f);
    invalid(f.lint(), location, reason);
  });
});

test('손상된 바이트와 본문 경로는 실패 사유와 위치를 보고한다', async (t) => {
  const cases = [
    ['JSON UTF-8', (f) => writeFileSync(f.file, Buffer.from([0xff])), /plan\.json|JSON/i, /UTF|인코딩|읽|구문|바이트/i],
    ['본문 UTF-8', (f) => writeFileSync(path.join(f.dir, 'P02.md'), Buffer.from([0xff])), /P02\.md/i, /UTF|인코딩|읽|문자|바이트/i],
    ['본문 BOM', (f) => f.writeBody('P02', `﻿${body()}`), /P02\.md/i, /BOM|인코딩|문자|형식/i],
    ['상위 경로', (f) => { f.plan.issues[1].body = '../P02.md'; f.save(); }, /issues\[1\].*body|P02\.md/i, /경로|파일|body/i],
    ['symlink', (f) => { rmSync(path.join(f.dir, 'P02.md')); symlinkSync(path.join(f.dir, 'P01.md'), path.join(f.dir, 'P02.md')); }, /issues\[1\].*body|P02\.md/i, /symlink|심볼릭|링크|파일/i],
  ];
  for (const [name, mutate, location, reason] of cases) await t.test(name, (t) => {
    const f = fixture(t);
    mutate(f);
    invalid(f.lint(), location, reason);
  });
});

test('본문 관계만 선언된 역전은 JSON 누락과 역전 단서를 보고한다', (t) => {
  const f = fixture(t);
  f.plan.issues[0].milestone = 'two';
  f.plan.issues[1].milestone = 'one';
  f.save();
  f.writeBody('P01', body('없음', '- {{P02}}'));
  f.writeBody('P02', body('- {{P01}}'));
  const result = f.lint();
  invalid(result, /P01.*P02|P02.*P01/i, /불일치|누락|missing/i);
  const errors = values(result.stdout, 'ERROR');
  assert.ok(errors.some((error) => /JSON|predecessors/i.test(error) && /누락|불일치|missing/i.test(error)), result.stdout);
  assert.ok(errors.some((error) => /마일스톤|역전/i.test(error)), result.stdout);
  assert.deepEqual(values(result.stdout, 'SUGGESTION'), []);
});

test('대칭인 역전은 정식 오류와 재배정안을 출력한다', (t) => {
  const f = fixture(t, true);
  f.plan.issues[0].milestone = 'two';
  f.plan.issues[1].milestone = 'one';
  f.save();
  const result = f.lint();
  invalid(result, /P01.*P02|P02.*P01/i, /마일스톤|역전/i);
  assert.deepEqual(values(result.stdout, 'SUGGESTION'), [{ key: 'P02', from: 'one', to: 'two' }]);
});

test('후행만 선언한 역전은 양쪽 누락과 역전 단서를 보고한다', (t) => {
  const f = fixture(t);
  f.plan.issues[0].milestone = 'two';
  f.plan.issues[1].milestone = 'one';
  f.save();
  f.writeBody('P01', body('없음', '- {{P02}}'));
  const result = f.lint();
  const errors = values(result.stdout, 'ERROR');
  invalid(result, /P01.*P02|P02.*P01/i, /불일치|누락|missing/i);
  assert.ok(errors.some((error) => /JSON|predecessors/i.test(error) && /누락|불일치|missing/i.test(error)), result.stdout);
  assert.ok(errors.some((error) => /본문|선행/i.test(error) && /누락|불일치|missing/i.test(error)), result.stdout);
  assert.ok(errors.some((error) => /마일스톤|역전/i.test(error)), result.stdout);
  assert.deepEqual(values(result.stdout, 'SUGGESTION'), []);
});
