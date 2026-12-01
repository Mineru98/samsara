# 20. 통합 상태 조회 필요성 검토

이슈 #223(GIT-31)의 첫 완료 기준인 필요성 검토 결과다. 설계 21.1 은 Unified Status Interface 와 Dependency Visualization 을 P2 로 두고, 27장 Phase 3 Gate 는 실제 사용자 요구와 운영상 필요가 확인될 때만 도입한다고 정한다. 이 문서는 개별 조회 명령만으로 부족했던 실제 사례를 적고 결론을 남긴다.

## 결론

도입한다. 범위는 읽기 전용 조회 명령 `issue-start.mjs overview <n>...` 하나다. 새 저장소, 상주 프로세스, 대시보드, 외부 telemetry 는 만들지 않는다. 명령과 JSON 구조는 `skills/issue-start/references/observe.md` 의 `overview` 절이 정본이다.

근거는 세 가지다.

1. 개별 명령으로 부족해서 같은 통합 뷰를 저장소 밖에서 두 번 따로 만들었다. 아래 사례 1·2 가 그것이다.
2. 두 사본은 GitHub 쪽 상태만 묶는다. Journal·lock·scheduler·review·증거 같은 로컬 정본은 보지 않아서, 막힌 지점이 로컬에 있으면 놓친다.
3. 필요한 계산은 이미 merge 된 모듈에 있다. #217 의 수집 함수, #221 의 `dependencyGraph`·`analyzeDependencies`, #215 의 scheduler 저장소를 읽기만 하면 된다. 추가 코드는 묶는 층뿐이다.

## 실제 사례

| # | 사례 | 무엇을 묶나 | 빠진 것 |
| --- | --- | --- | --- |
| 1 | orch-0400 오케스트레이터의 `~/.issue/orch/samsara-0.4/check.py`(269줄, 로컬 전용). 30초마다 돌며 `status.txt` 에 이슈별 선행 ✓, 상태(BLOCKED·IN_PROGRESS·REVIEW), herdr agent, 열린 PR, 워크트리를 쓴다 | 이슈·선행·PR·CI·herdr·워크트리 | Journal 작업, lock, scheduler HOLD, review·증거 |
| 2 | `/issue-watch` watchdog `skills/issue-watch/scripts/watchdog.sh`(359줄). 같은 묶음을 shell 과 `gh` 로 다시 계산한다 | 이슈·선행 게이트·PR·체크·워크트리·릴리즈 | 사례 1 과 같음 |
| 3 | #217 이후 이 배치에서 한 이슈의 막힌 지점을 보려면 `operations`·`worktrees`·`locks`·`queue`·`agents`·`doctor` 여섯 명령과 `issue-merge deps` 를 따로 돌려 이슈 번호로 손으로 맞춰야 했다 | - | 이슈 단위 결합, 의존 그래프와의 결합 |

사례 1 의 2026-12-01 11:44 `status.txt` 에는 열린 이슈 9개 중 3개가 BLOCKED, 4개가 REVIEW 로 나온다. REVIEW 가 review 결과인지 증거 대기인지, BLOCKED 가 선행 때문인지 scheduler HOLD 때문인지는 이 파일로 가를 수 없다. 두 정보는 각각 `.issue/<n>/evidence/review.json` 과 scheduler 저장소에 있다.

## 범위와 경계

| 요구 | 처리 |
| --- | --- |
| 이슈별 의존·워크트리·agent·진행 작업·review·증거·PR·CI·scheduler | `overview` 의 `issues[]` 한 항목에 모두 싣는다 |
| 텍스트 그래프 또는 mermaid | 사람용 출력은 위상 순서 텍스트 그래프, `--mermaid` 는 mermaid. JSON 에는 둘 다 |
| 흐름 통계 | 묶음 이슈의 Journal 작업 소요·착수 대기, scheduler 이력의 merge 대기와 HOLD 사유 분포 |
| 사람용과 `--json` 분리 | `observe` 의 다른 명령과 같은 규칙 |
| 기존 정본에서 계산 | Journal, lock, scheduler, `git worktree list`, `herdr agent list`, `.issue/<n>/evidence/`, 트래커 이슈 본문, `gh pr list` |
| 승인 근거 아님 | merge·close·cleanup 은 이 출력을 읽지 않는다. 사람용 출력 끝에도 적는다 |

명령 이름은 `status` 가 아니라 `overview` 다. `issue-start.mjs status <n> <상태>` 는 이미 상태 라벨을 바꾸는 쓰기 명령이고 issue-create·issue-end 도 같은 이름을 쓴다. 조회 명령이 같은 이름을 쓰면 인자 하나 차이로 쓰기가 실행된다. 설계 21.4 의 `status`·`dependencies` 조회 목록은 이 한 명령이 맡는다.

watchdog 과 정본을 나눈다. `overview` 는 아무것도 저장하지 않고 호출할 때마다 계산한다. watchdog 의 `.issue/watchdog/` 와 오케스트레이터 `status.txt` 는 그대로 두고, 두 경로가 `overview --json` 을 쓰도록 바꾸는 일은 #257 의 몫이다.

## 비용

| 항목 | 값 | 성격 |
| --- | --- | --- |
| 코드 | `issue-observe.mjs` 에 수집·통계·출력 약 280줄. 공유 모듈 변경은 GitHub `issueLookup` 에 `title` 필드 하나 | 측정 |
| GitHub 호출 | 묶음 이슈마다 `gh issue view` 1회, `gh pr list` 1회. `--offline` 이면 0회 | 측정 |
| 유지 | JSON 구조는 `observe.md` 블록과 `issue-observe.test.mjs` 가 대조한다. 문서와 출력이 어긋나면 테스트가 실패한다 | 측정 |

## 재검토 조건

1. #257 이 watchdog·오케스트레이터를 `overview --json` 으로 옮기지 못하고 두 사본이 계속 따로 자라면, 이 명령의 범위를 다시 본다.
2. 흐름 통계가 Journal 보존 기간(30일, 끝난 작업 200개)보다 긴 구간을 요구하면, 새 저장소 없이 계산할 수 없으므로 별도 이슈로 판단한다.

## 완료 기준과의 대응

| #223 완료 기준 | 처리 |
| --- | --- |
| 필요성 검토 결과가 문서로 남고, 보류 결론이면 구현 없이 종료한다 | 이 문서. 도입 결론 |
| 선행 관계가 있는 이슈 묶음에서 의존 그래프와 이슈별 상태가 함께 출력된다 | `overview` 사람용·mermaid·JSON 출력. `issue-observe.test.mjs` 의 묶음 테스트 |
| 조회 실패한 원격 상태는 unknown 으로 표시된다 | 트래커 실패 이슈는 `tracker: "unknown"`, PR 목록 실패는 `pr.state`·`pr.ci` 가 `unknown`, `sources` 에 출처별 결과 |
| 조회 전후로 저장소·Journal 상태가 변하지 않는다 | 기존 읽기 전용 테스트(Journal·lock·scheduler·index·ref·워크트리 스냅숏)에 `overview` 세 형태를 더했다 |
| `--json` 출력이 문서화된 구조와 일치한다 | `observe.md` 의 `observe:overview` 블록과 실제 출력을 키 단위로 대조한다 |
