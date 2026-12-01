## 작업 요약

QA cycle 3 의 W04(G05·G06·G07·G09·G12·G13)와 #384 리뷰 low 3건을 고쳤다. 스킬 CLI 를 잘못 부른 사용자·오케스트레이터는 이제 모르는 옵션, 잘못된 값, 빠진 값에 대해 받은 값을 담은 원인 한 줄, 빈 줄, `사용법:` 블록을 exit 2 로 받는다. 오타 옵션(`pure-tree --remvoe`)은 더 이상 조용히 반대 동작을 성공으로 끝내지 않는다.
상태 전환 실패는 exit 0 과 `STATUS_FAILED=1` 을 그대로 두고 stderr 에 gh 가 낸 원인 한 줄과 다음 행동을 더한다.
기준은 #382·#355·#384 가 들어간 main `061aab8` 이다. 그 위에서 먼저 재현(before)하고 같은 절차로 해소를 확인(after)했다.

## 변경 전후

재현 절차는 QA 증거(`scenario-06-unknown-option.sh`, `typo-option.sh`, `exit-matrix2.sh`, `batchD.sh`, `e31` failbin, `error-sweep.sh`, `s38`)와 #384 리뷰 low 재현을 하나로 묶은 [`qa4/repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/repro.sh) 다. HOME 은 `mktemp -d` 임시 폴더이고, 가짜 gh 는 호출을 기록하고 `GraphQL: Could not resolve to an Issue …` 로 실패한다. 전은 main `061aab8`(파일 수정 전 워크트리), 후는 `e1ea8f4` 다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| ① G05 모르는 옵션(scenario-06 38개 + issue-end exit 1 명령 4개 + typo 3개) | 45 | 7 / 38 | **45 / 0** |
| ② G06 `ci --set bogus` exit 2·사용법 | 1 | 0 / 1 | **1 / 0** |
| ③ G07 `resolver run --prompt-file <없음>` stdout 0B·stderr 한 줄 | 1 | 0 / 1 | **1 / 0** |
| ④ G12 원인에 받은 값(`worktree abc`·`fetch abc`·`candidates abc`·`candidates --base`) | 4 | 0 / 4 | **4 / 0** |
| ⑤ G13 `✗ 원인`·빈 줄·`사용법:`, `USAGE:` 없음, agent-launch `사용법:` | 5 | 0 / 5 | **5 / 0** |
| ⑥ G09 상태 전환 실패의 gh 원인·다음 행동(4개 CLI) | 4 | 0 / 4 | **4 / 0** |
| #384 low: commentFile 읽기 권한 오류, start-tab 빈 tab, gh-env login 테스트 | 3 | 0 / 3 | **3 / 0** |
| 합계 | 63 | 7 / 56 | **63 / 0** |

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-end pure-tree --issue 9 --remvoe` | exit 0, 워크트리 그대로 | `✗ pure-tree 가 받지 않는 옵션이다: --remvoe (받는 옵션: --issue --ref --remove --base)`, exit 2 |
| `issue-end context --bogus-opt` | exit 0 | `✗ context 가 받지 않는 옵션이다: --bogus-opt (받는 옵션: --issue --base)`, exit 2 |
| `issue-merge ci --set bogus` | `✗ 알 수 없는 값: bogus …`, exit 1 | `✗ --set 은 none 또는 present 다: bogus` + 사용법, exit 2 |
| `issue-merge resolver run --prompt-file <없음>` | stdout `{"error":"ENOENT: …"}`, stderr 0B | stderr `✗ --prompt-file 을 읽지 못했다 (파일이 없다): <경로>`, stdout 0B |
| `issue-start worktree abc` | `✗ 이슈 번호가 필요하다 …` | `✗ 이슈 번호가 아니다: abc (예: 59, #59, 이슈 URL)` |
| `issue-merge candidates` | `✗ USAGE: --base <branch> 가 필요하다.` | `✗ --base <branch> 가 필요하다.`, 빈 줄, `사용법:` |
| `issue-start status 999 open` (gh 실패) | stdout `STATUS_FAILED=1`, stderr 0B | 같은 stdout, stderr `✗ 상태 전환 실패: … GraphQL: Could not resolve to an Issue …` + 다음 행동 |
| phase comment, commentFile 000 | `✗ EACCES: EACCES: permission denied …` | `✗ COMMENT_FILE_UNREADABLE: input.commentFile 을 읽지 못했다 (읽을 권한이 없다): <경로>` |
| `start-tab.sh`, pane_id 없는 응답 | tab create 1회, close 0회 | tab create 1회, close 1회, `✗` 원인, exit 1 |

원본은 [before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/before/summary.txt)·[before/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/before/raw.txt), [after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/after/summary.txt)·[after/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/after/raw.txt) 이다. CLI 출력 변경이라 화면 캡처 대신 이 텍스트 증거를 남겼다.

## 변경 파일

- `tools/shared/issue-common.mjs` 에 `unknownOptionReason`(받지 않는 옵션 원인 한 줄)과 `readFailureReason`(파일 읽기 오류를 한국어 사유로)을 더했다. 스킬 사본과 phase capability bundle 은 빌드로 다시 만들었다.
- `tools/shared/issue-tracker.mjs` 의 `setTrackerStatus` 는 이슈 조회가 실패하면 `issueLookup` 으로 다시 물어 트래커 원인을 보존한다. 새 `reportStatusFailure` 가 `STATUS_FAILED=1` 과 stderr 원인·다음 행동을 함께 낸다. 4개 CLI(issue-create·start·end·merge)의 `status` 가 이 함수를 쓴다.
- `issue-end.mjs`·`issue-start.mjs`·`issue-merge.mjs`(status 추가)·`issue-version.mjs`·`gh-env.mjs`·`gh_env.py`·`issue-observe.mjs` 는 명령별 받는 옵션 표로 오타·다른 명령의 옵션을 exit 2 로 막는다. gh-env 의 node·python 은 같은 입력에 같은 원인을 낸다.
- `issue-merge-candidates.mjs`·`issue-merge-scheduler.mjs` 는 하위 명령별 받는 옵션, 위치 인자, 빠진 값을 받은 값과 함께 알리고, `USAGE` 오류를 `✗ <원인>`·빈 줄·사용법으로 낸다. `schedule hold|mark` 는 `--pr` 누락을 알린다.
- `issue-merge-ci.mjs` 는 `--set` 의 잘못된 값을 exit 2 와 사용법으로, `issue-merge-resolver.mjs` 는 `--prompt-file` 읽기 실패를 stderr 한 줄로 낸다.
- `issue-start.mjs` 는 이슈 번호 오류에 받은 값을 보인다. `issue-agent-launch.mjs` 사용법 머리말은 `사용법:` 이다. `issue-start-phase.mjs` 는 commentFile 읽기 실패를 `COMMENT_FILE_UNREADABLE` 한국어 한 줄로 낸다.
- `skills/herdr-orch/scripts/start-tab.sh` 는 tab 과 pane 을 따로 읽고, pane 을 못 읽으면 만든 tab 을 닫은 뒤 닫기 결과를 원인에 적는다.
- 테스트: `scripts/cli-usage.test.mjs` 에 3개 테스트를 더했고, `attribution.test.mjs` 에 commentFile 권한 오류, `gh-env.test.mjs` 에 login 설정 저장(gh 없음·설치됨 2경우)을 더했다. `issue-merge-scheduler.test.mjs` 의 `USAGE:` 기대값을 새 형식으로 바꿨다.
- `README.md` 플랫폼 검사 행을 `node scripts/platform-table.mjs` 로 다시 측정했다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 은 `~/.cache` 아래) 결과 1086개 중 1074개 통과, 실패 0개, skip 12개다. [qa4/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa4/regression.txt)
- `sh scripts/check-shared.sh` 는 71개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 는 3개 사본 일치, `node scripts/platform-table.mjs --check` 통과다.
- 코드 리뷰(issue-review)를 3회 했다. 1회차 low 6, 2회차 low 2(1회차 수정이 만든 값 자리 오타 옵션 구멍 포함)를 모두 고쳤고, 최종 `e1ea8f4` 기준 3회차는 critical 0·high 0·medium 0·low 2 다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)
- 완료 기준 "수정 뒤 독립 QA(fe-qa) cycle 4 재검증"은 오케스트레이터 몫이라 체크하지 않았다.

## 남은 이슈

- (리뷰 low) `schedule hold --reason --clear` 처럼 `--reason` 값이 이 명령의 옵션 이름과 같으면 사유로 받아 보류로 남긴다. `--reason` 은 `--no-ff 금지` 같은 자유 문장을 받으려고 `--` 로 시작하는 값을 허용한다.
- (리뷰 low) 표에 없는 읽기 오류 코드(예: ELOOP)는 `--prompt-file 을 읽지 못했다 (읽지 못했다 (ELOOP))` 처럼 문장이 겹친다. ENOENT·EISDIR·EACCES·EPERM 은 한 번만 나온다.
- `issue-start agent-launch` 의 첫 줄은 기계가 읽는 `AGENT_LAUNCH=error code=…` 계약이라 그대로 두고, 빈 줄과 `사용법:` 블록을 뒤에 붙였다.
- `issue-observe` 명령(operations 등)은 원래 형식(`✗ INVALID_REQUEST: <원인>`)을 유지하고 원인 문장만 `… 가 받지 않는 옵션이다: … (받는 옵션: …)` 로 맞췄다. 사용법 블록은 붙지 않는다.
