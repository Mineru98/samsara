# 22. 0.4.0 복잡도 점검

0.4.0 구현이 모두 들어온 main `888cb27` 을 설계 5.6(Minimal Abstraction), 22.3(설정 원칙), 29.4(Maintainability) 기준으로 점검한 결과다(이슈 #219). 쓰이지 않는 구조는 이 이슈에서 지우고, 같은 일을 하는 공통 코드 중복도 이 이슈에서 하나로 모았다. 동작을 바꾸는 항목과 필요한 테스트가 없는 시나리오만 이슈로 넘겼다. ADR 갱신은 [11](11-adr.md), T01~T70 상태는 [16](16-test-status-report.md) 에 있다.

## 점검 방법

- `tools/shared/` 모듈의 export 마다 정의 파일, 생성 사본, 테스트를 뺀 곳에서 이름을 찾았다(`rg -w <name> skills tools scripts hooks -g '!*.test.mjs'`). 0건이면 테스트 사용처를 따로 봤다.
- Journal, lock, scheduler, 환경 준비 기록에 쓰는 필드마다 읽는 곳이 있는지 찾았다. 설계 12장 Journal 스키마와 19.3 Scheduler Metadata 가 요구하는 필드는 읽는 곳이 없어도 요구 항목으로 본다.
- 설정은 `SETTINGS_SCHEMA`(`tools/shared/issue-settings.mjs`)의 키 전부와 코드가 읽는 키, `SAMSARA_*` 환경변수, CLI 플래그를 대조했다.
- 29.4 지표는 `.issue/219/evidence/metrics.mjs` 로 기준선 `58c9350`(#194)과 이 이슈 뒤를 같은 방식으로 셌다.

## 5.6 항목별 결과

### 사용하지 않는 인터페이스·필드

| 대상 | 근거 | 조치 |
| --- | --- | --- |
| `LOCK_SCOPES` (`issue-lock.mjs`) | 정의 밖 사용처 0, 테스트도 쓰지 않음 | 제거 |
| `parsePhaseEnvelope` (`issue-phase-contract.mjs`) | 정의 밖 사용처 0, 테스트도 쓰지 않음 | 제거 |
| `checkpointRef`·`createCheckpoint`·`readCheckpoint` (`issue-recovery.mjs`) | 운영 코드가 부르지 않고 단위 테스트 하나만 불렀다. 12.6 은 "필요한 작업 전에 만들 수 있다" 이고, #208 은 워크트리 제거 전 백업 ref 를 만들지 않기로 했다. SAMSARA 가 직접 하는 커밋은 증거·merge 해소처럼 새 커밋을 더하는 것뿐이고 amend 는 없다. sync-base 의 `rebase --fork-point` 는 실패하면 `--abort` 로 시작 전 HEAD 로 돌아간다 | 함수와 그 테스트 제거. ADR-017 갱신. T66 의 checkpoint ref 부분만 not-applicable 이며 복구 데이터 검증은 passed([16](16-test-status-report.md)) |
| 테스트만 쓰는 export `readOperation`, `OPERATION_STATUSES`, `lockPath`, `worktrunkDetection` | 테스트가 공개 동작(레코드 내용, 전이표, lock 파일 위치, `wt` 판정)을 확인하는 데 쓴다 | 유지 |
| 파일 안에서만 쓰는데 export 된 이름(약 30개) | 사용처는 있다. 노출만 넓다 | 유지. `export` 를 떼는 것은 동작에 영향이 없고 사본 64개를 다시 만들게 해 이 이슈에서 하지 않았다 |
| Journal `repositoryId`, `provider`, `providerSelection`, `headAfter`, `recoveryAction` | 코드가 다시 읽지 않고 `issue-start operations` 출력에도 없다. 설계 12장 Journal 스키마가 요구하는 필드이고, 사람이 레코드 파일을 열어 중단 원인을 볼 때 쓴다 | 유지 |
| scheduler 항목 `schedulerEntryId`, `baseBranch` | 설계 19.3 Scheduler Metadata 필드다 | 유지 |
| `environment.json` 의 `settings` | 기록 당시 어떤 정책으로 준비했는지 남긴다. 판정에는 쓰지 않는다 | 유지 |

### Git 이 이미 제공하는 기능의 중복

| 대상 | 판정 | 조치 |
| --- | --- | --- |
| native Provider 의 `git worktree add`·`remove` 감싸기 | 기본 Provider 가 native 이고(ADR-001), Worktrunk 와 같은 계약으로 postcondition 을 확인하려면 필요하다 | 유지 |
| `pushTracked`(`issue-history.mjs`)가 push 와 추적 ref 갱신을 직접 한다 | 네트워크 push 는 git-admin lock 밖에서, 추적 ref 갱신은 lock 안에서 해야 해서 나눴다(#320, R-29). `git push` 가 둘을 한 번에 해서 생긴 경합을 고친 구조다 | 유지 |
| 저장소 식별자 계산(git 공용 디렉터리의 sha256 앞 16자)이 `issue-journal.mjs`, `issue-merge-guard.mjs`, `issue-merge-scheduler.mjs` 에 따로 있었다 | 같은 식 세 벌 | `issue-lock.mjs` `repositoryId` 하나로 모음 |
| 임시 파일 → rename 쓰기 다섯 벌(`issue-settings.mjs`, `issue-journal.mjs`, `worktree-environment.mjs`, `issue-merge-scheduler.mjs`, `issue-merge-guard.mjs`) | 보장이 고르지 않았다. 환경 준비 기록과 승인 목록은 fsync 도 실패 정리도 없었고, scheduler 는 rename 실패 때 임시 파일을 남겼으며, 디렉터리 fsync 는 Journal 만 했다 | 이 이슈에서 반영. `issue-lock.mjs` `writeFileAtomic`(임시 파일 0600·O_EXCL, fsync, rename, 디렉터리 fsync, 실패 시 임시 파일 정리) 하나로 모았다. 최종 권한은 0600 이고 설정 파일만 기존 권한을 이어받는다(새 설정 파일은 0600). 다섯 호출자가 이미 `issue-lock.mjs` 를 import 하고 있어 새 공통 모듈은 만들지 않았다 |

### Worktrunk 가 이미 제공하는 기능의 중복

`wt switch` 와 `wt remove` 는 `--no-hooks` 로 부르고 `.config/wt.toml` 의 hook 은 SAMSARA 승인 기록으로만 실행한다(`worktree-environment.mjs`). Worktrunk 의 hook 승인을 다시 만든 모양이지만 ADR-002·ADR-011 이 정한 신뢰 경계다. Worktrunk 승인은 `--yes` 나 `wt config approvals add` 로 열리는데, SAMSARA 는 명령 sha256 을 담은 자기 승인 기록만 인정하고 Provider 가 native 든 worktrunk 든 같은 규칙을 적용한다([15](15-environment-trust-boundary.md)). 유지한다.

경로 결정, dry-run 계획, postcondition 검증을 SAMSARA 가 하는 것도 같다. Worktrunk 에는 `switch`·`remove` 의 dry-run 이 없고 `--path` 는 experimental 이다([04](04-worktrunk-capability-matrix.md)).

### GitHub Merge Queue 의 복제

로컬 scheduler(`issue-merge-scheduler.mjs`)는 PR 순서와 대기 사유만 기억한다. merge 는 `gh pr merge` 로 GitHub 에 맡기고, base 에 merge queue 가 있으면 queue 에 들어간 것을 merge 로 보지 않는다(`MERGE_QUEUED`, ADR-014). 복제가 아니다. 유지한다.

### 기존 에이전트 역할과 겹치는 로직

resolver·critic·리뷰는 에이전트에 남아 있고 스크립트는 사실 수집과 판정만 한다. herdr-orch 의 `watch.sh` 는 자기 tab 이벤트를, issue-watch 의 watchdog 은 배치 전체를 본다. watchdog 은 #257 뒤로 의존 판정을 `issue-merge deps --facts` 에 맡긴다([21](21-watch-integration.md)). 겹치는 로직 없음.

### Database·Daemon

없다. 상태는 `<git-common-dir>/samsara/` 아래 JSON 파일이고 상주 프로세스는 없다. `detached: true` 는 hook 프로세스 그룹을 한 번에 끝내려는 용도다.

### 이중 정본

| 대상 | 판정 | 조치 |
| --- | --- | --- |
| scheduler 가 `merging`·`verifying`·`completed`·`recovery-required` 를 파일에 저장한다 | 매 sync 마다 Journal 과 원격 PR 상태에서 다시 파생하고 저장값을 판정 근거로 쓰지 않는다(`issue-merge-scheduler.mjs` 머리 주석, 5.3). 저장값은 `queue`·`overview` 가 보여 주는 마지막 관측이다 | 유지 |
| scheduler `dependencyIds` | 매 sync 마다 이슈 본문 `## 선행 이슈` 에서 다시 계산한다(ADR-012). 19.3 필드 | 유지 |
| Journal `provider` 와 `providerSelection.provider`, `repositoryId` 와 `gitCommonDir` | 같은 레코드 안의 파생값이다. 선택 결과와 선택 근거, 식별자와 경로를 함께 남긴다. 레코드를 고치는 쪽이 하나라 갈라지지 않는다 | 유지 |
| `issue-observe.mjs` 가 scheduler 파일을 직접 읽는다 | 다른 스킬 모듈을 import 할 수 없어 읽기만 따로 한다. 읽지 못한 파일을 오류로 끝내지 않고 목록에 남기는 점이 `loadStore` 와 다르다 | 유지 |
| 저장소 설정 `git.baseBranch` 와 사용자 설정 `git.defaultBaseBranch` | 앞은 이 저장소에서 판별한 기록, 뒤는 판별이 안 될 때 쓰는 사용자 습관이다. 순서는 `detectBase` 하나가 정한다(ADR-019) | 유지 |

### 공통 코드 중복 (29.4)

위 표의 쓰기 다섯 벌 외에 같은 일을 하는 코드 두 묶음을 이 이슈에서 하나로 모았다. 셋 모두 다음 배치 이슈(#340)로 넘겼다가 동작을 바꾸지 않는 정리라 이 이슈 범위로 되돌렸다.

| 대상 | 판정 | 조치 |
| --- | --- | --- |
| 요청 키 검증(`isRecord`·`exactKeys` 류)이 `issue-phase-contract.mjs`, `issue-start-phase.mjs`, `issue-merge-phase.mjs`, `issue-end.mjs`, `issue-merge-guard.mjs` 에 다섯 벌 | 비교 로직과 메시지 형식은 같고 던지는 오류 종류(`PhaseContractError`, `RequestError`, `TypeError`, `Error`, 불리언)만 다르다 | 이 이슈에서 반영. `issue-phase-contract.mjs` 가 `isRecord`·`hasExactKeys`·`exactKeys` 를 export 하고, 호출자는 오류를 만드는 `report` 만 넘긴다. 메시지와 오류 종류는 그대로다 |
| 민감값 가림 두 벌. `worktree-environment.mjs` `redactSecrets` 가 hook 환경의 값을 가린 뒤 `issue-redact.mjs` `redact` 가 다시 가렸다 | 환경변수 이름 규칙과 토큰 패턴이 조금씩 달랐다 | 이 이슈에서 반영. `redact(value, env)` 하나로 합쳤다. 토큰 패턴은 두 벌의 합집합이다. 환경변수 값은 `process.env` 와 넘긴 `env` 에서 모아 긴 값부터 가린다. 이름 규칙도 합집합이되 `AUTHOR` 로 끝나는 이름 조각은 뺐다. hook 로그 쪽 규칙(`auth`)을 그대로 합치면 Journal·실패 출력까지 `GIT_AUTHOR_NAME`·`GIT_AUTHOR_EMAIL` 값을 가리게 되기 때문이다(리뷰에서 발견). 그래서 hook 로그는 작성자 정보를 더 이상 가리지 않고, Journal·실패 출력은 `AUTHORIZATION` 이름의 값을 새로 가린다. `issue-redact.test.mjs` 가 이 규칙을 고정한다 |

## 22.3 설정 중복

설계가 예로 든 세 쌍은 모두 없다.

- `provider` + `worktrunk.enabled`. Provider 선택은 `git.provider`(`native`·`worktrunk`·`auto`) 하나다. 대체 실행도 `auto` 로만 정하고 별도 키가 없다(ADR-010).
- `dependencyMode` + `stackedBranch.enabled`. 둘 다 없다. Stacked Branch 는 보류했다(ADR-015, [17](17-stacked-preview-necessity.md)).
- `recovery.mode` + rollback 플래그. 설정 키가 없다. 복구는 CLI `--recover` 하나다(ADR-005).

나머지 키도 대조했다. 같은 동작을 두 키가 정하는 곳은 없다.

| 후보 | 판정 |
| --- | --- |
| `git.worktrunk.hooksEnabled` 와 `git.worktrunk.autoSetup` | 앞은 환경 준비에서 hook 을 돌릴지, 뒤는 워크트리 직후 자동으로 준비할지다. 무엇과 언제라는 서로 다른 축이다. 이름이 `worktrunk` 아래지만 native 에서도 동작해 읽는 사람을 헷갈리게 한다. 키 이름을 바꾸면 사용자 설정 이관이 필요하고 이 비용이 이름 정리의 이득보다 커서 바꾸지 않는다 |
| `git.provider` 와 `provider.type` | 워크트리 실행기와 이슈 트래커다. 이름만 비슷하다 |
| `merge.noCi` | 스키마에는 정책 키로 표시했지만 `readNoCi` 가 저장소 설정만 읽는다. ADR-019 가 v0.3.x 계약 유지로 정한 예외다 |
| `--layout`, `--base`, `ci --set` | ADR-019 의 명시적 override 다. 설정과 같은 동작을 다른 경로로 정하는 것이 아니라 이번 실행에만 덮는다 |
| `SAMSARA_*` 환경변수 | `SAMSARA_WORKTRUNK_TIMEOUT_MS`, `SAMSARA_LOCK_OWNERS`, `SAMSARA_AGENT_LAUNCH`, `SAMSARA_ENV_*` 는 설정 키와 겹치지 않는다. `SAMSARA_TEST_WT`, `SAMSARA_FAULT*` 는 테스트 전용이다 |

## 29.4 유지보수성 (기준선 대비)

`node .issue/219/evidence/metrics.mjs 58c9350 <ref>` 의 결과다. 손으로 쓴 코드는 `skills`·`tools`·`scripts`·`hooks` 의 `.mjs`·`.js`·`.sh`·`.py`·`.ps1` 중 테스트와 `tools/shared` 생성 사본을 뺀 것이다.

| 지표 | 기준선 `58c9350` | 점검 전 `888cb27` | 점검 후 | 해석 |
| --- | ---: | ---: | ---: | --- |
| 손으로 쓴 파일 | 55 | 56 | 56 | 기능은 늘었지만 사본을 원본 하나로 모아 파일 수는 거의 그대로다 |
| 손으로 쓴 줄 | 17,642 | 22,197 | 22,131 | +26%. Provider·Journal·lock·복구·scheduler·승인·환경 준비가 들어왔다 |
| 공통 모듈 원본 / 생성 사본 | 0 / 3(부분 블록 비교) | 17 / 64 | 17 / 64 | 사본은 손으로 고치지 않고 빌드로만 만든다. 원본 하나를 고치면 사본이 최대 7개 바뀐다 |
| 외부 런타임 의존성 | 1 (`ajv`) | 0 | 0 | ontology 검증기가 `ajv` 없이 동작한다(ADR-018). R-12 해소 |
| 설정 스키마 키(끝 값) | 스키마 없음 | 30 | 30 | 모든 키가 스키마에 형식·허용값·기본값을 갖는다(ADR-019) |
| 테스트 파일 / 테스트 선언 | 21 / 208 | 53 / 817 | 54 / 820 | 실행 기준으로는 212건에서 876건이다([16](16-test-status-report.md)) |
| 테스트 코드 줄 | 3,938 | 17,359 | 17,363 | 제품 코드 1줄당 0.22줄에서 0.78줄이다. 병렬·장애 주입 통합 테스트가 대부분이다 |
| 오류 코드 문자열 | 23 | 76 | 76 | 새 실패 유형. 코드와 exit 대응은 [19](19-error-code-map.md) |

변경 영향 범위는 `58c9350..888cb27` 의 first-parent 커밋 51개에서 셌다. 커밋 하나가 바꾼 제품 코드 파일은 중앙값 12개, 90분위 24개, 최대 45개다. 생성 사본을 빼면 중앙값 8개, 90분위 13개, 최대 17개다. 생성 사본은 `build-shared-modules.mjs` 가 만들고 `check-shared` 가 검사하므로 리뷰 대상은 뒤의 숫자다.

새로 생긴 실패 유형은 크게 넷이다. Journal·lock·scheduler 파일의 손상과 다른 스키마(`*_CORRUPT`, `*_UNSUPPORTED_SCHEMA`), 다른 프로세스와의 경합(`LOCK_TIMEOUT`, R-29·R-30), 승인 레코드 불일치(`STALE_*`, `APPROVAL_*`), 중단 뒤 재조정 대기(`*_RECOVERY_REQUIRED`)다. 모두 멈추고 이유를 알리는 쪽이며 자동으로 지우거나 되돌리지 않는다. 손상 파일을 사람이 지워야 하는 경우가 새 운영 부담이다.

## 넘긴 것

| 이슈 | 내용 | 성격 |
| --- | --- | --- |
| #339 | T32(통합 검증 실패 뒤 복구), T56(PR 생성 중복 방지)은 처리가 있지만 실행하는 자동 테스트가 없다 | 0.4.0 명세(26.2) 미충족, `version:0.4.0` |
| #341 | 전체 회귀 러너와 `verify-distribution` 을 릴리즈 흐름에 묶기(R-17) | 릴리즈 흐름의 동작 변경, 다음 배치 |
