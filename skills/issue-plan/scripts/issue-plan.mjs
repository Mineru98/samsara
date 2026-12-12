#!/usr/bin/env node
import { readFileSync, realpathSync, lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { analyzeDependencies, readIssueSettings } from './issue-common.mjs';
import { planTypeError } from './issue-plan-type.mjs';

const USAGE = `사용법: node issue-plan.mjs <lint|register|status|verify|project|sync> <plan.json>
       node issue-plan.mjs resolve <plan.json> <key|tracking> (--adopt <번호> | --discard)

  lint       등록 전 계획을 검사하고 wave와 재배정안을 출력한다
  register   승인된 계획을 등록하고 중단된 작업을 재개한다 (--dry-run: 사전 검사, --approve-label-plan <값>: 미리보기 승인)
  resolve    생성 결과가 불확실한 항목을 채택하거나 폐기한다
  status     등록 및 치환 완료 여부를 출력한다
  verify     등록된 이슈를 읽어 계획과 대조한다
  project    GitHub 프로젝트를 설정한다 (--name <이름>, --dry-run)
  sync       프로젝트 상태와 wave를 재동기화한다 (--dry-run)
  -h, --help 사용법을 보인다`;
function usageError(reason) { console.error(`✗ ${reason}\n\n${USAGE}`); process.exit(2); }
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
if (!args.length) usageError('명령이 필요하다');
if (!['lint', 'register', 'resolve', 'status', 'verify', 'project', 'sync'].includes(args[0])) usageError(`알 수 없는 명령: ${args[0]}`);
if (!args[1] || args[1].startsWith('-')) usageError(`${args[0]} 에 계획 JSON 경로가 필요하다`);
let dryRun = false, name, approvedLabelPlan, key, adopt, discard = false;
let start = 2;
if (args[0] === 'resolve') {
  key = args[2];
  if (!key || !/^(?:P(?:0[1-9]|[1-9][0-9])|tracking)$/.test(key)) usageError('resolve 에 올바른 key 또는 tracking 이 필요하다');
  start = 3;
}
for (let i = start; i < args.length; i++) {
  if (args[i] === '--dry-run' && ['register', 'project', 'sync'].includes(args[0]) && !dryRun) dryRun = true;
  else if (args[i] === '--name' && args[0] === 'project' && name === undefined && args[i + 1] && !args[i + 1].startsWith('-')) name = args[++i];
  else if (args[i] === '--approve-label-plan' && args[0] === 'register' && approvedLabelPlan === undefined && args[i + 1] && !args[i + 1].startsWith('-')) approvedLabelPlan = args[++i];
  else if (args[0] === 'resolve' && args[i] === '--discard' && !discard && adopt === undefined) discard = true;
  else if (args[0] === 'resolve' && args[i] === '--adopt' && adopt === undefined && !discard) {
    if (!/^[1-9][0-9]*$/.test(args[i + 1] ?? '') || !Number.isSafeInteger(Number(args[i + 1]))) usageError('--adopt 에 1 이상의 안전한 정수 번호가 필요하다');
    adopt = Number(args[++i]);
  }
  else usageError(`알 수 없거나 중복된 인자: ${args[i]}`);
}
if (args[0] === 'resolve' && !discard && adopt === undefined) usageError('--adopt 또는 --discard 가 필요하다');
if (['project', 'sync'].includes(args[0])) {
  const { execute } = await import('./issue-plan-project.mjs');
  await execute(args[0], path.resolve(args[1]), { dryRun, name });
  process.exit(process.exitCode ?? 0);
}
if (args[0] !== 'lint') {
  const { execute } = await import('./issue-plan-register.mjs');
  await execute(args[0], path.resolve(args[1]), { dryRun, approvedLabelPlan, key, adopt, discard });
  process.exit(process.exitCode ?? 0);
}

const output = (name, value) => console.log(`${name}=${JSON.stringify(value)}`);
const errors = [];
const error = (message) => errors.push(message);
const keyPattern = /^P(?:0[1-9]|[1-9][0-9])$/;
const tokenPattern = /^\{\{(P(?:0[1-9]|[1-9][0-9]))\}\}$/;
const forbidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]/u;
const lineString = (v) => typeof v === 'string' && v.length > 0 && !/^ | $/.test(v) && ![...v].some((c) => c !== ' ' && forbidden.test(c));
const reserved = /선행 *이슈|후행 *이슈|(?<![A-Za-z0-9_])(?:[Pp][0-9]+|[A-Z][A-Z0-9_]*-[0-9]+)|#[0-9]+|(?<![A-Za-z0-9_])(?:[Tt][Oo][Dd][Oo]|[Tt][Bb][Dd]|[Ff][Ii][Xx][Mm][Ee])(?![A-Za-z0-9_])/;
const identifier = /(?<![A-Za-z0-9_])(?:[Pp][0-9]+|[A-Z][A-Z0-9_]*-[0-9]+)/;
const plain = (s) => !/[<>\[\]{}#*_~`\\&|]/.test(s);
const invalidLineStart = (s) => /^(?:[-+] |[-+]$|[0-9]+[.)](?: |$))/.test(s) || /^(?:- *)+$|^(?:= *)+$/.test(s);

function readText(file) {
  if (!statSync(file).isFile()) throw new Error('일반 파일이 아니다');
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) throw new Error('BOM 문자 금지');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('UTF-8 인코딩 오류'); }
}

// JSON.parse validates syntax; this walk preserves duplicate decoded property names.
function duplicateFields(text) {
  let i = 0;
  const duplicates = [];
  const ws = () => { while (/[\x20\t\r\n]/.test(text[i] ?? '\0')) i++; };
  function string() {
    const start = i++;
    while (i < text.length) { if (text[i++] === '\\') i++; else if (text[i - 1] === '"') break; }
    return JSON.parse(text.slice(start, i));
  }
  function value(location) {
    ws();
    if (text[i] === '{') {
      i++; ws(); const seen = new Set();
      while (text[i] !== '}') {
        const name = string(); ws(); i++;
        const loc = `${location}.${name}`;
        if (seen.has(name)) duplicates.push(loc); else seen.add(name);
        value(loc); ws(); if (text[i] !== ',') break; i++; ws();
      }
      i++;
    } else if (text[i] === '[') {
      i++; ws(); let n = 0;
      while (text[i] !== ']') { value(`${location}[${n++}]`); ws(); if (text[i] !== ',') break; i++; }
      i++;
    } else if (text[i] === '"') string();
    else { while (i < text.length && !/[\x20\t\r\n,\]}]/.test(text[i])) i++; }
  }
  value('$');
  return duplicates;
}

function validUrl(url, anchor = false) {
  if (anchor) return /^#[A-Za-z0-9_-]+$/.test(url) && !identifier.test(url);
  if (!/^https?:\/\/[A-Za-z0-9._~:/?#@!$&'+,;=-]+$/.test(url) || identifier.test(url)) return false;
  try { const u = new URL(url); return !!u.hostname && !u.username && !u.password && !u.pathname.split('/').some((part) => /^(issues|pull)$/i.test(part)); }
  catch { return false; }
}
function htmlText(s) {
  let pos = 0, display = ''; const stack = [];
  while (pos < s.length) {
    if (s[pos] !== '<') {
      const end = s.indexOf('<', pos); const text = s.slice(pos, end < 0 ? s.length : end);
      if (!plain(text)) return null;
      display += text; pos = end < 0 ? s.length : end; continue;
    }
    const m = /^<\/(div|table|tr|td|p|code|details|summary)>|^<(div|table|tr|td|p|code|details|summary)( open| style="color: #[0-9a-fA-F]{3,4}"| style="color: #[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?")?>/.exec(s.slice(pos));
    if (!m) return null;
    if (m[1]) { if (stack.pop() !== m[1]) return null; }
    else { if (m[3] && !((m[2] === 'details' && m[3] === ' open') || (m[2] === 'div' && m[3].startsWith(' style=')))) return null; stack.push(m[2]); }
    pos += m[0].length;
    if (!stack.length && pos !== s.length) return null;
  }
  return stack.length ? null : display;
}
function inline(s, allowHtml) {
  if (!s || /^ | $/.test(s) || invalidLineStart(s)) return null;
  if (allowHtml && s.startsWith('<') && !/^<https?:\/\//.test(s)) return htmlText(s);
  let display = '';
  for (let i = 0; i < s.length;) {
    const rest = s.slice(i); let m;
    if ((m = /^https?:\/\/[^ ]+/.exec(rest))) { if (!validUrl(m[0])) return null; i += m[0].length; }
    else if ((m = /^<(https?:\/\/[^ >]+)>/.exec(rest))) { if (!validUrl(m[1])) return null; i += m[0].length; }
    else if ((m = /^\[([^\]]+)\]\(([^)]+)\)/.exec(rest))) {
      if (!plain(m[1]) || !lineString(m[1]) || !validUrl(m[2], m[2].startsWith('#'))) return null;
      display += m[1]; i += m[0].length;
    } else if ((m = /^`([^`]+)`/.exec(rest))) {
      if (/[<>\[\]{}]/.test(m[1])) return null; display += m[1]; i += m[0].length;
    } else {
      if (!plain(s[i])) return null;
      display += s[i++];
    }
  }
  return display;
}

const headings = ['## 배경', '## 설명', '## 요구사항', '## 현재 동작 / 기대 동작', '## 재현 조건', '## 완료 기준', '## 영향 범위 (추정)', '## 참고'];
function parseBody(text, file) {
  const lines = text.split('\n');
  const fail = (n, reason) => error(`${file}:${n}: ${reason}`);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (n === lines.length - 1 && !line) continue;
    if (/ $/.test(line) || [...line].some((c) => c !== ' ' && forbidden.test(c))) { fail(n + 1, '허용되지 않는 문자 또는 줄 끝 공백'); return null; }
  }
  if (!text.endsWith('\n')) { fail(lines.length, '마지막 줄 LF 형식 오류'); return null; }
  lines.pop(); let i = 0, previous = -1, count = 0;
  while (i < lines.length && lines[i] !== '## 선행 이슈') {
    const h = headings.indexOf(lines[i]);
    if (h < 0 || h <= previous) { fail(i + 1, '설명 제목 문법 또는 순서 오류'); return null; }
    previous = h; count++; i++;
    if (lines[i] !== '') { fail(i + 1, '제목 다음 빈 줄 형식 오류'); return null; }
    i++; let rows = 0, displays = [];
    while (i < lines.length) {
      if (lines[i] === '') {
        if (lines[i + 1]?.startsWith('## ') || i + 1 >= lines.length) { i++; break; }
        i++;
        if (lines[i] === '') { fail(i + 1, '빈 줄 문법 오류'); return null; }
      }
      const n = i + 1; let row = lines[i++]; let list = false;
      if (row.startsWith('- [ ] ') || row.startsWith('- [x] ')) { row = row.slice(6); list = true; }
      else if (row.startsWith('- ')) { row = row.slice(2); list = true; }
      const display = inline(row, !list);
      if (display === null || reserved.test(display)) { fail(n, '허용되지 않는 문법 또는 예약 참조/자리표시자'); return null; }
      displays.push(display); rows++;
    }
    if (!rows) { fail(i + 1, '설명 내용 문법 오류'); return null; }
    if (reserved.test(displays.join(' '))) { fail(i, '예약 관계 참조'); return null; }
  }
  if (!count) { fail(i + 1, '설명 제목이 필요하다'); return null; }
  const result = {};
  for (const [name, heading] of [['pre', '## 선행 이슈'], ['post', '## 후행 이슈']]) {
    if (lines[i] !== heading) { fail(i + 1, `${heading} 제목 문법 오류`); return null; }
    i++;
    if (lines[i] !== '') { fail(i + 1, '관계 제목 다음 빈 줄 형식 오류'); return null; }
    i++; const entries = []; const seen = new Set();
    if (lines[i] === '없음') i++;
    else {
      while (i < lines.length && lines[i] !== '') {
        const m = /^- (\{\{P(?:0[1-9]|[1-9][0-9])\}\})$/.exec(lines[i]);
        if (!m) { fail(i + 1, `${heading} 목록 토큰 문법 오류`); return null; }
        if (seen.has(m[1])) fail(i + 1, `${heading} 중복 토큰 ${m[1]}`);
        else { seen.add(m[1]); entries.push({ key: m[1].slice(2, -2), location: `${file}:${i + 1}` }); }
        i++;
      }
      if (!entries.length) { fail(i + 1, `${heading} 빈 목록 문법 오류`); return null; }
    }
    result[name] = entries;
    if (name === 'pre') { if (lines[i] !== '') { fail(i + 1, '관계 구역 사이 빈 줄 문법 오류'); return null; } i++; }
  }
  if (i !== lines.length) { fail(i + 1, '본문 끝 문법 오류'); return null; }
  return result;
}

function fields(obj, allowed, loc) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { error(`${loc}: 객체 형식 오류`); return false; }
  for (const name of Object.keys(obj)) if (!allowed.includes(name)) error(`${loc}.${name}: 허용되지 않은 필드`);
  for (const name of allowed.filter((n) => !['sources', 'trackingIssue'].includes(n))) if (!Object.hasOwn(obj, name)) error(`${loc}.${name}: 필수 필드 누락`);
  return true;
}

try {
  if (readIssueSettings({ persist: false }).provider?.type === 'jira') throw new Error('issue-plan 은 GitHub 전용이며 Jira는 지원하지 않는다');
  const file = path.resolve(args[1]);
  let text;
  try { text = readText(file); } catch (e) { throw new Error(`${file}: ${e.message}`); }
  let plan;
  try { plan = JSON.parse(text); } catch (e) { throw new Error(`${file}: JSON 구문 오류 (${e.message})`); }
  const duplicates = duplicateFields(text);
  for (const loc of duplicates) error(`${loc}: 중복 필드`);
  if (!fields(plan, ['version', 'milestones', 'issues', 'sources', 'trackingIssue'], '$')) throw new Error('$: 계획은 JSON 객체여야 한다');
  if (!lineString(plan.version) || !/^version:(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(plan.version)) error('$.version: 형식 오류');
  if (plan.sources !== undefined && (!Array.isArray(plan.sources) || plan.sources.some((s) => !lineString(s)))) error('$.sources: 문자열 배열 형식 오류');
  if (plan.trackingIssue !== undefined && typeof plan.trackingIssue !== 'boolean') error('$.trackingIssue: boolean 형식 오류');
  if (!Array.isArray(plan.milestones) || !plan.milestones.length) error('$.milestones: 하나 이상의 마일스톤 필요');
  if (!Array.isArray(plan.issues) || !plan.issues.length) error('$.issues: 하나 이상의 이슈 필요');
  const milestones = new Map(), orders = new Set(), used = new Set();
  let assignmentsValid = true;
  for (const [i, m] of (Array.isArray(plan.milestones) ? plan.milestones : []).entries()) {
    const loc = `milestones[${i}]`;
    if (!fields(m, ['name', 'description', 'order'], loc)) { assignmentsValid = false; continue; }
    if (!lineString(m.name)) { error(`${loc}.name: 이름 형식 오류`); assignmentsValid = false; }
    else if (milestones.has(m.name)) { error(`${loc}.name: 마일스톤 이름 중복 ${m.name}`); assignmentsValid = false; }
    else milestones.set(m.name, m);
    if (!lineString(m.description)) error(`${loc}.description: 설명 형식 오류`);
    if (!Number.isSafeInteger(m.order) || m.order < 1 || orders.has(m.order)) { error(`${loc}.order: 마일스톤 순서 오류 또는 중복`); assignmentsValid = false; }
    else orders.add(m.order);
  }
  const issues = Array.isArray(plan.issues) ? plan.issues : [];
  const keys = new Map(), validIssues = [], titles = new Set(), bodies = new Map(), declarations = new Map();
  let graphValid = duplicates.length === 0;
  const root = realpathSync(path.dirname(file));
  for (const [i, issue] of issues.entries()) {
    const loc = `issues[${i}]`;
    if (!fields(issue, ['key', 'title', 'type', 'milestone', 'predecessors', 'body'], loc)) { graphValid = false; assignmentsValid = false; continue; }
    const key = issue.key;
    if (!lineString(key) || !keyPattern.test(key)) { error(`${loc}.key: key 형식 오류`); graphValid = false; }
    else if (keys.has(key)) { error(`${loc}.key: key 중복 ${key}`); graphValid = false; }
    else { keys.set(key, validIssues.length + 1); validIssues.push(issue); }
    if (!lineString(issue.title)) error(`${loc}.title: 제목 형식 오류`);
    else {
      if (titles.has(issue.title)) error(`${loc}.title: 제목 중복 ${issue.title}`); titles.add(issue.title);
      const m = /^((?:\[(?:FE|BE|Agent|MCP|Plugin|Infra|Docs)\])+){1} (.+)$/.exec(issue.title);
      if (!m || new Set(m[1].match(/\[[^\]]+\]/g)).size !== m[1].match(/\[[^\]]+\]/g).length) error(`${loc}.title: 세그먼트 태그 형식 오류`);
      else if (!lineString(m[2]) || !plain(m[2]) || invalidLineStart(m[2]) || reserved.test(m[2])) error(`${loc}.title: 예약 참조 또는 자리표시자`);
    }
    const typeError = lineString(issue.type) ? planTypeError(issue.type) : '성격 라벨 형식 오류';
    if (typeError) error(`${keys.has(key) ? key : loc}.type: ${typeError}`);
    if (!lineString(issue.milestone) || !milestones.has(issue.milestone)) { error(`${loc}.milestone: 정의되지 않은 마일스톤 또는 배정 누락`); assignmentsValid = false; }
    else used.add(issue.milestone);
    const pred = { entries: [], known: Array.isArray(issue.predecessors) };
    if (!pred.known) { error(`${loc}.predecessors: 배열 형식 오류`); graphValid = false; }
    else {
      const seen = new Set();
      for (const [j, token] of issue.predecessors.entries()) {
        const m = lineString(token) && tokenPattern.exec(token);
        if (!m) { error(`${loc}.predecessors[${j}]: 토큰 형식 오류`); pred.known = false; graphValid = false; continue; }
        if (seen.has(m[1])) { error(`${loc}.predecessors[${j}]: 중복 토큰 ${token}`); graphValid = false; }
        else { seen.add(m[1]); pred.entries.push({ key: m[1], location: `${loc}.predecessors[${j}]` }); }
      }
    }
    declarations.set(issue, pred);
    if (!lineString(key) || !keyPattern.test(key) || issue.body !== `${key}.md`) { error(`${loc}.body: 본문 파일 경로 형식 오류`); graphValid = false; continue; }
    const bodyFile = path.join(root, issue.body);
    try {
      if (!lstatSync(bodyFile).isFile()) throw new Error('본문 symlink 또는 일반 파일 아님');
      const resolved = realpathSync(bodyFile);
      if (path.dirname(resolved) !== root) throw new Error('본문 경로 경계 오류');
      const before = errors.length;
      const body = parseBody(readText(resolved), issue.body);
      bodies.set(issue, body);
      if (!body || errors.length !== before) graphValid = false;
    } catch (e) { error(`${loc}.body (${issue.body}): 본문을 읽을 수 없다 (${e.message})`); graphValid = false; }
  }
  for (const name of milestones.keys()) if (!used.has(name)) error(`milestones: 빈 마일스톤 ${name}`);
  const edges = new Map();
  function add(source, from, to, location) {
    if (!keys.has(from) || !keys.has(to)) { error(`${location}: 없는 key ${!keys.has(from) ? from : to}`); graphValid = false; return; }
    const id = `${from},${to}`;
    if (!edges.has(id)) edges.set(id, { from, to, sources: new Set(), locations: [] });
    edges.get(id).sources.add(source);
    edges.get(id).locations.push(location);
  }
  for (const issue of validIssues) {
    for (const entry of declarations.get(issue)?.entries ?? []) add('JSON predecessors', entry.key, issue.key, entry.location);
    const body = bodies.get(issue);
    for (const entry of body?.pre ?? []) add('본문 선행', entry.key, issue.key, entry.location);
    for (const entry of body?.post ?? []) add('본문 후행', issue.key, entry.key, entry.location);
  }
  for (const edge of edges.values()) {
    const from = validIssues[keys.get(edge.from) - 1], to = validIssues[keys.get(edge.to) - 1];
    const available = [['JSON predecessors', declarations.get(to)?.known], ['본문 선행', !!bodies.get(to)], ['본문 후행', !!bodies.get(from)]];
    for (const [source, known] of available) if (known && !edge.sources.has(source)) { error(`${edge.locations.join(', ')}: ${edge.from} → ${edge.to}: ${source} 누락 불일치`); graphValid = false; }
  }
  const graph = new Map(validIssues.map((_, i) => [i + 1, { status: 'open', predecessors: [] }]));
  for (const edge of edges.values()) graph.get(keys.get(edge.to)).predecessors.push(keys.get(edge.from));
  const analysis = analyzeDependencies(graph);
  for (const cycle of analysis.cycles) {
    const members = new Set(cycle.map((n) => validIssues[n - 1].key));
    const evidence = [...edges.values()].filter((e) => members.has(e.from) && members.has(e.to)).map((e) => `${e.from}→${e.to}: ${[...e.sources].join(', ')}`);
    error(`issues: 순환: ${[...members].join(', ')}${graphValid ? '' : ` (불일치 입력 단서: ${evidence.join('; ')})`}`);
  }
  let inversion = false;
  for (const edge of edges.values()) {
    const from = validIssues[keys.get(edge.from) - 1], to = validIssues[keys.get(edge.to) - 1];
    const a = milestones.get(from.milestone), b = milestones.get(to.milestone);
    if (a && b && a.order > b.order) { inversion = true; error(`issues: 마일스톤 순서 위반 ${edge.from} (${a.name}) → ${edge.to} (${b.name})${graphValid ? '' : ` (불일치 입력 단서: ${[...edge.sources].join(', ')})`}`); }
  }
  if (graphValid && assignmentsValid && analysis.order && !analysis.cycles.length) {
    const targets = new Map(), waves = new Map();
    for (const n of analysis.order) {
      const issue = validIssues[n - 1]; let target = milestones.get(issue.milestone);
      for (const p of graph.get(n).predecessors) if (targets.get(p).order > target.order) target = targets.get(p);
      targets.set(n, target);
      if (target.name !== issue.milestone) output('SUGGESTION', { key: issue.key, from: issue.milestone, to: target.name });
      waves.set(n, 1 + Math.max(0, ...graph.get(n).predecessors.map((p) => waves.get(p))));
    }
    if (!errors.length) for (const n of analysis.order) output('WAVE', { key: validIssues[n - 1].key, wave: waves.get(n) });
  } else if (inversion) error('issues: 관계 또는 배정이 확정되지 않아 재배정 제안을 유보한다');
} catch (e) { error(e.message); }
for (const message of errors) output('ERROR', message);
output('RESULT', errors.length ? 'invalid' : 'valid');
process.exitCode = errors.length ? 2 : 0;
