## 작업 요약

동시 배치에서 GitHub 가 큰 GraphQL 조회를 rate limit 으로 거부해도 merge 판정, watchdog, 코멘트·라벨 게시가 멈추지 않게 했습니다. 브랜치 `fix/504-graphql-rejection-fallback` 입니다.

- `issue-merge candidates/schedule` 은 열린 PR 목록을 가벼운 필드로만 받습니다. 판정할 PR(이슈 번호가 있고, 맡았고, base 가 맞고, 이슈가 열린 PR)만 `gh pr view` 로 상세를 읽습니다. mergeable 이 UNKNOWN 이면 그 PR 들만 다시 묻고, 기다림은 회차마다 한 번입니다.
- watchdog 은 상태를 읽지 못한 이슈를 미해결로 세지 않고 `확인 못 함` 으로 따로 표시합니다. 이슈 목록 조회가 실패한 회차에는 미해결·착수 가능을 `알 수 없음` 으로 둡니다. 열린 PR 목록 조회가 실패하면 기존대로 `확인 못 함` 이고, 그 회차에는 오케스트레이터를 깨우지 않습니다.
- 트래커(`tools/shared/issue-tracker.mjs`)의 이슈 조회·라벨 변경·코멘트는 GraphQL 이 rate limit 으로 거부할 때만 REST(`gh api`)로 같은 요청을 보냅니다. 다른 실패는 서버가 처리했을 수 있어 다시 보내지 않습니다. REST 라벨 제거는 이미 없는 라벨(404)을 성공으로 봅니다.
- 스킬 흐름에서 직접 부르는 `gh issue comment`·`gh pr create` 는 REST 대체 명령을 reference 에 적었습니다(issue-start `evidence-capture.md`, issue-end `report-and-pr.md`).

## 검증

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| 대상 테스트 파일(scheduler·watchdog·tracker-redact) | 72/72 통과 | 통과 (새 테스트 포함, 수정 파일 5개 102/102) |
| 거부를 흉내 낸 새 테스트 | 실패(RED) | 통과 |
| 전체 `sh scripts/release-check.sh` | 미측정 (기준선은 대상 테스트만) | 2,550 중 2,548 통과, 실패 0, skip 2 (pwsh 없음) |

- check-shared, capability-bundle, platform-table, verify-distribution 은 모두 exit 0 입니다.
- 원본 출력은 `.issue/504/evidence/` 의 `before-baseline.txt`, `red-green.txt`, `after-release-check.txt` 에 있습니다.
- 코드 리뷰는 별도 서브에이전트가 3회 했습니다. 1·2회차 지적을 고쳤습니다. PR 마다 따로 기다리던 첫 구현(UNKNOWN PR 2개에 10.3초)은 회차당 한 번 기다리도록 바꿔 약 5.3초가 됐습니다. 가짜 gh 의 상태 파일 경쟁(동시 실행 1.8% 간헐 실패)은 600회 동시 실행에서 0회로 측정됐습니다. 최종 결과는 critical 0, high 0, medium 0, low 1 입니다(`review.json`).
- 작업 중에도 실제로 graphql 잔량 3,907 인 상태에서 `gh issue list` 가 같은 오류로 거부되는 것을 봤습니다. 그래서 후속 이슈 #535 등록은 REST 로 했습니다.

## 남은 이슈

- 리뷰 low 1건: candidates 의 상세 조회 필터를 지키는 테스트가 없습니다. [#535](https://github.com/Mineru98/samsara/issues/535) 완료 기준으로 옮겼습니다.
- `issue-start overview` 의 PR 목록, candidates 의 이슈 목록, 착수 게이트의 `gh issue view` 는 아직 GraphQL 만 씁니다. 범위 밖이라 [#535](https://github.com/Mineru98/samsara/issues/535) (version:0.4.8) 로 넘겼습니다.
