## 작업 요약

진행 중이거나 중단된 작업, 남은 lock, scheduler, herdr agent 를 파일을 열지 않고 보는 읽기 전용 조회를 추가했습니다.
명령은 `issue-start.mjs operations|worktrees|locks|queue|agents|doctor [--json]` 입니다. 매번 Journal(#203)·lock(#202)·scheduler(#215) 파일과 실제 Git 상태에서 계산하고, 따로 저장하거나 외부로 보내는 것은 없습니다.
herdr-orch `start-tab.sh` 는 tab 을 만들기 전에 `agents --for <이름>` 을 조회합니다. 같은 이슈에 같은 역할의 agent 가 이미 있으면 아무것도 만들지 않고 exit 4 로 멈춥니다.

## 변경 전후 (재현)

같은 재현 스크립트(`.issue/217/evidence/repro-217.mjs`)를 /tmp 임시 저장소, 가짜 herdr·gh 로 돌렸습니다. 준비한 상태는 넷입니다. `worktree 129` 를 브랜치 생성 직후 SIGKILL 해서 남긴 중단된 워크트리 생성, 살아 있는 프로세스가 쥔 issue-901 lock 과 그 lock 을 기다리는 대기자, 소유자가 끝난 issue-902 lock 입니다.

| 시나리오 | 전 (`649a4e7`) | 후 |
| --- | --- | --- |
| `operations`·`doctor`·`locks`·`worktrees`·`queue`·`agents` (사람용·`--json` 12개) | 12개 모두 exit 1 `알 수 없는 모드` | 모두 exit 0 |
| 중단된 워크트리 생성 | 볼 방법 없음 | `중단됨 worktree-create #129 running`, 재조정 `partially-executed`, 복구 명령 `worktree 129 --branch … --path … --dry-run` → `--recover` / `--dismiss <id>` |
| lock 소유자 구분 | 볼 방법 없음 | `살아 있음 issue 901` / `대기 중 issue 901 (…tmp, pending)` / `회수 가능 issue 902` / `회수 가능 issue 129` |
| doctor | 없음 | `✗ RECOVERY_REQUIRED` 2건(Journal, scheduler PR #41), `! LOCK_STALE` 2건, `· LOCK_HELD` 1건, `· LOCK_WAITING` 1건(대기자) |
| 조회 전후 저장소·index·Journal·lock·scheduler 스냅샷 | 같음 | 같음 |
| issue-901 agent 가 working 인데 `start-tab.sh issue-901` | **exit 0, tab create 1회 (중복 기동)** | **exit 4** `ALREADY_RUNNING:issue-901@w1:p5`, tab create 0회 |
| agent 가 없는 `start-tab.sh issue-903` | exit 0, tab create 1회 | exit 0, tab create 1회 (그대로) |

원본은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/217/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/217/evidence/after/repro.txt) 입니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| 중단된 워크트리 생성을 operations·doctor 가 항목과 복구 안내로 보여 준다 | 위 재현 표. 테스트는 안내 명령을 그대로 실행해 `--dry-run` 이 같은 분류를 내고 `--recover` 뒤 `operations` 가 비는 것까지 본다 |
| 살아 있는 소유자의 lock 과 회수 가능한 lock 구분 | `ownerState` `alive`·`child-alive` = 살아 있음, `dead`·`reused-pid` = 회수 가능(`reclaimable: true`), `unknown` = 확인 불가. 대기자가 써 둔 `pending` 기록은 lock 을 쥔 것이 아니라서 `대기 중`(doctor `LOCK_WAITING`)으로 따로 보인다. 테스트는 실제 대기 프로세스를 띄워 확인하고(수정 전 코드에서는 `살아 있음` 으로 나와 실패), holder 를 죽인 뒤 같은 lock 이 회수 가능으로 바뀌는 것까지 본다 |
| `--json` 이 문서화된 구조와 일치 | `skills/issue-start/references/observe.md` 의 `json observe:<명령>` 블록 7개를 테스트가 읽어 실제 출력과 키·타입을 대조한다. 문서의 모든 배열 구조가 원소 하나 이상으로 대조됐는지도 확인한다 |
| 조회 전후 상태 불변 | lock 은 잡거나 회수하지 않고 기록만 읽는다(`inspectLocks`). git 은 `--no-optional-locks`. 테스트가 `samsara/`·`~/.issue/` 파일 내용과 mtime, index 내용과 mtime, `status --ignored`, worktree, ref 를 전후 비교한다 |
| herdr-orch 가 이미 agent 가 붙은 이슈를 다시 띄우지 않는다 | `start-tab.test.mjs` 6건. 같은 이름(herdr 전체), 같은 이슈의 착수 tab, 그 워크트리 안의 이름 없는 agent 는 막는다. 착수 tab 이 있어도 merge tab 은 열린다. 조회 실패는 `AGENT_LOOKUP_FAILED` 로 막는다 |
| 13 Phase 2: doctor 가 남은 lock, 중단된 journal, 라벨·state 불일치를 보고 | `LOCK_STALE`·`LOCK_OWNER_UNKNOWN`, `RECOVERY_REQUIRED`, `LABEL_STATE_MISMATCH`(열린 이슈에 `status:close`, R-16). 트래커 조회는 열린 이슈 목록 1회이고 `--offline` 이면 건너뛴다. 조회 실패는 `REMOTE_STATE_UNKNOWN` 으로 통과로 보지 않는다 |
| 오류 25장 구조와 exit code 대응표 | doctor `findings[]` 와 조회 실패 `error` 가 `code, message, operationId, observedState, expectedState, retryable, recoveryRequired, suggestedAction`. 대응표는 `docs/architecture/0.4.0/14-error-code-map.md` |

## 설계 결정

- 조회는 issue-start 의 하위 명령입니다(설계 21.4 "기존 Plugin 호출 방식"). 구현은 `skills/issue-start/scripts/issue-observe.mjs` 하나입니다. 공유 판정은 단일 원본인 tools/shared 에서 export 해 씁니다. lock 소유자 판정 `inspectLocks` 와 worktree lock id 정규화 `worktreeId` 는 `issue-lock.mjs` 에, 사용자 변경 판정 `worktreeDirty` 는 `issue-recovery.mjs` 에 있고, `observeWorktreeCreate` 도 같은 함수를 씁니다. 조회 모듈에는 복제가 없습니다. scheduler 의 `executorAlive` 처럼 lock 을 잡아 보는 방식은 회수가 일어나 조회에 쓰지 않습니다.
- `active` 는 그 이슈 lock(이슈를 모르면 워크트리 lock)을 살아 있는 프로세스가 쥐고 있다는 뜻입니다. 진행 중인 작업에는 복구 안내를 내지 않고, 멈춘 워크트리 생성은 `issue-recovery` 처리기로 실제 상태를 분류합니다(Journal 은 쓰지 않음).
- agent 는 작업 폴더가 이 저장소 안에 있는 것만 이슈에 대응시킵니다. 이슈 번호가 저장소마다 따로라서입니다. 다만 herdr 이름은 서버 전체에서 하나라 같은 이름 충돌은 다른 저장소 agent 까지 봅니다.
- watchdog(`.issue/watchdog/`)과 정본이 겹치지 않습니다. 이 조회는 아무것도 저장하지 않습니다. 둘의 통합은 #257 입니다.
- doctor 는 문제가 있어도 exit 0 이고 판정은 `ok` 로 봅니다. 조회 실패만 exit 1, 옵션 오류는 exit 2 입니다.

## 변경 파일

- `skills/issue-start/scripts/issue-observe.mjs`: 조회 6종, 사람용·JSON 출력, doctor
- `skills/issue-start/scripts/issue-start.mjs`: 하위 명령 연결과 usage
- `tools/shared/issue-lock.mjs`: `inspectLocks`, `worktreeId` export (사본 7개는 `build-shared-modules.mjs` 로 생성)
- `tools/shared/issue-recovery.mjs`: `worktreeDirty` export, `observeWorktreeCreate` 가 재사용 (사본 1개)
- `skills/herdr-orch/scripts/start-tab.sh`: tab 생성 전 중복 agent 조회, exit 4
- `skills/issue-start/references/observe.md`: 명령·판정·복구 안내·JSON 구조 정본
- `docs/architecture/0.4.0/14-error-code-map.md`, `README.md`: 내부 오류 코드 ↔ exit code 대응표
- `skills/issue-start/SKILL.md`, `skills/herdr-orch/SKILL.md`, `skills/herdr-orch/references/codex.md`: 안내
- 테스트: `issue-observe.test.mjs` 10건, `start-tab.test.mjs` 6건
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 빌드 재생성

## 검증

- 저장소 전체 `git ls-files '*.test.mjs'` 45개 파일, 704건 중 697건 통과, 7건 skip, 실패 0건입니다. 착수 전 기준선은 520건 범위에서 514건 통과, 6건 skip 이었습니다. [after/full-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/217/evidence/after/full-tests.txt), [before/baseline-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/217/evidence/before/baseline-tests.txt)
- 한 번은 `watchdog.test.mjs` 의 "1회 점검" 이 부하 중 `0분 1초` 를 찍어 실패했습니다. 시간에 기대는 기존 테스트이고 이번 변경과 관계없습니다. 단독 3회와 전체 재실행에서 통과했습니다. [after/full-tests-run1-watchdog-flake.txt](https://github.com/Mineru98/samsara/blob/main/.issue/217/evidence/after/full-tests-run1-watchdog-flake.txt)
- `build-shared-modules.mjs --check` 15개 원본·56개 사본 일치, `check-shared.sh` 통과, `build-phase-capability-bundle.mjs --check` 83/83 일치
- 구현과 분리된 코드 리뷰를 5회 돌렸습니다. critical·high 는 0건이었습니다. medium 4건은 모두 이 이슈에서 고치고 테스트를 붙였습니다. 다른 저장소 agent 오인, 이름 없는 agent 처리, herdr 전역 이름 충돌, 실패한 tab 재기동 안내입니다. 오케스트레이터 검토에서 나온 두 건(대기자 pending 을 `LOCK_HELD` 로 보이던 잘못된 보고, `realish`·`dirtyOf` 복제)도 `e8ad966` 에서 고쳤습니다. 최종 기록은 `e8ad966`, low 7건입니다.

## 남은 이슈

리뷰의 low 7건은 동작을 깨지 않아 남깁니다.
- herdr-orch 착수 표의 `NOT_STARTED` 행에 "다시 열기 전 닫기" 가 빠져 있고, `ALREADY_RUNNING` 출력에는 tab id 가 없습니다. pane 으로 tab 을 찾아야 합니다.
- agent 의 워크트리 대응은 이슈 번호가 있는 워크트리만 봅니다. 주 체크아웃·detached 워크트리의 agent 는 `worktrees.agents` 에 나오지 않습니다.
- agent 대응에서 워크트리 경로를 비교마다 다시 풉니다(파일시스템 호출만 늘어남).
- symlink 경로로 `active` 정규화를 확인하는 테스트가 없습니다.
- 대기자가 쓰다 죽어 읽을 수 없는 pending 파일은 lock 코드도 지우지 않아 doctor 에 info 로 계속 남습니다. 다른 호스트의 pending 에도 "쓰는 중일 수 있다" 문구가 붙습니다.
- `worktreeDirty` 로 옮기면서 `observeWorktreeCreate` 오류 문장에서 git stderr 가 빠졌습니다.
- 새 pending 테스트의 대기 루프에 시간 초과 단언이 없습니다.
- (기존) `watchdog.test.mjs` 의 시간 의존 단언
