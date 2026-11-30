## 작업 요약

워크트리 생성이 중간에 끊긴 뒤 다시 실행하면, 다음 실행이 Journal 기록과 실제 Git 상태를 대조해 중단 사실과 분류를 알려 줍니다.
안전한 경우에만 필요한 단계를 이어서 합니다. 다른 주체가 바꾼 상태나 확정할 수 없는 상태는 덮지 않고 보류합니다.

- `tools/shared/issue-recovery.mjs` 가 단일 원본입니다. 작업별 처리기(워크트리 생성, 설정 갱신)와 checkpoint ref API 를 담았습니다. 범용 rollback 은 없습니다.
- 분류는 `not-executed`, `partially-executed`, `already-completed`, `externally-modified`, `conflicting-state`, `unknown-state` 여섯 가지입니다.
- 이어서 실행하려면 `--recover` 승인이 필요합니다(기본값은 승인 필요). 보류면 `RECOVERY_HOLD=1` 과 exit 7 로 멈춥니다.
- 사용자가 확인한 기록은 `--dismiss <operationId>` 로 Journal 만 닫습니다. Git 상태는 건드리지 않습니다.
- 재조정부터 결과 기록까지 `issue` lock 안에서 합니다. 그래서 남은 `running` 기록은 이미 죽은 프로세스의 것입니다.
- 생성의 `completed` 는 `.issue/<n>/` 복사 뒤에 기록합니다.

## 변경 전후

임시 bare 원격, clone, 가짜 HOME 에서 같은 스크립트(`probe.mjs`)로 관측했습니다. PATH 앞에 둔 git wrapper 가 정해진 순간에 issue-start 프로세스를 실제 SIGKILL·SIGTERM 으로 죽입니다. 화면이 없는 작업이라 이미지 대신 관측 로그를 증거로 남깁니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| S1 브랜치 생성 후 SIGKILL → 재실행 | 조용히 기존 브랜치에 붙임(exit 0). 기록은 `running` 으로 남음 | `partially-executed`/`attach-worktree` 로 알리고 exit 7. `--recover` 로 브랜치 1개·워크트리 1개로 완료 |
| S2 worktree add 후 SIGKILL → 재실행 | 조용히 재사용. 기록은 `running` | `partially-executed`/`copy-issue-metadata` 로 알리고 exit 7. `--recover` 로 메타데이터만 복사하고 `completed` |
| S3 메타데이터 복사 전 SIGKILL → 재실행 | 조용히 재사용. 기록은 `running` | S2 와 같음 |
| S4 브랜치 생성 후 중단, 다른 주체가 브랜치에 커밋 | 움직인 브랜치에 그대로 워크트리를 붙임(exit 0) | `externally-modified`, `--recover` 로도 exit 7. 브랜치 HEAD 유지, 워크트리 만들지 않음 |
| S5 중단 뒤 사용자가 워크트리 파일 수정 | 조용히 재사용 | `externally-modified`, `--recover` 로도 exit 7. 사용자 변경 보존 |
| S6 재실행 때 git status 조회 실패 | 조용히 재사용 | `unknown-state` · `retryable=false` · exit 7. 기록은 바꾸지 않음 |
| S7 worktree add 후 SIGTERM | 기록이 `running` 으로 남고 드러나지 않음 | S2 와 같이 분류·완료 |
| S8 완성된 워크트리에 `interrupted`(`PROCESS_EXITED`) 기록 | 기록이 그대로 남음 | `already-completed` 로 판정해 `completed`(`RECONCILED`), exit 0 |
| S9 checkpoint ref 전송 | API 없음 | `git push`·`git push --all` 은 원격에 `refs/samsara` 없음, `git push --mirror` 는 전송 |

원본: [before/probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/probe.txt) · [after/probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/probe.txt) · [before/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/tests.txt) · [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/tests.txt) · [probe.mjs](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/probe.mjs)

## 완료 기준 대응

| 완료 기준 | 근거 |
| --- | --- |
| 워크트리 생성의 각 단계(브랜치 생성 후, worktree add 후, 메타데이터 복사 전)에서 프로세스를 죽인 뒤 재실행하면 중복 생성 없이 완료된다(T06, T07) | 통합 테스트가 세 단계와 SIGTERM 을 실제 신호로 끊습니다. 재실행은 exit 7 로 알리고, `--recover` 뒤 브랜치 수·붙은 워크트리 수·`repo-issue-129*` 디렉터리 수가 모두 1인지 셉니다. `git worktree add` 실패로 `recovery-required` 가 남은 기록(T07)도 같은 방식으로 끝납니다 |
| 중단 뒤 다른 주체가 브랜치나 워크트리를 바꿨으면 자동 진행하지 않고 보류한다(T33, T57) | 브랜치에 외부 커밋, 워크트리에서 외부 커밋, 다른 경로에 같은 브랜치 워크트리, 다른 브랜치로 재요청의 네 경우 모두 `--recover` 를 붙여도 exit 7 이고 Git 상태가 그대로입니다 |
| 상태를 확정할 수 없으면 unknown-state 로 보고하고 재시도 가능으로 표시하지 않는다(T59) | `git status` 실패를 주입하면 `RECOVERY=… unknown-state retryable=false action=inspect`, exit 7 이고 기록은 `running` 그대로입니다. 단위 테스트에서 세 보류 분류가 모두 `retryable=false` 입니다 |
| checkpoint ref 가 `git push`, `git push --all` 로 전송되지 않고, `--mirror` 에서의 동작을 문서에 적는다(T66) | 실제 bare 원격으로 확인했습니다. `push`·`push --all` 뒤 원격에 `refs/samsara/` 가 없고, `--mirror` 는 보냅니다. ADR-017 에 결정과 mirror 동작을 적었습니다 |
| 복구 과정에서 dirty 워크트리의 사용자 변경이 보존된다(T08) | 수정한 tracked 파일과 untracked 파일이 재실행, `--recover`, `--dry-run --recover` 를 거친 뒤에도 내용 그대로입니다 |

#203 에서 넘어온 두 항목도 처리했습니다.
- `completed` 기록이 실패한 뒤 정상 종료해 `interrupted`(`PROCESS_EXITED`)로 남은 완성 워크트리는 `already-completed` 로 판정해 `completed` 로 닫습니다(S8).
- Ctrl+C·SIGTERM 으로 `running` 이 남은 작업도 실제 상태로 판정합니다(S7). ADR-005 와 journal 주석의 SIGKILL 문구를 SIGINT·SIGTERM 까지 넓혔습니다.

## 변경 파일

- `tools/shared/issue-recovery.mjs` 는 신규 모듈입니다. 분류, 관측, Journal 정리(`settleOperation`), 설정 갱신 재조정, checkpoint ref(`createCheckpoint`·`readCheckpoint`)를 담았습니다.
- `tools/shared/issue-recovery.test.mjs` 는 신규 단위 테스트 6건입니다.
- `tools/shared/issue-journal.mjs` 에 `recoveryAction` 필드를 더했고, 종료 신호 주석을 고쳤습니다.
- `skills/issue-start/scripts/issue-start.mjs` 를 바꿨습니다.
  - `worktree` 에 재조정, issue lock, `--recover`, `--dismiss` 를 넣었고, `completed` 를 메타데이터 복사 뒤로 옮겼습니다.
  - `base --set`·`--default` 는 이미 같은 값이면 다시 쓰지 않고, 읽을 수 없는 설정 파일을 덮지 않습니다.
- `skills/issue-start/scripts/issue-start-recovery.test.mjs` 는 신규 통합 테스트 16건입니다.
- `skills/issue-start/references/worktree.md` 에 재조정 절을 더했고, `SKILL.md` 5단계에 exit 7 안내를 넣었습니다.
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-005 에 재조정 결정을 적었고, ADR-017 을 accepted 로 바꿨습니다.
- `scripts/build-shared-modules.mjs` 의 issue-start 사본에 `issue-recovery.mjs` 를 추가했습니다. 사본·계약 번들은 빌드로 다시 만들었습니다.

## 검증

- 같은 범위(`skills/issue-start`, `tools/shared`, `scripts`) 테스트는 변경 전 198건, 변경 후 220건이 모두 통과했습니다. 전체 스킬 테스트는 499건이 모두 통과했습니다.
- 새 통합 테스트는 변경 전 코드에서 처음 12건이 모두 실패하는 것을 확인했습니다. 리뷰 뒤 추가한 회귀 테스트(옮겨 온 `.issue` 판정)도 수정 전 코드에서 실패합니다.
- `sh scripts/check-shared.sh` 결과는 14개 원본, 45개 사본 일치입니다. `node scripts/build-phase-capability-bundle.mjs --check` 는 3개 번들 일치입니다.
- 코드 리뷰는 세 번 했습니다.
  - 1차는 medium 2건, low 4건이었습니다. 기준 브랜치가 `.issue` 무시를 커밋하지 않으면 옮겨 온 메타데이터를 사용자 변경으로 보던 문제와, 보류 기록을 닫을 방법이 없던 문제를 고쳤습니다.
  - 2차는 medium 1건, low 7건이었습니다. `unknown-state` 로 남은 기록을 닫을 수 없던 문제를 고쳤습니다. low 중 `--dismiss` 인자 검사, `status` 의 optional lock, `base --set` 원격 검증 누락도 고쳤습니다.
  - 3차는 critical·high·medium 0건, low 3건입니다.
- `commit-check` 는 빌드 사본과 계약 번들 5개 경로를 승인 필요로 보고했습니다. 요청 지시(사본은 빌드로 생성)에 따라 `approved-scope.json` 에 적고 커밋했습니다. secret 검사는 clean 입니다.

## 남은 이슈

- (리뷰 low) 워크트리의 `.issue/` 는 git status 에서 한 줄로 접혀 보입니다. 그래서 사용자가 그 아래 새로 만든 파일은 사용자 변경으로 세지 않습니다. 재조정은 아무 파일도 덮거나 지우지 않아 내용이 사라지지는 않습니다.
- (리뷰 low) 생성 계획을 issue lock 밖에서 계산합니다. 같은 이슈를 동시에 실행하면 뒤 프로세스가 낡은 계획으로 `PATH_EXISTS`(exit 1)에 빠질 수 있습니다. 중복 생성은 일어나지 않습니다.
- (리뷰 low) "메타데이터 복사 전" 주입은 provider 의 생성 확인 단계(`git worktree list`)에서 끊습니다. 그 뒤 복사 직전까지는 Git·파일 쓰기가 없어 관측 상태가 같습니다. 다만 그 구간을 따로 끊지는 않습니다.
- (#203 리포트 low, 이 이슈 완료 기준과 무관) journal 의 "실제 상태 조회 실패 시 성공을 completed 로 닫는 경로"와 "보존 정리 중 임시 파일 ENOENT 경로"의 회귀 테스트 공백은 그대로입니다.
- checkpoint 는 API 와 검증만 있고, 쓰는 곳은 commit·rebase 복구를 맡는 후속 기능 이슈입니다. Native 워크트리 제거 전 백업 ref 는 #208 에서 정합니다.
- 설정 파일 쓰기의 원자성·동시 갱신 보호는 #204 범위입니다. 이 이슈는 `issue-common.mjs` 를 건드리지 않았습니다.
