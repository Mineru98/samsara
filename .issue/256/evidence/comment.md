## 작업 요약

0.3.15 의 cleanup 브랜치 삭제 계약(#237·#238·#244)이 0.4.0 의 #208 제거 전 검증, #210 Provider, #212 lease 규칙 위에서도 그대로 동작하게 맞췄습니다.
cleanup 은 이제 issue-start 와 같은 `git.provider` 로 워크트리를 지울 Provider 를 실행 전에 고릅니다. Worktrunk 경로가 `.issue/` 사본 때문에 항상 막히던 문제를 실제 wt v0.83.0 실측 근거로 풀었습니다.
자동 정리 실행 경로가 dry-run 이 판정한 HEAD 에 묶이도록 `--head` 를 더했습니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![원본 cleanup 테스트 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/256/evidence/before/original-244-tests.webp) | ![원본 cleanup 테스트 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/256/evidence/after/original-244-tests.webp) |
| ![Provider 제거 경로 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/256/evidence/before/provider-parity.webp) | ![Provider 제거 경로 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/256/evidence/after/provider-parity.webp) |

빨간 박스가 바뀐 구간입니다.
첫 줄은 #244 시점(4254b72) 테스트 파일 원본을 지금 코드로 그대로 돌린 결과입니다. 그대로 돌리면 6건이 #206 승인 게이트(ADR-008)로 exit 3 입니다. 그 6건은 dry-run 이 "물어야 함" 으로 판정한 워크트리를 승인 기록 없이 지우는 테스트입니다. 사용자 결정에 따라 승인(`approve`)만 주입하고 테스트 파일은 그대로 돌려 13건 통과를 확인했습니다. 원본 13건의 본문 줄이 현재 테스트 파일에 같은 순서로 남아 있는지도 기계로 확인했습니다(`ASSERTIONS_KEPT=true`). 추가된 줄은 `t.approve()` 와 #253 의 단언 추가뿐입니다.
둘째 줄은 issue-start 가 만든 워크트리(`.issue/` 사본 포함)를 두 Provider 로 지운 결과입니다. 전에는 cleanup 이 `nativeGitProvider` 를 고정 호출했고, Worktrunk 는 `ISSUE_DATA` 로 막혔습니다. 후에는 두 Provider 가 같은 결과를 냅니다.

## 완료 기준

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| #237·#238·#244 테스트가 0.4.0 뒤에도 통과 | 충족(단언 불변, 승인 주입) | [original-244-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/256/evidence/after/original-244-tests.txt), 도구 [original-cleanup-tests.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/256/evidence/lever/original-cleanup-tests.mjs) |
| 브랜치·HEAD 불일치, 다른 이슈 소유, dirty 는 실제 제거 경로에서도 지우지 않고 로컬·원격 브랜치 보존 | 충족 | 테스트 `실제 제거 경로에서 브랜치·HEAD 불일치, 다른 이슈 소유, dirty 워크트리는…` (5개 경우, 원격 head 불변 확인) |
| 증거 URL 참조 원격·`evidence/issue-*` 보존(T13) | 충족 | 기존 T13·R-06 테스트 + `--head` 경로 테스트의 `evidencePreserved: true` |
| 원격 head 가 기대와 다르면 원격 삭제 안 함, `remoteBranchReason` 기록 | 충족 | 기존 "원격 HEAD 가 merge 된 head 와 다름" + 새 #212 lease 경쟁 테스트(읽은 뒤 다른 사람이 push → `원격 삭제 실패: … stale info`) |
| native·worktrunk 같은 출력 필드·exit code | 충족 | 7개 시나리오를 두 Provider 로 돌려 JSON 과 exit code 비교. 가짜 wt 와 실제 wt v0.83.0(`SAMSARA_TEST_WT`) 둘 다 통과 |
| ADR 에 브랜치 삭제 경계 기록 | 충족 | `docs/architecture/0.4.0/11-adr.md` ADR-013 "cleanup 브랜치 삭제 경계", ADR-010 #256 줄, `04-worktrunk-capability-matrix.md` cleanup 행 |

## 변경 파일

- `tools/shared/worktree-provider.mjs` 는 Worktrunk 도 `discardIssueData` 를 받습니다. `wt remove` 가 gitignore 된 `.issue/` 를 `git worktree remove` 처럼 지우는 것을 실측했습니다. 사본 2개는 빌드로 생성했습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs` 에 `cleanupProvider` 를 두고 `cleanupPlan`·`approve` 가 그 Provider 로 계획합니다. 새 holdCode `CLEANUP_PROVIDER_HOLD`, `CLEANUP_FORCE_UNSUPPORTED` 를 더했습니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 의 cleanup 은 실행 전에 Provider 를 고르고 그 Provider 로 지웁니다. 브랜치 삭제(로컬 `git branch -d`, 원격 lease 삭제)는 Provider 와 무관하게 그대로입니다. `--head <sha>` 를 받아 승인·무승인 경로 모두 그 HEAD 일 때만 지웁니다.
- `skills/issue-merge/scripts/issue-merge-phase.mjs` 의 자동 정리 argv 에 `--head <cleanupAuto.headSha>` 를 넣었습니다. 계약 번들 3개를 다시 만들었습니다.
- 테스트는 `issue-merge-cleanup.test.mjs` 에 #256 5건, `worktree-provider.test.mjs` 에 Provider 별 1건을 더했습니다. `issue-merge-phase-auto.test.mjs` 는 argv 기대값에 `--head` 를 넣었습니다.
- 문서는 ADR-010·013, capability matrix, `references/verify-and-close.md` 의 holdCode 표를 갱신했습니다.

## 검증

- 전체 테스트 42개 파일 666건 통과, 실패 0(실제 wt v0.83.0 을 `SAMSARA_TEST_WT` 로 지정). 마지막 수정 뒤 바뀐 issue-merge 테스트를 다시 돌려 74건 통과.
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 코드 리뷰(issue-review, 분리된 서브에이전트): critical 0 / high 0 / medium 0 / low 3.

## 남은 이슈

- `git.provider=auto` 에서 wt 가 있으면 승인한 dirty·잠긴 워크트리의 `--force` 제거도 Worktrunk 쪽에서 `CLEANUP_FORCE_UNSUPPORTED` 로 멈춥니다. 설계 14.7(Worktrunk 초기 통합은 Force Remove 를 쓰지 않음)을 따른 의도된 동작이고 안내는 `native` 로 바꾸라는 것입니다(리뷰 low).
- Worktrunk 의 `.issue/` 삭제 동작은 v0.83.0 실측 근거입니다. 검증 범위 밖 버전은 기존 `selectProvider` 판정이 capability 를 `unknown` 으로 보고 Worktrunk 를 고르지 않습니다(리뷰 low).
- 가짜 wt 동등성 테스트는 내부에서 `git worktree remove` 를 부르므로 실제 wt 결과는 `SAMSARA_TEST_WT` 실행으로만 확인됩니다. 이번 검증은 실제 wt 로 돌렸습니다(리뷰 low).
