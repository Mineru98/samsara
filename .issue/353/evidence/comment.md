## 작업 요약 (갱신)

이 코멘트는 앞선 리포트를 대체합니다. 오케스트레이터가 요청한 두 건을 반영했습니다. 첫째, inventory 가 시간 초과·조회 실패를 인증 없음과 구분합니다. 둘째, gh 쓰기가 시간 초과되면 "결과 불확실"로 알립니다.

- gh 가 응답하지 않아도 명령이 정한 시간 안에 원인을 밝히고 끝납니다. 오케스트레이터와 herdr 탭이 더는 멈추지 않습니다.
- Jira·Confluence·GitHub 미디어 curl 의 인증 값은 `ps` 로 보이는 argv 대신 stdin 설정(`curl -K -`)으로 넘어갑니다.
- `issue-create labels` 는 gh 실패를 `LABELS_FAILED=1` 과 exit 2 로 알립니다. gh 가 `null`·`{}`·필드 누락 JSON 을 주면 스택 대신 구조화 오류로 끝납니다.
- inventory 는 `trackerAuth`·`ghAuth`·exit 0 계약을 그대로 둡니다. 여기에 `trackerError`·`ghError`(`TIMEOUT`·`QUERY_FAILED`·`AUTH_FAILED`·`NOT_INSTALLED`·`CONFIG_MISSING`)와 stderr 안내를 더했습니다.
- gh 쓰기(issue create·comment·edit, label, pr create·merge, attach upload, 상태를 바꾸는 `gh api`)가 시간 초과되면 `TIMEOUT_UNCERTAIN` 으로 알립니다. 자동으로 다시 보내지 않습니다.

브랜치는 `fix/353-gh-curl-timeout-auth-argv` 이고, 구현 커밋은 `766b09a` `02c31d8` `e42758c` `d5223c2` `53d8446` `5aeb044` `b293560` `6939b69` 입니다.
before 는 `b656903`(main) 클론에서, after 는 `b293560` 워크트리에서 QA cycle 1 스크립트를 그대로 돌렸습니다. 마지막 `6939b69` 는 문서와 JSDoc 위치만 바꿨습니다(`git diff b293560 6939b69`).

## 변경 내용

- **gh timeout.** `tools/shared/issue-common.mjs` 의 `run()` 이 gh 호출에 기본 60초 상한을 겁니다(`SAMSARA_GH_TIMEOUT_MS` 로 바꿀 수 있음). 시간을 넘기면 code 124 를 돌려줍니다. 읽기는 `TIMEOUT: …` 를, 쓰기는 `isGhWrite` 로 가려 `TIMEOUT_UNCERTAIN: … 서버에서 이미 처리됐을 수 있어 결과가 불확실합니다. 자동으로 다시 시도하지 않았습니다. 다시 실행하기 전에 실제 상태를 먼저 확인하세요.` 를 냅니다. 명령이 없으면 `missing` 을 표시합니다.
- **인증 원인 구분.** gh 는 연결이 안 돼도 "token is invalid" 라고 말합니다(실제 gh 2.102.0 으로 확인). 그래서 `gh auth status` 가 실패하면 인증 없이도 답하는 `gh api rate_limit` 을 한 번 더 묻습니다. 401·로그인 안내가 확인될 때만 `AUTH_FAILED` 로 보고, 나머지는 `QUERY_FAILED`, 시간 초과는 `TIMEOUT`, gh 가 없으면 `NOT_INSTALLED` 입니다. Jira 는 curl exit 28 이면 `TIMEOUT`, 401·403 이면 `AUTH_FAILED`, 나머지는 `QUERY_FAILED` 입니다.
- **inventory.** `trackerError`·`ghError` 를 더했습니다. `TIMEOUT`·`QUERY_FAILED` 일 때 stderr 에 `! github 확인 실패(TIMEOUT): 인증 없음이 아니라 조회에 실패했습니다. 네트워크와 github 상태를 확인한 뒤 다시 실행하세요.` 를 냅니다. 이 필드는 `references/inventory.md` 에 적었습니다.
- **쓰기 결과 불확실.**
  - issue create 에는 생성 직전에 같은 제목의 열린 이슈를 자동으로 찾는 방어가 없습니다. 사람이 쓰는 `--duplicate-review-file` 검토만 있습니다. 그래서 시간 초과 때 `CREATE_UNCERTAIN=1` 과 함께 `다시 실행하기 전에 같은 제목의 열린 이슈가 이미 생겼는지 먼저 확인하세요: issue-create.mjs search "<제목>"` 를 띄웁니다. 재시도를 권하던 `create-and-handoff.md` 도 고쳤습니다.
  - `pr merge` 가 시간 초과되면 cause `uncertain`, Journal `MERGE_UNCERTAIN`, "gh pr view 로 merge 여부를 먼저 확인" 안내를 냅니다. Jira 이슈 생성도 curl 시간 초과면 `uncertain` 입니다.
  - 저장소 안에 gh 쓰기를 자동으로 재시도하는 경로는 없습니다(검색으로 확인).
- **curl 인증.** `issue-media.mjs` 의 `curlConfig` 를 통해 tracker `curlJson`, docs `requestJson`·`uploadAttachment`, media `curlToFile`·`curlJson` 이 Authorization·`user`·요청 본문을 stdin 설정으로 넘깁니다. 실제 curl 8.5.0 과 로컬 서버로 헤더·Basic 계정·본문(따옴표·백슬래시·개행·한글)이 그대로 전달되는 것을 확인했습니다.
- **gh 응답 모양 검사.** 응답을 받는 경계에서 검사합니다.
  - `issueList`·`labelList` 는 배열과 라벨 이름을 확인합니다.
  - `issueLookup` 은 번호·상태·본문을 확인합니다. 이전에는 `{}` 를 받으면 deps 가 선행 이슈를 ready 로 통과시켰습니다.
  - candidates 는 목록과 `files[].path`·`labels[].name` 을 확인합니다.
  - `prDetails` 는 `null` 응답을 처리합니다.
  - attribution-cleanup 은 객체가 아닌 줄을 거부합니다.
- **테스트.** `scripts/external-calls.test.mjs`(9개)와 `issue-merge-guard.test.mjs` 의 `#353` 1개를 추가했습니다. 수정 전 코드에 돌리면 실패하는 것을 확인했습니다.

선행 [#349](https://github.com/Mineru98/samsara/issues/349)(PR #361, 아직 main 에 없음)가 고치는 `evidenceKey`·`setTrackerStatus`·`cmdUnblocked` 는 건드리지 않았습니다. 다만 `cmdMerge` 안의 Journal errorCode 한 줄은 겹칠 수 있습니다. 나중에 merge 되는 쪽이 rebase 하면 됩니다.

## 완료 기준 대조

| 완료 기준 | before | after | 증거 |
| --- | --- | --- | --- |
| ① hang 에서 labels·fetch·candidates·inventory·deps 가 정한 시간 안에 구조화 오류(s12) | 4개 모두 200초 상한에서 강제 종료(rc=124) | labels rc=2 60초 `LABELS_FAILED=1`, fetch rc=4 60초 `TIMEOUT: gh auth status`, candidates rc=2 61초 `GH_QUERY_FAILED … TIMEOUT`, inventory 120초 `trackerError:"TIMEOUT"`·`ghError:"TIMEOUT"` + 안내(exit 0 계약 유지). 매트릭스(timeout 5초)에서 deps rc=2 10초. 실제 gh 연결 거부에서 inventory 는 `QUERY_FAILED`, 인증 실패는 `AUTH_FAILED` | [before s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s12-gh-hang.txt) · [after s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s12-gh-hang.txt) · [inventory 원인 구분](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/inventory-error.txt) · [실제 gh 오프라인](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/inventory-real-gh-offline.txt) |
| ② Jira·Confluence·미디어 요청 중 `ps -eo args` 에 Authorization 값 없음(sec-15) | Jira 6줄, Confluence 19줄, 미디어 13줄이 노출됨 | 셋 다 0줄. curl 6회 모두 인증이 stdin 설정으로 전달됨 | [before sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/sec-15b-token-argv.txt) · [after sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15b-token-argv.txt) · [after sec-15](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15-token-argv.txt) |
| ③ gh 실패 시 labels 가 실패 표식과 0 아닌 exit(s11 noauth·http500·empty) | `LABELS=` exit 0 | `LABELS_FAILED=1` exit 2. nullobj·emptyobj·hang 도 같음 | [before s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s11-gh-matrix.txt) · [after s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s11-gh-matrix.txt) |
| ④ `null`·`{}`·필드 누락 JSON 에서 스택 없이 구조화 오류, `pr merge` 0회(s11 nullobj·emptyobj, s13 E4) | s11 의 스택 행 5개(nullobj candidates, emptyobj search·labels·candidates·unblocked), doctor `INTERNAL_ERROR`, E4 `pr view=null` merge 스택 | s11 의 스택 행 0개, E4 null 은 `PR head branch가 비어 있어 merge하지 않습니다.`, 모든 경우 mergeCalls 0 | [before s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s13-e4.txt) · [after s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s13-e4.txt) |
| ⑤ 전체 회귀 실패 0, check-shared·bundle --check 통과 | - | tests 918 / pass 907 / fail 0 / skipped 11. check-shared 64개 사본 일치, bundle 3개 사본 일치 | 아래 검증 |
| ⑥ 독립 QA(fe-qa) 재검증 | - | 오케스트레이터가 QA cycle 2 에서 확인합니다 | - |

after 의 s11 은 20초 상한 안에서 timeout 동작을 보려고 `SAMSARA_GH_TIMEOUT_MS=5000` 으로 돌렸습니다. s12 는 기본값 60초로 돌렸습니다. 재현 스크립트는 [repro/](https://github.com/Mineru98/samsara/tree/main/.issue/353/evidence/repro) 에 있습니다. sec-15b 는 sec-15 를 Confluence·미디어까지 넓힌 것입니다.

## 검증

- `TMPDIR=~/.cache/w353/tmp-full node --test $(git ls-files '*.test.mjs')` 를 `6939b69` 에서 돌린 결과는 tests 918 / pass 907 / fail 0 / skipped 11 입니다.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 는 둘 다 통과했습니다.
- 코드 리뷰(issue-review)는 라운드마다 새 서브에이전트가 했습니다. 각 라운드의 지적은 아래처럼 반영했습니다.
  - `{}` 응답이 deps 선행 판정을 ready 로 통과시킴: `02c31d8`
  - 본문·`files[].path`·`labels[].name` 누락: `e42758c`
  - 실제 gh 의 연결 실패를 인증 없음으로 판정: `53d8446`
  - gh 미설치를 조회 실패로 판정: `5aeb044`
  - `pr merge` 시간 초과를 확정 실패로 기록: `b293560`
  - 재시도를 권하는 문서: `6939b69`
- 최종 결과는 [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/review.json) 에 있습니다.

## 남은 이슈

- (medium) inventory 는 인증 단계 실패만 구분합니다. 인증을 통과한 뒤 워크트리별 `pr list`·`issue view` 가 실패하면 여전히 `pr:null`·이슈 필드 없음으로 보입니다. 공용 `gitHost.prForBranch` 가 "PR 없음"과 "조회 실패"를 같은 `null` 로 돌려주기 때문입니다. 이 계약을 바꾸면 다른 스킬의 호출부까지 영향을 받아서 이번 범위에서 뺐습니다. 후속 이슈를 권합니다.
- (low) `pr merge` 시간 초과 뒤 PR 이 아직 OPEN 으로 보이면, Journal 상태는 `failed`(errorCode `MERGE_UNCERTAIN`)입니다. 재실행하면 PR 상태를 다시 읽고 재조정하므로 중복 merge 는 없습니다.
- (low) 요청 본문이 curl 설정 한 줄로 넘어가서 약 10MB 를 넘는 본문은 curl 이 거부합니다. Jira·Confluence 리포트 본문은 이 크기에 닿지 않습니다.
- (low) `issue-version.mjs` 는 gh 를 `spawnSync` 로 직접 불러 60초 상한과 불확실 안내를 받지 않습니다. 이 이슈의 영향 범위 밖이고 QA s11 의 `issue-version current` 는 gh 를 부르지 않아 hang 에도 0.0초에 끝났습니다.
- (low) `prDetails` 는 `null`·`{}` 응답을 headRefName 검사에서 먼저 `fail()` 로 끝냅니다. 그래서 `allowUnavailable` 경로에서도 조회 불가 보류로 가지 않습니다. merge 는 어느 경우든 멈추고(`pr merge` 0회), close 는 E4 에서 `PR_STATE_UNAVAILABLE` 보류로 끝났습니다.
- (low) GitHub `issueView` 는 응답 모양을 검사하지 않습니다. inventory 의 이슈 필드가 빠질 수 있습니다.
- 가짜 gh(`bash` + `sleep 300`)를 쓰면 timeout 때 부모 bash 만 종료되고 `sleep` 은 스스로 끝날 때까지 남습니다. 실제 gh 는 단일 프로세스라 이 문제가 없습니다.
