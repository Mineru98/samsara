## 작업 요약

T32(통합 검증 실패 이후 Recovery)와 T56(PR 생성 중복 방지)를 실제로 실행하는 테스트를 더했습니다. 테스트가 드러낸 제품 결함 두 건도 함께 고쳤습니다.

- **T32.** merge 뒤 통합 검증이 실패해도 CLI 는 그 사실을 기록할 수 없었습니다. 그래서 scheduler 를 다시 돌리면 다음 행동으로 `issue-merge close` 를 내놓았고, merge 승인이 close 까지 허가하니 따르면 이슈가 닫혔습니다. 이제 `close --issue N --integration failed` 가 이슈를 건드리지 않고 `issue-close` 를 `recovery-required(INTEGRATION_FAILED)` 로 남깁니다. 그 뒤 옵션 없는 `close` 는 `INTEGRATION_NOT_VERIFIED` 로 멈추고, 재검증을 통과한 뒤 `--integration passed` 로만 닫힙니다. scheduler 는 이슈가 자동으로 닫혀 있어도 이 기록을 먼저 보고 `recovery-required` 로 둡니다. phase 가 제안하는 close 명령에도 `--integration passed` 를 붙였습니다. close 와 scheduler 는 "그 PR 의 가장 이른 merge 기록 뒤의 close 기록" 이라는 한 규칙(`closeAfterMerge`)으로 실패를 판정합니다. 그래서 revert 뒤 새 PR 을 merge 한 다음 회차의 close 는 지난 실패에 막히지 않고, 같은 PR 에 merge 를 다시 돌려도 이번 회차의 실패 기록이 가려지지 않습니다. merge 기록이 없는 PR 의 `--integration failed` 는 회차에 묶을 수 없어 `MERGE_RECORD_MISSING` 으로 멈춥니다.
- **T56.** `issue-end context` 가 `gh pr list --state all` 의 첫 PR 을 `openPr` 로 냈습니다. 그래서 닫힌 PR 을 채택하거나, 더 최근의 닫힌 PR 이 열린 PR 을 가렸습니다. 이제 열린 PR 만 조회합니다.

## 실행 결과

| 항목 | 전 (`a31c2c8`) | 후 (`b79d502`) |
| --- | ---: | ---: |
| `git ls-files '*.test.mjs'` 파일 수 | 54 | **56** |
| 테스트 수 | 876 | **892** |
| 실패 | 0 | 0 |
| skip | 11 | 11 |
| T32 실행 테스트 | 0 | **11 통과** |
| T56 실행 테스트 | 0 | **5 통과** |
| 새 T56 테스트를 고치기 전 코드에서 실행 | - | 5건 중 2건 실패 → 수정 뒤 5건 통과 |
| 새 T32 회귀 테스트 3건을 바로 앞 규칙에서 실행 | - | 각각 실패 → 수정 뒤 통과 |

skip 11건은 이 머신에 실제 Worktrunk(`wt`)가 없어 생긴 것으로, 변경 전후가 같습니다. check-shared, capability bundle, verify-distribution 은 전후 모두 exit 0 입니다.

측정 명령은 `sh .issue/219/evidence/regression.sh <tap-dir>`(파일 단위 `node --test --test-reporter=tap`)입니다. 전은 변경 전 커밋을 따로 체크아웃해 돌렸습니다. 원본 출력은 아래에 있습니다.

- [before/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/339/evidence/before/regression.txt)
- [before/t56-new-test-on-unfixed-code.tap](https://github.com/Mineru98/samsara/blob/main/.issue/339/evidence/before/t56-new-test-on-unfixed-code.tap)
- [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/339/evidence/after/regression.txt)
- [after/tap/](https://github.com/Mineru98/samsara/blob/main/.issue/339/evidence/after/tap)

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`. `close --integration failed|passed` 를 추가했습니다.
- `skills/issue-merge/scripts/issue-merge-scheduler.mjs`. `INTEGRATION_FAILED` 기록을 이슈 CLOSED 판정보다 먼저 보고, close 와 함께 쓰는 `closeAfterMerge`·`integrationFailed` 를 내보냅니다.
- `skills/issue-merge/scripts/issue-merge-phase.mjs`. verified-issue-close 명령에 `--integration passed` 를 붙였습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `INTEGRATION_NOT_VERIFIED`·`MERGE_RECORD_MISSING` 안내 문구를 넣었습니다.
- `tools/shared/issue-tracker.mjs` 와 빌드로 생성한 사본 4개. `prForBranch` 가 `state` 를 받습니다(기본값 `all`, 다른 호출부는 그대로).
- `skills/issue-end/scripts/issue-end.mjs`. `context` 가 열린 PR 만 조회합니다.
- 테스트. `issue-end-phase.test.mjs`(신규, T56 5건), `issue-merge-integration.test.mjs`(신규, T32 phase 4건), `issue-merge-guard.test.mjs`(T32 CLI 6건), `issue-merge-scheduler.test.mjs`(T32 scheduler 1건).
- `skills/issue-merge/references/verify-and-close.md`. 실패 기록 방법을 적었습니다.
- `docs/architecture/0.4.0/16-test-status-report.md`. T32·T56 행을 실행 명령과 결과로 갱신했습니다(passed). 첫 절 집계 줄도 `passed 68 · not-run 1(T40)` 로 맞췄습니다. T40 행은 그대로입니다.
- capability bundle 3개. 해시만 다시 만들었습니다.

## 검증

- 전체 회귀는 56개 파일, 892건에서 실패 0 입니다(위 표).
- 코드 리뷰는 별도 서브에이전트로 여러 차례 돌렸습니다. 매번 나온 medium(1차 2건, 2차 1건, 4차 1건, 5차 1건)은 모두 재현하는 테스트를 더해 고쳤습니다. 최종 결과는 critical 0, high 0, medium 0, low 4 입니다(Journal 정리, 같은 이슈의 PR 두 개 순서, Jira 재close, 16 보고서 34행 문장. 모두 아래 남은 이슈에 있습니다).
- GitHub 쓰기는 가짜 `gh` 와 임시 저장소로만 했습니다. 실제 저장소 PR 은 만들지 않았습니다.

## 남은 이슈

- **이번 범위 밖.** 실패를 받아들이거나 후속 이슈로 넘기기로 한 경우에도, 실패 기록을 끝내는 방법은 `--integration passed` 하나뿐입니다. 이 경우 scheduler 항목은 `recovery-required` 로 계속 남습니다. 오케스트레이터 지시대로 이번 범위에서 뺐습니다.
- 판정은 그 PR 의 merge 기록이 Journal 에 남아 있다는 전제에 기댑니다. 오래된 기록 정리(30일 또는 200개 초과)로 merge 기록만 지워지면 실패 기록이 무시될 수 있습니다(리뷰 low, 코드로 판단).
- 같은 이슈에 PR 이 둘이고 한쪽 merge 가 먼저 실패한 뒤 다른 PR 이 merge·close 되고, 이슈를 다시 연 뒤 처음 PR 이 merge 되면 scheduler 가 그 PR 을 completed 로 볼 수 있습니다. 옵션 없는 close 는 열린 이슈를 다시 닫으므로 영향이 없습니다(리뷰 low, 기록 4개로 재현).
- Jira 트래커에서 이미 Done 인 이슈에 `--integration passed` 를 쓰면 완료 전이가 없어 `CLOSE_FAILED` 가 날 수 있습니다(리뷰 low, 실행하지 않음).
- T56 테스트는 열린 PR 의 head 를 브랜치 HEAD 로 채웁니다. `context` 가 head 를 내지 않기 때문입니다.
- 16 보고서 첫 절 34행의 "T32·T56 은 … #339 로 넘겼다" 문장은 #219 시점의 기록이라 그대로 두었습니다. 범위가 집계 줄 한 줄까지만 넓혀졌기 때문입니다. 지금 상태와 맞추려면 이 문장을 고쳐야 합니다.
