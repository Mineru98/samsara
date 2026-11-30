## 작업 요약

`gh issue view <PR 번호>` 는 실패하지 않고 PR 을 읽어 줍니다. merge 된 PR 은 `MERGED`, merge 없이 닫힌 PR 은 `CLOSED` 로 옵니다. 그래서 `## 선행 이슈` 에 PR 번호를 적으면 두 가지 결함이 생겼습니다.
- 의존 그래프는 PR 을 영원히 open 인 노드로 봤습니다.
- `unblocked`·`issue-start` 는 merge 없이 닫힌 PR 을 끝난 선행으로 봐서, 선행 차단이 잘못 풀렸습니다.

이제 응답 `url` 이 `/pull/N` 으로 끝나면 PR 로 판정합니다(`isPullRequestUrl`). PR 번호는 `missing` 과 구분되는 `notIssue` 로 보고하고, 상태와 무관하게 끝난 선행으로 보지 않습니다. 선행이 끝나야 후행을 시작한다는 strict 정책은 그대로입니다.

## 실제 gh 응답 실측

| 번호 | 종류 | `state` | `url` |
| --- | --- | --- | --- |
| #272 | merge 된 PR | `MERGED` | `…/pull/272` |
| #58 | merge 없이 닫힌 PR | `CLOSED` | `…/pull/58` |
| #281 | 이슈 | `OPEN` | `…/issues/281` |

원본: [after/gh-real-response.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/after/gh-real-response.txt)

## 변경 전후

가짜 `gh` 로 재현했습니다. 응답 형태는 위 실측과 같습니다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-merge deps 2`: #2 의 선행이 MERGED PR #272 | #272 를 `ready` 인 open 노드로 봄, **exit 0** | `"notIssue": [272]`, `ready: []`, **exit 2** |
| `issue-create create --dry-run`: 선행이 #272 | `DEPENDENCY_CHECK=ok`, **exit 0** | `✗ 이슈가 아닌 PR 번호를 선행·후행으로 적었다: #272`, **exit 2** |
| `issue-merge unblocked 10`: #20 의 선행이 #10(닫힌 이슈)과 #58(merge 없이 닫힌 PR) | #58 `done: true`, **`ready: [20]` 로 잘못 풀림** | #58 `done: false`, **`ready: []`** |

원본:
- [before/deps-and-create.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/before/deps-and-create.txt)
- [after/deps-and-create.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/after/deps-and-create.txt)
- [before/unblocked.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/before/unblocked.txt)
- [after/unblocked.txt](https://github.com/Mineru98/samsara/blob/main/.issue/281/evidence/after/unblocked.txt)

`issue-start readyFact` 는 CLI 가 이슈 라벨까지 바꾸므로 전후 실행 대신 회귀 테스트로 확인했습니다. 선행이 merge 없이 닫힌 PR 이든 merge 된 PR 이든 `ready: false` 이고, `선행 #N 은 이슈가 아닌 PR 번호입니다` 라고 알립니다.

## 변경 파일

- `tools/shared/issue-common.mjs`:
  - `isPullRequestUrl` 을 추가했습니다.
  - `isIssueDone` 은 PR url 이면 false 를 돌려줍니다.
  - `dependencyGraph` 노드 status 에 `not-issue` 를, `analyzeDependencies` 결과에 `notIssue` 를 추가했습니다.
- `tools/shared/issue-tracker.mjs`: GitHub `issueLookup` 이 `url` 을 받아 PR 이면 `{ notIssue: true }` 를 돌려줍니다. Jira 는 url 이 `/browse/KEY` 형태라 영향이 없습니다.
- `skills/issue-merge/scripts/issue-merge.mjs`: `deps` 는 `notIssue` 가 있으면 exit 2 로 멈춥니다.
- `skills/issue-create/scripts/issue-create.mjs`: `dependencyCheck` 에 `writtenNotIssue` 를 추가했습니다. `create` 는 이 값이 있으면 등록 전에 exit 2 로 멈춥니다.
- `skills/issue-start/scripts/issue-start.mjs`: `readyFact` 가 PR 번호 선행을 따로 알리고 막습니다.
- 공통 모듈 사본과 capability bundle 3개: 빌드로 다시 생성했습니다.
- 레퍼런스 2곳: exit 2 사유에 PR 번호를 추가했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs`: 263 pass / 0 fail
- `node --test tools/issue-ontology/ontology.test.mjs`: 11 pass / 0 fail. 기존 readyFact 테스트는 그대로입니다(삭제·수정 0줄).
- `node --test scripts/*.test.mjs`: 27 pass / 0 fail
- `sh scripts/check-shared.sh`: 32 copies match. `build-phase-capability-bundle.mjs --check`: 3 copies match
- 회귀 테스트 4건(`deps` 의 PR 번호, unblocked 의 미merge CLOSED PR, `isIssueDone` 의 PR·이슈 url, readyFact 의 CLOSED·MERGED PR)은 수정 전 코드에서 모두 실패하고, 수정 후 통과합니다.
- 코드 리뷰(issue-review), 2회:
  - 1차: critical 0 / high 0 / medium 1 / low 4. medium 은 미merge CLOSED PR 문제로, 이번 범위에서 고쳤습니다.
  - 2차: critical 0 / high 0 / medium 0 / low 1.

## 남은 이슈

- (low) `issue-merge unblocked` 출력은 PR 번호 선행을 `done: false` 로만 보여 줍니다. 열린 이슈 선행과 구분되지 않습니다. 차단 동작은 맞습니다.
- (low) `create` CLI 의 exit 2 와 메시지는 단위 테스트가 아니라 위 전후 출력으로 확인했습니다.
- [#282](https://github.com/Mineru98/samsara/issues/282)(Jira 404 분류)도 `issueLookup` 을 고칩니다. 이 이슈는 GitHub 쪽, #282 는 Jira 쪽이라 겹칠 가능성은 낮지만 통합 때 확인이 필요합니다.
