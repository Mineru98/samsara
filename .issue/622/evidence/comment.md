## 작업 요약

`issue-start.mjs progress` 명령을 추가했습니다. 버전이나 이슈 번호 목록을 주면 첫 줄에 완료 수와 백분율을, 그 아래에 이슈별 단계·PR·담당 tab·막힌 이유·필요한 행동을 표 한 장으로 보여 줍니다. `herdr-orch` 는 tab 이 끝나거나 막힐 때 이 첫 줄을 알립니다.

```text
v0.4.13 완료 0/8 (0%) · 남음 8 · 답 필요 0 · 막힘 3
```

## 변경 전후

| 항목 | 전 | 후 |
| --- | --- | --- |
| 버전으로 조회 | 명령 없음 (exit 2) | `progress --version 0.4.13` |
| 완료율 | 없음 | 닫힌 이슈 수 / 전체 수와 백분율 |
| 막힌 이슈 | 이유만 일부 표시 | 이유와 필요한 행동 |
| 조회 실패 | 명령마다 다름 | `확인 못 함`, 백분율은 내지 않음 |

화면이 아닌 CLI 변경이라 캡처 대신 원본 출력을 남깁니다.

- [변경 전 출력](https://github.com/Mineru98/samsara/blob/main/.issue/622/evidence/before/progress.txt)
- [변경 후 출력](https://github.com/Mineru98/samsara/blob/main/.issue/622/evidence/after/progress.txt), [JSON 출력](https://github.com/Mineru98/samsara/blob/main/.issue/622/evidence/after/progress.json)
- [GitHub 닫힌 이슈 수 대조](https://github.com/Mineru98/samsara/blob/main/.issue/622/evidence/after/closed-count.txt)

## 완료 기준

| 기준 | 확인 |
| --- | --- |
| 버전이나 번호 목록으로 조회 | 둘 다 실제 저장소에서 실행. 함께 주면 합칩니다 |
| 완료율이 닫힌 이슈 수와 일치 | 0.4.10~0.4.13 네 버전 모두 `gh issue list` 와 일치. 실제 값은 0% 와 100% 뿐이라 중간 비율(2/8, 29/50)은 테스트로 확인 |
| 막힌 이슈에 이유와 행동 | 선행 이슈는 실제 배치에서, CI 실패·초안·닫힌 PR·통합 검증 실패·선행 순환은 테스트로 확인 |
| 조회 실패는 `확인 못 함` | 없는 번호와 PR 번호는 실제 실행, 네트워크·herdr·PR 목록 실패는 테스트로 확인 |
| 표와 JSON | 둘 다 제공. JSON 구조는 `references/observe.md` 와 테스트로 대조 |
| 이슈·PR·파일을 바꾸지 않음 | 읽기 명령만 부르는지와 파일이 그대로인지 테스트로 확인. 실제 조회 전후 이슈·PR·작업 트리도 그대로 |

## 변경 파일

- `skills/issue-start/scripts/issue-progress.mjs` — 새 명령의 판정·표·CLI
- `skills/issue-start/scripts/issue-start.mjs`, `issue-observe.mjs` — 명령 연결, 수집 함수 재사용
- `tools/shared/issue-tracker.mjs` — `issueList` 에 `label` 조건 추가. 기존 호출의 동작은 같습니다
- `skills/herdr-orch/SKILL.md`, `references/tab-launch.md` — 첫 줄 보고 규칙
- `skills/issue-start/references/observe.md`, `operations.md`, `docs/operations.md` — 사용법과 JSON 구조

## 검증

- 전체 검사(`release-check.sh`)는 통합 검증 실패 안내를 고치기 전 커밋 `69fdf7fe` 에서 돌렸습니다. 테스트 3,173개 중 실패 0, 건너뜀 2입니다. 최종 결과는 exit 1 이며, 원인은 릴리즈 PR 에서 갱신할 `docs/platforms.md` 표가 낡은 것 하나입니다.
- 최종 커밋 `e2cbdf03` 에서는 관련 테스트 69개와 공유 모듈·capability bundle 일치 검사가 통과했습니다. 전체 검사는 merge 단계에서 다시 돌립니다.
- 독립 코드 리뷰: 최종 커밋 기준 critical 0, high 0, medium 0, low 2
- [검사 결과](https://github.com/Mineru98/samsara/blob/main/.issue/622/evidence/after/tests.txt)

## 남은 이슈

- low: PR 목록을 읽지 못하면 지난 PR 의 통합 검증 실패를 현재 실패로 안내할 수 있습니다. 이때 PR 칸은 `확인 못 함` 으로 나오고, `close` 가 승인과 회차를 다시 확인하므로 이슈가 잘못 닫히지는 않습니다.
- low: 같은 PR 에 merge 기록이 여러 개일 때 가장 이른 것을 기준으로 삼는 규칙을 확인하는 테스트가 없습니다.
- low: Jira 서버가 한 번에 500개보다 적게 돌려주면 `--version` 의 전체 수가 적게 나올 수 있습니다. Jira 서버로 확인하지 못했고 GitHub 에는 해당하지 않습니다.
- low: merge 보류, 일반 merge 중단, 상위·하위 이슈 때문에 막힌 경우를 확인하는 테스트가 없습니다.
- 저장소 하나만 지원합니다. 여러 저장소에 걸친 배치는 저장소마다 따로 실행합니다.
