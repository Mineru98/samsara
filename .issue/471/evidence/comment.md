## 작업 요약

착수 게이트를 `tools/shared/issue-relations.mjs` 하나로 만들었습니다. 본문 `## 선행 이슈` ∪ GitHub Blocked by, 열린 sub-issue, 조상 이슈를 실시간으로 판정하고, `issue-start.mjs gate <n>`·`fetch`·`worktree` 가 같은 판정으로 멈춥니다(조회 실패는 통과가 아니라 `UNVERIFIED`).
`issue-merge deps`·`unblocked`·scheduler, `overview`, watchdog 도 같은 관계 사실을 읽어 "착수 가능" 이 gate 와 어긋나지 않습니다. ADR-020 이 ADR-012 를 대체합니다.

## 변경 전후 (실제 GitHub 이슈)

임시 이슈 #475 를 만들고 본문 선행은 "없음", GitHub Relationships 로만 #474 에 Blocked by 를 걸었습니다. 증거 수집 뒤 두 임시 이슈는 닫았습니다.

| 명령 | 전 (f60530ba) | 후 (1189d104) |
| --- | --- | --- |
| `gate 475` (#474 열림) | 명령 없음 (exit 2, 알 수 없는 명령) | `GATE=blocked` `GATE_REASONS=BLOCKED_BY` (exit 2) |
| `fetch 475 --dry-run` | **통과** (exit 0) | `BLOCKED_BY: 끝나지 않은 선행: #474` (exit 2) |
| `worktree 475 --dry-run` | **통과** (exit 0) | 착수 게이트가 막혀 만들지 않음 (exit 2) |
| `gate 475` (#474 닫은 뒤) | — | `GATE=ready` (exit 0), worktree dry-run 통과 |

원본: [before/gate.txt](https://github.com/Mineru98/samsara/blob/main/.issue/471/evidence/before/gate.txt) · [after/gate.txt](https://github.com/Mineru98/samsara/blob/main/.issue/471/evidence/after/gate.txt) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/471/evidence/after/tests.txt)

판정 사유: `BLOCKED_BY`, `HAS_OPEN_SUB_ISSUES`, `PARENT_BLOCKED`(조상의 하위 이슈끼리 건 의존은 상속하지 않음), `PARENT_CLOSED`, `ISSUE_CLOSED`, `UNVERIFIED`. `--allow-pending-predecessors` 는 닫힘을 뺀 사유를 넘기고 `<git-common-dir>/samsara/gates/<n>.json` 의 `bypassed` 에 남깁니다.

## 변경 파일

- `tools/shared/issue-relations.mjs` (신규) — 게이트 판정·조상 순회·gate 기록
- `tools/shared/issue-tracker.mjs` — 관계를 이슈 조회와 따로 읽는 `issueRelations`(gh 2.94.0 미만은 `UNVERIFIED`, GHES 필드 없음은 본문만+경고, Jira 는 그대로)
- `tools/shared/issue-common.mjs` — `dependencyGraph`·`analyzeDependencies`·`unblockedSuccessors` 가 Blocked by·게이트 사유를 반영
- `skills/issue-start/scripts/issue-start.mjs` — `gate` 명령, `fetch`·`worktree` 실시간 판정(조회 실패 통과·저장 본문 재사용 제거)
- `skills/issue-merge/scripts/issue-merge.mjs`·`issue-merge-scheduler.mjs`, `skills/issue-start/scripts/issue-observe.mjs`, `skills/issue-watch/scripts/watchdog.sh` — Blocked by 합산
- `hooks/check-cli.mjs` — gh 최소 2.94.0
- 문서: `docs/architecture/0.4.0/adr/ADR-020-relationship-start-gate.md`(신규), ADR-012 상태, README·`docs/security.md`·`docs/installation.md`, issue-start·issue-merge·issue-watch 문서
- 생성 사본(`skills/*/scripts/`)·capability 번들, 테스트

## 검증

- 전체 테스트 1521건: pass 1519 · fail 0 · skipped 2
- `tools/shared/issue-relations.test.mjs` 14건: 사유 5종·`ISSUE_CLOSED`·ready, 하위 이슈끼리 의존의 교착 방지, 우회 기록, GHES·Jira
- 선행·관계 조회 실패 시 `fetch` exit 2, `fetch` 뒤에 건 Blocked by 를 `worktree` 가 잡음(`issue-start-worktree.test.mjs` #471)
- Blocked by 에만 있는 의존을 `issue-merge deps`·`overview`·watchdog 이 대기로 보고(`issue-deps.test.mjs`·`issue-observe.test.mjs`·`watchdog-integration.test.mjs` #471)
- `build-shared-modules --check`, `build-phase-capability-bundle --check`, `verify-distribution` 통과(pass 12 · fail 0 · not-run 2: 실제 마켓플레이스 설치·타 플랫폼)
- 코드 리뷰(issue-review) 2회: 1차 high 1·medium 3 을 고친 뒤 2차 critical 0 · high 0 · medium 0 · low 9

## 남은 이슈

리뷰 low 9건(막지 않음):
- `deps --facts` 에 `relations: {}`·`{relations: null}` 처럼 비정상 모양을 넣으면 TypeError 로 끝난다(watchdog 은 이런 모양을 만들지 않음).
- GHES 의 "본문만 판정" 경고가 `gate` 에만 보이고 deps·overview·watchdog 에는 안 보인다. watchdog GHES 테스트 없음.
- 자기 sub-issue 목록이 잘린 이슈는 그래프에서 unknown 이 되어 scheduler 가 merge 를 보류한다.
- watchdog facts 보충 8회가 GitHub 최대 중첩(8단)을 끝까지 못 채울 수 있고, 남으면 원인 없이 UNVERIFIED 로만 보인다.
- 다른 저장소 blocker 는 하위 이슈 여부를 보지 않아 저장소를 넘는 sub-issue 의존은 교착될 수 있다.
- 조상의 sub-issue 목록이 잘리면 그 자손 전체가 UNVERIFIED 가 된다.
- `watchdog-integration.test.mjs` 의 ready 단언 하나가 빈 목록에서도 통과한다.
- 테스트의 `gateGhPath`·빈 관계 JSON 이 여러 파일에 중복, `unblockedSuccessors` 의 같은 저장소 판정이 `repoOf` 와 따로 있다.
