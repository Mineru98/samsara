## 작업 요약

`issue-start.mjs worktree` 의 기존 결함 세 가지를 고쳤습니다. 자동 오케스트레이션이 늘 쓰는 `--path` 경로에서도 저장소 안이면 children 안전장치가 걸립니다. 기존 워크트리를 재사용할 때도 `.issue/<번호>/` 를 덮어쓰지 않고 복사합니다. 로컬 브랜치를 재사용할 때는 원격에 닿지 않아도 경고만 내고 진행합니다.

## 변경 전후

| 동작 | 전 | 후 |
| --- | --- | --- |
| `--path <repo>/inside` (무시되지 않는 저장소 안 경로) | 안전장치 없이 생성, exit 0 | `inside/.git 가 무시되지 않습니다` 로 거부, exit 1 |
| 저장소 밖 기존 워크트리 재사용 + `--path` 가 저장소 안 | 요청 경로로 판정해 거부, exit 1 | 재사용할 실제 경로로 판정해 재사용, `.gitignore` 불변 |
| 저장소 안 기존 워크트리 재사용 + `--path` 가 저장소 밖 | 안전장치 건너뜀 | 재사용할 실제 경로로 판정해 `.issue` 블록 복구 |
| 심볼릭 링크로 저장소 안을 가리키는 `--path` | 저장소 밖으로 판정 | 실제 경로로 풀어 저장소 안으로 판정 |
| `--path <repo>/.issue/worktrees/…` + `.gitignore` 에 블록 없음 | 블록을 넣지 않음 | `ensureIgnoreBlock` 후 `check-ignore` 통과 |
| 기존 워크트리 재사용 | `.issue/<n>/` 복사 안 함 | 빠진 항목만 복사, 기존 파일 유지 |
| 오프라인 + 로컬 브랜치 있음 | `git fetch … 실패` 로 exit 1 | 같은 메시지를 경고로 내고 체크아웃, exit 0 |
| 오프라인 + 신규 브랜치 | exit 1 (FETCH_FAILED) | exit 1 (FETCH_FAILED) 그대로 |

재현 테스트 3건은 수정 전 코드에서 모두 실패했고(`before/repro-tests.txt`) 수정 후 통과합니다(`after/worktree-tests.txt`). 오케스트레이터 지시로 추가한 재사용 경로 판정 회귀 테스트 2건도 직전 코드에서 실패했습니다(`before/repro-round2.txt`). provider 단위 테스트는 이미 고친 동작을 덮는 테스트라 직전 코드에서도 통과합니다. 증거 원본은 `.issue/286/evidence/` 에 있습니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` (원본)와 빌드 사본 `skills/issue-start/scripts/worktree-provider.mjs`. `create()` 가 fetch 실패 뒤 생성 모드를 다시 판정하고, `local-branch` 일 때만 `warnings` 로 낮춥니다.
- `skills/issue-start/scripts/issue-start.mjs`. 안전장치는 `planCreate` 뒤에 재사용할 기존 경로가 있으면 그 경로, 없으면 요청 경로를 실제 경로로 풀어 판정합니다. 재사용 분기도 `carryIssueDir` 를 거치고 provider 경고를 stderr 로 출력합니다.
- `skills/issue-start/scripts/issue-start-worktree.test.mjs`. #286 재현 테스트 3건과 재사용 경로 판정 회귀 테스트 2건을 추가했습니다.
- `skills/issue-start/scripts/worktree-provider.test.mjs`. 오프라인에서 로컬 브랜치는 경고와 함께 성공하고 원격 전용 브랜치는 `FETCH_FAILED` 인지 확인하는 단위 테스트를 추가했습니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`. `build-phase-capability-bundle.mjs` 로 해시만 재생성했습니다.

## 검증

- `node --test skills/issue-start/scripts/issue-start-worktree.test.mjs skills/issue-start/scripts/worktree-provider.test.mjs` 27/27 통과. 기존 11건은 변경 없이 통과합니다.
- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 313/313 통과(`after/full-tests.txt`).
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 정책(경로·저장소 안 판정)은 스킬 쪽(`planWorktree()`·`cmdWorktree()`)에, git 실행과 fetch 실패 처리는 `NativeGitProvider` 에 남아 경계를 유지합니다.
- 코드 리뷰 3회. 1회차 medium 1·low 3, 2회차 low 2를 모두 고쳤고, 3회차는 critical 0·high 0·medium 0·low 2입니다(`evidence/review.json`).

## 남은 이슈

이번 변경 전부터 있던 동작이며 완료 기준 밖이라 후속 이슈 #294 로 남겼습니다.

- (low) 기존 워크트리를 재사용하는 경우 `--dry-run` 은 요청 경로를 `WORKTREE_PATH` 로 출력하지만 실제 실행은 기존 경로를 출력합니다.
- (low) `.issue/<n>/` 복사는 최상위 항목 단위로 건너뜁니다. 워크트리에 같은 이름의 폴더가 이미 있으면 그 안에 새로 생긴 파일은 복사되지 않습니다.
