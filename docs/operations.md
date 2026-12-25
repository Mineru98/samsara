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
node <플러그인>/skills/issue-start/scripts/issue-start.mjs progress --version <X.Y.Z>   # 완료율과 이슈별 막힌 이유. 이슈 번호 목록도 받는다
```

`doctor` 는 `overview`·`progress` 를 뺀 위 조회와 node·git·저장소 점검을 한 번에 돌려 문제를 모읍니다. `--offline` 을 빼면 트래커의 열린 이슈를 한 번 조회해 라벨 불일치도 찾습니다. GitHub 로그인 상태는 `gh auth status` 로 따로 확인합니다. 모든 명령은 `--json` 을 받습니다. 출력과 판정은 [상태 조회와 doctor](../skills/issue-start/references/observe.md) 에 있습니다.

## 중단된 작업 이어 가기

같은 명령을 다시 실행합니다. 스크립트가 끝나지 않은 기록을 실제 Git 상태와 대조해 분류하고, 확인이 필요하면 아무것도 바꾸지 않고 멈춥니다.

**워크트리 생성이 끊긴 경우.** `worktree <번호>` 가 분류를 한 줄씩 보여 줍니다. 아무것도 만들어지지 않았거나 이미 다 끝난 기록이면 기록만 닫고 이어서 진행합니다. 일부만 만들어졌거나 확인이 필요하면 exit 7 로 멈춥니다. 남은 단계만 이어 하려면 `--recover`, 직접 확인한 기록을 닫으려면 `--dismiss <operationId>` 를 붙입니다. 사용자 변경이 있거나 다른 작업이 경로를 차지했으면 `--recover` 로도 진행하지 않습니다([중단된 생성의 재조정](../skills/issue-start/references/worktree.md#중단된-생성의-재조정)).

**워크트리 정리가 끊긴 경우.** 아래의 `issue-merge.mjs` 는 `node <플러그인>/skills/issue-merge/scripts/issue-merge.mjs` 를 줄여 쓴 것입니다. 워크트리가 남아 있으면 `issue-merge.mjs cleanup --worktree <경로> --branch <브랜치> --dry-run` 으로 상태를 확인합니다. 워크트리만 지워지고 브랜치 정리가 남았다면 `--dry-run` 은 워크트리를 찾지 못해 실패합니다. 이때는 남은 브랜치를 확인하고 승인한 뒤, 같은 `--worktree`·`--branch` 에 `--recover` 를 붙여 브랜치 정리를 이어서 합니다.

**merge 된 워크트리가 쌓인 경우.** `issue-merge.mjs cleanup-merged --dry-run` 으로 목록을 보고, `--dry-run` 을 빼면 정리합니다. 웹이나 `gh pr merge` 로 merge 한 워크트리, 폴더가 사라진 등록, 남은 `.issue/merge/base` 를 함께 정리하고 나머지는 사유와 함께 남깁니다. 이슈 번호를 주면 그 이슈만 봅니다([일괄 정리](../skills/issue-merge/references/verify-and-close.md)).

**PR 은 merge 됐는데 이슈가 열려 있는 경우.** `issue-merge.mjs external-merged` 로 목록을 보고, 닫을 것만 목록에 나온 주소로 `external-merged --close <이슈 URL> <PR URL>` 을 실행해 닫습니다. 통합 검증을 거치지 않았다는 코멘트가 남습니다. 하위 이슈가 모두 닫힌 Parent 는 `close-parents <닫은 번호>` 로 닫고, 뒤처진 메인 체크아웃은 `sync-base` 로 최신화합니다([close 뒤 상태 맞추기](../skills/issue-merge/references/verify-and-close.md)).

**merge·close 가 끊긴 경우.** `issue-merge.mjs schedule --base <base>` 가 Journal 과 원격 PR 상태로 다시 계산합니다. 원격 상태가 정본입니다.

**merge 뒤 통합 테스트가 실패한 경우.** 이슈는 닫지 않습니다. `issue-merge.mjs close --issue <번호> --integration failed` 로 실패를 기록하면 scheduler 가 `recovery-required` 를 표시합니다. 복구해서 통합 테스트를 다시 통과하면 `--integration passed` 로 이슈를 닫습니다. 절차는 [통합 검증과 이슈 close](../skills/issue-merge/references/verify-and-close.md) 에 있습니다.

## 복구가 하지 않는 일

복구는 `git reset --hard`, `git clean`, 브랜치 강제 삭제를 하지 않습니다. 소유자를 확인할 수 없는 lock(`unknown`, 다른 호스트나 Linux 밖에서 자식 프로세스를 확인할 수 없는 경우)은 자동으로 회수하지 않으므로 사람이 확인한 뒤 지웁니다. 설정 쓰기와 환경 승인에 쓰는 짧은 lock 은 예외입니다. 이 lock 은 소유자 프로세스가 끝났으면 회수합니다.

Journal·lock·Provider·승인·조회의 오류 코드와 exit code 는 [오류 코드 대응표](architecture/0.4.0/19-error-code-map.md) 에 있습니다. 설정 오류(`SETTINGS_*`)와 merge·push 의 보류 코드(`MERGE_QUEUED`, `REMOTE_HISTORY_REWRITE` 등)는 각 스킬 문서에 있습니다.

## issue-plan 운영

명령 순서와 `project` scope 는 [README 의 issue-plan](../README.md#큰-계획-나누기-issue-plan)에 있습니다. 아래의 `issue-plan.mjs` 는 `node <플러그인>/skills/issue-plan/scripts/issue-plan.mjs` 를 줄여 쓴 것입니다.

### 중단된 등록 이어 가기

`issue-plan.mjs status <plan.json>` 은 계획 폴더의 `ledger.json` 으로 남은 일을 보여 줍니다. ledger가 완료 상태이면 원격 이슈의 버전 라벨도 확인합니다. 라벨이 없거나 조회에 실패하면 사유와 함께 미완료로 표시합니다. 미완료여도 exit 0 이므로 `PLAN_COMPLETE` 로 판정합니다. 제목·본문·마일스톤 등 다른 원격 상태는 `verify` 로 확인합니다.

| 출력 | 남은 일 |
| --- | --- |
| `UNREGISTERED` | 이슈를 아직 만들지 못한 key |
| `UNRESOLVED` | 등록된 이슈 중 본문 또는 관계 연결 처리가 끝나지 않은 key |
| `MILESTONE_PENDING` | 마일스톤을 배정하지 못한 key |
| `TRACKING_PENDING` | `1` 이면 추적 이슈가 없음 |
| `VERSION_LABEL_PENDING` | 버전 라벨 확인이 미완료인 key |
| `PLAN_COMPLETE` | `1` 이면 남은 일이 없음 |

재개할 때는 `issue-plan.mjs register <plan.json> --dry-run` 의 `VERSION_LABEL_PLAN` 을 확인하고 실행을 승인합니다. 출력된 `VERSION_LABEL_APPROVAL` 값을 `issue-plan.mjs register <plan.json> --approve-label-plan <값>` 에 전달합니다. 상태가 바뀌었다면 다시 미리보고 승인합니다. 이미 만든 이슈는 다시 만들지 않습니다. 생성이 확실히 실패한 항목은 다시 시도하고, 선행이 아직 없는 항목은 보류합니다. 중복 후보 때문에 멈췄으면 [중복 검토 파일](../skills/issue-plan/references/plan-format.md#중복-검토)을 쓰고 승인받은 뒤 다시 실행합니다.

**등록을 시작한 뒤에는 `plan.json` 과 본문 초안을 고치지 않습니다.** `ledger.json` 에 두 내용의 해시가 있어 `register`·`status`·`verify`·`project`·`sync` 가 모두 멈춥니다.

`register` 가 본문의 관계 링크를 수동으로 정리하라고 안내하면 GitHub 이슈의 최신 본문에서 안내된 토큰을 링크로 바꾸고 `register` 를 다시 실행합니다. 다른 편집은 그대로 보존합니다. GitHub의 [조건부 요청 지침](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate)은 별도 명시가 없는 PATCH 조건부 요청을 지원하지 않으며, [이슈 갱신 API](https://docs.github.com/en/rest/issues/issues#update-an-issue)에는 그런 예외가 없습니다. 등록이 끝난 뒤의 본문·선행 관계 변경은 GitHub 이슈에서 하고, Projects 를 설정했다면 `sync` 로 반영합니다. 선행 관계를 바꾸면 `verify` 는 그때부터 계획과 다르다고 보고합니다.

**`CREATE_UNCERTAIN` 인 경우.** 생성 결과가 불확실하면 `register` 는 다시 만들지 않습니다. GitHub 에서 해당 이슈를 직접 확인한 뒤 아래 명령 중 하나를 실행합니다. 추적 이슈는 `<key>` 대신 `tracking` 을 씁니다.

- 이슈가 있으면 `issue-plan.mjs resolve <plan.json> <key> --adopt <번호>` 로 채택합니다. 저장소 URL과 제목이 계획과 같고 다른 항목에 사용하지 않은 번호여야 합니다. 이슈 본문은 최초 전송 본문 또는 attribution 정리 결과와 같아야 합니다. 열린 이슈에는 유효한 `status:` 라벨이 하나 있어야 합니다. 누락되었다면 이슈 상태를 확인하고 적절한 라벨을 직접 추가한 뒤 채택을 재시도합니다. 조건이 맞지 않으면 로컬 기록을 바꾸지 않습니다.
- 이슈가 실제로 생성되지 않았음을 확인했다면 `issue-plan.mjs resolve <plan.json> <key> --discard` 로 로컬 기록을 폐기합니다. 원격 이슈는 삭제하지 않으며 다음 등록에서 다시 생성하므로 확인하지 않고 폐기하면 중복될 수 있습니다.

이후 등록을 다시 미리보고 필요한 라벨 계획을 승인한 다음 `register`, `status`, `verify` 를 차례로 실행합니다. 채택한 일반 이슈는 최초 본문을 보존하며 관계 연결과 마일스톤·본문 처리를 다시 시도합니다. 원격 본문이 바뀌었다면 덮어쓰지 않고 중단합니다.

**`verify` 가 라벨 누락을 보고하는 경우.** `version:*` 라벨을 만들지 못하면 이슈가 그 라벨 없이 만들어지고 `status` 의 `VERSION_LABEL_PENDING` 에 남습니다. 그 `register` 실행은 이 이슈를 복구 대상으로 새로 발견해 `라벨 계획이 승인된 미리보기와 다르다` 로 멈추고, 남은 항목은 아래 재실행에서 등록합니다. 라벨 생성 권한 같은 원인을 해결한 뒤 `issue-plan.mjs register <plan.json> --dry-run` 을 실행합니다. `VERSION_LABEL_PLAN` 의 `repairs` 는 라벨을 붙일 이슈이고 `create` 는 라벨을 새로 만들지 여부입니다. 이 계획을 승인하고 `VERSION_LABEL_APPROVAL` 값을 `--approve-label-plan` 에 넘겨 `register` 를 다시 실행하면 승인된 이슈에만 라벨을 붙입니다. 라벨을 만들거나 붙이기 직전마다 계획을 다시 계산하고, 미리보기와 다르면 쓰지 않고 멈추므로 새로 미리보고 승인합니다. 끝에서 원격 이슈의 현재 라벨을 다시 읽어 확인된 이슈만 완료로 기록합니다. 이어서 `status` 의 `PLAN_COMPLETE=1` 과 `verify` 에서 라벨 누락이 사라졌는지 확인합니다. GitHub 에서 라벨을 직접 만들거나 붙였어도 ledger 는 바뀌지 않으므로 같은 절차로 `register` 를 다시 실행해 완료를 기록합니다.

### 쓰기 전에 읽기

| 값 | 쓰는 쪽 | 쓰기 전에 확인하는 것 |
| --- | --- | --- |
| 마일스톤 | `register` | 이슈에 다른 마일스톤이 있으면 덮지 않고 오류를 냅니다 |
| 이슈 본문 | 사람 | `register` 는 본문을 덮어쓰지 않고 관계 링크의 수동 정리와 재개를 안내합니다 |
| 프로젝트의 Status·Wave | `project`·`sync` | 계산값과 다를 때만 씁니다. 웹에서 손으로 바꾼 값은 덮습니다 |
| 프로젝트의 Area | 사람, 에이전트 세션 | 스크립트는 필드만 만들고 항목 값을 쓰지 않습니다 |

Area 처럼 손으로 채우는 필드는 **쓰기 직전에 현재 값을 읽습니다.** 값이 이미 있으면 덮지 말고 채운 쪽에 확인합니다. 같은 필드를 두 세션에 맡기지 않습니다.

`register`·`resolve`·`project`·`sync` 는 같은 clone(워크트리 포함)에서 repository lock 으로 한 번에 하나씩 쓰며, 10초 안에 lock 을 얻지 못하면 실패합니다. 다른 clone, 다른 컴퓨터, GitHub 웹의 변경은 막지 못합니다. 읽은 직후에 다른 곳에서 고친 값은 덮일 수 있습니다.

### 프로젝트 설정과 group by

`project` 는 저장소 소유자에게 같은 이름의 열린 프로젝트가 있으면 새로 만들지 않고 그 프로젝트를 씁니다. Status 옵션을 Backlog·Ready·In Progress·In Review·Done 으로 맞추고, `Area`·`Wave` 필드와 보기 세 개를 만듭니다. Status 에 이 다섯 개와 Todo 가 아닌 옵션이 있으면 중단합니다. `sync` 는 보기와 프로젝트 README 를 고치지 않습니다. 추적 이슈는 프로젝트에 넣지 않습니다.

두 명령은 열린 작업 이슈의 `status:*` 라벨이 하나가 아니거나, 등록한 항목이 보관돼 있으면 중단합니다. 라벨을 바로잡거나 웹에서 항목을 복원한 뒤 다시 실행합니다.

그룹 기준은 스크립트가 설정하지 않습니다. `project` 가 보기마다 출력하는 `MANUAL_GROUP_BY` 대로 GitHub 웹에서 설정합니다.

| 보기 | 형태 | 설정 |
| --- | --- | --- |
| 마일스톤 표 | 표 | Group by: `Milestone` |
| 착수 보드 | 보드 | Column field: `Status` |
| 착수 가능 | 표, Ready 만 표시 | Group by: `Wave` |

1. 프로젝트에서 보기 탭을 엽니다.
2. 검색창 옆의 **View** 를 누릅니다.
3. 표는 **Group by**, 보드는 **Column field** 를 골라 위 필드를 선택합니다.
4. **View** 의 **Save changes** 로 저장합니다. 저장하지 않으면 다른 사람에게 보이지 않습니다.

메뉴 이름은 GitHub 문서([표](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-table-layout), [보드](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout), [저장](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/managing-your-views))를 옮긴 것입니다. 실제 화면에서는 **미확인** 이며, `Milestone`·`Wave` 로 묶이는지도 확인하지 못했습니다.

## Worktrunk 선택 사용

`git.provider` 를 적지 않으면 `auto` 로 동작합니다. [Worktrunk](https://github.com/max-sixty/worktrunk)(`wt`)를 쓸 수 있으면 `wt` 가, 아니면 `git worktree` 가 워크트리를 만들고 지웁니다. `wt` 가 아예 없는 장비는 아무 안내 없이 `git worktree` 를 쓰고, `wt` 가 있는데 쓸 수 없으면(버전 미달 등) 실행 전에 `git worktree` 로 대체하고 사유를 한 줄 남깁니다. `wt` 가 설치돼 있어도 `git worktree` 만 쓰려면 사용자 설정이나 저장소 설정에 `"git": { "provider": "native" }` 를 적습니다. `worktrunk` 로 적으면 대체하지 않고 exit 8 로 멈춥니다.

SAMSARA 는 0.81.0 부터 0.83.0 까지의 `wt` 에서 동작을 실측했습니다. 이보다 새 버전은 지원 항목을 `unknown` 으로 판정합니다. 그러면 `worktrunk` 모드는 보류하고 `auto` 모드는 native 로 대체합니다. Worktrunk 로 만든 워크트리 중 dirty 이거나 잠긴 것은 승인과 `--force` 가 있어도 지우지 않습니다.

SAMSARA 는 `wt` 를 언제나 `--no-hooks` 로 부르고 Worktrunk 의 hook 승인을 보지 않습니다. 워크트리 직후의 cache 복사(`git.worktrunk.autoSetup`)와 `pre-start` hook 실행(`git.worktrunk.hooksEnabled`)은 따로 켜며, `true` 는 사용자 설정에서만 받습니다. `issue-start.mjs environment` 로 명령을 보고 승인한 것만 실행합니다. 두 키는 이름과 달리 native 에서도 동작합니다. 절차는 [마이그레이션 가이드의 Worktrunk 절](migration-0.4.0.md#worktrunk-를-쓰려면) 에 있습니다.
