import { readdirSync } from 'node:fs';
import path from 'node:path';
import { markdownLines } from './issue-media.mjs';

function hasTemplate(root) {
  try {
    return readdirSync(path.join(root, '.github', 'ISSUE_TEMPLATE'), { withFileTypes: true })
      .some(entry => entry.isFile() && /\.(md|ya?ml)$/i.test(entry.name) && !/^config\.ya?ml$/i.test(entry.name));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

function stripInlineCode(lines) {
  const blocks = [];
  let paragraph = [];
  function flush() {
    const text = paragraph.join('\n');
    const ticks = [...text.matchAll(/`+/g)];
    let result = '';
    let start = 0;
    for (let i = 0; i < ticks.length; i++) {
      let slashes = 0;
      for (let j = ticks[i].index - 1; j >= 0 && text[j] === '\\'; j--) slashes++;
      if (slashes % 2) continue;
      const end = ticks.findIndex((tick, j) => j > i && tick[0].length === ticks[i][0].length);
      if (end < 0) continue;
      result += text.slice(start, ticks[i].index) + 'CODE';
      start = ticks[end].index + ticks[end][0].length;
      i = end;
    }
    blocks.push(result + text.slice(start));
    paragraph = [];
  }
  for (const line of lines) {
    const setext = /^ {0,3}(?:=+|-+)[ \t]*$/.test(line);
    if (setext) flush();
    const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
    const boundary = !line.trim() || heading || /^ {0,3}(?:>|(?:[-*+]|\d+[.)])[ \t]+|(?:[-*_][ \t]*){3,}$)/.test(line);
    if (boundary) flush();
    paragraph.push(line);
    if (!line.trim() || heading || setext) flush();
  }
  flush();
  return blocks.join('\n');
}

export function bodySections(text) {
  const sections = new Map();
  let section;
  const visible = [];
  for (const { line, containerText, list, code, fenceMarker } of markdownLines(text)) {
    if (code) visible.push(!fenceMarker && line.trim() ? 'CODE' : '');
    else visible.push(list && /^ {0,3}(?:[-*+]|\d+[.)])\s+\[[ xX]\]/.test(containerText) ? containerText : line);
  }
  const prose = stripInlineCode(visible)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const line of prose.split('\n')) {
    const heading = /^ {0,3}##[ \t]+(.+?)\s*$/.exec(line);
    if (heading) {
      section = heading[1];
      if (!sections.has(section)) sections.set(section, []);
    } else if (/^ {0,3}#\s/.test(line)) {
      section = undefined;
    } else if (section) {
      sections.get(section).push(line);
    }
  }
  return { sections, prose };
}

export function bodyErrors(text, root, labels) {
  const errors = [];
  const { sections, prose } = bodySections(text);
  if (!hasTemplate(root)) {
    const required = ['배경', '요구사항', '현재 동작 / 기대 동작', '완료 기준', '선행 이슈', '후행 이슈'];
    if (labels.includes('bug')) required.push('재현 조건');
    for (const name of required) {
      if (!sections.has(name)) errors.push('누락된 섹션: ## ' + name);
      else if (!sections.get(name).join('').trim()) errors.push('빈 섹션: ## ' + name);
    }
    if (sections.has('완료 기준') && !sections.get('완료 기준').some(line => /^ {0,3}(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+\S/.test(line))) {
      errors.push('## 완료 기준에 내용이 있는 체크박스가 필요하다.');
    }
  } else if (!prose.trim()) {
    errors.push('템플릿 본문이 비어 있다.');
  }
  const tokens = new Set(prose.match(/<[^<>\n]+>/g));
  for (const token of tokens) {
    if (/^<https?:\/\//i.test(token)) continue;
    if (/^<\/?(?:br|img|a|div|details|summary|sub|sup)(?:\s[^<>]*|\/?)>$/i.test(token)) continue;
    errors.push('자리표시자가 남아 있다: ' + token);
  }
  return errors;
}
