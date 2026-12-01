#!/usr/bin/env node
// regression.sh 의 TAP 원본에서 16 보고서의 T01~T70 표 행을 만든다. 사용: node t-report.mjs <tap-dir>
// 테스트 이름에 T 번호가 없는 항목은 아래 UNTAGGED 의 테스트 이름으로 찾는다. 실행 결과가 없으면 passed 로 쓰지 않는다.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const TITLES = {
  T01: 'Worktrunk 없이 기존 Native Git Workflow 정상 실행', T02: '검증된 Worktrunk 환경에서 Worktree 생성',
  T03: 'Native/Worktrunk Provider 계약 일치', T04: '동일 Issue Worktree 중복 생성 방지', T05: '서로 다른 10개 Issue 의 병렬 Worktree 생성',
  T06: 'Worktree 생성 도중 Process 종료 및 복구', T07: 'Provider 부분 실행 실패 후 중복 생성 방지', T08: 'Dirty Worktree 무단 삭제 차단',
  T09: '사용자 지정 Worktree Path', T10: 'sibling/children Layout', T11: 'Existing Local/Remote Branch 재사용', T12: 'Issue Metadata 보존',
  T13: 'Evidence Branch 및 Evidence URL 보호', T14: 'Worktrunk Hook 실패 시 상태 처리', T15: 'Hook 승인 우회 방지',
  T16: 'Commit Scope 위반 탐지', T17: '민감정보 포함 Staged Content 검증', T18: 'Code Commit 변경 후 Review 무효화',
  T19: 'Merge 직전 Head 변경 시 Merge 차단', T20: 'Merge 직전 Base 변경 시 재검증', T21: 'CI 상태 변경 시 승인 재검증',
  T22: '실제 Git 텍스트 충돌 탐지', T23: '의미적 충돌 위험과 확정 충돌 구분', T24: '누적 Merge Simulation', T25: 'Scheduler 중복 실행 방지',
  T26: 'Scheduler 실행 중 Process 종료 및 재개', T27: 'Stale Lock 복구', T28: '살아 있는 Lock Owner 의 강제 해제 방지',
  T29: 'Dependency Cycle 차단', T30: 'Parent Squash Merge 이후 Child 재검증', T31: '승인 없는 원격 History Rewrite 차단',
  T32: 'Integration Verification 실패 이후 Recovery', T33: '복구 중 다른 Agent 의 변경사항 보존', T34: 'Shared Module Drift Detection',
  T35: 'Capability Bundle 재생성 및 일치 검증', T36: '독립 Skill 설치 및 실행 검증', T37: 'Path Traversal 및 Symlink Escape 차단',
  T38: '비정상 CLI JSON Output 처리', T39: '기존 SAMSARA 전체 회귀 테스트', T40: '지원 플랫폼별 설치 및 실행 검증',
  T41: 'Dry-run 전후 파일, 설정, Ref 상태 불변 검증', T42: 'Phase Guard 를 우회한 실행 Script 직접 호출 차단',
  T43: '위조되거나 불일치하는 Approval Record 차단', T44: 'Evidence-only Commit 이후 불필요한 Code Review 방지',
  T45: 'Review Target 과 PR Head 의 구분', T46: 'Worktrunk JSON Schema Version 차이 처리', T47: 'Worktrunk 제거 이후 Branch 보존',
  T48: 'Background Hook 완료 이전 Before Evidence 차단', T49: 'Cache 복사 과정에서 .issue 및 Secret 제외', T50: '기존 Nested Settings 보존',
  T51: '병렬 Settings Update 의 Lost Update 방지', T52: 'Git Common Directory 기반 동일 Repository Lock',
  T53: 'PID 재사용 및 종료되지 않은 Child Process 처리', T54: 'Journal Partial Write 및 Corruption 처리',
  T55: 'GitHub API 성공 이후 Local Process 종료 시 재조정', T56: 'PR 생성 요청의 중복 실행 방지',
  T57: '외부 Git 변경 이후 기존 Execution Plan 무효화', T58: '승인 대기 중 Base 또는 Head 변경 시 재검증',
  T59: 'Unknown Remote State 를 성공으로 처리하지 않음', T60: 'GitHub Merge 이후 실제 Merge Commit 검증', T61: 'Issue Auto-close Trigger 방지',
  T62: 'Worktrunk User Configuration 의 정책 우회 방지', T63: 'Native Git Hook 및 외부 실행 신뢰 경계 검증',
  T64: 'Provider 별 Upstream 설정 차이 검증', T65: '승인된 Expected Base SHA 에서 생성되는지 검증',
  T66: 'Checkpoint Ref 및 Recovery Data 외부 전송 방지', T67: 'Native Provider 변경 없이 기존 Direct Mode 유지',
  T68: '기존 Review Skip Policy 호환성', T69: '서로 다른 Clone 의 Local Lock 범위 구분', T70: 'GitHub Required Check 조회 실패 시 안전한 HOLD',
};

function phase(n) {
  if (n <= 13) return 'Provider Foundation';
  if (n <= 15) return 'Provider Compatibility';
  if (n <= 21) return 'Commit·Review·Governance';
  if (n <= 24) return 'Conflict';
  if (n <= 28) return 'Scheduler·Concurrency';
  if (n <= 30) return 'Stacked Branch';
  if (n <= 32) return 'Conflict·Scheduler';
  if (n === 33) return 'Concurrency·Recovery';
  if (n <= 40) return 'Packaging·Regression';
  if (n <= 43) return 'Execution Safety';
  if (n <= 45) return 'Review';
  if (n <= 49) return 'Worktrunk Integration';
  if (n <= 54) return 'Persistence Foundation';
  return 'Additional Safety';
}

// 이름에 T 번호가 없지만 그 시나리오를 실행하는 테스트. 이름의 앞부분으로 찾는다.
const UNTAGGED = {
  T41: ['dry-run 은 기본 브랜치가 기록되지 않은 저장소에서 파일·ref·홈 설정을 바꾸지 않는다',
    'dry-run 은 children 배치이고 .gitignore 에 .issue 블록이 없는 저장소에서 파일·ref·홈 설정을 바꾸지 않는다',
    'dry-run 은 legacy 설정만 있는 홈 디렉터리에서 파일·ref·홈 설정을 바꾸지 않는다',
    'dry-run 은 재조정 분류만 알리고 Journal 과 워크트리를 바꾸지 않는다',
    '워크트리 생성은 journal 에 completed 로 남고 dry-run 은 journal 을 바꾸지 않는다'],
  T57: ['T08 force 는 계획한 미커밋 상태만 버리고, 계획 뒤 상태가 바뀌면 PLAN_STALE 로 멈춘다',
    'dry-run 이 판정한 HEAD 를 --head 로 주면 그대로일 때만 지우고 브랜치 삭제 계약은 같다',
    'a dry-run verdict taken at another HEAD never auto-cleans the target'],
  T66: ['승인 기록은 저장소 트리 밖(git common dir)에 있어 워크트리 파일로 만들어지지 않는다',
    'repository locks live under <git-common-dir>/samsara/locks, user settings lock under home'],
};

const dir = process.argv[2];
const all = [];
for (const name of readdirSync(dir).filter((f) => f.endsWith('.tap')).sort()) {
  const file = name.replace(/\.tap$/, '').replaceAll('_', '/');
  for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
    const m = line.match(/^\s*(not ok|ok) \d+ - (.*?)(?:\s+#\s*(SKIP|TODO)\b.*)?$/);
    if (m) all.push({ file, status: m[3] === 'SKIP' ? 'skip' : m[1] === 'ok' ? 'pass' : 'fail', title: m[2].replaceAll('\\#', '#').trim() });
  }
}

const cell = (text) => text.replaceAll('|', '\\|');
for (let n = 1; n <= 70; n += 1) {
  const t = `T${String(n).padStart(2, '0')}`;
  const tagged = all.filter((r) => new RegExp(`\\b${t}\\b`).test(r.title));
  const untagged = (UNTAGGED[t] || []).map((prefix) => all.find((r) => r.title.startsWith(prefix)) || { file: '?', status: 'missing', title: prefix });
  const rows = [...tagged, ...untagged];
  const count = (s) => rows.filter((r) => r.status === s).length;
  const files = [...new Set(rows.map((r) => r.file))];
  const status = rows.length === 0 ? 'no-test'
    : count('fail') || count('missing') ? 'failed'
      : count('pass') === rows.length ? 'passed' : count('pass') ? 'partial' : 'not-run';
  const evidence = rows.map((r) => `${r.status} ${path.basename(r.file)} "${r.title.slice(0, 70)}"`).join('<br>');
  console.log(`| ${t} | ${TITLES[t]} | ${phase(n)} | ${files.map((f) => `\`${f}\``).join(' ') || '-'} | ${status} | pass ${count('pass')} / fail ${count('fail') + count('missing')} / skip ${count('skip')} | ${cell(evidence) || '-'} |`);
}
