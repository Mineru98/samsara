#!/usr/bin/env node
// #356 QA cycle 5 Y02 ② 전수: gh·git 문장을 담는 필드(auth().detail, issueLookup().detail, 실행 결과 err)의 호출부 목록과 판정.
// 사용: node redact-callsites.mjs <저장소 경로>. 완료 기준의 grep 을 그대로 돌리고, 공유 모듈 사본 줄은 tools/shared 원본으로 묶는다
// (사본이 원본과 같은지는 scripts/check-shared.sh 가 본다). 판정하지 못한 줄이 하나라도 있으면 exit 1.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const repo = path.resolve(process.argv[2] ?? '.');
const grep = spawnSync('bash', ['-c', 'grep -n "\\.detail\\|r\\.err" tools/shared/issue-tracker.mjs skills/*/scripts/*.mjs'], { cwd: repo, encoding: 'utf8' });
const SHARED = /^skills\/[^/]+\/scripts\/(issue-tracker|issue-common|issue-exec|issue-redact|issue-lock|issue-journal|issue-recovery|issue-history|issue-media|issue-docs|issue-settings|issue-ontology|issue-phase-contract|commit-check|capture|worktree-provider|worktree-environment|issue-scheduler-store)\.mjs$/;

const RUN = 'run()·git() 결과 err. issue-exec.mjs run() 이 stderr 를 redact 해서 돌려준다';
const AUTH = 'auth()·issueLookup() detail. 출처가 run() err(가림) 또는 redact(r.err || r.out)';
const INTERNAL = '외부 CLI 문장이 아니다(스크립트가 만든 사유·경로·코드)';
// [파일 정규식, 줄 정규식, 판정]. 위에서부터 첫 일치.
const RULES = [
  [/./, /redact\(/, '호출부에서 redact 를 거친다'],
  [/issue-exec\.mjs$/, /ETIMEDOUT/, '실행기 안의 시간 초과 판정. 출력 아님'],
  [/issue-tracker\.mjs$/, /Jira|r\.status/, 'curlJson() 결과. curlJson 이 curl stderr 를 redact 한다. raw 는 Jira HTTP 응답 본문'],
  [/issue-tracker\.mjs$/, /인증 실패: \$\{r\.detail\}|lookup\.detail/, AUTH],
  [/issue-tracker\.mjs$/, /r\.err\b/, RUN],
  [/issue-(start|create)\.mjs$/, /인증 실패: .*auth\.detail/, AUTH],
  [/issue-end\.mjs$/, /trackerAuthDetail/, AUTH],
  [/this\.detail = detail/, /./, INTERNAL],
  [/./, /this\.detail = detail/, INTERNAL],
  [/(issue-merge|issue-merge-candidates|issue-merge-resolver|commit-check|issue-common|issue-history|worktree-provider)\.mjs$/, /r\.err\b/, RUN],
  [/issue-merge\.mjs$/, /removal\.detail/, 'worktree-provider 결과. git stderr 는 run() 과 worktree-provider 가 가린다'],
  [/issue-start\.mjs$/, /result\.detail/, 'worktree-provider 결과(가림). 668 은 fail() 이, 720 은 Journal 기록이 다시 redact 한다'],
  [/issue-merge-scheduler\.mjs$/, /problem\.detail/, INTERNAL],
  [/issue-observe\.mjs$/, /c\.detail/, 'doctor check 사유. git 출력은 356행에서 redact, 나머지는 스크립트 문장'],
  [/commit-check\.mjs$/, /ran\.detail/, 'scanner 사유. 스크립트 문장 또는 builtin 오류 message'],
  [/issue-settings\.mjs$/, /after\.errors/, INTERNAL],
  [/issue-lock\.mjs$/, /r\.error\?\.code/, 'gitFailure() 의 exit 사유. stderr 첫 줄은 같은 함수에서 redact'],
  [/worktree-provider\.mjs$/, /r\.error|errorCode|found\.detail/, 'worktree-provider 결과 코드·사유. stderr 는 같은 함수의 PROVIDER_COMMAND_FAILED 줄에서 redact'],
  [/issue-agent-launch\.mjs$/, /r\.error/, '호출부에서 redact 를 거친다'],
];

const rows = new Map();
for (const line of grep.stdout.split('\n').filter(Boolean)) {
  const m = line.match(/^([^:]+):(\d+):(.*)$/);
  if (!m || m[1].endsWith('.test.mjs')) continue;
  const [, file, no, text] = m;
  const source = SHARED.test(file) ? file.replace(/^skills\/[^/]+\/scripts\//, 'tools/shared/') : file;
  const key = `${source}:${no}`;
  const row = rows.get(key) ?? { source, no: Number(no), text: text.trim(), copies: 0 };
  if (source !== file) row.copies += 1;
  rows.set(key, row);
}
let unclassified = 0;
const out = ['| 위치 | 사본 수 | 코드 | 판정 |', '| --- | ---: | --- | --- |'];
for (const row of [...rows.values()].sort((a, b) => a.source.localeCompare(b.source) || a.no - b.no)) {
  const rule = RULES.find(([f, l]) => f.test(row.source) && l.test(row.text));
  if (!rule) unclassified += 1;
  const code = row.text.length > 110 ? `${row.text.slice(0, 107)}...` : row.text;
  out.push(`| ${row.source}:${row.no} | ${row.copies} | \`${code.replaceAll('|', '\\|').replaceAll('`', "'")}\` | ${rule ? rule[2] : '**미판정**'} |`);
}
console.log(out.join('\n'));
console.log(`\nGREP_LINES=${grep.stdout.split('\n').filter(Boolean).filter((l) => !/\.test\.mjs:/.test(l)).length} UNIQUE=${rows.size} UNCLASSIFIED=${unclassified}`);
process.exit(unclassified ? 1 : 0);
