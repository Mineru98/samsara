## 작업 요약

동시 배치에서 GitHub 가 큰 GraphQL 조회를 rate limit 으로 거부해도 merge 판정, watchdog, 코멘트·라벨 게시가 멈추지 않게 했습니다. 브랜치 `fix/504-graphql-rejection-fallback` 입니다.

- `issue-merge candidates/schedule` 은 열린 PR 목록을 가벼운 필드로만 받습니다. 판정할 PR(이슈 번호가 있고, 맡았고, base 가 맞고, 이슈가 열린 PR)만 `gh pr view` 로 상세를 읽습니다. mergeable 이 UNKNOWN 이면 그 PR 들만 다시 묻고, 기다림은 회차마다 한 번입니다.
- 상세 조회의 PR 번호·브랜치·head·base·draft·열림 상태가 목록과 다르면 MERGE 로 내보내지 않습니다. `목록 조회 뒤 PR 이 바뀜 — 다시 조회` 사유의 HOLD 가 되고, scheduler 는 그 PR 을 대기로 두었다가 다음 회차에 다시 판정합니다.
- watchdog 은 상태를 읽지 못한 이슈를 미해결로 세지 않고 `확인 못 함` 으로 따로 표시합니다. 이슈 목록 조회가 실패한 회차에는 미해결·착수 가능을 `알 수 없음` 으로 둡니다. 열린 PR 목록 조회가 실패하면 기존대로 `확인 못 함` 이고, 그 회차에는 오케스트레이터를 깨우지 않습니다.
- 트래커(`tools/shared/issue-tracker.mjs`)의 이슈 조회·라벨 변경·코멘트는 GraphQL 이 rate limit 으로 거부할 때만 REST(`gh api`)로 이어갑니다. 다른 실패는 REST 로 넘기지 않습니다.
- REST 는 `gh issue` 와 같은 대상으로만 갑니다. `-R`·`GH_REPO`·gh 기본 저장소 remote 에서 `[HOST/]OWNER/REPO` 를 읽어 `gh api --hostname` 과 경로를 고정하고, 그 저장소가 같은 이름으로 응답할 때만 씁니다. 대상을 정할 수 없으면(remote 가 여럿이고 기본 저장소가 없음 등) 보내지 않습니다.
- REST 라벨 제거의 404 는 같은 대상에서 라벨 목록을 다시 읽어 그 라벨이 없을 때만 성공입니다.
- 코멘트는 다시 보내면 중복되므로, 거부 응답만 보고 게시되지 않았다고 단정하지 않습니다. 시도 5분 전부터의 코멘트(`?since=`)에 같은 본문이 있으면 보내지 않고, 확인 조회가 실패하면 보내지 않고 모호한 실패로 멈춥니다. REST 게시가 실패해도 다시 보내지 않습니다.
- 스킬 흐름에서 직접 부르는 `gh issue comment`·`gh pr create` 는 실패 뒤 게시 여부를 먼저 확인하고, 없을 때만 REST 로 한 번 보내도록 reference 에 적었습니다(issue-start `evidence-capture.md`, issue-end `report-and-pr.md`).

## 검증

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| 대상 테스트 파일(scheduler·watchdog·tracker-redact) | 72/72 통과 | 통과 (새 테스트 포함) |
| 거부를 흉내 낸 새 테스트 | 실패(RED) | 통과 |
| 리뷰 3회차 합성 테스트(스냅샷 불일치 1, REST 대상·404 5, 부분 완료·모호 실패·since 3) | 9건 실패(RED) | 통과 |
| 전체 `sh scripts/release-check.sh` (7f716da2, 최신 main merge 포함) | 미측정 (기준선은 대상 테스트만) | 2,564 중 2,562 통과, 실패 0, skip 2 (pwsh 없음) |

- check-shared, capability-bundle, platform-table, verify-distribution 은 모두 exit 0 입니다.
- 원본 출력은 `.issue/504/evidence/` 의 `before-baseline.txt`, `red-green.txt`, `after-release-check.txt` 에 있습니다.
- 코드 리뷰는 별도 서브에이전트가 했습니다. 3회 리뷰 뒤 외부 리뷰의 MAJOR 4건을 고쳤고, 그 변경을 다시 2회 리뷰했습니다. 첫 재리뷰가 짚은 코멘트 확인 범위(전체 이력을 봄)와 문서의 jq 를 고쳤습니다. 최종 결과는 main(#538·#546) 병합 뒤 7f716da2 기준 critical 0, high 0, medium 0, low 6 입니다(`review.json`).
- 작업 중에도 실제로 graphql 잔량 3,907 인 상태에서 `gh issue list` 가 같은 오류로 거부되는 것을 봤습니다. 그래서 후속 이슈 #535 등록은 REST 로 했습니다.

## 남은 이슈

- 리뷰 low 6건(7f716da2). 모두 merge 를 막지 않습니다.
  - candidates 의 상세 조회 필터를 지키는 테스트가 없습니다. 이미 [#535](https://github.com/Mineru98/samsara/issues/535) 완료 기준에 있습니다.
  - 목록과 어긋나 HOLD 가 정해진 PR 도 mergeable 이 UNKNOWN 이면 끝까지 다시 묻습니다(측정 약 30초).
  - 상세가 없는 PR 은 mergeable·CI·증거 검사를 건너뜁니다. 지금은 상세 조회 필터가 같은 제외 조건을 갖고 있어 MERGE 가 되지 않습니다.
  - REST 대상의 `gh-resolved=base`·`GH_REPO` 분기와 `secondary rate limit` 문구 판정에 테스트가 없습니다.
  - `report-and-pr.md` 의 PR 확인 조회가 `state=all` 이라 같은 브랜치의 지난 PR 이 있으면 그 PR 을 이번 PR 로 볼 수 있습니다.
  - `skills/issue-watch/SKILL.md` 는 아직 조회 실패 이슈를 미해결로 남긴다고 적혀 있습니다. 바뀐 `확인 못 함`·`알 수 없음` 표시 설명이 없습니다.
- `issue-start overview` 의 PR 목록, candidates 의 이슈 목록, 착수 게이트의 `gh issue view` 는 아직 GraphQL 만 씁니다. 범위 밖이라 [#535](https://github.com/Mineru98/samsara/issues/535) (version:0.4.8) 로 넘겼습니다.
