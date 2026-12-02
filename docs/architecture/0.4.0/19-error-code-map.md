# 19. 내부 오류 코드와 exit code 대응표

설계 25장은 오류를 구조화된 코드로 정의하고, 기존 스킬 경계의 exit code 계약을 유지한 채 둘의 대응을 문서로 두라고 한다. 이 문서가 그 대응표다(#217). exit code 계약 자체는 [02 계약](02-existing-contract-inventory.md) 1절이 정본이고, 이 문서는 그 계약을 바꾸지 않는다.

## 오류 구조

25장의 오류 응답 필드는 `code`, `message`, `operationId`, `observedState`, `expectedState`, `retryable`, `recoveryRequired`, `suggestedAction` 이다. 지금 이 구조를 그대로 내는 곳은 두 군데다.

| 출력 | 구조 | 정의 |
| --- | --- | --- |
| `issue-start doctor --json` 의 `findings[]` | 25장 필드 + `severity` | `skills/issue-start/references/observe.md` |
| `issue-start <조회> --json` 실패 시 `error` | 25장 필드 | 같은 문서 |

나머지 명령은 기존 출력(KEY=VALUE, `held`·`holdCode` JSON, `RECOVERY=` 줄, Journal 레코드의 `errorCode`)을 유지한다. 25장 필드는 아래처럼 기존 값에서 얻는다.

| 25장 필드 | 기존 출처 |
| --- | --- |
| `code` | 아래 표의 내부 코드 |
| `operationId` | Journal 레코드 `operationId`, `RECOVERY=<operationId> …` 줄 |
| `observedState` | Journal `observedState`, 재조정 결과 `observed`, lock `ownerState` |
| `expectedState` | Journal `branch`·`worktreePath`·`expectedBaseSha`, 승인 레코드 `target` |
| `retryable` | 재조정 정책표(`issue-recovery.mjs` `POLICY`). 실제 상태를 모르면 `false` 다 |
| `recoveryRequired` | Journal `recoveryRequired`, Provider 결과 `recoveryRequired` |
| `suggestedAction` | guard `hint`, 재조정 안내 문장, `observe.md` 의 복구 안내 표 |

## 대응표

exit 열은 그 코드가 스킬 경계에서 어떤 exit 로 나가는지다. "던짐" 은 잡히지 않은 예외로 Node 가 exit 1 로 끝나는 경우다.

### 재조정과 Journal (#203, #205)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `not-executed` | - | `issue-start worktree` 재조정 | 0 (이어서 실행) | true | false |
| `already-completed` | - | 같음 | 0 | false | false |
| `partially-executed` | `PARTIAL_EXECUTION` | 같음 | 7 (`RECOVERY_HOLD=1`, `--recover` 없을 때) | true | true |
| `externally-modified` | `HEAD_MISMATCH`, `WORKTREE_DIRTY` | 같음 | 7 | false | true |
| `conflicting-state` | `PATH_COLLISION`, `BRANCH_COLLISION` | 같음 | 7 | false | true |
| `unknown-state` | `RECOVERY_REQUIRED` | 같음, 설정 재조정 | 7 | false | true |
| `JOURNAL_INVALID_TRANSITION` | - | `issue-journal.mjs` | 한 줄 오류(1). issue-merge `schedule` 은 2 | false | false |
| `JOURNAL_CORRUPT`, `JOURNAL_UNSUPPORTED_SCHEMA`, `JOURNAL_PERMISSION_DENIED` | - | 같음. `JOURNAL_PERMISSION_DENIED` 는 읽을 권한이 없는 파일(EACCES·EPERM). Journal 폴더 자체를 읽지 못하면 조회는 한 줄 오류(1), doctor 는 `[error]` 진단(0). 재조정은 그 파일을 건너뛰고 경고 | 0 (재조정), doctor finding | false | false |
| `JOURNAL_UNSAFE_PATH` | `INVALID_PATH` | 같음. dangling symlink 와 `samsara/` 링크 루프도 포함 | 한 줄 오류(1). 조회는 1, doctor 는 `[error]` 진단(0). issue-merge `merge`·`close`·`cleanup`·`resolve --push` 는 실행 전이면 hold 3 | false | false |
| `PROCESS_EXITED` | `PARTIAL_EXECUTION` | Journal 종료 훅이 남기는 `errorCode` | - (기록만) | - | `interrupted` |
| `RECONCILED`, `RECOVERED`, `NOT_EXECUTED`, `DISMISSED` | - | 재조정이 남기는 `errorCode` | - (기록만) | - | - |
| `METADATA_COPY_FAILED` | `PARTIAL_EXECUTION` | `issue-start worktree` 가 `.issue/<n>/` 메타데이터를 원본에서 읽거나 워크트리에 쓰지 못함(EACCES, 일반 파일 아님, 공간 부족 등). 원인 경로를 출력 | 7 (`RECOVERY_HOLD=1`) | true | `recovery-required` |

### lock (#202)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `LOCK_TIMEOUT` | `LOCK_TIMEOUT` | `withLocks` | 한 줄 오류(1). issue-merge `schedule` 은 2, `merge`·`close`·`cleanup`·`resolve --push` 는 hold 3 | true | false |
| `LOCK_OWNER_UNKNOWN` | `LOCK_OWNER_UNKNOWN` | 같음, doctor finding | 한 줄 오류(1). issue-merge `schedule` 은 2, `merge`·`close`·`cleanup`·`resolve --push` 는 hold 3 | false | false |
| `LOCK_UNSAFE_PATH` | `INVALID_PATH` | `withLocks`, lock 조회. 사유는 symlink·링크 루프·대상 없는 symlink·다른 사용자 소유·디렉터리 아님·lock 파일 자리의 디렉터리·쓰기 불가·읽기 불가이고, 메시지가 사유와 조치를 담는다(`✗ LOCK_UNSAFE_PATH: <범위> (<경로>): <사유> — <조치>`). 권한(사용자 범위는 `~/.issue` 와 `locks/` 의 rwx)은 lock 을 잡을 때와 doctor 만 본다 | 한 줄 오류(1). 링크 루프도 같다. 조회는 1, doctor 는 `[error]` 진단(0), issue-merge `merge`·`close`·`cleanup`·`resolve --push` 는 hold 3 | false | false |
| `LOCK_HELD_IN_PROCESS`, `LOCK_ORDER_VIOLATION`, `LOCK_NOT_OWNER` | - | 같음 (프로그래밍 오류) | 한 줄 오류(1) | false | false |
| `LOCK_STALE`, `LOCK_HELD`, `LOCK_WAITING` | - | doctor finding | 0 | true / - / - | false |

한 줄 오류는 CLI 진입점(`reportSettingsError`)이 스택 대신 `✗ <코드>: <경로와 사유> — <조치>` 한 줄을 stderr 에 쓰고 exit 1 로 끝나는 것이다.

### 설정 (#355)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `SETTINGS_CORRUPT` | - | 사용자·저장소 `settings.json` 이 JSON·객체가 아니거나 schemaVersion 이 잘못됨. doctor finding | 한 줄 오류(1). doctor 는 0 (`ok: false`) | false | false |
| `SETTINGS_UNREADABLE` | - | 설정 파일이 디렉터리거나 권한이 없음(EISDIR·EACCES 등). 조치는 사유를 따른다: 상위 폴더에 검색(x) 권한이 없으면 그 폴더를 가리키고 `chmod u+rwx <폴더>`, 파일 권한이면 `chmod u+rw <파일>`, 디렉터리면 그 디렉터리를 옮기거나 지운다. 옛 위치(`~/.issue-plugin`) 확인도 같다. doctor finding | 한 줄 오류(1). doctor 는 0 | false | false |
| `SETTINGS_UNWRITABLE` | - | 옛 위치(`~/.issue-plugin`) 설정을 `~/.issue` 로 옮기거나 `gh_env.py` 가 설정을 쓰다가 경로 권한·읽기 전용·파일 충돌·대상 없는 링크(EACCES·EROFS·ENOTDIR 등)로 실패. 경로는 막힌 가장 가까운 폴더이고 권한이면 `chmod u+rwx <폴더>` 를 안내한다 | 한 줄 오류(1) | false | false |
| `SETTINGS_SYMLINK_LOOP` | `INVALID_PATH` | 설정 파일·폴더 링크 순환. doctor finding | 한 줄 오류(1). doctor 는 0 | false | false |
| `SETTINGS_INVALID` | - | 허용되지 않는 값, 상위 키가 객체가 아님. 미설정처럼 다루는 reader(`worktree.layout`, `issue.createMode`, 저장소 `git.baseBranch`)는 `! SETTINGS_INVALID` 경고 뒤 계속한다. doctor finding | 경고만(0) 또는 한 줄 오류(1). doctor 는 0 | false | false |
| `SETTINGS_SECRET` | - | 설정 파일의 credential. doctor finding | 쓰기는 한 줄 오류(1). doctor 는 0 | false | false |
| `SETTINGS_MIGRATION_PENDING` | - | 사용자 설정이 legacy 위치에만 있음. doctor finding(warn). doctor 는 옮기지 않는다 | 0 (`ok` 유지) | true | false |

### Provider (#210)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `PROVIDER_UNAVAILABLE`, `PROVIDER_VERSION_UNSUPPORTED`, `PROVIDER_ENV_UNPREDICTABLE` | 같은 이름 | `issue-start worktree` 실행 전 선택 | 8 (`PROVIDER_HOLD=<code>`) | false | false |
| `PROVIDER_COMMAND_FAILED`, `PROVIDER_EXEC_FAILED`, `ADD_FAILED`, `FETCH_FAILED`, `BASE_UNRESOLVED` | - | 실행 뒤 실패 | 1 | false | 남은 상태가 있으면 true |
| `PROVIDER_TIMEOUT` | `REMOTE_STATE_UNKNOWN` | 같음 | 1 | false | true |
| `JSON_PARSE_FAILED`, `JSON_SCHEMA_UNSUPPORTED` | `OUTPUT_PARSE_FAILED`, `OUTPUT_SCHEMA_UNSUPPORTED` | 같음 | 1 | false | 남은 상태가 있으면 true |
| `PATH_EXISTS` | `PATH_COLLISION` | 같음 | 1 | false | false |
| `POSTCONDITION_FAILED` | `POSTCONDITION_FAILED` | 같음 | 1 | false | true |

### 환경 준비 (#211, #351)

`git.worktrunk.autoSetup` 을 켜거나 `environment` 를 부른 저장소만 낸다. 뜻과 다음 행동은 `skills/issue-start/references/worktree.md` 의 `환경 준비` 표가 정본이다.

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `HOOK_NOT_APPROVED`, `CACHE_DENIED` | `APPROVAL_REQUIRED` | `worktree`(autoSetup)·`environment` 의 `ENVIRONMENT_HOLD=`, `environment.json` 의 `errorCode` | 9 | 승인·철회 뒤 true | false |
| `HOOK_FAILED`, `HOOK_CONFIG_UNSUPPORTED`, `CACHE_FAILED`, `SETUP_ERROR`, `SOURCE_TREE_CHANGED` | - | 같음 | 9 | 원인 해소 뒤 true | false |
| `SETUP_NOT_RUN`, `SETUP_TORN_DOWN` | - | `environment --check` 의 `BEFORE_GATE=`, `capture.mjs` 의 `BEFORE_BLOCKED=`, guard `checks.environmentReady=false` | 9 (guard 는 3) | `environment <n>` 뒤 true | false |
| `SETUP_RUNNING` | `OPERATION_RUNNING` | 같음 | 9 (guard 는 3) | true | false |
| `SETUP_INTERRUPTED` | `PARTIAL_EXECUTION` | 같음 | 9 (guard 는 3) | `environment <n>` 뒤 true | false |
| `SETUP_UNKNOWN` | - | `capture.mjs` 의 `BEFORE_BLOCKED=`, guard | 9 (guard 는 3) | false | false |
| `--approve-cache` 거부(`missing`, `tracked-or-not-ignored`, `outside`, `denied`, `absolute`) | `INVALID_REQUEST` | `environment --approve-cache` | 1 | false | false |
| `해당 승인 없음` (`removed=0`) | `INVALID_REQUEST` | `environment --revoke-hook`·`--revoke-cache` | 1 | false | false |

### issue-merge guard·승인·scheduler (#206, #208, #215)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `MERGE_APPROVAL_REQUIRED`, `CLOSE_APPROVAL_REQUIRED`, `CLEANUP_APPROVAL_REQUIRED`, `CONFLICT_PUSH_APPROVAL_REQUIRED` | `APPROVAL_REQUIRED` | `merge`·`close`·`cleanup`·해소 push 직접 실행, phase | 3 (`held`) | 승인 뒤 true | false |
| `STALE_HEAD`, `STALE_BASE_BRANCH`, `STALE_BASE`, `STALE_CHECKS`, `CLEANUP_APPROVAL_MISMATCH` | `APPROVAL_STALE` | 같음 | 3 | 재승인 뒤 true | false |
| `PREFLIGHT_NOT_CLEAN` | `BASE_MISMATCH` | 같음 | 3 | 해소 뒤 true | false |
| `CI_NOT_SUCCESSFUL`, `CRITIC_BLOCK`, `AUTO_CLOSE_TRIGGER_REMAINS` | - | 같음 | 3 | 원인 해소 뒤 true | false |
| `CLEANUP_TARGET_INVALID` | `INVALID_PATH` | 같음 | 3 | false | false |
| `APPROVAL_STORE_INVALID` | `INVALID_PATH` | `approve`. `samsara/`·`approvals/`·`approval.key` 가 symlink·다른 종류·다른 사용자 소유이거나 키가 32바이트(hex 64자)가 아니다. 실행 명령은 같은 이유로 레코드를 인정하지 않고 `*_APPROVAL_REQUIRED` 의 `rejected[].reason` 에 `approval-store-invalid` 를 남긴다 | 3 | 고친 뒤 true | false |
| `PR_STATE_UNAVAILABLE` | `REMOTE_STATE_UNKNOWN` | 같음 | 3 | true | false |
| `PUSH_NOT_OBSERVED`, `COMMENT_FAILED`, `CLOSE_FAILED` | `REMOTE_STATE_UNKNOWN` | Journal `recovery-required` 로 기록 | 1 | false | true |
| `MERGE_NOT_OBSERVED` | `REMOTE_STATE_UNKNOWN` | 같음 | `gh pr merge` 실패면 1, 성공했지만 merge 를 관측하지 못했으면 0 (`mergeObserved: false`) | false | true |
| `SCHEDULER_CORRUPT`, `SCHEDULER_UNSUPPORTED_SCHEMA`, `SCHEDULER_INVALID_TRANSITION`, `SCHEDULER_ENTRY_NOT_FOUND` | - | `issue-merge schedule` | 2 | false | false |
| `GH_QUERY_FAILED` | `REMOTE_STATE_UNKNOWN` | `issue-merge candidates`·`schedule` | 2 | true | false |
| `ISSUE_STATE_UNAVAILABLE` | `REMOTE_STATE_UNKNOWN` | `issue-merge schedule` 결과의 `errors[]`. 선행 이슈 상태를 조회하지 못했다. 다음 행동이 merge 면 wait 로 바꾼다 | 2 | true | false |

### 상태 조회 (#217)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `RECOVERY_REQUIRED` | `RECOVERY_REQUIRED` | doctor finding (중단된 작업, scheduler 복구 대기) | 0 (`ok: false`) | 분류를 따름 | true |
| `OWNERSHIP_MISMATCH` | `OWNERSHIP_MISMATCH` | doctor finding (한 이슈에 merge 가 아닌 agent 둘 이상) | 0 | false | false |
| `LABEL_STATE_MISMATCH` | - | doctor finding (R-16) | 0 | false | true |
| `REMOTE_STATE_UNKNOWN` | `REMOTE_STATE_UNKNOWN` | doctor finding (트래커 조회 실패) | 0 | true | false |
| `WORKTREE_MISSING`, `SCHEDULER_FAILED`, `OPERATION_RUNNING` | - | doctor finding | 0 | - | false |
| `INVALID_REQUEST` | `INVALID_REQUEST` | 조회 명령 옵션 오류 | 2 | false | false |
| `INVALID_REPOSITORY`, `INTERNAL_ERROR` | `INVALID_REPOSITORY` | 조회 실패 | 1 | false | false |
| `ALREADY_RUNNING`, `AGENT_LOOKUP_FAILED` | `OWNERSHIP_MISMATCH`, `REMOTE_STATE_UNKNOWN` | herdr-orch `start-tab.sh` | 4 | false / true | false |

### agent 띄우기 (#257)

| 내부 코드 | 25장 코드 | 어디서 | exit | retryable | recoveryRequired |
| --- | --- | --- | --- | --- | --- |
| `AGENT_LAUNCH=skipped reason=busy` | `LOCK_TIMEOUT` | `issue-start agent-launch` (같은 이름을 다른 실행이 띄우는 중) | 75 | true | false |
| `AGENT_LAUNCH=skipped reason=launched-since` | - | 같음 (`--observed-at` 뒤에 같은 이름의 launch 기록) | 75 | true | false |
| `AGENT_LAUNCH=error code=<LockError·JournalError 코드>` | 그 코드 | 같음 (lock·Journal 오류, herdr 이름 규칙 위반) | 76 | false | false |
| `AGENT_LAUNCH=error code=INVALID_REQUEST` | `INVALID_REQUEST` | 같음 (이름·`--` 뒤 명령 누락, 알 수 없는 옵션) | 2 | false | false |
| `LAUNCH_IN_PROGRESS` | `LOCK_TIMEOUT` | herdr-orch `start-tab.sh` (agent-launch 75) | 4 | true | false |
| `LAUNCH_LOCK_FAILED` | 그 lock·Journal 코드 | herdr-orch `start-tab.sh` (agent-launch 76) | 4 | false | false |
| `교체 보류 — …` | - | `watchdog.sh` 로그 (agent-launch 75·76) | 감시 계속 | true | false |
| `교체 보류 — … 다시 조회하지 못했다` | `REMOTE_STATE_UNKNOWN` | `watchdog.sh` 교체 모드 (lock 안 `herdr agent get` 이 `agent_not_found` 가 아닌 이유로 실패) | 4, 감시 계속 | true | false |
| `교체 취소 — …` | `OWNERSHIP_MISMATCH` | `watchdog.sh` 교체 모드 (lock 안 재확인에서 살아 있는 오케스트레이터, 이름 붙이기 실패) | 4, 감시 계속 | true | false |

## 기존 exit code 요약

| 스킬 | exit | 뜻 |
| --- | --- | --- |
| issue-start | 1 | `fail()`, 잡히지 않은 예외(Journal·lock), Provider 실행 뒤 실패, 조회 실패 |
| issue-start | 2 | layout 미정, ontology 실패, status 실패, 조회 옵션 오류 |
| issue-start | 3·4·5·6 | guard 실패 · 트래커 인증 · 영향 경로 없음·report-check 형식 · 수동 업로드 필요 |
| issue-start | 7 | 재조정 보류 (`RECOVERY_HOLD=1`) |
| issue-start | 8 | Provider 보류 (`PROVIDER_HOLD=<code>`) |
| issue-merge | 1 | preflight 충돌, resolve 진행 중, merge·push 실패 |
| issue-merge | 2 | unblocked·candidates·schedule 조회 실패와 scheduler·Journal·lock 오류 |
| issue-merge | 3 | guard held (`held: true`, `holdCode`) |
| phase 공통 | 0·1·2·3 | 완료 · 내부 오류 · 잘못된 요청 · held (`schemas/issue-phase/phase-protocol-v1.json`) |
| herdr-orch `start-tab.sh` | 0·2·3·4 | working · 화면 대기 또는 인자 오류(stderr 에 `✗ <원인과 받은 값>`, 빈 줄, `사용법:`. 인자 없음·`--help`·`-h` 는 `사용법:` 부터) · 시작 안 됨 · 이미 붙은 agent, 조회 실패, 같은 이름을 띄우는 중, agent lock 오류 |
| herdr-orch `start-finish.sh` | 0·1·2 | 제출함 · 멈춤 · 다른 세션 stash 대기 또는 인자 오류(stderr 에 `✗ <원인과 받은 값>`, 빈 줄, `사용법:`. 인자 없음·`--help`·`-h` 는 `사용법:` 부터) |
| issue-start `agent-launch` | 감싼 명령의 exit · 75 · 76 · 2 | 실행함 · 실행하지 않음(busy, launched-since) · lock·Journal 오류 · 잘못된 요청 |
| issue-watch `watchdog.sh` | 0 · 2 | 완료 또는 `--rounds` 소진 · 인자·경로 오류와 issue-start·issue-merge 스킬 없음 |

## CLI 출력 규칙

스킬 스크립트(Node CLI, `gh_env.py`, herdr-orch `*.sh`)의 사용법·오류 출력은 아래 규칙 하나를 따른다(#356). node·python 이 없을 때만 도는 `gh-env.sh`·`gh-env.ps1` 폴백은 감지·안내만 하므로 오류 접두어와 모르는 명령 exit 2 만 따른다. 새 명령과 고치는 문구는 이 규칙으로 쓴다.

| 경우 | 스트림 | 형식 | exit |
| --- | --- | --- | --- |
| `--help`·`-h` | stdout | 사용법 전문 | 0 |
| 인자 없음(명령이 필요한 CLI) | stderr | `✗ 명령이 필요하다` 한 줄, 빈 줄, 사용법 | 2 |
| 모르는 명령·옵션, 값이 빠진 필수 인자 | stderr | `✗ 알 수 없는 명령: <값>` 처럼 원인 한 줄, 빈 줄, 사용법 | 2 |
| 실행 중 오류 | stderr | `✗ <원인>` 또는 코드가 있으면 `✗ <CODE>: <원인>` | 명령별 계약(위 표) |
| 경고 | stderr | `! <내용>` | 바뀌지 않는다 |
| 완료 | stdout | `✓ <내용>` | 0 |
| 기계가 읽는 값 | stdout | `KEY=VALUE` 줄 또는 JSON. 접두어를 붙이지 않는다 | 명령별 계약 |

- 예외: herdr-orch `*.sh` 7개(`end-tab`·`handle`·`merge-launch`·`start-finish`·`start-tab`·`watch`·`watch-tab`)의 인자 없음과 `--help`·`-h`, issue-watch `watchdog.sh` 의 `--help`·`-h` 는 원인 줄 없이 stderr 에 사용법만 내고 exit 2 다. #356 완료 기준 3 이 이 동작을 정했다. 예외는 이 두 경우뿐이다. 그 밖의 인자 오류(모르는 옵션, 값이 빠지거나 잘못된 인자, 개수가 맞지 않는 위치 인자)는 위 표대로 `✗ <원인과 받은 값>`, 빈 줄, 사용법, exit 2 다(#356 QA cycle 5). 사용법 머리말 `사용법:` 과 herdr 호출 0회는 두 경우 모두 따른다.
- 사용법 머리말은 `사용법:` 이다. `Usage:` 와 `ERROR:` 접두어는 쓰지 않는다.
- 원인 문장에는 받은 값을 그대로 보여 준다. 값이 없으면 `undefined` 가 아니라 무엇이 필요한지와 가능한 값을 쓴다(예: `상태가 필요하다 (가능: open|plan|in-process|review|close)`).
- V06① 의 잘못된 값은 허용값·숫자 범위를 말하며 브랜치 이름 형식 검사는 issue-start base·worktree 에만 둔다(#356 QA cycle 6 오케스트레이터 결정).
- 빈 문자열 값은 값이 빠진 것으로 본다. `--base ''` 는 기본값으로 진행하지 않고 `--base` 의 값이 빠진 인자 오류(exit 2)다. 셸 스크립트의 값 옵션과 위치 인자도 같다. 빈 값을 정당하게 받는 옵션은 없다(#356 QA cycle 5, `.issue/356/evidence/qa7/value-empty-sweep.sh`).
- 쉼표 목록 값의 빈 항목(`850,` 같은)은 건너뛰며 목록 전체가 비면 값 누락이다(#356 QA cycle 6 오케스트레이터 결정).
- 외부 CLI 오류 문장은 출력·기록 전에 가린다. gh·git·curl 의 stderr 는 실행기(`tools/shared/issue-exec.mjs` 의 `run()`, 스킬별 실행 함수)가 가린 뒤 돌려주므로 stdout·stderr·JSON·Journal 어디에 옮겨도 가린 값이다(#356 QA cycle 5).
- 가림 적용 범위: 외부 CLI 오류 문장과 원인 문장에 되돌려 보이는 받은 값은 같은 범위를 가린다. 이름이 민감한 환경변수(`TOKEN`·`SECRET`·`PASSWORD`·`API_KEY`·`CREDENTIAL`·`PRIVATE_KEY`·`AUTH` 등)의 값, 이름이 민감한 `NAME=값` 의 값, 알려진 토큰 형식(gh·GitHub·Slack·AWS·OpenAI·Anthropic·Google API 키, JWT, PEM 개인 키), `Bearer <값>`·`token <값>`, URL 의 `user:password@` 다. Node CLI 는 `tools/shared/issue-redact.mjs` 의 `redact()`, herdr-orch `*.sh` 와 issue-watch `watchdog.sh` 는 `tools/shared/issue-redact.sh` 의 `shown()` 을 쓴다. 가린 자리는 `[REDACTED]` 다.
- 받은 값 가림은 오류·원인 문장과 외부 CLI 오류 문장에 적용하고 watchdog 의 회차 상태 줄·로그 줄은 대상 밖이다(#356 QA cycle 6 오케스트레이터 결정).
- 예외: 설정 파일(`~/.issue/settings.json`, 저장소 `.issue/settings.json`) 검증 메시지는 받은 값을 보이지 않는다. 잘못된 타입의 값 안에 credential 이 섞일 수 있어 키 경로와 기대 타입만 쓴다(`worktree: 객체여야 한다`). 허용값 목록이 있는 문자열 필드는 오타를 찾도록 값을 보인다(`"jria" 는 허용되지 않는다`)(#355).
- Node 의 원문 오류(`ENOENT`, JSON 파싱 오류, 스택)를 그대로 내지 않는다. 어느 입력이 왜 안 되는지 한 줄로 바꿔 쓴다.
- 문장은 해라체로 끝낸다(`…이 필요하다`, `…하지 않았다`). 한 메시지 안에서 해라체와 합니다체를 섞지 않는다.
- 해라체 적용 범위(#356 QA cycle 2): 모든 스킬 스크립트(`skills/*/scripts/` 의 `*.mjs`·`*.sh`·`*.py`·`*.ps1`)와 `tools/shared/*.mjs` 의 사용자 문구는 합니다체가 0곳이다. 남기는 합니다체 문구는 없다. 집계는 테스트·주석을 빼고 문자열 리터럴 안에서 `니다`(`아니다` 제외)·`세요`·`니까` 로 끝나는 말을 센다(`.issue/356/evidence/qa2-repro.mjs` V06⑤). 오케스트레이터에게 보내는 watchdog 프롬프트도 같은 규칙을 따른다.
- 예외: `issue-merge deps --facts <파일>` 이 그 파일을 읽지 못하거나 JSON 이 아니면 exit 1 이다(`✗ --facts 파일이 없다: <파일> (ENOENT)`, `✗ --facts 파일이 JSON 이 아니다: <파일>`). exit 2 는 의존 그래프 판정(순환·missing·조회 실패)에만 쓴다. Node 원문 대신 원인과 오류 코드만 괄호로 보인다.
- phase API(`phase --request`)도 같은 접두어를 쓴다: `✗ <CODE>: <원인>`. `CODE` 는 기계가 읽는 값이라 영어 그대로 두고 원인은 한국어로 쓴다.
