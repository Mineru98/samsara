## 작업 요약 (마지막 재진입 갱신)

main 에 들어간 #356 의 CLI 출력 규칙(문구에 `undefined` 누출 0건, 오류 접두어·문체)에 걸리던 low 3건을 오케스트레이터 지시대로 고쳤습니다. 이어서 남아 있던 `schemaVersion undefined` 를 고치고, 이 PR 이 만든 scheduler·settings 사유 문구 전체를 훑어 값이 없을 때(undefined·null) 그대로 찍히는 자리를 '없음' 으로 바꿨습니다. 이 리포트는 최종 커밋(907a564) 기준입니다.

| 문구 | 전 (6d80f7a) | 후 (907a564) |
| --- | --- | --- |
| scheduler 항목에 `status` 가 없음 → `schedule mark` | `항목 101 의 status undefined 는 허용되지 않는다` | `항목 101 의 status 없음 (가능: discovered\|waiting\|…\|cancelled)` |
| scheduler 항목에 `prNumber` 가 없음 | `항목 101 의 prNumber undefined 가 항목 키와 다르다` | `항목 101 의 prNumber 없음 (필요: 양의 정수)` |
| 저장 파일에 `schemaVersion` 이 없음 | `schemaVersion undefined` | `schemaVersion 없음 (지원: 1)` |
| 항목 필드가 `null` | `issueId 가 양의 정수가 아니다` | `issueId 없음 (필요: 양의 정수)` (null 도 없음으로 본다) |
| 그 밖의 필드 값이 틀림 | `issueId 가 양의 정수가 아니다` (받은 값 없음) | `issueId 값이 맞지 않는다 (받은 값: 0, 필요: 양의 정수)`, 받은 값은 40자에서 줄임 |
| 손상 사용자 설정 → `doctor --offline` | `✗ SETTINGS_CORRUPT  SETTINGS_CORRUPT: <파일> — JSON 이 아니다. …` | `✗ SETTINGS_CORRUPT  <파일> — JSON 이 아니다. …` (JSON `message` 도 같음) |
| 저장소 설정의 `provider.github` 무시 경고 | `… 는 읽지 않습니다. 접속 설정은 사용자 설정(…)에 둡니다.` | `… 는 읽지 않는다. 접속 설정은 사용자 설정(…)에 둔다.` |

원본 출력: [before/r4-wording.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/r4-wording.txt) · [after/r4-wording.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/r4-wording.txt). 재현 도구: [repro-r4.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-r4.sh).

회귀 테스트. `entryProblem` 단위 테스트가 없는 필드·틀린 값·키 불일치 문구를 그대로 고정하고, scheduler 표 테스트에 `status`·`prNumber` 없음 2가지를 더해 schedule·mark 출력에 `undefined` 가 없는지 확인합니다(17가지). doctor settings 테스트는 세 경우마다 `✗ <코드>  <파일> — <사유>` 줄과 `--json` 의 `message` 를 고정합니다. `SettingsError` 의 `detail` 을 지우면 이 테스트가 실패하는 것을 확인했습니다. 접속 키 경고 테스트는 줄 전체와 합니다체가 없음을 확인합니다. 값이 없는 경우는 한 테스트(`값이 없을(undefined·null) 때 scheduler 사유 문구는 undefined·null 대신 "없음" 을 쓴다`)로 묶었습니다. `storeProblem` 의 schemaVersion 없음·null·파일이 null·배열과 `entryProblem` 의 6개 필드 × undefined·null 사유에 `undefined`·`null` 이 없는지, schedule·mark 가 `SCHEDULER_UNSUPPORTED_SCHEMA: schemaVersion 없음 (지원: 1)` 로 멈추고 queue 판정이 같은지 확인합니다. 다섯 테스트 모두 수정 전 코드에서 실패합니다. 문구 전수 확인: 이 PR 이 더하거나 바꾼 메시지의 보간 값은 상수·파일 경로·개수이거나 먼저 검증된 값이고, `SettingsError` 는 모든 호출에서 사유를 받습니다(리뷰어가 grep 과 실행으로 다시 확인).

---

## 재진입 2차 (6d80f7a 기준)

1차 재진입 리뷰가 남긴 scheduler 결함 3건(history 없음, entries 배열, base·저장소 불일치)을 오케스트레이터 지시대로 이 PR 에서 고쳤습니다. 셋 다 D36(손상 scheduler 를 queue·doctor·overview 와 schedule 이 다르게 판정)과 같은 결함입니다. 최신 main(02387b5, #369 도움말·오류 문구)도 반영했습니다. 이 리포트는 최종 커밋(6d80f7a) 기준입니다.

- 판정 규칙을 공유 모듈 `tools/shared/issue-scheduler-store.mjs` 한 곳에 모았습니다. issue-merge 의 `loadStore`(schedule·mark·hold·release)와 issue-start 의 `collectQueue`(queue·doctor·overview, issue-watch watchdog 도 queue 를 씁니다)가 같은 `storeProblem`·`entryProblem` 을 씁니다.
- 파일 단위. `schemaVersion` 이 다르면 `SCHEDULER_UNSUPPORTED_SCHEMA`. `entries` 가 객체가 아니거나(배열·null·문자열) 파일의 `baseBranch`·`repositoryId` 가 위치와 다르면 `SCHEDULER_CORRUPT`.
- 항목 단위. schedule 이 덮어쓰기 전에 읽는 필드를 모두 봅니다. 항목 키와 같은 `prNumber`, 허용된 `status`, 양의 정수 `issueId`, 0 이상 정수 `retryCount`, 배열 `history`·`settledOperations`, 비었거나 지나간 ISO 시각인 `observedAt`. 어긋나면 `SCHEDULER_CORRUPT` 이고, queue·overview 는 나머지 항목을 그대로 보여 줍니다.
- schedule·mark·release 는 이 경우 `TypeError` 없이 `✗ SCHEDULER_CORRUPT: <사유>: <파일>` 로 exit 2 이고 저장 파일을 바꾸지 않습니다.
- 리뷰가 순서대로 찾은 `settledOperations`·`issueId`·`retryCount`·`observedAt`·키 불일치도 같은 결함이라 함께 막았습니다.
- #369 의 CLI 출력 규칙에 맞춰 이 PR 이 더한 문구를 해라체로 바꾸고 Node 원문 오류 코드(`EISDIR`·`ENOENT`)를 사유 문장으로 바꿨습니다. 설정 검증 메시지가 받은 값을 보이지 않는 것은 규칙 문서에 예외로 적었습니다. main 과 겹친 `gh-env.mjs` 는 main 의 사용법·검증을 그대로 두고 이 PR 의 `reportSettingsError` 감싸기만 얹었습니다.

| 손상 저장 파일 | 전 (816ec2b, PR head): queue · mark · release | 후 (6d80f7a): queue · mark · release |
| --- | --- | --- |
| `history` 없음 / `null` | `[ok]` · `TypeError` exit 1 · `TypeError` exit 1 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `settledOperations` 없음 | `[ok]` · exit 0, 파일 바뀜 · `TypeError` exit 1 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `issueId` null | `[ok]` · exit 2(다른 사유) · `TypeError` exit 1 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `retryCount` 없음 | `[ok]` · exit 0 · exit 0, `NaN` 기록 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `observedAt` 객체·미래·ISO 아님 | `[ok]` · exit 0 · exit 0 (sync 가 그 항목을 계속 건너뜀) | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| 키 101 에 `prNumber` 999 | `[ok]` · exit 0 · exit 0 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `entries` 배열 | `[ok]` · `SCHEDULER_ENTRY_NOT_FOUND` · 같음 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |
| `baseBranch`·`repositoryId` 가 위치와 다름 | `[ok]` · `SCHEDULER_CORRUPT` · 같음 | `SCHEDULER_CORRUPT` · exit 2 · exit 2 |

후 열의 저장 파일은 12종 모두 그대로입니다. 원본 출력: [before/r3-scheduler.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/r3-scheduler.txt) · [after/r3-scheduler.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/r3-scheduler.txt). 재현 도구: [repro-r3.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-r3.sh) (`repro-r3.sh <커밋> <작업 폴더>`). 1차 재현([repro-r2.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-r2.sh))도 6d80f7a 에서 다시 돌려 credential 노출 0회를 확인했습니다([after/r2-reentry.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/r2-reentry.txt)).

회귀 테스트. `issue-merge-scheduler.test.mjs` 의 표 테스트가 위 손상 15가지마다 schedule·mark 가 exit 2 `SCHEDULER_CORRUPT` 이고 `TypeError`·스택이 없으며 저장 파일이 그대로인지, 같은 파일을 queue·doctor·overview 가 `SCHEDULER_CORRUPT` 로 보는지 확인합니다. 공유 상태 목록과 scheduler 전이표가 같은지도 고정합니다. 수정 전 코드에서는 첫 경우부터 `TypeError` 로 실패합니다. issue-watch 와 observe 테스트의 저장 파일 fixture 는 schedule 이 실제로 쓰는 위치(base 해시 이름)·`repositoryId`·필드로 맞췄습니다.

---

## 재진입 1차 (899407d 기준)

merge 직전 통합 재리뷰에서 이 PR 코드의 medium 2건이 나와 merge 를 보류했고, 두 건을 고쳤습니다. 이 리포트는 최종 커밋(899407d) 기준입니다.

- security. doctor 의 settings 점검이 설정 오류 메시지를 그대로 출력하는데, 타입이 틀린 설정이면 그 값을 `JSON.stringify` 해 메시지에 넣었습니다. 그래서 `worktree` 배열 안 `password` 같은 credential 이 doctor 텍스트와 `--json` 출력에 평문으로 남았습니다. 이제 메시지에는 키 경로와 기대 타입만 씁니다. 같은 리뷰가 찾은 `schemaVersion` 오류와 JSON 파싱 오류 메시지의 값·파일 조각도 뺐습니다.
- bug. scheduler `loadStore` 가 `Object.hasOwn` 로 status 를 검사해 `["preflight"]` 같은 배열 status 가 문자열 키로 바뀌어 통과했습니다. queue·overview 는 이 항목을 `SCHEDULER_CORRUPT` 로 보는데 `schedule mark` 는 상태를 바꿔 저장했습니다. 이제 `SCHEDULER_STATUSES.includes` 로 문자열 상태만 받습니다. `entries` 판정은 2차에서 `SCHEDULER_CORRUPT` 로 바꿨습니다(위).

| 결함 | 재현 | 전 (7904152, PR head) | 후 (899407d) |
| --- | --- | --- | --- |
| 리뷰 security | 사용자 설정 `{"worktree":[{"password":"…"}]}` → `doctor --offline` / `--json` | 텍스트·JSON 각 1회 노출. `받은 값: [{"password":"…"}]` | 0회. `worktree: 객체여야 한다` |
| 리뷰 security | `{"git":{"baseBranch":{"password":"…"}}}` | 각 1회 노출 | 0회. `git.baseBranch: string 이어야 한다` |
| 리뷰 security | `{"schemaVersion":[{"password":"…"}]}` | 각 1회 노출 | 0회. `schemaVersion 이 0 이상의 정수가 아니다` |
| 리뷰 security | 깨진 JSON `{"password":"…",` | 0회지만 파서 오류 문구를 그대로 실음 | 0회. `JSON 이 아니다` |
| 리뷰 bug | status `["preflight"]` 항목 → `queue --json` / `schedule mark --status resolving` | queue `SCHEDULER_CORRUPT`, mark exit 0 · 저장 status `"resolving"` | queue `SCHEDULER_CORRUPT`, mark exit 2 `SCHEDULER_CORRUPT` · 저장 status 그대로 |

원본 출력: [before/r2-reentry.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/r2-reentry.txt) · [after/r2-reentry.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/r2-reentry.txt). 재현 도구: [repro-r2.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-r2.sh) (`repro-r2.sh <커밋> <작업 폴더>`).

허용값 목록이 있는 필드(`provider.type` 등)의 오타 값 표시(`"jria" 는 허용되지 않는다`)는 유지했습니다. 값이 이미 문자열 타입이고, 기존 테스트가 오타 확인용으로 고정한 동작입니다. 토큰 형태 값은 doctor 의 redact 가 가립니다.

회귀 테스트는 두 건을 고정합니다. `issue-observe.test.mjs` 는 credential 이 든 잘못된 타입·손상 설정 3종에서 doctor 텍스트·JSON 에 값이 없음을, `issue-merge-scheduler.test.mjs` 는 `"bogus"`·`["preflight"]`·`["resolving"]` status 와 `entries` 가 `null`·문자열일 때 schedule·mark 와 queue 의 판정이 같고 저장 파일이 그대로임을 확인합니다. 두 테스트 모두 수정 전 코드에서 실패하는 것을 확인했습니다.

---

## 이전 리포트 (8ea904c 기준)

첫 리포트 뒤 오케스트레이터 요청으로 한 가지를 더 고쳤습니다. doctor(비오프라인 포함)와 overview 가 트래커를 정하면서 legacy 사용자 설정을 `~/.issue/settings.json` 으로 옮겨 쓰던 경로를 막았습니다. 이 리포트는 최종 커밋(8ea904c) 기준으로 다시 쓴 것입니다.


설정·Journal·lock·scheduler 가 손상됐을 때 진단 명령이 "문제 없음"으로 보이거나 모순된 문구를 내던 결함과, 실행 명령이 알려진 오류를 Node 스택으로 내던 결함(D35~D40)을 고쳤습니다.
doctor 에 `settings` 점검을 넣었고, 설정·Journal·lock 오류는 코드와 조치를 담은 한 줄로, issue-merge 실행 명령은 실행 전이면 `holdCode` JSON 으로 끝납니다.
재현은 QA cycle 1 의 스크립트(qa-edge s06·s07·s10·s20, qa-sec sec-06·sec-17)를 그대로 쓰고, 나머지는 보조 스크립트로 같은 커밋 전후에 돌렸습니다.

## 변경 전후

| 결함 | 재현 | 전 (main 14782ef) | 후 (8ea904c) |
| --- | --- | --- | --- |
| D35 | s06 손상 사용자 설정 10종 → `doctor --offline` | 10종 모두 `[ok]`, "발견된 문제가 없다" | 손상·무효 9종 `[error] settings` + `✗ SETTINGS_*` + `조치:`. `__proto__` 키만 있는 정상 JSON 은 `[ok]` |
| D36 | s20 손상 scheduler → `queue` | "scheduler 기록이 없다" 와 "읽지 못한 파일" 을 함께 출력 | 읽지 못한 파일만 출력 |
| D36 | s20 → `doctor` 요약 | `[error] queue: scheduler 0개` | `[error] queue: scheduler 0개, 읽지 못한 파일 1개` |
| D36 | s20 status `bogus` → `queue`·`doctor`·`schedule`·`schedule mark` | 그대로 표시, doctor "문제 없음", schedule exit 0, mark 는 `TypeError` 스택 | 그 항목을 `SCHEDULER_CORRUPT` 로 보고. schedule·mark 는 `SCHEDULER_CORRUPT` exit 2 |
| D36 | 손상 scheduler → `overview --offline` | 아무 표시 없음 | `✗ 읽지 못한 scheduler 파일 … (SCHEDULER_CORRUPT)`, JSON `schedulerUnreadable` |
| D37 | 저장소 설정 `provider.github` → `overview 129` | 무시 경고 **2회** | **1회** (doctor·inventory·fetch 도 1회) |
| D38 | 저장소 `{"worktree":"children"}` → `worktree --dry-run` | 경고 없이 `WORKTREE_LAYOUT_UNSET` | `! SETTINGS_INVALID … 상위 키 worktree 는 객체여야 한다` 뒤 같은 질문 |
| D38 | 저장소 `{"git":{"baseBranch":123}}` → `base` | `BASE=123` | `! SETTINGS_INVALID … git.baseBranch` 뒤 원격 판별 `BASE=main`, 파일은 덮지 않음 |
| D39 | s10 journal dangling symlink → `operations`·`doctor` | "없다"·`[ok]`, exit 0 | `✗ JOURNAL_UNSAFE_PATH`, exit 1 |
| D40 | journal dangling symlink → `worktree` 생성 | `JournalError` 스택 | `✗ JOURNAL_UNSAFE_PATH: … — 조치` 한 줄, exit 1 |
| D40 | sec-06 A journal·locks symlink → `merge` | `JournalError`·`LockError` 스택, exit 1 | `{"held":true,"holdCode":"JOURNAL_UNSAFE_PATH"/"LOCK_UNSAFE_PATH",…}`, exit 3, 외부 호출 0 |
| D40 | s07 C 설정 파일이 디렉터리·권한 없음 → `base` | `EISDIR`·`EACCES` 스택 | `✗ SETTINGS_UNREADABLE: … 읽지 못했다(EISDIR)` 한 줄 |
| D40 | `approve --batch-file <없는 파일>` | `ENOENT` 스택 | `ERROR: --batch-file 을 읽지 못했습니다(ENOENT): …` |
| D40 | lock 폴더 링크 루프 → `gh-env.mjs config set` | `LockError` 스택 | `✗ LOCK_UNSAFE_PATH: … — 조치` 한 줄 |
| D40 | journal 파일 EACCES → `operations` | `✗ EACCES: EACCES: …` (코드 중복) | `✗ EACCES: permission denied, …` |
| 추가 | legacy 설정(`~/.issue-plugin`)만 있는 HOME → `doctor`(비오프라인) | `! 기존 설정을 … 로 한 번 옮겼습니다`, `~/.issue/settings.json` 이 새로 생김 | 파일을 만들지 않고 `! SETTINGS_MIGRATION_PENDING  이전 필요: …`(warn). overview 도 옮기지 않음 |
| 추가 | 홈 설정이 있을 때 `doctor`·`doctor --offline`·`overview` 전후 | 그대로 | 그대로(테스트가 내용·mtime 을 고정) |
| D40 | sec-17 A1 gh 없음 → `merge` | `ERROR: PR head branch 조회 실패: ` (이유 빔) | `… gh pr view 가 출력 없이 exit 1 로 끝났습니다. gh 가 설치돼 PATH 에 있는지와 gh auth status 를 확인하세요.` |

원본 출력: [before/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/before) · [after/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/after). 재현 도구: [run-all.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/run-all.sh) · [repro-355.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-355.sh) · [repro-nowrite.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/repro-nowrite.sh). doctor 무쓰기 전후: [before/doctor-nowrite.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/doctor-nowrite.txt) · [after/doctor-nowrite.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/doctor-nowrite.txt). QA 스크립트 사본은 `tools/qa-edge`·`tools/qa-sec` 에 있습니다.

D37 재현 조건: 저장소 설정에 `provider.github`(또는 `provider.jira`)가 있고 한 프로세스가 트래커를 두 번 만드는 명령이면 2회 나옵니다. 확인한 명령은 `overview` 입니다(트래커 이슈 조회와 PR 목록 조회가 각각 만든다). `issue-create mode`·`doctor --offline` 은 트래커를 만들지 않아 qa-cli-ux 에서는 재현되지 않았습니다.

## 변경 파일

- `tools/shared/issue-settings.mjs`. 설정 읽기 실패를 `SETTINGS_UNREADABLE` 로, 상위 키 타입 오류를 `SETTINGS_INVALID` 로 냅니다. CLI 진입점(`reportSettingsError`)이 Journal·lock 오류도 한 줄과 조치로 끝냅니다.
- `tools/shared/issue-journal.mjs`. `listOperations` 가 dangling symlink 를 "없음" 대신 `JOURNAL_UNSAFE_PATH` 로 봅니다.
- `tools/shared/issue-common.mjs`. 접속 키 무시 경고를 프로세스당 한 번만 냅니다. 저장소 `git`·`git.baseBranch` 가 잘못된 타입이면 경고하고 덮지 않습니다.
- `tools/shared/issue-tracker.mjs`. `createTracker`·`resolveProviderConfig` 에 `persist` 옵션을 둡니다. 기본값은 이전과 같이 legacy 설정을 옮깁니다.
- `skills/issue-start/scripts/issue-observe.mjs`. doctor·overview 는 `persist: false` 로 트래커를 만들어 설정을 쓰지 않고, legacy 설정만 있으면 `SETTINGS_MIGRATION_PENDING`(이전 필요)으로 보고합니다. doctor `settings` 점검, queue·doctor·overview 의 scheduler 손상 표시, 허용값 밖 status 검증, 오류 코드 중복 제거.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `guarded` 가 실행 전 lock·Journal 경로 오류를 hold 로 바꿉니다(실행 뒤 오류는 그대로 던짐). 없는 batch 파일을 한 줄로 알립니다.
- `skills/issue-merge/scripts/issue-merge-scheduler.mjs`. 저장 파일의 허용값 밖 status 를 `SCHEDULER_CORRUPT` 로 거부합니다.
- `skills/issue-merge/scripts/issue-merge.mjs`. gh 가 출력 없이 실패했을 때 이유를 채우고, `resolve --push` hold 에 detail 을 싣습니다.
- `skills/gh-setup/scripts/gh-env.mjs`, `skills/issue-start/scripts/issue-start.mjs`(`base`), `hooks/check-cli.mjs`(새 `SETTINGS_UNREADABLE` 을 읽기 오류로 처리).
- 문서. `skills/issue-start/references/observe.md`, `docs/architecture/0.4.0/19-error-code-map.md`.
- 테스트. 위 동작마다 회귀 테스트 18건을 추가했습니다. doctor·overview 전후 홈 설정의 내용·mtime 이 같은지와 legacy 미이전을 고정한 2건을 포함합니다. 공유 모듈 사본과 계약 번들은 빌드로 재생성했습니다.

## 검증

- 마지막 재진입 최종(907a564) 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1049건 pass 1037 / fail 0 / skip 12. skip 12건은 Worktrunk(wt)·pwsh 미설치 환경 조건입니다. `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과. [after/tests-r4.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/tests-r4.txt)
- 마지막 재진입 코드 리뷰(issue-review, 별도 서브에이전트). 374ab12 리뷰가 doctor settings 테스트가 문구를 고정하지 못한다(medium)고 지적해 테스트를 보강했고, 같은 리뷰어가 7e5c4d7 에서 닫힘을 확인했습니다. 이어서 907a564 의 '없음' 변경을 같은 리뷰어가 검토해 `schemaVersion undefined` 가 닫혔고 다른 undefined·null 누출이 없음을 확인했습니다. 최종(907a564) critical 0·high 0·medium 0·low 2 입니다. 최종 결과는 [review.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/review.json) 입니다.
- 재진입 2차(6d80f7a, 최신 main 02387b5 반영) 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1047건 pass 1035 / fail 0 / skip 12. skip 12건은 Worktrunk(wt)·pwsh 미설치 환경 조건입니다(목록은 결과 파일에 있습니다). `node scripts/build-shared-modules.mjs --check`(19 sources, 71 copies), `node scripts/build-phase-capability-bundle.mjs --check` 통과. [after/tests-r3.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/tests-r3.txt)
- 재진입 2차 코드 리뷰(issue-review, 별도 서브에이전트) 4회. 매번 critical·high 0 이었고, medium 으로 나온 `settledOperations`·`issueId`·`observedAt`(객체, 그다음 형식·미래)를 차례로 막았습니다. 최종(6d80f7a)은 critical 0·high 0·medium 0·low 3 이었습니다.
- 재진입 1차(899407d) 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1038건 pass 1027 / fail 0 / skip 11. skip 11건은 Worktrunk(wt)·pwsh 미설치 환경 조건입니다. `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과. [after/tests-r2.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/tests-r2.txt)
- 재진입 코드 리뷰(issue-review, 별도 서브에이전트) 2회. 1차(d18184a) medium 1·low 2 중 medium(schemaVersion·JSON 파싱 메시지)과 low(entries 형태 판정)를 고쳤고, 허용값 오타 표시는 위 사유로 유지했습니다. 2차(899407d, 최종) critical 0·high 0·medium 2·low 1. 2차 이전 결과입니다.
- 이전 라운드 전체 회귀(8ea904c): 1018건 pass 1007 / fail 0 / skip 11. 중간 실행 한 번에서 `issue-lock.test.mjs` 의 lock 대기 시간 테스트(#301)가 1건 실패했습니다. `issue-lock.mjs` 는 바꾸지 않았고 단독 3회와 전체 재실행에서 모두 통과했습니다. `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과. [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/tests.txt)
- 최신 main(40c6139, #365 포함)에 rebase 한 뒤 다시 돌린 결과입니다. 겹친 곳은 생성물인 계약 번들뿐이었고 빌드로 재생성했습니다. `guarded`·`prDetails`·scheduler `loadStore` 는 #365 변경과 함께 남아 있습니다.
- 코드 리뷰(issue-review, 별도 서브에이전트) 4회. 1차 medium 2·low 4 중 5건을 고쳤습니다. 3차에서 새로 나온 low 1건(이전 필요 안내가 legacy 를 옮기지 않는 `issue-start base` 를 예로 듦)은 실행으로 확인해 `issue-start fetch`·`issue-merge inventory` 로 고쳤습니다. 최종 결과는 [review.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/review.json) 입니다.
- 독립 QA(fe-qa) 재검증은 오케스트레이터의 QA cycle 2 에서 확인합니다.

## 남은 이슈

- 값이 없는 사유를 지시대로 `<필드> 없음 (필요: …)`·`status 없음 (가능: …)`·`schemaVersion 없음 (지원: 1)` 으로 썼는데, #356 규칙 문서는 문장을 해라체로 끝내라고 하고 예시도 `상태가 필요하다 (가능: …)` 입니다. 같은 함수의 다른 사유는 `…지 않는다` 로 끝나 문체가 섞입니다. `<필드> 가 없다` 로 되돌릴지 정해 주세요. (마지막 재진입 리뷰 low)
- `entries 가 객체가 아니다`·`값이 객체가 아니다` 사유는 다른 항목 사유와 달리 받은 값을 보이지 않습니다. (마지막 재진입 리뷰 low)
- scheduler 를 읽지 못한 이유는 queue·doctor·overview 에 코드(`SCHEDULER_CORRUPT`)로만 나오고 사유 문장은 schedule 쪽에만 나옵니다. JSON 구조를 바꾸지 않으려고 두었습니다. (재진입 2차 리뷰 low)
- `hooks/check-cli.mjs` 세션 시작 안내가 설정 읽기 실패 원인을 `SETTINGS_UNREADABLE` 로만 보여 주고 EISDIR·EACCES 는 빠집니다. hook 은 멈추지 않고 이전처럼 한 줄로 알립니다. (리뷰 low)
- overview 의 "이 파일의 항목은 위에 없다" 문구는 status 만 잘못된 부분 손상 파일에서는 정확하지 않습니다. 그 파일의 유효 항목은 위에 표시됩니다. (리뷰 low)
- `resolve --push` hold 의 detail 과, 안내에 없는 lock 코드를 다시 던지는 분기에는 전용 회귀 테스트가 없습니다. merge 경로 테스트가 같은 `guarded` 를 지납니다. (리뷰 low)
- journal 파일 하나가 읽기 불가(EACCES)이면 `operations`·`doctor` 는 이전처럼 조회 전체가 실패합니다(exit 1). 이번에는 코드 중복 표기만 고쳤습니다.
