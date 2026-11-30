## 작업 요약

0.3.12 리뷰 low 5건을 정리했습니다.
`attribution-cleanup.mjs` 는 PR 리뷰를 PR 마다 따로 부르지 않고 GraphQL 로 한 번에 받습니다. PR 번호는 응답의 `number` 로 받고, 종류 칸은 `review-comment` 폭에 맞춥니다.
`shikamaru-merge-analyst` 정의에 `ciGate` 가 `ask`·`null` 일 때 적는 법과 재판정을 누가 하는지 적었습니다.

## 성능 비교

이 저장소에서 dry-run(읽기 전용)을 3회 돌린 결과입니다. gh 호출은 shim 으로 하나씩 기록했습니다.

| 지표 | 전 | 후 | 변화 |
| --- | ---: | ---: | ---: |
| gh 호출 수 | 123 | 5 | **-96%** |
| 그중 리뷰 조회 | 119 (PR 마다 1회) | 1 (GraphQL) | **-99%** |
| 소요 시간 중앙값 (s) | 65.81 | 7.10 | **-89%** |

전 측정은 PR 119개, 후 측정은 PR 121개 시점입니다. 바뀐 뒤의 호출 수는 PR 수와 무관합니다(PR 100개당 GraphQL 1페이지).
같은 시점에 변경 전·후 스크립트를 함께 돌려 찾은 글과 지울 줄이 같은지 대조했습니다. 둘 다 `FOUND=1` 이고 diff 는 없습니다.
원본은 `.issue/231/evidence/before/gh-calls.txt`, `.issue/231/evidence/after/gh-calls.txt`, `.issue/231/evidence/after/same-result.txt` 입니다.

## 요구사항별 근거

| 요구사항 | 근거 |
| --- | --- |
| merge-analyst `ciGate` `ask`·`null` 규칙 | 정의 diff `after/agent-rule.diff`. `.md`·`.toml` 규칙 문장이 같고, 호출자 문서 `merge-plan.md` 3절에 `ask` 재판정 방법을 이었습니다 |
| 리뷰 N+1 감소 | 위 성능 표. 테스트 `리뷰는 PR 수와 무관하게 GraphQL 로 받고, 리뷰가 100개를 넘는 PR 만 REST 로 다시 받는다` |
| PR 번호를 `number` 필드로 | GraphQL·REST 응답의 `number` 로 리뷰 경로를 만듭니다. `--apply` 테스트가 `pulls/2/reviews/20`, `pulls/3/reviews/22` 경로를 확인합니다 |
| `review-comment` 열 정렬 | `before/output-columns.txt` → `after/output-columns.txt`. 테스트가 종류 칸 다음 열 위치가 같은지 확인합니다 |
| 가짜 gh 의 `--jq` 대조 | 픽스처를 실제 REST·GraphQL 응답 형태(`html_url`, `pull_request`, `data.repository.pullRequests`)로 바꾸고 가짜 gh 가 받은 `--jq` 를 `jq` 로 적용합니다. 투영식의 `url` 을 `.html_url` 로 바꿔 보면 테스트가 실패합니다 |

## 변경 파일

- `agents/shikamaru-merge-analyst.md`, `agents/shikamaru-merge-analyst.toml`: `ask` 면 `hold` 를 내고 `risks` 첫 줄에 `ciGate ask — CI 없음이면 <추천>` 을 적습니다. 호출자가 CI 유무 답으로 재판정하고 에이전트를 다시 띄우지 않습니다. `null` 이면 PR 없음(`hold`), detached 워크트리(`hold`), 조회 실패(`investigate`)를 나눕니다.
- `skills/issue-merge/references/merge-plan.md`: 호출자가 위 `risks` 줄을 읽어 재판정하는 방법.
- `skills/issue-create/scripts/attribution-cleanup.mjs`: GraphQL 일괄 리뷰 조회, 리뷰 100개 초과 PR 만 REST 폴백, `number` 필드, 종류 칸 폭.
- `skills/issue-create/scripts/attribution-cleanup.test.mjs`: 실제 응답 형태 픽스처와 `jq` 적용, GraphQL·폴백 테스트, 열 정렬 검사.
- `skills/issue-create/references/attribution-cleanup.md`: 출력 예시 폭과 조회 방식.

## 검증

- `node --test skills/issue-create/scripts/attribution-cleanup.test.mjs` 4/4 통과. 새 테스트를 변경 전 코드에 돌리면 3/4 실패합니다(`before/tests-new-on-old-code.txt`).
- 전체 `node --test $(git ls-files '*.test.mjs')` 210/210 통과. 새 워크트리라 `tools/issue-ontology` 에서 `npm ci` 를 먼저 했습니다. 하기 전에는 `ajv` 가 없어 그 3개가 실패했습니다.
- `sh scripts/check-shared.sh` 통과, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 코드 리뷰(issue-review) 2회. 1차 critical 0 / high 0 / medium 0 / low 5, 그중 호출자 문서 연결과 detached 워크트리 2건을 고쳤습니다. 2차 critical 0 / high 0 / medium 0 / low 3.

## 남은 이슈

- (low, test) 가짜 gh 가 GraphQL 페이지 넘김을 흉내 내지 않습니다. 쿼리에서 `$endCursor`·`pageInfo` 가 빠져도 테스트가 통과합니다.
- (low, test) 가짜 gh 가 `query=` 본문을 보지 않아 GraphQL 쿼리의 필드 이름 오류는 잡지 못합니다. 막는 것은 `--jq` 와 응답 형태의 불일치입니다.
- (low, test) `--repo` 없이 실행할 때의 `-F owner={owner}` 경로는 테스트하지 않습니다. 실제 저장소 측정에서는 이 경로로 동작했습니다.
- (low, test) 리뷰 100개 초과 PR 픽스처의 GraphQL 리뷰 목록이 비어 있어, GraphQL 결과를 버리고 REST 결과만 쓰는지는 확인되지 않습니다.
- (low, test) 열 정렬 검사는 `review`·`release` 줄만 봅니다.
- (low, maintainability) 테스트가 시스템 `jq` 에 의존합니다. 없으면 가짜 gh 가 `jq 실패` 로 끝나 테스트 3개가 실패합니다.
- 이 저장소 dry-run 에서 attribution 줄이 있는 글 1건이 나왔습니다. 정리(`--apply`)는 이 이슈 범위가 아니라 하지 않았습니다.
