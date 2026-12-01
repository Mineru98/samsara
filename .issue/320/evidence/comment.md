## 작업 요약 (보완)

[첫 리포트](https://github.com/Mineru98/samsara/issues/320#issuecomment-7297088014) 뒤 오케스트레이터 지시로 남은 이슈 두 건을 이 이슈에서 고쳤습니다. 원격 추적 ref 는 이제 비교 갱신하고, push 는 원격 이름 push 와 같은 동작으로 돌아왔습니다. 브랜치는 다시 쓰지 않고 커밋 3개(`5355d33`, `8b2179e` 와 증거)를 더했습니다.

## 바뀐 것

| 항목 | 첫 리포트 | 지금 |
| --- | --- | --- |
| 추적 ref 갱신 | 기대값 없이 앞으로만 | push 전에 읽은 값으로 `update-ref <new> <old>` 비교 갱신. lock 밖 쓰기가 바꿨으면 덮지 않고 `trackingError` 로 알림. 다른 fetch 가 이미 같은 값으로 맞췄으면 알리지 않음 |
| pushurl 여러 개 | 첫 번째에만 | `get-url --push --all` 의 모든 URL |
| pre-push 훅 | `$1` 이 URL | URL 마다 `origin <url>` 인자와 git 과 같은 stdin 으로 실행 후 `--no-verify` push. 훅이 막으면 어느 원격에도 push 하지 않음 |
| 원격 단위 설정 | 빠짐 | `receivepack`·`proxy`·`proxyAuthMethod` 전달 |
| `trackingError` 전달 | - | evidence-mirror·branch-push·cleanup·resolve --push 결과 JSON |

원격 이름 push 자체는 되살릴 수 없었습니다. git 2.43 에서 원격 이름으로 push 하면 추적 ref 를 lock 밖에서 바꾸고, 그 갱신만 끄는 방법(`-c remote.origin.fetch=` 빈 값, 추가 refspec, `GIT_CONFIG_*` 환경변수, 음수 refspec)은 실측에서 모두 효과가 없었습니다. 그래서 지시의 차선책대로 모든 pushurl 로 보내고 훅 인자를 원래대로 맞췄습니다. 훅 입력은 git 2.43 실제 출력과 맞췄습니다(새 ref, 최신 상태 빈 입력, 삭제, 낡은 lease·non-fast-forward 빈 입력).

## 검증

| 항목 | 결과 |
| --- | --- |
| #320 테스트 5회 반복 | 회차마다 10건(병렬 라운드 5, push lock 밖, sync-base 받아오기 실패, pushurl 2개·pre-push 인자, 추적 ref 비교 갱신, 거짓 경보 없음) **50/50 통과** |
| 전체 `*.test.mjs` (46개 파일) | 754건 중 745 통과, **실패 0**, skip 9 (`wt`·`pwsh` 없음) |
| 생성물 | 공유 모듈 61개 사본, capability bundle 3개 일치 |
| 코드 리뷰 | 3차 medium 1(거짓 경보) 수정, 4차 critical·high·medium 0, low 7 |

새 테스트 세 건은 직전 구현에서 실패합니다. 리뷰가 5355d33 코드로 바꿔 돌려 확인했습니다.

원본: [after/parallel-runs.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/parallel-runs.txt) · [after/regression.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/regression.txt) · [after/lock-sites.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/after/lock-sites.txt) · [before/repro-without-fix.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/320/evidence/before/repro-without-fix.txt)

## 변경 파일 (이번 보완)

- `tools/shared/issue-history.mjs` 의 `pushTracked` 는 모든 pushurl, pre-push 훅 실행, 원격 단위 설정, 비교 갱신을 맡습니다. `pushBranch` 는 upstream 쓰기 실패를 `upstreamError` 로 알립니다.
- `tools/shared/issue-common.mjs`, `skills/issue-merge/scripts/issue-merge.mjs` 는 새 인자 형식을 쓰고 `trackingError` 를 결과에 싣습니다.
- `scripts/parallel-worktree-recovery.test.mjs` 에 pushurl 2개·pre-push 인자, 비교 갱신 실패 보고, 거짓 경보 없음 테스트를 더했습니다.
- 설계 문서 03·11·16 을 갱신했습니다.

## 남은 이슈

지시대로 남긴 것입니다.
- 120초 lock 기한을 넘기면 mirror 정리·sync-base 가 결과 JSON 대신 LockError 로 끝납니다.
- preflight 폴백(merge-tree 를 못 쓸 때만)은 시험 merge 동안 lock 을 잡습니다.
- `skills/issue-version` 의 fetch·push 는 범위 밖입니다.

4차 리뷰 low 입니다.
- 원격 head 커밋이 로컬에 없어 git 이 `fetch first` 로 거부하는 push 에서, git 은 훅에 입력 줄을 주지만 구현은 빈 입력을 줍니다. push 는 어느 쪽이든 거부됩니다.
- 훅이 있을 때 쓰는 `ls-remote <url>` 은 원격 단위 `proxy`·`uploadpack` 을 쓰지 않습니다.
- 기본이 아닌 fetch refspec 에서는 추적 ref 를 맞추지 않고 다음 fetch 에 맡깁니다.
- continuePush 의 recovery-required 경로는 `trackingError` 를 stderr 로만 남깁니다.
- 삭제 뒤 `fetch --prune` 경합, 비는 훅 입력, `upstreamError` 를 직접 단언하는 테스트는 없습니다.

통합 참고입니다. 착수 뒤 main 에 #211(#326)·#222(#327) 이 들어왔고 `issue-start.mjs` 를 함께 건드립니다.
