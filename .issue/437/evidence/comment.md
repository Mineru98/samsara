## 작업 요약

테스트가 장비의 `wt` 를 못 보게 하려고 `wt`·`git-wt` 가 든 PATH 폴더를 통째로 빼던 방식을 바꿨습니다. 이제 그 폴더 자리에 임시 폴더를 넣고, 그 안에 `wt`·`git-wt` 를 뺀 나머지 항목을 심볼릭 링크로 둡니다. 그래서 `wt` 가 git·gh 와 같은 폴더에 있어도 git·gh 는 그대로 찾고, PATH 순서도 유지됩니다.

같은 방식을 쓰던 테스트 3개(`issue-start-worktree`, `parallel-worktree-recovery`, `benchmark-worktree`)를 같은 함수로 맞췄습니다. 앞의 하나는 #435 에서, 뒤의 둘은 그 전부터 이 방식을 썼습니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![PATH 조건별 테스트 결과 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/437/evidence/before/path-conditions.webp) | ![PATH 조건별 테스트 결과 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/437/evidence/after/path-conditions.webp) |

빨간 박스가 바뀐 행입니다. 조건 A 에서 `issue-start-worktree` 는 fail 55 → 0, `parallel-worktree-recovery` 는 14 → 0, `benchmark-worktree` 는 1 → 0 입니다. 나머지 행은 전후가 같습니다.

- 조건 A: `~/.local/bin`·`/usr/bin`·`/bin` 의 항목과 `wt` 를 한 폴더에 모아 PATH 맨 앞에 두고, 원래 세 폴더는 PATH 에서 뺐습니다. `wt`·git·gh·node 가 같은 폴더에 있는 장비를 흉내 낸 조건입니다.
- 조건 B: 이 장비의 PATH 그대로입니다(`~/.local/bin/wt`).
- 조건 C: `wt` 가 든 폴더를 뺀 PATH 입니다.
- 원본: [before/path-conditions.txt](https://github.com/Mineru98/samsara/blob/main/.issue/437/evidence/before/path-conditions.txt) · [after/path-conditions.txt](https://github.com/Mineru98/samsara/blob/main/.issue/437/evidence/after/path-conditions.txt)

## 완료 기준 대조

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| `wt` 를 git 과 같은 폴더에 둔 PATH 로 `issue-start-worktree.test.mjs` fail 0 | 충족 | 조건 A: 58/58 통과 (전: fail 55) |
| 같은 조건에서 `issue-merge-cleanup.test.mjs` fail 0 | 충족 | 조건 A: 35/35. 이 파일은 폴더를 빼는 방식을 쓰지 않아 전후 모두 통과했고, 그래서 고치지 않았습니다 |
| `wt` 가 별도 폴더인 장비·`wt` 없는 장비에서도 그대로 통과 | 충족 | 조건 B·C 결과가 전후 같습니다. 관련 테스트 50개 파일 회귀도 wt 있음 908/908, wt 없음 898 통과·10 건너뜀·fail 0 — [regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/437/evidence/after/regression.txt) |

## 변경 파일

- `skills/issue-start/scripts/issue-start-worktree.test.mjs` — `pathWithoutWt()` 추가, `PATH_WITHOUT_WT` 가 이 함수를 쓴다
- `scripts/parallel-worktree-recovery.test.mjs` — 같은 함수로 교체(숨기는 이름에 `git-wt` 추가)
- `scripts/benchmark-worktree.test.mjs` — 같은 함수로 교체(숨기는 이름에 `git-wt` 추가)

## 검증

- 위 4개 파일 × PATH 조건 3가지, 관련 테스트 50개 파일 회귀(wt 있음·없음)
- `build-shared-modules.mjs --check`, `build-phase-capability-bundle.mjs --check` 통과
- 테스트가 끝난 뒤 임시 폴더(`path-without-wt-*`)가 남지 않는 것을 확인
- 코드 리뷰(issue-review, 분리된 서브에이전트): critical 0 / high 0 / medium 0 / low 4 — [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/437/evidence/review.json)

## 남은 이슈

리뷰가 남긴 low 지적 4건입니다. 이번에는 고치지 않았습니다.

- 같은 함수가 테스트 파일 3곳에 있습니다. skills 폴더는 파일을 사본으로 배포하는 구조라 공용 모듈로 묶지 않았습니다. 한 곳만 고치면 어긋날 수 있습니다.
- 임시 폴더는 `process.on('exit')` 에서 지웁니다. 테스트가 SIGINT·SIGTERM 으로 끊기면 남을 수 있습니다.
- PATH 에 `.` 같은 상대 경로 항목이 있고 그 안에 `wt` 가 있으면 링크 대상이 상대 경로가 되어 깨집니다. 폴더를 읽을 권한이 없으면 테스트 파일을 불러오는 단계에서 실패합니다.
- 테스트가 아닌 본 스크립트 `scripts/benchmark-worktree.mjs` 에도 `wt` 가 든 폴더를 통째로 빼는 코드가 있습니다. 테스트는 이미 고친 PATH 를 넘겨 통과하지만, `wt` 가 git 과 같은 폴더에 있는 장비에서 벤치마크를 직접 돌리면 같은 문제가 납니다. 이 이슈는 테스트 범위라 손대지 않았습니다.
