## 작업 요약

`skills/pr-review/SKILL.md` 의 bwrap 보류 설명을 실제 코드 동작에 맞췄습니다. 실행 전 부재는 예약을 해제하고, 시작 후 종료 확인 실패는 예약을 유지합니다. 승인 화면의 bwrap 실경로 표시도 적었습니다. 직접 실행(fallback) 경로에서 bwrap 실경로가 바뀌면 입력 전에 보류하는지 확인하는 회귀 테스트를 추가했습니다.

## 변경 전후

화면 변경이 없는 문서·테스트 변경이라 캡처 대신 코드 대조와 테스트 출력을 증거로 남깁니다.

| 경우 | 전 (SKILL.md) | 후 (SKILL.md) | 코드 근거 |
| --- | --- | --- | --- |
| 승인 전 bwrap·CLI·HOME 미확인 | "사용할 수 없으면 예약을 유지하고 보류한다" | `routing_environment_unavailable` 로 보류하고 예약을 해제한다 | `pr-review.mjs:288` 반환 시 `releaseShared` 초기값 `true` 라 `finally` 가 공유 예약 해제 |
| 승인 뒤 입력 전 비교 대상 불일치 | 비교 대상에 bwrap 없음 | CLI와 `bwrap`의 실경로를 비교, `routing_environment_changed` 로 보류·예약 해제 시도 | `herdr-review.mjs:41`, `:116–134`, `pr-review.mjs:309–311` |
| 시작 후 시간 초과·종료 확인 실패 | 예약 유지·보류 (그대로) | 그대로 | `pr-review.mjs:301`, `:309` |
| 승인 화면 표시 | CLI 실경로, `HOME`, 설정 디렉터리 | CLI와 `bwrap`의 실경로, `HOME`, 설정 디렉터리 | `herdr-review.mjs:57` `routingDescription().wrapper`, `pr-review.test.mjs` 의 승인 화면 테스트가 이미 확인 |

- 전: [before/herdr-review-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/before/herdr-review-test.txt) — 직접 실행 경로 테스트는 CLI·HOME 두 경우만 검사
- 후: [after/herdr-review-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/after/herdr-review-test.txt) — `cli`·`wrapper`·`home` 세 경우, 27/27 통과
- RED: [after/red-mutation.txt](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/after/red-mutation.txt) — 직접 실행 재확인에서 래퍼를 승인 시점 값으로 고정한 임시 변이에서 `wrapper` 경우만 실패(`routing_environment_changed` 기대, `undefined` 실제). 변이는 되돌렸습니다.

## 변경 파일

- `skills/pr-review/SKILL.md` — bwrap 보류 두 경우와 승인 화면 bwrap 실경로 표시 (+2 −2)
- `skills/pr-review/scripts/herdr-review.test.mjs` — fallback 라우팅 테스트에 `wrapper` 경우 추가, fixture 에 bwrap shim 을 둬 호스트 설치와 무관하게 동작 (+7 −2)

## 검증

- `node --test skills/pr-review/scripts/herdr-review.test.mjs` — 27 통과, 0 실패
- `sh scripts/release-check.sh` — TOTAL 2,543 · 통과 2,541 · 실패 0 · 생략 2, check-shared·capability-bundle·platform-table·verify-distribution 모두 exit 0, `RELEASE_CHECK=pass` ([after/release-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/after/release-check.txt))
- `scripts/skill-size.test.mjs` 본문 예산 22,000 B 안(21,999 B). main 이 21,966 B 라 새 문장을 붙이지 않고 기존 문장을 고쳤습니다.
- 코드 리뷰(issue-review, 독립 서브에이전트): critical 0 · high 0 · medium 0 · low 1

## 남은 이슈

- low (리뷰, 이번 변경 전부터 있음): 옆 테스트 `fallback routing mismatch holds before calling CLI` 가 호스트의 `claude`·`bwrap` 설치에 기대고, `routing_environment_unavailable` 을 직접 확인하는 테스트가 없음 → [#540](https://github.com/Mineru98/samsara/issues/540) (version:0.4.8)
- macOS·Windows 는 검증하지 않았습니다(이 기계는 Linux). 실제 외부 모델 전송은 하지 않았습니다.
