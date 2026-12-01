## 작업 요약

병렬로 워크트리를 만들고 정리하는 동안 새 워크트리의 저장소 탐지가 가끔 `git 저장소가 아니다` 로 끝나던 문제(R-30)입니다. #320 의 `readWorktreeList` 재시도만으로는 해소되지 않았습니다. 다른 프로세스가 워크트리를 지우는 순간 git 이 `fatal: Invalid path '<repo>/.git/worktrees/<x>': No such file or directory`(exit 128)로 죽는데, 재시도는 `failed to read …worktrees/` 만 다시 읽었습니다. 이 메시지도 다시 읽도록 고쳤습니다.

## 원인 (git 사유)

lock 안의 `git worktree add/remove` 와 lock 밖의 `git worktree list --porcelain` 이 겹치면, git 이 반쯤 쓰거나 반쯤 지운 `.git/worktrees/<x>/` 를 읽다 exit 128 로 실패합니다. 재현 스크립트(`.issue/333/evidence/lever/worktree-list-race.mjs`, git 2.43.0, 쓰기 6개·읽기 6개, 15초)에서 나온 stderr 는 네 가지입니다.

| stderr | 시점 | #320 재시도 |
| --- | --- | --- |
| `failed to read <repo>/.git/worktrees/<x>/commondir: Success` | 만드는 중(빈 파일) | 다시 읽음 |
| `failed to read <repo>/.git/worktrees/<x>/commondir: No such file or directory` | 만드는 중 | 다시 읽음 |
| `failed to read '<repo>/.git/worktrees/<x>/locked': No such file or directory` | 지우는 중 | 다시 읽음 |
| `Invalid path '<repo>/.git/worktrees/<x>': No such file or directory` | 지우는 중 | **빠짐** |

T05 는 정리(remove)와 새 생성을 동시에 돌리므로 마지막 경로를 탑니다. 새 워크트리의 `repoSettingsLocation` 이 이 실패를 `git 저장소가 아니다` 로 바꿔 알렸습니다.

## 측정 비교

| 지표 (15초, 3회 중앙값) | 전 (git 그대로) | 전 (#320 재시도, `d34564e`) | 후 | 변화 |
| --- | ---: | ---: | ---: | ---: |
| 목록 읽기 실패 (회) | 37 | 14 | 0 | **-100%** |
| 그중 `Invalid path` (회) | 17 | 14 | 0 | **-100%** |

3회 원값은 전(git 그대로) 37·27·50, 전(#320) 14·11·14, 후 0·0·0 입니다. 원본은 `.issue/333/evidence/before/race-*.json`, `.issue/333/evidence/after/race-*.json` 입니다. 화면 변화가 없는 CLI 수정이라 스크린샷은 남기지 않았습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs` 는 `readWorktreeList` 의 재시도 조건에 `Invalid path …worktrees/` 를 더했습니다. `skills/*/scripts/issue-lock.mjs` 7개와 `contracts/issue-phase-capability-bundle-v1.json` 3개는 빌드로 다시 만든 사본입니다.
- `tools/shared/issue-lock.test.mjs` 는 네 stderr 중 세 형태 각각에 대해 일시 실패 뒤 다시 읽어 성공하는지 고정합니다. 수정 전 `Invalid path` 하나만 128 로 실패했습니다(`.issue/333/evidence/before/unit-red.txt`, 커밋 `0e82ce3` 가 수정 `4f81f00` 보다 먼저).
- `docs/architecture/0.4.0/09-risk-register.md` R-30 을 해소로 바꾸고 원인과 수정을 적었습니다. `11-adr.md` git-admin 계약 문단과 `18-worktree-benchmark.md` 결함 절도 같이 고쳤습니다.

목록 읽기는 계속 git-admin lock 밖이고, 읽는 쪽이 일시 상태만 1초 안에서 다시 읽는다는 #263·#320 계약은 그대로입니다. 영구 오류는 기한 뒤 그대로 돌려줍니다.

## 검증

- `scripts/parallel-worktree-recovery.test.mjs` 50회 반복에서 50회 모두 exit 0 입니다. `T05 [native]` 250라운드가 모두 통과했습니다(`.issue/333/evidence/after/repeat-50/summary.txt`). `T05 [worktrunk(real)]` 는 이 기계에 wt 가 없어 not-run 입니다.
- `git ls-files '*.test.mjs'` 51개 파일 전체에서 tests 839, pass 828, fail 0, skipped 11 입니다(wt·pwsh 없음, `.issue/333/evidence/after/all-tests.txt`).
- `node scripts/build-shared-modules.mjs --check` 와 `node scripts/build-phase-capability-bundle.mjs --check` 가 통과합니다.
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 3.

## 남은 이슈

- 리뷰 low 1. 새 테스트는 일시 실패 뒤 성공만 봅니다. 다른 오류를 즉시 돌려주는지, 기한 뒤 실패를 그대로 돌려주는지는 고정하지 않았습니다.
- 리뷰 low 2. 가짜 git 이 `#!/bin/sh` 라 Windows 에서는 돌지 않습니다. 파일 안의 다른 플랫폼 의존 테스트처럼 win32 건너뜀이 없습니다.
- 리뷰 low 3. 재시도 정규식 `.*worktrees\/` 는 저장소 경로 자체에 `worktrees/` 가 들어가면 무관한 `failed to read`·`Invalid path` 오류도 1초 기다린 뒤 돌려줍니다. #320 부터 있던 형태라 이번에 좁히지 않았습니다.
