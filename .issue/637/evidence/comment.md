## 작업 요약

`issue-start.mjs worktree` 가 herdr workspace 를 열지 않게 했습니다. 워크트리 workspace 는 그 안에 agent 를 띄우는 `start-tab.sh` 만 엽니다. 다른 사용처가 없는 `openHerdrWorktree` 는 삭제했습니다.

## 실제 herdr 0.9.5 비교

임시 저장소에서 같은 명령을 실행하고 전후의 `herdr workspace list` 를 비교했습니다.

| 확인 | 전 | 후 |
| --- | --- | --- |
| `worktree 9637` 실행 뒤 이 저장소의 workspace | 2개 새로 생김(메인 폴더·워크트리, 모두 agent 없음) | **0개** |
| `WORKTREE_PATH`·`WORKTREE_DISPLAY`·`BRANCH` 출력 | 있음 | 같음 |
| `✓ Herdr workspace 준비 완료` 출력 | 있음 | 없음 |
| 이어서 `WORKTREE=… start-tab.sh issue-9637 …` | 미측정 (이 이슈에서 바꾸지 않은 스크립트) | 워크트리 workspace 가 열리고 tab 1개에서 agent `working` |
| 이어서 `issue-merge cleanup` | 미측정 (이 이슈에서 바꾸지 않은 동작) | 워크트리를 지우고 그 workspace 를 닫음(`closed: true`) |

`start-tab.sh` 를 실행하면 메인 폴더의 workspace 도 함께 열립니다. 그 저장소의 workspace 가 하나도 열려 있지 않을 때 herdr 의 `worktree open` 이 만드는 것입니다. `cleanup` 확인에서는 이슈·PR 상태를 "닫힘·merge 됨" 으로 답하는 가짜 `gh` 를 썼습니다.

원본은 `.issue/637/evidence/before/herdr-workspace.txt`, `.issue/637/evidence/after/herdr-workspace.txt` 입니다. 화면 변경이 없어 이미지는 없습니다.

## 변경 파일

- `skills/issue-start/scripts/issue-start.mjs` — `worktree` 의 workspace 열기 호출과 재수출 제거
- `tools/shared/herdr-worktree.mjs` 와 5개 스킬의 사본 — `openHerdrWorktree` 삭제. `closeHerdrWorkspace`·`herdrWorktreeBusy` 는 그대로
- `skills/issue-start/scripts/issue-start-worktree.test.mjs` — 열기를 기대하던 테스트를 "생성·재사용 모두 herdr 를 부르지 않는다" 로 교체
- `skills/issue-start/references/worktree.md` — 바뀐 동작 설명
- capability bundle 3개 — 생성기로 갱신

## 검증

- 새 테스트가 변경 전 코드에서 실패하고 변경 후 통과함을 확인
- `scripts/release-check.sh` 통과: 테스트 106개 파일 3422건 중 통과 3420, 실패 0, skip 2(pwsh 없음)
- 공유 모듈 사본과 capability bundle 의 `--check` 일치
- 독립 코드 리뷰: 11개 파일, 지적 0건

## 남은 이슈

- `skills/herdr-orch/references/tab-launch.md` 의 "앞의 `worktree` 가 이미 연 workspace" 문장은 같은 줄을 고치는 #636 이 바꿉니다. 이 문서의 완료 기준은 #636 과 합쳐진 뒤 충족됩니다.
