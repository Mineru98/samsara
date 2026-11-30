## 작업 요약

`issue-merge.mjs` 의 `merge`·`close`·`cleanup` 을 phase 없이 직접 불러도, 승인 레코드와 실행 직전 최신 상태 재검증을 통과해야 실행됩니다.
승인은 boolean 이 아니라 `approve` 하위 명령이 기록하고 서명한 레코드입니다. 재검증은 phase 의 `staleMergeCode` 를 그대로 다시 부릅니다.
순서는 승인 레코드 확인 → lock → 재검증 → Journal → 실행 → postcondition → Journal 종료입니다. 승인을 기다리는 동안 lock 은 없습니다.

## 변경 전후 (직접 호출 재현)

같은 재현 스크립트(`.issue/206/evidence/repro-206.mjs`)를 임시 저장소와 가짜 gh 로 돌렸습니다. 승인 레코드는 없습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| `merge --pr 42 --head <sha>` | exit 0, `gh pr merge` 호출 | **exit 3** `MERGE_APPROVAL_REQUIRED`, 상태 변경 없음 |
| `close --issue 7` | exit 0, 라벨 변경과 `gh issue close` | **exit 3** `CLOSE_APPROVAL_REQUIRED`, 상태 변경 없음 |
| `cleanup --force` (PR·이슈 열림) | exit 0, 워크트리 삭제 | **exit 3** `CLEANUP_APPROVAL_REQUIRED`, 워크트리 보존 |
| `merge` + checks 조회 실패 | exit 0, `gh pr merge` 호출 | **exit 3**, 상태 변경 없음 |

원본은 [before/direct-calls.txt](https://github.com/Mineru98/samsara/blob/main/.issue/206/evidence/before/direct-calls.txt), [after/direct-calls.txt](https://github.com/Mineru98/samsara/blob/main/.issue/206/evidence/after/direct-calls.txt) 입니다.
4번 행은 승인이 없어 먼저 멈춘 것입니다. 승인이 있을 때 조회 실패가 `CI_NOT_SUCCESSFUL`(`ci: unavailable`)로 멈추는 것은 아래 T70 테스트가 확인합니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| T42 직접 호출은 승인 레코드 없이 실행되지 않는다 | `issue-merge-guard.test.mjs` T42 2건 (merge·close·cleanup) |
| T43 다른 PR·head, 만료, 손으로 만든 레코드 거부 | T43 2건. 사유 `other-pr`, `other-head`, `signature-invalid`, `malformed`, `expired` |
| T19 승인 뒤 head 변경 차단 | T19. 기존 출력 `cause: head-changed`(exit 1)에 `holdCode: STALE_HEAD` |
| T20·T58 base 변경 재검증 | 새 base 로 `merge-tree` 재계산. 깨끗하면 진행, 충돌이면 `PREFLIGHT_NOT_CLEAN`. 승인 대기 중 head 변경은 approve 가 `STALE_HEAD` 로 거절 |
| T21 checks 변경 시 승인 재평가 | 실패로 바뀌면 `CI_NOT_SUCCESSFUL`, check 가 사라지면 `STALE_CHECKS`, 모두 통과면 진행 |
| T70 checks 조회 실패 보류 | `ci: unavailable` 로 `CI_NOT_SUCCESSFUL`. approve 도 기록하지 않음 |
| 기존 테스트와 정상 흐름 | 추적 중인 전체 504건 통과. 기존 단언은 바꾸지 않았고, 직접 merge·close·cleanup 을 부르던 fixture 에 승인 기록 단계만 넣었습니다 |
| 강제 범위와 한계 문서화 | ADR-008 의 신뢰 경계와 `강제 범위와 한계` 표 |

## 설계 결정

- 승인 전달 경로는 `issue-merge approve` 하나입니다. merge 는 6단계 일괄 승인의 `MERGE-BATCH` 줄을 `--batch-file` 로 받습니다. 승인 시점 상태가 사용자가 본 표와 다르면 그 PR 은 기록하지 않습니다(`refused`).
- 레코드는 `<git-common-dir>/samsara/approvals/` 에 쓰고 `approval.key` 로 HMAC 서명합니다. 실행 명령은 JSON 인자를 받지 않고 저장소에서 레코드를 찾습니다. `approvalId` 는 phase 와 같은 `phaseApprovalId`, effect 이름도 phase 것을 씁니다.
- 작업별 필수 필드: merge 대상은 PR, 이슈, 브랜치, base 브랜치, head·base SHA, 본문·checks digest, ci, preflight, critic. cleanup 대상은 워크트리, 브랜치, HEAD. 만료는 12시간입니다.
- 변경 종류별 무효화: head·base 브랜치 변경은 승인 무효. base SHA 변경은 preflight 만 재계산. 본문 변경은 자동 종료 문구만 재검사. checks 변경은 CI 판정 재계산.
- 0.3.11 계약 보존: 일괄 승인은 레코드 하나의 대상 여러 개로 표현합니다. 앞 PR merge 로 base 가 움직여도 다시 묻지 않습니다. `merge.autoProceed` 는 승인 없는 cleanup 이 dry-run 과 같은 판정을 다시 해 `auto` 일 때만 지우는 경로로 유지됩니다. `merge.noCi`·attribution 차단은 그대로입니다.
- 한계: 같은 OS 사용자 권한의 에이전트는 키를 읽거나 `approve` 를 직접 부를 수 있고, `git`·`gh` 를 직접 실행할 수도 있습니다. MAC 은 레코드가 approve 를 거쳤고 고쳐지지 않았다는 것만 보장합니다. 실제 사람의 승인과 base 원자 고정은 branch protection, ruleset, required checks·review, merge queue 에 맡깁니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-guard.mjs` 승인 레코드, 재검증, lock·Journal 실행 경계 (신규)
- `skills/issue-merge/scripts/issue-merge.mjs` `approve` 추가, `cmdMerge`·`cmdClose`·`cmdCleanup` 이 guard 를 거침
- `skills/issue-merge/scripts/issue-merge-phase.mjs` `staleMergeCode`·`triggerIssues` export
- `tools/shared/issue-tracker.mjs` `prCheckRuns` (checks digest 용 목록), 사본 4개는 빌드 출력
- `scripts/build-shared-modules.mjs` `issue-journal.mjs` 를 issue-merge 에도 배포
- `docs/architecture/0.4.0/11-adr.md` ADR-008 결정·신뢰 경계·강제 범위
- `skills/issue-merge/SKILL.md`, `references/verify-and-close.md` 승인 기록 단계와 `holdCode` 표
- 테스트: `issue-merge-guard.test.mjs` 14건 신규. 기존 head·args·cleanup·ontology·공통 모듈 테스트는 fixture 와 사본 수만 갱신
- capability bundle 3개 재생성

## 검증

- `node --test $(git ls-files '*.test.mjs')` 504/504 통과 ([after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/206/evidence/after/tests.txt), 수정 전 기준선 191/191 [before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/206/evidence/before/tests.txt))
- `node scripts/build-shared-modules.mjs --check`, `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 일치
- 코드 리뷰 2회. 1차 medium 2건(승인 없는 cleanup 이 `--branch` 이름만 바꿔 auto 판정을 빌릴 수 있음, base 브랜치 미결속)을 고쳐 회귀 테스트를 넣었고, 2차는 critical 0 / high 0 / medium 0 / low 4

## 남은 이슈

리뷰 low 4건과 범위 밖 1건을 [#309](https://github.com/Mineru98/samsara/issues/309) 로 남겼습니다.

- `cleanup --dry-run` 에는 브랜치 대조가 없어 dry-run 은 auto, 실행은 held 로 어긋날 수 있습니다. 잘못 지우는 방향은 아닙니다
- 레코드의 base SHA 는 approve 시점 값이라 preflight 뒤 approve 전의 base 이동은 재계산하지 않습니다. 텍스트 충돌은 GitHub 가 merge 를 거부합니다
- check 일부만 사라지면 `STALE_CHECKS` 로 멈추지 않습니다
- 만료된 승인 레코드를 정리하지 않습니다
- `resolve --continue --push` 는 이번 범위(merge·close·cleanup) 밖이라 실행 시점 승인 검증에 넣지 않았습니다
