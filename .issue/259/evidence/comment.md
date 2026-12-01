> 갱신. 완료 기준 1 을 #256 과 같은 방식(원본 테스트 파일 그대로, 0.4.0 입력만 주입)으로 검증해 충족으로 정리했습니다. 이 코멘트가 앞선 리포트를 대신합니다.

## 작업 요약

0.3.11~0.3.12 계약(일괄 승인, `merge.autoProceed`, `merge.noCi`/`ciGate`, attribution 금지, `issue.createMode`)이 0.4.0 의 설정 저장·guard·승인 레코드 위에서 그대로인지 테스트로 고정했습니다. 두 계약이 만나는 규칙은 ADR 과 사용자 문서에 적었습니다.
일괄 승인의 무효화 범위는 PR 단위로 정했습니다. 한 PR 의 head 가 바뀌면 그 PR 만 다시 승인받고, 같은 승인으로 묶인 다른 PR 은 그대로 merge 됩니다.
검사 중에 실제 결함 하나를 고쳤습니다. `issue-version notes` 는 제목이 attribution 푸터뿐인 커밋을 노트에 그대로 실었습니다.

## 변경 전후

화면 변경이 없는 작업이라 캡처 대신 텍스트 증거를 남겼습니다. 파일은 모두 `.issue/259/evidence/` 아래에 있습니다.

| 완료 기준 | 전 (main `fff413d`) | 후 (`63c9f97`) |
| --- | --- | --- |
| #184~#201 테스트가 수정 없이 통과 | 기준선 `58c9350` 의 32건 중 원본 그대로 26건 통과, 6건은 0.4.0 계약 때문에 실패 | 26건 원본 그대로 통과. 6건은 원본 파일을 바이트 그대로 둔 하네스로 통과하고 assert 줄이 기준선과 바이트 동일(아래 표) |
| 일괄 승인 뒤 한 PR head 변경 시 정해진 범위로 무효화 | 테스트 없음. guard 테스트의 가짜 gh 가 PR 하나만 앎 | `#259 일괄 승인 …` 통과. 바뀐 PR 은 `STALE_HEAD`·`MERGE_APPROVAL_REQUIRED`(`other-head`), 다른 PR 은 merge |
| `noCi=true` 에서 check 0개 통과, 조회 실패 보류 | T70 은 `noCi` 미설정만 봄 | `#259 merge.noCi=true …` 통과. 승인 뒤 조회 실패도 `ci: unavailable` 로 보류 |
| check 0개에서 후보 판정과 `ciGate` 일치(R-04) | #215 가 후보 판정을 `ciGate` 로 옮김(scheduler 테스트) | guard 도 `noCi` 세 값에서 `ciGate` 를 따름(`#259 R-04 …`) |
| 설정 저장 뒤 `merge.noCi`·`merge.autoProceed`·`issue.createMode`·`git.*` 유지(T50 확장) | 테스트 없음 | `#259 T50 …` 통과. `ci --set`, gh-setup, 배치·기준 브랜치 기록, `writeIssueSettings`, `writeProjectSettings` 를 모두 거침 |
| 0.4.0 게시물·기록에 attribution 없음 | 검사 없음. `notes` 출력에 푸터가 실림 | Journal·승인 레코드·실행 출력·0.4.0 문서·`notes` 출력 검사 통과 |
| 두 계약이 만나는 규칙의 문서화 | 없음 | ADR-008(#259 결정), ADR-009 무효화 표, 02 계약 7절, 09 R-04·R-28, `verify-and-close.md`, README |

기준 1 의 6건. 하네스는 `.issue/259/evidence/lever/original-baseline-tests.mjs` 와 `preload.mjs` 입니다. 실행한 사본은 기준선 blob 과 sha256 이 같습니다. 6건의 assert 줄도 기준선과 바이트 단위로 같습니다. 결과는 `after/original-6-inject.txt` 와 `after/original-6-normalize.txt` 에 있습니다.

| 테스트 (기준선 이름) | 0.4.0 계약 | 주입한 것 | 주입만 | 정규화 포함 |
| --- | --- | --- | --- | --- |
| head: PR 본문이나 커밋 메시지의 attribution은 merge 전에 차단한다 | #216 PR 응답에 `closingIssuesReferences` 필수 | `closingIssuesReferences=[]` | pass | pass |
| head: gh 응답이 커밋 100개로 채워졌으면 전체 PR 커밋 범위를 검사한다 | #216 | 같음 | pass | pass |
| attribution-cleanup: PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트의 attribution 줄도 찾는다 | #258 리뷰를 GraphQL 로 일괄 조회 | 원본 fixture 의 PR 별 리뷰를 GraphQL 응답 모양으로 | fail(마지막 단언, 호출 경로 목록에 `pulls/2/reviews` 대신 GraphQL 호출) | pass(GraphQL 호출 1건을 그것이 대신한 REST 경로로 적음) |
| attribution-cleanup: --apply 는 종류별 수정 API 로 attribution 줄만 지운 본문을 올린다 | #258 | 같음 | pass | pass |
| phase-auto: critic PASS push proposes the unforced push without approval as a remote effect | #253 이름 변경만 | 없음 | pass | pass |
| phase-auto: dry-run auto cleanup proposes removal without approval and completes once removed | #256 자동 정리 argv 끝에 `--head <dry-run 이 판정한 HEAD>` | 없음 | fail(argv 차이가 이 두 칸뿐) | pass(그 HEAD 일 때만 두 칸을 뗌) |

승인 레코드(#206)와 리뷰 기록(#213) 주입은 필요 없었습니다. head 테스트 2건은 attribution 검사가 승인 확인보다 먼저 돌기 때문입니다. 정규화는 0.4.0 이 더한 관측값 두 가지에만 적용했습니다. 각 정규화가 한 일은 결과 파일의 `preload 가 한 일` 에 남아 있습니다.

증거 파일.

- `before/baseline-tests.txt`, `after/baseline-tests.txt`: 기준선 원본 테스트를 지금 코드에 돌린 결과. `run-baseline-tests.mjs` 로 다시 돌릴 수 있습니다.
- `after/baseline-test-bodies.json`: 기준선 대비 테스트 본문 변경 여부(`compare-baseline-tests.mjs`).
- `after/original-6-inject.txt`, `after/original-6-normalize.txt`: 6건 하네스 결과(`lever/`).
- `before/missing-tests.txt`: main 에 #259 테스트가 없던 상태.
- `after/issue-259-tests.txt`, `after/full-test.txt`, `after/build-checks.txt`: 새 테스트, 전체 테스트, 공통 모듈·번들 검사.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-guard.test.mjs`. 가짜 gh 가 PR 여러 개(`prs`, `checksByPr`)를 받게 넓히고 #259 테스트 5건을 더했습니다. 기존 상태 키만 쓰는 테스트의 동작은 그대로입니다.
- `tools/shared/issue-settings.test.mjs`. T50 확장 테스트 1건.
- `scripts/attribution.test.mjs`. 0.4.0 문서와 `notes` 출력 검사 2건.
- `skills/issue-version/scripts/issue-version.mjs`. 제목이 attribution 푸터뿐인 커밋을 노트에서 뺍니다.
- `docs/architecture/0.4.0/11-adr.md`, `02-existing-contract-inventory.md`, `09-risk-register.md`, `skills/issue-merge/references/verify-and-close.md`, `README.md`. 두 계약이 만나는 규칙.

## 검증

- 저장소의 `*.test.mjs` 전체(`git ls-files`). 806건 중 통과 796, 실패 0, 건너뜀 10(`wt`·`pwsh` 가 없는 환경에서 건너뛰는 테스트).
- `scripts/check-shared.sh` 공통 모듈 사본 63개 일치, `build-phase-capability-bundle.mjs --check` 통과.
- 새 테스트가 결함을 잡는지 확인했습니다. guard 가 checks 조회 실패를 `none` 으로 보게 바꾸면 `#259 merge.noCi=true …` 가 실패합니다(확인 뒤 되돌림).
- GitHub 쓰기는 모두 임시 저장소, 로컬 bare remote, 가짜 gh 로 검증했습니다.
- 코드 리뷰(issue-review) 2회. 1차는 medium 1건·low 5건이었고, medium 1건과 low 2건을 고쳤습니다. 2차는 critical·high·medium 0건, low 3건입니다. 그 뒤 커밋 `01099e4` 는 문서 2개만 바꿨습니다(ocr 리뷰 대상 0개). 그래서 같은 리뷰 결과를 이 커밋에 다시 기록했습니다.

## 남은 이슈

1. 기준 1 의 6건 중 2건은 0.4.0 이 더한 관측값을 되돌리는 정규화가 있어야 통과합니다. 대상은 #256 의 `--head` 결속과 #258 의 GraphQL 조회입니다. 둘 다 원본 단언 1줄이 0.3.x 의 관측 모양(argv 전체, 호출 경로 목록)을 그대로 비교하기 때문입니다. 보안 계약은 되돌리지 않았습니다.
2. R-04 테스트는 기대값을 `ciGate` 로 계산합니다. 그래서 `ciGate` 의 의미 자체가 바뀌면 잡지 못합니다. 후보 판정 쪽 고정값은 scheduler 테스트가 봅니다(리뷰 low).
3. autoProceed 테스트는 해소 push 경로만 봅니다. 이 경로는 `autoProceed` 를 읽지 않으므로 "설정이 켜져 있어도 승인 레코드가 필요하다" 는 사실만 확인합니다. cleanup 쪽은 기존 `T42` 와 cleanup 테스트가 봅니다(리뷰 low).
4. `notes` 의 "커밋 N건" 과 `NOTES_COMMITS` 는 attribution 커밋을 빼기 전 개수입니다(리뷰 low).
