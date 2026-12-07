#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { analyzeDependencies, predecessorNumbers, successorNumbers, readIssueSettings, typeLabels } from './issue-common.mjs';
import { markdownLines } from './issue-media.mjs';

const USAGE = `사용법: node issue-plan.mjs lint <plan.json>

  lint       등록 전 계획을 검사하고 wave와 재배정안을 출력한다
  -h, --help 사용법을 보인다`;

function usageError(reason) {
  console.error(`✗ ${reason}\n\n${USAGE}`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (!args.length) usageError('명령이 필요하다');
if (args[0] !== 'lint') usageError(`알 수 없는 명령: ${args[0]}`);
if (args.length !== 2 || args[1].startsWith('-')) usageError('lint 에 계획 JSON 경로가 필요하다');

const output = (name, value) => console.log(`${name}=${JSON.stringify(value)}`);
const errors = [];
const error = (message) => errors.push(message);
const filled = (value) => typeof value === 'string' && value.trim().length > 0;
const keyPattern = /^[A-Z][A-Z0-9_-]*$/;
const tokenPattern = /^\{\{([A-Z][A-Z0-9_-]*)\}\}$/;

try {
  if (readIssueSettings({ persist: false }).provider?.type === 'jira') {
    output('ERROR', 'issue-plan 은 GitHub 전용이며 Jira는 지원하지 않는다');
    process.exit(2);
  }
  const file = path.resolve(args[1]);
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('계획은 JSON 객체여야 한다');
  if (!/^version:\d+\.\d+\.\d+$/.test(plan.version ?? '')) error('version 은 version:X.Y.Z 형식이어야 한다');
  if (!Array.isArray(plan.milestones)) error('milestones 는 배열이어야 한다');
  if (!Array.isArray(plan.issues) || plan.issues.length === 0) error('issues 는 하나 이상의 항목을 담은 배열이어야 한다');
  if (plan.sources !== undefined && (!Array.isArray(plan.sources) || plan.sources.some((s) => !filled(s)))) error('sources 는 문서 경로 문자열 배열이어야 한다');
  if (plan.trackingIssue !== undefined && typeof plan.trackingIssue !== 'boolean') error('trackingIssue 는 boolean 이어야 한다');
  const milestones = new Map();
  const orders = new Set();
  for (const [index, m] of (Array.isArray(plan.milestones) ? plan.milestones : []).entries()) {
    if (!m || typeof m !== 'object' || !filled(m.name)) { error(`milestones[${index}]: 이름 누락`); continue; }
    if (milestones.has(m.name)) error(`마일스톤 이름 중복: ${m.name}`);
    if (!filled(m.description)) error(`마일스톤 설명 누락: ${m.name}`);
    if (!Number.isInteger(m.order) || m.order < 1) error(`마일스톤 순서는 양의 정수여야 한다: ${m.name}`);
    else if (orders.has(m.order)) error(`마일스톤 순서 중복: ${m.order}`);
    else orders.add(m.order);
    if (!milestones.has(m.name)) milestones.set(m.name, m);
  }
  const issues = Array.isArray(plan.issues) ? plan.issues : [];
  const keys = new Map();
  const titles = new Set();
  const used = new Set();
  const validIssues = [];
  let badBodyGraph = false;
  const bodyDir = realpathSync(path.dirname(file));
  for (const [index, issue] of issues.entries()) {
    if (!issue || typeof issue !== 'object' || Array.isArray(issue)) { error(`issues[${index}]: 객체가 필요하다`); continue; }
    const label = filled(issue.key) ? issue.key : `issues[${index}]`;
    if (typeof issue.key !== 'string' || !keyPattern.test(issue.key)) error(`${label}: key 형식 오류`);
    else if (keys.has(issue.key)) error(`key 중복: ${issue.key}`);
    else { keys.set(issue.key, validIssues.length + 1); validIssues.push(issue); }
    if (!filled(issue.title)) error(`${label}: 제목 누락`);
    else {
      if (titles.has(issue.title.trim())) error(`제목 중복: ${issue.title.trim()}`);
      titles.add(issue.title.trim());
      if (!/^\[[^\]\n]+\]\s*\S/.test(issue.title)) error(`${label}: 제목에 세그먼트 태그가 필요하다`);
      if (/#\d+\b/.test(issue.title)) error(`${label}: #숫자 이슈 참조는 사용할 수 없다`);
    }
    if (!filled(issue.type) || !typeLabels([issue.type]).length || /^version:/i.test(issue.type)) error(`${label}: 성격 라벨 누락 또는 유효하지 않음`);
    if (!filled(issue.milestone)) error(`${label}: 마일스톤 누락`);
    else if (!milestones.has(issue.milestone)) error(`${label}: 정의되지 않은 마일스톤 ${issue.milestone}`);
    else used.add(issue.milestone);
    if (!Array.isArray(issue.predecessors)) error(`${label}: predecessors 는 배열이어야 한다`);
    if (!filled(issue.body)) { error(`${label}: 본문 경로 누락`); badBodyGraph = true; }
    else {
      try {
        const bodyPath = realpathSync(path.resolve(bodyDir, issue.body));
        const relative = path.relative(bodyDir, bodyPath);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('본문은 계획 폴더 안에 있어야 한다');
        const body = readFileSync(bodyPath, 'utf8');
        if (!body.trim()) error(`${label}: 본문이 비어 있다`);
        const referenceText = body.replace(/<!--[\s\S]*?-->|https?:\/\/[^\s<>()]+|(?<=\]\()#[^\s)]+|<\/?[a-z][a-z0-9-]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/gi, '');
        if (/#\d+\b/.test(referenceText)) error(`${label}: #숫자 이슈 참조는 사용할 수 없다`);
        for (const token of new Set(body.match(/<!--[\s\S]*?-->|https?:\/\/[^\s<>()]+|\{\{[^{}\n]+\}\}|<(?:"[^"\n]*"|'[^'\n]*'|[^<>\n])+>|\b(?:TODO|TBD|FIXME)\b/g) ?? [])) {
          const match = token.match(tokenPattern);
          if (match) {
            if (!issues.some((i) => i?.key === match[1])) error(`${label}: 본문에 없는 key ${token}`);
          } else if (/^<issue\s+title>$/i.test(token)) error(`${label}: 자리표시자 ${token}`);
          else if (!/^<!--[\s\S]*-->$/.test(token)
            && !/^https?:\/\//.test(token)
            && !/^<(?:[a-z][a-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+)>$/i.test(token)
            && !/^<\/?[a-z][a-z0-9-]*(?:\s+[a-z_:][a-z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>$/i.test(token)) error(`${label}: 자리표시자 ${token}`);
        }
        const bodyPredecessors = new Set();
        let inSection = false;
        const lines = [...markdownLines(body.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, '')))];
        for (let i = 0; i < lines.length; i++) {
          const { line, text, containerText, list, indented, code } = lines[i];
          if (code || indented || line.replace(/\r$/, '') !== containerText || /^ {0,3}>/.test(line)) continue;
          const atx = !list && /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(text);
          const next = lines[i + 1];
          const setext = !atx && !list && text.trim() && next && !next.code && !next.indented
            && next.line.replace(/\r$/, '') === next.containerText
            && /^ {0,3}(?:=+|-+)[ \t]*$/.test(next.text);
          if (atx || setext) {
            const level = atx ? atx[1].length : (next.text.trim()[0] === '=' ? 1 : 2);
            const title = atx ? atx[2].replace(/[ \t]+#+[ \t]*$/, '').trim() : text.trim();
            if (level <= 2) {
              inSection = level === 2 && title === '선행 이슈';
              if (title === '선행 이슈' && !/^##\s+선행 이슈\s*$/.test(line)) {
                error(`${label}: 선행 이슈 제목은 ## 선행 이슈 형식이어야 한다`);
                badBodyGraph = true;
              }
            }
            if (setext) i++;
            continue;
          }
          if (inSection) {
            const content = line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '');
            if (content && content !== '없음' && !tokenPattern.test(content)) {
              error(`${label}: 선행 이슈는 {{KEY}} 토큰이어야 한다: ${content}`);
              badBodyGraph = true;
            }
            for (const token of line.match(/\{\{[A-Z][A-Z0-9_-]*\}\}/g) ?? []) bodyPredecessors.add(token);
          }
        }
        const numberedBody = body.replace(/\{\{([A-Z][A-Z0-9_-]*)\}\}/g, (token, key) => {
          const index = issues.findIndex((item) => item?.key === key);
          return index < 0 ? token : `#${index + 1}`;
        });
        const actual = { 선행: new Set(), 후행: new Set() };
        const rawLines = body.split(/\r?\n/);
        let direction = null;
        let tokenIndex = 0;
        for (let i = 0; i < lines.length; i++) {
          const entry = lines[i];
          const raw = rawLines[i] ?? '';
          const topLevel = !entry.code && !entry.indented && entry.line.replace(/\r$/, '') === entry.containerText;
          const heading = topLevel && !entry.list && /^ {0,3}(#{1,2})(?:[ \t]+|$)/.test(entry.text);
          const next = lines[i + 1];
          const setext = topLevel && !entry.list && entry.text.trim() && next && !next.code && !next.indented
            && /^ {0,3}(?:=+|-+)[ \t]*$/.test(next.text);
          if (heading || setext) {
            const match = !setext && /^##\s+(선행|후행) 이슈\s*$/.exec(entry.line);
            direction = match ? match[1] : null;
          }
          const tokens = raw.match(/\{\{[A-Z][A-Z0-9_-]*\}\}/g) ?? [];
          const item = topLevel && direction && /^\s*[-*]\s+(\{\{[A-Z][A-Z0-9_-]*\}\})\s*$/.exec(entry.line);
          if (tokens.length) {
            if (!item || tokens.length !== 1 || raw.trim() !== entry.line.trim()) {
              error(`${label}: 파싱할 수 없는 선후 관계 참조 ${tokens.join(', ')}`);
              badBodyGraph = true;
            } else {
              const index = issues.findIndex((issue) => `{{${issue?.key}}}` === item[1]);
              if (index >= 0) {
                actual[direction].add(index + 1);
                let position = 0;
                const marker = issues.length + 1;
                const probe = body.replace(/\{\{([A-Z][A-Z0-9_-]*)\}\}/g, (token, key) => {
                  if (position++ === tokenIndex) return `#${marker}`;
                  const n = issues.findIndex((issue) => issue?.key === key);
                  return n < 0 ? token : `#${n + 1}`;
                });
                const parsed = direction === '선행' ? predecessorNumbers(probe) : successorNumbers(probe);
                const opposite = direction === '선행' ? successorNumbers(probe) : predecessorNumbers(probe);
                if (!parsed.includes(marker) || opposite.includes(marker)) {
                  error(`${label}: 하위 단계가 관계 참조 ${item[1]}의 방향 또는 위치를 다르게 읽는다`);
                  badBodyGraph = true;
                }
              }
            }
          }
          tokenIndex += tokens.length;
          const relationText = /선행|후행|의존|완료\s*후|다음에|이전에|predecessor|successor|depends?\s+on/i.test(raw);
          const withoutTokens = raw.replace(/\{\{[^{}]*\}\}/g, '');
          const keyText = withoutTokens.replace(/https?:\/\/[^\s<>()]+/gi, (url) => relationText || /\/issues\//i.test(url) ? url : '');
          const knownKey = issues.some((issue) => typeof issue?.key === 'string'
            && keyPattern.test(issue.key) && new RegExp(`(^|[^A-Z0-9_-])${issue.key}($|[^A-Z0-9_-])`).test(keyText));
          const bareKey = /\b(?:P\d+|[A-Z][A-Z0-9_]*-\d+)\b/.test(keyText);
          const invalidSuccessorItem = direction === '후행' && topLevel && /^\s*(?:[-*+]|\d+[.)])\s+/.test(raw) && !item;
          if (knownKey || ((direction || relationText) && (bareKey || invalidSuccessorItem || /https?:\/\/[^\s]+\/issues\/\d+\b/i.test(raw)))) {
            error(`${label}: 선후 관계는 {{KEY}} 토큰으로 써야 한다`);
            badBodyGraph = true;
          }
        }
        for (const [direction, parsed] of [['선행', predecessorNumbers(numberedBody)], ['후행', successorNumbers(numberedBody)]]) {
          const expected = actual[direction];
          if (parsed.some((n) => !expected.has(n)) || [...expected].some((n) => !parsed.includes(n))) {
            error(`${label}: 하위 단계가 본문 ${direction} 이슈를 다르게 읽는다`);
            badBodyGraph = true;
          }
        }
        const downstream = new Set(predecessorNumbers(numberedBody));
        const expected = new Set([...bodyPredecessors].map((token) => issues.findIndex((item) => `{{${item?.key}}}` === token) + 1));
        if ([...downstream].some((n) => !expected.has(n)) || [...expected].some((n) => !downstream.has(n))) {
          error(`${label}: 하위 단계가 본문 선행 이슈를 다르게 읽는다`);
          badBodyGraph = true;
        }
        if (Array.isArray(issue.predecessors)) {
          const declared = new Set(issue.predecessors);
          if ([...bodyPredecessors].some((token) => !declared.has(token)) || [...declared].some((token) => !bodyPredecessors.has(token))) {
            error(`${label}: 본문 선행 이슈와 predecessors 불일치`);
            badBodyGraph = true;
          }
        }
      } catch (e) { error(`${label}: 본문을 읽을 수 없다 (${e.message})`); badBodyGraph = true; }
    }
  }
  for (const name of milestones.keys()) if (!used.has(name)) error(`빈 마일스톤: ${name}`);
  const graph = new Map();
  let badGraph = badBodyGraph || validIssues.length !== issues.length;
  for (const issue of issues) {
    if (!issue || typeof issue !== 'object' || Array.isArray(issue)) continue;
    const number = keys.get(issue.key);
    const predecessors = [];
    for (const token of Array.isArray(issue.predecessors) ? issue.predecessors : []) {
      const match = typeof token === 'string' && token.match(tokenPattern);
      if (!match) { error(`${issue.key}: 선행은 {{KEY}} 토큰이어야 한다: ${String(token)}`); badGraph = true; continue; }
      if (!keys.has(match[1])) { error(`${issue.key}: 없는 선행 key ${token}`); badGraph = true; continue; }
      const predecessor = keys.get(match[1]);
      if (predecessors.includes(predecessor)) { error(`${issue.key}: 중복 선행 ${token}`); badGraph = true; continue; }
      predecessors.push(predecessor);
      const before = milestones.get(validIssues[predecessor - 1].milestone);
      const after = milestones.get(issue.milestone);
      if (before && after && before.order > after.order) error(`마일스톤 순서 위반: ${match[1]} (${before.name}) → ${issue.key} (${after.name})`);
    }
    if (!Array.isArray(issue.predecessors)) badGraph = true;
    if (number && validIssues[number - 1] === issue) graph.set(number, { status: 'open', predecessors });
  }
  const analysis = analyzeDependencies(graph);
  for (const cycle of analysis.cycles) error(`순환: ${cycle.map((n) => validIssues[n - 1].key).join(', ')}`);
  const assignments = new Map(validIssues.map((issue, i) => [i + 1, milestones.get(issue.milestone)]));
  for (let pass = 0; pass < validIssues.length; pass += 1) {
    for (const [n, node] of graph) {
      for (const p of node.predecessors) {
        const before = assignments.get(p);
        const target = assignments.get(n);
        if (before && target && before.order > target.order) assignments.set(n, before);
      }
    }
  }
  for (const [n, target] of assignments) {
    const issue = validIssues[n - 1];
    if (target && target.name !== issue.milestone) output('SUGGESTION', { key: issue.key, from: issue.milestone, to: target.name });
  }
  if (analysis.order && !badGraph) {
    const waves = new Map();
    for (const n of analysis.order) {
      const wave = 1 + Math.max(0, ...graph.get(n).predecessors.map((p) => waves.get(p)));
      waves.set(n, wave);
      output('WAVE', { key: validIssues[n - 1].key, wave });
    }
  }
  for (const message of errors) output('ERROR', message);
  output('RESULT', errors.length ? 'invalid' : 'valid');
  process.exitCode = errors.length ? 2 : 0;
} catch (e) {
  output('ERROR', e.message);
  output('RESULT', 'invalid');
  process.exitCode = 2;
}
