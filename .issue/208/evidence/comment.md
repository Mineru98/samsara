## 작업 요약

`issue-merge cleanup` 이 사용자가 준 경로 문자열에 `git worktree remove` 를 바로 부르지 않습니다. Provider `planRemove`·`remove` 로 이 저장소에 등록된 linked 워크트리인지 먼저 확인하고, 그 등록 경로만 지웁니다.
`--force` 는 승인 레코드가 있을 때만 받습니다. 승인 레코드는 승인할 때의 미커밋 상태(stage 된 index 와 작업 트리 내용, 잠금)까지 묶어서, 사용자가 본 변경만 버립니다.
원격 작업 브랜치는 PR 코멘트의 URL 과, 원격에서 그 브랜치에만 있는 커밋을 가리키는 SHA URL 도 참조로 보고 남깁니다(R-06). 제거 뒤에는 증거 ref 를 다시 확인해 `evidencePreserved`·`remainingFiles`·`verified` 로 냅니다.

기준선은 #206 승인 레코드·실행 직전 재검증, #205 복구, #203 Journal, 0.3.15 의 로컬·원격 브랜치 삭제 계약(`remoteBranchFacts`)입니다. 기존 cleanup 테스트 13건과 guard 테스트의 단언은 바꾸지 않았습니다.

## 변경 전후 (cleanup 직접 호출 재현)

같은 재현 스크립트(`.issue/208/evidence/repro-208.mjs`)를 임시 저장소, bare origin, 가짜 gh 로 돌렸습니다. 이슈는 닫혔고 PR 은 merge 된 상태입니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| T08 승인 뒤 미커밋 파일을 만들고 `--force` | exit 0, 워크트리와 그 파일 삭제 | **exit 3** `CLEANUP_APPROVAL_MISMATCH`, 파일 보존 |
| T08 승인 없이 dirty 워크트리에 `--force` | exit 3 `CLEANUP_APPROVAL_REQUIRED` | exit 3, 사유에 `--force 는 승인 레코드가 있어야 함` 추가 |
| `repo-issue-12` 경로에 이슈 13 브랜치 | exit 0, 삭제 | **exit 3** `CLEANUP_TARGET_INVALID` (`워크트리 경로의 이슈와 브랜치의 이슈가 다름`) |
| T37 symlink 경로로 워크트리 지정 | exit 0, 링크 대상 워크트리 삭제 | **exit 3** `CLEANUP_TARGET_INVALID` (`경로가 심볼릭 링크임`) |
| T37 `wt/../outside` | exit 3 (이슈·PR 판정 실패 사유) | exit 3 `CLEANUP_TARGET_INVALID` (`이 저장소에 등록된 워크트리가 아님`), 바깥 파일 보존 |
| R-06 이슈 코멘트가 작업 브랜치 커밋 SHA URL 참조 | exit 0, 원격 브랜치 삭제 | **exit 3**, dry-run 과 실행 모두 `증거 URL 이 원격 브랜치에만 있는 커밋을 참조함`, 원격 보존 |
| R-06 PR 코멘트가 브랜치 URL 참조 | exit 0, 원격 브랜치 삭제 | **exit 3** `증거 URL 이 원격 브랜치를 참조함`, 원격 보존 |
| 정상 흐름 (깨끗한 워크트리) | exit 0, 워크트리·로컬·원격 브랜치 삭제 | exit 0, 같은 결과에 `evidencePreserved: true`, `remainingFiles: []` 추가 |

원본은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/after/repro.txt) 입니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| dirty 워크트리 제거는 승인 없이 차단(T08) | 승인 없는 `--force` 는 held. 승인 뒤 생긴 파일, 이미 바뀐 파일의 내용 변경, stage 만 바뀐 경우 모두 `CLEANUP_APPROVAL_MISMATCH`/`PLAN_STALE`. 승인한 dirty 상태도 `--force` 가 없으면 `CLEANUP_FORCE_REQUIRED`. 충돌이 남은 워크트리도 승인·`--force` 로 지울 수 있음 (`issue-merge-cleanup.test.mjs`, `worktree-provider.test.mjs` T08) |
| 기대 브랜치·HEAD 불일치, 다른 이슈 소유는 제거 안 함 | 승인 레코드의 브랜치·HEAD 대조(#206 테스트 유지)와 Provider `HEAD_MISMATCH`·`BRANCH_MISMATCH`. `<repo>-issue-<n>`·`.issue/worktrees/<n>-…` 경로의 이슈와 브랜치 이슈가 다르면 승인으로도 못 넘기는 `CLEANUP_TARGET_INVALID`, approve 도 기록하지 않음 |
| 제거 후 증거 브랜치와 증거 URL 접근 가능(T13) | 제거 전후로 `evidence/issue-<n>`(로컬·원격)과 증거 URL 때문에 남긴 원격 브랜치를 확인해 `evidencePreserved`. evidence 브랜치 보존 테스트, URL 참조 원격 보존 테스트 |
| symlink·`..` 경로 거부(T37) | 요청 경로가 symlink 면 `PATH_SYMLINK`, 등록되지 않은 경로는 `NOT_A_WORKTREE`, 주 체크아웃·중첩 워크트리도 차단. force 도 대상 무효는 넘기지 않음. 포함 판정은 `path.relative` 기반 `isWithin` (현재 워크트리 판정의 `startsWith` 도 교체) |
| 기존 cleanup 정상 흐름과 출력 유지 | 기존 출력 필드(`worktreeRemoved`, `reason`, `branchDeleted`, `remoteBranchDeleted`, `remoteBranchReason`, `note`, `approvalId`)와 exit code 유지. 새 필드만 추가. 기존 cleanup 13건, guard·phase-auto 테스트 단언 무변경 |
| Phase 1C: 열린 이슈·현재 워크트리·SHA URL 에서 실제 cleanup 정지 | 열린 이슈는 #206 T42, 현재 워크트리 실행·SHA URL 실행 정지 테스트 추가. `evidence/issue-*` 보존 |
| R-06: `mirrorRef` 원격 존재 확인 | `evidence-urls` 가 origin 에 없는 ref(`(local only)` 포함)로는 URL 을 만들지 않고 실패 (`issue-start-evidence-urls.test.mjs`) |

## 설계 결정

- 제거 계획의 모양: `{ requestedPath, worktreePath(등록 경로), branch, headSha, dirty, locked, contentTree, ignoredFiles, blockers }`. blocker 는 대상 무효(`PATH_SYMLINK`, `NOT_A_WORKTREE`, `MAIN_CHECKOUT`, `NESTED_WORKTREE`, cleanup 의 `OWNER_MISMATCH`)와 승인된 force 로 넘길 수 있는 것(`DIRTY`, `LOCKED`)으로 나눕니다.
- 브랜치 삭제는 Provider 제거와 분리했습니다. Provider 는 `preserveBranch` 로 워크트리만 지우고, 로컬 `-d` 삭제와 원격 lease 삭제는 기존 cleanup 단계가 그대로 합니다(14.7).
- `remove` 는 실행 직전에 등록 상태와 미커밋 상태를 다시 읽어 계획과 다르면 `PLAN_STALE` 로 멈춥니다. 제거가 중간에 실패하면 실제 상태를 다시 읽어 일부라도 바뀌었으면 `recoveryRequired` 로 알리고, Journal 은 `recovery-required` 로 남깁니다.
- 워크트리의 gitignore 대상(`.issue/<번호>/` 사본 등)은 예전처럼 함께 지웁니다. 증거는 커밋돼 있어야 깨끗한 상태이고, 지워질 목록은 dry-run 의 `ignoredFiles` 로 보입니다.
- 제거 전 백업 ref 는 만들지 않습니다(ADR-017). 승인 없이 지우는 것은 깨끗한 워크트리뿐이고, 로컬 브랜치는 `-d` 라 merge 안 된 커밋은 남습니다.
- 승인 레코드의 cleanup 대상에 `expectedStateDigest` 를 더했습니다(ADR-008). 이전 형식 레코드는 형식 불일치로 거부되고 12시간 뒤 만료됩니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` `planRemove`·`remove` 계약 확장, `isWithin`, `FORCE_OVERRIDABLE`. 사본은 빌드 출력이고 issue-merge 에도 배포
- `skills/issue-merge/scripts/issue-merge-guard.mjs` `cleanupPlan`(대상 무효·경로 소유·상태 다이제스트), cleanup 승인 대상 필드, hold 코드 2개
- `skills/issue-merge/scripts/issue-merge.mjs` `cmdCleanup`·`cleanupFacts`·`removeWorktree` 가 Provider 계획을 씀, SHA URL·PR 코멘트 검사, `evidencePreserved`
- `tools/shared/issue-tracker.mjs` `evidenceUrls` mirrorRef 원격 확인. 사본 4개는 빌드 출력
- `scripts/build-shared-modules.mjs` Provider 사본 대상에 issue-merge 추가
- `skills/issue-merge/references/verify-and-close.md`, `SKILL.md` cleanup holdCode 표와 원격 삭제 조건, `docs/architecture/0.4.0/11-adr.md` ADR-008·ADR-017
- 테스트: cleanup 9건, Provider 7건, evidence-urls 2건 추가. 사본 수 기대값 50→51
- capability bundle 3개 재생성

## 검증

- 전체 `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs tools/shared/*.test.mjs tools/issue-ontology/*.test.mjs hooks/*.test.mjs` 590/590 통과 ([after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/after/tests.txt))
- 수정 전과 같은 범위(issue-merge·Provider·scripts·tools/shared) 260/260 → 276/276 ([before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/before/tests.txt), [after/tests-same-scope.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/after/tests-same-scope.txt))
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 일치
- 코드 리뷰 6회(구현과 분리된 서브에이전트). 1차 medium 2건(부분 제거가 `failed` 로 기록, 승인이 미커밋 내용을 묶지 못함), 2차 medium 1건(일반 remove 부분 실패), 4차 low(stage 만 바뀐 상태), 5차 medium 1건(4차 수정이 충돌 워크트리를 막은 회귀), 6차 low 1건(낡은 원격 추적 ref 로 SHA URL 판정)을 고치고 회귀 테스트를 넣었습니다. 최종은 critical 0 / high 0 / medium 0 / low 4

## 남은 이슈

- 리뷰 low: cleanup 은 fetch 하지 않습니다. merge 뒤 fetch 없이 cleanup 만 돌리면 원격 head 가 로컬에 없어 base 에 들어간 커밋의 SHA URL 도 막힙니다. 원격 브랜치가 남는 쪽(안전한 쪽)이고 사유 문구만 사실과 다릅니다. 정상 흐름은 verify 단계의 `base-tree` 가 먼저 fetch 합니다.
- 리뷰 low: SHA URL 판정이 커밋 수 × 원격 head 수만큼 `merge-base` 를 부릅니다. 원격 head 가 수백 개인 저장소에서 느려질 수 있습니다.
- 리뷰 low: `ls-remote` 실패가 `증거 URL 이 원격 브랜치에만 있는 커밋을 참조함` 으로 보고되고, `evidence-urls` 는 ref 없음과 네트워크 실패를 같은 문구로 안내합니다. 둘 다 막는 쪽으로 실패합니다.
- 리뷰 low: 워크트리 안에 커밋 없는 중첩 git 저장소가 있으면 상태를 잴 수 없어 approve 가 `CLEANUP_APPROVAL_MISMATCH` 로 거부합니다. 지우지 않는 쪽입니다.
- 부분 제거 회귀 테스트는 `chmod 555` 로 실패를 만들어 root 로 돌리면 성립하지 않습니다. 이 저장소에는 CI 가 없습니다.
- 쓰이지 않는 중복 `evidenceUrls`(issue-common) 제거는 [#316](https://github.com/Mineru98/samsara/issues/316) 으로 등록했다가 오케스트레이터 지시로 이 이슈에서 함께 했습니다(아래 절).
- 통합: 이 브랜치를 만든 뒤 main 에 들어온 #304·#306 과 `issue-tracker.mjs` import 줄, `issue-merge-cleanup.test.mjs` 끝에 덧붙인 테스트, capability bundle 에서 텍스트 충돌이 납니다. 양쪽을 모두 보존하면 풀리는 인접 충돌이라 issue-merge 의 해소 단계에 맡깁니다.

## 추가 작업: #316 함께 처리

오케스트레이터 지시로 [#316](https://github.com/Mineru98/samsara/issues/316)을 이 이슈에서 함께 했습니다(커밋 `53ac863`). `tools/shared/issue-common.mjs` 의 `evidenceUrls` 는 호출하는 곳이 없었고, 이 이슈에서 `issue-tracker.mjs` 쪽에만 넣은 mirrorRef 원격 확인(R-06)이 빠져 있었습니다. 잘못 import 하면 그 확인을 우회하는 경로라 지웠습니다. `07-gap-analysis.md` H 절의 구현 위치도 `issue-tracker.mjs` 로 고쳤습니다.

| #316 완료 기준 | 전 | 후 |
| --- | --- | --- |
| `grep -rn "export function evidenceUrls" tools/shared` 가 한 곳 | 두 곳 (`issue-common.mjs:1242`, `issue-tracker.mjs:672`) | 한 곳 (`issue-tracker.mjs:672`) |
| `build-shared-modules.mjs --check` | - | 14 sources, 51 copies match. phase bundle `--check` 도 75/75 일치 |
| 전체 테스트 | 590/590 | 590/590 |

원본은 [before/316-definitions.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/before/316-definitions.txt), [after/316-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/208/evidence/after/316-check.txt) 입니다. issue-start·issue-end 는 원래 `issue-tracker.mjs` 쪽만 import 하므로 동작은 바뀌지 않습니다.

