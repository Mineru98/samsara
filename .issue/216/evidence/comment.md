## 작업 요약

`issue-merge merge` 가 GitHub 원격 상태를 merge 직전과 직후에 실제로 확인하게 했습니다. 확인하지 못한 merge 는 완료로 넘기지 않습니다.
#206 에서 넘겨받은 결함도 고쳤습니다. 지금까지는 `gh pr merge` 가 성공하면, PR 이 MERGED 로 보이지 않아도 `merged:true`(mergeObserved:false)·exit 0 으로 끝났습니다. 이제는 merge commit 이 조회될 때만 완료입니다.
새 merge 엔진은 없습니다. 기존 `merge`·`close` 경로와 승인 레코드(#206), Journal(#203), scheduler(#215) 위에서 재검증과 관측만 보강했습니다.

## 변경 전후 (재현)

같은 재현 스크립트(`.issue/216/evidence/repro-216.mjs`)를 임시 저장소, 로컬 bare remote, 상태 파일을 쓰는 가짜 gh 로 돌렸습니다. 가짜 gh 의 `pr merge` 는 bare 원격에 실제 merge 커밋을 올리고, GitHub 문서의 자동 종료 규칙대로 이슈를 닫습니다. 운영 저장소에는 쓰지 않았습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| T60 gh 성공, PR 은 MERGED 로 안 보임 | exit 0, `merged: true`, `mergeObserved: false` | **exit 1** `merged: false`, `recoveryRequired: true`, Journal `recovery-required` |
| T55 merge API 성공 직후 SIGKILL, 재실행 | gh merge 재호출 → `cause: state`, exit 1 | **gh 호출 0회**, `reconciled: true`, merge commit 기록, exit 0 |
| T61 squash·merge, PR 제목 `closes #7` | merge, 이슈 **CLOSED** | `AUTO_CLOSE_TRIGGER_REMAINS` (title), 이슈 OPEN |
| T61 세 방식, 커밋 메시지 `Fixes #7` | merge, 이슈 **CLOSED** | `AUTO_CLOSE_TRIGGER_REMAINS` (commits), 이슈 OPEN |
| T61 Development 수동 연결 | merge, 이슈 **CLOSED** | `AUTO_CLOSE_TRIGGER_REMAINS` (linked), 이슈 OPEN |
| 원격 base 가 앞섬(충돌 없음) | 승인 때 base 기준 판정 그대로 merge | 원격 base 로 다시 합쳐 보고 merge, `verifiedBase` = `baseAtMerge`, `baseRaced: false` |
| 원격 base 가 이 PR 과 충돌 | 로컬 재검증 없이 gh 호출(가짜 gh 는 충돌을 거부하지 않음) | **gh 호출 전** `PREFLIGHT_NOT_CLEAN` |
| merge queue 저장소 | `merged: true` 로 끝남 | `MERGE_QUEUED` 보류, queue 가 끝난 뒤 재실행이 완료 확인 |
| 보호 설정 조회 | 없음 | `governance` 4항목, 실패는 `unknown` |

원본은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/after/repro.txt) 입니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| T60 merge commit 조회·기록, 미조회면 완료 아님 | merge 뒤 PR 을 다시 조회해 `MERGED` 이고 40자 merge commit 이 있을 때만 `completed`. Journal `headAfter`·`observedState.mergeCommit` 에 기록. MERGED 인데 merge commit 이 없거나 조회 실패면 `MERGE_NOT_OBSERVED`(exit 1). `close` 도 merge commit 이 조회될 때만 닫음 |
| T61 세 방식에서 통합 검증 전 자동 종료 없음 | 방식별 출처 표(squash·merge 는 제목·본문·커밋, rebase 는 본문·커밋)와 `closingIssuesReferences`(수동 연결)를 gh 호출 전에 검사. queue 가 없다고 확인되지 않으면 방식과 무관하게 모두 검사. `Closes: #N`·`owner/repo#N`·이슈 URL 형식 포함. 테스트는 5종 출처 × 3방식 15조합 |
| T55 API 성공 직후 프로세스 종료, 재실행 인식 | 재실행이 lock 회수 뒤 PR `MERGED`·같은 head 를 보고 merge 를 다시 부르지 않음. 죽은 프로세스의 `running` 기록도 확인된 merge 로 `completed` 처리. 로컬 reset 없음 |
| merge queue·branch protection 조회, 실패는 unknown | `branchProtection`·`rulesets`·`requiredUpToDate`·`mergeQueue`, 각각 `enabled`/`none`/`unknown`. 운영 저장소 main 을 읽기 전용으로 조회한 결과 네 항목 모두 `none`([after/governance-live.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/after/governance-live.txt)). 설정은 바꾸지 않음 |
| 로컬·서버 강제 범위 문서 구분 | `references/verify-and-close.md` 1절 "로컬 강제 범위와 서버 측 강제 범위" 표, `docs/architecture/0.4.0/11-adr.md` 강제 범위 표와 ADR-014 |
| 13 Phase 2 "승인 뒤 base 가 바뀌면 held" | 최신 base 를 읽지 못하면 `STALE_BASE`, 최신 base 와 충돌하면 `PREFLIGHT_NOT_CLEAN`, base 브랜치가 바뀌면 `STALE_BASE_BRANCH`. 충돌 없는 base 이동은 #213 계약대로 다시 묻지 않고 새 base 로 검증해 진행 |
| 13 Phase 2 "squash 메시지에 `Closes #N` 이 없다" | squash 메시지의 출처(제목·본문·커밋)에 문구가 있으면 merge 전에 멈추므로 squash 메시지에 들어갈 수 없음 |

## 설계 결정

- 최신 base 는 `git ls-remote origin refs/heads/<승인한 base>` 로 읽습니다. 열린 PR 의 `baseRefOid` 는 base 끝을 따라가지 않습니다. 이 저장소의 열린 PR 들도 origin/main 과 다른 값을 갖고 있었습니다. 원격을 읽지 못하면 `STALE_BASE` 로 멈춥니다(T59).
- head SHA 고정(`--match-head-commit`)은 원자적이지만 base 는 그렇지 않습니다. 실행 직전 검증부터 서버 merge 까지 남는 틈은 merge 뒤 `baseAtMerge` 로 확인하고, 그 사이 다른 merge 가 들어오면 `baseRaced: true` 로 보고합니다. squash·merge 는 첫 부모, rebase 는 옮긴 커밋 수만큼 거슬러 올라가 찾습니다.
- **HOLD 범위.** 서버 측 보호가 없다는 사실만으로는 멈추지 않습니다. 최신 base 를 검증하지 못했거나 충돌할 때 멈춥니다. 남는 틈은 `baseRaced` 와 통합 검증, close 순서가 잡습니다. 이 틈도 받아들일 수 없는 저장소는 required up-to-date 나 merge queue 를 켜야 한다고 문서에 적었습니다. 이 저장소는 네 항목이 모두 `none` 이고, 지금까지의 흐름(통합 검증 뒤 close)은 그대로입니다.
- merge queue 가 켜진 저장소에서는 `gh pr merge` 가 PR 을 queue 에 넣는 데서 멈춥니다(ADR-014). gh 는 터미널이 아니면 queue 안내를 찍지 않습니다. 그래서 gh 가 성공했고 PR 이 열려 있을 때 GraphQL `isInMergeQueue` 로 확인합니다. Journal 은 `recovery-required`(`MERGE_QUEUED`)로 남고, queue 가 끝난 뒤 같은 명령의 재실행이 `completed` 로 닫습니다. 이 저장소에는 queue 가 없어 이 경로는 가짜 gh 로만 검증했습니다.
- merge 뒤 이슈 상태도 확인합니다. 닫혀 있으면 `issueAutoClosed: true` 와 기존 복구 절차(verify-and-close 5절 "이미 자동으로 닫혀 있다면")를 안내합니다. 조회하지 못하면 `null` 입니다.
- CI 조회 실패와 check 0개를 구분하는 일은 #206·#186 이 맡았으므로 여기서 다시 구현하지 않았습니다.

## 변경 파일

- `tools/shared/issue-tracker.mjs`: `gitHost.mergeGovernance`, `gitHost.prInMergeQueue`. 사본 4개는 `scripts/build-shared-modules.mjs` 로 생성
- `skills/issue-merge/scripts/issue-merge.mjs`: merge 재검증(원격 base·PR 상태·재실행), 방식별 자동 종료 검사, merge 관측(`observeMerge`), merge 뒤 사실(`mergeFacts`), 이전 Journal 정리, `close` 의 merge commit 조건
- `skills/issue-merge/scripts/issue-merge-guard.mjs`: `PR_NOT_OPEN`·`MERGE_QUEUED` 안내, `AUTO_CLOSE_TRIGGER_REMAINS` 안내 갱신
- `skills/issue-merge/scripts/issue-merge-phase.mjs`: 닫기 문구 정규식(콜론·저장소·URL 형식)
- `skills/issue-merge/scripts/issue-merge-remote.test.mjs`: 신규 16건
- `issue-merge-head.test.mjs`·`issue-merge-args.test.mjs`·`issue-merge-guard.test.mjs`: 가짜 gh 가 merge 뒤 MERGED 를 보고하게, bare origin·`closingIssuesReferences` 추가. 이전 가짜는 merge 를 한 번도 MERGED 로 보고하지 않아, 고친 결함(미관측 성공)을 전제로 통과하고 있었습니다
- `skills/issue-merge/references/verify-and-close.md`, `skills/issue-merge/SKILL.md`, `docs/architecture/0.4.0/11-adr.md`(ADR-014 accepted, 강제 범위 표)
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 빌드 재생성

## 검증

- 전체 테스트 652건 중 645건 통과, 실패 0건. skipped 7건은 기존 환경 조건 테스트(Linux 전용 lock, Python 분류기, 실제 worktrunk, gh_env.py)입니다. 착수 전 기준선은 issue-merge·shared·scripts 범위 308건 전부 통과였습니다. [after/full-suite.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/after/full-suite.txt), [after/remote-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/after/remote-tests.txt), [before/baseline-suite.txt](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/before/baseline-suite.txt)
- `scripts/check-shared.sh` 56개 사본 일치, `build-phase-capability-bundle.mjs --check` 일치
- 구현과 분리된 코드 리뷰를 4회 돌렸습니다. 1차 high 1·medium 4·low 4, 2차 medium 1·low 2, 3차 low 1 을 모두 이 이슈에서 고치고 회귀 테스트를 붙였습니다. 고친 것은 열린 PR 의 낡은 `baseRefOid` 로 연속 merge 가 막히던 문제, 비 TTY queue 판정, 닫기 문구 형식, 이전 Journal 기록, 원격 미확인 시 base 재검증 생략, base 브랜치 변경 분류입니다. 최종 결과는 [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/216/evidence/review.json) 입니다.
- 화면 변경이 없어 증거는 캡처 대신 명령 출력입니다.

## 남은 이슈

- 없음
