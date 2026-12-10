## 작업 요약

`issue-plan resolve --adopt` 는 상태 라벨이 없는 이슈의 채택을 거부했습니다. 그래서 생성 응답을 잃어 `status:open` 이 빠진 이슈는 손으로 라벨을 붙이기 전까지 `project`·`sync` 가 멈췄습니다.
이제 열린 이슈에 상태 라벨이 하나도 없을 때만 제목·URL·최초 본문 검사를 모두 통과한 뒤 `status:open` 을 붙이고, 다시 조회해 확인한 다음 채택합니다.
유효한 상태 라벨이 하나 있으면 그대로 두고, 둘 이상이거나 알 수 없는 값이면 지금처럼 거부합니다. 이슈를 새로 만들지 않습니다.
로컬 락은 다른 클라이언트의 라벨 변경을 막지 못합니다. 그래서 라벨을 붙이기 직전에 다시 조회하고, 그 사이 다른 상태 라벨이 생겼으면 쓰지 않습니다. 쓰는 도중 중복이 생기면 방금 붙인 `status:open` 만 되돌립니다. 두 경우 모두 ledger 를 확정하지 않고 수동 복구를 안내합니다.

## 테스트 비교

화면이 없는 변경이라 캡처 대신 fake `gh` 테스트 출력을 증거로 남깁니다.

| 테스트 | 전 (수정 전 코드) | RED (새 테스트, 수정 전 코드) | 후 |
| --- | ---: | ---: | ---: |
| 상태 라벨 없는 불확실 이슈 채택 → 재개 → verify·project·sync | 채택 거부를 기대하는 이전 테스트 통과 | **실패** (`상태 라벨 누락` 으로 채택 거부) | **통과** |
| 유효한 현재 상태 보존, 중복·알 수 없는 상태 거부 | 통과 | 통과 | 통과 |
| 추적 이슈 본문 불일치 시 기록·상태 라벨 유지, 일치하면 채택하며 복구 | 채택 거부를 기대하는 이전 테스트 통과 | **실패** | **통과** |
| 조회 직후 다른 클라이언트가 `status:review` 추가 → 쓰지 않음, ledger 미확정 | 없음 | **실패** (`status:review`·`status:open` 중복) | **통과** |
| 라벨 쓰기 도중 다른 클라이언트가 `status:review` 추가 → 자기 라벨만 되돌림, ledger 미확정 | 없음 | **실패** (`status:review`·`status:open` 중복) | **통과** |

원본: [before/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/before/status-adopt.tap), [red/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/status-adopt.tap), [after/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/status-adopt.tap), [red/concurrent-status.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/concurrent-status.tap), [after/issue-plan-register.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/issue-plan-register.tap)

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-register.mjs` — `resolve` 채택에서 상태 라벨 0개인 열린 이슈에 `status:open` 복구, 쓰기 직전 재조회, 쓰기 뒤 중복이면 자기 라벨만 되돌리고 ledger 미확정
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — 채택 시 자동 복구·생성 1회·verify·project·sync, 본문 불일치 시 라벨 미변경, 동시 상태 변경 2경우 검증
- `skills/issue-plan/references/plan-format.md` — 복구 절차와 동시 변경 처리
- `docs/platforms.md` — 생성기(`node scripts/platform-table.mjs`)로 저장소 검사 행 재측정

## 검증

- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs` 105/105 통과. 동시 상태 변경 테스트 2건은 수정 전 코드에서 `status:review`·`status:open` 중복으로 실패했습니다(RED).
- `sh scripts/release-check.sh` — `RELEASE_CHECK=pass` (`765bfcb`, 최신 main merge 뒤, 2545건 중 2543 통과·실패 0·skip 2, `verify-distribution` pass 12·fail 0·not-run 2). merge 직후 첫 실행은 `platform-table` 코드 트리 해시 불일치와 `cli-usage` 의 "추적 파일을 다시 쓰지 않는다" 실패를 냈습니다. 후자는 TAP 을 추적 중인 증거 폴더에 쓴 탓이라 단독 재실행 24/24 통과를 확인했고, 생성기로 `docs/platforms.md` 를 재측정한 뒤 TAP 을 저장소 밖에 써 다시 통과했습니다. 원본: [release-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/release-check.txt)
- 증거의 로컬 경로는 `<repo>`·`<home>`·`<tmp>` 토큰으로 바꿨습니다.
- 코드 리뷰(issue-review, 별도 에이전트, `c22e8c7` 기준): critical 0 / high 0 / medium 0 / low 2. 첫 리뷰(`7c9b1ec`)의 low 1건(라벨 생성 결과 미확인)은 `issue-create` 의 상태 전환과 같은 방식이고 실제 누락이면 이어지는 편집이 실패해 기록이 그대로 남으므로 재리뷰에서 빠졌습니다. 동시 상태 변경 보정(`bf71744`)은 이 리뷰 뒤 PR 리뷰 지적으로 들어간 변경입니다.

## 남은 이슈

- low: `validStatus` 의 허용 상태 목록이 `STATUS_LABELS` 와 따로 있습니다.
- low: fake `gh` 가 이미 있는 라벨 생성도 성공으로 답해 운영 경로("already exists")를 직접 검증하지 않습니다.
- 정상 생성 경로에서 `status:open` 전환 실패가 경고로만 남는 경우는 범위 밖입니다. 위 low 2건, 라벨 생성 실패 원인 보고와 함께 0.4.8 후속 이슈 [#539](https://github.com/Mineru98/samsara/issues/539) 로 넘겼습니다.
