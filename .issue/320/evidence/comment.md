## 작업 요약

같은 저장소에서 SAMSARA 명령 여러 개가 동시에 돌 때, Git 공용 디렉터리를 바꾸는 나머지 지점을 #263 의 `git-admin` lock 안으로 옮겼습니다. 네트워크 push 는 lock 밖에 두고, push 가 바꾸던 원격 추적 ref 와 upstream 기록만 lock 안에서 맞춥니다. 수정 전 코드에서 실제 명령을 병렬로 돌려 5라운드 모두 실패하는 것을 먼저 재현했고, 수정 뒤 같은 테스트가 5회 반복에서 모두 통과합니다.

## 변경 전후

| 구분 | 수정 전 (`ca60b1c`) | 수정 후 |
| --- | --- | --- |
| #320 병렬 테스트 5라운드 | **5/5 실패** | 파일 5회 실행 × 7건 **35/35 통과** |
| 생성 중 fetch | `cannot lock ref 'refs/remotes/origin/main'`, 기대 SHA 불일치 | lock 안 fetch·push 추적 ref 직렬화로 해소 |
| sync-base | 다른 fetch 가 덮어쓴 FETCH_HEAD 로 `no candidate for rebasing` | 받아오기부터 rebase 까지 lock 안, 받아 온 ref 기준 rebase |
| preflight 시험 워크트리 | 동시 preflight 가 서로의 워크트리를 지움 | 만들기~지우기를 lock 안에서 |
| lock 안 네트워크 push | - | push 5종 모두 lock 밖 (테스트가 push 순간 lock 파일 부재를 기록) |
| 전체 회귀 | - | 751건 중 742 통과, 실패 0, skip 9 (`wt`·`pwsh` 없음) |

원본: [before/repro-without-fix.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/before/repro-without-fix.txt) · [before/lock-outside-sites.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/before/lock-outside-sites.txt) · [after/parallel-runs.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/parallel-runs.txt) · [after/regression.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/regression.txt) · [after/lock-sites.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/lock-sites.txt)

## 정한 것

- 추적 ref 직렬화(코멘트의 `push --delete` 포함): 원격 이름으로 push 하면 git 이 lock 밖에서 `refs/remotes/origin/<b>` 와 `-u` 의 `.git/config` 를 바꿉니다(git 2.43 실측). 그래서 push 는 push URL 로 보내고, 성공한 ref 의 추적 ref 만 lock 안에서 `update-ref` 로 맞춥니다(`pushTracked`). 추적 ref 는 앞으로만 움직이고 삭제 push 는 지웁니다. `branch-push` 의 upstream 기록도 lock 안입니다. lock 을 못 잡아도 성공한 push 를 실패로 보고하지 않습니다.
- 구현 중 하나 더 잡았습니다. lock 밖의 `git worktree list` 가 lock 안에서 만드는 중인 워크트리의 `commondir` 를 읽다 통째로 실패해, cleanup 이 `이 저장소에 등록된 워크트리가 아님` 으로 멈췄습니다. 읽기를 lock 에 넣으면 긴 fetch 동안 모든 읽기가 막히므로, 이 실패만 짧게 다시 읽는 `readWorktreeList` 를 8개 읽기 지점이 씁니다.

## 이슈 본문과 다른 사실

- `evidenceUrls` 는 fetch 하지 않습니다. `ls-remote` 만 써서 로컬 ref 를 바꾸지 않아 변경하지 않았습니다.
- `checkBasePaths` 는 Provider 생성의 `beforeCreate` 에서만 불려 이미 lock 안입니다. Provider 밖 호출자가 없어 변경하지 않았습니다.

## 변경 파일

- `tools/shared/issue-common.mjs` 는 `mirrorEvidence` 의 받아오기·임시 워크트리·임시 브랜치와 `syncBaseCheckout` 을 lock 구간으로 옮깁니다.
- `tools/shared/issue-history.mjs` 는 `pushTracked` 를 추가하고 `leasePush`·`pushBranch` 가 씁니다.
- `tools/shared/issue-lock.mjs` 는 `readWorktreeList` 를 추가합니다. `worktree-provider`·`issue-recovery`·`issue-settings`·`issue-common`·issue-merge `candidates`·`phase` 가 씁니다.
- `skills/issue-merge/scripts/issue-merge.mjs`·`issue-merge-guard.mjs`, `skills/issue-end/scripts/issue-end.mjs`, `skills/issue-start/scripts/issue-start.mjs` 는 base-tree·preflight·resolve·merge·context·pure-tree·`base --set` 의 받아오기와 워크트리 변경을 lock 안으로, `deleteBranches`·`continuePush` 의 push 를 `pushTracked` 로 바꿉니다.
- `scripts/parallel-worktree-recovery.test.mjs` 에 #320 테스트 7건(병렬 5라운드, push lock 밖 확인, sync-base 받아오기 실패)을 추가했습니다.
- 설계 문서 03·09(R-29)·11(Lock 계약)·16 을 갱신했습니다. 사본과 capability bundle 은 빌드로 다시 만들었습니다.

## 검증

- `node --test --test-name-pattern='#320' scripts/parallel-worktree-recovery.test.mjs` 5회 반복 모두 exit 0
- `node --test $(git ls-files '*.test.mjs')` 46개 파일, 751건 중 742 통과, 실패 0, skip 9
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 일치
- 코드 리뷰 2회. 1차 medium 2·low 6 중 실제 결함 4건을 고쳤고, 2차는 critical·high·medium 0, low 5

## 남은 이슈

- push URL 로 보내면서 동작이 조금 달라집니다. pushurl 이 여러 개면 첫 번째에만 push 하고, pre-push 훅의 `$1` 이 URL 이 되며, `receivepack`·`proxy` 같은 원격 단위 설정이 빠집니다(리뷰 low).
- 추적 ref 를 기대값 없이 갱신합니다. lock 을 모르는 사용자 터미널·IDE fetch 가 옮긴 값을 덮을 수 있습니다. `update-ref <new> <old>` 비교 갱신으로 막을 수 있습니다(리뷰 low).
- mirror 의 정리와 sync-base 는 lock 기한(120초)을 넘기면 결과 JSON 대신 LockError 로 끝납니다(리뷰 low).
- preflight 폴백(merge-tree 를 못 쓸 때만)은 시험 merge 동안 lock 을 잡습니다(리뷰 low).
- `skills/issue-version` 의 fetch·push 는 단발 릴리즈 흐름이라 이 이슈 범위 밖으로 남겼습니다.
- 착수 뒤 main 에 #211(#326)·#222(#327) 이 들어왔습니다. `issue-start.mjs` 를 함께 건드리므로 통합 때 충돌 확인이 필요합니다.
