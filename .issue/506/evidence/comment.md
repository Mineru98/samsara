## 작업 요약

`issue-plan resolve --adopt` 는 상태 라벨이 없는 이슈의 채택을 `상태 라벨 누락, 중복 또는 알 수 없는 값` 으로만 거부했습니다. 그래서 생성 응답을 잃어 `status:open` 이 빠진 이슈는 무엇을 붙여야 다시 채택되는지 알 수 없었습니다.
이제 열린 이슈에 상태 라벨이 하나도 없으면 제목·URL·최초 본문 검사를 모두 통과한 뒤 채택을 멈추고, 붙일 라벨과 명령(`gh issue edit <번호> --repo <저장소> --add-label status:open`)을 안내합니다. 원격 라벨은 쓰지 않고 ledger 도 확정하지 않습니다.
GitHub 라벨 편집은 조건부 변경이 아니어서, 자동으로 붙였다가 중복을 보고 되돌리면 다른 작업자가 같은 상태를 붙인 경우와 구분하지 못합니다. PR 리뷰 지적에 따라 자동 복구와 되돌리기를 없앴습니다.
유효한 상태 라벨이 하나 있으면 그대로 두고 채택합니다. 둘 이상이거나 알 수 없는 값이면 지금처럼 거부합니다. 이슈를 새로 만들지 않습니다.

## 테스트 비교

화면이 없는 변경이라 캡처 대신 fake `gh` 테스트 출력을 증거로 남깁니다.

| 테스트 | 전 (main 코드) | RED (새 테스트, 자동 복구 코드 `1bb70d4`) | 후 |
| --- | ---: | ---: | ---: |
| 상태 라벨 없는 불확실 이슈 채택 → 원격 쓰기 0건·ledger 불변·`status:open` 안내 → 수동 부착 뒤 채택 → verify·project·sync | 채택 거부를 기대하는 이전 테스트 통과(안내 없음) | **실패** (`STATUS_LABEL_RESTORED` 로 자동 부착하고 채택) | **통과** |
| 추적 이슈: 본문 불일치·상태 라벨 없음 각각 원격 쓰기 0건·ledger 불변 → 수동 부착 뒤 채택 | 채택 거부를 기대하는 이전 테스트 통과 | **실패** (자동 부착하고 채택) | **통과** |
| 채택 중 다른 작업자가 `status:review` 부착 → 원격 쓰기 0건, 그 라벨 보존, ledger 미확정 → 재채택 시 `status:review` 유지 | 없음 | 통과 | **통과** |
| 유효한 현재 상태 보존, 중복·알 수 없는 상태 거부 | 통과 | 통과 | 통과 |

원본: [before/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/before/status-adopt.tap), [red/manual-recovery.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/manual-recovery.tap), [after/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/status-adopt.tap), [after/issue-plan-register.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/issue-plan-register.tap). 이전 보정의 RED([red/status-adopt.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/status-adopt.tap), [red/concurrent-status.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/red/concurrent-status.tap))는 기록으로 남깁니다.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-register.mjs` — `resolve` 채택에서 상태 라벨 0개인 열린 이슈는 원격 쓰기 없이 중단하고 `status:open` 수동 복구 명령을 안내, ledger 미확정. 허용 상태 목록은 `STATUS_LABELS` 에서 읽음(리뷰 low)
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — 원격 쓰기 0건·ledger 바이트 불변·안내 문구, 수동 부착 뒤 재개, 다른 작업자 상태 보존 검증
- `skills/issue-plan/references/plan-format.md` — 수동 복구 절차와 자동으로 쓰지 않는 이유
- `docs/platforms.md` — main 과의 충돌을 main 쪽으로 받은 뒤 생성기(`node scripts/platform-table.mjs`)로 통합 트리 기준 재측정

## 검증

- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs` 104/104 통과. 새 테스트 2건은 자동 복구 코드(`1bb70d4`)에서 실패했습니다(RED).
- `sh scripts/release-check.sh` — `RELEASE_CHECK=pass` (`9257461`, #546·#543 이 들어온 main `7ba0b88` merge 뒤, 2579건 중 2577 통과·실패 0·skip 2, `verify-distribution` pass 12·fail 0·not-run 2). 첫 실행에 통과했습니다. 원본: [release-check.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/506/evidence/after/release-check.txt)
- 증거의 로컬 경로는 `<repo>`·`<home>`·`<tmp>` 토큰으로 바꿨습니다.
- 코드 리뷰(issue-review, 별도 에이전트, `c22e8c7` 기준): critical 0 / high 0 / medium 0 / low 2. 두 low 모두 이 PR 에서 정리했습니다. 허용 상태 목록 중복은 `bd5ce54` 에서 `STATUS_LABELS` 로 합쳤고, fake `gh` 의 `label create` "already exists" 경로 미검증은 그 라벨 생성 코드를 `024d263` 에서 지워 해당 경로가 없어졌습니다. 동시 상태 변경 보정(`bf71744`)과 수동 복구 전환(`024d263`)은 PR 리뷰 지적으로 들어간 변경입니다.

## 남은 이슈

- 리뷰 지적은 남아 있지 않습니다. 정상 생성 경로에서 `status:open` 전환 실패가 경고로만 남는 경우와 라벨 생성 실패 원인 보고는 이 이슈 범위 밖이라 0.4.8 후속 이슈 [#539](https://github.com/Mineru98/samsara/issues/539) 에 둡니다.
