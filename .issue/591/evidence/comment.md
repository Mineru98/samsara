## 작업 요약

issue-create 「바로 착수」(herdr tab)에서 issue-watch가 돌고 있지 않으면, 빈칸(`--orch <오케스트레이터 이름>`)이 있는 watchdog 시작 명령을 사용자에게 안내하던 것을 없앴습니다. 대신 단건 감시 tab을 직접 띄웁니다.
배치용 watchdog을 그대로 띄우면 릴리즈 전까지 계속 깨우고, 오케스트레이터가 사라지면 배치를 merge와 릴리즈까지 진행하는 교체 세션을 띄웁니다. 그래서 사용자 결정에 따라 `--issues-only` 단건 모드를 새로 만들었습니다.

## 변경 전후

화면 변경이 없는 스크립트·스킬 문서 작업이라 캡처 대신 실행 결과를 텍스트로 남겼습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| `WATCH=none`일 때 issue-create | 빈칸이 있는 시작 명령을 사용자에게 안내 | `watch-tab.sh --issues-only orch-issues <번호>`로 단건 감시 tab 자동 기동 |
| `watch-tab.sh --issues-only` | `알 수 없는 옵션` exit 2 | `STARTED`, 다시 부르면 `EXISTS` (실제 herdr) |
| `watchdog.sh --issues-only` | `알 수 없는 인자` exit 2 | 추적 이슈만 감시, 릴리즈 조회 없음, 교체 세션 없음 |

- before: [before.txt](https://github.com/Mineru98/samsara/blob/main/.issue/591/evidence/before.txt)
- after(실제 herdr 임시 workspace): [after-herdr.txt](https://github.com/Mineru98/samsara/blob/main/.issue/591/evidence/after-herdr.txt)
- after(테스트): [after-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/591/evidence/after-tests.txt)

## 변경 파일

- `skills/issue-watch/scripts/watchdog.sh`: `--issues-only` 모드를 추가했습니다. `--version` 대신 `--issues`가 필요하고, 버전 라벨 목록과 릴리즈를 조회하지 않습니다. 오류 없는 조회 2회 연속으로 추적 이슈가 모두 닫히면 끝나고, 교체 오케스트레이터는 로그만 남기고 띄우지 않습니다.
- `skills/herdr-orch/scripts/watch-tab.sh`: `--issues-only <orch> <이슈>` 형태를 추가했습니다. `watchdog issues` tab을 workspace마다 하나 열고, state-dir은 `.issue/watchdog-issues`입니다. 이미 있으면 `EXISTS`를 내고 호출한 pane 이름을 바꾸지 않습니다. 배치 사용법은 그대로입니다.
- `skills/issue-create/references/next-actions.md`: watch 연동을 「배치 watch 실행 중이면 추가, 아니면 단건 감시 기동」으로 바꾸고, 결과별 처리와 새 `감시` 줄 형식을 적었습니다. 수동 명령 안내는 지웠습니다.
- `skills/issue-create/SKILL.md`, `skills/issue-watch/SKILL.md`: handoff 문장을 고치고 단건 감시 절을 추가했습니다.
- `skills/issue-watch/scripts/watchdog.test.mjs`, `skills/herdr-orch/scripts/watch-tab.test.mjs`: 단건 모드 테스트를 추가했습니다.

## 검증

- `node --test skills/herdr-orch/scripts/watch-tab.test.mjs`: 9건 통과
- `node --test skills/issue-watch/scripts/watchdog.test.mjs`: 31건 통과
- 관련 테스트 8개 파일(cli-usage, skill-size, attribution, check-shared, herdr-orch args·start-tab·herdr-lookup, watchdog-integration): 262건 통과
- `scripts/check-shared.sh`, `build-phase-capability-bundle.mjs --check`: 일치
- 실제 herdr 임시 workspace에서 `STARTED` → `EXISTS`를 확인했습니다. 이어서 `status.txt`의 「단건 감시」 헤더와 `[릴리즈]` 절이 없는 것, 「교체 오케스트레이터를 띄우지 않음」 로그를 확인했습니다. 확인 뒤 임시 workspace만 닫았습니다.
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 7

## 남은 이슈

- (medium) 단건 감시가 마지막 완료 회차에 종료되기 직전에 새 번호가 `issues.txt`에 더해지면, `watch-tab.sh`가 `EXISTS`를 돌려줘도 그 번호는 감시되지 않을 수 있습니다.
- (low) 단건 모드도 정체 판정용 상태 서명에 저장소 전체의 PR·워크트리·대기열이 들어갑니다.
- (low) 없는 번호(MISSING)를 닫힘으로 셉니다. `.issue/watchdog-issues/issues.txt`는 비우지 않고 누적됩니다.
- (low) 오케스트레이터 이름 `orch-issues`가 고정이라 여러 workspace에서 동시에 돌면 이름이 겹칠 수 있습니다. `EXISTS`일 때 번호 추가는 호출자(next-actions)가 맡습니다.
- (low) 조회 실패 시 미완료, 실행 중 번호 추가, tab create 실패 경로에 대한 테스트가 없습니다.
