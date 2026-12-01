## 작업 요약

필요성을 먼저 검토했고 결론은 도입입니다. orch-0400 오케스트레이터의 `check.py`(269줄)와 `/issue-watch` 의 `watchdog.sh`(359줄)가 같은 통합 뷰를 저장소 밖에서 따로 계산하고 있었습니다. 둘 다 Journal·lock·scheduler·review·증거는 보지 않습니다. 검토 결과는 `docs/architecture/0.4.0/20-unified-status-necessity.md` 에 남겼습니다.
읽기 전용 명령 `issue-start.mjs overview <n>... [--mermaid] [--offline] [--json]` 를 추가했습니다. 기준 이슈에서 `## 선행 이슈` 를 따라 닿는 묶음 전체를 의존 그래프와 함께 보여 줍니다. 이슈마다 워크트리, agent, 끝나지 않은 작업, review·증거, PR·CI, scheduler 상태가 붙고, Journal·scheduler 이력에서 계산한 흐름 통계도 나옵니다.
이름은 `status` 가 아닙니다. `issue-start.mjs status <n> <상태>` 가 이미 라벨을 바꾸는 쓰기 명령이어서, 같은 이름을 쓰면 인자 하나 차이로 쓰기가 실행됩니다.

## 변경 전후 (재현)

실제 저장소에서 `#223` 묶음(선행 #217, #221)으로 실행했습니다.

| 시나리오 | 전 (`157767d`) | 후 (`c0f26e0`) |
| --- | --- | --- |
| 묶음의 진행·막힌 지점 보기 | 통합 명령 없음. `status 223 --json` 은 라벨 쓰기 명령으로 해석돼 `✗ 상태 전환 실패: 모르는 상태: --json`, exit 2 | `overview 223` exit 0. 그래프 `#217✓ done`, `#221✓ done`, `#223● 착수 가능  선행 #217✓ #221✓` |
| 이슈별 상태 | 명령 여섯 개와 `issue-merge deps` 를 따로 돌려 번호로 맞춰야 함 | #223 한 항목에 워크트리 `feat/223-unified-status clean`, agent `issue-223 working`, review `reviewed blocking 0`, 증거 before 2·after 2. #217·#221 에는 병합 PR `#329`·`#283` |
| mermaid | 없음 | `--mermaid` 가 `flowchart LR` 블록을 내고 `i217 --> i223`, `i221 --> i223` 간선을 그림 |
| 흐름 통계 | 없음 | 작업 종류별 건수·소요·착수 대기, merge 대기와 HOLD 사유 분포 |
| 조회 전후 상태 | - | `<git-common-dir>/samsara` 파일 130개, index, ref 60개 비교 결과 변경 없음 |

원본 파일: [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/223/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/223/evidence/after/repro.txt)

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| 필요성 검토 결과가 문서로 남고, 보류 결론이면 구현 없이 종료한다 | `20-unified-status-necessity.md`. 실제 사례 3건, 비용, 재검토 조건을 적었습니다. 결론은 도입입니다 |
| 선행 관계가 있는 이슈 묶음에서 의존 그래프와 이슈별 상태가 함께 출력된다 | 위 재현. 테스트 묶음은 끝난 선행, 조회 실패, 순환(#20↔#21), 없는 번호, PR 번호를 모두 넣고 그래프·막힘·이슈별 상태를 함께 확인합니다 |
| 조회 실패한 원격 상태는 unknown 으로 표시된다 | 트래커를 못 읽은 이슈는 `tracker: "unknown"`, PR 목록 실패는 `pr.state`·`pr.ci` 가 `unknown` 이고 출처별 결과는 `sources` 에 남습니다. PR 200개 상한이 찼는데 그 이슈의 PR 이 없을 때도 `unknown` 입니다. `--offline` 은 gh 를 부르지 않고 `skipped` 로 표시합니다 |
| 조회 전후로 저장소·Journal 상태가 변하지 않는다 | 기존 읽기 전용 테스트(Journal·lock·scheduler·`~/.issue`·index 내용과 mtime, `status --ignored`, worktree, ref)에 `overview` 사람용·`--mermaid`·`--offline`·`--json` 을 더했습니다. 실제 저장소 비교 결과도 변경 없음입니다 |
| `--json` 출력이 문서화된 구조와 일치한다 | `references/observe.md` 의 `observe:overview` 블록을 테스트가 읽어 키·타입을 대조하고, 문서의 모든 배열이 원소로 한 번 이상 대조됐는지 확인합니다 |

## 설계 결정

- 새 계산을 만들지 않았습니다. #217 의 수집 함수, #221 의 `dependencyGraph`·`analyzeDependencies`, #215 scheduler 저장소를 읽기만 합니다. 공유 모듈 변경은 GitHub `issueLookup` 에 `title` 필드 하나이고, 사본은 `build-shared-modules.mjs` 로 만들었습니다.
- GitHub 호출은 묶음 이슈마다 `gh issue view` 1회와 `gh pr list` 1회입니다. PR 조회는 트래커와 같은 `provider.github.repo` 를 따릅니다.
- review·증거는 그 이슈 워크트리의 `.issue/<n>/evidence/` 를 먼저 보고, 없으면 증거가 미러된 주 체크아웃을 봅니다.
- 흐름 통계에서 merge 대기는 scheduler 이력으로 계산합니다. 이력이 항목마다 최근 20개만 남아서 하한값이고, 문서에 그렇게 적었습니다.
- watchdog·오케스트레이터의 상태 파일은 건드리지 않았습니다. 두 경로를 `overview --json` 으로 옮기는 일은 #257 의 몫입니다. 결과는 표시용이고 merge·close·cleanup 은 이 출력을 읽지 않습니다.
- 리뷰에서 나온 결함을 이 이슈에서 고쳤습니다. scheduler 파일에 `null` 항목이나 배열이 아닌 `history` 가 있으면 `queue`·`doctor`·`overview` 가 TypeError 로 끝났습니다. 이제 읽을 수 있는 항목은 보여 주고 그 파일은 `SCHEDULER_CORRUPT` 로 알립니다.

## 변경 파일

- `skills/issue-start/scripts/issue-observe.mjs`: `overview` 수집·흐름 통계·mermaid·사람용 출력, scheduler 손상 항목 처리
- `skills/issue-start/scripts/issue-observe.test.mjs`: overview 테스트 4건, 읽기 전용·구조 대조 테스트에 overview 추가, 가짜 gh 의 `issue view`·`pr list` 응답
- `skills/issue-start/references/observe.md`: `overview` 절, `observe:overview` JSON 구조, `SCHEDULER_CORRUPT` 설명
- `skills/issue-start/scripts/issue-start.mjs`, `skills/issue-start/SKILL.md`: 사용법 안내
- `tools/shared/issue-tracker.mjs`: `issueLookup` 에 `title` (사본 4개는 빌드 생성)
- `docs/architecture/0.4.0/20-unified-status-necessity.md`, `README.md`: 필요성 검토
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 빌드 재생성

## 검증

- 저장소 전체 `git ls-files '*.test.mjs'` 822건 중 812건 통과, 10건 skip, 실패 0건입니다. 착수 전 기준선은 818건 중 808건 통과, 10건 skip, 실패 0건이었습니다. [after/full-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/223/evidence/after/full-tests.txt), [before/baseline-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/223/evidence/before/baseline-tests.txt). 마지막 커밋 `c0f26e0` 은 `observe.md` 표 한 줄만 바꿔서 `issue-observe.test.mjs` 만 다시 돌렸고 17건 모두 통과했습니다.
- 새 테스트가 결함을 잡는지 수정 전 코드로 돌려 확인했습니다. PR `unknown` 처리를 일부러 깨면 해당 테스트가 실패하고, 손상된 scheduler·review 테스트는 수정 전 코드에서 실패합니다.
- `build-shared-modules.mjs --check` 17개 원본·63개 사본 일치, `build-phase-capability-bundle.mjs --check` 일치.
- 구현과 분리된 코드 리뷰를 세 번 돌렸습니다. critical·high 는 매번 0건이었습니다. 1·2회차의 medium 각 1건(손상된 scheduler 이력으로 overview 가 죽음)과 low 지적 4건은 고치고 테스트를 붙였습니다. 최종 기록은 `c0f26e0` 기준 low 4건입니다.

## 남은 이슈

최종 리뷰의 low 4건은 동작을 깨지 않아 남깁니다.
- 일부 항목만 손상된 scheduler 파일도 `queue` 사람용 출력과 doctor 문장이 "읽지 못한 파일" 로 적습니다. JSON 에서는 같은 파일이 `queues` 와 `unreadable` 에 함께 나옵니다.
- `provider.github.repo` 설정 시 `gh pr list` 에 `--repo` 가 붙는지 확인하는 테스트가 없습니다.
- 손상된 scheduler 파일에서 `queue` 가 정상 항목을 남기는지는 overview·doctor 로만 확인하고 `queue` JSON 으로 직접 단언하지 않습니다.
- 저장소 설정에 `provider.github`·`jira` 가 있으면 무시 경고가 stderr 에 두 번 나옵니다(트래커와 PR 조회가 설정을 따로 읽음).
