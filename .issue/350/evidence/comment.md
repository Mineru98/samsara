## 작업 요약

QA cycle 1(3887eae)에서 재현된 D29~D34 를 고쳤습니다. `issue-start worktree` 가 잘못된 인자를 git 에 넘기기 전에 거부하고, dry-run 과 실제 실행이 같은 판정을 내며, 선행 이슈가 끝나지 않았으면 `worktree` 직접 호출도 멈춥니다.

- D29: `--branch` 에 다른 이슈 번호가 든 이름(`worktree 13 --branch fix/12-fix-x`)은 이슈 #12 의 워크트리를 돌려주지 않고 exit 1 로 거부합니다. 번호 판정은 issue-end·issue-merge 가 쓰는 `inferIssue` 와 같습니다. 기준 브랜치(`--branch main`)도 주 체크아웃을 돌려주지 않고 같은 방식으로 거부합니다.
- D30: 브랜치 이름을 `git check-ref-format --branch` 로 먼저 검사합니다. `bad branch`·`a..b`·`a.lock`·`-x` 는 dry-run 과 실제 실행 모두 같은 메시지로 exit 1 이고, `-x` 는 더 이상 git 옵션으로 해석되지 않습니다. dry-run 은 받아오기 대신 `git ls-remote` 로 기준 브랜치를 확인합니다. 없는 `--base`·`git.baseBranch` 는 dry-run 도 exit 1 이고, 원격에 닿지 못하면 `원격 미확인` 을 알립니다. 새 브랜치와 원격 브랜치 재사용 두 경우 모두 확인합니다.
- D31: 영문·숫자가 없는 slug(`--slug 한글`)는 경고와 함께 `issue-<n>` 으로 대신합니다. 브랜치는 `fix/43-issue-43`, children 경로는 `.issue/worktrees/43` 이 되어 `-` 로 끝나지 않습니다.
- D32: 브랜치 줄이 생성 방식을 그대로 보입니다. `원격 브랜치 재사용, origin/<branch> 추적` 이 새로 생겼습니다.
- D33: `worktree` 도 `fetch` 와 같은 선행 판정으로 멈춥니다(exit 2). `issue.json` 이 있으면 그 본문을, 없으면 트래커 본문을 봅니다. 본문이나 선행 이슈를 조회하지 못하면 통과로 보지 않고 `선행을 확인하지 못했다` 로 멈춥니다(exit 2, 원인과 진행 방법 안내). `fetch` 의 기존 동작은 그대로입니다. 이미 착수한 이슈에 다시 들어가는 경우(기존 워크트리 재사용, 이 이슈에 끝나지 않은 생성 기록이 있을 때의 `--recover`·`--dismiss`)는 선행을 다시 막지 않습니다. 기록이 없으면 두 옵션을 붙여도 선행을 확인합니다. 선행 확인은 브랜치 인자 검사 뒤에 돌아 잘못된 인자가 먼저 드러납니다. 병행 착수는 두 명령 모두 `--allow-pending-predecessors` 로 허용합니다. dry-run 에서는 홈 설정 이전을 일으키지 않게 설정을 읽기 전용으로 엽니다.
- D34: 온톨로지 guard 실패가 한국어 원인과 다음 행동을 먼저 보이고, 스키마 원문은 `(검증 원문: …)` 로 뒤에 남깁니다. 공통 `gateAction` 에서 바꿔 issue-create·start·end·merge 네 곳에 함께 적용됩니다.
- `worktree.md` 에 새 거부 규칙·옵션·표시를 적었습니다. 공통 모듈 사본과 phase capability 번들은 빌드로 다시 만들었습니다.

## 변경 전후

화면이 없는 CLI 작업이라 이미지 대신 관측 로그를 증거로 남깁니다. 격리 HOME, 가짜 gh, 로컬 bare 원격에서 같은 스크립트(`repro.sh`)를 수정 전(b656903)과 수정 후 코드로 돌렸습니다.

| 결함 | 입력 | 전 | 후 |
| --- | --- | --- | --- |
| D29 | `worktree 13 --branch fix/12-fix-x` | `✓ 이미 워크트리가 있다: …proj-issue-12`, exit 0 | `브랜치 fix/12-fix-x 는 이슈 #12 의 브랜치다`, exit 1 |
| D30 | `--branch "bad branch"`·`a..b`·`a.lock` | dry-run exit 0 / 실제 exit 1 | 둘 다 `올바른 브랜치 이름이 아니다`, exit 1 |
| D30 | `--branch -x` | dry-run exit 0 / 실제 `error: unknown switch 'x'` | 둘 다 같은 메시지, exit 1 |
| D30 | `--base nope`, `git.baseBranch: nope` | dry-run exit 0 / 실제 exit 1 | dry-run `기준 브랜치 origin/nope 가 원격에 없다` exit 1 / 실제 exit 1 |
| D30 | 오프라인 새 브랜치 | dry-run 경고 없음 exit 0 / 실제 exit 1 | dry-run `원격 미확인` 표시 / 실제 exit 1 |
| D31 | `--slug 한글` | 브랜치 `fix/43-`, children `.issue/worktrees/43-` | `fix/43-issue-43`, `.issue/worktrees/43`, 경고 |
| D32 | 원격에만 있는 `fix/907-rb` | `(신규, origin/main 기준)` | `(원격 브랜치 재사용, origin/fix/907-rb 추적)` |
| D33 | 선행 #5 가 열린 #6 에 `worktree 6` | 워크트리 생성, exit 0 | `선행 이슈가 아직 끝나지 않아 워크트리를 만들지 않았다` + 다음 행동, exit 2. `--allow-pending-predecessors` 면 진행 |
| D33 | `issue.json` 없이 트래커 조회 실패(#404) | 선행 차단 없음, 생성 | `이슈 #404 를 트래커에서 읽지 못해 선행을 확인하지 못했다` + 다음 행동, exit 2. `--allow-pending-predecessors` 면 진행 |
| D29 | `worktree 50 --branch main` | 주 체크아웃을 `기존 재사용` 으로 돌려줌 | dry-run·실제 모두 `기준 브랜치 main 를 작업 브랜치로 쓰지 않는다`, exit 1 |
| D33 | 병행 착수한 #6 에 옵션 없이 다시 `worktree 6` | (선행 차단 없음) | 기존 워크트리 재사용, exit 0. 기록 없는 `--recover` 로 새 브랜치를 만들려 하면 exit 2 |
| D34 | `fetch 6`, `issue-end ontology-guard` | `start schema validation failed: /observed/ready must be equal to constant` | `선행 이슈가 아직 끝나지 않았습니다.` + `다음 행동: …` + 검증 원문 |

원본: [before/repro.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/350/evidence/before/repro.txt) · [after/repro.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/350/evidence/after/repro.txt) · [repro.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/350/evidence/repro.sh)

## 변경 파일

- `tools/shared/issue-ontology.mjs`: 사실별 원인·다음 행동 표와 메시지 변환
- `tools/shared/issue-common.mjs`: `resolveWorktreePath` 가 빈 slug 에 `<n>-` 를 만들지 않음
- `skills/issue-start/scripts/issue-start.mjs`: `planWorktree` 의 slug 대체·브랜치 검사, `cmdWorktree` 의 선행 차단·생성 방식 표시·dry-run 기준 확인, `--allow-pending-predecessors`
- `skills/issue-start/references/worktree.md`: 규칙·옵션 문서
- 테스트: `issue-start-worktree.test.mjs`(#350 케이스 15개), `ontology.test.mjs`, `issue-start-dryrun.test.mjs`(실제 gh 를 부르지 않게 격리), `issue-observe.test.mjs`·`issue-start-base.test.mjs`(선행이 열린 #12 픽스처에 병행 착수 옵션, issue.json 없이 만들던 #130 에 선행 없는 본문)
- 공통 모듈 사본 8개와 capability 번들 3개는 빌드 산출물

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 924건 pass 913 / fail 0 / skip 11. 중간 실행 한 번에서 `issue-lock.test.mjs` 의 lock 대기 시간 테스트(#301)가 1건 실패했습니다. 이번 변경과 무관한 타이밍 테스트이고, 단독 3회와 전체 재실행에서 모두 통과했습니다. [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/350/evidence/after/tests.txt)
- `sh scripts/check-shared.sh` 17 원본·64 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 사본 3개 일치.
- 코드 리뷰(issue-review, 매번 새 서브에이전트) 5회. 1회차 medium 1(원격 브랜치 재사용 dry-run 이 기준을 확인하지 않음)은 b4b6d34 에서 고쳤고, 2회차는 지적 0건입니다. 3회차 low 2 중 검사 순서 문제는 73680dc 에서 풀렸습니다. 4회차 medium 1(기록 없는 `--recover`·`--dismiss` 가 선행 우회가 됨)과 low 1(실제 기록 경로 테스트 없음)은 4221d24 에서 고쳤습니다. 5회차(대상 4221d24)는 critical·high·medium 0, low 1 입니다.
- 선행 PR #360(#205)이 같은 파일의 `reconcileWorktree`·메타데이터 복사 구간을 고칩니다. 이 작업은 그 구간을 건드리지 않았습니다.
- "수정 뒤 독립 QA(fe-qa) 재검증" 완료 기준은 오케스트레이터의 QA cycle 2 에서 확인합니다.

## 남은 이슈

- 1회차 리뷰 low: `chore/2026/13-foo` 처럼 이슈 번호 앞에 다른 숫자 구간이 있는 브랜치는 #2026 의 브랜치로 보고 거부합니다. issue-end·issue-merge 도 같은 규칙으로 #2026 에 연결하므로 미리 막는 쪽을 택했습니다.
- 3회차 리뷰 low: 선행 이슈 조회 실패나 선행이 PR 번호인 경우에도 안내 문구가 일반적입니다("fetch 로 먼저 수집", "선행 이슈를 닫거나"). 멈추는 판정 자체는 맞습니다.
- 4회차 리뷰 관찰: 실제 실행이 선행 차단이나 `--branch main` 거부로 멈추기 전에, 판별한 기준 브랜치를 저장소 설정에 기록할 수 있습니다. 같은 값이라 다음 실행에서도 그대로 쓰입니다.
- 5회차 리뷰 low: 실제 기록이 있을 때의 재진입은 `--recover` 실행으로만 테스트합니다. `--dismiss <실제 operationId>` 와 `--recover --dry-run` 은 테스트가 없습니다. 코드상 같은 조건을 탑니다.
