import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const dir = 'docs/architecture/0.4.0';
const deliverables = [
  '01-as-is-architecture.md', '02-existing-contract-inventory.md', '03-git-workflow-execution-map.md',
  '04-worktrunk-capability-matrix.md', '05-gitbutler-reference-analysis.md', '06-license-analysis.md',
  '07-gap-analysis.md', '08-baseline-test-report.md', '09-risk-register.md', '10-to-be-architecture.md',
  '11-adr.md', '12-backlog.md', '13-phase-acceptance-criteria.md',
];
const failures = [];
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) failures.push(label);
};

for (const f of deliverables) check(existsSync(`${dir}/${f}`), `deliverable ${f}`);

const gap = readFileSync(`${dir}/07-gap-analysis.md`, 'utf8');
const fields = ['구현 파일', '함수·실행 경로', '현재 계약', '분류', '검증 방법'];
for (const letter of 'ABCDEFGH') {
  const section = gap.split(new RegExp(`^## ${letter}\\. `, 'm'))[1]?.split(/^## /m)[0] ?? '';
  for (const field of fields) {
    check(new RegExp(`^\\| ${field} \\| \\S`, 'm').test(section), `7.3 ${letter} has "${field}"`);
  }
}

const baseline = readFileSync(`${dir}/08-baseline-test-report.md`, 'utf8');
const testFiles = execFileSync('git', ['ls-files', '*.test.mjs'], { encoding: 'utf8' }).trim().split('\n');
for (const f of testFiles) check(new RegExp(`\`node --test ${f.replace(/[.]/g, '\\.')}\` \\|[^\\n]*\\| (\\*\\*)?-?\\d+(\\*\\*)? \\|$`, 'm').test(baseline), `baseline row with exit code: ${f}`);
check(/## 실행하지 않은 검증 \(미실행\)/.test(baseline), 'baseline lists unexecuted tests');

const dag = execFileSync('node', ['.issue/194/evidence/after/backlog-dag-check.mjs', `${dir}/12-backlog.md`], { encoding: 'utf8' });
check(/^cycle: none$/m.test(dag), 'backlog DAG has no cycle');

const changed = execFileSync('git', ['diff', '--name-only', 'origin/main...HEAD'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
const outside = changed.filter((p) => !p.startsWith(`${dir}/`) && !p.startsWith('.issue/194/evidence/'));
check(outside.length === 0, `only docs and evidence changed (outside: ${outside.join(', ') || 'none'})`);

console.log(failures.length ? `\n${failures.length} failure(s)` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
