# 상태 조회와 복구

작업 기록(Journal), lock, merge scheduler, 승인 레코드는 `<git-common-dir>/samsara/` 아래에 파일로 남습니다. 일반 저장소면 `.git/samsara/` 이고 커밋·push 에 실리지 않습니다. 사용자 설정의 lock 만 `~/.issue/locks/` 에 있습니다.

## 조회 명령

아래 명령은 이 파일들과 실제 Git 상태를 읽기만 합니다. `<플러그인>` 은 [README 의 설치 확인](../README.md#설치-확인)에 있는 플러그인 경로입니다. 작업 저장소에서 실행합니다.

```bash
node <플러그인>/skills/issue-start/scripts/issue-start.mjs operations   # 끝나지 않은 작업과 복구 명령
node <플러그인>/skills/issue-start/scripts/issue-start.mjs worktrees    # 워크트리별 이슈·브랜치·dirty
node <플러그인>/skills/issue-start/scripts/issue-start.mjs locks        # 남은 lock 과 소유자 상태
node <플러그인>/skills/issue-start/scripts/issue-start.mjs queue        # merge scheduler 항목
node <플러그인>/skills/issue-start/scripts/issue-start.mjs agents       # herdr agent 와 이슈 대응
node <플러그인>/skills/issue-start/scripts/issue-start.mjs doctor [--offline]
node <플러그인>/skills/issue-start/scripts/issue-start.mjs overview <번호>   # 이슈 묶음의 의존 그래프와 진행 상태
```

`doctor` 는 `overview` 를 뺀 위 조회와 node·git·저장소 점검을 한 번에 돌려 문제를 모읍니다. `--offline` 을 빼면 트래커의 열린 이슈를 한 번 조회해 라벨 불일치도 찾습니다. GitHub 로그인 상태는 `gh auth status` 로 따로 확인합니다. 모든 명령은 `--json` 을 받습니다. 출력과 판정은 [상태 조회와 doctor](../skills/issue-start/references/observe.md) 에 있습니다.

## 중단된 작업 이어 가기

같은 명령을 다시 실행합니다. 스크립트가 끝나지 않은 기록을 실제 Git 상태와 대조해 분류하고, 확인이 필요하면 아무것도 바꾸지 않고 멈춥니다.

**워크트리 생성이 끊긴 경우.** `worktree <번호>` 가 분류를 한 줄씩 보여 줍니다. 아무것도 만들어지지 않았거나 이미 다 끝난 기록이면 기록만 닫고 이어서 진행합니다. 일부만 만들어졌거나 확인이 필요하면 exit 7 로 멈춥니다. 남은 단계만 이어 하려면 `--recover`, 직접 확인한 기록을 닫으려면 `--dismiss <operationId>` 를 붙입니다. 사용자 변경이 있거나 다른 작업이 경로를 차지했으면 `--recover` 로도 진행하지 않습니다([중단된 생성의 재조정](../skills/issue-start/references/worktree.md#중단된-생성의-재조정)).

**워크트리 정리가 끊긴 경우.** 아래의 `issue-merge.mjs` 는 `node <플러그인>/skills/issue-merge/scripts/issue-merge.mjs` 를 줄여 쓴 것입니다. 워크트리가 남아 있으면 `issue-merge.mjs cleanup --worktree <경로> --branch <브랜치> --dry-run` 으로 상태를 확인합니다. 워크트리만 지워지고 브랜치 정리가 남았다면 `--dry-run` 은 워크트리를 찾지 못해 실패합니다. 이때는 남은 브랜치를 확인하고 승인한 뒤, 같은 `--worktree`·`--branch` 에 `--recover` 를 붙여 브랜치 정리를 이어서 합니다.

**merge·close 가 끊긴 경우.** `issue-merge.mjs schedule --base <base>` 가 Journal 과 원격 PR 상태로 다시 계산합니다. 원격 상태가 정본입니다.

**merge 뒤 통합 테스트가 실패한 경우.** 이슈는 닫지 않습니다. `issue-merge.mjs close --issue <번호> --integration failed` 로 실패를 기록하면 scheduler 가 `recovery-required` 를 표시합니다. 복구해서 통합 테스트를 다시 통과하면 `--integration passed` 로 이슈를 닫습니다. 절차는 [통합 검증과 이슈 close](../skills/issue-merge/references/verify-and-close.md) 에 있습니다.

## 복구가 하지 않는 일

복구는 `git reset --hard`, `git clean`, 브랜치 강제 삭제를 하지 않습니다. 소유자를 확인할 수 없는 lock(`unknown`, 다른 호스트나 Linux 밖에서 자식 프로세스를 확인할 수 없는 경우)은 자동으로 회수하지 않으므로 사람이 확인한 뒤 지웁니다. 설정 쓰기와 환경 승인에 쓰는 짧은 lock 은 예외입니다. 이 lock 은 소유자 프로세스가 끝났으면 회수합니다.

Journal·lock·Provider·승인·조회의 오류 코드와 exit code 는 [오류 코드 대응표](architecture/0.4.0/19-error-code-map.md) 에 있습니다. 설정 오류(`SETTINGS_*`)와 merge·push 의 보류 코드(`MERGE_QUEUED`, `REMOTE_HISTORY_REWRITE` 등)는 각 스킬 문서에 있습니다.

## Worktrunk 선택 사용

`git.provider` 를 적지 않으면 `auto` 로 동작합니다. [Worktrunk](https://github.com/max-sixty/worktrunk)(`wt`)를 쓸 수 있으면 `wt` 가, 아니면 `git worktree` 가 워크트리를 만들고 지웁니다. `wt` 가 아예 없는 장비는 아무 안내 없이 `git worktree` 를 쓰고, `wt` 가 있는데 쓸 수 없으면(버전 미달 등) 실행 전에 `git worktree` 로 대체하고 사유를 한 줄 남깁니다. `wt` 가 설치돼 있어도 `git worktree` 만 쓰려면 사용자 설정이나 저장소 설정에 `"git": { "provider": "native" }` 를 적습니다. `worktrunk` 로 적으면 대체하지 않고 exit 8 로 멈춥니다.

SAMSARA 는 0.81.0 부터 0.83.0 까지의 `wt` 에서 동작을 실측했습니다. 이보다 새 버전은 지원 항목을 `unknown` 으로 판정합니다. 그러면 `worktrunk` 모드는 보류하고 `auto` 모드는 native 로 대체합니다. Worktrunk 로 만든 워크트리 중 dirty 이거나 잠긴 것은 승인과 `--force` 가 있어도 지우지 않습니다.

SAMSARA 는 `wt` 를 언제나 `--no-hooks` 로 부르고 Worktrunk 의 hook 승인을 보지 않습니다. 워크트리 직후의 cache 복사(`git.worktrunk.autoSetup`)와 `pre-start` hook 실행(`git.worktrunk.hooksEnabled`)은 따로 켜며, `true` 는 사용자 설정에서만 받습니다. `issue-start.mjs environment` 로 명령을 보고 승인한 것만 실행합니다. 두 키는 이름과 달리 native 에서도 동작합니다. 절차는 [마이그레이션 가이드의 Worktrunk 절](migration-0.4.0.md#worktrunk-를-쓰려면) 에 있습니다.
