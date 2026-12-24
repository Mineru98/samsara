# 11. Architecture Decision Records

설계 30장의 ADR-001~017 을 현재 코드에 비추어 검토했다. 이슈 #194 의 범위는 ADR-001~014 이고, 015~017 은 같은 형식으로 상태만 적었다. 각 ADR 은 설계 30장의 열 가지 항목(Context, Problem, Considered Alternatives, Decision, Rationale, Trade-offs, Risks, Compatibility Impact, Validation Method, Status)을 갖는다.

Status 값은 세 가지다. `accepted` 는 채택해 구현과 테스트가 있는 것이다. `proposed` 는 방향은 맞지만 아직 구현으로 확인하지 못한 것이다. `deferred` 는 지금 필요하지 않은 것이다. 처음 판은 기준선 분석(#194) 결과였다. #219 에서 0.4.0 구현이 모두 들어온 main `888cb27` 의 코드와 대조해 달라진 결정과 근거를 고쳤다. 각 결정이 어느 테스트로 확인되는지와 그 테스트의 실행 결과는 [16](16-test-status-report.md), 구조 점검은 [22](22-complexity-review.md) 에 있다.

---

## ADR-001 Native Git Default Provider

- **Context**: 모든 워크트리 작업이 `git worktree` 로 동작한다(`cmdWorktree`, `cmdCleanup`). 사용자 환경에 Worktrunk 는 없다(이 기계에도 `wt` 미설치).
- **Problem**: Provider 를 도입할 때 기본값을 무엇으로 둘지.
- **Considered Alternatives**: ① native 기본 ② auto(설치되어 있으면 worktrunk) ③ worktrunk 기본.
- **Decision**: ① native 를 기본으로 둔다. `auto` 는 사용자·저장소 설정으로 명시했을 때만 쓴다.
- **Rationale**: 설계 5.4. 워크트리 생성·base 판별 경로는 기존 테스트 16건(`issue-start-base.test.mjs` 8건, `issue-start.test.mjs` 8건)이 native git 으로 검증한다([08](08-baseline-test-report.md)). auto 를 기본으로 두면 같은 저장소가 기계마다 다르게 동작한다.
- **Trade-offs**: Worktrunk 의 hook·백업 기능을 쓰려면 사용자가 설정해야 한다.
- **Risks**: 없음(현재 동작 유지).
- **Compatibility Impact**: 없음.
- **Validation Method**: Worktrunk 가 없는 환경에서 기준선 테스트 전체가 통과한다. Provider 추출 뒤에도 `WORKTREE_PATH`/`BRANCH`/exit 2·5 가 같다.
- **Status**: accepted.

## ADR-002 Worktrunk Optional Execution Adapter

- **Context**: Worktrunk v0.83.0 은 생성, 재사용, 조회, 브랜치 보존 제거, JSON 출력을 제공한다. dry-run 은 `switch`/`remove` 에 없고 `--path` 는 experimental 이다([04](04-worktrunk-capability-matrix.md)).
- **Problem**: Worktrunk 에 무엇을 맡길지.
- **Considered Alternatives**: ① 워크트리 실행만 위임 ② 경로·hook·merge 까지 위임 ③ 도입하지 않음.
- **Decision**: ① 실행(생성·제거·조회)만 위임한다. 경로 결정, dry-run 계획, postcondition 검증, merge 는 SAMSARA 에 남긴다. `switch` 와 `remove` 에는 `--no-hooks` 와 `--format=json` 을 주고, `list` 에는 `--format=json` 을 준다. `switch` 는 `--no-cd` 와 SAMSARA 가 정한 `--path` 를, `remove` 는 `--foreground` 와 `--no-delete-branch` 를 더한다(`worktree-provider.mjs` `worktrunkProvider`). `--foreground` 는 백그라운드 제거가 기본인 `remove` 에만 있는 옵션이다(R-23).
- **Rationale**: 설계 14.10. `wt merge` 는 로컬 merge 라서 SAMSARA 의 PR 기반 merge 거버넌스와 맞지 않는다.
- **Trade-offs**: Worktrunk 의 경로 템플릿과 hook 을 쓰지 못한다. 승인된 setup 은 #211 이 SAMSARA 쪽에서 연다(ADR-011). Worktrunk 호출의 `--no-hooks` 는 그대로다.
- **Risks**: R-22, R-23, R-24.
- **Compatibility Impact**: 선택 기능이라 기본 사용자에게는 없음.
- **Validation Method**: #207 에서 실제 CLI 로 capability 를 판정한다. #210 Provider 계약 테스트를 native·worktrunk 양쪽에서 같은 기대값으로 돌린다(`worktree-provider.test.mjs`, `issue-start-worktree.test.mjs`). 실제 `wt` 사례는 `SAMSARA_TEST_WT` 를 줄 때만 돈다. #219 에서 v0.83.0(aarch64 musl)으로 모두 실행했다([16](16-test-status-report.md) T02·T03·T15·T46·T47·T62).
- **Status**: accepted (#207, #210). 다른 플랫폼 빌드의 `wt` 로는 돌려 보지 않았다.

## ADR-003 GitButler Reference-only Integration

- **Context**: GitButler release/0.23.5 는 FSL-1.1-MIT 다. Parallel Branch 와 `gitbutler/workspace` 는 "이슈 하나 = 브랜치 하나 = 워크트리 하나" 계약과 충돌한다([05](05-gitbutler-reference-analysis.md), [06](06-license-analysis.md)).
- **Problem**: GitButler 를 어떻게 활용할지.
- **Considered Alternatives**: ① 실행 계층으로 도입 ② 코드 일부 차용 ③ 공개 문서 개념만 참고.
- **Decision**: ③.
- **Rationale**: ①은 브랜치·HEAD 기반 계약을 깨고, ②는 MIT 재배포와 충돌한다.
- **Trade-offs**: oplog 같은 기능을 직접 구현해야 한다(#203 범위로 최소화).
- **Risks**: R-25.
- **Compatibility Impact**: 없음.
- **Validation Method**: 0.4.0 PR 에 GitButler 코드나 의존성이 없는지 리뷰한다. 참고한 개념은 문서 URL 로만 인용한다.
- **Status**: accepted.

## ADR-004 Control Plane and Execution Boundary Separation

- **Context**: phase API 는 판정만 하고 실행 하위 명령은 판정 없이 실행된다(07 D). 정책과 실행이 `cmdWorktree` 한 함수에 섞여 있다(07 A).
- **Problem**: 정책과 실행을 어디서 나눌지.
- **Considered Alternatives**: ① 새 실행 프레임워크(gateway 프로세스) ② 실행 명령이 phase 판정 함수를 사전 검사로 부르기 ③ 현상 유지.
- **Decision**: ②. 워크트리는 계획(순수)과 실행(Provider)으로 나눈다.
- **Rationale**: 판정 로직은 이미 있다. 설계 8장 "별도의 중복 실행 프레임워크를 만들지 않는다".
- **Trade-offs**: phase 와 실행 명령이 같은 함수를 공유해야 하므로 공통 모듈 정리(#196)가 먼저다.
- **Risks**: R-20, R-21.
- **Compatibility Impact**: 실행 명령의 사전 검사가 늘어난다. 기존 호출이 held 될 수 있다.
- **Validation Method**: 직접 호출 재현(`close --issue` 를 phase 없이 실행)이 held 로 바뀌는지 테스트한다(`issue-merge-guard.test.mjs` T42). 기준선의 merge 테스트 38건은 지금 `issue-merge-*.test.mjs` 안에 그대로 있고 통과한다([16](16-test-status-report.md) T39).
- **Status**: accepted.

## ADR-005 Operation Journal instead of Global ACID Transaction

- **Context**: 여러 상태(L/R/T)를 바꾸는 단계가 있고 중간 실패 기록이 없다([03](03-git-workflow-execution-map.md) 원자성 표). Git 과 GitHub 을 묶는 트랜잭션은 불가능하다.
- **Problem**: 부분 실패를 어떻게 다룰지.
- **Considered Alternatives**: ① 전역 트랜잭션 흉내(2PC) ② 작업별 journal + 실제 상태 재조정 ③ 현상 유지(매번 실제 상태에서 추론).
- **Decision**: ②. journal 은 의도와 단계만 기록하고, 판정은 실제 상태로 한다.
- **Decision (journal, #203)**: 구현은 `tools/shared/issue-journal.mjs` 다(사본은 `scripts/build-shared-modules.mjs` 가 만든다). 작업 하나가 레코드 하나이고, 상태는 `requested`, `prepared`, `running`, `completed`, `failed`, `interrupted`, `recovery-required`, `compensating`, `compensated`, `cancelled` 다. 허용 전이는 `TRANSITIONS` 표 하나가 정하고 표에 없는 전이는 `JOURNAL_INVALID_TRANSITION` 이다. 전이는 넘겨받은 레코드가 아니라 디스크에 기록된 상태를 기준으로 판정한다. `failed` 는 외부 변경이 없었다고 확인된 실패에만 쓴다. 실행 단계에 들어간 뒤 실패하면 실제 상태를 다시 관측해 변화가 없으면 `failed`, 일부가 남았으면 `recovery-required`, 관측하지 못하면 `interrupted` 로 남긴다. `process.exit` 나 잡히지 않은 예외로 끝나면 `running` 은 `interrupted`, 그 앞 단계는 `failed`(`PROCESS_EXITED`)로 닫는다. SIGKILL·SIGINT·SIGTERM 은 `exit` 이벤트를 거치지 않아 `running` 으로 남고 재조정(#205)이 다룬다. `status` 는 기록한 상태, `observedState` 는 기록 시점의 관측(branch 존재, 워크트리 등록, 경로 존재, HEAD)이다. 둘이 어긋나면 실제 Git 상태가 맞다. journal 은 승인 여부를 정하지 않는다. 첫 연결은 `issue-start worktree` 의 생성 경로다. dry-run 과 기존 워크트리 재사용은 기록하지 않는다. 생성 전 기록(시작·`running` 전이)이 실패하면 아무것도 만들지 않고 멈추고, 생성 뒤 결과 기록이 실패하면 경고만 내고 `.issue/<번호>/` 복사 등 나머지 준비를 이어 간다.
- **이벤트 메타데이터 (#203, 설계 21.2)**: 별도 이벤트 저장소를 두지 않는다. 레코드의 `history[i]` 하나가 이벤트 하나다. `eventId` = `<operationId>#<i>`, `timestamp` = `history[i].at`, `eventType` = `OPERATION_<STATUS>`, `status`·`errorCode` = `history[i]` 값, `correlationId` = `idempotencyKey`, `headSha` = `headAfter`, `baseSha` = `expectedBaseSha`, 나머지(`repositoryId`, `issueId`, `operationId`, `provider`, `branch`, `worktreePath`)는 레코드 필드를 그대로 쓴다. `agentId` 는 아직 쓰는 곳이 없어 기록하지 않는다.
- **Decision (재조정, #205)**: 구현은 `tools/shared/issue-recovery.mjs` 다. 끝나지 않은 레코드(`requested`, `prepared`, `running`, `interrupted`, `recovery-required`)를 실제 상태로 `not-executed`, `partially-executed`, `already-completed`, `externally-modified`, `conflicting-state`, `unknown-state` 로 나눈다. 처리기는 작업별이다. 워크트리 생성은 브랜치, 워크트리 등록, 경로, HEAD(`expectedBaseSha` 대조), 사용자 변경(`git status`), `.issue/<n>/` 복사 여부를 본다. 설정 갱신은 기대 값이 파일에 있는지 보고, 읽을 수 없는 파일은 덮지 않는다. 범용 rollback 은 없다. Journal 정리는 `already-completed` → `completed`(`RECONCILED`), `not-executed` → `failed`(`recovery-required` 면 `cancelled`), 보류 → `recovery-required` 이고 `unknown-state` 는 쓰지 않는다. `partially-executed` 는 `--recover` 승인이 있을 때만 남은 단계를 이어서 하고, 끝나면 옛 레코드를 `completed`(`RECOVERED`)로 닫는다. 나머지 보류는 승인이 있어도 진행하지 않는다(exit 7, `RECOVERY_HOLD=1`). `issue-start worktree` 는 재조정부터 결과 기록까지 `issue` lock 안에서 해서, 남은 `running` 레코드가 살아 있는 프로세스의 것이 아님을 보장한다. 생성의 `completed` 는 `.issue/<n>/` 복사 뒤에 기록한다. 그래서 `completed` 기록이 실패한 뒤 정상 종료해 `interrupted`(`PROCESS_EXITED`)가 남아도 다음 실행이 `already-completed` 로 닫는다. 워크트리 정리(`issue-merge cleanup`, #263)는 lock 안에서 같은 워크트리 경로의 끝나지 않은 `worktree-cleanup` 레코드를 먼저 분류한다. `running` 전에 멈춘 레코드는 제거를 시작하지 않았으므로 `not-executed` 다. 그 밖에 워크트리가 그대로면 `not-executed`(커밋하지 않은 변경이 있으면 `externally-modified`), 워크트리 등록과 경로가 모두 없으면 `partially-executed`(`delete-branches`), 둘 중 하나만 남았으면 `conflicting-state` 다. 보류는 `CLEANUP_RECOVERY_REQUIRED`(exit 3)이고, `partially-executed` 는 `--recover` 로 로컬 `-d`·원격 조건부 삭제만 이어서 하고 옛 레코드를 `completed`(`RECOVERED`)로 닫는다.
- **Rationale**: 현재 재실행 방식(③)은 이미 실제 상태 기반이다. 무엇을 하다 멈췄는지만 빠져 있다. 설계 5.3 의 이중 정본 금지.
- **Trade-offs**: journal 이 낡아도 무해하도록 설계해야 한다.
- **Risks**: R-26.
- **Compatibility Impact**: 새 파일만 추가된다.
- **Validation Method**: 각 단계 중간에 프로세스를 죽이는 장애 주입 테스트를 돌린다. 재실행이 같은 최종 상태로 수렴하는지 본다(설계 12장).
- **Status**: accepted.

## ADR-006 Git Common Directory-based Local State

- **Context**: 저장소 설정 위치 계산이 세 방식(첫 worktree, common dir, toplevel)이다(07 F, R-14).
- **Problem**: journal, lock, 설정이 어느 위치를 기준으로 할지.
- **Considered Alternatives**: ① 주 체크아웃(`git worktree list` 첫 항목) ② `git rev-parse --git-common-dir` ③ 각 워크트리 toplevel.
- **Decision**: ② 를 기준으로 한다. 기존 `<main checkout>/.issue/settings.json` 은 읽기 호환을 유지한다.
- **Decision (lock, #202)**: 저장소 범위 lock(`repository`, `shared-settings`, `issue`, `worktree`, `agent`(#257), `git-admin`)은 `<git-common-dir>/samsara/locks/` 에 둔다. 사용자 홈 설정(`~/.issue/settings.json`)을 보호하는 `global-user-settings` 만 `<home>/.issue/locks/` 에 둔다. 구현은 `tools/shared/issue-lock.mjs` 이며 `repoIdentity` 가 `git rev-parse --path-format=absolute --git-common-dir` 를 realpath 로 정규화한다. lock 파일은 누가 잡고 있는지만 적고 진척 판정 정본이 되지 않는다. issue-watch 상태(`<repo>/.issue/watchdog/`)와 경로가 겹치지 않는다.
- **Decision (journal, #203)**: journal 은 `<git-common-dir>/samsara/journal/<operationId>.json` 에 작업마다 파일 하나로 둔다. 위치는 lock 과 같은 `repoIdentity` 로 정하므로 주 체크아웃과 모든 linked worktree 가 같은 journal 을 읽는다. 작업 하나는 시작한 프로세스만 쓰므로 공유 쓰기 대상이 없고 lock 을 쓰지 않는다. 쓰기는 같은 디렉터리 임시 파일(`O_EXCL`, 0600) → fsync → rename → 디렉터리 fsync 로 원자적이다. 본문에 sha256 `checksum` 을 넣어 잘린 파일·변조를 `JOURNAL_CORRUPT` 로, 다른 `schemaVersion` 은 `JOURNAL_UNSUPPORTED_SCHEMA` 로 구분한다. 디렉터리는 0700 이고 `samsara/`·`journal/` 이 symlink 거나 다른 사용자 소유면 `JOURNAL_UNSAFE_PATH` 로 멈춘다. 레코드는 `O_NOFOLLOW` 로 읽는다. 스키마에 없는 필드는 받지 않고, 외부 출력이 들어가는 `errorSummary`·`observedState` 에서 민감한 이름의 환경변수 값, GitHub·Slack 토큰 형식, `Bearer`/`token` 값, URL 자격증명을 가린다. 보존은 끝난 작업만 대상으로 30일 경과분과 최근 200개 밖을 지우고, 진행·복구 대기 작업과 읽지 못한 파일은 남긴다. 죽은 쓰기가 남긴 임시 파일은 1시간 뒤 지운다. 데이터베이스나 상주 프로세스는 두지 않는다.
- **Rationale**: bare 저장소와 링크된 워크트리에서도 하나로 정해진다. 이미 issue-review 가 이 방식이다.
- **Decision (설정, #204·#262)**: ② 는 lock·journal·승인 레코드·scheduler 에만 적용한다. 저장소 설정은 옮기지 않는다. 일반 저장소는 주 체크아웃의 `.issue/settings.json`, 주 체크아웃이 없는 bare 저장소만 `<git-common-dir>/samsara/settings.json` 이다(ADR-019, `issue-settings.mjs` `projectSettingsPath`).
- **Trade-offs**: 사용자가 파일을 찾기 어렵다(`.git` 아래). 그래서 사람이 고치는 설정은 주 체크아웃에 남겼다.
- **Risks**: 없음. 설정 위치를 바꾸지 않아 이관 경로가 필요 없다.
- **Compatibility Impact**: 없음.
- **Validation Method**: 주 체크아웃, 링크된 워크트리, 하위 디렉터리, bare 저장소에서 같은 경로가 나오는지 테스트한다(`issue-lock.test.mjs`, `issue-journal.test.mjs`, `issue-settings.test.mjs` R-14).
- **Status**: accepted (#202, #203, #204).

## ADR-007 Local Lock and Remote Enforcement Separation

- **Context**: lock 이 없다. 원격 보호는 GitHub(`--match-head-commit`, `--force-with-lease`, 브랜치 보호)에 기댄다.
- **Problem**: 로컬 lock 이 원격 경쟁까지 막는다고 가정할지.
- **Considered Alternatives**: ① 로컬 lock 으로 전부 막기 ② 로컬 lock 은 같은 기계의 동시 실행만 막고, 원격은 조건부 연산으로 막기.
- **Decision**: ②.
- **Scope (#202)**: `tools/shared/issue-lock.mjs` 는 같은 기계에서 SAMSARA 프로세스끼리의 동시 실행만 막는다. GitHub 쪽 전역 lock 이 아니다. 다른 clone, 다른 머신, 사용자 터미널, 다른 에이전트 하네스, 외부 Git 클라이언트, GitHub 웹 UI·Actions 는 이 lock 을 모른다. 원격 경쟁은 `--match-head-commit`, `--force-with-lease`, 브랜치 보호로 막는다.
- **Lock 계약 (#202)**: 획득은 소유자 기록을 다 쓴 임시 파일을 `link` 하는 원자 연산이다. 여러 lock 은 `global-user-settings` → `repository` → `shared-settings` → `issue` → `worktree` → `agent`(#257) → `git-admin` 순서(같은 범위는 id 순, issue 는 번호 순)로 잡고, 같은 실행 흐름(동기 중첩·async 콜백)에서 이미 잡은 것보다 앞선 순위를 다시 잡으면 `LOCK_ORDER_VIOLATION` 이다. 회수는 소유 프로세스가 없거나(PID 미존재·zombie) 같은 PID 의 시작 시각이 다를 때(PID 재사용)만 하고, 소유자 토큰을 물려받은 자식 프로세스가 남아 있으면 회수하지 않는다. 다른 host, 깨진 기록, 시작 시각을 읽을 수 없는 경우는 `LOCK_OWNER_UNKNOWN` 으로 보류한다. 기한이 지나면 `LOCK_TIMEOUT`(scope, id, path, owner, ownerState, waitedMs)을 던진다. API 는 콜백 동안만 잡는 `withLocks` 하나라서 사용자 승인 대기·에이전트 추론 중에 lock 이 남지 않는다. 자식 프로세스 스캔은 Linux `/proc` 에서만 한다. 그 밖의 플랫폼에서 소유자가 죽은 lock 은 `LOCK_OWNER_UNKNOWN` 으로 보류된다. `git-admin`(#263)은 가장 안쪽 범위다. Git 공용 디렉터리(`.git/config`, 워크트리 등록, fetch 가 훑는 ref)를 바꾸는 git 명령 구간만 잡는다. Provider 생성의 받아오기~postcondition, Provider 제거의 재확인~postcondition, cleanup 의 `git branch -d` 가 대상이다. #320 에서 나머지 지점도 옮겼다. evidence-mirror 의 받아오기·임시 워크트리·임시 브랜치, sync-base 의 받아오기~rebase, issue-merge `base-tree`·`preflight` 시험 워크트리(만들기~지우기)·`resolve`·`merge` 의 받아오기, issue-end `context` 의 받아오기와 `pure-tree`, `branch-push` 의 받아오기와 upstream 기록, issue-start `base --set` 의 받아오기다. 네트워크 push 는 lock 밖에서 한다. 원격 이름으로 push 하면 git 이 lock 밖에서 원격 추적 ref 와 `.git/config` 를 바꾸고, git 2.43 에는 그 갱신만 끄는 방법이 없다(`-c remote.<name>.fetch=` 빈 값·추가 refspec·환경변수·음수 refspec 모두 실측에서 효과 없음). 그래서 `pushTracked` 는 `git remote get-url --push --all` 의 모든 URL 로 보내고, 원격 이름 push 와 같게 URL 마다 pre-push 훅을 `<remote> <url>` 인자와 같은 입력(`<local ref> <local sha> <remote ref> <remote sha>`)으로 먼저 실행한 뒤 `--no-verify` 로 push 하며, `remote.<name>.receivepack`·`proxy`·`proxyAuthMethod` 를 넘긴다. 성공하면 원격 추적 ref 만 lock 안에서 push 전에 읽은 값을 기대값으로 `update-ref <new> <old>`(삭제는 `update-ref -d <ref> <old>`) 비교 갱신한다. 그 사이 lock 을 모르는 사용자 fetch 가 값을 바꿨으면 덮지 않고 `trackingError` 로 알린다. 다른 fetch 가 이미 push 한 값으로 맞춰 놓았으면 알리지 않는다. 훅 입력은 git 처럼 최신 상태이거나 push 전에 거부될 ref(낡은 lease, force 없는 non-fast-forward)를 뺀다. branch-push 의 upstream 기록(`branch.<b>.remote`·`merge`)도 lock 안이다. 기본 fetch refspec 이 아니거나 lock 을 잡지 못하면 push 를 실패로 보고하지 않고(`trackingError`, branch-push 는 `upstreamError`) 다음 받아오기가 맞춘다. sync-base 는 받아 온 `origin/<base>` 위로 `git rebase --fork-point` 한다. `pull` 로 다시 받아오면 막는 파일을 살핀 뒤에 push 된 커밋이 섞이기 때문이다. 받아오기가 실패하면 낡은 ref 로 rebase 하지 않고 `skipped: error` 로 알린다. `checkBasePaths` 는 Provider 생성의 `beforeCreate` 에서만 불려 이미 구간 안이다. `evidenceUrls` 는 `ls-remote` 만 써서 로컬 ref 를 바꾸지 않는다. 워크트리 목록 읽기(`git worktree list`)는 lock 밖에 둔다. 긴 받아오기 동안 모든 읽기가 막히기 때문이다. 대신 lock 안의 `worktree add/remove` 가 반쯤 쓰거나 반쯤 지운 `.git/worktrees/<x>/` 를 읽어 명령 전체가 실패하는 경우(`failed to read .git/worktrees/<x>/commondir`, #320 실측. 지우는 중이면 `Invalid path '.git/worktrees/<x>'`, #333 실측)만 `readWorktreeList`(`issue-lock.mjs`)가 1초 동안 50ms 간격으로 다시 읽는다(호출자가 timeout 을 주면 그 값이 재시도를 합친 기한). 그 밖의 실패는 그대로 조회 실패로 돌려준다. 이 구간이 겹치면 Git 자체가 `could not lock config file .git/config` 나 `bad object worktrees/<x>/HEAD` 로 실패한다(병렬 10개 생성 5회 중 3회, 실측). 하나의 저장소라는 공유 대상은 나눌 수 없어 직렬화한다. 안에 원격 fetch 가 들 수 있어 기본 대기 기한이 120초다(다른 범위 10초). 안에서 `git-admin` 을 잡는 바깥 lock(`issue-start worktree` 의 `issue`, `cleanup` 의 `issue`·`worktree`)을 기다리는 쪽도 같은 기한(`GIT_ADMIN_TIMEOUT_MS`)을 쓴다. 기한을 넘기면 `LOCK_TIMEOUT` 으로 아무것도 바꾸지 않고 멈춘다.
- **보강 (#289)**:
  - 같은 이벤트 루프(같은 pid·threadId)가 이미 쥔 키를 다른 async 흐름이 요청하면 기다리지 않고 바로 `LOCK_HELD_IN_PROCESS`(scope, id, path, owner, ownerState, waitedMs)를 던진다. `withLocks` 는 동기로 기다리므로 그 대기 동안 이벤트 루프가 멈춰 소유 흐름이 절대 끝나지 않는다. 판정은 메모리가 아니라 소유자 기록으로 해서, 같은 프로세스에 모듈 사본이 둘 로드돼도 같다. 다른 worker thread 는 이벤트 루프가 따로 돌므로 기존처럼 기다린다. `LOCK_TIMEOUT` 을 재사용하지 않은 것은 호출자가 "나중에 다시 시도" 와 "이 흐름이 끝나기를 await 해야 함" 을 구분해야 하기 때문이다.
  - 자식 표식은 프로세스 단위가 아니라 lock 단위다. `SAMSARA_LOCK_OWNERS` 에는 지금 쥔 lock 들의 기록 token 이 들어가고, 놓을 때 그 token 만 뺀다. lock A 를 쥔 동안 띄운 자식은 lock B 의 회수를 막지 않는다. 같은 시점에 다른 async 흐름이 쥔 lock 의 token 도 함께 물려받는 것은 보수적 방향(회수를 늦춤)이라 허용한다. 기록의 `processToken` 필드는 없애고 기록 version 을 2 로 올렸다. version 1 기록은 자식 표식 의미가 달라 확인할 수 없는 소유자(`LOCK_OWNER_UNKNOWN`)로 본다.
  - 회수 claim(`<lock>.reclaim-<소유자 token>`)을 잡은 회수자가 죽어 claim 이 남으면, 다음 회수자가 같은 claim 방식으로 그 claim 을 회수하고 이어서 lock 을 회수한다. claimant 를 확인할 수 없으면 `LOCK_OWNER_UNKNOWN` 으로 보류하고 오류의 `claim` 에 그 경로를 담는다.
  - lock 디렉터리(`<git-common-dir>/samsara/`, `locks/`, 사용자 범위는 `~/.issue/locks/`)가 symlink·디렉터리 아님·다른 사용자 소유면, 또는 lock·claim 파일이 symlink 면 `LOCK_UNSAFE_PATH`(scope, path)로 멈춘다(#264, T37). 링크 대상에 lock 을 만들거나 대상 파일의 기록으로 소유자를 판정하지 않기 위해서다. `~/.issue` 자체를 dotfiles 로 링크한 설정은 그대로 따른다. Journal 의 `JOURNAL_UNSAFE_PATH` 와 같은 규칙이다.
  - lock 을 잡은 프로세스는 같은 lock 이름으로 시작하는 잔여 파일을 치운다. 소유자가 죽은 `.tmp` 기록은 지우고, 회수자가 죽은 claim 은 회수 방식으로 지운다. 소유자가 살아 있거나, 확인할 수 없거나, 아직 쓰는 중이라 읽을 수 없는 파일은 두며 #217 doctor 가 보고한다. doctor 가 보는 파일은 `*.lock`, `*.lock.reclaim-<token>`(중첩 가능), `*.lock.<token>.tmp` 세 종류다.
  - child-alive 대기 중에는 마지막에 찾은 자식 pid 를 먼저 확인해 poll 마다 `/proc` 전체를 훑지 않는다.
  - **비 Linux 결정**: macOS·Windows 에서 자식 생존 확인은 지원하지 않고, 소유자가 죽은 lock 을 `LOCK_OWNER_UNKNOWN` 으로 보류하는 현재 동작을 유지한다. 근거: ① 다른 프로세스의 환경변수를 읽는 방법이 macOS 에서는 `ps -E` 뿐인데, 다른 사용자·SIP 보호·hardened runtime 프로세스는 환경을 보여 주지 않아 자식을 놓치면 살아 있는 작업을 "죽음" 으로 잘못 판정한다. 잘못된 쪽이 회수(중복 실행)라서 설계 13.4 "소유자 확인 불가면 강제 해제하지 않는다" 와 충돌한다. ② Windows 는 다른 프로세스 환경을 읽는 표준 명령이 없다. ③ 이 저장소에는 macOS·Windows 테스트 환경(CI)이 없어 T27·T53 을 그 플랫폼에서 검증할 수 없다. 검증할 수 없는 회수 경로를 넣는 것보다 보류가 안전하다. 보류된 lock 은 #217 doctor 가 보고하고 사람이 소유자 상태를 확인한 뒤 지운다. macOS CI 가 생기면 `ps -E` 경로를 테스트와 함께 다시 검토한다.
- **보강 (#301)**: 비 Linux 보류가 설정 쓰기를 막지 않게 한다. 설정 쓰기가 강제 종료되면 macOS·Windows 에서 lock 이 남아 이후 모든 설정 쓰기와 세션 시작 훅이 기한(10초)을 다 기다린 뒤 실패했다.
  - `withLocks(..., { brief: true })` 는 콜백이 짧고 자식 프로세스를 띄우지 않는다는 호출자 선언이다. `updateSettingsFile` 만 쓴다. brief lock 은 token 을 `SAMSARA_LOCK_OWNERS` 로 내보내지 않고 기록에 `brief: true` 를 남긴다. 물려받은 자식이 정의상 없으므로, 소유 PID 미존재·zombie·시작 시각 불일치로 판정한 소유자는 자식 스캔 없이 회수한다. 위 비 Linux 결정의 근거 ①(환경을 읽지 못해 자식을 놓침)은 자식이 없는 lock 에는 해당하지 않는다. `brief` 가 없는 기록(이전 버전, 다른 범위)은 기존 판정 그대로다.
  - brief 요청자가 확인할 수 없는 소유자를 만났고 그 lock 파일이 요청자 기한보다 오래됐으면 기다리지 않고 바로 `LOCK_OWNER_UNKNOWN` 을 던진다. 지우지는 않는다. Windows 처럼 시작 시각을 읽지 못하는 플랫폼의 PID 재사용, 다른 host, 깨진 기록이 여기에 해당한다. 방금 잡힌 lock 은 살아 있는 쓰기일 수 있어 기존처럼 기한까지 기다린다.
  - `LOCK_OWNER_UNKNOWN` 메시지는 소유자와 지울 파일(lock 또는 회수 claim)을 한 줄로 알린다. check-cli 훅은 이 경우 같은 안내를 보여 준다.
- **보강 (#257, agent 범위)**: herdr agent 를 띄우는 확인-생성 구간은 `agent` 범위 lock(id = herdr agent 이름, 순위 `worktree` 다음·`git-admin` 앞)으로 묶는다. 실행은 `issue-start agent-launch <name> -- <명령>` 하나다. herdr-orch `start-tab.sh`(issue-create 의 herdr 착수도 같은 스크립트)와 watchdog 교체 오케스트레이터가 쓴다. 다른 lock 과 함께 잡지 않고, 기다리는 쪽은 1초 뒤 포기한다(exit 75). tab 생성과 세션 기동을 기다리는 동안 쥐지만 같은 이름의 띄우기만 막으므로 13.3 의 공유 lock 장기 보유 금지와 부딪히지 않는다. lock 을 놓은 뒤 낡은 관측으로 들어오는 두 번째 watchdog 은 `--observed-at` 과 Journal `agent-launch:<name>` 기록의 갱신 시각 비교로 막는다. herdr 이름은 서버 전체에서 하나지만 이 lock 은 같은 저장소의 실행 주체끼리만 막는다. 다른 저장소가 같은 이름을 띄우는 경우는 lock 안의 `agents --for`(herdr 전체 이름 충돌 확인)가 막는다. 근거와 경로별 표는 [21](21-watch-integration.md).
- **Rationale**: 다른 기계나 사람의 원격 변경은 로컬 lock 으로 막을 수 없다. 현재 코드가 이미 조건부 원격 연산을 쓴다.
- **Trade-offs**: 원격 경쟁 실패를 재시도·재검증 경로로 처리해야 한다(#216).
- **Risks**: lock 을 원격 보호로 오해하는 문서화.
- **Compatibility Impact**: 없음.
- **Validation Method**: 같은 이슈로 `worktree` 를 동시에 여러 번 실행해 하나만 진행되는지 본다(`parallel-worktree-recovery.test.mjs` T04). 원격 head 가 바뀐 상태에서 merge 가 `head-changed` 로 실패하는지 본다(`issue-merge-head.test.mjs`).
- **Status**: accepted.

## ADR-008 Execution-time Approval Validation

- **Context**: `approvalId` 는 결정적 해시라서 호출자가 직접 계산할 수 있다. merge 단계는 approvalId 를 검사하지 않는다. 실행 명령은 승인을 받지 않는다(07 D). `merge --pr --head` 를 직접 부르면 head 일치·증거·attribution 만 보고 merge 했고, `close` 는 attribution 만, `cleanup` 은 dry-run 판정을 다시 보지 않았다.
- **Problem**: 승인을 언제, 무엇에 결속할지. 그리고 요청자가 만든 JSON 이나 해시 일치만으로 승인이 성립하지 않게 하려면 승인이 어떤 경로로 들어와야 하는지.
- **Considered Alternatives**: ① 판정 시점 승인만(현재) ② 실행 시점에 승인 레코드와 현재 상태(head, base, body hash)를 다시 대조 ③ 서명 토큰(사용자만 가진 키).
- **Decision**: ②. 세부는 다음과 같다(#206).
  - 승인 전달 경로는 `issue-merge approve` 하나다. 사용자가 승인한 뒤에만 부른다. merge 는 6단계 일괄 승인의 `MERGE-BATCH` 줄을 `--batch-file` 로 받고, cleanup 은 `--worktree`·`--branch` 를, 충돌 해소 push 는 `--worktree`·`--critic` 을 받는다. approve 는 그 시점의 실제 상태를 읽어 사용자가 본 값과 같을 때만 기록한다. merge 는 기록할 base 로 `merge-tree` 를 다시 돌려 깨끗할 때만 기록한다. 사용자가 본 preflight 가 그 base 에 묶이게 하려는 것이다. head 가 이미 바뀌었거나 CI·preflight·critic 이 통과가 아니면 그 대상은 `refused` 로 남기고 exit 3 이다.
  - 레코드는 `<git-common-dir>/samsara/approvals/` 에 쓰고 `<git-common-dir>/samsara/approval.key`(0600)로 HMAC-SHA256 서명한다. 실행 명령은 레코드 파일을 경로나 JSON 인자로 받지 않는다. 저장소에서 대상에 맞는 레코드를 스스로 찾는다.
  - 레코드 필드는 `schemaVersion, approvalId, repositoryId, effect{type, classification}, allowedOperations, targets, approvedBy, approvalChannel, approvedAt, expiresAt(12시간), policyVersion, mac` 이다. `approvalId` 는 phase 와 같은 `phaseApprovalId` 로 만들고 `effect.type` 은 phase 의 effect 이름(`pr-merge`, `closed-issue-worktree-cleanup`)을 쓴다. 대상 필드는 작업별 표(`APPROVALS`, `issue-merge-guard.mjs`)가 정한다. merge 대상은 `pr, issue, branch, baseBranch, expectedHeadSha, expectedBaseSha, expectedPrBodyDigest, expectedChecksDigest, ci, preflight, critic`, `checkNames` 도 함께 둔다. cleanup 대상은 `worktree, branch, expectedHeadSha, expectedStateDigest`(#208: 미커밋 변경까지 담은 작업 트리 tree id 와 잠금 상태의 다이제스트), 해소 push 대상은 `worktree, branch, expectedHeadSha, expectedMergeHead, expectedDiffDigest, critic` 이다. approve 는 기록할 때 만료된 레코드를 지운다.
  - 허용 작업. merge 승인은 `pr-merge` 와 그 PR 이 merge 된 뒤의 `issue-close` 를 허가한다. 지금 흐름이 통합 검증 뒤 close 를 따로 묻지 않기 때문이다. cleanup 승인은 `worktree-cleanup` 만, 해소 push 승인은 `conflict-push` 만 허가한다.
  - 거부 사유는 `malformed`(형식), `signature-invalid`(서명 불일치, 손으로 만들거나 고친 레코드), `other-repository`, `expired`, `other-pr`, `other-head`, `other-issue`, `other-worktree`, `other-branch`, `other-content` 다. 실행 명령은 레코드가 없거나 모두 거부되면 실행하지 않고 `MERGE_APPROVAL_REQUIRED`·`CLOSE_APPROVAL_REQUIRED`·`CLEANUP_APPROVAL_REQUIRED`·`CONFLICT_PUSH_APPROVAL_REQUIRED` 로 exit 3 한다.
  - 실행 순서는 레코드 확인 → lock(issue, cleanup 은 worktree 도) → 최신 상태 재검증 → Journal(`prepared`→`running`) → 실행 → postcondition → Journal 종료다. 승인을 기다리는 동안 lock 은 없다. 재검증에서 걸리면 Journal 을 열지 않는다.
  - 재검증은 phase 의 `staleMergeCode` 를 그대로 부른다. 변경 종류별로 무효화가 다르다(설계 11.4, 17.3). head 나 base 브랜치가 바뀌면 승인이 무효다(`STALE_HEAD`, `STALE_BASE_BRANCH`). base SHA 가 바뀌면 새 base 로 `merge-tree` 를 다시 돌려 깨끗하면 진행하고 충돌이면 `PREFLIGHT_NOT_CLEAN`, 계산하지 못하면 `STALE_BASE` 다. 본문이 바뀌면 자동 종료 문구만 다시 본다(`AUTO_CLOSE_TRIGGER_REMAINS`). checks 가 바뀌면 CI 판정을 다시 계산한다. 조회 실패는 `ci: unavailable` 로 `CI_NOT_SUCCESSFUL` 이고, 승인 때 있던 check 가 하나라도 사라지면 `STALE_CHECKS` 다.
  - close 는 승인한 PR 이 지금 `MERGED` 이고 그 head 가 승인한 head 일 때만 닫는다(`MERGE_NOT_OBSERVED`, `STALE_HEAD`). cleanup 은 먼저 Provider `planRemove` 로 대상이 이 저장소에 등록된 linked 워크트리인지 본다(#208). symlink 경로, 등록되지 않은 경로(`..` 로 벗어난 경로 포함), 주 체크아웃, 중첩 워크트리, SAMSARA 배치 경로의 이슈 번호와 브랜치 이슈가 다른 경로는 승인과 무관하게 `CLEANUP_TARGET_INVALID` 다. 그다음 승인이 있으면 워크트리의 브랜치·HEAD·미커밋 상태·잠금이 승인 때와 같은지 보고(`CLEANUP_APPROVAL_MISMATCH`), 미커밋 변경이나 잠금이 있으면 `--force` 가 있어야 지운다(`CLEANUP_FORCE_REQUIRED`). `--force` 는 승인 레코드 없이는 받지 않는다. 승인이 없으면 dry-run 과 같은 `cleanupFacts` 를 다시 계산해 `auto: true` 일 때만 진행한다. `cleanupFacts` 는 워크트리의 실제 브랜치가 `--branch` 와 다르면 `auto` 를 내지 않으므로 dry-run 과 실행이 같은 판정을 낸다. `merge.autoProceed` 계약은 이 경로로 유지된다.
  - `resolve --continue --push` 는 해소 push 승인이 지금 워크트리의 HEAD·`MERGE_HEAD`·`git diff HEAD` 와 같을 때만 커밋하고 push 한다. critic 이 `proceed` 가 아니면 approve 가 기록하지 않는다. 묻지 않는 해소 push(critic PASS·`merge.autoProceed`)는 critic 판정을 approve 로 기록하는 것으로 유지된다.
  - 0.3.11 의 일괄 승인은 레코드 하나의 `targets` 여러 개로 표현한다. 다음 PR 로 넘어가며 base 가 바뀌는 것은 재검증으로 흡수하므로 다시 묻지 않는다. head 가 바뀐 PR 만 다시 승인받는다.
- **Rationale**: `staleMergeCode` 가 이미 같은 대조를 판정 시점에 한다. 판정 함수를 실행 명령이 다시 부르면 guard 가 두 벌이 되지 않는다(ADR-004, 설계 19.5). ③은 사용자만 쥔 키를 에이전트와 분리할 실행 환경이 없어서 지금 범위를 넘는다. 같은 OS 사용자로 도는 에이전트는 어떤 로컬 키든 읽을 수 있다.
- **Trade-offs**: 승인 뒤 head 가 바뀌면 다시 승인해야 한다. 대화형 흐름에 `approve` 한 단계가 늘었다. 기존 테스트는 직접 merge·close·cleanup 을 부르던 fixture 에 이 단계를 넣었다(단언은 그대로다).
- **Risks**: R-21. 신뢰 경계의 한계가 남는다. MAC 은 레코드가 `approve` 를 거쳐 만들어졌고 이후 바뀌지 않았다는 것만 보장한다. 사람이 실제로 승인했는지는 증명하지 못한다. 같은 OS 사용자 권한의 에이전트는 키를 읽어 서명하거나 `approve` 를 직접 부를 수 있고, `git`·`gh` 를 직접 실행해 이 스크립트를 아예 거치지 않을 수도 있다. 스킬 코드로는 이것을 막을 수 없다.
- **Compatibility Impact**: `merge`·`close`·`resolve --continue --push` 는 레코드 없이는 exit 3 이다. `cleanup` 은 dry-run `auto: true` 인 워크트리만 레코드 없이 지운다. 기존 실패 출력(`cause`, exit 1)과 guard 이름은 그대로이고, head 불일치 출력에 `holdCode: STALE_HEAD` 가 붙었다. phase 계약과 phase 출력은 바뀌지 않았다.
- **Validation Method**: `node --test skills/issue-merge/scripts/issue-merge-guard.test.mjs`. T42(merge·close·cleanup·해소 push 직접 호출 held), T43(다른 PR·head, 위조·변조·만료 레코드), T19(승인 뒤 head 변경), T20·T58(base 변경 재검증, 승인 대기 중 head·base 변경), T21(checks 변경·일부 소실 재평가), T70(checks 조회 실패 보류), dry-run 과 실행 판정 일치, 만료 레코드 정리. 기존 merge 테스트 전체가 통과한다.
- **Decision (0.3.11~0.3.12 계약과 만나는 규칙, #259)**:
  - 일괄 승인(#184)의 무효화 범위는 PR 단위다. 레코드 하나가 후보 전체를 `targets` 로 담고, 실행 명령은 PR 번호와 head 가 맞는 대상 하나만 찾는다. 후보 하나의 head 가 바뀌면 그 PR 은 `STALE_HEAD` 로 멈추고 새 head 로는 `MERGE_APPROVAL_REQUIRED` 다. 같은 레코드의 다른 PR 은 그대로 merge 된다. 일괄 승인 전체를 무효화하지 않는 이유는 PR 마다 merge 직전에 base·preflight·CI·리뷰를 따로 다시 보기 때문이다. 다른 PR 의 head 변경은 그 PR 이 merge 될 때 base 변경으로 들어와 `merge-tree` 재계산이 흡수한다. 바뀐 PR 만 다시 승인받아 새 레코드로 기록한다.
  - `merge.autoProceed` 는 phase 가 승인 없이 효과를 제안할지만 정한다. 실행 경계는 바꾸지 않는다. 묻지 않는 해소 push 도 critic `proceed` 를 `approve --operation conflict-push` 로 기록해야 push 되고, 기록 뒤 해소 내용이 바뀌면 `CONFLICT_PUSH_APPROVAL_REQUIRED` 다. push 는 force 없는 push 하나뿐이다(#212). 묻지 않는 cleanup 은 승인 레코드가 없을 때 dry-run 과 같은 `cleanupFacts` 를 실행 직전에 다시 계산해 `auto` 일 때만 지운다. 0.3.12 의 효과 분류(`remote-idempotent`, `cleanupAuto` 의 워크트리·HEAD 결속)는 그대로다.
  - CI 판정기는 `ciGate` 하나다. phase, `inventory`, herdr-orch 후보 판정(`issue-merge-candidates.mjs`, #215 가 `merge-candidates.py` 를 옮김), guard 가 모두 이 함수를 부른다. check 0개는 `merge.noCi` 가 `true` 면 `none`(통과), `false` 면 hold, 설정이 없으면 `ask` 다. guard 는 사람에게 물을 수 없으므로 `ask` 도 기록하지 않고(`CI_NOT_SUCCESSFUL`, `ci: unknown`) phase 가 묻는다. `inventory` 의 `ciGate: null`(PR 없음)과 `ask` 의 구분은 그대로다. checks 조회 실패는 `noCi` 와 무관하게 `ci: unavailable` 이고 기록도 merge 도 하지 않는다(T70). R-04 는 이 통합으로 닫혔다.
  - 설정 키 `merge.noCi`, `merge.autoProceed`, `issue.createMode`, `git.*` 는 #204 의 `updateSettingsFile` 하나로만 쓴다. `ci --set` 은 `writeProjectSettings`, 사용자 설정 setter 와 gh-setup 은 `global-user-settings` lock 아래 같은 함수를 거쳐 형제 키를 지우지 않는다.
  - attribution 금지(#187)는 0.4.0 이 만든 기록에도 적용한다. Journal·승인 레코드·실행 명령 출력·0.4.0 문서·`issue-version notes` 출력에 attribution 줄이 없어야 한다. 노트는 제목이 attribution 푸터뿐인 커밋을 싣지 않는다. Journal 은 신원 필드를 두지 않고, 신원은 승인 레코드의 `approvedBy`(OS 사용자 이름) 하나다. 메일 주소는 어느 기록에도 남기지 않는다.
  - 검증. `issue-merge-guard.test.mjs` 의 `#259` 테스트 5건(일괄 승인 PR 단위 무효화, `noCi=true` check 0개 통과·조회 실패 보류, `noCi` 세 값의 `ciGate` 일치, autoProceed 아래 해소 push 결속, 기록의 attribution·개인 정보), `issue-settings.test.mjs` 의 `#259 T50`, `scripts/attribution.test.mjs` 의 `#259` 2건, scheduler 테스트의 R-04. 기준선(`58c9350`)의 #184~#201 테스트 32건은 26건이 원본 그대로 통과하고, 6건은 원본 파일을 그대로 둔 채 0.4.0 입력(#216 PR 응답 필드, #258 GraphQL 리뷰 기록)을 주입하고 0.4.0 이 더한 관측값(#256 `--head`, #258 GraphQL 호출 기록)만 0.3.x 모양으로 되돌리는 하네스로 통과한다. 6건의 assert 줄은 기준선과 바이트 단위로 같다(`.issue/259/evidence/lever/original-baseline-tests.mjs`).
- **Status**: accepted (#206).

### 강제 범위와 한계

SAMSARA 가 강제하는 것과 서버에 맡기는 것을 나눈다(설계 11.5, 19.7).

| 범위 | SAMSARA 스크립트가 강제 | 서버 측 보호에 맡김 |
| --- | --- | --- |
| PR merge | `issue-merge merge` 경로에서 승인 레코드, head·base·본문·checks 재검증, 실행 직전 `git ls-remote` base 비교, `--match-head-commit`, merge 뒤 merge commit 조회(미관측은 완료 아님, #216) | `gh pr merge`·웹 UI·API 직접 호출. base 를 원자적으로 고정하는 것(head 고정만 원자적이다). branch protection, ruleset, required checks, required review, required up-to-date, merge queue |
| 이슈 close | `issue-merge close` 경로에서 merge 승인과 PR `MERGED`·merge commit 확인. 자동 close 는 `merge` 가 방식별 출처(제목·본문·커밋·수동 연결)를 gh 호출 전에 막는다(#216) | `gh issue close`·웹 UI. `issue-merge merge` 를 거치지 않은 merge 의 자동 close |
| 충돌 해소 push | `issue-merge resolve --continue --push` 경로에서 승인 레코드와 해소 내용 대조, force 없는 push | `git push` 직접 실행. 보호 브랜치 규칙 |
| 워크트리 cleanup | `issue-merge cleanup` 경로에서 승인 또는 dry-run `auto` 재판정, 원격 삭제 lease | `git worktree remove`·`git push --delete` 직접 실행. 원격 브랜치 삭제 권한은 ruleset 의 삭제 제한 |
| 작업 브랜치 push (#212) | `branch-push` 경로에서 `git ls-remote` 로 읽은 원격 head 가 로컬 HEAD 의 조상일 때만 force 없는 push. 아니면 `REMOTE_HISTORY_REWRITE` 로 held(exit 3) | 사용자가 직접 실행하는 `git push --force`. 강제는 branch protection 의 force push 금지 |
| 증거 브랜치 push (#212) | `evidence/issue-<n>` 이 있으면 그 위에 증거 커밋을 쌓고, `ls-remote` 로 읽은 SHA 를 명시한 `--force-with-lease=<ref>:<sha>` 로 push. 그 사이 원격이 바뀌면 덮어쓰지 않는다 | 증거 브랜치를 직접 지우거나 다시 쓰는 것. ruleset 의 삭제·force push 제한 |
| 승인 주체 | 레코드 무결성(MAC), 대상·만료·저장소 결속 | 실제 사람이 승인했는지. 강한 보장이 필요하면 credential 분리, 최소 권한 토큰, 보호된 실행 환경, required review 를 쓴다 |

lock 은 같은 기계·같은 clone 안의 SAMSARA 프로세스끼리만 서로 막는다(ADR-006). 다른 clone, 사용자 터미널, GitHub 웹 UI·Actions 와의 경쟁은 조건부 원격 연산(`--match-head-commit`, `--force-with-lease`)과 서버 규칙이 막는다.

### History rewrite 거버넌스 (#212)

설계 16.6 이 승인을 요구하는 작업(원격 force push, 다른 에이전트 커밋의 rewrite, 승인된 PR 의 rewrite, 공유 브랜치 reset, 증거 커밋 삭제)을 SAMSARA 스크립트는 하지 않는다. 승인 레코드가 있어도 스크립트가 force push 를 대신 실행하는 경로는 없다. 자동 rewrite 와 자동 커밋 이동을 만들지 않는다는 요구(이슈 #212)를 따른 것이다. 필요하면 사람이 `branch-push` held 출력의 `forcePushCommand` 를 승인하고 직접 실행한다. 그 명령은 직접 확인한 원격 SHA 를 명시한 lease 이고, remote-tracking ref 에만 기대는 `--force-with-lease`(값 없음)는 쓰지 않는다.

스킬 밖의 force push 는 막지 못한다. 대신 감지한다. `tools/shared/issue-history.mjs` 의 `historyRelation` 이 리뷰·승인 때 기록한 SHA 와 지금 SHA 를 `same`, `appended`(뒤에 커밋이 붙음), `rewritten`(조상이 아님), `unknown`(커밋을 찾지 못함)으로 나눈다. `issue-review check` 는 exit 4 에 `HISTORY=` 를, `issue-merge merge` 의 `STALE_HEAD` 출력은 `history` 를 싣는다. `rewritten`·`unknown` 이면 다시 검증할 상태 `revalidate: review, evidence, pr-head, merge-approval, ci` 를 함께 낸다. 승인과 리뷰는 원래 SHA 일치로 묶여 있어 head 가 바뀌면 이미 stale 이다. 이 분류는 그 stale 이 rewrite 때문인지 알려 준다. 커밋이 뒤에 붙은 경우의 변경 유형별 무효화는 #213 이 맡는다. 원격 브랜치에 대한 강제는 서버 측 branch protection·ruleset 의 몫이다.

## ADR-009 Review Target and PR Head Separation

- **Context**: `reviewedSha` 는 `.issue` 밖 마지막 커밋이고, PR head 는 증거 커밋을 포함한다. 둘을 대조하는 코드가 없다(07 E).
- **Problem**: merge 가 무엇을 기준으로 "리뷰된 코드" 를 확인할지.
- **Considered Alternatives**: ① PR head 를 리뷰 대상으로 ② `reviewedSha` 가 PR head 의 코드 조상과 같은지 대조 ③ 대조하지 않음(현재).
- **Decision**: ②. 증거만 바꾼 커밋은 리뷰를 무효로 만들지 않는다는 현재 의미론을 유지한다. 세부는 다음과 같다(#213).
  - 변경 유형별 재검증 표(설계 17.3)는 `tools/shared/issue-history.mjs` 의 `REVALIDATE` 하나다. `code`, `evidence`, `base`, `conflict-resolution`, `pr-body`, `ci`, `rewrite` 가 각각 `review`, `evidence`, `pr-head`, `merge-approval`, `ci`, `merge-preflight`, `auto-close-trigger` 중 무엇을 다시 보게 하는지 정한다. #212 의 `REWRITE_REVALIDATE` 는 이 표의 `rewrite` 행이다.
  - 리뷰 판정은 같은 모듈의 `reviewState` 하나다. `reviewedSha` 뒤에 붙은 커밋을 first-parent 로 따라가며 분류한다. `.issue` 밖이 그대로면 `evidence`, base 를 합친 merge 커밋은 코드 경로에 충돌이 없고 자동 merge 결과와 코드가 같으면 `base`, 코드 충돌이 있었거나(표식 없는 modify/delete·바이너리 충돌 포함) 코드가 다르면 `conflict-resolution`, 나머지는 `code` 다. 증거(`.issue`)에서만 난 충돌은 `base` 로 볼 수 있다. 표에서 `review` 를 다시 보게 하는 변경이 있으면 `stale` 이다. 상태는 `reviewed`, `failed`(critical·high 가 남음), `skipped-with-reason`, `stale`, `missing`, `unknown`(읽지 못함, 리뷰한 커밋을 찾지 못함) 이다.
  - `issue-review check`(issue-end 가 PR 전에 부른다)는 작업 트리의 HEAD 로, `issue-merge` 의 `approve`·`merge` 는 PR head 커밋에 실린 `.issue/<n>/evidence/review.json` 으로 이 판정을 부른다. 승인 레코드에 새 필드를 두지 않는다. 승인이 묶은 head 에서 리뷰 대상이 결정적으로 나오기 때문이다.
  - `resolve` 가 만드는 충돌 해소 merge 커밋은 표대로 리뷰를 다시 보게 한다. merge 에서는 그 커밋과 부모 둘, 해소 diff 가 같은 conflict-push 승인(critic `proceed`)이 있으면 그 critic 검토를 리뷰 재검증으로 본다. 해소한 쪽이 스스로 승인하지 않는다는 원칙을 critic 이 이미 지키기 때문이다. 기록이 없거나 만료됐으면 `REVIEW_STALE` 이다. 코드 충돌 없이 base 를 합친 커밋은 base 변경이라 리뷰를 무효화하지 않고 preflight 만 다시 본다.
  - 일괄 승인(#184)은 표의 `merge-approval` 을 PR 단위로 다시 보게 한다(#259). 한 PR 의 code·evidence·rewrite 변경은 그 PR 의 승인 대상만 무효로 만들고, 같은 레코드의 다른 PR 에는 base 변경으로만 닿는다. 증거 전용 커밋은 리뷰를 다시 돌리지 않고 그 PR 의 승인만 새로 받는다.
  - `failed`·`skipped-with-reason` 은 기존 정책대로 막지 않는다. 대신 `check` 의 `REVIEW_STATE=`, merge 출력의 `review.state` 로 통과한 리뷰와 구분해 보고한다.
- **Rationale**: issue-review 가 이미 이 의미론을 테스트로 보장한다(`issue-review.test.mjs:53`). 판정을 한 함수로 두면 issue-end 와 issue-merge 가 같은 결과를 낸다.
- **Trade-offs**: 충돌 해소 뒤 conflict-push 승인이 만료(12시간)되면 merge 전에 `issue-review` 를 다시 돌려야 한다. merge 승인 하나마다 `git show`·`rev-list` 가 몇 번 더 돈다.
- **Risks**: R-11.
- **Compatibility Impact**: 리뷰 뒤 코드 커밋이 있거나 PR head 에 `review.json` 이 없으면 `approve` 가 그 PR 을 기록하지 않고 merge 가 막힌다(`REVIEW_STALE`, `REVIEW_MISSING`, `REVIEW_UNKNOWN`). `check` 의 exit 코드와 `STATUS=` 는 그대로이고 `REVIEW_STATE=`·`HEAD_SHA=`·`CHANGES=`·`INVALIDATES=` 가 붙었다. 코드 충돌 없는 base merge 뒤의 `check` 는 exit 4 에서 exit 0 이 됐다. `review.json` 형식은 그대로다. 기존 merge 테스트 fixture 는 PR head 에 `review.json` 을 싣는 단계를 넣었다(단언은 그대로다).
- **Validation Method**: `node --test skills/issue-review/scripts/issue-review.test.mjs skills/issue-merge/scripts/issue-merge-guard.test.mjs tools/shared/issue-history.test.mjs`. T18(리뷰 뒤 코드 커밋 stale, approve 거부), T44(증거 커밋 뒤 리뷰 유효, `STALE_HEAD` 의 `invalidates` 가 `evidence, pr-head, merge-approval`), T45(리뷰 대상과 PR head 가 달라도 merge), T68(skip 은 `skipped-with-reason` 으로 보고하고 통과), 충돌 해소 + critic 승인 통과·미승인 거부, 기존 `review.json` 읽기.
- **Status**: accepted (#213).

## ADR-010 Safe Provider Fallback

- **Context**: Worktrunk 는 선택 의존성이다. 버전에 따라 플래그가 다를 수 있다.
- **Problem**: worktrunk 모드에서 Worktrunk 를 쓸 수 없을 때 어떻게 할지.
- **Considered Alternatives**: ① 실패로 멈춤 ② 실행 전 capability 판정이 실패하면 native 로 되돌아가기 ③ 실행 중 실패해도 native 로 재시도.
- **Decision**: ②. 실행이 시작된 뒤의 실패는 되돌아가지 않고 재조정한다(③ 금지).
- **#256**: cleanup 도 같은 선택을 실행 전에 한다(`operation: 'remove'`). `worktrunk` 판정 실패는 issue-merge 의 held 규약대로 `CLEANUP_PROVIDER_HOLD` · exit 3 이다.
- **#210 확정**: ②의 대체는 `git.provider=auto` 에서만 한다. `worktrunk` 는 사용자가 명시한 선택이므로 판정이 실패하면 HOLD(exit 8)한다. 대체를 허용하는 별도 설정 키는 두지 않는다(설계 22.3). 대체 사실은 stderr 와 Journal `providerSelection` 에 남는다.
- **Rationale**: ③은 같은 워크트리를 두 Provider 가 만들게 되어 부분 상태가 생긴다(설계 14.9).
- **Trade-offs**: `auto` 를 고른 사용자는 판정이 실패하면 native 로 돈다. 출력과 Journal 에 사실을 남긴다. `worktrunk` 를 명시한 사용자는 native 로 돌지 않고 exit 8 로 멈춘다.
- **Risks**: 되돌아간 사실을 놓치면 사용자가 혼란스럽다.
- **Compatibility Impact**: 없음.
- **Validation Method**: `wt` 가 없는 PATH 와 플래그가 없는 가짜 `wt` 로 판정 실패 → native 경로를 테스트한다.
- **Status**: accepted (#210. `worktree-provider.test.mjs` 의 선택 테스트, `issue-start-worktree.test.mjs` 의 exit 8·auto 대체·T07).

## ADR-011 Hook and Environment Trust Boundary

- **Context**: SAMSARA 는 지금 외부 hook 을 실행하지 않는다. Worktrunk 프로젝트 hook 은 첫 실행 때 승인이 필요하고 `--yes` 로 이번만 승인할 수 있다([04](04-worktrunk-capability-matrix.md)).
- **Problem**: 워크트리 생성 시 환경 setup 을 누가 승인할지.
- **Considered Alternatives**: ① Worktrunk 승인 모델에 맡김 ② SAMSARA 가 `--no-hooks` 로 끄고 승인된 setup 만 실행 ③ hook 금지.
- **Decision**: ②. SAMSARA 는 `--yes` 를 자동으로 붙이지 않는다.
- **Rationale**: before 증거는 pure 상태여야 한다(issue-start hard-rule). Worktrunk `post-start` 는 백그라운드라 before 캡처와 경쟁한다.
- **#211 확정**: 실행 순서는 설계 15.4 를 따른다. 워크트리 생성 → `.issue/<n>/` 복사 → 승인된 setup → 완료 확인(hook 프로세스 그룹이 빔) → 소스 트리 무결성 → before 증거. pure 는 "추적 소스 트리가 기준 커밋과 같다" 로 정의한다. 무시 대상(cache, `.issue/`)은 판정에 들지 않고, setup 이 추적 파일을 바꾸면 `SOURCE_TREE_CHANGED` 로 멈춘다. 그래서 setup 은 before 보다 먼저 끝나야 한다. 처음 Rationale 의 "setup 전" 은 이 정의로 대체한다. hook 은 Worktrunk 가 아니라 SAMSARA 가 실행하고, 승인은 `<git-common-dir>/samsara/environment-approvals.json` 의 hook 종류·이름·명령 sha256 이 모두 같을 때만 인정한다. Worktrunk 승인(`approvals.toml`, `--yes`)은 보지 않는다. 지원 hook 은 실측한 `pre-start` 뿐이고 나머지는 보고만 한다. 설정은 `git.worktrunk.hooksEnabled`·`git.worktrunk.autoSetup`(정책 키, 기본 false). 실패는 `ENVIRONMENT_HOLD=<코드>` · exit 9, before 캡처는 `BEFORE_BLOCKED=<코드>` · exit 9, guard 는 `checks.environmentReady=false` 로 막는다. 기능이 꺼져 있으면 출력 키·exit code 는 그대로다. 신뢰 경계는 [15](15-environment-trust-boundary.md).
- **Trade-offs**: Worktrunk 사용자의 기존 hook 이 SAMSARA 워크트리에서 돌지 않는다. 켜려면 SAMSARA 승인을 따로 받아야 한다. `post-start` 등 실측하지 않은 hook 은 실행하지 않는다.
- **Risks**: R-24.
- **Compatibility Impact**: 기본값에서는 없음. 켠 저장소에서는 `worktree` 에 exit 9 와 `CACHE=`·`HOOK=`·`ENVIRONMENT=`·`ENVIRONMENT_PORT=`·`ENVIRONMENT_HOLD=` 키가, `capture.mjs` 에 exit 9 와 `BEFORE_BLOCKED=` 가, `guard` 에 `checks.environmentReady` 가 생긴다. 새 하위 명령 `environment` 가 생긴다.
- **Validation Method**: `.config/wt.toml` 에 hook 을 둔 저장소에서 SAMSARA 워크트리를 만들면 hook 이 실행되지 않는지 본다(실제 wt 는 `#211 [real]`, 이 기계에는 wt 가 없어 not-run). `worktree-environment.test.mjs`(T14·T15·T48·T49), `issue-start-worktree.test.mjs` `#211`(기본값 불변, T63).
- **Status**: accepted (#211).

## ADR-012 Single Source of Truth for Issue Dependency

- **Context**: 의존 관계 정본은 이슈 본문 `## 선행 이슈` 다. 기준선에서는 파서가 둘이었다. `predecessorNumbers` 는 목록 줄만 읽고, `watchdog.sh` 는 섹션 안의 `#N` 을 모두 잡았다. #257 뒤로 watchdog 은 `issue-merge deps --facts` 를 불러 같은 `predecessorNumbers` 로 판정한다([21](21-watch-integration.md)).
- **Problem**: 의존 그래프를 어디에 둘지.
- **Considered Alternatives**: ① 별도 그래프 파일 ② 이슈 본문을 정본으로 두고 그래프는 계산값으로 ③ GitHub sub-issue/관계 기능.
- **Decision**: ②. 파서는 `predecessorNumbers` 하나로 맞춘다.
- **Rationale**: 설계 5.3 "Dependency Graph 는 Issue Ontology 의 파생 데이터". [12 Backlog](12-backlog.md) 의 DAG 도 이 방식으로 계산했다.
- **Trade-offs**: 그래프 조회마다 이슈 본문을 읽어야 한다.
- **Risks**: 본문 형식이 깨지면 의존이 빠진다.
- **Compatibility Impact**: watchdog 의 판정이 바뀔 수 있다. #257 에서 바뀌었다. watchdog 은 자기 파서를 지우고 `issue-merge deps --facts` 로 판정한다. 목록 줄이 아닌 `#N` 언급은 선행이 아니고, `status:close` 라벨 선행은 끝난 것으로 보며, 본문 조회 실패는 착수 가능이 아니라 `판정 못 함` 이다([21](21-watch-integration.md)).
- **Validation Method**: 같은 이슈 집합에 두 파서를 돌려 결과가 같은지 비교한다. 순환이 있는 입력에서 #221 이 순환을 보고하는지 본다. #257 이후 파서는 하나이고, `watchdog-integration.test.mjs` 가 같은 이슈 집합에서 watchdog 판정과 트래커 경로 `deps` 를 비교한다.
- **Status**: superseded by [ADR-020](adr/ADR-020-relationship-start-gate.md) (#471). 본문 `## 선행 이슈` 파서는 그대로 `predecessorNumbers` 하나지만, 선행은 본문 ∪ GitHub Blocked by 이고 Parent·sub-issue 도 착수 게이트 사유다.

## ADR-013 Existing Merge Governance Reuse

- **Context**: issue-merge 에는 누적 preflight, resolver 에이전트, critic, `--match-head-commit`, 통합 검증 뒤 종료 절차가 있다. 테스트 76건이 이를 덮는다([08](08-baseline-test-report.md) issue-merge 행 합계). 0.3.11~0.3.15 에 일괄 승인, `merge.autoProceed`, `merge.noCi`/`ciGate`, cleanup 원격 삭제가 이 위에 더해졌다.
- **Problem**: 0.4.0 scheduler·conflict 기능을 새로 만들지 기존에 얹을지.
- **Considered Alternatives**: ① 새 merge 엔진 ② 기존 issue-merge 하위 명령과 에이전트를 재사용하고 상태만 영속화 ③ Worktrunk `wt merge`.
- **Decision**: ②.
- **Decision (cleanup 브랜치 삭제 경계, #256)**: 0.3.15 계약(#237·#238·#244)을 0.4.0 cleanup 의 기준선으로 둔다. 단계는 셋이고 순서가 고정이다.
  1. 제거 전 검증(#208). 등록된 linked 워크트리, 경로 소유 이슈, 기대 브랜치, HEAD, 미커밋 변경, 잠금을 dry-run 과 실제 제거 경로가 같은 `cleanupPlan`·`cleanupFacts` 로 본다. 승인 레코드가 있으면 승인 때의 브랜치·HEAD·상태 다이제스트와, 없으면 dry-run 과 같은 `auto` 판정과 비교한다. `--head <sha>` 를 주면 두 경로 모두 그 HEAD 일 때만 지운다. phase 의 자동 정리(`cleanupAuto`)는 dry-run 이 판정한 `headSha` 를 이 인자로 넘긴다. 하나라도 어긋나면 held(exit 3)이고 워크트리·로컬 브랜치·원격 브랜치를 모두 그대로 둔다.
  2. 워크트리 제거. `git.provider` 로 고른 Provider 의 `remove` 를 `preserveBranch: true` 로 부른다. Provider(#210)의 "브랜치 보존" 은 이 단계의 규칙이다. Worktrunk 에도 `--no-delete-branch` 를 주고, 제거 뒤 브랜치가 없으면 성공으로 보지 않는다.
  3. 브랜치 삭제. 워크트리 제거가 검증된 뒤에만 cleanup 의 정책 단계로 한다. Provider 와 무관하게 같은 코드다. `evidence/issue-*` 가 아닌 로컬 작업 브랜치는 `git branch -d`(merge 되지 않은 커밋이 있으면 남는다). 남겨 둘 원격 브랜치가 같은 커밋을 담고 있으면 `-D` 로 지운다(#616). 원격 작업 브랜치는 `remoteBranchFacts` 의 blocker(PR 미merge, 증거 URL 이 브랜치나 그 브랜치에만 있는 커밋을 참조, 원격 HEAD ≠ merge 된 head, 조회 실패)가 없을 때만 `--force-with-lease=refs/heads/<b>:<ls-remote 로 읽은 SHA>` 로 지운다. #212 의 force push 규칙과 같은 명시 SHA lease 라서 읽은 뒤 원격이 움직이면 git 이 거부하고 `remoteBranchReason` 에 `원격 삭제 실패: …` 로 남는다. 증거 URL 이 참조하는 원격 브랜치와 `evidence/issue-*` 는 지우지 않고 `evidencePreserved` 로 제거 뒤 다시 확인한다.
  출력 필드(`worktreeRemoved`, `branchDeleted`, `remoteBranchDeleted`, `remoteBranchReason`, `evidencePreserved`)와 exit code 는 두 Provider 에서 같다. 다른 값은 `provider` 하나다. `remoteBranchFacts` 의 blocker 는 원격 삭제만 막고 1단계의 `auto` 에는 들어가지 않는다. dry-run 은 이를 `remoteKeepReasons` 로 따로 낸다(#616). `merge.autoProceed` 와 7단계 질문(보존 / 보관하고 정리)은 1단계의 `auto`·승인 판정만 바꾸고 2·3단계 규칙은 바꾸지 않는다.
  0.3.15 테스트 13건 중 6건은 dry-run 이 "물어야 함" 으로 판정한 워크트리를 기록 없이 직접 지운다. 그 호출은 ADR-008(#206)로 held 다. 그 6건은 단언을 바꾸지 않고 사용자 승인에 해당하는 `approve` 단계만 앞에 둔다. #256 증거가 원본 파일을 그대로 돌리며 승인만 주입해 13건 통과와 단언 동일성을 확인한다.
- **Rationale**: 기존 기능이 이미 테스트로 검증되어 있다. ③은 로컬 merge 라서 PR 거버넌스와 맞지 않는다.
- **Trade-offs**: 기준선에서는 `merge-candidates.py`(Python)와 issue-merge(Node)의 판정 규칙이 갈라져 있었다. #215 가 후보 판정을 `issue-merge-candidates.mjs` 로 옮겨 `ciGate` 를 쓰게 했고 `.py` 는 지웠다.
- **Risks**: R-03, R-04.
- **Compatibility Impact**: herdr-orch 의 후보 판정이 바뀐다.
- **Validation Method**: 기존 issue-merge 테스트 전체 통과. 조회 실패 stub 에서 MERGE 가 나오지 않는다.
- **Status**: accepted.

## ADR-014 Local Merge Scheduler and GitHub Merge Queue Separation

- **Context**: 이 저장소에는 GitHub merge queue 나 CI 워크플로가 없다(`.github/` 없음). 기준선에는 로컬 scheduler 가 없었고, #215 가 `issue-merge-scheduler.mjs` 를 더했다.
- **Problem**: merge 순서와 대기를 로컬에서 관리할지 GitHub 에 맡길지.
- **Considered Alternatives**: ① GitHub merge queue 만 사용 ② 로컬 scheduler 만 ③ 로컬 scheduler 는 이슈 의존 순서와 승인 대기를 관리하고, 원격 merge 경쟁은 GitHub(head 조건, 브랜치 보호)이 막는다.
- **Decision**: ③. merge queue 가 켜진 저장소에서는 로컬 scheduler 가 queue 에 넣는 데서 멈춘다.
- **Rationale**: merge queue 는 저장소 설정에 달려 있고 이 저장소에는 없다. 로컬 scheduler 는 SAMSARA 만 아는 정보(선행 이슈, 증거, 리뷰)로 순서를 정한다.
- **Trade-offs**: 두 대기열의 상태가 갈라질 수 있다. 원격 상태를 정본으로 본다.
- **Risks**: R-26.
- **Compatibility Impact**: 없음(신규).
- **Validation Method**: scheduler 상태와 실제 PR 상태가 다를 때 재조정이 원격을 따르는지 테스트한다.
- **Status**: accepted (#215 scheduler, #216 원격 확인). #216 결정: `merge` 는 base 브랜치의 merge queue·branch protection·ruleset·required up-to-date 를 조회해 `governance` 로 보고한다(조회 실패는 `unknown`). queue 가 켜진 저장소에서는 `gh pr merge` 가 queue 에 넣는 데서 멈추고 `MERGE_QUEUED` 로 보류한다. 같은 명령의 재실행은 원격이 `MERGED` 면 merge 를 다시 부르지 않고 merge commit 만 확인한다. 원격 상태가 정본이다(`issue-merge-remote.test.mjs`).

---

## ADR-015 ~ 017 (범위 밖, 상태만)

| ADR | 제목 | 현재 근거 | Status |
| --- | --- | --- | --- |
| ADR-015 | Optional Stacked Branch | 지금은 모든 브랜치를 base 에서 독립적으로 뗀다. 32.3 은 별도 승인을 조건으로 둔다. #222 필요성 검토 결과 보류했다. 간선 대기 중앙값 29분, 사슬 착수 당김 상한 277분에 비해 squash merge 마다 restack·재검증 비용이 든다. 재검토 조건은 [17](17-stacked-preview-necessity.md) | deferred (#222) |
| ADR-016 | Shared Module Packaging Strategy | #196 결정: `tools/shared/` 가 단일 원본이고 `scripts/build-shared-modules.mjs` 가 스킬마다 사본을 만든다(원본 17개, 사본 64개). `--check`(`scripts/check-shared.sh`)는 사본 전체를 바이트 단위로 비교한다. 기준선의 부분 블록 비교(07 C, R-10)는 없어졌다. 스킬 단독 설치는 `verify-distribution.mjs` 가 확인한다(T34·T36) | accepted (#196) |
| ADR-017 | Recovery Data and Checkpoint Protection | #205 결정: checkpoint 를 둔다면 `refs/samsara/checkpoints/<이슈>/<operation>` 에 커밋을 가리키는 로컬 ref 로만 둔다. 미커밋 변경·untracked·ignored 파일의 자동 snapshot 은 하지 않는다. #219 갱신: 0.4.0 에서 checkpoint 를 만드는 작업이 없다. Native 워크트리 제거 전 백업 ref 는 만들지 않기로 했고(#208), SAMSARA 는 증거 기록과 merge 충돌 해소에서 새 커밋을 만들고, sync-base 에서 `rebase --fork-point` 를 실행한다. rebase 에 실패하면 `rebase --abort` 로 시작 전 HEAD 를 복원한다. #205 가 만든 `createCheckpoint`·`readCheckpoint` 는 테스트만 불러서 5.6(쓰이지 않는 인터페이스)에 따라 지웠다([22](22-complexity-review.md)). 다시 필요해지면 이 결정의 ref 위치와 아래 전송 조건을 그대로 쓴다. `refs/heads`·`refs/tags` 밖의 ref 는 `git push`, `git push --all` 로 나가지 않지만 `git push --mirror` 로는 나간다. 복구 데이터(Journal·lock·승인 레코드·scheduler)는 ref 가 아니라 `<git-common-dir>/samsara/` 아래 파일이라 어떤 push 로도 나가지 않는다. cleanup 은 깨끗한 워크트리만 승인 없이 지우고, 그때 내용은 모두 커밋에 있다. 로컬 브랜치는 `git branch -d` 라 merge 되지 않은 커밋은 브랜치와 함께 남고(남겨 둘 원격 브랜치가 같은 커밋을 담고 있을 때만 `-D`, #616), 원격 작업 브랜치는 PR merge·head 일치·증거 URL 미참조일 때만 지운다. 미커밋 변경은 사용자가 그 상태를 승인하고 `--force` 를 준 경우에만 버린다 | accepted (#205, #208) |
