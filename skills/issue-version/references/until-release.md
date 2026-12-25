# 정한 단계까지 한 번에 진행하기 — `run`

`--until pr|merge|release` 를 받았거나 저장소 설정 `flow.until` 이 있을 때 `SKILL.md` 1~4단계 대신 쓴다.
값과 우선순위는 `--until` 공통 규칙(issue-start `references/flow-until.md`)과 같다. 저장소 설정은 `pr`·`merge` 만 받으므로, 릴리즈까지 가는 것은 사용자가 `--until release` 를 직접 줬거나 issue-merge·herdr-orch 가 `release` 범위로 넘겨줬을 때뿐이다.
`--dry-run` 을 함께 받았으면 이 절차를 쓰지 않는다. `run` 은 `--dry-run` 을 받지 않으므로 `SKILL.md` 의 `bump --dry-run` 으로 결과만 보여 주고 끝낸다.
이 값이 bump 승인, merge 승인, 릴리즈 노트 승인을 대신한다. 검사는 하나도 건너뛰지 않는다.

## 1. 후속 작업 확인 — `release` 일 때만, 시작하기 전에

```bash
node <skill>/scripts/issue-version.mjs after
```

- `AFTER_STATUS=none` 이거나 `AFTER_APPROVED=1` 이면 묻지 않고 2절로 간다.
- `AFTER_APPROVED=0` 이면 처음 실행하거나 내용이 바뀐 것이다. 출력된 명령과 스킬을 **줄이지 않고 전부** 보여 주고 AskUserQuestion 으로 묻는다. 셸에서 그대로 실행되는 값이다.

```text
질문   릴리즈가 끝나면 이 저장소 설정의 후속 작업을 실행합니다(<명령과 스킬 전문>). 실행해도 될까요?
1. 확인하고 실행        이 내용을 승인합니다. 내용이 바뀌기 전까지 다시 묻지 않습니다.
2. 이번에는 실행 안 함   릴리즈까지만 하고 후속 작업은 실행하지 않습니다.
3. 중단                 아무것도 만들지 않고 멈춥니다.
```

1번이면 `after --approve <AFTER_HASH 값>` 을 실행한다. 사용자가 고르기 전에는 승인하지 않는다.
화면에 가리지 않고 나오므로 토큰 같은 비밀값은 명령에 적지 않는다. 승인은 명령 문자열에 대한 것이다. 명령이 부르는 스크립트 파일의 내용까지 확인하지는 않는다.

## 2. 실행

```bash
node <skill>/scripts/issue-version.mjs run <level> --until release
```

저장소 설정의 값을 쓸 때는 `--until` 을 붙이지 않는다. 같은 저장소에서 동시에 두 번 부르지 않는다. 앞서 부른 것이 끝났는지 먼저 확인한다. 기본 브랜치의 깨끗한 체크아웃에서 부른다. `scripts/release-check.sh` 와 check 대기가 오래 걸릴 수 있으므로 백그라운드로 돌린다.

| 순서 | 하는 일 | 다시 부르면 |
| --- | --- | --- |
| 검사 | 저장소에 `scripts/release-check.sh` 가 있으면 돌린다. 로그는 `<git-common-dir>/samsara/release-check.log` | 같은 커밋에서 통과했으면 건너뛴다 |
| bump PR | `release/vX.Y.Z` 에서 버전 파일을 맞추고 PR 을 만든다 | 열린 PR 을 그대로 쓴다 |
| merge | PR head 를 고정하고 check 통과를 두 번 이어서 확인한 뒤 squash merge 한다. 기본 브랜치를 fast-forward 한다 | merge 됐으면 건너뛴다 |
| 릴리즈 | 태그를 push 하고 릴리즈를 만든다 | 태그가 있으면 옮기지 않고 릴리즈만 만든다 |
| 정리 | merge 된 PR 에 담긴 커밋만 있는 `release/vX.Y.Z` 를 로컬과 origin 에서 지운다 | 없으면 넘어간다 |
| 후속 작업 | 승인된 명령을 차례로 실행한다 | 실행하던 중에 끊겼으면 건너뛰고 알린다 |

목표 버전은 `<git-common-dir>/samsara/release-run.json` 에 남기고, 정한 단계를 끝내면 지운다. 그 전에는 다시 불러도 버전을 새로 올리지 않는다. 남은 단계는 기록이 아니라 origin 의 버전 파일, PR, 태그, 릴리즈를 조회해 정한다.

## 3. 멈췄을 때

exit 3 이면 `RUN_HOLD=<코드>` 와 이유가 나온다. 끝낸 단계는 되돌리지 않는다. 이유를 보고하고 AskUserQuestion 으로 묻는다. 문제가 풀리면 같은 명령을 다시 부른다.

| `RUN_HOLD` | 할 일 |
| --- | --- |
| `RELEASE_CHECK_FAILED` | 실패 항목을 보고한다. PR 은 만들지 않았다 |
| `CHECKS_FAILED`, `CHECKS_MISSING`, `CHECKS_UNVERIFIED` | 원인을 확인한다. 우회해서 merge 하지 않는다 |
| `CHECKS_PENDING` | 다시 부르면 이어서 기다린다 |
| `CI_UNDECIDED` | CI 가 있는 저장소인지 묻고 `issue-merge.mjs ci --set none\|present` 로 기록한다 |
| `HEAD_CHANGED`, `HEAD_UNVERIFIED` | PR 의 변경을 보여 주고 묻는다. 사용자가 그 커밋을 확인했을 때만 `--head <sha>` 를 붙여 다시 부른다 |
| `BRANCH_HAS_OTHER_CHANGES`, `DIRTY` | release 브랜치에 버전 값이 아닌 변경이 있다. 무엇인지 보여 주고 묻는다. 직접 지우지 않는다 |
| `PR_NOT_OPEN` | 닫힌 PR 을 다시 열지, `forget` 으로 새로 시작할지 묻는다 |
| `BASE_DIVERGED` | 로컬 기본 브랜치를 origin 과 맞춘다. 앞선 커밋을 지우지 않는다 |
| `VERSION_DRIFT`, `VERSION_SOURCES` | `SKILL.md` 1단계의 `DRIFT_DIRECTION` 표를 따른다 |
| `RUN_LEVEL_MISMATCH`, `OTHER_RELEASE_OPEN` | 끝나지 않은 다른 릴리즈가 있다. 이어 갈지 그만둘지 묻는다. 그만두면 그 PR 을 닫고 `forget` 으로 기록을 지운다 |
| `MERGE_UNCERTAIN`, `RELEASE_UNCERTAIN` | 결과를 확인하지 못했다. 다시 부르면 실제 상태부터 조회한다 |

그 밖의 코드는 출력된 이유를 그대로 보고한다. `✗` 만 나오고 코드가 없을 때도 같다.

## 4. 후속 작업 결과

`run` 이 exit 0 이면 정한 단계까지 끝난 것이다. 후속 작업이 실패해도 릴리즈는 성공이고 exit 0 이다. `AFTER_STATUS` 를 따로 보고한다.

| `AFTER_STATUS` | 할 일 |
| --- | --- |
| `none` | 후속 작업이 없다 |
| `done` | `AFTER_SKILL=` 줄마다 그 스킬을 부른다. 스킬 결과도 후속 작업 결과로 보고한다 |
| `failed` | 실패한 명령과 `AFTER_NOT_RUN=` 을 보고한다. 릴리즈를 되돌리지 않는다 |
| `needs-approval` | 확인받지 않아 실행하지 않았다고 보고한다 |
| `uncertain` | 실행하던 중에 끊겼다. 어디까지 됐는지 확인하도록 알린다 |

다시 실행할 때는 `after vX.Y.Z` 를 쓴다. 첫 명령부터 모두 다시 실행한다.

## 5. 마무리 보고

`run` 이 exit 0 이고 `RUN_DONE=release` 를 출력했을 때만 `SKILL.md` 의 마무리 보고에 나온 `cleanup-merged` 를 실행하고 출력 표를 덧붙인다. `RUN_DONE=pr` 또는 `RUN_DONE=merge` 면 실행하지 않는다. herdr-orch 배치에서는 해당 배치의 이슈 번호를 넘겨 정리 범위를 한정한다.

후속 작업이 실패했거나 승인되지 않았어도 릴리즈가 완료됐다면 정리한다. 정리에 실패해도 릴리즈는 성공으로 남기고 정리 실패를 따로 보고한다.

`SKILL.md` 의 표 두 개를 합쳐 쓰고 `승인 근거`(`--until release 옵션` 등), `브랜치 정리`(`BRANCH_LOCAL`·`BRANCH_REMOTE`), `후속 작업` 행을 더한다. `RUN_RESUMED=1` 이면 이어서 끝낸 릴리즈이고 새 버전을 올리지 않았다고 적는다.
