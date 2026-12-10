## 작업 요약

`pr-review` 문서가 `bwrap` 보류와 예약 상태를 실제 동작대로 설명합니다. 직접 실행 경로에서 `bwrap` 실경로가 바뀌면 입력 전에 보류되는 회귀 테스트를 추가했습니다.

## 문서에 적은 동작과 실제 결과

`reviewPr` 를 직접 실행 경로로 끝까지 돌린 결과입니다([원본](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/after/doc-claims.txt), [스크립트](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/doc-claims.sh)).

| 경우 | 결과 | PR 공유 예약 | 실행기 예약 |
| --- | --- | --- | --- |
| `bwrap` 을 찾지 못함 | `hold` / `routing_environment_unavailable` | 없음 | 없음 |
| 실제 `bwrap` 이 격리 준비에 실패 | `failed` / `review_boundary_unverified` | 해제 | 해제 |
| 시작 후 종료를 확인하지 못함 | `hold` / `agent_exit_unconfirmed` | 유지 | 유지 |

수정 전 문서는 `bwrap` 을 사용할 수 없으면 예약을 유지한다고 적었는데, 위의 처음 두 경우와 달랐습니다. 승인 화면과 `transmission.json` 에 `bwrap` 실경로가 표시된다는 설명도 추가했습니다.

## 회귀 테스트

직접 실행 경로의 지문 비교가 `bwrap` 변경을 무시하도록 임시 사본에 결함을 넣고 확인했습니다([스크립트](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/mutation-check.sh)).

| 시점 | `herdr-review.test.mjs` | 결과 |
| --- | --- | --- |
| 전 | 27개 통과 | 결함을 잡지 못함 ([원본](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/before/mutation.txt)) |
| 후 | 26개 통과, 1개 실패 | `wrapper` 경우가 결함을 잡음 ([원본](https://github.com/Mineru98/samsara/blob/main/.issue/525/evidence/after/mutation.txt)) |

## 변경 파일

- `skills/pr-review/SKILL.md`: 예약 설명 정정, `bwrap` 경로 표시 추가
- `skills/pr-review/scripts/herdr-review.test.mjs`: 기존 직접 실행 테스트에 `wrapper` 경우 추가

## 검증

- `node --test skills/pr-review/scripts/*.test.mjs scripts/skill-size.test.mjs`: 182개 통과, 실패 0개, 건너뜀 0개
- `SKILL.md` 본문은 예산 22,000 B 안입니다.
- 코드 리뷰: `ea5d2b3` 대상, critical 0 / high 0 / medium 0 / low 0

## 남은 이슈

- `routing_environment_unavailable` 은 자동 테스트가 없고, 위 스크립트로만 확인했습니다.

화면 변경이 없어 스크린샷은 없습니다.
