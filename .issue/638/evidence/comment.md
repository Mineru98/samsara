## 작업 요약

`end-tab.sh` 가 워크트리 workspace 의 마지막 tab 을 남기던 분기를 없앴습니다. 이제 tab 을 닫고, 마지막 tab 이면 herdr 가 workspace 도 함께 닫습니다. git 워크트리·브랜치·파일은 그대로 남습니다.

## 전후 비교

실제 herdr 0.9.5, 임시 저장소의 연결 워크트리와 임시 agent 로 확인했습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| 마지막 tab 에서 `end-tab.sh` | `kept <tab_id>`, 빈 workspace 남음 | `closed <tab_id>`, `workspace get` 이 `workspace_not_found` |
| git 워크트리·브랜치·untracked 파일 | 남음 | 남음 |
| 같은 `WORKTREE` 재착수 | 남은 빈 tab 재사용 | workspace 가 다시 열리고 tab 1개에서 agent 실행 |
| `working` agent 에 `--close` (워크트리 마지막 tab) | 거부 | 거부 (exit 1) |
| tab 2개인 워크트리 workspace | 그 tab 만 닫음 | 그 tab 만 닫음 |
| 메인 체크아웃 workspace 의 tab | 그 tab 을 닫음 | 그 tab 을 닫음 |

원문: [전](https://github.com/Mineru98/samsara/blob/main/.issue/638/evidence/before/e2e.txt) · [후](https://github.com/Mineru98/samsara/blob/main/.issue/638/evidence/after/e2e.txt)

## 바뀐 동작

- 지금까지 바로 닫던 tab(merge tab, tab 이 여러 개인 workspace)도 `working` 이면 닫지 않고, `--close` 가 없으면 `blocked`·`unknown` 도 닫지 않습니다. 이전 코드는 이 tab 들의 상태를 보지 않았습니다.
- 멈춘 채 `working` 인 tab 은 `--close` 로도 닫히지 않습니다. 강제로 닫아야 하면 `herdr tab close <tab_id>` 를 직접 씁니다.

## 변경 파일

- `skills/herdr-orch/scripts/end-tab.sh` — keep 분기 삭제, 상태 확인을 모든 닫기 앞으로
- `skills/herdr-orch/scripts/pane-state.py` — 쓰는 곳이 없어진 `free` 판정 삭제
- `skills/herdr-orch/scripts/end-tab.test.mjs`
- `skills/herdr-orch/SKILL.md` 4절, `references/tab-launch.md`, `references/codex.md`
- `handle.sh`·`start-finish.sh`·`start-tab.sh`·`merge-ops.md` 는 `kept` 출력이나 tab 유지 동작에 기대지 않아 고치지 않았습니다.

## 검증

- `herdr-orch` 테스트와 SKILL 크기 테스트 389개 통과
- 새 테스트를 수정 전 `end-tab.sh` 에 돌리면 16개 중 10개 실패
- merge 뒤 정리: 연결 workspace 가 없는 워크트리에서 `herdrWorktreeBusy`·`closeHerdrWorkspace` 가 둘 다 `null` (실제 herdr), 관련 테스트 41개 통과
- 코드 리뷰: critical 0 / high 0 / medium 0 / low 2 (재리뷰 기준)
- 전체 검사: `release-check` 테스트 3427개 중 실패 0, skip 2(pwsh 없음). `platform-table` 1건 실패(`docs/platforms.md` 의 코드 트리 값이 낡음)는 릴리즈 PR 에서 갱신합니다

## 남은 이슈

- low: 닫기 직전 `herdr agent get` 이 실패하면 상태를 `unknown` 으로 보고 `--close` 일 때는 닫습니다. 이전 마지막 tab 분기와 같은 처리라 그대로 두었습니다.
- low: `SKILL.md` 1절 폴더 신뢰 항목의 "마지막 tab 은 둔다" 는 1절을 맡은 #636 의 브랜치에서 고쳤습니다. #636 이 merge 되면 해소됩니다.
