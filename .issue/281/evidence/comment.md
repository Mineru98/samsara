## 작업 요약

`## 선행 이슈` 에 PR 번호를 적으면 `gh issue view` 가 `MERGED` 를 돌려줘 의존 그래프가 그 노드를 영원히 끝나지 않은 open 으로 봤습니다.
`issueLookup` 이 응답 `url` 의 `/pull/N` 으로 PR 을 가려 `{ notIssue }` 를 돌려주고, 그래프는 이 노드를 `not-issue` 로 둡니다. `missing`·`unknown` 과 나란히 `notIssue` 목록으로 보고합니다.
strict 선행 완료 정책은 그대로입니다. `not-issue` 는 done 이 아니므로 후행을 계속 막습니다.

## 변경 전후

가짜 `gh` 로 재현했습니다. #2 의 선행에 MERGED PR #272(`url: …/pull/272`)를 적었습니다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-merge deps 2` | #272 를 `ready` 인 open 노드로 봄, `missing: []`, **exit 0** | `"notIssue": [272]`, `ready: []`, **exit 2** |
| `issue-create create --dry-run` (선행 #272) | `DEPENDENCY_CHECK=ok`, 등록 진행, **exit 0** | `✗ 이슈가 아닌 PR 번호를 선행·후행으로 적었다: #272`, **exit 2** |

원본 출력: [before/deps-and-create.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/before/deps-and-create.txt) · [after/deps-and-create.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/after/deps-and-create.txt)

## 변경 파일

- `tools/shared/issue-tracker.mjs`: GitHub `issueLookup` 이 `url` 을 받아 PR 이면 `{ notIssue: true }` 를 돌려줍니다. Jira 는 PR 이 없어 그대로입니다.
- `tools/shared/issue-common.mjs`: `dependencyGraph` 노드 status 에 `not-issue` 를, `analyzeDependencies` 결과에 `notIssue` 를 추가했습니다.
- `skills/issue-merge/scripts/issue-merge.mjs`: `deps` 가 `notIssue` 를 만나면 exit 2 로 멈춥니다.
- `skills/issue-create/scripts/issue-create.mjs`: `dependencyCheck` 에 `writtenNotIssue` 를 추가했습니다. `create` 는 이 값이 있으면 등록 전에 exit 2 로 멈춥니다.
- 공통 모듈 사본 8개와 capability bundle 3개: 빌드로 다시 생성했습니다.
- `issue-create/references/create-and-handoff.md`, `issue-merge/references/merge-plan.md`: exit 2 사유에 PR 번호를 추가했습니다.
- `issue-start` 의 `readyFact` 와 그 테스트는 건드리지 않았습니다. PR 번호 선행은 이미 not done 으로 막힙니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs`: 261 pass / 0 fail. 새 테스트는 `deps` 의 PR 번호 선행 exit 2 와 `dependencyCheck` 의 `writtenNotIssue` 두 가지입니다.
- `node --test scripts/*.test.mjs`: 27 pass / 0 fail
- `sh scripts/check-shared.sh`: 32 copies match. `build-phase-capability-bundle.mjs --check`: 3 copies match
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 4
- 실제 `gh issue view <PR 번호> --json url` 의 응답 형태: 미측정 (GitHub GraphQL 보조 한도 초과로 조회 거절)

## 남은 이슈

- (medium, 후속 이슈 후보) `unblockedSuccessors`(`issue-merge unblocked`)와 `issue-start readyFact` 는 아직 `issueView` + `isIssueDone` 으로 판정합니다. merge 하지 않고 닫은 PR(state `CLOSED`)을 선행으로 적으면 끝난 선행으로 봅니다. 이번 완료 기준(`deps`·`issue-create`)과 "기존 issue-start 선행 차단 테스트 유지" 밖이라 손대지 않았습니다.
- (low) `/\/pull\/\d+/` 판별은 끝에 고정돼 있지 않습니다. 응답에 `url` 이 없으면 이슈로 간주합니다.
- (low) `dependencyGraph` 의 status 결정에 중첩 삼항이 쓰였습니다.
- (low) 테스트의 가짜 이슈에 `/issues/N` url 이 없어 이슈가 PR 로 오판되지 않는지는 검증하지 않습니다. `create` CLI 의 exit 2 와 메시지는 단위 테스트가 아니라 위 전후 출력으로만 확인했습니다.
