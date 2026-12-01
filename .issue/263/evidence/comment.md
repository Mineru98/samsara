## 작업 요약

같은 저장소에서 여러 에이전트가 동시에 이슈 워크트리를 만들고 커밋하고 정리해도 안전한지, 중간에 프로세스가 죽어도 재실행이 같은 상태로 수렴하거나 recovery-required 로 남는지를 실제 명령으로 검증하는 통합 테스트를 만들었습니다(`scripts/parallel-worktree-recovery.test.mjs`). 테스트를 돌려 보니 결함 세 가지가 재현돼 이 이슈에서 함께 고쳤습니다.

1. 병렬 생성·정리가 Git 공용 디렉터리에서 부딪혀 실패했습니다. `could not lock config file .git/config` 와 `bad object worktrees/<x>/HEAD` 가 났습니다. 프로토타입에서는 10개 병렬 생성 5회 중 3회, 생성 5개·정리 5개 동시 실행 6회 중 5회가 실패했습니다. 가장 안쪽 lock 범위 `git-admin` 을 새로 두고, Provider 생성·제거와 cleanup 의 `git branch -d` 처럼 공용 디렉터리를 바꾸는 git 구간만 이 lock 안에서 돌게 했습니다.
2. 같은 이슈를 동시에 요청하면 뒤 요청이 `경로가 이미 존재한다 — --path 로 다른 경로를 지정하라` 로 실패했습니다. 계획을 lock 밖에서 세웠기 때문입니다. 이제 `issue` lock 안에서 계획을 다시 세웁니다.
3. cleanup 이 워크트리를 지운 뒤 죽으면 재실행이 끝까지 가지 못했습니다. Journal 은 `running` 으로 영원히 남았습니다. 이제 재실행이 이전 정리 기록을 실제 상태로 분류합니다. 워크트리만 지워진 경우는 `CLEANUP_RECOVERY_REQUIRED`(exit 3)로 멈추고, `--recover` 를 주면 브랜치 정리를 이어서 합니다.

## 완료 기준

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| 10개 이상 병렬 워크트리 생성·정리, 반복 실행(최소 5회) 모두 통과 | 충족 (native) | 테스트 파일 5회 실행 × T05 5라운드 = 25라운드 통과. 각 라운드는 10개 병렬 생성 → 병렬 커밋 → merge → 정리 10개와 새 생성 10개 동시 |
| 같은 이슈 동시 요청에서 워크트리·브랜치 하나 | 충족 | 같은 이슈 8개 동시 요청 모두 exit 0. 브랜치·워크트리·경로·생성 기록 각 1개 |
| 단계별 강제 종료 후 수렴 또는 recovery-required, 데이터 손실 없음 | 충족 | 생성의 브랜치 뒤·add 뒤·메타데이터 전 단계, Journal 1~4번째 쓰기 직전, cleanup 의 제거 전·제거 뒤·브랜치 삭제 전 단계에서 SIGKILL. 재실행은 수렴하거나 recovery-required 로 멈추고 `--recover` 로 수렴. 브랜치 커밋은 남음 |
| 다른 워크트리의 미커밋 변경 보존 | 충족 | 다른 에이전트 워크트리, 메인 체크아웃, 정리 대상의 수정·미추적 파일과 `git status` 가 그대로 |
| #219 T01~T70 상태 보고서 반영(not-run 구분) | 충족 | [`docs/architecture/0.4.0/16-test-status-report.md`](https://github.com/Mineru98/samsara/blob/chore/263-parallel-recovery-integration-test/docs/architecture/0.4.0/16-test-status-report.md) 에 T04·T05·T06·T07·T08·T33·T54(통합) 행을 26.4 형식으로 추가. T05 worktrunk 는 not-run |

`wt` 는 이 기계에 설치돼 있지 않습니다. 그래서 worktrunk 변형(`T05 [worktrunk(real)]`)은 실행하지 않았고 not-run 으로 기록했습니다. 통과로 세지 않았습니다. `SAMSARA_TEST_WT=<wt 경로>` 로 다시 돌릴 수 있습니다.

## 검증 결과 비교

| 지표 | 수정 전 (`3f5a002`) | 수정 후 (`903a741`) | 변화 |
| ---: | ---: | ---: | ---: |
| 새 통합 테스트 통과 | 2 / 9 (skip 1) | 9 / 9 (skip 1) | **+7** |
| T05 native 라운드 통과 | 0 / 5 | 25 / 25 (5회 반복) | **전부 통과** |
| 기존 테스트 실패 | 0 / 177 (관련 8개 파일만 실행) | 0 / 671 (전체 회귀) | 0 |
| 통합 테스트 파일 1회 시간 | 미측정 (실패로 일찍 끝남) | 14.8~16.7초 | - |

- 수정 전 실패 내역은 `could not lock config file` 5건, `경로가 이미 존재한다` 1건, cleanup 재실행 `CLEANUP_TARGET_INVALID` 3건입니다. T08·T33 은 수정 전에도 경합 시점에 따라 통과하기도 해서 1회 결과로는 결함을 보장하지 못합니다.
- `git-admin` 이 생성·제거 구간을 직렬화하므로 T05 라운드 시간이 약 2초입니다. 수정 전 0.25초는 실패로 일찍 끝난 시간이라 비교하지 않았습니다.
- 전체 회귀는 671건 중 663건 통과, 실패 0, skip 8 입니다. skip 은 실제 `wt` 가 필요한 7건(not-run)과 `pwsh` 가 필요한 1건입니다. `check-shared`·capability bundle 검사도 통과했습니다.

원본 로그는 [before/baseline.txt](https://github.com/Mineru98/samsara/blob/main/.issue/263/evidence/before/baseline.txt), [repro-without-fix.txt](https://github.com/Mineru98/samsara/blob/main/.issue/263/evidence/after/repro-without-fix.txt), [parallel-runs.txt](https://github.com/Mineru98/samsara/blob/main/.issue/263/evidence/after/parallel-runs.txt), [regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/263/evidence/after/regression.txt) 입니다. 회귀 러너는 [regression.sh](https://github.com/Mineru98/samsara/blob/main/.issue/263/evidence/after/regression.sh) 입니다.

## 변경 파일

- `scripts/parallel-worktree-recovery.test.mjs` 는 새 통합 테스트입니다(T04·T05·T06·T07·T08·T33, cleanup 중단).
- `tools/shared/issue-lock.mjs` 는 가장 안쪽 범위 `git-admin`(기본 대기 120초)과 `GIT_ADMIN_TIMEOUT_MS` 를 둡니다.
- `tools/shared/worktree-provider.mjs` 는 생성의 받아오기~postcondition, 제거의 재확인~postcondition 을 `git-admin` 안에서 실행합니다.
- `tools/shared/issue-recovery.mjs` 는 `worktree-cleanup` 관측·분류를 더합니다.
- `skills/issue-start/scripts/issue-start.mjs` 는 `issue` lock 안에서 계획을 다시 세웁니다.
- `skills/issue-merge/scripts/issue-merge.mjs`·`issue-merge-guard.mjs` 는 cleanup 재조정, `CLEANUP_RECOVERY_REQUIRED`, `--recover`, `branch -d` 의 `git-admin` 을 맡습니다.
- `scripts/build-shared-modules.mjs` 는 `issue-recovery.mjs` 사본을 issue-merge 에도 만듭니다. 사본 수가 56에서 57이 되어 관련 테스트 기대값을 바꿨습니다. `skills/*/scripts/` 사본과 capability bundle 은 빌드로 다시 만들었습니다.
- 문서는 ADR Lock 계약·재조정(11), R-29(09), Phase 1C 행(13), 새 T 상태 보고서(16. 문서 번호 14·15 는 #264·#211 이 씁니다), cleanup 레퍼런스의 보류 표입니다.

## 코드 리뷰

리뷰는 별도 서브에이전트가 두 번 했습니다. 1차는 critical·high 없이 medium 4건이었고, 모두 이 이슈에서 고쳤습니다. 실행 전에 멈춘 정리 기록이 전이표 밖으로 닫히던 문제, 바깥 lock 대기 기한, 실제 wt 라운드의 PATH, Journal 중단 사례 단정 부족입니다. 2차(`903a741`)는 critical·high·medium 0건, low 7건입니다. 그 뒤 커밋 `a69529c` 는 문서 번호만 바꿔(14→16) 코드 26개 파일이 2차와 바이트가 같은 것을 별도 서브에이전트가 확인했고, 리뷰를 `a69529c` 기준으로 다시 확정했습니다. 결과는 `.issue/263/evidence/review.json` 입니다.

## 남은 이슈

- 같은 유형의 나머지 지점은 실제 결함이라 [#320](https://github.com/Mineru98/samsara/issues/320) 으로 `version:0.4.0` 배치에 넣었고, 이 이슈 merge 뒤 따로 착수합니다. evidence-mirror·issue-merge 임시 워크트리·issue-end 의 워크트리·fetch, cleanup 의 `git push --delete` 가 바꾸는 원격 추적 ref 가 아직 `git-admin` 밖입니다.
- 리뷰 low 7건 중 나머지 6건은 남겼습니다.
  - `git-admin` 대기 초과(`LOCK_TIMEOUT`)가 Provider 결과가 아니라 예외로 나갑니다. 기존 `issue` lock 과 같은 방식이고 Journal 은 닫힙니다.
  - 바깥 lock 대기 120초가 최악의 경우(소유자가 120초 기다린 뒤 fetch)보다 짧을 수 있습니다. 넘기면 아무것도 바꾸지 않고 멈춥니다.
  - `CLEANUP_RECOVERY_REQUIRED` 출력의 `worktreeRemoved: false` 는 "이번 실행이 지우지 않았다" 는 뜻입니다. 워크트리가 이미 지워진 경우에도 false 입니다.
  - 워크트리 경로의 부모 폴더까지 없으면 cleanup 이 보류 대신 예외로 끝납니다.
  - `--force` 로 미커밋 변경을 버리기로 승인한 정리가 제거 직전에 죽으면, 재실행은 `externally-modified` 로 계속 멈춥니다. 데이터는 보존되는 쪽이고, 사용자가 변경을 정리하면 풀립니다.
  - `requested` 상태 정리 기록과 cleanup 의 Journal 쓰기 중단은 통합 테스트가 없습니다. 단위 테스트는 `prepared` 만 확인합니다.
- 이슈 코멘트로 기대한 기준선 갱신·Risk 매핑 코멘트는 이슈에 없었습니다(코멘트 0개). Risk 는 새 R-29 로 등록했습니다.
