#!/usr/bin/env node
// 완료 기준 1. 기준선(58c9350)에서 #184~#201 이 추가한 테스트 중 지금 원본 그대로는 통과하지 않는 6건을
// 원본 파일 그대로 현재 코드에 돌린다. 0.4.0 이 요구하는 입력은 preload.mjs 가 주입한다.
//   node .issue/259/evidence/lever/original-baseline-tests.mjs [--normalize]
// 그리고 실행한 사본이 기준선 blob 과 바이트 단위로 같은지, 6건의 assert 줄이 기준선 원본과 같은지 확인한다.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE = '58c9350';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).stdout.trim();
const mode = process.argv.includes('--normalize') ? 'normalize' : 'inject';
const TARGETS = {
  'skills/issue-merge/scripts/issue-merge-head.test.mjs': [
    'PR 본문이나 커밋 메시지의 attribution은 merge 전에 차단한다',
    'gh 응답이 커밋 100개로 채워졌으면 전체 PR 커밋 범위를 검사한다',
  ],
  'skills/issue-create/scripts/attribution-cleanup.test.mjs': [
    'PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트의 attribution 줄도 찾는다',
    '--apply 는 종류별 수정 API 로 attribution 줄만 지운 본문을 올린다',
  ],
  'skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs': [
    'critic PASS push proposes the unforced push without approval as a remote effect',
    'dry-run auto cleanup proposes removal without approval and completes once removed',
  ],
};
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const sha = (text) => createHash('sha256').update(text).digest('hex');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const block = (src, name) => {
  const start = src.indexOf(`test('${name}'`);
  if (start < 0) return null;
  const end = src.indexOf('\n});\n', start);
  return src.slice(start, end + 4);
};
const asserts = (body) => (body ?? '').split('\n').filter((line) => /\bassert\b|\bassert\./.test(line));

const log = path.join(here, `preload-${mode}.log`);
fs.rmSync(log, { force: true });
const env = { ...process.env, NODE_OPTIONS: `--import=${path.join(here, 'preload.mjs')}`, PRELOAD_MODE: mode, PRELOAD_LOG: log };
let allPass = true;
let allSame = true;
console.log(`# 기준선 ${BASELINE} 원본 6건을 HEAD ${git('rev-parse', '--short', 'HEAD').stdout.trim()} 코드로 실행 (mode=${mode})`);
for (const [rel, names] of Object.entries(TARGETS)) {
  const original = git('show', `${BASELINE}:${rel}`).stdout;
  const current = fs.readFileSync(path.join(root, rel), 'utf8');
  const copy = path.join(root, rel.replace(/\.test\.mjs$/, '.base259.test.mjs'));
  fs.writeFileSync(copy, original);
  const executed = fs.readFileSync(copy, 'utf8');
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=^(${names.map(esc).join('|')})$`, copy], { cwd: root, env, encoding: 'utf8', timeout: 600000 });
  fs.rmSync(copy, { force: true });
  console.log(`\n## ${rel}`);
  console.log(`사본 sha256 ${sha(executed).slice(0, 16)} / 기준선 blob sha256 ${sha(original).slice(0, 16)} → ${sha(executed) === sha(original) ? '같음' : '다름'}`);
  allSame &&= sha(executed) === sha(original);
  for (const name of names) {
    const m = run.stdout.match(new RegExp(`^(not ok|ok) \\d+ - ${esc(name)}(?: #.*)?$`, 'm'));
    const result = m ? (m[1] === 'ok' ? 'pass' : 'fail') : 'not-run';
    allPass &&= result === 'pass';
    const base = asserts(block(original, name));
    const ran = asserts(block(executed, name));
    const now = block(current, name);
    const same = base.length > 0 && base.join('\n') === ran.join('\n');
    allSame &&= same;
    const nowAsserts = asserts(now);
    const changedNow = now === null ? '현재 파일에서 이름이 바뀜' : base.filter((l) => !nowAsserts.includes(l)).length ? `현재 파일과 다른 assert ${base.filter((l) => !nowAsserts.includes(l)).length}줄` : '현재 파일과 assert 같음';
    console.log(`${result.padEnd(7)} ${name}`);
    console.log(`        assert ${base.length}줄 기준선과 바이트 동일: ${same ? 'yes' : 'no'} (${changedNow})`);
    if (result === 'fail') {
      const detail = run.stdout.split(new RegExp(`not ok \\d+ - ${esc(name)}`))[1]?.split(/\n(?:not )?ok \d+ /)[0] ?? '';
      const message = detail.match(/error: \|?-?\n?\s*'?([^\n]+)/)?.[1] ?? detail.match(/error: (.+)/)?.[1] ?? '';
      const location = detail.match(/location: '([^']+)'/)?.[1] ?? '';
      console.log(`        실패 지점: ${location.replace(root + '/', '')} ${message}`.trimEnd());
    }
  }
}
const preload = fs.existsSync(log) ? [...new Set(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean))] : [];
console.log(`\n## preload 가 한 일 (${preload.length}종)`);
for (const line of preload) console.log(line);
console.log(`\nMODE=${mode} PASS=${allPass} ASSERTIONS_BYTE_IDENTICAL=${allSame}`);
fs.rmSync(log, { force: true });
process.exit(allPass && allSame ? 0 : 1);
