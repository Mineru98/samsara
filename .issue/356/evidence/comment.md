## 작업 요약

QA cycle 4 의 3차분 X03(H03·H04·H05·H06·H14, 그리고 H15)을 고쳤다. 스킬 CLI 의 값 옵션은 이제 값이 빠지면 다음 옵션을 값으로 삼키지 않는다. `✗ --<옵션> 에 값이 필요하다`, 빈 줄, 사용법을 내고 exit 2 로 멈춘다. 그래서 `worktree 62 --slug --dry-run` 이 실제로 브랜치·워크트리를 만들고 GitHub 라벨을 쓰던 일이 없어졌다.
잘못된 번호(0·거대수), 실행 계열(`--runner bogus`), 대기 시간(`--wait-ms abc`), 버전·단계 값은 외부 호출 전에 받은 값과 함께 거부한다. 사용법 블록이 없던 observe 명령·`phase`·`issue-review record`·`issue-version set|bump` 에도 사용법을 붙였다.
기준은 main `9a1aefe`(#387 포함)다. 그 위에서 먼저 재현(before)했다. #388(X04) merge 뒤 main `f093806` 을 반영하고 `issue-observe.mjs` 를 고친 다음, 같은 절차로 해소를 확인(after)했다.
오케스트레이터 지시로 범위를 넓혔다. 기준 목록 밖의 모든 스킬 CLI 값 옵션을 전수 조사해 같은 규칙으로 고쳤다. issue-create, issue-start environment·guard, issue-version notes·release, convention, watchdog 이 대상이다. 전수 탐침 63건이 22/63 에서 63/63 통과로 바뀌었다. 특히 issue-create 는 `label 5 --remove-label --dry-run`, `ensure-label x --color --desc d`, `search q --limit abc` 가 exit 0 으로 gh 를 실제로 부르던 것이 이제 gh 호출 없이 exit 2 다.

## 변경 전후

재현 절차는 QA 증거(`qa-func-git-evidence` `c4j`·`c4g`, `qa-cli-ux-evidence` `scenario-33`·`34`·`45`, `qa-explore-evidence` `06-usage-block-check`)를 한 파일로 묶은 [`tools-qa6/repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/tools-qa6/repro.sh) 다. HOME 은 `mktemp -d` 임시 폴더이고, 저장소는 임시 bare 원격과 그 clone 이다. 가짜 gh 는 호출을 기록하고 exit 1 로 실패한다. 행마다 exit, 사용법 블록 유무, 실행 전후의 브랜치 수·워크트리 수·gh 호출 수를 남긴다. 전은 main `9a1aefe`(파일 수정 전 워크트리), 후는 `676f57c` 다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| ① `worktree 62 --slug\|--base\|--path\|--branch\|--prefix --dry-run`, `--dismiss`(값 없음), `--layout bogus`, `base --set`(값 없음), `fetch --repo --dry-run`: exit 2·`✗ --<opt> 에 값이 필요하다`·빈 줄·사용법, 브랜치·워크트리·gh 0 | 11 | 0 / 11 | **11 / 0** |
| ① 같은 계열의 공유 `parseArgs`(issue-merge `cleanup --branch --dry-run`, issue-end `mirror --base --push`) | 2 | 0 / 2 | **2 / 0** |
| ② `overview 0`·거대수, `candidates\|schedule --live\|--owned 0`·거대수, `schedule release --owned 0`: exit 2, 거부 전 gh 0 | 11 | 0 / 11 | **11 / 0** |
| ③ `agent-launch --wait-ms abc\|-5\|(없음)`, `--observed-at abc`: exit 2, 첫 줄 `AGENT_LAUNCH=error code=INVALID_REQUEST`, 원인에 받은 값 | 4 | 0 / 4 | **4 / 0** |
| ④ `resolver ladder\|run --runner bogus`, `resolver runner --set bogus`: stdout 0바이트, `✗ … bogus (가능: codex, claude)`, exit 2 | 3 | 0 / 3 | **3 / 0** |
| ⑤ observe 7행·`phase`·`issue-version set 01.2.3\|set\|bump bogus\|bump`·`issue-review record`: 사용법 블록, `set 01.2.3` 원인에 받은 값 | 13 | 0 / 13 | **13 / 0** |
| H15 `schedule hold\|mark\|release --pr abc\|0`: `PR 번호가 아니다` 원인 | 6 | 0 / 6 | **6 / 0** |
| 합계 | 50 | 0 / 50 | **50 / 0** |

대조 행 두 개는 전후가 같다. `worktree 62 --slug ok --dry-run` 은 exit 0 이고 브랜치를 만들지 않는다. runner 가 정해지지 않은 `resolver ladder` 는 needsChoice JSON 을 stdout 에 그대로 낸다. 숫자로 보면 전체 52행에서 exit 0 으로 받아들인 행이 4→0, 사용법 블록 없는 행이 46→0, 브랜치·워크트리·gh 부작용이 있던 행이 14→0 이다.

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-start worktree 62 --slug --dry-run --allow-pending-predecessors` | exit 0, 브랜치 `fix/62-dry-run`·워크트리 생성, gh 2회(라벨 쓰기) | `✗ --slug 에 값이 필요하다`, 빈 줄, 사용법, exit 2, 브랜치·워크트리·gh 0 |
| `issue-start base --set` | `✗ --set 에 올바른 브랜치 이름이 필요하다: (없음)`, exit 1 | `✗ --set 에 값이 필요하다`, 빈 줄, 사용법, exit 2 |
| `issue-start overview 0` | exit 0, `의존 그래프 (기준 #0)`, gh `issue view 0` 호출 | `✗ INVALID_REQUEST: 이슈 번호가 아니다: 0 (overview <이슈 번호>...)`, 빈 줄, 사용법, exit 2, gh 0 |
| `issue-merge candidates --base main --live 0` | gh `pr list` 를 부른 뒤 그 실패로 exit 2 | `✗ 이슈 번호가 아니다: 0 (--live·--owned 는 1 이상의 숫자만 받는다)`, 사용법, exit 2, gh 0 |
| `issue-merge schedule release --base main --owned 0` | exit 0, `{"released": []}` | 같은 원인, 사용법, exit 2 |
| `issue-start agent-launch qa-x --wait-ms abc -- true` | `AGENT_LAUNCH=error code=INVALID_REQUEST 알 수 없는 옵션: --wait-ms` | `AGENT_LAUNCH=error code=INVALID_REQUEST --wait-ms 는 0 이상의 정수(밀리초)다: abc` |
| `issue-merge resolver ladder --runner bogus` | stdout `{"error": "알 수 없는 실행 계열: bogus"}`, stderr 0바이트, exit 1 | stdout 0바이트, `✗ 알 수 없는 실행 계열: bogus (가능: codex, claude)`, 빈 줄, 사용법, exit 2 |
| `issue-version set 01.2.3` | `✗ 버전은 … (각 자리는 선행 0 없는 안전 정수).` 한 줄 | 같은 원인 뒤에 `: 01.2.3`, 빈 줄, 사용법 |
| `issue-merge schedule hold --base main --pr abc --reason x` | `✗ SCHEDULER_ENTRY_NOT_FOUND: PR #abc 는 이 base 의 scheduler 에 없다` | `✗ PR 번호가 아니다: abc (--pr 는 1 이상의 숫자만 받는다)`, 빈 줄, 사용법 |

### 값 옵션 전수 탐침(확장분)

[`tools-qa6/value-options-probe.mjs`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/tools-qa6/value-options-probe.mjs) 는 스킬 CLI 11개의 값 옵션 63건을 실행한다. 경우는 두 가지다. 하나는 값이 빠진 경우(뒤에 다른 옵션이 오거나 끝남)이고, 다른 하나는 허용 밖 값이다. 행마다 exit 2, 첫 줄 `✗` 원인(옵션 이름 또는 받은 값), 사용법, gh·herdr 호출 0 을 본다. 임시 HOME·임시 저장소·가짜 gh 에서 돈다. 전은 전수 수정 직전 `d852f08`, 후는 `7a78139` 다.

| CLI | 전 (통과/전체) | 후 (통과/전체) |
| --- | ---: | ---: |
| issue-create | 1 / 19 | **19 / 19** |
| issue-start(environment·guard·commit-check·evidence-urls) | 7 / 13 | **13 / 13** |
| issue-version(notes·release) | 0 / 6 | **6 / 6** |
| watchdog.sh | 1 / 6 | **6 / 6** |
| convention.mjs | 0 / 3 | **3 / 3** |
| issue-merge | 5 / 6 | **6 / 6** |
| issue-end | 4 / 5 | **5 / 5** |
| issue-review | 1 / 2 | **2 / 2** |
| gh-env.mjs·gh_env.py·attribution-cleanup(이미 규칙대로, 대조) | 3 / 3 | **3 / 3** |
| 합계 | 22 / 63 | **63 / 63** |

전에 exit 0 으로 받아들인 13건은 다음과 같다. issue-create `label --remove-label --dry-run`·`search --limit --repo`·`search --repo`·`unlabeled --state --limit`·`ensure-label --color --desc`·`ensure-label --desc`·`search --limit abc|0`·`unlabeled --state bogus`·`ensure-label --color zzz` 은 gh 를 실제로 불렀다. issue-version `notes --version --out`·`notes --out`·`notes --version bogus` 는 gh 호출 없이 exit 0 이었다. 원본은 [before-qa6/value-options.out](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/before-qa6/value-options.out)·[after-qa6/value-options.out](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after-qa6/value-options.out) 이다. 기존 X03 재현 52행도 최종 코드에서 그대로 전부 통과한다.

원본은 [before-qa6/x03-repro.out](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/before-qa6/x03-repro.out)·[after-qa6/x03-repro.out](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after-qa6/x03-repro.out) 이다. CLI 출력 변경이라 화면 캡처 대신 이 텍스트 증거를 남겼다.

## 변경 파일

- `skills/issue-start/scripts/issue-start.mjs` 는 값 옵션(`--slug --prefix --branch --base --path --layout --set --default --repo --issue --mirrorRef --scanner --dismiss`)을 `optionValue` 한 곳에서 읽는다. 값이 없거나 다음 토큰이 `--…` 면 사용법으로 멈춘다. `--layout bogus` 는 exit 1 에서 사용법·exit 2 로 바꿨다. `--dismiss -x` 처럼 `-` 로 시작하는 값은 예전처럼 막는다.
- `tools/shared/issue-common.mjs` 의 `parseArgs` 는 다음 토큰이 `--…` 면 값을 삼키지 않고 undefined 로 둔다. issue-merge 는 기존 "옵션에 값이 필요하다" 검사가 이를 받는다. issue-end 에도 같은 검사를 더했다. 스킬 사본은 빌드로 다시 만들었다.
- `issue-merge-candidates.mjs` 의 `--live`·`--owned` 는 1 이상의 안전 정수만 받는다. `issue-merge-scheduler.mjs` 는 `--pr` 를 같은 기준으로 먼저 검사한다(H15).
- `issue-merge-resolver.mjs` 의 모르는 실행 계열(`--runner`, `runner --set`)은 JSON·exit 1 대신 원인·사용법·exit 2 로 낸다. runner 미설정 needsChoice JSON 은 그대로다.
- `issue-agent-launch.mjs` 는 `--wait-ms`·`--observed-at` 의 값 없음과 잘못된 값을 "알 수 없는 옵션" 과 구분해 받은 값과 함께 알린다. `AGENT_LAUNCH=` 첫 줄은 그대로다.
- `issue-observe.mjs` 는 `overview`·`agents --issue` 의 0·거대수 번호를 gh 호출 전에 거부하고, `agents --for` 가 다음 `--…` 를 이름으로 삼키지 않게 했다. 사람용 출력의 exit 2 에는 observe 명령 사용법을 붙인다. `--json` 은 기존 JSON 계약 그대로다.
- `issue-start-phase.mjs` 의 `PHASE_USAGE` 는 받은 인자(가림 처리)와 사용법을 함께 낸다. `issue-version.mjs` 의 `plan`·`bump`·`set`·`pr`·`release` 위치 인자 오류, `issue-review.mjs` 의 명령·옵션 오류와 `--issue` 값 오류에 받은 값과 사용법을 붙였다. `issue-review --reason` 은 `--` 로 시작하는 문장도 받는다.
- 전수 확장: `issue-create.mjs` 는 값 옵션 14개를 `optionValue` 로 읽고 `--limit`(1 이상 정수)·`--state`(open|closed|all)·`--color`(6자리 16진)·`--bump` 를 사용법과 함께 검사한다. `issue-start.mjs` 는 `--message` 와 environment 의 `--approve-hook`·`--approve-cache`·`--revoke-hook`·`--revoke-cache`·`--timeout`(1~86400 초) 을 같은 방식으로 읽고, `--scanner` 를 사용법과 함께 먼저 검사한다(issue-end 도 같다). `issue-version.mjs` 는 `--from`·`--to`·`--version`·`--out`·`--notes-file` 을 읽고 `--version` 형식을 검사한다. `convention.mjs` 의 `--flavor`·`--cwd`, `watchdog.sh` 의 값 옵션 16개도 같은 규칙이다. watchdog 은 오류에 `✗` 와 옵션 이름을 붙이고 받은 값의 토큰 모양을 가린다. `issue-review` 는 `--issue` 를 기준 브랜치 판별보다 먼저 보고, `resolver run` 은 `--runner` 를 필수 옵션 검사보다 먼저 본다.
- phase capability bundle 을 다시 만들었다.
- 테스트: `scripts/cli-usage.test.mjs` 에 5개를 더했다. 값 누락 14행과 브랜치·워크트리·gh 불변, 번호·실행 계열·대기 시간 13행, 사용법 블록 7행, observe 11행과 `--json` 계약, 전수 27행과 watchdog 가림·issue-create 정상 경로 3건이다. `issue-start-worktree.test.mjs` 의 environment 기대값은 새 문구로 바꾸고 3행을 더했다.
- `README.md` 플랫폼 검사 행을 `node scripts/platform-table.mjs` 로 다시 측정했다.

## 검증

- 전체 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 저장소 밖): 1120건 중 1108 통과, 실패 0, skip 12. `node scripts/platform-table.mjs` 가 최종 코드 `7a78139` 에서 다시 돌려 같은 결과다([after-qa6/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after-qa6/tests.txt)).
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과
- 코드 리뷰(issue-review, 구현과 분리된 서브에이전트) 5회와 최종 델타 확인을 거쳤다.
  - 1~3회차에서 나온 low 중 이번 변경이 만든 회귀 3건을 고쳤다. `--reason` 의 `--` 문장 거부, `--dismiss -x` 통과, `agents --for --json` 삼킴이다.
  - 전수 확장 뒤 4회차에서 medium 2건이 나와 고쳤다. 하나는 environment 값 옵션 5개가 다음 옵션을 삼켜 `이슈 번호가 아니다` 로 원인을 잘못 짚던 것이고, 다른 하나는 watchdog 이 받은 값의 토큰을 가리지 않던 것이다. 같은 회차의 low 2건(`--timeout` 상한, 정상 경로 테스트)도 고쳤다.
  - 5회차는 네 건 모두 해소를 실행으로 확인했다. 남은 것은 주석 문구 low 1건이었고, 그것도 고쳤다.
  - 최종 `f30d564` 기준 critical 0, high 0, medium 0, low 2 다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)).
- `c4c.sh` 110건, `scenario-06-unknown-option.sh`, `cli-rules.sh` 112건 회귀와 fe-qa 재검증은 QA 환경 절차라 이 리포트에서 체크하지 않는다.

## 남은 이슈

- watchdog `shown()` 주석이 옮기지 않은 패턴으로 PEM 개인 키를 빠뜨렸다(최종 델타 low, 주석만이고 동작 영향 없음).

- 0·안전 정수 판정과 실행 계열 문구가 candidates·scheduler, resolver 두 곳에 중복돼 있다(1회차 low, 동작에는 영향 없음).
- issue-start `--prefix` 는 사용법에 적힌 값(fix|feat|docs|chore|refactor) 밖도 받는다. 브랜치 이름 관례라 막지 않았다.
- gh-env(node·python)·attribution-cleanup 은 값 자리의 `--…` 를 한 번 읽은 뒤 `값이 필요하다`·exit 2 로 막는다. 결과는 규칙대로라 고치지 않았다.
