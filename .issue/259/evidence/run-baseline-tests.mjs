// 대상 PR 커밋 시점의 테스트 파일 원본을 지금 코드 옆에 두고, 그 PR 이 추가한 테스트만 돌린다.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [repo, tree, baseline] = process.argv.slice(2);
const PRS = { 189: '#184', 192: '#185', 200: '#186', 197: '#187', 228: '#191', 226: '#193', 227: '#201' };
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rows = [];
for (const [pr, issue] of Object.entries(PRS)) {
  const c = git('log', '--format=%H', `--grep=(#${pr})`, '-1').trim();
  for (const f of git('show', '--format=', '--name-only', c).split('\n').filter((x) => x.endsWith('.test.mjs'))) {
    const added = [...git('show', '--format=', '-U0', c, '--', f).matchAll(/^\+\s*test\((['`])(.*?)\1/gm)].map((m) => m[2]);
    if (!added.length) continue;
    const copy = path.join(tree, f.replace(/\.test\.mjs$/, `.pr${pr}.test.mjs`));
    fs.writeFileSync(copy, git("show", `${baseline ?? c}:${f}`));
    const pattern = `^(${added.map(esc).join('|')})$`;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, copy], { cwd: tree, encoding: 'utf8', timeout: 600000 });
    fs.rmSync(copy);
    const results = [...r.stdout.matchAll(/^(not ok|ok) \d+ - (.*?)(?: # .*)?$/gm)].map((m) => ({ ok: m[1] === 'ok', name: m[2] }));
    for (const name of added) {
      const hit = results.find((x) => x.name === name);
      rows.push({ issue, pr: `#${pr}`, commit: c.slice(0, 7), file: f, test: name, result: hit ? (hit.ok ? 'pass' : 'fail') : 'not-run' });
    }
  }
}
for (const r of rows) console.log(`${r.result.padEnd(7)} ${r.issue} PR${r.pr} ${r.file} :: ${r.test}`);
const pass = rows.filter((r) => r.result === 'pass').length;
console.log(`TOTAL=${rows.length} PASS=${pass} OTHER=${rows.length - pass}`);
process.exitCode = pass === rows.length ? 0 : 1;
