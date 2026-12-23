## 작업 요약

`WORKTREE=` 착수는 워크트리 workspace 의 빈 탭 1번을 재사용합니다. 작업이 끝나면 마지막 탭은 닫지 않고 에이전트만 종료해 빈 셸로 남깁니다. merge·감시 탭과 `WORKTREE=` 없는 착수는 그대로입니다.

## 변경 전후 (실제 herdr 0.9.5, 임시 저장소)

| 시점 | 전 (`1dd36ab5`) | 후 (`4abe50f7`) |
| --- | --- | --- |
| 착수 전 | 탭 1개 (빈 셸) | 탭 1개 (옛 `Update available` 문구와 이어쓰기 프롬프트 `echo DANGER \` 를 남김) |
| 착수 후 | 탭 2개: 1번 빈 셸, 2번 에이전트 | 탭 1개: 1번에 에이전트 |
| 종료 후 | `closed` — 에이전트 탭을 닫음 | `kept` — 탭 1번이 빈 셸로 남고 workspace 유지 |
| 재착수 | 캡처하지 않음 | 새 탭 없이 같은 탭 |
| workspace 를 새로 여는 착수 | 캡처하지 않음 | 탭 1개, `end-tab.sh --close` 로 `kept` |

원본: [before](https://github.com/Mineru98/samsara/blob/main/.issue/613/evidence/before/herdr.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/613/evidence/after/herdr.txt). 에이전트는 `cc --model=haiku` 로 띄웠습니다.

## 동작 조건

- 재사용: 연결 워크트리 workspace 의 pane 이 1개이고, 에이전트가 없고, 셸이 워크트리에서 다른 명령 없이 쉬고 있을 때만 합니다. 어긋나거나 조회에 실패하면 새 탭을 만듭니다.
- 남은 입력: 띄운 지 30초가 지난 셸에만 `ctrl+c` 를 보냅니다. 그보다 어린 셸은 rc 를 읽는 중일 수 있어 키를 보내지 않습니다.
- 종료: `ctrl+c` 를 최대 4번 보내고, 에이전트가 없고 셸만 남은 것을 확인해야 성공으로 봅니다. `handle.sh` 는 실패하면 `NEEDS` 로 알립니다.
- `end-tab.sh --close` 를 추가했습니다. 착수에 실패한 탭을 workspace 를 닫지 않고 정리합니다.

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.sh`, `end-tab.sh`, `handle.sh`, `pane-state.py`(신규)
- `skills/herdr-orch/scripts/start-tab.test.mjs`, `end-tab.test.mjs`(신규), `args.test.mjs`
- `skills/herdr-orch/SKILL.md`, `references/tab-launch.md`, `references/codex.md`, `skills/issue-create/references/next-actions.md`, `README.md`
- `skills/issue-start/scripts/issue-observe.mjs`, `references/observe.md` 의 복구 안내와 capability bundle 3개(다시 생성)

## 검증

- 최종 코드: `skills/herdr-orch/scripts/*.test.mjs`, `scripts/skill-size.test.mjs`, `scripts/cli-usage.test.mjs` 합계 375건 통과, 실패 0.
- 전체 `release-check` 는 첫 구현 상태에서 한 번 실행했습니다. 3,151건 중 3,148 통과, 1 실패, 2 skip 이었습니다. 실패한 `skill-size` 는 고쳤고, `verify-distribution` 은 pass 12, fail 0, not-run 2 였습니다. 그 뒤 수정은 위 375건과 `build-phase-capability-bundle --check` 로 확인했고 전체는 다시 돌리지 않았습니다.
- 코드 리뷰(`issue-review`): 최종 critical 0, high 0, medium 0, low 2. 앞선 회차에서 나온 high 1건(`ctrl+c` 가 rc 로딩을 끊음)과 medium 3건은 고쳤습니다.

## 남은 이슈

- `release-check` 의 `platform-table` 이 실패합니다. 코드 트리 불일치는 기준 `main` 에도 있었고, 테스트 파일 수(99 → 100)는 새 테스트 때문입니다. 릴리즈 전에 다시 측정해야 합니다.
- (low) 종료 확인 실패 메시지가 `--close` 재실행을 안내하지만, 에이전트가 이미 사라진 경우에는 `agent 를 찾지 못했다` 로 끝날 수 있습니다.
- (low) `start-tab.sh` 헤더의 exit 1 원인 목록에 탭 이름 변경 실패와 입력 줄 비우기 실패가 빠졌습니다.
- `read` 같은 셸 내장 명령이 입력을 기다리는 탭은 유휴 셸과 구분하지 못합니다.
- rc 파일 로딩이 30초를 넘는 환경에서는 `ctrl+c` 가 로딩을 끊을 수 있습니다.
- Codex(`cx`) 종료는 이번 변경으로 실제 확인하지 않았습니다. 착수 전 조사에서 `ctrl+c` 1번에 종료하는 것을 한 번 관측했을 뿐입니다.
- 실제 herdr 확인은 Linux 에서만 했습니다.
