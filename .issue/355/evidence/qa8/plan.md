# #355 QA cycle 7 M05 계획

## 1. 이슈 요약

- 문제: L05. `✗ SETTINGS_CORRUPT: <경로> — schemaVersion 이 0 이상의 정수가 아니다` 에 조치가 없다. 같은 계열 전수는 하지 않았다.
- 완료 기준: `SettingsError`·`JournalError`·`LockError` 와 `gh_env.py` 의 `✗ [A-Z_]+:` 한 줄 오류 전수 목록에서 조치 없는 문장 0, node·python 문장 일치. 전체 회귀 실패 0, `check-shared`·capability bundle·platform-table 검사 통과.

## 2. 원인

- `tools/shared/issue-settings.mjs` 의 `reportSettingsError` 는 `NEXT_STEP` 표에 있는 코드(`SETTINGS_UNREADABLE`)에만 조치를 붙였다. 나머지는 생성 지점이 조치를 넣었는지에 달려 있었다.
- 생성 지점 41곳 중 조치를 넣지 않은 곳: `SETTINGS_CORRUPT`(schemaVersion), `SETTINGS_INVALID`(3곳), `SETTINGS_SECRET`·`SETTINGS_INVALID`(쓰기 검사), `JOURNAL_INVALID_TRANSITION`(3곳), `JOURNAL_NOT_FOUND`, `JOURNAL_CORRUPT`(3곳), `JOURNAL_UNSUPPORTED_SCHEMA`, `LOCK_TIMEOUT`, `LOCK_HELD_IN_PROCESS`, `LOCK_ORDER_VIOLATION`, `LOCK_NOT_OWNER`.
- `gh_env.py` 는 `SETTINGS_CORRUPT`(schemaVersion)·`SETTINGS_SECRET` 에 조치가 없고, `LOCK_TIMEOUT`·`LOCK_OWNER_UNKNOWN` 문장이 node 와 달랐다(범위 표기·소유자 표기·조치).

## 3. 작업

1. 조치를 오류 객체에 담는다. Journal 은 `JOURNAL_ACTIONS` 기본값, lock 은 코드별 `ACTIONS`, 설정은 생성 지점의 `suggestedAction` 또는 같은 코드 형제 문장. `NEXT_STEP` 은 마지막 사용처를 생성 지점으로 옮기고 지운다.
2. `gh_env.py` 는 메시지 문자열 4곳만 node 와 같은 문장으로 바꾼다(#356 이 권한·arch·폴백 exit 를 맡는다).
3. `gh-env.sh` 에는 `✗ CODE:` 한 줄 오류가 없다(전수 결과). 고치지 않는다.
4. 사본·capability bundle 은 빌드로 재생성한다.

## 4. 검증

- `tools/cli-compare.sh <저장소>`: CLI 15상황 node·python 대조, `gh_env.py` 문자열 전수, `gh-env.sh` 문자열 전수, `tools/catalog.mjs` 생성 지점 전수(지점 수와 목록 수가 다르면 `SITE_LIST_MISMATCH`).
- `gh-env.test.mjs` 의 schemaVersion 기대 문장과 `LOCK_OWNER_UNKNOWN` node·python 일치 테스트. main 에서 실패, 브랜치에서 통과.
- 전체 `*.test.mjs`(TMPDIR 저장소 밖), `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check`.

## 5. 증거 계획

화면 변경이 없어 캡처 대신 텍스트 증거를 쓴다. `before-cli-compare.txt`(origin/main eb2aca2), `after-cli-compare.txt`, `before-new-tests-on-main.txt`, `after-full-tests.txt`.
