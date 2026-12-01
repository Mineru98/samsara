## 작업 요약

README·migration 의 복구 절차를 끝까지 따른 사용자가 doctor·operations 에서 영구 오경보를 보지 않게 했다. `close --integration passed` 로 이슈를 닫으면 같은 이슈의 앞 통합 검증 실패 기록도 `completed` 로 끝난다. 실패 이력은 지우지 않는다. `errorCode: INTEGRATION_FAILED` 는 그대로 남고 `recoveryAction` 에 해소한 close 의 operationId 가 적힌다.

원인은 `skills/issue-merge/scripts/issue-merge.mjs` 의 `settleEarlier` 가 `INTEGRATION_FAILED` 기록을 일부러 건너뛴 것이다. 그 조건을 지웠다. close 를 막는 판정(`integrationFailure`)은 회차의 마지막 close 기록이 `recovery-required` 인 실패인지만 보므로, 실패만 기록된 상태의 동작은 그대로다.

## 변경 전후

QA cycle 3 e2e 하네스(`phase1~5` → `phase6a` → `phase11-integration.sh` → `phase13-failed-successor.sh` → doctor·operations → `phase15-doctor.sh`)를 임시 HOME(`mktemp -d`) 샌드박스에서 같은 절차로 돌렸다. 실행기는 `.issue/382/evidence/run-g01.sh` 이다.

| 확인 항목 | 전 (main `fca7ebc`) | 후 (`d284d84`) |
| --- | --- | --- |
| passed 로 닫은 #5·#7 뒤 `doctor --offline` | `✗ RECOVERY_REQUIRED` 2건, `결과: 조치가 필요한 문제 있음` | `journal: 끝나지 않은 작업 0개`, `결과: 조치가 필요한 문제 없음` |
| 같은 시점 `operations` | `중단됨 issue-close #5`·`#7` (`오류 INTEGRATION_FAILED`) | `끝나지 않은 작업이 없다.` |
| 실패 기록 Journal | `status: recovery-required` | `status: completed`, `errorCode: INTEGRATION_FAILED`, `recoveryAction: "<passed close operationId> 가 이슈 close 를 확인"` |
| failed 만 기록된 시점 `doctor` (phase11 중간) | `✗ RECOVERY_REQUIRED` | `✗ RECOVERY_REQUIRED` (그대로) |
| failed 뒤 옵션 없는 `close` | `INTEGRATION_NOT_VERIFIED` exit 3 | `INTEGRATION_NOT_VERIFIED` exit 3 (그대로) |
| `phase15-doctor.sh` | `RECOVERY_REQUIRED` 포함 | `결과: 조치가 필요한 문제 없음` |

원본 출력은 `.issue/382/evidence/before/g01-repro.txt`, `.issue/382/evidence/after/g01-repro.txt` 다.

이미 오경보가 남은 저장소도 수렴한다. main 코드로 만든 before 샌드박스(실패 기록이 `recovery-required` 로 남은 Journal)에서 수정 코드로 `close --issue 5|7 --integration passed` 를 다시 실행하자 doctor 가 `조치가 필요한 문제 없음` 으로 바뀌었다(`after/g01-converge-old-journal.txt`).

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs` 에서 `settleEarlier` 의 `INTEGRATION_FAILED` 제외 조건을 지우고 설명을 고쳤다.
- `skills/issue-merge/scripts/issue-merge-guard.test.mjs` 의 T32 두 테스트가 passed 뒤 실패 기록의 `completed`·`errorCode` 유지·`recoveryAction` 의 operationId 를 확인한다. 수정 없이 돌리면 이 두 테스트가 실패한다(71건 중 2건 fail), 수정과 함께면 71/71 통과다.
- `skills/issue-merge/references/verify-and-close.md` 4절에 passed 뒤 실패 기록 처리를, 5절의 "그대로 둔다" 문구를 지금 동작으로 고쳤다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개는 `node scripts/build-phase-capability-bundle.mjs` 로 재생성했다.
- `README.md` 플랫폼 표는 `node scripts/platform-table.mjs` 로 다시 만들었다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖): 1073건 중 1061 통과, 실패 0, skip 12.
- `sh scripts/check-shared.sh` 는 `19 sources, 71 copies match`, `node scripts/build-phase-capability-bundle.mjs --check` 는 `closure: 99/99 match`, `node scripts/platform-table.mjs --check` 는 통과다.
- 완료 기준 ④ 회귀 시나리오를 수정 코드로 다시 돌렸다(`after/regression/`).
  - `qa-func-merge-evidence/A/logs/s216e`: `재실행 후 코멘트 1회`·`이슈 close 호출 1회` PASS, 원본과 같다.
  - `d18`: failed 뒤와 Journal 손상 뒤 옵션 없는 close 가 이슈를 닫지 않음 PASS, 원본과 같다.
  - `B/215/t26.sh`: exit 0, `close exit=0`, `pr141 completed`, gh 쓰기 9회로 cycle 2 의 유효 실행과 같다. cycle 3 원본 로그는 `<EV>/t26` 폴더가 없어 하네스가 시작 전에 실패한 기록이라 비교 기준으로 쓰지 않았다.
  - edge `s13` E7·E7b·E8: E7 의 Journal 줄만 `issue-close:recovery-required/INTEGRATION_FAILED` 에서 `issue-close:completed/INTEGRATION_FAILED` 로 의도대로 바뀌었다. 나머지(옵션 없는 close exit 3, bogus exit 2, passed 해제, 재호출 `already:true closeCalls:0`, E7b 동시 close, E8 `JOURNAL_UNREADABLE` exit 3)는 원본과 같다.
- 코드 리뷰(`issue-review`, 별도 서브에이전트): critical 0 / high 0 / medium 0 / low 3. 문서 지적 2건은 `6eaebaf` 에서 반영했다.
- 수정 뒤 독립 QA(fe-qa) 재검증은 아직이다. 완료 기준의 해당 항목은 체크하지 않았다.

## 남은 이슈

- (리뷰 low) 이슈를 다시 열고 새 PR 을 merge 한 회차에서 옵션 없는 close 가 이슈를 닫으면 지난 회차의 실패 기록도 `completed` 로 끝난다. 지난 회차 실패는 이미 이번 회차의 close 를 막지 않으므로 의도한 정리이고, 문서 4절에 적었다. 이 경로를 직접 단언하는 테스트는 없다.
- (리뷰 low) 테스트는 Journal 필드를 단언하고 `doctor`·`operations` 출력은 e2e 재현으로만 확인했다.
