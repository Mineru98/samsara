## 작업 요약

진행 상태 라벨을 옮기는 `setTrackerStatus` 가 GitHub 이슈 상태도 함께 맞춥니다. 그래서 `issue-start` 를 실행하면 이슈가 바로 Active 목록에 나옵니다. 스킬별 스크립트 본체는 고치지 않았고, 공용 모듈 한 곳에서 처리합니다.

## 변경 전후 (실제 #623)

| 단계 | 라벨 | 전 (0.4.12) | 후 | Active 목록 |
| --- | --- | --- | --- | --- |
| `fetch` 뒤 | `status:plan` | Backlog | **Todo** | 나옴 |
| `worktree` 뒤 | `status:in-process` | Backlog | **In progress** | 나옴 |
| PR 생성 뒤 | `status:review` | 미측정 | PR 을 만든 뒤 확인 | PR 을 만든 뒤 확인 |

- `fetch --dry-run`, `fetch --no-status`, `worktree --dry-run` 에서는 상태가 그대로였습니다.
- `worktree` 는 이미 만든 워크트리에 다시 들어가는 방식으로 확인했습니다.
- Active 목록은 GitHub 문서의 정의인 `(category:planned OR category:started)` 검색으로 확인했습니다. 같은 검색에 Backlog 일 때의 #623 은 나오지 않았습니다.

## 정한 것

- **쓰기는 REST `PATCH /repos/{owner}/{repo}/issues/{n}` 의 `status`** 를 씁니다. #623 에서 REST 와 GraphQL `setIssueStatus` 모두 동작했습니다. GraphQL 은 상태 목록을 소유자가 User 인지 Organization 인지에 따라 다르게 조회해야 하고, 배치에서 자주 막히는 한도를 이슈 조회와 함께 씁니다.
- **상태 이름은 고정하지 않습니다.** 저장소의 `planning-statuses` 목록에서 category(`planned`, `started`)로 고르고, `started` 가 여럿이면 이름의 review 로 가릅니다.
- **`status:open` 과 `status:close` 에서는 GitHub 상태를 바꾸지 않습니다.** 닫힌 이슈는 쓰기 직전에 다시 읽어 건너뜁니다.
- 상태를 맞추지 못하면 stderr 에 경고만 남고 라벨 전환 결과는 그대로입니다.

## 변경 파일

- `tools/shared/issue-tracker.mjs` 와 생성기로 만든 복사본 4개, capability bundle 3개
- `tools/shared/issue-tracker-planning-status.test.mjs` (새 테스트 9개)
- `docs/configuration.md`, `README.md`, `issue-create` 의 `label-audit.md`, `issue-start` 의 `operations.md`

## 검증

- 전체 회귀: 3,169개 중 통과 3,167, 실패 0, 건너뜀 2
- `release-check.sh` 는 `platform-table` 1건으로 실패합니다. 테스트 파일이 하나 늘어 `docs/platforms.md` 의 개수(100)와 달라진 것으로, 릴리즈 PR 에서 갱신합니다.
- 코드 리뷰: critical 0 / high 0 / medium 0 / low 0
- 닫힌 이슈, 권한 없음, 상태 기능 없음, 빈 상태 목록은 가짜 `gh` 테스트로 확인했습니다. 실제 닫힌 이슈로는 시험하지 않았습니다.
- 원본은 `.issue/623/evidence/` 에 있습니다: `before/status.txt`, `after/stages.txt`, `after/api-probe.txt`, `after/tests.txt`, `after/release-check.txt`

## 남은 이슈

- PR 생성 뒤 In review 는 `issue-end` 에서, `issue-merge close` 뒤 Done 은 merge 때 확인합니다.
- In review 인 이슈에서 PR 의 Development 연결을 떼면 GitHub 가 In progress 로 되돌린다고 문서에 적혀 있습니다. 두 상태 모두 Active 이고 이슈를 닫으면 Done 이 됩니다.
