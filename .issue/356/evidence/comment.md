## 작업 요약

QA cycle 4 의 1차분 X01·X02·X05 와 H36 을 고쳤다. 상태 전환이 실패해도 사용자 화면과 기록에 gh 가 오류에 실어 보낸 토큰이 더 이상 나오지 않는다. 인자 오류가 받은 값을 되돌려 보여 줄 때도 토큰 모양 값은 `[REDACTED]` 로 나온다.
gh-env 는 설정이 링크 루프면 감지값을 설정값처럼 보여 주지 않고 python 과 같은 `SETTINGS_SYMLINK_LOOP` 한 줄로 멈추며, 허용값 밖 `--downloader`·`--distro` 는 exit 2 로 거부한다.
herdr-orch 는 잘못된 `--interval`·버전을 herdr 를 부르기 전에 거부하고, `agent read` 가 실패하면 키를 보내지 않고 원인 한 줄로 멈춘다.
기준은 이전 PR 이 모두 들어간 main `1a5c945` 다. 그 위에서 먼저 재현(before)하고 같은 절차로 해소를 확인(after)했다. X03 은 #355 X04 merge 뒤 새 브랜치로 한다.

## 변경 전후

재현 절차는 QA 증거(`sec-31` A·B, `sec-32` R1, `ghenv-loop-config-get`, `c4a.sh` A, `s46`·`s46b`, cli-ux `26`·`46`·`47`)를 하나로 묶은 [`qa5/repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/repro.sh) 다. HOME 은 `mktemp -d` 임시 폴더다. 가짜 gh 는 `HTTP 401: Bad credentials (Authorization: token <GH_TOKEN>) GITHUB_TOKEN=<GH_TOKEN>` 으로 실패하고, 가짜 herdr 는 호출을 기록한다. 전은 main `1a5c945`(파일 수정 전 워크트리), 후는 `767d492` 다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| X01 ①② 이슈 편집 실패 원인(4개 CLI): `STATUS_FAILED=1`·exit 0, 토큰 0건, `[REDACTED]`, `HTTP 401: Bad credentials` 유지 | 4 | 0 / 4 | **4 / 0** |
| X01 ③ `lookupFailure`(라벨 읽기 실패, 4개 CLI) | 4 | 0 / 4 | **4 / 0** |
| H36 받은 값 에코(10개 CLI 21개 명령): exit 2 유지, 토큰 0건 | 21 | 0 / 21 | **21 / 0** |
| X02 ① 링크 루프(폴더·파일) × `config get terminals`·`plan`·`install --dry-run`: node·python 같은 한 줄, exit 1 | 6 | 0 / 6 | **6 / 0** |
| X02 ② 빈 HOME 의 읽기 명령은 설정 파일을 만들지 않음(node·python) | 6 | 6 / 0 | **6 / 0** |
| X02 ③ `--downloader bogus`·`--distro bogus` exit 2·받은 값·빈 줄·사용법(node·python), 허용값 대조 | 12 | 4 / 8 | **12 / 0** |
| X05 ① `watch.sh --interval abc\|15x\|-1\|0` exit 2·herdr 0회·`sleep:` 0줄, `--interval 1` 대조 | 5 | 1 / 4 | **5 / 0** |
| X05 ② `watch-tab.sh vX`·`watchdog.sh --version abc` exit 2·pane run 0회, 정상 버전 대조 | 3 | 1 / 2 | **3 / 0** |
| X05 ③ `end-tab.sh` read 실패: send-keys·wait-output 0회, `✗` 한 줄, exit 1, 정상 종료 대조 | 2 | 1 / 1 | **2 / 0** |
| 합계 | 63 | 13 / 50 | **63 / 0** |

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-merge status 7 review` (gh edit 실패) | `✗ 상태 전환 실패: HTTP 401: Bad credentials (Authorization: token ghp_…) GITHUB_TOKEN=ghp_…` | `✗ 상태 전환 실패: HTTP 401: Bad credentials (Authorization: token [REDACTED]) GITHUB_TOKEN=[REDACTED]` |
| `issue-start status 7 review` (gh view 실패) | `… 이슈 라벨을 읽지 못했다: HTTP 401: Bad credentials (Authorization: token ghp_…) …` | `… 이슈 라벨을 읽지 못했다: HTTP 401: Bad credentials (Authorization: token [REDACTED]) GITHUB_TOKEN=[REDACTED]` |
| `issue-merge ci --set ghp_…` | `✗ --set 은 none 또는 present 다: ghp_…` | `✗ --set 은 none 또는 present 다: [REDACTED]` |
| `gh-env.mjs plan` (`~/.issue` 링크 루프) | exit 0, `대상: debian / arm64 / 다운로더 curl` | `✗ SETTINGS_SYMLINK_LOOP: <HOME>/.issue/settings.json — 심볼릭 링크가 순환하거나 …`, exit 1 (python 과 같다) |
| `gh-env.mjs plan --downloader bogus` | exit 0, `다운로더 bogus` 로 계획 | `✗ --downloader 가 모르는 다운로더다: bogus (가능: curl\|wget)`, 빈 줄, 사용법, exit 2 |
| `watch.sh --interval abc x` | `sleep: invalid time interval`, 3초에 herdr 139회 | `✗ --interval 은 1 이상의 정수(초)다: abc`, 빈 줄, 사용법, exit 2, herdr 0회 |
| `watch-tab.sh vX orch` | `STARTED t9 p9`, pane run 1회 | `✗ 버전은 X.Y.Z 형식이다: vX`, exit 2, herdr 0회 |
| `end-tab.sh a1` (agent read 실패) | send-keys 6회, `SKIP: 종료 선택지를 찾지 못함 ()` | `✗ herdr agent read 가 실패했다: a1 (error: pane p1 read failed: …)`, exit 1, 키 0회 |

원본은 [before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/before/summary.txt)·[before/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/before/raw.txt), [after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/after/summary.txt)·[after/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/after/raw.txt) 이다. 증거 파일의 토큰은 `<TOKEN>` 으로 바꿔 적었다. CLI 출력 변경이라 화면 캡처 대신 이 텍스트 증거를 남겼다.

## 변경 파일

- `tools/shared/issue-tracker.mjs` 의 `setTrackerStatus` 가 실패 원인 `err` 를 `redact` 해서 돌려준다. 이슈 편집 실패, `lookupFailure`, 받은 번호 오류가 한 곳에서 가려지고 `reportStatusFailure`·merge close 의 Journal 요약·create 경고가 모두 가린 값을 쓴다. 스킬 사본은 빌드로 다시 만들었다.
- 받은 값을 되돌려 보여 주는 인자 오류 출력에 `redact` 를 걸었다. `issue-start`(usage·agent-launch), `issue-end`, `issue-merge`(usageError·guard·resolver·ci), `issue-create`(usage·attribution-cleanup), `issue-version`, `issue-review`, `gh-env.mjs`, `convention.mjs`, `tools/shared/capture.mjs`·`commit-check.mjs` 다. `AGENT_LAUNCH=` 첫 줄, KEY=VALUE, resolver JSON 모양은 그대로다.
- `scripts/build-shared-modules.mjs` 가 `issue-redact.mjs` 를 gh-setup·github-issue-pr-convention·issue-version 에도 복사한다(사본 71→74개, `check-shared`·`build-shared-modules` 테스트 기대값 갱신).
- `gh-env.mjs readSettings` 는 `existsSync` 대신 먼저 읽는다. 링크 루프는 `readSettingsFile` 이 `SETTINGS_SYMLINK_LOOP` 로 멈춘다. 없거나 빈 설정, 구 경로 이관 동작은 그대로다.
- `gh-env.mjs`·`gh_env.py` 에 `--distro`(ubuntu\|debian\|fedora\|arch\|alpine\|opensuse)·`--downloader`(curl\|wget) 허용값 검증을 더했다. `gh_env.py` 는 issue-redact 와 같은 규칙의 `redact`(re.ASCII)로 받은 값·gh-attach 설치 실패 원인을 가리고, `config set` 의 토큰 모양 값을 node 와 같은 `SETTINGS_SECRET` 한 줄로 거부한다.
- `watch.sh` 는 `--interval` 을 1~6자리 1 이상의 정수로 검사한다. `watch-tab.sh`·`watchdog.sh` 는 X.Y.Z 가 아닌 버전을 받은 값과 함께 exit 2 로 거부한다. `end-tab.sh` 는 `agent read` 실패를 검사하고 stderr 를 임시 파일로 받아 화면 문자열과 섞지 않는다.
- phase capability bundle 을 다시 만들었다(`issue-agent-launch.mjs` 가 폐쇄 안에 있다).
- 테스트: `scripts/cli-usage.test.mjs` 2개(X01 토큰, H36 22개 명령), `gh-env.test.mjs` 링크 루프 1개와 node·python 별 허용값·가림·SETTINGS_SECRET 6개, `herdr-lookup.test.mjs` 7개(end-tab, watch.sh 5값, watch-tab·watchdog). 새 테스트를 main `1a5c945` 에 얹으면 11개가 모두 실패한다. herdr 테스트 실행에 15초 제한을 두어 회귀가 무한 대기로 끝나지 않는다.
- `README.md` 플랫폼 검사 행을 `node scripts/platform-table.mjs` 로 다시 측정했다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 은 저장소 밖 임시 폴더) 결과 1102개 중 1090개 통과, 실패 0개, skip 12개다(Worktrunk 없음 10, pwsh 없음 2). [qa5/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa5/regression.txt)
- `sh scripts/check-shared.sh` 는 74개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 는 3개 사본 일치, `node scripts/platform-table.mjs --check` 통과다.
- X05 ④: QA `qa-func-merge-evidence/C/c-herdr.sh` 를 main 과 브랜치에서 돌린 결과는 시각과 경로 길이로 잘린 한 줄만 다르다(regression.txt). `handle.test.mjs`·`herdr-lookup.test.mjs` 는 전체 회귀에 포함돼 통과한다.
- 코드 리뷰(issue-review)를 4회 했다. 1회차 medium 1·low 4, 2회차 medium 1·low 4, 3회차 medium 1·low 2 를 받아 medium 은 모두 고쳤고 low 는 5건을 고쳤다. 최종 `767d492` 기준 4회차는 critical 0·high 0·medium 0·low 2 다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)
- 완료 기준 "수정 뒤 독립 QA(fe-qa) cycle 5 재검증"은 오케스트레이터 몫이라 체크하지 않았다.

## 남은 이슈

- (리뷰 low) `end-tab.sh` 는 `agent read` 가 stderr 없이 실패하면 원인 자리가 `()` 로 비어 나온다. 2회차 리뷰 뒤 넣은 대체 문구가 빈 입력에서 적용되지 않는다. exit 1 과 키 0회는 지켜진다.
- (리뷰 low) `gh_env.py config set` 의 토큰 검사는 설정을 읽기 전에 돈다. 그래서 설정이 링크 루프일 때 node 는 `SETTINGS_SYMLINK_LOOP`, python 은 `SETTINGS_SECRET` 를 낸다. 같은 토큰이 이미 같은 자리에 저장돼 있으면 node 는 통과, python 은 거부한다.
- (리뷰 low, 이전 회차) `--distro` 는 사용법에 적힌 6개 id 만 받는다. 감지 표가 아는 rhel·rocky·linuxmint 같은 id 와 `Ubuntu` 같은 대소문자 변형도 exit 2 다.
- (리뷰 low, 이전 회차) `gh_env.py` 의 가림 규칙은 `issue-redact.mjs` 를 손으로 옮긴 사본이다. 둘이 같은지 검사하는 장치는 없다.
- (리뷰 low, 이전 회차) gh-env 사용법은 `install [--dry-run]` 만 적고 install 이 받는 `--os`·`--distro`·`--downloader` 를 적지 않는다. `watchdog.sh` 의 기존 인자 오류는 `✗`·빈 줄 형식이 아니라 새 `--version` 오류와 형식이 섞인다.
- sh·ps1 폴백의 받은 값 가림은 이번 범위 밖이다. `gh-env.sh plan --downloader bogus` 는 exit 2 를 이미 낸다(규칙 160행 범위).
