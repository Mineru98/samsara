## 작업 요약

`issue-plan resolve --adopt` 는 상태 라벨이 없는 이슈의 채택을 거부했습니다. 그래서 생성 응답을 잃어 `status:open` 이 빠진 이슈는 손으로 라벨을 붙이기 전까지 `project`·`sync` 가 멈췄습니다.
이제 열린 이슈에 상태 라벨이 하나도 없을 때만 제목·URL·최초 본문 검사를 모두 통과한 뒤 `status:open` 을 붙이고, 다시 조회해 확인한 다음 채택합니다.
유효한 상태 라벨이 하나 있으면 그대로 두고, 둘 이상이거나 알 수 없는 값이면 지금처럼 거부합니다. 이슈를 새로 만들지 않습니다.

## 테스트 비교

화면이 없는 변경이라 캡처 대신 fake `gh` 테스트 출력을 증거로 남깁니다.

| 테스트 | 전 (수정 전 코드) | RED (새 테스트, 수정 전 코드) | 후 |
| --- | ---: | ---: | ---: |
| 상태 라벨 없는 불확실 이슈 채택 → 재개 → verify·project·sync | 채택 거부를 기대하는 이전 테스트 통과 | **실패** (`상태 라벨 누락` 으로 채택 거부) | **통과** |
| 유효한 현재 상태 보존, 중복·알 수 없는 상태 거부 | 통과 | 통과 | 통과 |
| 추적 이슈 본문 불일치 시 기록·상태 라벨 유지, 일치하면 채택하며 복구 | 채택 거부를 기대하는 이전 테스트 통과 | **실패** | **통과** |

원본: [before/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/before/status-adopt.tap), [red/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/status-adopt.tap), [after/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/status-adopt.tap)

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-register.mjs` — `resolve` 채택에서 상태 라벨 0개인 열린 이슈에 `status:open` 복구, 복구 결과 재조회 확인
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — 채택 시 자동 복구·생성 1회·verify·project·sync, 본문 불일치 시 라벨 미변경 검증
- `skills/issue-plan/references/plan-format.md` — 복구 절차 한 문장
- `docs/platforms.md` — 생성기(`node scripts/platform-table.mjs`)로 저장소 검사 행 재측정

## 검증

- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs` 103/103 통과 (`sh scripts/release-check.sh` 안에서 실행)
- `sh scripts/release-check.sh` — `RELEASE_CHECK=pass` (`c22e8c7`, 전체 테스트 실패 0, `verify-distribution` pass 12·fail 0·not-run 2). 첫 실행은 `platform-table` 코드 트리 해시 불일치만 실패해 생성기(`node scripts/platform-table.mjs`)로 `docs/platforms.md` 를 재측정했습니다. 두 번째 실행은 이번 변경과 무관한 `watchdog.test.mjs` 가 5번째 테스트 뒤 끊겼고, 단독 재실행 28/28 통과 뒤 세 번째 전체 실행에서 통과했습니다. 원본: [release-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/release-check.txt)
- 코드 리뷰(issue-review, 별도 에이전트, `c22e8c7` 기준): critical 0 / high 0 / medium 0 / low 2. 첫 리뷰(`7c9b1ec`)의 low 1건(라벨 생성 결과 미확인)은 `issue-create` 의 상태 전환과 같은 방식이고 실제 누락이면 이어지는 편집이 실패해 기록이 그대로 남으므로 재리뷰에서 빠졌습니다.

## 남은 이슈

- low: `validStatus` 의 허용 상태 목록이 `STATUS_LABELS` 와 따로 있습니다.
- low: fake `gh` 가 이미 있는 라벨 생성도 성공으로 답해 운영 경로("already exists")를 직접 검증하지 않습니다.
- 정상 생성 경로에서 `status:open` 전환 실패가 경고로만 남는 경우는 범위 밖입니다. 위 low 2건, 라벨 생성 실패 원인 보고와 함께 0.4.8 후속 이슈 [#539](https://github.com/Mineru98/samsara/issues/539) 로 넘겼습니다.
