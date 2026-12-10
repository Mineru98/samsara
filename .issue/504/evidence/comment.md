## 작업 요약

#504의 GraphQL 거부 대응에서 이전 게시물과 다른 PR을 성공으로 오인하는 두 경로를 고쳤습니다. 댓글을 한 번만 보낸 뒤 같은 이슈에서 이번 UUID 마커와 게시 전 인증 계정 ID가 일치하는 댓글이 정확히 하나인지 확인합니다. 확인되지 않으면 재전송하지 않습니다. 기존 PR도 대상 저장소·base·head가 일치하는 열린 PR 하나만 재사용합니다. 조회 실패 시 PR 생성을 제안하지 않습니다.

## 검증

| 항목 | 전 | 후 |
| --- | --- | --- |
| tracker 회귀 | 28건 중 15건 실패 | 28건 통과 |
| PR 재사용 부정 사례 | 6건 모두 실패 | 6건 통과 |
| 전체 release check | 대상 테스트로 RED 재현 | `778cee48`에서 2,629건 중 2,627건 통과, 실패 0건, pwsh 부재로 2건 생략 |

이전·타인 댓글, 계정 전환, 닫힌 PR, 다른 base와 fork, 여러 페이지의 복수 후보를 합성 입력으로 검사했습니다. 후보 필터, 이미 HOLD인 PR의 UNKNOWN 재조회, 상세 누락 시 HOLD, REST 저장소 선택·secondary rate limit, watchdog 조회 실패 안내까지 이번 PR에서 보정했습니다. check-shared, capability-bundle, platform-table, verify-distribution 모두 통과했습니다.

실행 기록은 `.issue/504/evidence/major1-tracker.txt`, `major2-pr-reuse.txt`, `red-green.txt`, `after-release-check.txt`에 있습니다.

## 남은 이슈

GitHub의 최신 외부 리뷰는 보정 전 `c6e6f902` 기준입니다. 보정 이후의 외부 승인은 아직 받지 않았습니다.
