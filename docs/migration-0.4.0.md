# 0.3.x 에서 0.4.0 으로 올리기

0.3.x 를 쓰던 저장소는 설정을 하나도 바꾸지 않아도 0.4.0 에서 같은 흐름(`issue-create` → `issue-start` → `issue-end` → `issue-merge`)으로 동작합니다. Worktrunk 사용과 워크트리 환경 준비는 기본으로 꺼져 있어, 쓰려면 직접 켜야 합니다.

이 문서는 플러그인 업데이트 방법, 그대로인 것과 바뀌는 것, 설정 파일 변화, Worktrunk 를 켜는 방법, 되돌리는 방법을 다룹니다. 마지막 절에 이 순서를 실제로 돌려 본 결과가 있습니다.

## 플러그인 업데이트

Claude Code 는 마켓플레이스를 갱신한 뒤 플러그인을 업데이트합니다.

```bash
claude plugin marketplace update samsara
claude plugin update samsara@samsara
```

업데이트가 끝나면 `Restart to apply changes` 가 나옵니다. 새 세션부터 0.4.0 의 스킬과 SessionStart hook 이 적용됩니다. 이 두 명령은 로컬 마켓플레이스로 실행해 확인했습니다. GitHub 원본(`Mineru98/samsara`)으로는 0.4.0 릴리즈 전이라 돌려 보지 않았습니다.

Codex 는 Git 마켓플레이스를 갱신한 뒤 플러그인을 다시 설치합니다. `codex plugin add` 로 0.4.0 이 다시 설치되는 것은 로컬 마켓플레이스로 확인했습니다. `codex plugin marketplace upgrade` 는 Git 원본에만 쓰는 명령이라 실행해 보지 않았습니다.

```bash
codex plugin marketplace upgrade samsara
codex plugin add samsara@samsara
```

Codex 는 플러그인 hook 을 신뢰하기 전까지 실행하지 않습니다. 업데이트한 뒤 세션에서 `/hooks` 로 `hooks/check-cli.sh` 를 검토하고 신뢰합니다.

## 그대로인 것

아래는 0.3.15 와 같습니다. 격리 환경에서 0.3.15 로 만든 설정과 sibling 워크트리를 0.4.0 으로 이어서 써 확인한 항목은 마지막 절에 있습니다. 예전 경로 읽기, children 배치, 증거 미러·코멘트는 이번 실험에서 실행하지 않았고 코드로만 확인했습니다.

- 사용자 설정 `~/.issue/settings.json`, 일반 저장소 설정 `<주 체크아웃>/.issue/settings.json` 의 위치와 기존 키. 예전 사용자 경로 `~/.issue-plugin/settings.json` 도 읽습니다.
- `worktree.layout`, `git.baseBranch`, `git.defaultBaseBranch`, `merge.autoProceed`, `merge.noCi`, `merge.resolverRunner`, `issue.createMode`, `provider.*`, `docs.*` 의 뜻과 기본값. 읽는 위치는 바뀌었습니다(아래 `설정을 읽는 위치`).
- 기준 브랜치를 정하는 순서(`--base` → `git.baseBranch` → 원격 판별 → `git.defaultBaseBranch`).
- 브랜치 이름, 워크트리 경로(sibling·children), `.issue/<번호>/` 복사, 증거 커밋·미러·코멘트 순서.
- 0.3.15 가 만든 워크트리. 0.4.0 의 `guard`, `commit-check`, `evidence-commit`, `issue-end context` 가 그 워크트리를 그대로 다룹니다.
- 워크트리를 만드는 도구. `wt` 가 없는 장비는 지금까지처럼 `git worktree` 를 씁니다. 0.4.4 부터 `git.provider` 를 적지 않으면 `auto` 로 동작해 `wt` 가 설치된 장비에서는 Worktrunk 를 씁니다. 그대로 `git worktree` 만 쓰려면 `git.provider` 를 `native` 로 적습니다.
- `merge.autoProceed` 계약. 켜져 있으면 깨끗한 워크트리 정리와 일괄 승인 흐름을 그대로 탑니다.

## 바뀌는 것

아래는 설정을 바꾸지 않아도 0.4.0 에서 달라지는 동작입니다.

**세션 시작 CLI 점검.** 플러그인이 세션을 시작할 때 `hooks/check-cli.sh` 를 한 번 실행합니다. `git`·`node`·`gh` 와 기능별 CLI 의 설치 여부와 버전을 `~/.issue/settings.json` 의 `cli` 키에 기록하고, 없거나 낡은 CLI 의 설치 명령을 출력합니다. 설치를 직접 실행하지 않고 세션을 막지 않습니다. 0.3.15 에는 hook 이 없었습니다.

**설정 저장 방식.** 플러그인의 node 스크립트가 설정을 쓸 때는 모두 한 저장 함수를 거칩니다. 바꾼 키만 병합하고, 임시 파일에 쓴 뒤 rename 하는 원자적 저장을 합니다. 처음 저장할 때 파일에 `schemaVersion: 1` 과 `updatedAt` 이 생깁니다. 다른 키는 지우지 않습니다. 새로 만드는 설정 폴더의 권한은 0700, 파일은 0600 이고, 있던 파일은 원래 권한을 이어받습니다. gh-setup 의 python 경로는 같은 방식으로 자기 키만 얹지만 키별 값 검사는 하지 않고, sh·ps1 폴백은 파일이 없을 때만 만듭니다. 새 폴더 0700·파일 0600 은 macOS·Linux 에서 gh-setup 의 node·python·sh·ps1 네 구현이 같습니다. Windows 에서는 권한을 따로 바꾸지 않고 사용자 프로필 폴더의 상속 권한을 그대로 씁니다. 설정 파일이 JSON 이 아니거나 JSON 객체가 아니거나 `schemaVersion` 이 0 이상의 정수가 아니면 node 와 python 모두 원본을 그대로 두고 `SETTINGS_CORRUPT` 한 줄로 멈춥니다.

**명령줄 사용법 오류.** 스킬의 node 스크립트와 `gh_env.py` 는 `--help`·`-h` 에 사용법만 stdout 에 내고 exit 0 으로 끝나며 아무 작업도 하지 않습니다. 모르는 명령·옵션, 값이 빠진 옵션, 허용되지 않는 값은 stderr 에 `✗ <원인과 받은 값>` 한 줄, 빈 줄, 사용법을 내고 exit 2 로 멈춥니다. 값을 받는 옵션 뒤에 다른 옵션이 오면(`--repo --offline`) 그 옵션을 값으로 받지 않고 값이 빠진 것으로 봅니다. 자유 문장을 받는 `issue-review.mjs` 의 `--reason` 만 `--` 로 시작하는 값을 받습니다. 빈 문자열 값(`--base ''`)도 exit 2 로 멈춥니다. 오류 문장에 되돌려 보이는 받은 값과 `gh`·`git`·`curl` 의 오류 문장에 토큰 모양 값이 있으면 `[REDACTED]` 로 가립니다. 0.3.15 에서 기본값으로 진행하거나 다른 오류로 끝나던 호출이 이제 exit 2 로 멈출 수 있으니, 스크립트를 직접 부르는 자동화가 있으면 exit 2 를 인자 오류로 처리합니다. herdr-orch `*.sh` 의 예외를 포함한 전체 규칙은 [CLI 출력 규칙](architecture/0.4.0/19-error-code-map.md#cli-출력-규칙) 에 있습니다.

**설정을 읽는 위치.** 0.3.15 는 `merge.autoProceed`, `merge.resolverRunner`, `issue.createMode` 를 사용자 설정에서만 읽었습니다. 0.4.0 은 실행 때 넘긴 값 → 저장소 설정 → 사용자 설정 → 기본값 순서로 읽습니다. 저장소 설정에 이 키를 넣어 둔 적이 있다면 이제 그 값이 사용자 설정보다 먼저 쓰입니다. `merge.autoProceed` 는 두 곳 중 한 곳이라도 `false` 면 `false` 입니다. `merge.noCi` 는 지금처럼 저장소 설정에서만 읽습니다.

**설정 값 검사.** 스키마에 맞지 않는 값을 쓰려 하면 `SETTINGS_INVALID` 로 멈추고 파일을 그대로 둡니다. 파일에 이미 잘못된 값이 있으면 그 키를 읽는 명령이 대개 같은 오류를 파일 경로와 함께 내고 멈춥니다. `issue.createMode` 는 경고 뒤 `issue-first`, `worktree.layout` 은 배치를 다시 묻고, `merge.resolverRunner` 는 경고 뒤 설치 상태로 정합니다. 토큰·비밀번호처럼 보이는 키와 GitHub 토큰 형태의 값은 `SETTINGS_SECRET` 으로 거부합니다. 손으로 넣어 둔 비밀값이 있으면 환경변수로 옮기고 그 이름을 `tokenEnv` 에 적습니다.

**로컬 상태 폴더.** 작업 기록(Journal), lock, merge scheduler, 승인 레코드, 환경 준비 승인을 `<git-common-dir>/samsara/` 아래 파일로 둡니다. 일반 저장소면 `.git/samsara/` 입니다. 저장소 트리 밖이라 커밋과 push 에 실리지 않습니다. 사용자 설정을 보호하는 lock 만 `~/.issue/locks/` 에 있습니다.

**실행 직전 승인 검증.** `issue-merge` 의 merge, 이슈 닫기, 충돌 해소 push 는 `issue-merge approve` 가 만든 승인 레코드와 실행 직전 재검증을 거칩니다. 워크트리 정리는 dry-run 이 `auto` 로 판정한 깨끗한 워크트리면 승인 레코드 없이 진행하고, 그 밖에는 승인 레코드가 있어야 합니다. 스킬 흐름 안에서 사용자가 승인하면 스킬이 `approve` 를 부릅니다. 스크립트를 직접 부를 때는 필요한 승인 레코드가 없으면 멈춥니다. 같은 승인 레코드로 merge 를 다시 부르면 PR 이 이미 merge 됐을 때는 merge 를 다시 부르지 않고 `reconciled: true` 로 끝나고, PR 이 merge 없이 닫혔으면 `PR_NOT_OPEN` 으로 멈춥니다. 이 저장소가 이미 닫았고 다시 확인할 통합 실패가 없는 이슈의 close 는 `alreadyClosed` 로 끝납니다.

**원격 브랜치 이력 보호.** `branch-push` 는 원격 브랜치가 로컬 HEAD 의 조상일 때만 force 없이 push 합니다. 아니면 push 하지 않고 exit 3 으로 멈춥니다. 원격 이력이 다시 쓰였으면 `REMOTE_HISTORY_REWRITE`, 원격이 앞서 있으면 `REMOTE_AHEAD`, 관계를 판정하지 못하면 `REMOTE_HISTORY_UNVERIFIED` 입니다. 스크립트가 force push 를 하지 않습니다.

**ontology guard.** 검증기가 `ajv` 없이 동작합니다. 0.3.15 에서는 `ajv` 가 없는 설치본에서 guard 가 꺼진 채 통과했습니다. 스킬 폴더만 따로 복사해 설치한 경우에는 guard 가 막힙니다. 이때는 `ISSUE_ONTOLOGY_ROOT` 환경변수로 플러그인의 `tools/issue-ontology` 폴더를 가리킵니다.

**herdr-orch merge 후보 판정.** `skills/herdr-orch/scripts/merge-candidates.py` 가 없어졌습니다. 옛 경로를 실행하면 Python 의 `can't open file` 만 나옵니다. 같은 판정은 `issue-merge` 로 옮겨졌고 옵션은 그대로입니다. 읽기만 하는 판정은 `candidates`, 판정과 진행 상태를 `<git-common-dir>/samsara/scheduler/` 에 남기는 판정은 `schedule` 입니다. herdr-orch 는 `schedule` 을 씁니다.

```bash
# 0.3.x
python3 skills/herdr-orch/scripts/merge-candidates.py --base <b> --live <N>... --owned <N>... [--merging]
# 0.4.0
node skills/issue-merge/scripts/issue-merge.mjs candidates --base <b> --live <N>... --owned <N>... [--merging]
node skills/issue-merge/scripts/issue-merge.mjs schedule --base <b> --live <N>... --owned <N>... [--merging]
```

**lock 경로 검사.** `<git-common-dir>/samsara/` 나 그 아래 `locks/` 가 symlink 면 `LOCK_UNSAFE_PATH` 로 멈춥니다.

## 설정 파일 변화

0.4.0 에서 새로 생긴 키는 셋입니다. 모두 없어도 됩니다.

| 키 | 값 | 없을 때 | 뜻 |
| --- | --- | --- | --- |
| `git.provider` | `native`, `worktrunk`, `auto` | `auto`(0.4.3 까지 `native`) | 워크트리를 만들고 지우는 도구. 미설정이면 `wt` 가 없을 때 안내 없이 `git worktree` |
| `git.worktrunk.autoSetup` | `true`, `false` | `false` | 워크트리를 만든 직후 승인된 환경 준비를 끝까지 기다린다 |
| `git.worktrunk.hooksEnabled` | `true`, `false` | `false` | 워크트리의 `.config/wt.toml` 중 `pre-start` hook 을 SAMSARA 가 실행한다 |

`git.worktrunk.*` 두 키는 이름과 달리 `git.provider: native` 에서도 동작합니다.

자동으로 생기는 키는 `cli`(세션 시작 점검 결과), `schemaVersion`, `updatedAt` 입니다.

두 `git.worktrunk.*` 키와 `merge.autoProceed` 는 정책 키입니다. 사용자 설정과 저장소 설정 중 한 곳이라도 `false` 면 `false` 이고, 실행 중 인자로 느슨하게 바꿀 수 없습니다. `merge.noCi` 도 정책 키로 표시돼 있지만 저장소 설정에서만 읽습니다. 전체 스키마와 값을 정하는 순서는 [ADR-019](architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md) 에 있습니다.

0.3.x 에서 쓰던 키 이름은 바뀌지 않았습니다. 손으로 고칠 키는 없습니다. 다만 저장소 설정에 `merge.autoProceed`·`merge.resolverRunner`·`issue.createMode` 를 넣어 두었다면 이제 그 값이 쓰이므로 의도한 값인지 확인합니다. bare 저장소의 공유 설정 위치는 `<git-common-dir>/samsara/settings.json` 입니다. bare 저장소의 기존 워크트리별 `.issue/settings.json` 은 자동으로 옮기지 않으므로, 그 값을 계속 쓰려면 새 위치로 옮깁니다.

## 상태 조회와 복구

0.4.0 에서는 진행 중이거나 중단된 작업을 파일을 열지 않고 볼 수 있습니다. 모두 읽기 전용입니다.

```bash
node <플러그인>/skills/issue-start/scripts/issue-start.mjs operations   # 끝나지 않은 작업과 복구 명령
node <플러그인>/skills/issue-start/scripts/issue-start.mjs worktrees    # 워크트리별 이슈·브랜치·dirty
node <플러그인>/skills/issue-start/scripts/issue-start.mjs locks        # 남은 lock 과 소유자 상태
node <플러그인>/skills/issue-start/scripts/issue-start.mjs queue        # merge scheduler 항목
node <플러그인>/skills/issue-start/scripts/issue-start.mjs doctor --offline
```

`doctor` 는 위 조회를 한 번에 돌리고 문제를 모아 보여 줍니다. `--offline` 을 빼면 트래커의 열린 이슈를 한 번 조회해 라벨 불일치도 찾습니다. 명령별 출력과 판정은 [상태 조회와 doctor](../skills/issue-start/references/observe.md) 에 있습니다.

워크트리 생성이 중간에 끊겼으면 같은 `worktree` 명령을 다시 실행합니다. 스크립트가 끝나지 않은 기록을 실제 Git 상태와 대조해 분류합니다. 남은 단계만 이어서 하려면 `--recover`, 직접 확인한 기록을 닫으려면 `--dismiss <operationId>` 를 붙입니다. 사용자 변경이 있거나 다른 작업이 경로를 차지했으면 `--recover` 를 붙여도 진행하지 않습니다. 워크트리 정리가 끊겼으면 `issue-merge.mjs cleanup ... --dry-run` 으로 확인한 뒤 `--recover` 로 남은 브랜치 정리만 이어서 합니다. 자세한 분류는 [중단된 생성의 재조정](../skills/issue-start/references/worktree.md#중단된-생성의-재조정) 에 있습니다.

merge 뒤 통합 테스트가 실패하면 `issue-merge.mjs close --issue <번호> --integration failed` 를 실행합니다. 이 명령은 이슈를 닫지 않고 이번 merge 의 실패를 Journal 에 `recovery-required` 로 기록합니다. 해당 merge 기록이 없어 `MERGE_RECORD_MISSING` 이 나오면 이슈 코멘트에 실패 내용을 남깁니다.

실패가 기록돼 있으면 옵션 없는 `close` 는 `INTEGRATION_NOT_VERIFIED` 로 멈춥니다. 복구한 뒤 통합 테스트를 직접 다시 실행합니다. 통과한 뒤 `issue-merge.mjs close --issue <번호> --integration passed` 로 이슈를 닫습니다. [통합 검증과 이슈 close 절차](../skills/issue-merge/references/verify-and-close.md) 에 승인 조건이 있습니다.

복구는 `git reset --hard`, `git clean`, 브랜치 강제 삭제를 하지 않습니다. 소유자를 확인할 수 없는 lock(`unknown`)은 자동으로 회수하지 않으므로, 사람이 소유 프로세스를 확인한 뒤 lock 파일을 지웁니다.

## Worktrunk 를 쓰려면

Worktrunk 연동은 선택 사항입니다. `wt` 를 설치하지 않으면 아무것도 바뀌지 않습니다. 0.4.4 부터는 `git.provider` 를 적지 않아도 `wt` 를 설치하면 Worktrunk 를 씁니다(아래 2번은 명시하고 싶을 때만). 이 절의 순서는 이번 마이그레이션 실험에서 실행하지 않았습니다. 이 기계에 `wt` 가 없었습니다. 실제 `wt` v0.83.0 으로 Provider 계약을 돌린 결과는 [16. T01~T70 보고서](architecture/0.4.0/16-test-status-report.md) 에 있습니다.

1. Worktrunk(`wt`) v0.81.0 이상을 설치합니다. 검증한 버전은 v0.81.0~v0.83.0 입니다. Windows 에서 winget 으로 설치하면 실행 파일 이름이 `git-wt` 입니다.
2. 필요하면 `~/.issue/settings.json` 이나 저장소 `.issue/settings.json` 에 `git.provider` 를 적습니다. 적지 않으면 `auto` 와 같습니다.

   ```json
   { "git": { "provider": "auto" } }
   ```

   `auto` 는 Worktrunk 를 쓸 수 없을 때 실행 전에 `native` 로 대체하고 사유를 남깁니다. 미설정과의 차이는 `wt` 가 아예 없을 때뿐입니다. 명시한 `auto` 는 그때도 사유를 남기고, 미설정은 조용히 `native` 로 갑니다. `worktrunk` 는 대체하지 않고 exit 8(`PROVIDER_HOLD=<사유>`)로 멈춥니다.
3. 새 세션을 열면 세션 시작 점검이 `wt` 를 확인합니다. `git.provider` 를 `worktrunk` 나 `auto` 로 적었으면 `wt` 가 없거나 낮을 때 안내합니다. 적지 않았으면 `wt` 가 없을 때는 안내하지 않고, 설치된 `wt` 가 v0.81.0 보다 낮을 때만 업데이트를 안내합니다.

SAMSARA 는 `wt switch`·`wt remove` 를 매번 `--no-hooks` 로 부릅니다. Worktrunk 의 hook 승인(`approvals.toml`, `--yes`)은 보지 않습니다. 워크트리 생성 직후 의존성 cache 복사나 `pre-start` hook 을 돌리려면 `git.worktrunk.autoSetup`·`git.worktrunk.hooksEnabled` 를 켜고, 워크트리 안에서 명령을 보고 승인합니다.

```bash
node <플러그인>/skills/issue-start/scripts/issue-start.mjs environment <번호> --approve-hook pre-start
node <플러그인>/skills/issue-start/scripts/issue-start.mjs environment <번호> --approve-cache node_modules
```

`.config/wt.toml` 에 `pre-start = "<명령>"` 한 줄로 적었으면 hook 이름이 `pre-start` 입니다. `[pre-start]` 표 아래 `<이름> = "<명령>"` 으로 적었으면 이름마다 `--approve-hook pre-start:<이름>` 으로 승인합니다.

두 키는 `~/.issue/settings.json` 에서만 켜집니다. 저장소 `.issue/settings.json` 의 `true` 는 반영되지 않고, 그 경우 명령마다 한 번 경고를 냅니다. 잘못 승인한 hook·cache 는 `--revoke-hook pre-start`·`--revoke-cache <경로>` 로 지웁니다.

명령이 한 글자라도 바뀌면 승인이 무효가 됩니다. 절차와 오류 코드는 [환경 준비](../skills/issue-start/references/worktree.md#환경-준비), 실행 경계는 [15. Environment Setup Trust Boundary](architecture/0.4.0/15-environment-trust-boundary.md) 에 있습니다.

Worktrunk 를 끄려면 `git.provider` 를 `native` 로 적습니다. 0.4.4 부터는 지우면 `auto` 로 돌아가 `wt` 가 있는 장비에서 다시 Worktrunk 를 씁니다. Worktrunk 로 만든 워크트리도 Git 에 등록된 일반 워크트리라 `native` 로 이어서 씁니다.

## 되돌리는 방법

설정 파일과 로컬 상태는 0.3.15 와 함께 써도 됩니다. 0.4.0 이 더한 `cli`, `schemaVersion`, `updatedAt` 키와 `git.provider: auto`, `.git/samsara/` 폴더가 남은 상태에서 0.3.15 의 `base`·`fetch`·`worktree`·`guard` 가 동작함을 확인했습니다. 0.3.15 는 이 키와 폴더를 읽지 않습니다.

Claude Code 에서 0.3.15 로 되돌리려면 플러그인을 지우고, 마켓플레이스 원본을 v0.3.15 로 맞춘 뒤 다시 설치합니다. 아래는 저장소를 내려받아 v0.3.15 태그를 로컬 마켓플레이스로 등록하는 방법입니다. 확인 실험에서는 `git clone` 의 원본만 GitHub 대신 로컬 저장소로 바꾸고 나머지 명령은 그대로 실행했습니다.

```bash
claude plugin uninstall samsara@samsara
claude plugin marketplace remove samsara
git clone https://github.com/Mineru98/samsara ~/samsara-0.3.15
git -C ~/samsara-0.3.15 checkout v0.3.15
claude plugin marketplace add ~/samsara-0.3.15
claude plugin install samsara@samsara
```

Codex 도 같은 v0.3.15 사본으로 되돌립니다. 아래 명령을 그대로 실행해 확인했습니다.

```bash
codex plugin remove samsara@samsara
codex plugin marketplace remove samsara
codex plugin marketplace add ~/samsara-0.3.15
codex plugin add samsara@samsara
```

`codex plugin marketplace add Mineru98/samsara --ref v0.3.15` 처럼 Git 원본에 ref 를 주는 방법은 `--help` 에 있지만 실행해 보지 않았습니다.

되돌리기 전에 Worktrunk 를 켰다면 `git.provider` 를 지웁니다. 0.3.15 는 이 키를 읽지 않으므로 그대로 두어도 `git worktree` 로 동작합니다. `.git/samsara/` 를 지울 필요는 없습니다. 다시 0.4.0 으로 올릴 계획이 없을 때만 지웁니다.

## 확인한 결과

업데이트, 기존 흐름, 상태 조회, 되돌리기를 격리 환경에서 실제로 돌렸습니다. 실제 `~/.claude`, `~/.codex`, `~/.issue` 와 GitHub 는 건드리지 않았습니다. Worktrunk 절과 GitHub 원본 마켓플레이스는 실행하지 않았습니다.

- 환경: Ubuntu 24.04.5 LTS(`/etc/os-release`), Linux 7.0.0-1019-nvidia aarch64, Node.js v24.22.1, Git 2.43.0, Claude Code 2.1.333, Codex CLI 0.172.0.
- 방법: 임시 `HOME`·`CODEX_HOME`, 임시 저장소와 bare 원격, 호출만 기록하는 가짜 `gh`. 이 저장소를 clone 한 사본을 로컬 마켓플레이스로 등록했습니다. 0.4.0 은 아직 릴리즈 전이라 사본에서만 버전 소스 7곳을 0.4.0 으로 올려 업데이트를 흉내 냈습니다.
- 순서: v0.3.15 설치 → 0.3.x 설정으로 `base`·`fetch`·`worktree`·`guard`·`evidence-commit` → `claude plugin update`, `codex plugin add` 로 0.4.0 → hook 실행 → 0.3.15 가 만든 워크트리에서 `guard`·`commit-check`·`issue-end context`·`evidence-commit` → 새 워크트리 생성, `issue-merge deps`·`ci` → `operations`·`worktrees`·`locks`·`doctor --offline` → 설정 쓰기 뒤 기존 키 보존 확인 → `git.provider: auto` 를 남긴 채 위 되돌리기 명령으로 0.3.15 재설치 → 0.3.15 로 `base`·`fetch`·`worktree`·`guard`.
- 결과: 확인 항목 58개가 모두 통과했습니다.
- 원본: 이슈 #220 증거의 `after/migration/run.sh`, `after/migration/fake-gh.sh`, 실행 로그 `after/migration/run.log`.

macOS·Windows 는 실행 환경이 없어 확인하지 못했습니다.
