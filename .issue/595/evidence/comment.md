## 작업 요약

비관리 위치(`.issue/` 가 없는 저장소의 main·이슈 형식 브랜치, Git 밖 폴더)에서 착수 게이트 hook 이 `node`·`gh`·`bun`·`bunx` 같은 일반 실행을 더는 거부하지 않고 호스트에 위임합니다.
Git 호출, 위치 옵션, 관리 저장소 경로를 인자나 `NAME=값` 할당으로 받는 명령, 재해석 명령(`bash -c`·`eval` 등)에는 이 완화를 적용하지 않습니다. 이런 명령은 이전 판정을 따르므로 관리 저장소를 대상으로 하는 커밋·생성은 계속 거부됩니다.
관리 저장소의 gate 미통과 이슈 브랜치 판정은 바뀌지 않았습니다.

## 판정 비교

PreToolUse 입력을 `hooks/start-gate.mjs` 에 직접 넣은 결과입니다. Bash 기준이며, `run_terminal_command` 도 같은 결과입니다.

| 명령 | 비관리 main | 비관리 이슈 브랜치 | Git 밖 | gate 없는 관리 이슈 브랜치 |
| --- | ---: | ---: | ---: | ---: |
| `node -e "console.log(1)"` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `node skills/issue-create/scripts/issue-create.mjs --help` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `gh issue list` / `gh issue create …` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `bun run dev` / `bunx playwright screenshot …` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `node issue-start.mjs gate 42 --allow-pending-predecessors` | deny → deny | deny → deny | deny → deny | deny → deny |
| `"$CMD" status` (동적 명령어) | deny → deny | deny → deny | deny → deny | deny → deny |
| `cd <관리 이슈 브랜치> && git commit -m x` | deny → deny | deny → deny | deny → deny | deny → deny |
| `bash -lc 'git commit -m x'` | deny → deny | deny → deny | deny → deny | deny → deny |

판정은 결정적이라 1회 측정했습니다. 원본은 다음 파일에 있습니다.

- [before/decision-matrix.txt](https://github.com/Mineru98/samsara/blob/main/.issue/595/evidence/before/decision-matrix.txt) · [after/decision-matrix.txt](https://github.com/Mineru98/samsara/blob/main/.issue/595/evidence/after/decision-matrix.txt)
- 리뷰가 재현한 우회 명령 130여 개의 전후 비교: [after/bypass-compare.txt](https://github.com/Mineru98/samsara/blob/main/.issue/595/evidence/after/bypass-compare.txt)

## 변경 파일

- `hooks/start-gate.mjs`
  - `shellAction()` 이 비관리·Git 밖 위치에서 `strict`·`candidate` 가 없는 `ambiguous`·`managed-ambiguous`·`unresolved-managed` 를 위임합니다.
  - 셸 인자(`-opt=값`, `NAME=값`, `~/…` 포함)가 관리 저장소 경로인지 보는 `managedPath()` 를 추가했습니다.
- `hooks/start-gate-shell.mjs` — `shellActions()` 가 다음 경우에 action 에 `strict` 를 붙입니다.
  - 재해석 명령
  - `git`·`wt` 단어
  - 위치 옵션(`--chdir`·`--git-dir`·`--work-tree`·`--directory`, `env`·`make` 의 `-C`)
  - 관리 저장소 경로 인자
- `hooks/start-gate-review-regressions.test.mjs`
  - 비관리 위치에서 deny 를 기대하던 일반 명령의 기대값을 delegate 로 갱신했습니다. 동적 Git 대상은 deny 그대로입니다.
  - #595 회귀 테스트를 추가했습니다. 두 도구 × 세 비관리 위치에서 이슈의 명령을 위임하는지 확인합니다. 비관리 위치에서 우회·동적·관리 저장소 대상 명령은 deny 를 유지하는지 확인합니다. gate 없는 관리 이슈 브랜치 deny 도 확인합니다.
- `docs/security.md`, `README.md` — 비관리 위치 정책과 한계를 적었습니다.

## 검증

- `node --test hooks/*.test.mjs` — 592건 통과, 실패 0.
- `sh scripts/release-check.sh` 는 끝까지 돌지 못했습니다. `skills/issue-plan/scripts/issue-plan-register.test.mjs` 에서 8분 넘게 멈췄기 때문입니다. 오케스트레이터가 main `981131f6` 에서 이 파일만 돌린 결과도 5분 timeout 으로 실패했습니다(`Promise resolution is still pending but the event loop has already resolved`). #595 와 무관한 기존 문제로 보고 이 파일만 빼고 같은 runner 로 다시 돌렸습니다.
  - 전체 `*.test.mjs`: 2947건 중 2945 통과, 실패 0, skip 2(pwsh 없음).
  - `check-shared`·`capability-bundle`·`verify-distribution`: 통과.
  - `platform-table --check`: 실패. 코드가 바뀌어 `docs/platforms.md` 의 실측 기록(코드 트리 `7f43c6800caf`)이 HEAD(`ec8465186bd0`)와 다르기 때문입니다. main 에서는 통과합니다. 다시 재려면 위 멈추는 파일까지 돌려야 하고 `docs/platforms.md` 는 범위 밖이라, 승인에 따라 이번에는 다시 재지 않았습니다.
  - 원본: [after/release-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/595/evidence/after/release-check.txt)
- 코드 리뷰(독립 서브에이전트) 3회
  - 1차(`3abf3d00`): high 2 / medium 2. 래퍼·alias·`make -C` 를 거친 `git -C <관리 저장소> commit`, 관리 저장소 경로 쓰기가 위임됐습니다. `0754d996` 에서 수정했습니다.
  - 2차(`0754d996`): high 1 / medium 2 / low 3. high 는 `GIT_DIR=<관리 저장소>/.git` 할당 경로입니다. 승인에 따라 high 와 `~` 경로, `-C` 과잉 거부를 `0b14265e` 에서 고치고 테스트를 추가했습니다.
  - 3차(`0b14265e`, PR 전 재확인): critical 0 / high 0 / medium 2 / low 0. `review.json` 은 이 최종 코드 기준입니다. 남은 medium 2건은 아래 남은 이슈에 적었습니다.

## 남은 이슈

- 3차 리뷰 medium 2건은 고치지 않았습니다. 둘 다 관리 저장소를 가리키는 명령이 비관리 위치에서 위임되는 경우입니다. 변경 전(`981131f6`)에는 모두 거부했습니다.
  - `GIT_DIR=~/<관리 저장소>/.git make commit` 처럼 할당 값이 `~` 로 시작하면 경로 검사를 하지 않습니다. 상대 경로 Git 실행 파일(`bin/git-commit`)과 겹치면 관리 저장소에 하는 직접 커밋도 위임됩니다.
  - `/` 없는 이름 하나로 관리 저장소를 가리키는 인자는 검사하지 않습니다. cwd 가 관리 저장소의 부모 폴더일 때가 해당합니다(`cp a <저장소 이름>`, `tar -C <저장소 이름> -xf a.tar`, `ninja -C <저장소 이름>`). 그중 `tar -C`·`ninja -C` 는 마지막 커밋에서 `-C` 를 `env`·`make` 뒤로 한정하면서 다시 위임됐습니다.
- 아래 경로는 인자 검사로 확인하지 못해 비관리 위치에서 위임됩니다. 문서의 한계로 적었습니다(2차 리뷰 medium·low).
  - 변수(`"$TARGET"`)·glob 으로 만든 관리 저장소 경로
  - 관리 저장소를 가리키는 심링크 경로
  - `node -e`·`python3 -c` 인라인 코드 안의 git 호출
- `gh issue list --search git` 처럼 인자에 `git` 단어가 있으면 비관리 위치에서도 이전 판정을 따라 거부합니다(2차 리뷰 low, 과잉 거부).
- `isUnmanagedRead` 허용 목록은 이제 비관리 위치에서 결과를 바꾸지 않습니다. 정리할지는 별도로 판단합니다.
- `docs/platforms.md` 의 실측 재기록과 `issue-plan-register.test.mjs` 멈춤은 별도 처리가 필요합니다.
