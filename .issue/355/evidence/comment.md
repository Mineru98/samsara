## 작업 요약 (QA cycle 7 M05)

issue-start 13단계 흐름을 따라 M05(한 줄 오류의 조치 부분 전수)를 해결했다. 재현은 `/home/mineru/.issue/orch/samsara-0.4/qa/0.4.0/cycle-7/SUMMARY.md` L05 행을 근거로 최신 main(eb2aca2)에서 먼저 하고, 고친 뒤 같은 절차로 확인했다.

### before (eb2aca2)

- 설정·Journal·lock 오류를 만드는 지점 41곳을 전수 목록으로 세었고, CLI 한 줄로 렌더해 조치 유무를 판정했다: **조치 없는 문장 18행**(`ROWS=49 NO_ACTION=18`). 임계 없는 18행 중 대표: `SETTINGS_CORRUPT`(schemaVersion), `SETTINGS_INVALID`(3곳), `SETTINGS_SECRET`, `JOURNAL_INVALID_TRANSITION`(3곳), `JOURNAL_NOT_FOUND`, `JOURNAL_CORRUPT`(3곳), `JOURNAL_UNSUPPORTED_SCHEMA`, `LOCK_TIMEOUT`, `LOCK_HELD_IN_PROCESS`, `LOCK_ORDER_VIOLATION`, `LOCK_NOT_OWNER`.
- CLI 실측 15상황(node·python 대조): 조치 없음 4건(schema-neg, schema-str, secret, lock-timeout), **문장 불일치 2건**(`LOCK_OWNER_UNKNOWN`, `LOCK_TIMEOUT`) — `CLI_MISMATCH=2 CLI_NO_ACTION=4`.
- `gh_env.py` 의 `✗ CODE:` 문자열 전수 18곳 중 조치 없음 2곳(171행 schemaVersion, 1085행 SETTINGS_SECRET). `gh-env.sh` 는 `✗ CODE:` 문장이 0곳이다(전수 확인).
- 스크립트: [cli-compare.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/tools/cli-compare.sh) · [catalog.mjs](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/tools/catalog.mjs) · 결과 [before-cli-compare.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/before-cli-compare.txt)

### 변경

- `tools/shared/issue-settings.mjs`: `NEXT_STEP` 표를 없애고 조치를 생성 지점으로 옮겼다. `SETTINGS_CORRUPT`(schemaVersion)·`SETTINGS_INVALID`(3곳)·`SETTINGS_UNREADABLE`(남은 사유)·쓰기 검사(`SETTINGS_SECRET`·`SETTINGS_INVALID`) 문장에 조치를 붙였다.
- `tools/shared/issue-journal.mjs`: `JOURNAL_ACTIONS` 에 `JOURNAL_INVALID_TRANSITION`·`JOURNAL_NOT_FOUND`·`JOURNAL_CORRUPT`·`JOURNAL_UNSUPPORTED_SCHEMA` 기본 조치를 넣었다. `알 수 없는 상태` 전이는 결함 보고 조치를 따로 쓴다.
- `tools/shared/issue-lock.mjs`: `LOCK_UNSAFE_PATH` 밖 코드별 `ACTIONS` 표를 넣어 `LOCK_TIMEOUT`·`LOCK_OWNER_UNKNOWN`·`LOCK_HELD_IN_PROCESS`·`LOCK_ORDER_VIOLATION`·`LOCK_NOT_OWNER` 가 조치로 끝난다. `unknownOwnerHint` 를 `ownerLabel` 로 줄였다.
- `tools/shared/issue-common.mjs`: 경고 뒤 계속하는 caller(`resolveSettingOrInvalid`·`getWorktreeLayout`)와 직접 `resolveSetting` caller(merge `autoProceed`, docs `publishDocumentation`)가 공용 `continueError` 로 `SETTINGS_INVALID` 의 재실행 조치를 떼고 쓴다. `detectBase` 의 `LOCK_NOT_OWNER` 경고는 사유·조치 중복을 빼고 코드·경로만 남겼다.
- `skills/gh-setup/scripts/gh_env.py`: 메시지 문장만 고쳤다(#356 이 권한·arch·폴백 exit 를 맡는다). schemaVersion·`SETTINGS_SECRET` 에 조치를 붙이고 `LOCK_TIMEOUT`·`LOCK_OWNER_UNKNOWN` 을 node 와 같은 범위 표기·소유자 표기·조치로 맞췄다. 기한이 넘은 unknown 소유자는 node 와 같이 `LOCK_OWNER_UNKNOWN` 이다.
- 사본 76개·capability bundle 3개는 `build-shared-modules`·`build-phase-capability-bundle` 로 재생성했다. README 플랫폼 표는 `platform-table.mjs` 실측으로 갱신했다.

### after (f4eb59f 코드 = 3f30fd9)

- 생성 지점 전수: `ROWS=49 NO_ACTION=0 SITE_LIST_MISMATCH=0`. CLI 15상황: `CLI_MISMATCH=0 CLI_NO_ACTION=0`, node·python 문장이 전부 같다. [after-cli-compare.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/after-cli-compare.txt)
- 새·강화 테스트 4건은 main 에서 4건 모두 실패하고 브랜치에서 통과한다: [before-new-tests-on-main.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/before-new-tests-on-main.txt)
- 전체 회귀: TMPDIR 저장소 밖, `node --test $(git ls-files '*.test.mjs')` 1211건 중 **1199 통과, 실패 0**, skip 12. [after-full-tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/after-full-tests.txt) — 첫 회차의 watchdog 테스트 1건 실패는 단독 재실행 14/14 통과로 부하 의존 flaky 였다([run1](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/after-full-tests-run1-watchdog-flake.txt), [rerun](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/after-watchdog-rerun.txt)). SUMMARY L02(T48)와 별개 테스트다.
- `sh scripts/check-shared.sh`·`node scripts/build-phase-capability-bundle.mjs --check`·`node scripts/platform-table.mjs --check` 통과. [after-platform-table.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/after-platform-table.txt)

### 검증 (리뷰 4회)

issue-review 서브에이전트 리뷰를 4회 거쳤다(critical 0 / high 0 고정). 1차 medium 1 + low 4, 2차 medium 3 + low 2, 3차 medium 1 + low 3 을 모두 고쳐 커밋했고, 4차(low 3)는 고칠 medium 이상이 없어 남겼다. 라운드 기록: [round1](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/review-round1.json) · [round2](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/review-round2.json) · [round3](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/review-round3.json) · [round4](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/qa8/review-round4.json)

## 변경 전후

- before(eb2aca2): `✗ SETTINGS_CORRUPT: … schemaVersion 이 0 이상의 정수가 아니다` 처럼 18행이 조치 없이 끝났고, 같은 상태에서 node `LOCK_TIMEOUT: global-user-settings (<경로>)` vs python `LOCK_TIMEOUT: <경로> — …` 로 갈렸다.
- after: 같은 상태에서 node·python 이 `✗ LOCK_TIMEOUT: global-user-settings (<경로>) — 다른 프로세스(pid N @ host)가 이 lock 을 쥐고 있어 기다리다 멈췄다. 그 작업이 끝난 뒤 다시 실행한다.` 로 같다. schemaVersion 오류는 `— 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.` 로 끝난다.

## 변경 파일

`tools/shared/issue-settings.mjs`(+사본 7), `tools/shared/issue-journal.mjs`(+사본 2), `tools/shared/issue-lock.mjs`(+사본 7), `tools/shared/issue-common.mjs`(+사본 4), `tools/shared/issue-docs.mjs`(+사본 2), `skills/issue-merge/scripts/issue-merge.mjs`, `skills/gh-setup/scripts/gh_env.py`, `skills/gh-setup/scripts/gh-env.test.mjs`, `tools/shared/issue-settings.test.mjs`, capability bundle 3, README.md

## 완료 기준

- [x] `SettingsError`·`JournalError`·`LockError` 와 `gh_env.py` 의 `✗ [A-Z_]+:` 한 줄 오류 전수 목록에서 조치 없는 문장이 0이고, node·python 문장이 같다
- [x] 전체 회귀 `node --test $(git ls-files '*.test.mjs')` 실패 0, `sh scripts/check-shared.sh`·`node scripts/build-phase-capability-bundle.mjs --check`·`node scripts/platform-table.mjs --check` 통과
- [ ] 수정 뒤 독립 QA(fe-qa) cycle 8 재검증에서 위 결함이 재현되지 않는다 — 독립 QA 몫이라 체크하지 않았다

## 남은 이슈

- low 3건(4차 리뷰): `publishDocumentation` 의 SETTINGS_INVALID 경고가 자기 조치 문장이 없다. `detectBase` 의 else 분기가 조치 문장을 이어 붙여 안내가 겹친다(변경 전부터). M05 테스트가 autoProceed·publishDocumentation 실제 출력을 단언하지 않는다(continueError 만 검증).
- SUMMARY L02(T48) 부하 의존 flaky 는 이 이슈 범위가 아니고 M02(새 이슈) 몫이다. 이번 전체 테스트의 watchdog 1건 실패도 같은 성격으로 단독 재실행 통과를 남겼다.
