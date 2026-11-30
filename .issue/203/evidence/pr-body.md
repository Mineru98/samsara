관련 이슈: [#203 Operation Journal 추가](https://github.com/Mineru98/samsara/issues/203) (통합 테스트 뒤 close)

## Why

워크트리 생성 같은 변경 작업이 중간에 끊기면 어디까지 실행됐는지 알 방법이 없었습니다. 다음 실행은 Git 상태에서 추론만 했습니다.
이 PR 은 작업의 의도와 진행을 남기는 파일 기반 Operation Journal 을 추가하고, `issue-start worktree` 의 생성 경로 한 곳에 연결합니다.
Journal 은 정본이 아닙니다. 승인 여부를 정하지 않고, 기록한 상태(`status`)와 관측한 상태(`observedState`)를 나눠 저장합니다. 둘이 어긋나면 실제 Git 상태가 맞습니다.

## 변경 내용

- `tools/shared/issue-journal.mjs` 는 신규 단일 원본입니다. 상태 10개의 허용 전이를 `TRANSITIONS` 표 하나로 정하고, 표 밖 전이는 `JOURNAL_INVALID_TRANSITION` 으로 거부합니다. 레코드는 `<git-common-dir>/samsara/journal/<operationId>.json` 에 작업마다 하나씩 둡니다. 쓰기는 임시 파일, fsync, rename 순서로 원자적입니다. sha256 checksum 으로 잘림을 감지하고, 권한은 0700/0600 입니다. symlink 는 거부합니다. `errorSummary`·`observedState` 의 secret 은 가리고, 끝난 작업은 30일 또는 200개를 넘으면 지웁니다.
- `skills/issue-start/scripts/issue-start.mjs` 의 `cmdWorktree` 는 requested, prepared, running 을 거쳐 completed 로 기록합니다. 실행 전 실패는 `failed` 입니다. 실행 중 실패는 실제 상태를 다시 관측해 변화가 없으면 `failed`, 일부가 남았으면 `recovery-required`, 관측하지 못하면 `interrupted` 로 남깁니다. dry-run 과 기존 워크트리 재사용은 기록하지 않습니다. 생성 뒤 기록이 실패하면 경고만 내고 `.issue/<번호>/` 복사를 이어 갑니다.
- `scripts/build-shared-modules.mjs` 는 issue-start 사본 대상에 `issue-lock.mjs` 와 `issue-journal.mjs` 를 추가합니다. 사본 2개와 계약 번들 3개는 빌드 출력입니다.
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-005 에는 상태 기계와 21.2 이벤트 메타데이터 매핑을, ADR-006 에는 저장 위치·원자적 쓰기·권한·보존 정책을 적었습니다.
- 테스트는 `tools/shared/issue-journal.test.mjs` 단위 17건과 `skills/issue-start/scripts/issue-start-base.test.mjs` 통합 5건을 추가했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs tools/shared/*.test.mjs scripts/*.test.mjs` 는 374건 모두 통과합니다. 같은 범위(issue-start, tools/shared, scripts)는 변경 전 117건, 변경 후 139건입니다.
- `sh scripts/check-shared.sh` 결과는 12개 원본, 35개 사본 일치입니다. `node scripts/build-phase-capability-bundle.mjs --check` 결과는 closure 58/58 일치입니다.
- T54 kill 테스트는 쓰는 도중 SIGKILL 을 15번 하고 매번 레코드가 정상인지 봅니다. 5회 연속 통과했습니다.
- 코드 리뷰는 3회 했습니다. 1차 medium 1건(secret 가림이 저장 위치를 바꿔 다음 전이가 실패)과 2차 low 1건(생성 뒤 기록 실패가 `.issue/` 복사를 막음)은 회귀 테스트가 수정 전 코드에서 실패하는 것을 확인한 뒤 고쳤습니다. 최종 결과는 critical·high·medium 0건, low 3건이고 이슈 리포트의 남은 이슈에 적었습니다.
- `issue-end commit-check` 결과는 범위 승인 불필요, secret `clean-within-scanner-scope` 입니다. 빌드 출력 5개는 `.issue/203/approved-scope.json` 에 적었습니다.

## 증거

[전후 리포트 보기](https://github.com/Mineru98/samsara/issues/203#issuecomment-7288142680)
