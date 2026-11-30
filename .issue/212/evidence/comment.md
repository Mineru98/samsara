## 작업 요약

리뷰나 승인을 받은 뒤 rebase·amend 로 history 가 바뀌면 이제 "history rewrite" 로 감지하고, 다시 검증할 상태를 함께 알립니다.
SAMSARA 스크립트는 원격 history 를 다시 쓰지 않습니다. 작업 브랜치 push 는 원격 head 가 로컬의 조상이 아니면 멈추고, 증거 브랜치 push 는 직접 읽은 원격 SHA 를 명시한 lease 로 바꿨습니다.
스킬 밖에서 사람이 실행하는 force push 는 막을 수 없습니다. 그래서 감지와 재검증으로 대응하고, 강제는 서버 branch protection 에 맡긴다는 범위를 ADR-008 에 적었습니다.

## 변경 전후

화면이 없는 이슈라 캡처 대신 같은 재현 스크립트의 출력을 비교합니다. 재현은 임시 저장소와 bare 원격에서 합니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| 리뷰 뒤 amend 하고 `issue-review check` | exit 4, `STATUS=stale` 뿐입니다. 새 커밋이 붙은 것인지 rewrite 인지 구분하지 않습니다 | exit 4, `HISTORY=rewritten`, `REVALIDATE=review,evidence,pr-head,merge-approval,ci` |
| amend 뒤 작업 브랜치 push (phase 경로) | `git push` 가 non-fast-forward 로 거부되고 git 기본 안내("git pull 하세요")만 나옵니다 | `branch-push` 가 exit 3 `REMOTE_HISTORY_REWRITE` 로 멈춥니다. 사라질 원격 커밋, 재검증 목록, 사람이 실행할 기대 SHA lease 명령을 함께 냅니다. 원격 head 는 그대로입니다 |
| base 가 보호된 저장소에서 증거 미러 두 번 | 두 번째 미러가 `--force-with-lease`(기대 SHA 없음)로 첫 번째 증거 커밋을 지웠습니다 | 기존 `evidence/issue-<n>` 위에 커밋을 쌓습니다. push 는 `--force-with-lease=refs/heads/evidence/issue-7:<직접 읽은 SHA>` 이고, 첫 번째 증거 커밋이 그대로 남습니다 |
| merge 할 때 승인한 head 가 바뀜 | `STALE_HEAD` 만 나옵니다 | `STALE_HEAD` 에 `history`(appended / rewritten) 가 붙고, rewrite 면 `revalidate` 도 함께 나옵니다 |

원본 출력은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/212/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/212/evidence/after/repro.txt) 에 있습니다.

## 완료 기준

- [x] 리뷰 후 브랜치를 rebase·amend 하면 rewrite 로 감지되어 review 와 승인이 stale 이 된다. 근거: `issue-review.test.mjs`(amend·rebase 둘 다), `issue-merge-head.test.mjs`(승인 head rewrite 와 appended 구분)
- [x] 승인 레코드 없이 스크립트 경로로 원격 history rewrite 를 시도하면 차단된다(T31). 근거: `issue-history.test.mjs` 의 T31 과 다른 작업자 커밋 덮어쓰기 케이스에서 held 이고 원격은 변하지 않습니다. 스크립트에 남은 원격 쓰기 경로는 force 없는 push 와 명시 SHA lease(증거 브랜치, #206 cleanup)뿐입니다
- [x] 증거 브랜치 push 가 기대 원격 SHA 를 명시한 lease 로 바뀌고, 원격이 그 사이 바뀌었으면 덮어쓰지 않는다. 근거: 낡은 기대 SHA 와 "없어야 함" 기대가 모두 거부되는 lease 테스트, 두 번 미러한 뒤 첫 증거 커밋이 남는 테스트
- [x] 증거 commit 이 있는 브랜치의 정상 흐름(issue-end, issue-merge)이 변하지 않는다. 근거: 전체 테스트 585건이 통과했습니다. 증거 커밋은 작업 브랜치 뒤에 붙기만 하므로 `branch-push` 는 그대로 push 합니다. 증거만 바꾼 커밋은 리뷰를 낡게 만들지 않는다는 기존 테스트도 유지됩니다

## 변경 파일

- `tools/shared/issue-history.mjs` 를 새로 만들었습니다. 공유 원본입니다. `historyRelation`, `remoteBranchHead`(ls-remote 로 직접 조회), `leasePush`, `pushBranch`, `branch-push` CLI 가 들어 있고 사본은 빌드로 생성합니다
- `tools/shared/issue-common.mjs` 의 `mirrorEvidence` 증거 브랜치 폴백을 바꿨습니다. 기존 브랜치 위에 커밋을 쌓고 명시 SHA lease 로 push 합니다
- `skills/issue-review/scripts/issue-review.mjs` 의 `check` 가 `HISTORY=` 와 `REVALIDATE=` 를 냅니다
- `skills/issue-merge/scripts/issue-merge.mjs` 의 `STALE_HEAD` 출력에 `history` 와 `revalidate` 를 붙였습니다
- `skills/issue-start/scripts/issue-start.mjs`, `skills/issue-end/scripts/issue-end.mjs` 에 `branch-push` 하위 명령을 추가했습니다. `issue-start-phase.mjs` 의 branch-push effect 도 이 명령으로 바꿨습니다
- 스킬 문서(issue-start SKILL·evidence-capture, issue-end report-and-pr, issue-review SKILL)에서 직접 실행하던 `git push -u` 를 `branch-push` 로 바꾸고 held 처리 방법을 적었습니다
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-008 강제 범위 표에 두 행과 "History rewrite 거버넌스 (#212)" 절을 추가했습니다
- 빌드 산출물: 공유 사본 55개, capability bundle 3개. 공유 모듈 개수 단언도 15/55 로 갱신했습니다

## 검증

- 전체 `node --test` 를 돌려 585건 모두 통과했습니다. 테스트 요약은 [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/212/evidence/after/tests.txt) 에 있습니다
- `node scripts/build-shared-modules.mjs --check` 결과 15 sources, 55 copies 가 일치합니다. `node scripts/build-phase-capability-bundle.mjs --check` 결과 closure 79/79, bundle 3개가 일치합니다
- 코드 리뷰는 독립 서브에이전트로 3회 돌렸습니다. 1·2회차의 low·medium 지적 중 실제 결함은 고쳤습니다. 그 내용은 원격이 앞서 있기만 할 때 force 명령을 내지 않는 것, 명령 셸 인용, 조상 관계를 확인하지 못했을 때 force 명령을 내지 않는 것입니다. 최종 결과는 critical 0, high 0, medium 0, low 2 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/212/evidence/review.json))

## 결정 사항

- 승인된 rewrite 라도 스크립트가 force push 를 대신 실행하는 경로는 만들지 않았습니다. 이슈가 자동 rewrite 를 구현하지 않는다고 정했기 때문입니다. 필요하면 사람이 held 출력의 `remoteOnlyCommits` 를 확인하고 `forcePushCommand` 를 직접 실행합니다. 이 명령은 직접 확인한 원격 SHA 를 명시한 lease 입니다. 그 뒤 `revalidate` 의 상태를 다시 검증합니다
- 증거 브랜치 폴백은 매번 base 위에 새로 만들던 방식에서 기존 브랜치 위에 쌓는 방식으로 바뀌었습니다. 이미지 URL 은 브랜치 이름 기준이라 그대로 유효합니다

## 남은 이슈

- (low, 리뷰) `REMOTE_HISTORY_UNVERIFIED` 경로에서 force 명령이 나오지 않는다는 회귀 테스트가 없습니다. 원격 조회는 되는데 fetch 만 실패하는 상황을 테스트로 만들기 어려워 넣지 않았습니다
- (low, 리뷰) `evidence-capture.md`·`report-and-pr.md` 는 exit 3 을 주로 `REMOTE_HISTORY_REWRITE` 와 `REMOTE_AHEAD` 로 설명합니다. `REMOTE_HISTORY_UNVERIFIED` 일 때는 출력의 `hint`("확인하지 못한 상태로 push 하지 않습니다")를 따르면 됩니다
- 무효화 매트릭스(변경 유형별로 무엇을 무효화할지)는 후행 이슈 #213 의 범위입니다
