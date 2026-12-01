## 작업 요약

gh 가 응답하지 않아도 명령이 정한 시간 안에 원인을 밝히고 끝나게 했습니다. 오케스트레이터와 herdr 탭이 더는 멈추지 않습니다.
Jira·Confluence·GitHub 미디어 curl 의 인증 값은 이제 `ps` 로 보이는 argv 대신 stdin 설정(`curl -K -`)으로 넘어갑니다.
`issue-create labels` 는 gh 실패를 `LABELS_FAILED=1` 과 exit 2 로 알립니다. 그래서 "라벨 없음"과 구분됩니다. gh 가 `null`·`{}`·필드 누락 JSON 을 주면 스택 대신 구조화 오류로 끝납니다.

- 브랜치 `fix/353-gh-curl-timeout-auth-argv`, 커밋 `766b09a` `02c31d8` `e42758c`
- before 는 `b656903`(main) 클론, after 는 `e42758c` 워크트리에서 QA cycle 1 스크립트를 그대로 돌렸습니다.

## 변경 내용

- `tools/shared/issue-common.mjs` `run()` 이 gh 호출에 기본 60초 timeout 을 겁니다. `SAMSARA_GH_TIMEOUT_MS` 로 바꿀 수 있습니다. 시간을 넘기면 code 124 와 `TIMEOUT: gh <명령> 가 N초 안에 응답하지 않았습니다.` 를 돌려줍니다. gh 호출은 모두 이 함수를 지납니다. attribution-cleanup 도 이 함수로 옮겼고, `--paginate` 조회만 10분 상한을 씁니다.
- `issue-media.mjs` 에 `curlConfig` 를 두었습니다. tracker `curlJson`, docs `requestJson`·`uploadAttachment`, media `curlToFile`·`curlJson` 이 이 함수로 Authorization·`user` 를 넘기고, 요청 본문도 같은 stdin 설정으로 넘깁니다. 실제 curl 8.5.0 과 로컬 서버로 확인했습니다. 헤더·Basic 계정·본문(따옴표·백슬래시·개행·한글)이 그대로 전달됐습니다.
- labels 는 실패하면 `LABELS_FAILED=1` 과 exit 2 를 냅니다. label-audit.md 에 이 출력의 뜻을 적었습니다.
- gh 응답을 경계에서 검사합니다.
  - tracker 의 `issueList`·`labelList` 는 배열만 받습니다.
  - `issueLookup` 은 번호·상태·본문이 없는 응답을 조회 실패로 봅니다. 이전에는 deps 가 `{}` 응답에서 선행 이슈를 ready 로 통과시켰습니다.
  - candidates 는 목록 모양, `files[].path`, `labels[].name` 을 검사합니다.
  - `prDetails` 는 `null` 응답을 처리합니다.
  - attribution-cleanup 은 객체가 아닌 줄을 거부합니다.
- 회귀 테스트 `scripts/external-calls.test.mjs` 를 추가했습니다. 가짜 gh 와 가짜 curl 로 labels·candidates·deps·fetch 와 curl argv 를 확인합니다. 수정 전 코드에 돌리면 전부 실패하는 것을 확인했습니다.

선행 [#349](https://github.com/Mineru98/samsara/issues/349)(PR #361, 아직 main 에 없음)가 같은 파일의 `evidenceKey`·`setTrackerStatus`·`cmdMerge`·`cmdUnblocked` 를 고칩니다. 이 함수들은 건드리지 않았습니다.

## 완료 기준 대조

| 완료 기준 | before | after | 증거 |
| --- | --- | --- | --- |
| hang 에서 labels·fetch·candidates·inventory·deps 가 정한 시간 안에 끝남(s12) | 4개 모두 200초 상한에서 강제 종료(rc=124) | labels rc=2 61초, fetch rc=4 60초, candidates rc=2 60초, inventory rc=0 120초. 매트릭스(timeout 5초)에서 deps rc=2 10초 | [before s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s12-gh-hang.txt) · [after s12](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s12-gh-hang.txt) |
| Jira·Confluence·미디어 요청 중 `ps -eo args` 에 Authorization 값 없음(sec-15) | Jira 6줄, Confluence 19줄, 미디어 13줄이 노출됨 | 셋 다 0줄. curl 6회 모두 인증이 stdin 설정으로 전달됨 | [before sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/sec-15b-token-argv.txt) · [after sec-15b](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15b-token-argv.txt) · [after sec-15](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/sec-15-token-argv.txt) |
| gh 실패 시 labels 가 실패 표식과 0 아닌 exit(s11 noauth·http500·empty) | `LABELS=` exit 0 | `LABELS_FAILED=1` exit 2. nullobj·emptyobj·hang 도 같음 | [before s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s11-gh-matrix.txt) · [after s11](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s11-gh-matrix.txt) |
| `null`·`{}`·필드 누락 JSON 에서 스택 없이 구조화 오류, `pr merge` 0회(s11 nullobj·emptyobj, s13 E4) | s11 의 스택 행 5개(nullobj candidates, emptyobj search·labels·candidates·unblocked), doctor `INTERNAL_ERROR`, E4 `pr view=null` merge 스택 | s11 의 스택 행 0개, E4 null 은 `PR head branch가 비어 있어 merge하지 않습니다.`, 모든 경우 mergeCalls 0 | [before s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/before/s13-e4.txt) · [after s13 E4](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/after/s13-e4.txt) |
| 전체 회귀 실패 0, check-shared·bundle --check 통과 | - | tests 913 / pass 902 / fail 0 / skipped 11. check-shared 64개 사본 일치, bundle 3개 사본 일치 | 아래 검증 |
| 독립 QA(fe-qa) 재검증 | - | 오케스트레이터가 QA cycle 2 에서 확인합니다 | - |

after 의 s11 은 20초 상한 안에서 timeout 동작을 보려고 `SAMSARA_GH_TIMEOUT_MS=5000` 으로 돌렸습니다. s12 는 기본값 60초로 돌렸습니다. 재현 스크립트는 [repro/](https://github.com/Mineru98/samsara/tree/main/.issue/353/evidence/repro) 에 있습니다. sec-15b 는 sec-15 를 Confluence·미디어까지 넓힌 것입니다.

## 검증

- `TMPDIR=~/.cache/w353/tmp-full node --test $(git ls-files '*.test.mjs')` 의 결과는 tests 913 / pass 902 / fail 0 / skipped 11 이었습니다.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 는 둘 다 통과했습니다.
- 코드 리뷰(issue-review)는 별도 서브에이전트가 세 차례 했습니다.
  - 1차에서 `{}` 응답이 deps 선행 판정을 ready 로 통과시키는 결함이 나왔고, `02c31d8` 에서 고쳤습니다.
  - 2차에서 본문·`files[].path`·`labels[].name` 누락 결함이 나왔고, `e42758c` 에서 고쳤습니다.
  - 최종 결과는 critical 0, high 0, medium 1, low 4 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/353/evidence/review.json)).

## 남은 이슈

- (medium) gh 기본 timeout 이 쓰기 호출(`issue create`·`attach upload`·`api PATCH`)에도 걸립니다. 서버가 요청을 처리했는데 응답만 늦으면, CLI 는 실패를 보고하고 재실행 때 이슈가 중복으로 생길 수 있습니다. `pr merge` 는 기존 관측·재조정 경로가 있어 안전합니다. 쓰기를 timeout 에서 빼면 hang 결함이 다시 생기므로 이번에는 바꾸지 않았습니다.
- (low) inventory 는 gh 응답 없음을 기존 계약대로 `trackerAuth:false`·`ghAuth:false`·exit 0 으로 알립니다. 시간 안에 끝나지만 "로그인 안 됨"과 "응답 없음"이 구분되지 않습니다. QA before 의 noauth 행과 같은 모양입니다. 완료 기준의 "구조화 오류"로 볼지는 QA cycle 2 판단에 맡깁니다.
- (low) 요청 본문이 curl 설정 한 줄로 넘어가서 curl 의 줄 길이 상한(약 10MB)을 넘는 본문은 실패합니다. Jira·Confluence 리포트 본문은 이 크기에 닿지 않습니다.
- (low) `labelList` 는 원소 모양을 보지 않습니다. `[{"description":"x"}]`·`[null]` 같은 비현실적인 응답은 처리하지 못합니다.
- (low) fetch 의 `issue view` 이상 JSON 경로와 inventory 는 새 테스트에 없습니다. 이 경로는 QA 매트릭스(s11)로만 확인했습니다.
- 가짜 gh(`bash` + `sleep 300`)를 쓰면 timeout 때 부모 bash 만 종료되고 `sleep` 은 스스로 끝날 때까지 남습니다. 실제 gh 는 단일 프로세스라 이 문제가 없습니다.
