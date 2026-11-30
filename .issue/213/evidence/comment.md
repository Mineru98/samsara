## 작업 요약

리뷰를 다시 해야 하는지가 변경 종류에 따라 갈리도록 판정을 한 곳에 모았습니다. 코드 커밋은 리뷰를 무효화하고, 증거 커밋과 코드 충돌 없는 base merge 는 무효화하지 않습니다.
`issue-review check`(issue-end 가 PR 전에 부름)와 `issue-merge approve`·`merge` 가 같은 표(`REVALIDATE`)와 같은 판정(`reviewState`)을 씁니다. 그래서 이제 merge 도 PR head 에 실린 `review.json` 을 봅니다(R-11, ADR-009).
리뷰 상태를 `reviewed`·`failed`·`skipped-with-reason`·`stale`·`missing`·`unknown` 으로 나눠 보고합니다. 건너뛴 리뷰는 기존 정책대로 통과시키되 통과한 리뷰와 구분해 적습니다.

## 변경 전후

같은 시나리오 스크립트를 임시 저장소에서 돌린 결과입니다(`issue-review check --issue 7`).

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| T68 skip 직후 | `STATUS=skipped` exit 0 (통과와 구분 없음) | `REVIEW_STATE=skipped-with-reason` exit 0 |
| critical·high 가 남은 리뷰 | `STATUS=reviewed` exit 0 | `REVIEW_STATE=failed` exit 0 (정책 그대로, 보고만 구분) |
| T44·T45 리뷰 뒤 증거 전용 커밋 | exit 0, 무엇을 다시 볼지 없음 | `reviewed` exit 0, `HEAD_SHA`≠`REVIEWED_SHA`, `INVALIDATES=evidence,pr-head,merge-approval` |
| 코드 충돌 없이 base 를 합친 merge 커밋 | `stale` exit 4 | `reviewed` exit 0, `CHANGES=evidence,base`, `INVALIDATES=…,merge-preflight` |
| base 를 합치며 충돌을 손으로 해소 | `stale` exit 4 | `stale` exit 4, `CHANGES=…,conflict-resolution` |
| T18 리뷰 뒤 코드 커밋 | `stale` exit 4 | `stale` exit 4, `CHANGES=…,code`, `INVALIDATES=review,…` |
| 손상된 `review.json` | 상태 없음 exit 3 | `REVIEW_STATE=unknown` exit 3 |
| `review.json` 없음 | `STATUS=missing` exit 3 | `REVIEW_STATE=missing` exit 3 |

merge 쪽 리뷰 검사는 이번에 새로 생겼습니다. after 결과만 있습니다([merge-gate.txt](https://github.com/Mineru98/samsara/blob/main/.issue/213/evidence/after/merge-gate.txt)).

- 리뷰 뒤에 코드 커밋이 올라오면 `approve` 가 기록하지 않습니다(`REVIEW_STALE`). `review.json` 이 없거나 읽을 수 없으면 `REVIEW_MISSING`·`REVIEW_UNKNOWN` 입니다.
- 승인 뒤에 증거 커밋이 붙으면 `STALE_HEAD` 와 함께 `changes: [evidence]`, `invalidates: [evidence, pr-head, merge-approval]` 가 나옵니다. 리뷰는 다시 하지 않고 승인만 다시 받습니다.
- `resolve` 의 충돌 해소 merge 커밋은 그 해소를 critic 이 `proceed` 로 승인한 conflict-push 기록(부모 둘·diff 지문 일치)이 있을 때만 리뷰 재검증을 마친 것으로 봅니다. 그 뒤 해소 내용을 바꾸면 다시 `REVIEW_STALE` 입니다.

원본: [before/scenarios.txt](https://github.com/Mineru98/samsara/blob/main/.issue/213/evidence/before/scenarios.txt) · [after/scenarios.txt](https://github.com/Mineru98/samsara/blob/main/.issue/213/evidence/after/scenarios.txt)

## 변경 파일

- `tools/shared/issue-history.mjs`: 변경 유형별 재검증 표 `REVALIDATE`, `revalidateFor`, 커밋 분류 `classifyCommits`, 리뷰 판정 `reviewState` 를 담습니다. #212 의 `REWRITE_REVALIDATE` 는 이 표의 `rewrite` 행입니다. 사본 5개는 빌드로 생성했습니다.
- `skills/issue-review/scripts/issue-review.mjs`: `check` 가 공통 판정을 씁니다. `STATUS=`·exit 코드는 그대로 두고 `REVIEW_STATE=`·`HEAD_SHA=`·`CHANGES=`·`INVALIDATES=` 를 더했습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`: `reviewGate` 를 추가했습니다. `approve`(기록 거부)와 `merge`(held)가 이것을 부릅니다. `mergeVerdict` 는 재계산할 항목을 표로 고릅니다.
- `skills/issue-merge/scripts/issue-merge.mjs`: head 가 바뀌어 커밋이 붙었으면 `changes`·`invalidates` 를 내고, merge 결과에 `review` 를 싣습니다.
- 문서: `issue-review/SKILL.md`, `issue-end/references/evidence-recheck.md`, `issue-merge/references/verify-and-close.md`, ADR-009(`docs/architecture/0.4.0/11-adr.md`).
- 생성물: capability bundle 3개.

## 검증

| 항목 | 전 (base 3f5a002) | 후 (ef5f217) |
| --- | ---: | ---: |
| 전체 테스트 | 607 | 628 |
| 통과 | 600 | 621 |
| 실패 | 0 | 0 |
| skip (pwsh·worktrunk 미설치 환경) | 7 | 7 |

명령: `node --test skills/*/scripts/*.test.mjs tools/shared/*.test.mjs scripts/*.test.mjs`. 원본은 [before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/213/evidence/before/tests.txt) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/213/evidence/after/tests.txt) 입니다.
`sh scripts/check-shared.sh` 는 사본 56개가 일치하고, `node scripts/build-phase-capability-bundle.mjs --check` 는 3개가 일치합니다.
기존 merge 테스트 fixture 는 PR head 에 `review.json` 을 싣는 단계만 넣었고 단언은 바꾸지 않았습니다(#206 과 같은 방식).
기존 테스트 하나(T20 의 충돌 절반)는 리뷰 뒤 코드 커밋을 얹고 재승인하는 fixture 라서 재리뷰 단계를 넣었습니다. 이 경우를 막는 것이 이번 변경의 목적입니다.

## 코드 리뷰

구현과 분리된 서브에이전트가 ocr 규칙으로 5회 검토했고, 최종 대상 `ef5f217` 은 지적 0건입니다(`evidence/review.json`).
중간 회차에서 나온 실제 결함은 모두 이 이슈에서 고쳤고, 고칠 때마다 수정 전 코드에서 실패하는 회귀 테스트를 넣었습니다.

- 해소 diff 지문이 `diff.mnemonicPrefix` 설정에 따라 어긋나던 문제
- 손상된 설정 파일에서 `check` 가 exit 0·3·4 계약을 벗어나던 문제
- 증거에서만 난 base merge 충돌이 stale 로 판정되던 문제
- 표식 없는 코드 충돌(modify/delete·바이너리)을 해소한 merge 커밋이 `base` 로 판정되던 문제(high)
- 하위 폴더에서 실행하거나 경로가 인용될 때 판정이 달라지던 문제

## 남은 이슈

- 충돌 해소 뒤 conflict-push 승인이 만료(12시간)되거나 다른 clone 에서 기록됐으면, critic 이 본 해소라도 merge 전에 `issue-review` 를 다시 돌려야 합니다. 안전한 쪽으로 막히고, hint 와 ADR-009 trade-off 에 적었습니다.
- 표의 `pr-body`·`ci` 행은 설계 17.3 문구대로 `merge-approval` 을 "다시 평가" 대상으로 둡니다. guard 는 승인을 버리지 않고 자동 종료 문구와 CI 만 다시 계산합니다. 이것은 기존 #206 동작입니다.
