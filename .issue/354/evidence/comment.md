## 작업 요약

0.4.0 QA cycle 1(W07)에서 재현된 cleanup 판정 결함 3건을 고쳤습니다. issue-end 가 남긴 `pr-body.md` 때문에 cleanup 이 항상 막히고 context 가 미발행으로 판정하던 문제(D24), push 안 된 로컬 커밋을 auto 판정이 보지 않던 문제(D25), 로컬 브랜치를 남겨도 사유가 없고 `--recover` 의 `branchDeleted` 가 실제와 다르던 문제(D26)입니다.
같은 재현 스크립트를 손대지 않은 워크트리(before, `aad34f3`)와 최종 커밋 `d46ffbe`(after, #365 merge 뒤 main `40c6139` 위)에서 돌렸습니다.

## 재현 비교

| 결함 | 재현 절차 | 전 | 후 |
| --- | --- | --- | --- |
| D24 | PR MERGED·이슈 CLOSED, `.issue/7/evidence/pr-body.md` 만 untracked, `cleanup --dry-run` | `auto:false`, `askReasons:["미커밋 변경 있음"]` | **`auto:true`, `dirty:[]`, `workFiles:[".issue/7/evidence/pr-body.md"]`** |
| D24 | 같은 상태에서 승인 없이 `cleanup --head <sha>` | exit 3 `CLEANUP_APPROVAL_REQUIRED`, 워크트리 남음 | **exit 0, 워크트리 제거** |
| D24 | 증거를 main 에 게시한 뒤 `issue-end context` | `evidencePublished:false`, `missing:[pr-body.md]` | **`evidencePublished:true`, 증거 목록에 pr-body.md 없음** |
| D25 | 워크트리에 push 안 된 커밋 1개, `cleanup --dry-run` | `auto:true`, `askReasons:[]` | **`auto:false`, `askReasons:["워크트리 HEAD 가 원격 브랜치 HEAD 와 다름"]`** |
| D25 | 같은 상태에서 승인 없이 `cleanup --head <sha>` | exit 0, 워크트리 제거 | **exit 3 `CLEANUP_APPROVAL_REQUIRED`, 워크트리 남음** |
| D26 | squash merge(base 에 커밋 없음) 뒤 `cleanup` | `branchDeleted:false`, `reason:null`, 브랜치 남음 | **`reason:"로컬 브랜치를 남김: error: the branch 'feat/7-x' is not fully merged. …"`** |
| D26 | `git branch -d` 직후 SIGKILL, 이어서 `cleanup --recover` | `branchDeleted:false`, 브랜치 없음 | **`branchDeleted:true`, 브랜치 없음** |

원본 출력은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/before/repro.txt) · [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/after/repro.txt) 에 있습니다. 재현 스크립트는 [tools/repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/tools/repro.mjs) 입니다. QA 의 `qa-world.mjs`·`s19c`·`s230` 구조를 따라 bare 원격, 가짜 gh, 임시 HOME 으로 격리했습니다. 실제 gh·원격에는 쓰지 않습니다.

## 변경 내용

- 작업 파일 규칙을 `tools/shared/issue-common.mjs` 한 곳에 두었습니다. 작업 파일은 정확히 `.issue/<번호>/evidence/pr-body.md` 입니다(`isEvidenceWorkFile`, `issueWorkFiles`). candidates·cleanup·Provider·`issue-end context` 가 이 함수를 같이 씁니다. 폴더째 접히지 않게 상태는 `git status --porcelain -uall` 로 읽습니다.
- `listEvidence` 가 작업 파일을 증거에서 뺍니다. 그래서 context 의 발행 판정·증거 커밋·미러에 `pr-body.md` 가 들어가지 않습니다. 이미 main 에 커밋된 예전 `pr-body.md` 는 지우지 않습니다.
- cleanup dry-run 은 작업 파일을 `dirty` 대신 `workFiles` 로 보입니다. Provider 는 버리기로 한 작업 파일만 제거 직전에 지우고, 제거가 실패하면 그 뒤 상태를 기준으로 복구 필요 여부를 판정합니다. 커밋 안 된 다른 증거는 그대로 미커밋 변경이라 승인 없이 지우지 않습니다.
- cleanup auto 판정에 `워크트리 HEAD 가 원격 브랜치 HEAD 와 다름` 사유를 추가했습니다.
- 로컬 브랜치 삭제 결과(`branchDeleted`)를 명령 성패가 아니라 실행 뒤 브랜치가 실제로 없는지로 정합니다. 남기면 `reason` 에 git 이 거부한 사유를 적습니다. `evidence/issue-*` 브랜치를 남길 때도 사유를 적습니다.
- `issue-end context` 의 `dirty` 가 작업 파일을 세지 않습니다.
- `references/verify-and-close.md` 의 cleanup 설명을 동작에 맞췄습니다. 공용 모듈 사본과 phase capability bundle 은 빌드로 다시 만들었습니다.

## 변경 파일

- `tools/shared/issue-common.mjs`. `EVIDENCE_WORK_FILES`·`isEvidenceWorkFile`·`issueWorkFiles` 추가, `listEvidence` 에서 작업 파일 제외.
- `tools/shared/worktree-provider.mjs`. `inspect`·`planRemove` 의 dirty 판정과 `workFiles`, 제거 직전 작업 파일 삭제.
- `skills/issue-merge/scripts/issue-merge.mjs`. `cleanupFacts`·`deleteBranches`.
- `skills/issue-merge/scripts/issue-merge-candidates.mjs`. 공용 규칙 사용.
- `skills/issue-end/scripts/issue-end.mjs`. context `dirty`.
- `skills/issue-merge/references/verify-and-close.md`.
- 테스트. `issue-merge-cleanup.test.mjs`(5건 추가), `issue-start.test.mjs`(1건 추가), `issue-merge-scheduler.test.mjs`(작업 파일 위치를 실제 위치인 evidence/ 로), `parallel-worktree-recovery.test.mjs`(after-branch-delete 중단 뒤 `--recover` 의 `branchDeleted` 기대값을 실제 상태인 true 로).
- 생성물. `skills/*/scripts/issue-common.mjs`·`worktree-provider.mjs` 사본, `skills/*/contracts/issue-phase-capability-bundle-v1.json`.

## 검증

- 처음 추가한 테스트 5건은 수정 전 코드에서 실패하고 수정 뒤 통과합니다(분리한 체크아웃에서 확인). 리뷰 뒤 추가한 1건(커밋 안 된 증거는 작업 파일이 아님)은 수정 전 코드에서 돌려 보지 않았습니다.
- 전체 회귀 `TMPDIR=~/.cache/samsara-354-tmp node --test $(git ls-files '*.test.mjs')`: tests 1006, pass 995, **fail 0**, skipped 11. 기존 skip(실제 `wt` 바이너리 필요 등)입니다. [요약](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/after/full-suite-summary.txt)
- `sh scripts/check-shared.sh`: 64 copies match. `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92, 3 copies match.
- 코드 리뷰(issue-review, 별도 서브에이전트) 2회. 1차에서 high 1건(작업 파일 규칙이 `.issue/` 전체라 커밋 안 된 증거까지 승인 없이 지움)과 medium 1건, low 3건을 받아 고쳤습니다. 2차 결과 critical 0 / high 0 / medium 0 / low 2 입니다. [1차](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/tools/review-rounds/round1.json) · [2차](https://github.com/Mineru98/samsara/blob/main/.issue/354/evidence/review.json)
- #365(W06)가 merge 된 main 을 rebase 로 반영했습니다. 충돌은 생성물인 bundle 해시뿐이었고 빌드로 다시 만들었습니다. #365 가 고친 resolve·close·scheduler 와 이번에 고친 cleanup 함수는 겹치지 않습니다. 제 변경분은 rebase 전후 같습니다.
- 완료 기준의 "독립 QA(fe-qa) 재검증"은 오케스트레이터가 QA cycle 2 에서 확인합니다.

## 남은 이슈

- (리뷰 low) `issue-end context` 를 untracked `pr-body.md` 와 함께 실행해 `dirty:0`·`evidencePublished:true` 를 보는 자동 테스트가 없습니다. 지금은 `listEvidence` 단위 테스트와 재현 스크립트로만 확인합니다.
- (리뷰 low) Provider 가 작업 파일을 지운 뒤 제거가 실패하는 경로(복구 필요 판정 기준 트리)에 테스트가 없습니다.
- HEAD≠원격 사유는 원격 작업 브랜치가 남아 있을 때만 판정합니다. merge 뒤 원격 브랜치가 자동 삭제됐으면 판정하지 않습니다. 이때 로컬 커밋은 `git branch -d` 가 거부해 로컬 브랜치에 남고, 이번 수정으로 `reason` 에 그 사유가 실립니다.
