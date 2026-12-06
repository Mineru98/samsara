import { readdirSync } from 'node:fs';
import path from 'node:path';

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
    blocks.push(paragraph.join('\n').replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, 'CODE'));
    paragraph = [];
  }
  for (const line of lines) {
    const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
    const boundary = !line.trim() || heading || /^ {0,3}(?:>|(?:[-*+]|\d+[.)])[ \t]+|(?:[-*_][ \t]*){3,}$)/.test(line);
    if (boundary) flush();
    paragraph.push(line);
    if (!line.trim() || heading) flush();
  }
  flush();
  return blocks.join('\n');
}

export function bodyErrors(text, root, labels) {
  const errors = [];
  const sections = new Map();
  let section;
  let fence;
  const visible = [];
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        fence = undefined;
        visible.push('');
      }
      else if (line.trim()) visible.push('CODE');
    } else if (marker) {
      fence = marker[1];
      visible.push('');
    } else {
      visible.push(line);
    }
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
