## 작업 요약 (3차 갱신)

이 코멘트는 앞선 리포트 두 개를 대체합니다. 오케스트레이터가 이어서 요청한 항목을 반영했습니다.

- 워크트리별 PR·이슈 조회 실패를 inventory 가 "없음"으로 접지 않고 `prError`·`issueError` 로 남깁니다.
- `gitHost.prLookup` 이 "PR 없음"과 "조회 실패"를 구분합니다.
- `issueView` 가 응답 모양을 검사합니다.
- `issue-version.mjs` 의 gh 직접 호출도 공용 실행기(timeout·불확실 안내)를 씁니다.

이 이슈 전체로 보면 결과는 다음과 같습니다.
- gh 가 응답하지 않아도 명령이 정한 시간 안에 원인을 밝히고 끝납니다.
- Jira·Confluence·GitHub 미디어 curl 의 인증 값은 `ps` 로 보이는 argv 대신 stdin 설정(`curl -K -`)으로 넘어갑니다.
- labels 는 gh 실패를 `LABELS_FAILED=1`·exit 2 로 알립니다.
- `null`·`{}`·필드 누락 JSON 은 스택 대신 구조화 오류로 끝납니다.
- 조회 실패는 어디서도 "없음"으로 보고하지 않습니다.
- gh 쓰기가 시간 초과되면 "결과 불확실"로 알리고 자동으로 다시 보내지 않습니다.

브랜치는 `fix/353-gh-curl-timeout-auth-argv` 이고, 구현 커밋은 `766b09a` `02c31d8` `e42758c` `d5223c2` `53d8446` `5aeb044` `b293560` `6939b69` `9e06d7c` 입니다.
before 는 `b656903`(main) 클론에서, after 는 `9e06d7c` 워크트리에서 QA cycle 1 스크립트를 그대로 돌렸습니다.

## 변경 내용

- **공용 실행기 `tools/shared/issue-exec.mjs`**
  - `run()`·`isGhWrite`·`GH_TIMEOUT_MS` 를 이 모듈로 옮겼습니다. issue-common 이 그대로 다시 내보내므로 기존 import 는 바뀌지 않습니다. issue-common 을 싣지 않는 issue-version 에도 이 모듈만 복사됩니다.
  - gh 호출에는 기본 60초 상한이 걸립니다(`SAMSARA_GH_TIMEOUT_MS` 로 조정).
  - 읽기가 시간 초과되면 `TIMEOUT: …` 를 냅니다.
  - 쓰기가 시간 초과되면 `TIMEOUT_UNCERTAIN: … 서버에서 이미 처리됐을 수 있어 결과가 불확실합니다. 자동으로 다시 시도하지 않았습니다. 다시 실행하기 전에 실제 상태를 먼저 확인하세요.` 를 냅니다. 쓰기는 issue·pr·label·release 의 변경 명령, attach upload, 상태를 바꾸는 `gh api` 입니다.
  - 명령이 설치돼 있지 않으면 `missing` 을 표시합니다.
- **인증 원인 구분**
  - gh 는 연결이 안 돼도 "token is invalid" 라고 말합니다(실제 gh 2.102.0 으로 확인). 그래서 `gh auth status` 가 실패하면 `gh api rate_limit` 을 한 번 더 부릅니다.
  - 그 결과로 원인을 `AUTH_FAILED`·`QUERY_FAILED`·`TIMEOUT`·`NOT_INSTALLED` 로 가릅니다.
  - Jira 는 curl exit 28 이면 `TIMEOUT`, 401·403 이면 `AUTH_FAILED`, 그 밖은 `QUERY_FAILED` 로 봅니다.
- **inventory**
  - `trackerAuth`·`ghAuth`·exit 0 계약은 그대로 두었습니다.
  - `trackerError`·`ghError` 와 stderr 안내를 더했습니다.
  - 워크트리별로 `issueError`(`NOT_FOUND`·`NOT_ISSUE`·`TIMEOUT`·`QUERY_FAILED`)와 `prError`(`TIMEOUT`·`QUERY_FAILED`)를 남깁니다. `prError` 가 null 일 때만 `pr:null` 이 "PR 없음"을 뜻합니다.
  - 이 필드들은 `references/inventory.md` 에 적었습니다. `issue-merge.mjs` 변경은 inventory 블록과 merge 의 불확실 분류 몇 줄로 한정했습니다.
- **gitHost·tracker 응답 검사**
  - `prLookup(branch)` 은 `{ pr, error }` 를 돌려줍니다. `prForBranch` 는 기존 계약(`PR | null`)을 유지하는 얇은 래퍼라서 다른 스킬의 호출부는 바뀌지 않습니다.
  - `normalize` 는 번호·라벨 이름을, `issueView` 는 상태를, `issueLookup` 은 본문까지 검사합니다. `issueList` 는 항목 하나라도 모양이 틀리면 조회 실패로 봅니다.
  - candidates 는 목록과 `files[].path`·`labels[].name` 을 검사합니다.
  - `prDetails` 는 `null` 응답을 처리하고, attribution-cleanup 은 객체가 아닌 줄을 거부합니다.
- **쓰기 결과 불확실**
  - issue create 에는 같은 제목의 열린 이슈를 자동으로 찾는 방어가 없습니다(사람이 쓰는 `--duplicate-review-file` 만 있음). 그래서 시간 초과 때 `CREATE_UNCERTAIN=1` 과 "먼저 확인하세요: issue-create.mjs search "<제목>"" 을 띄웁니다. `create-and-handoff.md` 도 재시도하지 말라고 고쳤습니다.
  - `pr merge` 는 cause `uncertain`, Journal `MERGE_UNCERTAIN` 으로 남깁니다.
  - issue-version 의 `pr create` 는 `PR_CREATE_UNCERTAIN=1` 을 냅니다.
  - issue-version 의 `release create` 는 `RELEASE_UNCERTAIN=1` 을 내고 태그를 되돌리지 않습니다. 이전에는 실패로 보고 원격 태그를 지웠기 때문에, 서버에 릴리즈가 이미 생겼다면 그 릴리즈를 깨뜨릴 수 있었습니다.
  - 저장소 안에 gh 쓰기를 자동으로 재시도하는 경로는 없습니다.
- **curl 인증.** `issue-media.mjs` 의 `curlConfig` 로 tracker·docs·media 의 Authorization·`user`·요청 본문을 stdin 설정으로 넘깁니다. 실제 curl 8.5.0 과 로컬 서버로 전달 내용을 확인했습니다.
- **테스트**
  - `scripts/external-calls.test.mjs` 10개를 추가했습니다.
  - `issue-merge-guard.test.mjs`·`issue-version.test.mjs` 에 `#353` 테스트를 각각 1개 추가했습니다.
  - 공용 모듈 개수 테스트를 18·69 로 갱신했습니다.

선행 [#349](https://github.com/Mineru98/samsara/issues/349)(PR #361)가 고치는 `evidenceKey`·`setTrackerStatus`·`cmdUnblocked` 는 건드리지 않았습니다. `cmdMerge` 안의 Journal errorCode 한 줄과 inventory 블록은 #354·#355 와 겹칠 수 있습니다. 나중에 merge 되는 쪽이 rebase 하면 됩니다.

## 완료 기준 대조

| 완료 기준 | before | after | 증거 |
| --- | --- | --- | --- |
| ① hang 에서 labels·fetch·candidates·inventory·deps 가 정한 시간 안에 구조화 오류(s12) | 4개 모두 200초 상한에서 강제 종료(rc=124) | labels rc=2 60초 `LABELS_FAILED=1`, fetch rc=4 60초 `TIMEOUT: gh auth status`, candidates rc=2 60초 `GH_QUERY_FAILED … TIMEOUT`, inventory 121초 `trackerError:"TIMEOUT"`·`ghError:"TIMEOUT"` + 안내. 매트릭스(timeout 5초)에서 deps rc=2 10초. 실제 gh 연결 거부는 `QUERY_FAILED`. 워크트리별 PR·이슈 조회 실패는 `prError`·`issueError` | [before s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s12-gh-hang.txt) · [after s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s12-gh-hang.txt) · [inventory 원인 구분](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/inventory-error.txt) · [실제 gh 오프라인](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/inventory-real-gh-offline.txt) · [회귀 테스트 출력](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/regression-tests.txt) |
| ② Jira·Confluence·미디어 요청 중 `ps -eo args` 에 Authorization 값 없음(sec-15) | Jira 6줄, Confluence 19줄, 미디어 13줄이 노출됨 | 셋 다 0줄. curl 6회 모두 인증이 stdin 설정으로 전달됨 | [before sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/sec-15b-token-argv.txt) · [after sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15b-token-argv.txt) · [after sec-15](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15-token-argv.txt) |
| ③ gh 실패 시 labels 가 실패 표식과 0 아닌 exit(s11 noauth·http500·empty) | `LABELS=` exit 0 | `LABELS_FAILED=1` exit 2. nullobj·emptyobj·hang·이름 없는 원소도 같음 | [before s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s11-gh-matrix.txt) · [after s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s11-gh-matrix.txt) |
| ④ `null`·`{}`·필드 누락 JSON 에서 스택 없이 구조화 오류, `pr merge` 0회(s11 nullobj·emptyobj, s13 E4) | s11 의 스택 행 5개(nullobj candidates, emptyobj search·labels·candidates·unblocked), doctor `INTERNAL_ERROR`, E4 `pr view=null` merge 스택 | s11 의 스택 행 0개, E4 null 은 `PR head branch가 비어 있어 merge하지 않습니다.`, merge 6경우 모두 mergeCalls 0 | [before s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s13-e4.txt) · [after s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s13-e4.txt) |
| ⑤ 전체 회귀 실패 0, check-shared·bundle --check 통과 | - | tests 920 / pass 909 / fail 0 / skipped 11. check-shared 18개 원본·69개 사본 일치, bundle 3개 사본 일치 | 아래 검증 |
| ⑥ 독립 QA(fe-qa) 재검증 | - | 오케스트레이터가 QA cycle 2 에서 확인합니다 | - |

after 의 s11 은 20초 상한 안에서 timeout 동작을 보려고 `SAMSARA_GH_TIMEOUT_MS=5000` 으로 돌렸습니다. s12 는 기본값 60초로 돌렸습니다. 재현 스크립트는 [repro/](https://github.com/Mineru98/samsara/tree/main/.issue/353/evidence/repro) 에 있습니다. sec-15b 는 sec-15 를 Confluence·미디어까지 넓힌 것입니다.

## 검증

- `TMPDIR=~/.cache/w353/tmp-full node --test $(git ls-files '*.test.mjs') scripts/external-calls.test.mjs` 를 `9e06d7c` 에서 돌린 결과는 tests 920 / pass 909 / fail 0 / skipped 11 입니다.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 는 둘 다 통과했습니다.
- 코드 리뷰(issue-review)는 라운드마다 새 서브에이전트가 했습니다. 지적은 아래 커밋에 반영했습니다.
  - `{}` 응답이 deps 선행 판정을 ready 로 통과시킴: `02c31d8`
  - 필드 누락: `e42758c`
  - 실제 gh 의 연결 실패를 인증 없음으로 판정: `53d8446`
  - gh 미설치를 조회 실패로 판정: `5aeb044`
  - merge 시간 초과를 확정 실패로 기록: `b293560`
  - 재시도를 권하는 문서: `6939b69`
- 최종 리뷰(`9e06d7c`)는 critical 0, high 0, medium 0, low 4 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/review.json)). 같은 리뷰에서 issueView·issueList 를 엄격하게 바꾼 것이 fetch 선행 판정, issue-end context, close·verify, deps 에 주는 회귀가 없다는 것도 확인했습니다.

## 남은 이슈

- (low) `pr merge` 시간 초과 뒤 PR 이 아직 OPEN 으로 보이면, Journal 상태는 `failed`(errorCode `MERGE_UNCERTAIN`)이고 `recoveryAction` 이 없습니다. 재실행하면 PR 상태를 다시 읽고 재조정하므로 중복 merge 는 없습니다.
- (low) `prDetails` 는 `null`·`{}` 응답을 headRefName 검사에서 먼저 `fail()` 로 끝냅니다. 그래서 `allowUnavailable` 경로에서도 보류로 가지 않습니다. merge 는 어느 경우든 멈추고(`pr merge` 0회), close 는 E4 에서 `PR_STATE_UNAVAILABLE` 보류로 끝났습니다.
- (low) 요청 본문이 curl 설정 한 줄로 넘어가서, 약 10MB 를 넘는 본문은 curl 이 거부합니다. Jira·Confluence 리포트 본문은 이 크기에 닿지 않습니다.
- (low) issue-end context 는 기존 `prForBranch` 를 써서 PR 조회 실패를 `openPr: null` 로 냅니다. `gh pr create` 가 중복을 거부하므로 피해는 작습니다. issue-end.mjs 는 다른 QA 수정 이슈들이 고치는 파일이라, `prLookup` 으로 옮기는 일은 후속으로 남깁니다.
- 가짜 gh(`bash` + `sleep 300`)를 쓰면 timeout 때 부모 bash 만 종료되고 `sleep` 은 스스로 끝날 때까지 남습니다. 실제 gh 는 단일 프로세스라 이 문제가 없습니다.
