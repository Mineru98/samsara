## 작업 요약

`sync-base` 가 `git status` 에 나온 파일을 잃지 않게 고쳤습니다. 로컬 커밋은 메인 폴더를 거치지 않고 원격 커밋 위에 다시 얹고, 완성된 결과만 한 번에 옮깁니다. 지킬 수 없는 파일이 있으면 아무것도 바꾸기 전에 멈추고 그 경로를 알립니다.

전에는 메인 폴더 안에서 `git rebase` 를 돌렸습니다. 그 도중에 적용되는 `.gitignore` 가 실행 전과 다르면 Git 이 파일을 무시 대상으로 보고 경고 없이 지웠습니다.

## 변경 전후

이슈에 적힌 상태 24가지를 임시 저장소로 만들고, 수정 전(0.4.13)과 후의 `sync-base` 를 같은 스크립트로 실행했습니다. 원본 출력은 [전](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/before/scenario.txt)과 [후](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/scenario.txt)에 있습니다.

| 지표 | 전 | 후 |
| --- | ---: | ---: |
| 파일을 잃은 경우 | 13 | **0** |
| 파일을 지키며 최신화한 경우 | 8 | **15** |
| 멈췄는데 HEAD·index 가 바뀐 경우 | 0 | 0 |

| 이슈의 항목 | 전 | 후 |
| --- | --- | --- |
| 재현 조건 1 (4가지) | 모두 파일이 사라짐 | 3가지는 멈추고 경로를 알림, 1가지는 최신화 |
| 재현 조건 2 (2가지) | 모두 파일이 사라짐 | 1가지는 최신화, 1가지는 다른 파일의 충돌로 멈춤 |
| 재현 조건 3 (5가지) | 모두 사라짐. 3가지는 `.git` 까지 | 3가지는 멈추고 저장소 이름을 알림, 2가지는 최신화 |
| 회귀로 적힌 경우 (10가지) | 8가지는 최신화, 2가지는 파일이 사라짐 | 8가지는 최신화, 2가지는 멈추고 저장소 이름을 알림 |
| 공백·한글·따옴표 이름 (3가지) | 모두 멈춤 | 모두 최신화 |

무작위로 만든 상태에서도 옛 구현과 비교했습니다. 원본 출력은 [무작위 비교](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/random-compare.txt)에 있습니다.

| 옛 구현 | git | 비교한 상태 | 옛 구현이 잃은 상태 | 새 구현이 잃은 상태 |
| --- | --- | ---: | ---: | ---: |
| 0.4.12 | 2.43.0 | 2,959 | 679 | **0** |
| 0.4.13 | 2.43.0 | 2,927 | 70 | **0** |
| 0.4.13 | 2.41.0 | 1,305 | 38 | **0** |
| 0.4.13 | 2.56.1 | 1,305 | 38 | **0** |

이 비교에서 옛 구현이 잃지 않고 최신화한 상태는 새 구현도 모두 최신화했습니다. 다시 얹은 커밋은 `git rebase --fork-point` 의 결과와 같았습니다.

실행 시간은 늘었습니다. 이 저장소의 사본에서 네트워크 없이 21번씩 잰 중앙값입니다. 실제로는 여기에 네트워크로 받아오는 시간이 더해집니다. 이 저장소에서는 받을 것이 없을 때도 약 450ms 입니다. 원본 출력은 [실행 시간](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/timing.txt)에 있습니다.

| 상태 | 전 (ms) | 후 (ms) | 변화 |
| --- | ---: | ---: | ---: |
| 로컬 커밋 없음 | 56 | 104 | **+86%** |
| 로컬 커밋 1개 | 68 | 132 | **+94%** |
| 받아올 내용과 같은 증거 파일 20개 | 177 | 183 | **+3%** |

## 달라진 점

- **메인 폴더 안의 다른 저장소**가 지워질 상황이면 멈추고 `n/` 처럼 `/` 로 끝나는 이름을 알립니다. gitignore 대상인 저장소도 같습니다. stash 로는 풀리지 않아, 폴더를 밖으로 옮기고 빈 폴더를 남기도록 안내 문서를 고쳤습니다.
- **실행하는 사이의 작업**을 지킵니다. 그사이 stage·커밋하거나 브랜치를 바꾸면 멈추고 이유를 알립니다. 되돌릴 때는 `sync-base` 가 쓴 파일만 치웁니다. 전에는 그사이 `git add` 한 파일을 지울 때가 있었습니다.
- **서브모듈 안의 변경**은 받아올 내용이 그 폴더를 없앨 때만 막습니다. 전에는 관계없는 변경도 늘 막았고, `ignore` 설정으로 숨긴 서브모듈은 거꾸로 알림 없이 지웠습니다.
- **`error` 안내**를 나눴습니다. 다시 시도하면 되는 것과 먼저 정리해야 하는 것을 구분해 묻습니다.

## 변경 파일

- `tools/shared/issue-common.mjs` — `syncBaseCheckout` 의 다시 얹기·겹침 검사·옮기기·되돌리기
- `skills/*/scripts/issue-common.mjs` 5개, `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개 — 위 파일에서 생성한 사본과 해시
- `skills/issue-merge/scripts/issue-merge-wrapup.test.mjs` — 재현 조건, 회귀 목록, 되돌리기, 실행 중 변경 테스트
- `skills/issue-merge/scripts/issue-merge-wrapup.mjs` — 남긴 파일 안내 문구
- 안내 문서 — `evidence-capture.md`, `report-and-pr.md`, `verify-and-close.md`, `herdr-orch` 의 자동 응답 표, 아키텍처 문서의 `sync-base` 행

## 검증

- 완료 기준 5개를 확인했습니다. 다만 다섯째(#619 의 조합 표가 그대로 통과)는 글자 그대로는 아닙니다. 불변식은 그대로 통과하지만, 최신화되는 건수 단언을 확인받아 15에서 24로 바꿨습니다. 늘어난 9개는 받아올 내용과 겹치지 않는데도 전에는 `error` 로 멈추던 상태입니다.
- `release-check.sh` 전체에서 테스트 3,426건 중 3,424건이 통과했고 실패는 없습니다. 2건은 이 장비에 `pwsh` 가 없어 건너뛰었습니다. 통과하지 못한 항목은 `docs/platforms.md` 에 적힌 코드 해시 비교(`platform-table`) 하나입니다. 코드가 바뀌면 늘 어긋나고, 버전을 올리는 커밋에서 다시 잽니다.
- README 가 지원한다고 적은 가장 낮은 버전부터 최신 버전까지 git 9개 버전(2.41.0~2.98.0)과 Node 18 로 `sync-base` 테스트를 돌렸고 모두 통과했습니다. 시나리오 24가지의 결과도 같습니다. 원본 출력은 [git 버전별 결과](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/git-versions.txt)에 있습니다. 이 확인에서 git 2.41·2.42 의 `merge-tree` 결함 때문에 멈추던 회귀를 찾아 고쳤습니다.
- macOS 의 기본 설정과 같은 성질의 파일 시스템(대소문자와 유니코드 정규화를 구분하지 않음)을 Linux 에 만들어 `sync-base` 테스트, 시나리오, 무작위 비교를 돌렸고 결과가 같습니다. 이름이 대소문자나 정규화만 다른 파일이 겹치는 11가지 상태에서는 0.4.13 이 4가지에서 파일을 잃었고 새 구현은 잃지 않았습니다. macOS 와 Windows 자체에서는 돌려 보지 못했습니다. 원본 출력은 [파일 시스템별 결과](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/casefold.txt)에 있습니다.
- 실행 중 무작위 시점에 사용자가 stage·저장·커밋·브랜치 변경을 하는 상황을 2,000번씩 만들어, 저장한 내용이 남는지 봤습니다. 잃은 횟수는 0.4.12 가 8번, 새 구현이 1번입니다. 그 1번은 원격도 고친 파일을 git 이 검사하고 쓰는 사이에 저장한 경우입니다. 멈춘 횟수는 609번에서 1,147번으로 늘었습니다. 도중에 바뀐 것을 알아채면 멈추기 때문입니다. 새 구현에서 1번은 `git switch -c` 와 겹쳤습니다(아래 `남은 이슈`). 파일은 그대로였고, 같은 순간을 만들면 0.4.12 와 0.4.13 도 똑같습니다. 원본 출력은 [실행 중 변경](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/concurrent.txt)에 있습니다.
- 구현에서 안전장치를 하나씩 뺀 변형 88가지를 만들어 `sync-base` 테스트를 돌렸고, 88가지 모두 테스트가 실패해 알아챘습니다. 원본 출력은 [변형 검사](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/after/mutation.txt)에 있습니다.
- 독립 코드 리뷰를 8번 받았습니다. 마지막 리뷰에는 critical·high·medium 이 없습니다. 고치지 않은 low 지적은 아래에 옮겼습니다. 원본은 [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/632/evidence/review.json)에 있습니다.

## 남은 이슈

전에는 최신화됐지만 이제 멈추는 드문 상태가 있습니다. 파일은 그대로이고 이유를 알립니다.

| 결과 | 상태 |
| --- | --- |
| `error` | `rebase.rebaseMerges` 를 켠 저장소의 로컬 merge 커밋 |
| `error` | 서명하면 작성자 이름이 달라지는 로컬 커밋 |
| `error` | `git status` 가 실패하는 저장소. `ignore` 설정으로 숨긴 서브모듈의 `.git` 이 깨진 경우도 포함 |
| `error` | git 2.41·2.42 에서, 합칠 파일의 `merge` 속성이 같은 최신화 안에서 바뀌는 경우. git 을 2.43 이상으로 올리면 최신화됩니다 |
| `conflict` | `rebase.backend=apply` 나 `merge.renormalize` 를 켜서 합치는 방식이 달라지는 커밋 |
| `conflict` | merge driver 값에 실행할 것이 없는 경우 (공백이나 주석뿐) |
| `dirty` | 받아올 내용이 gitignore 대상 저장소나, 새 커밋만 있는 숨긴 서브모듈의 폴더를 없애는 경우 |
| `dirty` | sparse checkout 의 패턴 밖 추적 파일을 다른 종류로 바꿔 둔 경우 |

`git rebase` 와 다른 점도 있습니다.

- 커밋을 만들 때 도는 훅(`prepare-commit-msg`, `post-commit`, `post-rewrite`)을 부르지 않고 `commit.cleanup` 을 적용하지 않습니다
- `rebase.updateRefs` 를 켜도 다른 브랜치는 옮기지 않습니다
- 커밋하지 않은 `.gitattributes` 의 merge 속성은 보지 않습니다. sparse checkout 의 패턴 밖에 있는 `.gitattributes` 는 거꾸로 봅니다
- 멈춰 있던 cherry-pick·revert 는 되감기지 않습니다. 최신화한 뒤 `--abort` 하면 git 이 HEAD 가 움직였다고 알립니다
- git 2.41·2.42 에서는 직접 켠 설정에 따라 다른 점이 둘 더 있습니다. 둘 다 받아올 커밋이 관련 속성까지 바꿀 때만 생기고, git 을 2.43 이상으로 올리면 없어집니다
  - `merge.renormalize` 를 켰으면 충돌이 아닌데 `conflict` 로 멈출 수 있습니다
  - `merge.directoryRenames=true` 이고 받아올 커밋이 폴더 이름을 바꾸면서 그 안의 파일을 합치지 말라고(`-merge`) 정했으면, 새 구현은 **알리지 않고 합친 커밋을 만들 수 있습니다.** 전에는 충돌로 멈추던 상태입니다

서브모듈이 막았을 때의 안내에는 빈틈이 있습니다.

- `dirtyPaths` 에 `lib` 처럼 `/` 없이 나와서 이름만으로는 서브모듈인지 알 수 없습니다. `herdr-orch` 는 stash 를 먼저 시도하고, 치워지는 것이 없으면 같은 이유로 다시 멈춥니다
- `ignore` 설정으로 숨긴 서브모듈의 변경은 메인 폴더의 `git status` 에 나오지 않습니다. 그 서브모듈 안에서 봐야 합니다
- 서브모듈 폴더를 밖으로 옮기면 파일은 남지만 저장소로는 동작하지 않습니다. 무엇을 고쳤는지는 옮기기 전에 봐야 합니다

테스트로 지키지 않는 상태도 둘 있습니다. 숨긴 서브모듈의 `.git` 이 깨졌거나 새 커밋만 있을 때와, merge driver 값에 실행할 것이 없을 때입니다.

저장한 내용이 덮일 수 있는 틈이 둘 남아 있습니다. 둘 다 전에도 있었습니다.

- git 이 파일을 검사하고 쓰는 사이에 그 파일을 저장한 경우
- merge driver 가 도는 바로 그때, driver 가 합치는 파일을 저장한 경우

이름이 대소문자나 유니코드 정규화만 다른 파일이 겹치면(macOS 등) `dirty` 와 이름 대신 `error` 로 멈춥니다. 파일은 그대로이고 전에도 같았습니다.

`git switch -c` 가 브랜치를 만드는 바로 그 순간에 최신화가 끝나면, 새 브랜치가 받아오기 전 커밋에서 갈라져 받아온 파일이 stage 된 것으로 보일 수 있습니다. 파일은 그대로이고 전에도 같았습니다.

`git status` 에 나오지 않는 파일은 이 이슈의 범위 밖이라 전과 같습니다. gitignore 대상 파일은 받아올 내용과 겹치면 바뀌고, 아직 받지 않은(`git submodule update` 를 하지 않은) 서브모듈의 폴더에 넣어 둔 파일은 지워질 수 있습니다.
