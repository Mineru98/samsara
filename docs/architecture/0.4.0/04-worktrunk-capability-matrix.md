# 04. Worktrunk Capability Matrix

설계 문서 14장(Worktrunk Integration)이 요구하는 Provider 동작을 Worktrunk 가 실제로 제공하는지 정리한다. 설계 33장의 "Worktrunk Integration Analysis" 와 "Provider Capability Matrix" 를 이 문서 하나로 묶었다.

처음 판(#194)은 문서만 읽고 썼다. #207 에서 공식 릴리즈 바이너리를 임시 저장소에서 실제로 실행해 판정을 확정했다. 판정 코드는 `tools/shared/worktree-provider.mjs` 의 `worktrunkDetection` 이다.

## 확인 범위

| 항목 | 값 | 근거 |
| --- | --- | --- |
| 실측한 버전 | v0.80.0, v0.81.0, v0.82.0, v0.83.0 (2026-11-21, 최신) | 아래 버전표 |
| 최소 지원 버전 | **v0.81.0** | `switch --path` 가 이 버전에 들어왔다. v0.80.0 은 `--path` 를 exit 2 로 거부한다 |
| 검증 상한 | v0.83.0. 이보다 새 버전은 항목을 `unknown` 으로 돌려준다 | `WORKTRUNK_VERIFIED_THROUGH` |
| 확인 방식 | 공식 문서, 각 태그의 소스·CHANGELOG, `wt <cmd> --help`, 임시 저장소 실행 | 아래 각 절 |
| 실행 환경 | Linux aarch64, Node v24.22.1, git 2.43.0. `HOME`·`XDG_CONFIG_HOME` 을 빈 임시 폴더로 바꾸고 `WORKTRUNK_*`·`GIT_*` 환경변수를 지운 상태 | `scripts/probe-worktrunk.mjs` |
| 원본 결과 | `docs/architecture/0.4.0/worktrunk-probe/v<버전>.json`. 명령, exit, stdout, stderr, 판정이 항목마다 남아 있다 | 같은 폴더 |
| 이 개발 머신 설치 여부 | 설치 안 됨. 바이너리는 작업 폴더에 내려받아 경로로만 실행했다 | `which wt` |

### 실측 바이너리

| 버전 | 태그 커밋 | 배포 파일 | sha256 (`wt`) |
| --- | --- | --- | --- |
| v0.80.0 | `b49ca7eea9b03145791a5b94eccaf9c59412ed37` | `worktrunk-aarch64-unknown-linux-musl.tar.xz` | `6526cd84779ed778301ba6bea30c68b2663534619d215b11157107c02f3e948d` |
| v0.81.0 | `e42f0f6fef2fdbd98fc92e5cd6c3cbea55b65b38` | 같음 | `f8204c64bf8d0d379e650bf95459f6223fe66f891163e7eaea4027b9e596add4` |
| v0.82.0 | `66f0bf981ec2fad1feef8a1d816f20710d2bdb0d` | 같음 | `82143673f2663c3b5eee04349ee26de1bcada93cf1263a2bbdfbc6b4d5493262` |
| v0.83.0 | `da19a7ac8fc58b33e49ae840e5bb24f4de0661cc` | 같음 | `f1654092cb235874bb28c76db83e12faa1102b3a2a41d7ceacaceebd873a6503` |

배포 파일은 `gh release download <tag> -R max-sixty/worktrunk` 로 받았고 릴리즈의 `.sha256` 과 대조했다. `--path` 도입 커밋은 `1a2015bfc feat(switch): add --path to create a worktree outside the worktree-path template (#4317)` 이고, 이 커밋을 포함한 첫 태그는 v0.81.0 이다(`git tag --contains`).

### 다시 돌리는 법

```bash
gh release download v0.83.0 -R max-sixty/worktrunk -p 'worktrunk-<arch>-unknown-linux-musl.tar.xz*'
tar xf worktrunk-<arch>-unknown-linux-musl.tar.xz
node scripts/probe-worktrunk.mjs --wt worktrunk-<arch>-unknown-linux-musl/wt --out docs/architecture/0.4.0/worktrunk-probe/v0.83.0.json
```

probe 는 임시 저장소를 만든다. `origin/main` 은 커밋 A, 로컬 `main` 은 그 다음 커밋 B 다. 그래서 새 브랜치가 `--base origin/main` 대로 A 에서 시작했는지 구분된다. 원격에만 있는 `feat/3-remote`, 워크트리 없는 로컬 브랜치 `feat/2-local`, `pre-start` hook 을 가진 프로젝트 설정 `.config/wt.toml` 을 둔다. 끝나면 임시 폴더를 지우고, 출력의 임시 경로는 `<tmp>` 로 바꾼다.

## 판정표

판정 값은 `supported`, `unsupported`, `unknown` 셋이다. 확인하지 못한 항목은 `unknown` 이고 지원으로 취급하지 않는다. v0.81.0 ~ v0.83.0 세 버전의 판정은 모든 항목에서 같았다.

| 항목 (`capabilities().items` 키) | 설계 절 | 실행한 명령 (probe id) | v0.81.0 ~ v0.83.0 결과 | 판정 |
| --- | --- | --- | --- | --- |
| 워크트리 생성 `worktreeCreation` | 14.2, 14.3 | `wt switch --create feat/1-new --base origin/main --path <p1> --no-cd --no-hooks --format=json` (`create-new-branch`) | exit 0. `git worktree list` 에 `<p1>` 이 `feat/1-new` 로 잡힌다. JSON `action=created` | supported |
| base ref 지정 `baseRef` | 14.3 신규 Branch 시작 SHA | 위 명령 후 `git worktree list --porcelain` (`create-base-sha`) | 새 워크트리 HEAD 가 `origin/main`(A)과 같고 로컬 `main`(B)과 다르다 | supported |
| 사용자 지정 경로 `customPath` | 14.3 | 위 명령 (`create-custom-path`) | 요청한 `<p1>` 과 실제 경로가 같다. help 에 `[experimental]` 표시가 있다 | supported |
| 기존 브랜치 전환 `existingBranchSwitch` | 14.3 | `wt switch feat/2-local --path <p2> --no-cd --no-hooks --format=json` (`switch-existing-branch`) | exit 0, `created_branch=false`, 워크트리가 `<p2>` 에 생긴다 | supported |
| 원격 브랜치 처리 `remoteBranchHandling` | 14.3 Tracking 설정 | `wt switch feat/3-remote --path <p3> ...` (`switch-remote-branch`) | `from_remote=origin/feat/3-remote`. `branch.feat/3-remote.remote=origin`, `merge=refs/heads/feat/3-remote` 로 Native 의 `--track -b` 와 같은 upstream 이 잡힌다 | supported |
| 기존 워크트리 재사용 | 10.6 | `wt switch feat/1-new --no-cd --no-hooks --format=json` (`switch-reuse-existing`) | exit 0, `action=existing`, 같은 경로 | 판정 키 없음. `worktreeCreation` 계열로 본다 |
| JSON 출력 `jsonOutput` | 14.4 | `switch`·`remove` 의 `--format=json` (`switch-json-shape`, `remove-json-shape`) | `switch` 는 객체(`action`, `branch`, `path`, 생성 시 `created_branch`, `base_branch` 또는 `from_remote`). `remove` 는 배열(`kind`, `branch`, `path`, `branch_outcome`, `branch_checked_out_at`). 둘 다 `schema` 필드가 없다 | supported |
| JSON 스키마 버전 `jsonSchemaVersion` | 14.4 | `wt list --format=json` (`list-json`) | envelope `{ schema: 2, repo, collected, items[] }`. `items[].head.sha`, `items[].worktree.path`·`detached`·`changes` 가 있다 | supported. 스키마 2 만 받는다 |
| hook 억제 `hookSuppression` | 15.2 | 대조군 `wt switch --create feat/11-yes ... --yes` (`hook-control-yes`), 실험군 `... --yes --no-hooks` (`hook-suppressed-yes`) | 대조군은 프로젝트 `pre-start` 가 표식 파일을 만든다. 같은 조건에 `--no-hooks` 만 더하면 표식이 생기지 않는다. `create-no-hooks` 단독 결과는 승인 안 된 hook 이 원래 돌지 않아 판정에 쓰지 않았다(`unknown`) | supported |
| 디렉터리 이동 없음 `noDirectoryChange` | 14.3 | `--no-cd` (`create-no-cd`) | 플래그를 받고 exit 0. 하위 프로세스라 호출자 cwd 는 원래 바뀌지 않는다. 셸 통합의 이동 지시만 억제한다 | supported |
| 브랜치 보존 제거 `preserveBranch` | 14.7 | `wt remove feat/1-new --no-delete-branch --foreground --no-hooks --format=json` (`remove-preserve-foreground`) | exit 0, 브랜치가 남는다. `branch_outcome=not_attempted` | supported |
| foreground 제거 `foregroundRemoval` | 10.8 postcondition | 위 명령이 반환한 직후 확인 (`remove-foreground-postcondition`) | 경로가 없고 `git worktree list` 에도 없다 | supported |
| exit code 의미 `exitCodeSemantics` | 14.2 | 성공, 잘못된 base (`error-bad-base`), 없는 플래그 (`error-usage`) | 성공 0, 실행 오류 1, 사용법 오류 2. 소스 `src/main.rs` `handle_command_failure` 는 신호 종료를 128+N 으로, 하위 명령의 exit code 를 그대로 전달한다 | supported |
| dry-run `dryRun` | 10.9 | `wt switch --create feat/8 --dry-run`, `wt remove feat/2-local --dry-run` (`switch-dry-run`, `remove-dry-run`) | 둘 다 `unexpected argument '--dry-run'`, exit 2 | unsupported. 계획은 SAMSARA 가 계산한다 |
| detached 워크트리 `detachedWorktree` | 14.2 | `wt switch --detach x` (`switch-detach-flag`), detached 워크트리를 둔 `wt list` (`list-detached`) | 생성 플래그가 없다(exit 2). 조회는 `worktree.detached=true`, `branch=null` 로 보인다 | unsupported (생성). 조회만 된다 |
| 구조화 오류 `structuredError` | 14.4 Error Representation | 이미 있는 브랜치로 `--create` (`error-branch-exists`) | exit 1, stdout 비어 있음, stderr 에 사람용 문장 `✗ Branch feat/1-new already exists` | unsupported. 오류는 exit code 와 stderr 로만 온다 |
| dirty 워크트리 제거 거부 | 14.7 | 추적 안 된 파일이 있는 워크트리 제거 (`remove-dirty-refused`) | exit 1, 워크트리가 남는다 | 판정 키 없음. Native 와 같은 안전 동작 |

v0.80.0 은 `--path` 를 쓰는 모든 생성 명령이 exit 2 로 실행되지 않아 해당 항목이 `unknown` 이다. 따라서 최소 지원 버전 아래로 판정한다. v0.80.0 에서도 `list --format=json` 은 스키마 2 를 냈다(v0.77.0 부터 기본값, CHANGELOG).

문서와 CHANGELOG 로만 확인하고 실행하지 않은 동작은 판정에 넣지 않았다. v0.82.0 CHANGELOG 의 "JSON survives later failures"(생성 뒤 hook·`--execute` 가 실패해도 `switch --format=json` 이 결과를 낸다)가 여기에 해당한다. 실측한 실패는 생성 전 실패뿐이라, 생성 후 실패의 출력 형태는 #210 의 postcondition 검증에서 다룬다.

## 설정이 실행 결과에 주는 영향 (설계 14.5)

| 영향 요인 | 실행한 명령 (probe id) | 결과 | SAMSARA 가 지킬 것 |
| --- | --- | --- | --- |
| 환경변수 `WORKTRUNK_WORKTREE_PATH` | `--path` 와 함께 생성 (`config-env-path-vs-flag`), `--path` 없이 생성 (`config-env-path-default`) | `--path` 가 있으면 `--path` 가 이긴다. 없으면 환경변수 템플릿 경로(`<tmp>/from-env/feat-6-env`)에 만든다 | 매 호출에 `--path` 로 SAMSARA layout 경로를 준다 |
| 사용자 설정 파일 `worktree-path` (`--config <file>`, 기본 `~/.config/worktrunk/config.toml`, `WORKTRUNK_CONFIG_PATH`) | `wt --config <file> switch --create ...` (`config-user-file-path`) | `--path` 가 없으면 설정 템플릿 경로에 만든다 | 위와 같다. 사용자 설정 파일은 읽기만 하고 고치지 않는다 |
| 사용자 설정 `[remove] delete-branch` | `delete-branch = false` 로 플래그 없이 제거 (`config-remove-delete-branch`) | 브랜치가 남는다 | 설정에 기대지 않고 `--no-delete-branch` 를 항상 붙인다 |
| 기본 브랜치 삭제 정책 | 기본 설정, 플래그 없이 통합된 브랜치 제거 (`remove-default-deletes-integrated`) | 브랜치가 지워진다(`branch_outcome=deleted`) | 증거 보존(17장)을 위해 `--no-delete-branch` 가 필수다 |
| 사용자 설정 `[list] json-schema` | `wt --config-set list.json-schema=1 list --format=json` (`list-json-schema1-config`) | 스키마 1 bare array 가 나온다 | `parseWorktrunkListJson` 이 `JSON_SCHEMA_UNSUPPORTED` 로 거른다(T46). 호출 시 `--config-set list.json-schema=2` 를 줄 수 있다 |
| 프로젝트 hook (`.config/wt.toml`, `WORKTRUNK_PROJECT_CONFIG_PATH`) 과 승인 기록(`~/.config/worktrunk/approvals.toml`) | `--no-hooks` 없이 비대화 생성 (`hook-without-no-hooks`) | 승인되지 않은 hook 이 있으면 exit 1 로 멈추고 `--yes` 나 승인 추가를 안내한다. hook 은 실행되지 않았다 | 저장소 hook 이 SAMSARA 흐름을 막거나 우회하지 않게 `--no-hooks` 를 붙인다. `--yes` 는 자동으로 붙이지 않는다 |
| 백그라운드 제거 | `--foreground` 없이 제거 (`remove-background-default`) | 이 환경(비대화)에서는 반환 직후 경로와 목록 항목이 이미 없었다 | 문서상 기본이 백그라운드이므로 관측에 기대지 않고 `--foreground` 를 붙인다 |
| 셸 통합 | `--no-cd` 로 생성 | 셸 함수 없이 실행한 바이너리는 cwd 를 바꾸지 못한다 | `--no-cd` 를 붙여 셸 통합이 설치된 사용자 환경에서도 같게 동작시킨다 |
| 판정 자체의 부작용 | 격리 HOME 에서 probe 전체 실행 후 `~/.config/worktrunk` 확인 (`user-config-untouched`) | 만들어지지 않았다. `--yes` 실행도 승인 기록을 남기지 않았다 | `detect()` 는 `wt --version` 만 실행한다. 가짜 실행 파일 테스트가 인자를 기록해 이를 고정한다 |

설정 우선순위는 공식 문서 기준 `--config-set` > `WORKTRUNK_*` 환경변수 > 프로젝트 항목 > 사용자 설정 전역 키다(https://worktrunk.dev/config/). 위 실측은 그중 `--path`·환경변수·`--config`·`--config-set` 을 확인했다.

## Native 대비 요약

| 요구 동작 | Native 현재 | Worktrunk (v0.81.0 이상) |
| --- | --- | --- |
| 새 브랜치 생성, base 지정 | `git worktree add -b <branch> <path> <remote>/<base>` | `wt switch --create <branch> --base <remote>/<base> --path <path> --no-cd --no-hooks --format=json` |
| 기존 로컬 브랜치 | `git worktree add <path> <branch>` | `wt switch <branch> --path <path> ...` |
| 원격 브랜치 추적 | `git worktree add --track -b <branch> <path> <remote>/<branch>` | `wt switch <branch> --path <path> ...` (같은 upstream 설정) |
| 상태 조회 | `git worktree list --porcelain -z` | `wt list --format=json` (스키마 2) |
| 브랜치 보존 제거 | `git worktree remove` | `wt remove <branch> --no-delete-branch --foreground --no-hooks --format=json` |
| dry-run | 없음(SAMSARA 가 계획) | 없음(SAMSARA 가 계획) |
| 오류 표현 | exit code + stderr | exit code + stderr (구조화 오류 없음) |
| 로컬 merge | 쓰지 않음 | `wt merge` 있음. 설계 14.10 대로 쓰지 않는다 |

바이너리 이름은 `wt` 와 `git-wt` 다. Windows 에서 `wt` 는 Windows Terminal 과 이름이 겹치므로 `detect()` 의 기본 명령은 Windows 에서 `git-wt` 다. 두 이름 모두 `wt vX.Y.Z` 를 출력한다(v0.83.0 실측). `--version` 출력이 이 형식이 아니면 Worktrunk 로 보지 않는다.

## 판정 코드와 CLI 점검

- `worktrunkDetection.detect({ command, env })` 는 `<command> --version` 만 실행한다. 미설치이거나 Worktrunk 출력이 아니면 `PROVIDER_UNAVAILABLE`, 최소 버전 미만이면 `PROVIDER_VERSION_UNSUPPORTED` 를 `status: 'failed'` 와 함께 돌려준다. 예외를 던지지 않는다.
- `worktrunkDetection.capabilities(detection)` 는 위 판정표의 키를 돌려준다. 검증 상한보다 새 버전이면 모든 항목이 `unknown` 이다. 실패한 판정이면 모든 항목이 `unsupported` 다.
- `parseWorktrunkListJson(text)` 는 스키마 2 envelope 만 `ok` 로 받는다. 파싱 실패는 `JSON_PARSE_FAILED`, 그 밖의 형태는 `JSON_SCHEMA_UNSUPPORTED` 다. 사람용 출력을 파싱해 성공을 추정하지 않는다.
- `hooks/check-cli.mjs` 의 `wt` 최소 버전은 같은 상수 `WORKTRUNK_MIN_VERSION` 을 읽는다. v0.81.0 미만이면 `outdated` 로 기록하고, `git.provider` 가 `worktrunk`·`auto` 일 때 업데이트를 안내한다.
- `selectProvider` 가 이 판정을 실행 전에 한 번 쓴다(#210, 아래 절). `git.provider` 가 없거나 `native` 면 `wt --version` 도 부르지 않으므로 `wt` 가 없는 환경의 기존 흐름(T01)은 바뀌지 않는다.

## Provider 실행 (#210)

`createWorktrunkProvider()` 는 native 와 같은 계약(`planCreate`, `create`, `list`, `inspect`, `planRemove`, `remove`, `healthCheck`)을 갖는다. 받아오기, 생성 모드·기대 SHA 해석, 차단 판정, postcondition 은 두 Provider 가 같은 코드를 쓰고, 만들고 지우는 명령만 다르다. 같은 계약 테스트 묶음(`worktree-provider.test.mjs` 의 `T02·T03·T47`)을 native, 가짜 wt, 실제 wt v0.83.0 에 돌려 같은 기대값으로 통과한다.

| 항목 | 정한 것 | 근거 |
| --- | --- | --- |
| 선택 | `native`(기본) 는 Worktrunk 를 찾지 않는다. `worktrunk` 는 작업별 필요 항목(`WORKTRUNK_REQUIREMENTS`)이 모두 `supported` 일 때만 쓰고, 아니면 `PROVIDER_HOLD` · exit 8. `auto` 는 같은 판정에서 실패하면 실행 전에 native 로 대체하고 사유를 stderr 와 Journal `providerSelection` 에 남긴다 | 설계 14.8, ADR-010. 대체 허용을 별도 키로 두지 않은 것은 설계 22.3 (같은 기능을 두 설정으로 제어하지 않는다) |
| 신규 브랜치 base | 받아온 뒤 `<remote>/<base>` 를 SHA 로 한 번 해석하고(Journal `running` 의 `expectedBaseSha`), `wt switch --create <b> --base <SHA>` 로 만든다. 그 사이 원격 ref 가 움직여도 기대 SHA 에서 만든다 | T65. `--base <SHA>` 는 v0.83.0 에서 실측(JSON `base_branch` 가 SHA) |
| postcondition | Native Git 으로 다시 본다. 같은 git common dir, 경로 등록, 브랜치, detached 아님, HEAD = 생성 모드별 기대 SHA(신규는 기대 base, 로컬은 로컬 tip, 원격은 원격 tip), 원격 브랜치는 upstream `<remote>/<branch>`. 하나라도 어긋나면 `POSTCONDITION_FAILED` 이고 성공이 아니다. native 는 생성 명령을 바꾸지 않았으므로 ref 가 움직이는 경합에서 이 검사로 실패를 알린다 | 설계 10.8, 14.6 |
| 실행 뒤 실패 | 0 이 아닌 exit(`PROVIDER_COMMAND_FAILED`), 시간 초과(`PROVIDER_TIMEOUT`, 120초. 테스트만 `SAMSARA_WORKTRUNK_TIMEOUT_MS` 로 줄인다. 늘릴 수는 없다), JSON 해석 실패(`JSON_PARSE_FAILED`), 모르는 모양(`JSON_SCHEMA_UNSUPPORTED`)은 native 로 다시 시도하지 않는다. 실제 상태를 다시 보고 무언가 남았으면 `recoveryRequired: true` 다. issue-start 는 Journal 을 `recovery-required` 로 닫고, 다음 실행의 재조정(#205)이 exit 7 로 넘긴다 | 설계 14.9, T07, T38 |
| JSON | `switch` 는 `schema` 없는 `{ action, branch, path }` 객체, `remove` 는 `{ kind, branch_outcome }` 배열, `list` 는 스키마 2 envelope 만 받는다. 사람이 읽는 출력은 해석하지 않는다 | 14.4, T46 |
| 격리 | 매 호출 `wt --config <빈 임시 파일>`, `WORKTRUNK_*` 환경변수 제거, `--path`, `--no-cd`, `--no-hooks`, `--format=json`. 제거는 `--no-delete-branch --foreground`. `--yes`·force·prune 은 쓰지 않는다. 격리 파일을 만들 수 없으면 `PROVIDER_ENV_UNPREDICTABLE` 로 쓰지 않는다 | 14.5, 14.7, T15, T62 |
| 제거 | 차단 판정은 native 와 같고 detached 워크트리는 `DETACHED_UNSUPPORTED` 로 막는다. `branch_outcome` 이 `not_attempted` 가 아니거나 제거 뒤 브랜치가 없으면 성공이 아니다. 브랜치 삭제는 `preserveBranch: false` 일 때만 별도 `git branch -d` 다. gitignore 된 `.issue/` 사본은 `discardIssueData` 일 때 두 Provider 모두 함께 지운다. `wt remove` 가 ignored 파일을 `git worktree remove` 처럼 지우는 것을 v0.83.0 에서 실측했다(exit 0, `branch_outcome=not_attempted`, #256) | 14.7, T47 |
| native 로 남는 곳 | 증거 미러, pure-tree, issue-merge 의 임시·검증 워크트리는 Provider 를 거치지 않는다 | 14.10 |
| cleanup (#256) | `issue-merge cleanup`(dry-run·approve 포함)도 실행 전에 `git.provider` 로 `selectProvider({ operation: 'remove' })` 를 한다. 쓸 수 없는 `worktrunk` 는 `CLEANUP_PROVIDER_HOLD` · exit 3 이고 아무것도 지우지 않는다. Provider 는 워크트리만 지운다(`preserveBranch: true`). 로컬 `git branch -d` 와 원격 lease 삭제는 어느 Provider 든 cleanup 이 같은 코드로 한다. Worktrunk 는 승인된 미커밋 변경·잠금도 강제로 지우지 않는다(`CLEANUP_FORCE_UNSUPPORTED`) | 14.7, 14.8, ADR-013 |

### upstream 차이 (T64)

같은 신규 브랜치 계획에서 upstream 이 다르다. 실측(git 2.43.0, wt v0.83.0)과 테스트 `T64` 가 고정한다.

| Provider | 명령 | 신규 브랜치 upstream |
| --- | --- | --- |
| native | `git worktree add -b <b> <p> origin/main` | `origin` / `refs/heads/main` (git 기본 `branch.autoSetupMerge=true` 가 원격 추적 ref 시작점에 붙인다) |
| worktrunk | `wt switch --create <b> --base <SHA>` | 없음. `--base origin/main` 으로 줘도 없음(실측) |

원격 브랜치를 이어 받는 경우는 두 Provider 모두 `<remote>/<branch>` 로 같고 postcondition 이 확인한다. 신규 브랜치의 upstream 은 계약에 넣지 않았다. issue-start 10단계 `git push -u origin <branch>` 가 upstream 을 작업 브랜치로 다시 잡으므로, 차이는 첫 push 전 `issue-end context` 의 `upstream`·`ahead` 값에만 보인다(native 는 `origin/main` 기준, worktrunk 는 `null`).

### 테스트와 not-run

실제 wt 가 필요한 테스트는 `SAMSARA_TEST_WT=<wt 경로>` 나 PATH 의 `wt` 를 쓴다. 없으면 `node --test` 가 `# not-run: Worktrunk(wt) 없음` 사유로 skip 으로 보고하고 pass 로 세지 않는다. 실패 경로(T07 생성 실패·시간 초과와 Journal 기록, T38, T47 의 브랜치 삭제 보고·조용한 브랜치 소실·제거 중 브랜치만 지운 실패·제거 시간 초과)와 인자·환경 격리(T15, T62)는 Worktrunk 처럼 동작하는 가짜 `wt` 로 언제나 돈다.
