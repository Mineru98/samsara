#!/usr/bin/env node
// regression.sh 가 남긴 파일별 TAP 에서 이름에 T번호가 들어간 테스트를 모아 T01~T70 별 실행 결과를 낸다.
// 사용: node t-status.mjs <tap-dir>
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const byT = new Map();
for (const name of readdirSync(dir).filter((f) => f.endsWith('.tap')).sort()) {
  const file = name.replace(/\.tap$/, '').replaceAll('_', '/');
  for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
    const m = line.match(/^\s*(not ok|ok) \d+ - (.*?)(?:\s+#\s*(SKIP|TODO)\b(.*))?$/);
    if (!m) continue;
    const status = m[3] === 'SKIP' ? 'skip' : m[1] === 'ok' ? 'pass' : 'fail';
    for (const t of new Set(m[2].match(/\bT\d{2}\b/g) || [])) {
      if (!byT.has(t)) byT.set(t, []);
      byT.get(t).push({ file, status, title: m[2].trim(), why: (m[4] || '').trim() });
    }
  }
}
for (let i = 1; i <= 70; i += 1) {
  const t = `T${String(i).padStart(2, '0')}`;
  const rows = byT.get(t) || [];
  const count = (s) => rows.filter((r) => r.status === s).length;
  console.log(`${t}\tpass=${count('pass')} fail=${count('fail')} skip=${count('skip')}`);
  for (const r of rows) console.log(`    ${r.status}\t${r.file}\t${r.title}${r.why ? `\t(skip: ${r.why})` : ''}`);
}
