## 작업 요약 (QA cycle 3 추가 수정: W03·W05·W06)

QA cycle 3 이 남긴 W03·W05·W06 을 고쳤다. 오케스트레이터와 스킬 CLI 를 쓰는 사람은 이제 phase 요청 파일 오류, herdr 조회 실패, gh-env 사용법 오류를 만나도 Node 원문·`undefined`·Python Traceback 없이 한국어 원인 한 줄을 받는다. herdr-orch 는 agent 를 못 찾으면 키를 보내지 않고 멈춘다. gh-env 는 사용법 오류와 읽기 명령에서 설정 파일을 만들지 않는다.
W04 는 #382·#355 가 merge 된 뒤 main 을 반영해 이어서 한다. 이 리포트에는 들어 있지 않다.
작업 브랜치는 `fix/356-qa3-phase-herdr-ghenv` 이고 main `fca7ebc`(QA cycle 3 대상과 같은 SHA) 위에 있다.

## 변경 전후

재현은 [`qa3-repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3-repro.sh) 하나로 했다. QA 보고서의 절차(`f3-phase-undefined.sh`, `10-phase-errors-2.txt` 6개 입력, `c-herdr.sh` 의 NOT_STARTED, `end-tab-notfound.sh`, `ghenv-config-stdout.txt`, `16-gh-env-writes.txt`)를 그대로 옮겼다. HOME·TMPDIR 은 매번 새 임시 폴더이고 herdr 는 호출만 기록하는 가짜다. 전은 main `fca7ebc`, 후는 `abf05c7` 이다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| W03 ① `f3-phase-undefined` 출력에 `undefined` 없음, 필요한 값 안내 | 1 | 0 / 1 | **1 / 0** |
| W03 ② 3개 CLI × (없는 파일·디렉터리) exit 2, 한국어 한 줄, Node 원문 없음, 코드 안 겹침 | 6 | 0 / 6 | **6 / 0** |
| W03 ③ 기존 contractId 오류 한국어 문구 유지 (`cli-usage.test.mjs` 4건 + 재현 3건) | 7 | 7 / 0 | **7 / 0** |
| W05 ① start-tab `NOT_STARTED` Traceback 0줄, 값 비지 않음 | 1 | 0 / 1 | **1 / 0** |
| W05 ② end-tab 없는 agent: Traceback 0줄, send-keys·wait-output 0회, `✗` 한 줄, exit≠0 | 1 | 0 / 1 | **1 / 0** |
| W05 ③ herdr-orch `*.sh` 의 `j()` 호출부 전부 결과 검사 | 1 | 0 / 1 | **1 / 0** |
| W05 ④ `03-herdr-orch-args.txt` 24건·handle.sh 결과 그대로 | 2 | 2 / 0 | **2 / 0** |
| W06 ① 빈 HOME `config set`(값 없음)·`config set terminals ,` exit 2, stdout 0B, 파일 미생성 (node·python·sh) | 6 | 0 / 6 | **6 / 0** |
| W06 ② `plan`·`config get`·`install --dry-run` 파일 미생성 (node·python·sh) | 9 | 0 / 9 | **9 / 0** |
| W06 ③ node·python·sh exit 동일 | 1 | 1 / 0 | **1 / 0** |
| W06 ④ `gh-env.test.mjs` 통과 | 1 | 1 / 0 | **1 / 0** |
| 합계 | 36 | 11 / 25 | **36 / 0** |

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-merge phase` (close-cleanup, issue 없음) | `… issue 는 1 이상의 정수여야 한다: undefined` | `… issue 가 필요하다 (1 이상의 정수)` |
| `issue-start phase --request /nonexistent.json` | `✗ ENOENT: ENOENT: no such file or directory, open …` | `✗ REQUEST_UNREADABLE: --request 파일이 없다: /nonexistent.json` |
| `issue-merge`·`issue-end phase --request <폴더>` | `… 처리하지 못했다: EISDIR: illegal operation on a directory, read` | `… 처리하지 못했다: --request 경로가 파일이 아니라 폴더다: <경로>` |
| `issue-start phase` (2만 단계 중첩 JSON) | `✗ INTERNAL_ERROR: Maximum call stack size exceeded`, exit 1 | `✗ JSON_TOO_DEEP: … 중첩이 256 단계를 넘는다`, exit 2 |
| `end-tab.sh no-such-agent` | `KeyError: 'result'` Traceback 2회, send-keys 6회, wait-output 6회 | `✗ herdr 에서 agent 를 찾지 못했다: no-such-agent`, herdr 키 입력 0회 |
| `start-finish.sh no-such-agent <폴더>` | Traceback | `✗ herdr 에서 agent 를 찾지 못했다: no-such-agent` |
| `start-tab.sh` 시작 실패 | `NOT_STARTED:` 뒤 Traceback | `NOT_STARTED:unknown` |
| 빈 HOME `gh-env config set` | stdout 요약 323B, `settings.json` 생성, exit 2 | stdout 0B, 파일 없음, exit 2 |
| 빈 HOME `gh-env plan`·`config get`·`install --dry-run` | `settings.json` 생성 | 파일 없음 |

원본은 [qa3/before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3/before/summary.txt)·[qa3/before/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3/before/raw.txt), [qa3/after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3/after/summary.txt)·[qa3/after/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3/after/raw.txt), [qa3/after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa3/after/regression.txt) 이다.

## 변경 파일

- `tools/shared/issue-phase-contract.mjs` 에 `readPhaseRequest` 를 더했다. 파일 읽기 실패를 `REQUEST_UNREADABLE` 과 한국어 원인(없음·폴더·권한·그 밖)으로 바꾼다. 정규 JSON 파서에는 중첩 256 단계 상한(`JSON_TOO_DEEP`)을 두었다. issue-start·issue-merge·issue-end 의 phase 진입부가 이 함수를 쓴다. 스킬 사본과 capability bundle 은 빌드로 다시 만들었다.
- `issue-merge-phase.mjs` 의 `requiredPositive` 는 값이 없으면 무엇이 필요한지 쓰고, 잘못된 값은 JSON 으로 보인다.
- `issue-start-phase.mjs` 의 comment 단계는 `input.commentFile` 이 폴더면 `COMMENT_FILE_NOT_FILE` 로 멈춘다(리뷰 지적).
- herdr-orch `end-tab.sh`·`start-tab.sh`·`watch-tab.sh`·`start-finish.sh` 의 JSON 파싱은 실패하면 Traceback 없이 exit 1 만 내고, 모든 호출부가 결과를 본다. end-tab·start-finish 는 agent 를 못 찾으면 `✗` 한 줄로 멈춘다. start-tab 의 tab 생성 응답을 못 읽으면 `✗` 한 줄로 멈추고, 상태 조회 실패는 `unknown` 으로 적는다. watch-tab 은 pane 을 못 읽으면 만든 tab 을 닫는다. `SKILL.md` 의 `NOT_STARTED` 행에 `unknown` 을 적었다.
- `gh-env.mjs`·`gh_env.py` 는 감지 계산(`detectSettings`)을 출력·저장과 나눴다. `loadOrDetect` 는 이제 파일을 쓰지 않는다. `config set` 은 인자를 먼저 검증한다. `install --dry-run` 은 저장하지 않는다. 저장은 detect·status·실제 install·login·올바른 config set 만 한다.
- 테스트는 `scripts/cli-usage.test.mjs`(phase 읽기 오류·undefined·깊은 중첩, 3개 CLI), `skills/herdr-orch/scripts/herdr-lookup.test.mjs`(새 파일, end-tab·start-finish·start-tab), `skills/gh-setup/scripts/gh-env.test.mjs`(node·python 쓰기 범위), `scripts/attribution.test.mjs`(commentFile 폴더)에 더했다. 새 테스트는 수정 전 커밋에서 실패하고 수정 뒤에 통과하는 것을 확인했다.
- README 플랫폼 표 저장소 검사 행은 `node scripts/platform-table.mjs` 로 다시 측정했다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖): 1079건 중 1067 통과, 실패 0, skip 12(Worktrunk 없음 10, pwsh 없음 2. 이전과 같음).
- `sh scripts/check-shared.sh`(71개 사본 일치), `node scripts/build-phase-capability-bundle.mjs --check`(3개 일치), `node scripts/platform-table.mjs --check` 통과.
- `qa-func-merge-evidence/C/c-herdr.sh`·`c-handle.sh` 를 수정 전후로 돌려 비교했다. 차이는 `NOT_STARTED:unknown` 과 Traceback 제거뿐이다(나머지는 시각과 임시 SHA).
- 코드 리뷰(issue-review, 별도 서브에이전트) 2회. 1회차 medium 3·low 1 은 모두 고쳤다. 최종 `abf05c7` 기준 critical 0, high 0, medium 0, low 3.

## 남은 이슈

- (리뷰 low) `issue-start-phase.mjs` comment 단계에서 `commentFile` 을 읽을 권한이 없으면 `✗ EACCES: EACCES: …` 원문이 나온다. 이 이슈의 기준 문구(`--request` 경로)는 아니지만 같은 계열이다.
- (리뷰 low) `start-tab.sh` 가 tab 은 만들었는데 응답에서 pane 을 못 읽으면 그 tab 을 닫지 않고 exit 1 이다. watch-tab 은 닫는다. 이 exit 1 경로는 상단 주석에 없다.
- (리뷰 low) `gh-env.test.mjs` 의 저장 경로 확인에 `login` 이 빠졌다. 동작은 맞다.
- W04(G05·G06·G07·G09·G12·G13)는 아직 하지 않았다. #382·#355 merge 뒤 진행한다.
- fe-qa cycle 4 재검증 항목은 체크하지 않았다.
