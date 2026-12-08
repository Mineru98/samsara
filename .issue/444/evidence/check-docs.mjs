#!/usr/bin/env node
// #444 완료 기준 검사. 저장소 루트에서 실행한다: node .issue/444/evidence/check-docs.mjs [비공개 이름 목록 파일]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const docs = ['README.md', 'docs/operations.md'];
const cli = 'skills/issue-plan/scripts/issue-plan.mjs';
const text = Object.fromEntries(docs.map(file => [file, readFileSync(file, 'utf8')]));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` | ${detail}` : ''}`);
};

const readme = text['README.md'];
const usage = readme.split('## 스킬 사용법')[1]?.split('\n## ')[0] ?? '';
const rows = usage.split('\n### ')[0].split('\n').filter(line => /^\| `[a-z-]+` \|/.test(line));
const words = ['영', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];
check('1a 스킬 표에 issue-plan 행', rows.some(row => row.startsWith('| `issue-plan` |')));
check('1b 개수 문구가 표 행 수와 같다', usage.includes(`직접 부르는 스킬은 ${words[rows.length]} 개입니다`), `행 ${rows.length}`);
check('1c 흐름 다이어그램에 issue-plan', /```mermaid[\s\S]*?issue-plan[\s\S]*?```/.test(readme));

const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout;
const commands = [...help.matchAll(/^ {2}([a-z]+) {2,}/gm)].map(m => m[1]);
const invocations = [];
for (const [file, body] of Object.entries(text)) {
  for (const m of body.matchAll(/(?:issue-plan\.mjs"?|node "\$CLI") ([^\n`#]+)/g)) invocations.push({ file, words: m[1].trim().split(/\s+/) });
}
const bad = [];
for (const { file, words: [command, ...rest] } of invocations) {
  const flags = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) continue;
    flags.push(rest[i]);
    if (rest[i] === '--name') flags.push('x');
  }
  const r = spawnSync(process.execPath, [cli, command, '/nonexistent/plan.json', ...flags], { encoding: 'utf8' });
  if (/알 수 없/.test(r.stderr)) bad.push(`${file}: ${command} ${flags.join(' ')}`);
}
check('2a 문서의 issue-plan.mjs 호출을 실제 인자 파서가 받는다', invocations.length > 0 && !bad.length, `호출 ${invocations.length}건${bad.length ? `, 거부 ${bad.join('; ')}` : ''}`);
const mentioned = new Set(invocations.map(i => i.words[0]));
check('2b --help 의 여섯 명령이 문서에 있다', commands.length === 6 && commands.every(c => mentioned.has(c)), `help=${commands.join(',')} 문서=${[...mentioned].join(',')}`);
const sections = [
  readme.split('### 큰 계획 나누기')[1]?.split(/\n#{2,3} /)[0] ?? '',
  text['docs/operations.md'].split('## issue-plan 운영')[1]?.split('\n## ')[0] ?? '',
].join('\n');
const flags = [...new Set(sections.match(/(?<![A-Za-z0-9-])--[a-z][a-z-]*/g) ?? [])];
const unknown = flags.filter(flag => !help.includes(flag));
check('2c issue-plan 절의 옵션이 모두 --help 에 있다', flags.length > 0 && !unknown.length, `옵션 ${flags.join(',')}${unknown.length ? `, 없음 ${unknown}` : ''}`);

const refresh = 'gh auth refresh -h github.com -s project';
check('3a README 에 project scope 갱신 명령', readme.includes(refresh));
const ghHelp = spawnSync('gh', ['auth', 'refresh', '--help'], { encoding: 'utf8' }).stdout;
check('3b gh 에 -h 와 -s 옵션이 있다', /-h, --hostname/.test(ghHelp) && /-s, --scopes/.test(ghHelp));

const added = spawnSync('git', ['diff', '-U0', 'origin/main...HEAD', '--', ...docs], { encoding: 'utf8' }).stdout
  + spawnSync('git', ['diff', '-U0', 'HEAD', '--', ...docs], { encoding: 'utf8' }).stdout;
const plus = added.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).join('\n');
const urls = plus.match(/https?:\/\/[^\s)`>"]+/g) ?? [];
const foreign = urls.filter(url => url !== 'https://github.com/<owner' && !/^https:\/\/(github\.com\/Mineru98\/samsara|docs\.github\.com)(\/|$)/.test(url));
check('4a 추가한 줄에 다른 저장소 URL 없음', !foreign.length, foreign.join(' '));
const namesFile = process.argv[2];
if (namesFile) {
  const names = readFileSync(namesFile, 'utf8').split('\n').map(s => s.trim()).filter(s => s.length > 2);
  const word = name => new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'i');
  const base = docs.map(file => spawnSync('git', ['show', `origin/main:${file}`], { encoding: 'utf8' }).stdout).join('\n');
  const matched = names.filter(name => word(name).test(plus));
  const hits = matched.filter(name => !word(name).test(base));
  check('4b 추가한 줄에 비공개 저장소 이름 없음', !hits.length, `대조한 이름 ${names.length}개, 새로 들어온 일치 ${hits.length}개, 변경 전 문서에도 있던 일반 단어 ${matched.length - hits.length}개`);
} else console.log('SKIP 4b 비공개 저장소 이름 목록을 주지 않았다');

const slug = heading => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchors = file => new Set([...readFileSync(file, 'utf8').replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#{1,6} (.+)$/gm)].map(m => slug(m[1])));
const broken = [];
let links = 0;
for (const [file, body] of Object.entries(text)) {
  const targets = [...body.matchAll(/\]\(([^)\s]+)\)/g), ...body.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  for (const target of targets) {
    if (/^https?:/.test(target)) continue;
    links++;
    const [relative, anchor] = target.split('#');
    const resolved = relative ? path.join(path.dirname(file), relative) : file;
    if (!existsSync(resolved) || (anchor && !anchors(resolved).has(anchor))) broken.push(`${file} -> ${target}`);
  }
}
check('5a 상대 링크와 anchor 가 모두 있다', !broken.length, `링크 ${links}개${broken.length ? `, 깨짐 ${broken.join('; ')}` : ''}`);
const paths = [...new Set(Object.values(text).flatMap(body => [...body.matchAll(/(?:`|<플러그인(?: 경로)?>\/)((?:skills|docs|scripts|hooks|tools|agents)\/[A-Za-z0-9._/-]+)/g)].map(m => m[1])))];
const missing = paths.filter(p => !existsSync(p));
check('5b 백틱·플러그인 저장소 경로가 모두 있다', !missing.length, `경로 ${paths.length}개${missing.length ? `, 없음 ${missing}` : ''}`);

console.log(failed ? `RESULT=fail (${failed})` : 'RESULT=pass');
process.exitCode = failed ? 1 : 0;
