// 분석 에이전트 정의의 출력 형식이 inventory 의 checks / ciGate 값 집합과 맞는지 대조한다.
import { readFileSync } from 'node:fs';
const root = process.argv[2] ?? '.';
const read = (p) => readFileSync(`${root}/${p}`, 'utf8');

// inventory 정본: inventory.md 의 후보 필드 설명
const inv = read('skills/issue-merge/references/inventory.md');
const invChecks = (inv.match(/^checks\s+(.+)$/m)?.[1] ?? '').match(/\b(pass|fail|pending|none|null)\b/g) ?? [];
const invGate = ['pass', 'no-checks', 'ask', 'hold', 'null'];
const expect = { checks: [...new Set(invChecks)].sort().join('|'), ciGate: [...invGate].sort().join('|') };
console.log(`inventory checks=${expect.checks}  ciGate=${expect.ciGate}`);

let ok = true;
for (const f of ['agents/shikamaru-merge-analyst.md', 'agents/shikamaru-merge-analyst.toml']) {
  const src = read(f);
  const prLine = src.split('\n').find((l) => l.includes('"pr":')) ?? '';
  const pick = (k) => (prLine.match(new RegExp(`"${k}": "([^"]+)"`))?.[1] ?? '(없음)');
  const got = { checks: pick('checks'), ciGate: pick('ciGate') };
  const norm = (v) => v.split('|').sort().join('|');
  const rule = /checks.{0,40}none.{0,80}통과/.test(src) || /ciGate.{0,200}그대로/.test(src);
  for (const k of ['checks', 'ciGate']) {
    const m = norm(got[k]) === expect[k];
    ok &&= m;
    console.log(`${f}  ${k}=${got[k]}  ${m ? '일치' : '불일치'}`);
  }
  ok &&= rule;
  console.log(`${f}  ciGate 판단 원칙: ${rule ? '있음' : '없음'}`);
}
console.log(ok ? 'RESULT=match' : 'RESULT=mismatch');
