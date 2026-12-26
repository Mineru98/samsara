## 작업 요약

`start-tab.sh` 가 tab 을 만들기 전에 대상 워크트리를 스스로 정합니다. 순서는 `WORKTREE=` 값, `$PWD` 가 연결 워크트리 안이면 그 루트, agent 이름이 `issue-<N>` 이면 그 이슈의 기존 워크트리입니다. 대상이 있으면 그 워크트리 workspace 에만 tab 을 만들고, 열지 못하면 exit 1 로 끝납니다. 대상이 없으면 지금처럼 오케스트레이터 workspace 에 만듭니다.

실제 herdr(0.9.5)에서만 드러난 문제도 함께 고쳤습니다. `herdr worktree open` 은 `--cwd` 가 연결 워크트리면 `linked_worktree_source` 로 거부하므로 메인 체크아웃 루트를 넘깁니다.

## 실제 herdr 확인

임시 저장소와 임시 워크트리, agent `issue-990636` 으로 확인했습니다. 실행 명령은 `cc --model=haiku` 입니다.

| 상황 (`WORKTREE=` 없음) | 전 | 후 |
| --- | --- | --- |
| `$PWD` 가 연결 워크트리 | 오케스트레이터 workspace 의 tab | 워크트리 workspace 의 tab, 작업 폴더는 워크트리 |
| 메인 체크아웃에서 `issue-<N>`, 워크트리 있음 | 오케스트레이터 workspace, 작업 폴더는 메인 체크아웃 | 워크트리 workspace, 작업 폴더는 워크트리 |
| workspace 열기 실패 | tab 없음, exit 1 | tab 없음, exit 1 (같음) |

원본: [수정 전](https://github.com/Mineru98/samsara/blob/main/.issue/636/evidence/before/herdr.txt), [수정 후](https://github.com/Mineru98/samsara/blob/main/.issue/636/evidence/after/herdr.txt), [실행 스크립트](https://github.com/Mineru98/samsara/blob/main/.issue/636/evidence/e2e.sh). 실행이 만든 workspace 는 모두 닫았습니다.

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.sh`: 대상 워크트리 결정, 연결 워크트리에서 `worktree open` 의 `--cwd` 를 메인 체크아웃으로 넘김
- `skills/herdr-orch/scripts/start-tab.test.mjs`: #636 테스트 15건, herdr stub 이 연결 워크트리 `--cwd` 를 거부
- `skills/herdr-orch/SKILL.md`, `references/tab-launch.md`, `references/codex.md`, `skills/issue-create/references/next-actions.md`: 동작에 맞춰 수정. 열기 실패 뒤 `WORKTREE=` 없이 다시 실행하라는 안내는 삭제

## 검증

- `skills/herdr-orch/scripts/*.test.mjs`: 수정 전 385건 통과, 수정 후 400건 통과 ([결과](https://github.com/Mineru98/samsara/blob/main/.issue/636/evidence/after/test.txt))
- 새 테스트를 수정 전 스크립트로 돌리면 9건 실패 ([결과](https://github.com/Mineru98/samsara/blob/main/.issue/636/evidence/before/new-tests.txt))
- `scripts/release-check.sh`(첫 구현 커밋 상태): 테스트 파일 107개 6,880건 중 통과 6,876, 실패 0, skip 4. `platform-table` 게이트만 실패합니다. 코드 트리가 바뀌어 `docs/platforms.md` 의 측정 행이 낡았기 때문이며 릴리즈 PR 에서 갱신합니다. 이후 바뀐 부분은 herdr-orch 테스트 전체와 `external-calls`·`skill-size`·`release-check` 테스트를 다시 돌려 통과를 확인했습니다.

## 남은 이슈

- (low) detached HEAD 인 이슈 워크트리(rebase 중단 등)는 브랜치가 없어 `issue-<N>` 조회에 잡히지 않습니다. 메인 체크아웃에서 `WORKTREE=` 없이 띄우면 오케스트레이터 workspace 에 생깁니다. `WORKTREE=` 를 넘기면 정상입니다.
- (low) submodule 이나 `--separate-git-dir` 저장소의 연결 워크트리 안에서 실행하면 메인 체크아웃 경로를 구하지 못해 workspace 열기가 거절될 수 있습니다(tab 없음, exit 1, 코드로 확인). 메인 체크아웃에서 `WORKTREE=` 를 넘겨 실행합니다.
- (low) 워크트리 조회 명령이 실패하면 tab 을 만들지 않는 분기는 테스트가 없습니다.
- 같은 이슈의 워크트리가 여러 개면 고르지 않고 exit 1 로 끝납니다. `WORKTREE=` 로 정합니다.
