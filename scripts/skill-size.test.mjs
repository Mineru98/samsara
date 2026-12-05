// SKILL.md 본문 크기 가드 (agy 로더 24,000 B 상한) 와 references 링크 존재 검사.
// SKILL_ROOT 로 다른 플러그인 루트를 검사할 수 있다(기본: 저장소 루트).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.env.SKILL_ROOT ?? path.resolve(import.meta.dirname, '..');
const AGY_LIMIT = 24_000; // agy 1.5.24 loader: "the body is N bytes; only the first 24000 are loaded"
const BUDGET = 22_000; // repo budget: 2,000 B headroom below the loader cap

const skills = readdirSync(path.join(root, 'skills'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(path.join(root, 'skills', e.name, 'SKILL.md')))
  .map((e) => e.name).sort();

/** agy: bytes of the body after the YAML frontmatter, surrounding whitespace trimmed. */
export function bodyBytes(text) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  return Buffer.byteLength((m ? text.slice(m[0].length) : text).trim(), 'utf8');
}

/**
 * `references/x.md` mentions in a SKILL.md, resolved to the skill that owns them.
 * A mention belongs to another skill when it is written as `<other>/references/…`, `<other>/../<x>/references/…`
 * or when the other skill's name is the last word before it (e.g. "issue-start `references/observe.md`").
 */
export function referenceMentions(skill, text) {
  const names = skills.join('|').replace(/[-]/g, '\\-');
  const before = new RegExp(`(?:^|[^\\w-])(${names})(?:/|/\\.\\./[\\w-]+/)?[\\s\`'"(]*$`);
  const out = [];
  for (const m of text.matchAll(/(?<![\w.-])references\/[\w.-]+\.md/g)) {
    const lead = text.slice(Math.max(0, m.index - 60), m.index).split('\n').at(-1);
    const owner = lead.match(before)?.[1] ?? skill;
    out.push({ owner, rel: m[0] });
  }
  return out;
}

test('SKILL.md 본문은 agy 로더 상한(24,000 B)보다 2,000 B 낮은 예산 안에 있다', () => {
  const over = [];
  for (const skill of skills) {
    const bytes = bodyBytes(readFileSync(path.join(root, 'skills', skill, 'SKILL.md'), 'utf8'));
    if (bytes > BUDGET) over.push(`${skill}: ${bytes} B (예산 ${BUDGET}, agy 상한 ${AGY_LIMIT})`);
  }
  assert.deepEqual(over, []);
});

test('SKILL.md 가 가리키는 references/*.md 는 (다른 스킬을 가리키면 그 스킬에) 모두 있다', () => {
  const missing = [];
  for (const skill of skills) {
    const text = readFileSync(path.join(root, 'skills', skill, 'SKILL.md'), 'utf8');
    for (const { owner, rel } of referenceMentions(skill, text)) {
      if (!existsSync(path.join(root, 'skills', owner, rel))) missing.push(`${skill}: ${owner}/${rel}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('교차 스킬 참조 판정 예시', () => {
  assert.deepEqual(referenceMentions('herdr-orch', '찾는다(issue-start `references/observe.md`). 그리고 `references/codex.md`'),
    [{ owner: 'issue-start', rel: 'references/observe.md' }, { owner: 'herdr-orch', rel: 'references/codex.md' }]);
  assert.deepEqual(referenceMentions('issue-create', '<skill>/../issue-start/references/worktree.md'),
    [{ owner: 'issue-start', rel: 'references/worktree.md' }]);
});
