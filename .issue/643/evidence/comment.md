## 작업 요약

머지 후 `close`가 아직 열린 이슈를 성공으로 보고하던 문제를 수정했습니다. GitHub에서 이슈가 `CLOSED`이고 진행 라벨이 `status:close` 하나인지 다시 확인합니다. 확인되지 않으면 성공 대신 복구가 필요하다고 알립니다.

## 전후 비교

독립된 테스트 저장소와 모의 GitHub CLI에서 같은 조건을 3회씩 실행했습니다. 화면 변경이 없어 캡처 대신 호출 기록을 비교했습니다.

| 확인 항목 | 변경 전 | 변경 후 |
| --- | ---: | ---: |
| 서버가 OPEN인데 성공으로 보고한 횟수 | 3/3 | **0/3** |
| 완료 기록이 있는 이슈의 누락된 진행 라벨 복구 | 0/3 | **3/3** |
| 외부에서 머지된 완료 이슈의 라벨 불일치 발견 | 0/3 | **3/3** |
| 보정 후 같은 명령 재실행 시 추가 쓰기 | 0 | **0** |

측정 원본: `.issue/643/evidence/before/repro.log`, `.issue/643/evidence/after/repro.log`.

## 변경 파일

- `issue-merge.mjs`: 종료 결과 재확인, 같은 회차의 중복 코멘트 방지, 다시 열린 이슈의 재승인 확인
- `issue-merge-scheduler.mjs`: 복구 대기 중이거나 완료 기록과 실제 상태가 다른 경우 완료 판정 보류
- `issue-merge-wrapup.mjs`: 외부 머지 시 이슈 종료와 승인받은 라벨 보정 분리
- 관련 회귀 테스트, 머지 절차 문서, 스킬 검증 번들 갱신

## 검증

- 최종 구현 커밋의 재승인·코멘트 관련 테스트 35개 통과.
- T32 재오픈 시나리오의 재승인 여부를 명시한 뒤 종료 관련 30개와 외부 보정·Parent 관련 24개 테스트 통과.
- `node --test skills/issue-merge/scripts/*.test.mjs scripts/cli-usage.test.mjs scripts/skill-size.test.mjs scripts/build-phase-capability-bundle.test.mjs tools/shared/issue-tracker-planning-status.test.mjs` — 690개 통과, 실패 및 건너뜀 0개
- 재오픈 보완 후 `issue-merge-guard.test.mjs`와 `issue-merge-scheduler.test.mjs` 기존 129개와 신규 2개 통과. 라벨 처리 도중 재오픈, 자동 종료 후 라벨 불일치, 실패 응답 후 본문을 바꿔 재시도할 때 코멘트 중복 방지까지 확인
- 스킬 번들 162개 항목과 사본 3개 일치, `git diff --check` 통과
- 실제 GitHub 정상 종료 이슈 5건 읽기 전용 조회: 잘못된 보정 후보 0건
- 독립 검토 9/9개 파일, 차단 지적 0건

## 남은 이슈

- medium · `skills/issue-merge/scripts/issue-merge.mjs:1370` — 완료 기록이 있는 이슈의 라벨 보정 중 재오픈을 이미 조회하고도 이전 승인으로 진행 라벨을 덮어씁니다. 같은 회차에서 --no-status로 종료한 뒤 status:review가 남은 상태에서 일반 close를 재실행하고 조회 순서를 CLOSED → OPEN → OPEN으로 두면, 최초 조회는 보정 경로로 들어가고 setTrackerStatus 내부의 두 번째 조회는 OPEN을 그대로 반환합니다. 따라서 status:review를 제거하고 status:close를 붙인 뒤에야 닫기 직전 검사에서 CLOSE_APPROVAL_REQUIRED로 보류합니다. 기존 완료 경로는 첫 CLOSED 조회에서 반환했으므로 이번 보정 경로에서 새로 발생하는 쓰기입니다. 라벨 계산용 조회에서 닫힘 이후 OPEN을 확인한 즉시 쓰기 전에 보류해야 합니다.
