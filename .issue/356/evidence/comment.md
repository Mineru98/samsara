## 작업 요약 (QA cycle 2 추가 수정)

QA cycle 2 가 남긴 V06·V07 을 고쳤다. 스킬 CLI 와 `scripts/` 유지보수 CLI 를 쓰는 사람과 오케스트레이터는 이제 `--help` 로 무거운 작업이나 파일 쓰기를 일으키지 않는다. 잘못 부르면 받은 값이 담긴 원인 한 줄과 사용법을 exit 2 로 받는다. 규칙은 그대로 `docs/architecture/0.4.0/19-error-code-map.md` 의 "CLI 출력 규칙" 한 곳에 있다.
#349 리포트의 low 항목도 함께 고쳤다. `issue-merge plan-dir 0` 은 이제 거부되고 `.issue/merge/0` 을 만들지 않는다.
작업 브랜치는 `fix/356-qa2-cli-help-exit` 이고, #375·#376·#377·#379·#380 이 merge 된 main `2229fa8` 위에 있다. 그 PR 들이 고친 함수(cmdClose·cmdMerge·cmdDeps·cmdUnblocked·pureTreePath)는 문구와 exit 만 바꿨다.

## 변경 전후

재현은 [`qa2-repro.mjs`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2-repro.mjs) 하나로 했다. 지정한 커밋을 새로 clone 해서 명령마다 자기 프로세스 그룹(setsid)으로 돌리고, 끝나면 그룹째 정리한다. HOME·TMPDIR 은 임시 폴더이고 gh 는 호출만 기록하는 가짜다. 자식 프로세스는 `--import` 훅으로 child_process 호출을 직접 기록해 센다. 그 밖에 추적 파일의 mtime 변화와 TMPDIR 잔여도 함께 본다. 전은 main `026b64f`(QA 대상 `68bd973` 이후 최신), 후는 `7fe6d20` 이다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| V07 ① `--help`·`-h` 가 stdout 사용법·exit 0·무작업 (6개 × 2) | 12 | 0 / 12 | **12 / 0** |
| V07 ② 모르는 옵션 stderr 사용법·exit 2·무작업 | 6 | 0 / 6 | **6 / 0** |
| V07 ③ 저장소 밖 platform-table, `probe-worktrunk --wt /nonexistent` 스택 없는 한 줄 | 2 | 0 / 2 | **2 / 0** |
| V07 ④ `platform-table --check`·build-* `--check` 정상 | 3 | 3 / 0 | **3 / 0** |
| V06 ① 빠지거나 잘못된 필수 인자 exit 2·사용법 (`plan-dir 0` 포함) | 13 | 0 / 13 | **13 / 0** |
| V06 ② phase 오류 원인 한국어 | 6 | 0 / 6 | **6 / 0** |
| V06 ③ `inventory --bogus` exit 2·허용 옵션 안내 | 1 | 0 / 1 | **1 / 0** |
| V06 ④ `status abc open` 이 `abc` 를 보임 | 1 | 0 / 1 | **1 / 0** |
| V06 ⑤ issue-start·issue-merge·capture 사용자 문구 합니다체 0곳 | 1 | 0 / 1 (176곳) | **1 / 0** (0곳) |
| V06 ⑥ 규칙 문서의 herdr-orch·watchdog.sh `--help` 예외 | 1 | 0 / 1 | **1 / 0** |
| 합계 | 46 | 3 / 43 | **46 / 0** |

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `platform-table.mjs --help` | 전체 측정 시작(자식 70개 이상, 20초 뒤 강제 종료) | `사용법:` stdout, exit 0, 자식 0 |
| `verify-distribution.mjs -h` | 전체 검사 시작, 강제 종료하면 TMPDIR 에 폴더가 남음 | `사용법:` stdout, exit 0, 잔여 0 |
| `build-shared-modules.mjs --bogus-opt` | 사본 71개를 다시 쓰고 exit 0 | `✗ 알 수 없는 옵션: --bogus-opt` + 사용법, exit 2, 쓰기 0 |
| `benchmark-worktree.mjs --help` | 영어 `usage:`, stderr, exit 2, 자식 2개 | `사용법:` stdout, exit 0, 자식 0 |
| `probe-worktrunk.mjs --wt /nonexistent/wt` | Node 스택 18줄 | `✗ wt 실행 파일이 없다: /nonexistent/wt` |
| 저장소 밖 `platform-table.mjs --check` | `fatal:` 와 스택 30줄 | `✗ git 저장소 안에서 실행해야 한다: <cwd>` |
| `issue-merge plan-dir 0` | `.issue/merge/0` 생성, exit 0 | `✗ plan-dir 는 1 이상의 이슈 번호만 받는다: 0` + 사용법, exit 2 |
| `issue-merge resolver` | stdout 영어 JSON, exit 1 | `✗ resolver 명령이 필요하다 (runner\|ladder\|run)` + 사용법, exit 2 |
| `issue-merge phase` (잘못된 contractId) | `Unsupported contractId` | `지원하지 않는 contractId 다: bogus` |
| `issue-merge inventory --bogus` | 그대로 실행, exit 0 | `✗ inventory 가 받지 않는 옵션이다: --bogus (받는 옵션: --base)`, exit 2 |
| `issue-start status abc open` | `이슈 번호가 아닙니다: (없음)` | `이슈 번호가 아니다: abc` + 사용법 |
| 선행 게이트 출력 | `! …않았습니다.` 와 `✗ …않았다.` 혼재 | 모두 해라체 |

원본은 [qa2/before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2/before/summary.txt)·[qa2/before/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2/before/raw.txt), [qa2/after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2/after/summary.txt)·[qa2/after/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2/after/raw.txt) 이다.

## 변경 파일

- `scripts/` 유지보수 CLI 6개(`platform-table`·`verify-distribution`·`build-shared-modules`·`build-phase-capability-bundle`·`benchmark-worktree`·`probe-worktrunk`)는 어떤 작업보다 먼저 인자를 해석한다. benchmark-worktree 가 모듈을 읽을 때 띄우던 `git`·`/usr/bin/time` 확인은 `main` 안으로 옮겼다.
- issue-merge 의 plan-dir·preflight·merge·close·resolve·cleanup·unblocked·deps·resolver·approve 는 빠지거나 잘못된 필수 인자를 `usageError` 로 알린다. 조회 명령(inventory·base-tree·plan-dir·preflight·unblocked·deps)도 받는 옵션만 허용한다. 기존 "받지 않는 옵션·값 없음" 오류는 exit 1 에서 2 로 바꿨다.
- issue-end 는 잘못된 `--issue` 를 진입부에서 `INVALID_REQUEST` 와 사용법, exit 2 로 막는다. #380 의 "저장소 밖에 만들거나 지우지 않는다" 동작은 그대로다.
- issue-start `environment` 의 옵션 충돌·값 누락과 네 CLI 의 `status` 오류에 사용법을 붙였다. capture 는 모르는 옵션·값 없는 옵션·순서가 틀린 `--box-label` 을 exit 2 로 알린다.
- phase 오류 문구(`tools/shared/issue-phase-contract.mjs`, `issue-merge-phase.mjs`, `issue-start-phase.mjs`, issue-end `parsePhaseRequest`)는 `CODE` 는 그대로 두고 원인만 한국어로 바꿨다. 원인에는 받은 값을 넣었다.
- issue-start·issue-merge(보조 모듈 포함)·capture·issue-ontology·issue-tracker·issue-common 의 사용자 문구를 해라체로 바꿨다. 어미 치환표는 직접 검토했고, 형태소를 추측하지 않도록 표에 없는 어미는 손으로 고쳤다. 스킬 사본과 capability bundle 은 빌드로 다시 만들었다.
- `docs/architecture/0.4.0/19-error-code-map.md` 에 herdr-orch `*.sh` 7개와 issue-watch `watchdog.sh` 의 `--help` 예외(stderr·exit 2, #356 기준 3)를 적었다. `skills/issue-start/references/worktree.md` 의 출력 예시와 environment exit 안내를 맞췄다.
- 테스트는 `scripts/cli-usage.test.mjs` 에 4개를 더했다. 유지보수 CLI 의 무작업 `--help`(자식 프로세스 훅·mtime·TMPDIR), 저장소 밖·README 없음·없는 wt, phase 한국어, capture 사용법 오류를 확인한다. `issue-merge-args.test.mjs` 에는 사용법 오류 23가지를 더했다. 옛 문구·exit 를 고정하던 테스트 12개 파일의 기대값도 새 규칙에 맞췄다.
- README 플랫폼 표 저장소 검사 행은 `node scripts/platform-table.mjs` 로 다시 측정했다.

## 검증

- 전체 회귀는 1073개 중 1061개 통과, 실패 0개, skip 12개다. TMPDIR 은 저장소 밖이었고 잔여는 0이다. `sh scripts/check-shared.sh` 는 71개 사본이 일치했다. `node scripts/build-phase-capability-bundle.mjs --check` 는 99/99 와 사본 3개가 일치했다. `node scripts/platform-table.mjs --check` 는 통과했다. `node scripts/verify-distribution.mjs` 는 pass 11, fail 0, not-run 2 였다. [qa2/after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa2/after/regression.txt)
- `--help` 시험은 모두 setsid 프로세스 그룹으로 돌리고 끝나면 그룹째 정리했다. 재현 스크립트는 HOME 을 임시 폴더로 두고서만 돌렸다. 매 실행 뒤 TMPDIR 잔여는 0이었다.
- 코드 리뷰(issue-review)는 3회 했다. 1회차는 medium 1·low 4, 2회차는 medium 1·low 4 였고, 지적은 모두 고쳤다. 3회차(`7fe6d20`)는 critical 0·high 0·medium 0·low 4 다. 2회차 medium 은 benchmark-worktree 가 `--help` 에서 자식 2개를 띄운 것이었다. 1회차 재현 판정이 50ms 간격 프로세스 그룹 조회라 이를 놓쳤고, 판정을 child_process 훅으로 바꿔 before·after 를 다시 찍었다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)
- 완료 기준 "수정 뒤 독립 QA(fe-qa) cycle 3 재검증"은 오케스트레이터가 확인한다.

## 남은 이슈

- (리뷰 low) capture 의 `--box`·`--box-rect`·`--box-label` 은 다음 인자를 검사 없이 값으로 먹는다. `--box --full` 은 `--full` 을 셀렉터로 쓴다.
- (리뷰 low) `issue-merge deps --facts <없는 파일>` 은 `(ENOENT: …)` 원문을 덧붙인다. exit 1 은 `issue-deps.test` 가 기대하는 값이라 그대로다.
- (리뷰 low) `skills/issue-create/references/provider-settings.md` 128~129행의 Jira 설정 누락 출력 예시가 아직 합니다체다.
- (리뷰 low) `cli-usage` 테스트의 "쓰기 없음" 검사는 추적 파일 mtime 과 TMPDIR 만 본다. 저장소 안에 새 미추적 파일을 만드는 회귀는 잡지 못한다. 재현 스크립트는 `git status --untracked-files=all` 도 본다.
- 합니다체 0곳은 issue-start·issue-merge 스킬 고유 스크립트와 tools/shared 의 capture·issue-ontology·issue-tracker·issue-common 을 센 결과다. 그 밖의 shared 모듈(issue-settings 등)과 issue-create·issue-end·issue-version 고유 문구는 이번 기준 범위 밖이라 그대로 두었다.
