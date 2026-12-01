# 16. T01~T70 Test Status Report

설계 26.4 형식의 테스트 상태 보고서다. 전체 T01~T70 정리는 #219 가 맡는다. 이 문서는 지금까지 실제로 실행한 행만 적는다. 행이 없는 T 번호는 아직 집계하지 않은 것이지 통과가 아니다.

상태는 26.4 의 여섯 가지(passed, failed, blocked, not-run, not-applicable, not-implemented)만 쓴다. 실행하지 않은 테스트를 passed 로 적지 않는다.

## #263 병렬 워크트리·중단 복구 통합 검증 (GIT-33, 설계 32.1)

### 실행 환경

| 항목 | 값 |
| --- | --- |
| 기준 커밋 | `3f5a002` (`main`, #208 포함) + #263 변경 |
| OS | Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia aarch64 |
| Node.js / Git | v24.22.1 / 2.43.0 |
| Worktrunk | 없음 (`wt` 미설치). worktrunk 행은 not-run |
| GitHub | 가짜 `gh`(이슈 CLOSED, PR MERGED). 원격은 임시 bare 저장소 |
| 실행 일시 | 2026-11-30 (UTC) |
| 명령 | `node --test scripts/parallel-worktree-recovery.test.mjs` |

모든 시나리오는 격리된 임시 저장소에서 실제 `issue-start.mjs worktree` 와 `issue-merge.mjs cleanup` 프로세스를 동시에 띄워 돌린다(26.1). 강제 종료는 PATH 앞의 git wrapper 가 정한 순간에 부모를 SIGKILL 하거나, `--import` 로 실은 모듈이 Journal 레코드 rename 직전에 자신을 SIGKILL 한다. 제품 코드에 테스트용 분기는 없다.

### 결과

| Test ID | Requirement | Phase | Expected | Actual | Status | Evidence | Remaining Risk |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T04 | 동일 Issue Worktree 중복 생성 방지 | 1C | 같은 이슈 8개 동시 요청이 모두 exit 0, 브랜치·워크트리·경로·생성 기록이 하나 | 같음 | passed | 통합 테스트 `T04 …` | - |
| T05 (native) | 서로 다른 10개 Issue 의 병렬 Worktree 생성 | 1C | 10개 병렬 생성 → 병렬 커밋 → merge → 정리 10개와 새 생성 10개 동시. 모두 성공, 남은 Journal·lock 없음 | 파일 5회 실행 × 5라운드 = 25라운드 모두 통과 | passed | `.issue/263/evidence/after/parallel-runs.txt` | 다른 Git 공용 디렉터리 변경 지점과 겹치는 경우는 아래 #320 행 |
| T05 (worktrunk) | 같은 시나리오를 `git.provider=worktrunk` 로 | 1C | 같음 | 실제 `wt` v0.83.0(`SAMSARA_TEST_WT`)으로 10개 병렬 생성·정리 통과. #218 벤치마크에서도 병렬 10개 × 10라운드, 2회 모두 실패 0 | passed (#218 에서 다시 실행) | `.issue/218/evidence/after/regression.txt`, [18](18-worktree-benchmark.md) | 실행 환경은 aarch64 musl 빌드 하나다. 다른 플랫폼 빌드는 실행하지 않았다 |
| T06 | Worktree 생성 도중 Process 종료 및 복구 | 1B·1C | 다른 이슈는 끝나고, 종료된 이슈는 재실행이 수렴하거나 recovery-required(exit 7) 로 멈춘 뒤 `--recover` 로 수렴 | 브랜치 생성 뒤·add 뒤·메타데이터 전 종료는 exit 7 → `--recover` 로 수렴, 다른 이슈 7개는 exit 0 | passed | 통합 테스트 `T06·T07 …` | - |
| T07 | Provider 부분 실행 실패 후 중복 생성 방지 | 1C | 부분 실행 뒤 재실행이 브랜치·워크트리를 하나만 남긴다 | 이슈 10개 모두 브랜치 하나, 워크트리 하나, 경로 하나 | passed | 통합 테스트 `T06·T07 …` | - |
| T08 | Dirty Worktree 무단 삭제 차단 | 1C | 미커밋 변경이 있는 정리 대상은 `CLEANUP_APPROVAL_REQUIRED`(exit 3), 내용 그대로 | 같음 | passed | 통합 테스트 `T08·T33 …` | - |
| T33 | 복구 중 다른 Agent 의 변경사항 보존 | 1B | 병렬 생성·정리 중 다른 에이전트 워크트리·메인 체크아웃·정리 대상의 수정·미추적 파일과 `git status` 가 그대로 | 같음 | passed | 통합 테스트 `T08·T33 …` | - |
| T54 (통합) | Journal Partial Write 처리 | 1B | Journal 1~4번째 rename 직전 SIGKILL 뒤 재실행이 손상 없이 수렴 | 4개 모두 재실행 exit 0, 읽지 못한 레코드 없음 | passed | 통합 테스트 `T06·T07 …` (`journal-1`~`journal-4`) | 단위 검증은 `issue-journal.test.mjs` T54 |
| R-29 나머지 (#320, T 번호 없음) | 생성·정리와 Git 공용 디렉터리를 바꾸는 나머지 명령의 동시 실행 | 1C | 정리 4·새 생성 6과 evidence-mirror --push 4(base 거부 시 폴백), sync-base 2, 동시 base-tree 2, preflight 시험 워크트리 3, pure-tree 2, issue-end context 2, branch-push 3, 원격 브랜치 삭제를 동시에. 모두 성공, 추적 ref·upstream 이 맞고 남은 임시 워크트리·브랜치·Journal·lock 없음. push 5종은 git-admin lock 밖. push 는 모든 pushurl 로 가고 pre-push 훅은 `origin <url>` 인자로 불리며, lock 밖에서 옮겨진 추적 ref 는 덮지 않고 `trackingError` 로 알린다 | 파일 5회 실행 × (5라운드 + push lock 밖 1 + sync-base 받아오기 실패 1 + pushurl 2개·pre-push 인자 1 + 추적 ref 비교 갱신 1 + 이미 맞춘 추적 ref 거짓 경보 없음 1) = 50건 모두 통과. 전체 회귀 754건 중 745 통과, 실패 0, skip 9(`wt`·`pwsh` 없음) | passed | `.issue/320/evidence/after/parallel-runs.txt` | issue-version 의 fetch·push 는 단발 릴리즈 흐름이라 남겼다 |
| GIT-33 cleanup | cleanup 중간 Process 종료 후 재조정 (T 번호 없음) | 1C | 제거 전 종료는 재실행이 수렴, 제거 뒤·브랜치 삭제 전 종료는 `CLEANUP_RECOVERY_REQUIRED` → `--recover` 로 수렴. 커밋 손실 없음 | 같음 | passed | 통합 테스트 `cleanup 단계마다 …` | - |

### 수정 전 재현

같은 테스트를 #263 변경 없이 `3f5a002` 에서 실행하면 10개 중 7개가 실패한다(`.issue/263/evidence/after/repro-without-fix.txt`). T05 다섯 라운드는 `could not lock config file .git/config`, T04 는 뒤 요청의 `경로가 이미 존재한다`, cleanup 은 재실행이 `CLEANUP_TARGET_INVALID` 로 멈추고 Journal 이 `running` 으로 남았다. T08·T33 은 경합 시점에 따라 실패하거나 통과한다. 원인과 조치는 [09 R-29](09-risk-register.md), [11 Lock 계약](11-adr.md) 이다.

#320 의 테스트를 그 변경 없이(`ca60b1c`) 실행하면 5라운드 모두 실패한다(`.issue/320/evidence/before/repro-without-fix.txt`). 생성의 받아오기가 lock 밖 push·받아오기와 부딪혀 `cannot lock ref 'refs/remotes/origin/main'` 이나 기대 SHA 불일치로 실패하고, sync-base 의 pull 이 다른 받아오기가 덮어쓴 FETCH_HEAD 를 읽고, 동시에 돈 preflight 가 서로의 시험 워크트리를 지웠다. 고치는 중에 lock 밖 `git worktree list` 가 lock 안에서 만드는 중인 워크트리의 `commondir` 를 읽다 실패해 cleanup 이 `이 저장소에 등록된 워크트리가 아님` 으로 멈추는 경우도 잡았다(`readWorktreeList` 재시도).

### 전체 회귀 (T39 의 일부)

`git ls-files '*.test.mjs'` 와 새 테스트 파일을 파일 단위로 실행했다(러너 `.issue/263/evidence/after/regression.sh`, 결과 `regression.txt`). 671건 중 663건 통과, 실패 0, skip 8 이다. skip 은 실제 `wt` 가 필요한 7건(not-run)과 `pwsh` 가 필요한 1건이다. `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 는 exit 0 이다. T39 의 전체 판정은 #219 에서 한다.
