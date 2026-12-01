// 사용자 문서의 주장(하위 명령, 오류 코드, 설정 키, 상대 링크·앵커)을 코드와 대조한다.
// 사용: node doc-claims.mjs <문서>...   저장소 루트에서 실행. 어긋남이 있으면 exit 1.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { SETTINGS_SCHEMA } = await import(path.resolve('tools/shared/issue-settings.mjs'));

const SCRIPTS = {
  'issue-start.mjs': 'skills/issue-start/scripts',
  'issue-end.mjs': 'skills/issue-end/scripts',
  'issue-merge.mjs': 'skills/issue-merge/scripts',
};
const codeFiles = execFileSync('git', ['ls-files', 'skills', 'tools', 'hooks', 'scripts'], { encoding: 'utf8' })
  .split('\n').filter((f) => /\.(mjs|js|sh|py)$/.test(f) && !f.includes('.test.'));
const code = codeFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
const scriptSource = (name) => execFileSync('git', ['ls-files', SCRIPTS[name]], { encoding: 'utf8' })
  .split('\n').filter((f) => f.endsWith('.mjs') && !f.includes('.test.')).map((f) => readFileSync(f, 'utf8')).join('\n');

const settingKeys = new Set();
(function walk(node, prefix) {
  for (const [k, v] of Object.entries(node)) {
    const key = prefix + k;
    settingKeys.add(key);
    if (v && typeof v === 'object' && v.constructor === Object) walk(v, `${key}.`);
  }
})(SETTINGS_SCHEMA, '');

const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchors = (file) => new Set(readFileSync(file, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));

// 코드 대조 대상이 아닌 것. 이름: 이유.
const NOT_CLAIMS = new Map([
  ['CODEX_HOME', 'Codex CLI 의 환경변수'],
  ['provider.github.repo', 'provider.github 는 스키마에서 열린 객체다'],
  ['merge.waitMs', 'overview 출력의 필드 이름이지 설정 키가 아니다'],
]);

const problems = [];
let checked = 0;
for (const doc of process.argv.slice(2)) {
  const text = readFileSync(doc, 'utf8');
  for (const m of text.matchAll(/(issue-(?:start|end|merge)\.mjs)\s+([a-z][a-z-]+)/g)) {
    checked++;
    if (!scriptSource(m[1]).includes(`'${m[2]}'`)) problems.push(`${doc}: ${m[1]} ${m[2]} 하위 명령이 코드에 없다`);
  }
  for (const m of text.matchAll(/`([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)(?:=[^`]*)?`/g)) {
    checked++;
    if (!NOT_CLAIMS.has(m[1]) && !code.includes(m[1])) problems.push(`${doc}: 오류 코드 ${m[1]} 가 코드에 없다`);
  }
  for (const m of text.matchAll(/`((?:git|merge|issue|worktree|provider|docs)\.[a-zA-Z.]+)`/g)) {
    checked++;
    if (/\.(md|json)$/.test(m[1])) continue; // issue.md 같은 파일 이름
    if (!NOT_CLAIMS.has(m[1]) && !settingKeys.has(m[1])) problems.push(`${doc}: 설정 키 ${m[1]} 가 SETTINGS_SCHEMA 에 없다`);
  }
  for (const m of text.matchAll(/\]\(((?!https?:)[^)#\s]+)(?:#([^)\s]+))?\)/g)) {
    checked++;
    if (!/^[\w.\/-]+\.\w+$|\/$/.test(m[1])) continue; // [설명](url) 같은 표기 예시는 경로가 아니다
    const target = path.join(path.dirname(doc), m[1]);
    if (!existsSync(target)) { problems.push(`${doc}: 링크 대상 ${m[1]} 가 없다`); continue; }
    if (m[2] && target.endsWith('.md') && !anchors(target).has(decodeURIComponent(m[2]))) problems.push(`${doc}: ${m[1]}#${m[2]} 앵커가 없다`);
  }
  for (const m of text.matchAll(/\]\(#([^)\s]+)\)/g)) {
    checked++;
    if (!anchors(doc).has(decodeURIComponent(m[1]))) problems.push(`${doc}: #${m[1]} 앵커가 없다`);
  }
}
console.log(`대조한 주장 ${checked}개, 어긋남 ${problems.length}개`);
for (const p of problems) console.log(`  ✗ ${p}`);
process.exit(problems.length ? 1 : 0);
