## 작업 요약

herdr-orch·issue-create 가 이슈를 착수할 때 워크트리를 먼저 만들고, `issue-<N>` 탭을 그 워크트리 workspace 에 워크트리를 cwd 로 열게 바꿨습니다(사용자 결정: "워크트리 먼저 생성").
탭 안의 `/issue-start` 는 5단계에서 그 워크트리를 그대로 재사용합니다. watchdog 은 워크트리 workspace 로 옮겨 간 이슈 agent 도 `[에이전트]` 에 셉니다.

## 변경 전후

화면 변경이 없는 CLI 작업이라 캡처 대신 명령 출력 원문을 남겼습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| 탭 위치 | `tab create --workspace wORCH --cwd <main-repo>` (`WORKTREE` 무시) | `worktree open --no-focus` → `tab create --workspace wWT --cwd <워크트리>` |
| 워크트리 안에서 `worktree 590 --slug other-slug` | 새 브랜치 `feat/590-other-slug`, 중첩 경로 `samsara-issue-590-issue-590` 계획 | 새로 만들지 않고 현재 워크트리(`feat/590-herdr-tab-worktree-workspace`) 재사용 |
| workspace 열기 실패 | - | 탭을 만들지 않고 exit 1, 원인 보고 |
| 탭 생성 실패 | 만든 탭만 닫음 | 이번에 연 workspace 는 닫고, 이미 열려 있던 workspace 는 id 와 `herdr workspace close <id>` 를 알림 |

원문: [before/start-tab.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/before/start-tab.txt) · [after/start-tab.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/after/start-tab.txt) · [before/worktree-reentry.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/before/worktree-reentry.txt) · [after/worktree-reentry.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/after/worktree-reentry.txt)

### 실제 herdr 실측 (0.9.5, 임시 저장소)

[after/live-herdr.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/after/live-herdr.txt)

- 탭은 워크트리 workspace 에 생기고 오케스트레이터 workspace 에는 생기지 않았습니다.
- 탭 pane 의 `pwd` 는 워크트리 경로였습니다.
- 포커스된 workspace 는 전후가 같았습니다(`--no-focus`).
- 이슈 탭을 닫아도 workspace 는 남았습니다. herdr 가 열 때 만든 셸 탭이 남기 때문입니다. herdr 0.9.5 는 마지막 탭을 닫으면 workspace 도 닫습니다. 자동 닫기는 넣지 않았습니다.
- 실측용 workspace 는 직접 닫았습니다.

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.sh`: `WORKTREE=` 를 받으면 워크트리 workspace 를 열고 그 안에 cwd=워크트리로 탭을 만듭니다. 실패 경로에서는 정리하고 원인을 보고합니다.
- `skills/issue-start/scripts/issue-start.mjs`: 이 이슈의 링크된 워크트리 안에서 `worktree <N>` 를 부르면 그 워크트리를 재사용합니다.
- `skills/issue-watch/scripts/watchdog.sh`: 다른 workspace 에서 이 저장소의 워크트리를 cwd 로 도는 agent 도 `[에이전트]` 에 포함합니다.
- 착수 절차 문서: `herdr-orch/SKILL.md`, `references/tab-launch.md`, `references/codex.md`, `issue-create/references/next-actions.md`, `issue-start/references/worktree.md`, `issue-watch/SKILL.md`
- 테스트: `start-tab.test.mjs`, `args.test.mjs`, `issue-start-worktree.test.mjs`, `watchdog.test.mjs`
- 계약 번들 3개(`contracts/issue-phase-capability-bundle-v1.json`): 스크립트·문서 변경에 맞춰 다시 만들었습니다(사용자 승인).

## 검증

- `node --test skills/herdr-orch/scripts/*.test.mjs skills/issue-watch/scripts/*.test.mjs skills/issue-start/scripts/issue-start-worktree.test.mjs skills/issue-start/scripts/issue-start.test.mjs`: 449개 통과, 실패 0 ([after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/590/evidence/after/tests.txt))
- 새 watchdog 테스트는 수정 전 코드에서 실패하고 수정 후 통과하는 것을 확인했습니다.
- `node scripts/build-phase-capability-bundle.mjs --check`: 158/158 일치
- `sh scripts/release-check.sh`: 회귀 테스트 3041개 중 번들 검사 2개만 실패했고, 번들을 다시 만든 뒤 통과했습니다. `platform-table --check` 실패는 메인 체크아웃에서도 같은 기존 문제입니다. `docs/platforms.md` 의 측정 기준 트리가 낡았기 때문입니다.
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 3. 중간에 받은 medium 지적(탭 생성 실패 시 남은 workspace 안내가 틀림)은 수정했습니다.

## 남은 이슈

- (medium) watchdog 이 이 저장소의 모든 링크된 워크트리 agent 를 셉니다. 배치와 무관한 워크트리의 idle/blocked agent 도 "하위 에이전트 확인 필요" 깨우기와 진척 서명에 들어갈 수 있습니다. 배치 이슈 번호로 거르는 개선은 후속으로 남깁니다.
- (low) `start-tab.sh` 는 `already_open` 이 정확히 `false` 일 때만 이번에 연 workspace 로 봅니다. 응답 형식이 바뀌면 남겨 두고 안내만 합니다.
- (low) 탭 생성 뒤 `pane rename`·`pane run` 이 실패하면 `set -e` 로 메시지 없이 끝납니다(기존 동작).
- (low) watchdog `[에이전트] workspace <id>` 제목이 다른 workspace 의 agent 를 구분하지 않습니다.
- `docs/platforms.md` 재측정(`platform-table`)은 릴리즈 때 합니다.
