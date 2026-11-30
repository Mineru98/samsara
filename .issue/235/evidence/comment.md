## 작업 요약

herdr 안에서 `issue-create` 의 "바로 착수" 를 고르면 현재 워크스페이스에 `issue-<번호>` tab 을 열어 `/issue-start` 를 돌리도록 `next-actions.md` 1번을 바꿨습니다. herdr 밖은 기존처럼 같은 세션에서 착수합니다.
`issue-watch` 의 watchdog 은 이제 매 회차 `<state-dir>/issues.txt` 를 다시 읽습니다. 착수한 번호를 여기에 더하면, 버전 라벨이 달라도 실행 중인 watch 가 다음 주기부터 그 이슈를 감시합니다.

## 동작 비교

실제 gh·herdr 로 watchdog 을 2회차 돌리고, 1회차가 끝난 뒤 `issues.txt` 에 #231(라벨 `version:0.4.0`) 을 더했습니다. 상태 폴더는 임시 경로를 썼고, 실제 오케스트레이터를 깨우지 않게 herdr 쓰기 명령은 막았습니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| 2회차 `status.txt` 의 `#231` 등장 | 0회 | **3회** (추적·미해결·착수 가능) |
| 시연 tab `issue-9235` 의 `[에이전트]` 표시 | 미측정 (전에는 tab 기동 절차 없음) | **표시됨** |
| watchdog 테스트 | 5/5 통과 | **6/6 통과** |
| 저장소 전체 테스트 | 미측정 (변경 전 기준선 불필요) | **184/184 통과** |

herdr 실측 결과는 다음과 같습니다.
- `start-tab.sh issue-9235 …` 실행 결과 `issue-9235 wC:t1H wC:p1H working` (exit 0). 이슈 라벨을 건드리지 않도록 프롬프트는 `/issue-start` 대신 "'확인' 한 단어로만 답하라" 를 썼고, tab 은 확인 뒤 닫았습니다.
- 분기 조건은 `HERDR_WORKSPACE_ID=wC` 이면 herdr tab 착수, 변수를 지우면 같은 세션 착수였습니다.
- 시작 실패 화면 감지(`TRUST_PROMPT`·`UPDATE_PROMPT`·`HOOKS_REVIEW`·`NOT_STARTED`)는 `start-tab.sh` 를 그대로 재사용합니다. 문서에는 결과를 보고하고 AskUserQuestion 으로 같은 세션 착수 여부를 묻도록 적었습니다. 실패 화면은 이번에 재현하지 않았습니다.

원본은 `.issue/235/evidence/before/` 와 `.issue/235/evidence/after/` 에 있습니다(`summary.txt`, `status-round2.txt`, `start-tab.txt`, `demo-tab-screen.txt`, `branch-condition.txt`, `watchdog-test.txt`, `repo-checks.txt`).

## 변경 파일

- `skills/issue-watch/scripts/watchdog.sh` — 매 회차 `issues.txt` 를 `--issues` 와 합쳐 추적하고, 섹션 이름을 `[추적 이슈]` 로 바꿈
- `skills/issue-watch/scripts/watchdog.test.mjs` — 실행 중 추가한 이슈와 새 tab 이 다음 회차에 나타나는 테스트 추가
- `skills/issue-watch/SKILL.md` — 추적 목록 파일 설명
- `skills/issue-create/references/next-actions.md` — 1번을 herdr tab 착수(cc·cx 명령, 실패 상태 처리, watch 연동, 보고 형식)와 같은 세션 착수로 나눔
- `skills/issue-create/SKILL.md` — handoff 와 8단계 문구 갱신

## 검증

- `node --test skills/issue-watch/scripts/watchdog.test.mjs` 6/6 통과
- `node --test scripts/*.test.mjs skills/*/scripts/*.test.mjs` 184/184 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- 코드 리뷰(issue-review) critical 0 / high 0 / medium 2 / low 1

## 남은 이슈

- [medium] `issues.txt` 에 없는 번호가 들어가면 매 회차 조회 오류로 남아 배치 완료가 선언되지 않습니다. `--issues` 에 잘못된 번호를 줄 때와 같은 동작입니다.
- [medium] 새 테스트의 `status.txt` 대기와 종료 대기에 제한 시간이 없어, 스크립트가 일찍 죽으면 테스트가 멈출 수 있습니다.
- [low] `issues.txt` 파싱은 `#860` 한 줄만 테스트했습니다. 쉼표·여러 줄·중복·잘못된 줄은 테스트하지 않았습니다.
