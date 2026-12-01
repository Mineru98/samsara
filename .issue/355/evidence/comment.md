## 작업 요약 (갱신)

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

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1018건 pass 1007 / fail 0 / skip 11. 중간 실행 한 번에서 `issue-lock.test.mjs` 의 lock 대기 시간 테스트(#301)가 1건 실패했습니다. `issue-lock.mjs` 는 바꾸지 않았고 단독 3회와 전체 재실행에서 모두 통과했습니다. `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과. [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/tests.txt)
- 최신 main(40c6139, #365 포함)에 rebase 한 뒤 다시 돌린 결과입니다. 겹친 곳은 생성물인 계약 번들뿐이었고 빌드로 재생성했습니다. `guarded`·`prDetails`·scheduler `loadStore` 는 #365 변경과 함께 남아 있습니다.
- 코드 리뷰(issue-review, 별도 서브에이전트) 4회. 1차 medium 2·low 4 중 5건을 고쳤습니다. 3차에서 새로 나온 low 1건(이전 필요 안내가 legacy 를 옮기지 않는 `issue-start base` 를 예로 듦)은 실행으로 확인해 `issue-start fetch`·`issue-merge inventory` 로 고쳤습니다. 최종 결과는 [review.json](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/review.json) 입니다.
- 독립 QA(fe-qa) 재검증은 오케스트레이터의 QA cycle 2 에서 확인합니다.

## 남은 이슈

- `hooks/check-cli.mjs` 세션 시작 안내가 설정 읽기 실패 원인을 `SETTINGS_UNREADABLE` 로만 보여 주고 EISDIR·EACCES 는 빠집니다. hook 은 멈추지 않고 이전처럼 한 줄로 알립니다. (리뷰 low)
- overview 의 "이 파일의 항목은 위에 없다" 문구는 status 만 잘못된 부분 손상 파일에서는 정확하지 않습니다. 그 파일의 유효 항목은 위에 표시됩니다. (리뷰 low)
- `resolve --push` hold 의 detail 과, 안내에 없는 lock 코드를 다시 던지는 분기에는 전용 회귀 테스트가 없습니다. merge 경로 테스트가 같은 `guarded` 를 지납니다. (리뷰 low)
- journal 파일 하나가 읽기 불가(EACCES)이면 `operations`·`doctor` 는 이전처럼 조회 전체가 실패합니다(exit 1). 이번에는 코드 중복 표기만 고쳤습니다.
