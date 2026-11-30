#!/usr/bin/env node
// 완료 기준 1 검증. #244(4254b72) 시점 cleanup 테스트 원본을 현재 코드로 그대로 돌린다.
//   node .issue/256/evidence/lever/original-cleanup-tests.mjs [--approve]
// --approve 는 cleanup 직전에 사용자 승인(approve)만 주입한다. 테스트 파일은 한 글자도 바꾸지 않는다. auto 경로는 주입 없는 실행이 본다.
// 이어서 원본 13건의 본문 줄이 현재 테스트 파일에 같은 순서로 모두 남아 있는지(단언 삭제·변경 없음) 확인한다.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE = '4254b72';
const REL = 'skills/issue-merge/scripts/issue-merge-cleanup.test.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).stdout.trim();
const original = spawnSync('git', ['show', `${BASELINE}:${REL}`], { cwd: root, encoding: 'utf8' }).stdout;
const current = readFileSync(path.join(root, REL), 'utf8');

const copy = path.join(root, 'skills/issue-merge/scripts/zz-original-244.test.mjs');
writeFileSync(copy, original);
const log = path.join(here, 'approve-preload.log');
rmSync(log, { force: true });
const approve = process.argv.includes('--approve');
const env = { ...process.env, ...(approve ? { NODE_OPTIONS: `--import=${path.join(here, 'approve-preload.mjs')}`, APPROVE_PRELOAD_LOG: log } : {}) };
const run = spawnSync(process.execPath, ['--test', copy], { cwd: root, env, encoding: 'utf8' });
rmSync(copy, { force: true });
const lines = run.stdout.split('\n').filter((l) => /^[✔✖] /.test(l) && !/failing tests/.test(l));
const tests = [...new Set(lines.map((l) => l.replace(/ \([\d.]+ms\)$/, '')))];
console.log(`## 원본 ${BASELINE} ${REL} (${approve ? '승인 주입' : '그대로'}) exit=${run.status}`);
for (const t of tests) console.log(t);

const bodies = (src) => {
  const out = new Map();
  const re = /^test\('([^']+)'[\s\S]*?^\}\);$/gm;
  for (const m of src.matchAll(re)) out.set(m[1], m[0].split('\n').map((l) => l.trim()).filter(Boolean));
  return out;
};
const before = bodies(original);
const after = bodies(current);
console.log(`\n## 단언 보존 (원본 본문 줄이 현재 파일에 같은 순서로 남는가, 추가된 줄)`);
let kept = true;
for (const [title, lines0] of before) {
  const now = after.get(title);
  let i = 0;
  const added = [];
  for (const line of now ?? []) {
    if (i < lines0.length && line === lines0[i]) i += 1;
    else added.push(line);
  }
  const ok = Boolean(now) && i === lines0.length;
  kept &&= ok;
  console.log(`${ok ? '✔' : '✖'} ${title}${added.length ? `  +${added.length}: ${added.join(' | ')}` : ''}`);
}
console.log(`\nASSERTIONS_KEPT=${kept} TESTS=${before.size}`);
process.exit(run.status === 0 && kept ? 0 : 1);
