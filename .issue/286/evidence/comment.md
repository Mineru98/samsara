## 작업 요약

`issue-start.mjs worktree` 의 기존 결함 세 가지를 고쳤습니다. 자동 오케스트레이션이 늘 쓰는 `--path` 경로에서도 저장소 안이면 children 안전장치가 걸립니다. 기존 워크트리를 재사용할 때도 `.issue/<번호>/` 를 덮어쓰지 않고 복사합니다. 로컬 브랜치를 재사용할 때는 원격에 닿지 않아도 경고만 내고 진행합니다.

## 변경 전후

| 동작 | 전 | 후 |
| --- | --- | --- |
| `--path <repo>/inside` (무시되지 않는 저장소 안 경로) | 안전장치 없이 생성, exit 0 | `inside/.git 가 무시되지 않습니다` 로 거부, exit 1 |
| 심볼릭 링크로 저장소 안을 가리키는 `--path` | 저장소 밖으로 판정 | 실제 경로로 풀어 저장소 안으로 판정 |
| `--path <repo>/.issue/worktrees/…` + `.gitignore` 에 블록 없음 | 블록을 넣지 않음 | `ensureIgnoreBlock` 후 `check-ignore` 통과 |
| 기존 워크트리 재사용 | `.issue/<n>/` 복사 안 함 | 빠진 항목만 복사, 기존 파일 유지 |
| 오프라인 + 로컬 브랜치 있음 | `git fetch … 실패` 로 exit 1 | 같은 메시지를 경고로 내고 체크아웃, exit 0 |
| 오프라인 + 신규 브랜치 | exit 1 (FETCH_FAILED) | exit 1 (FETCH_FAILED) 그대로 |

재현 테스트 3건은 수정 전 코드에서 모두 실패했고(`before/repro-tests.txt`) 수정 후 통과합니다(`after/worktree-tests.txt`). 증거 원본은 `.issue/286/evidence/` 에 있습니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` (원본)와 빌드 사본 `skills/issue-start/scripts/worktree-provider.mjs`. `create()` 가 fetch 실패 뒤 생성 모드를 다시 판정하고, `local-branch` 일 때만 `warnings` 로 낮춥니다.
- `skills/issue-start/scripts/issue-start.mjs`. `planWorktree()` 가 실제 경로 기준의 `pathInRepository` 를 정책 결과로 돌려주고, `cmdWorktree()` 는 그 값으로 안전장치를 겁니다. 재사용 분기도 `carryIssueDir` 를 거치고 provider 경고를 stderr 로 출력합니다.
- `skills/issue-start/scripts/issue-start-worktree.test.mjs`. #286 재현 테스트 3건을 추가했습니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`. `build-phase-capability-bundle.mjs` 로 해시만 재생성했습니다.

## 검증

- `node --test skills/issue-start/scripts/issue-start-worktree.test.mjs skills/issue-start/scripts/worktree-provider.test.mjs` 24/24 통과. 기존 11건은 변경 없이 통과합니다.
- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 310/310 통과(`after/full-tests.txt`).
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 정책(경로·저장소 안 판정)은 `planWorktree()` 에, git 실행과 fetch 실패 처리는 `NativeGitProvider` 에 남아 경계를 유지합니다.
- 코드 리뷰 2회. 1회차 medium 1·low 3을 모두 고쳤고, 2회차는 critical 0·high 0·medium 0·low 2입니다(`evidence/review.json`).

## 남은 이슈

- (low) 브랜치가 이미 저장소 밖 워크트리에 붙어 있는데 `--path` 가 저장소 안을 가리키면, 재사용할 경로가 아니라 요청 경로로 안전장치를 판정합니다. `.gitignore` 블록이 추가되거나 재사용이 불필요하게 거부될 수 있습니다.
- (low) fetch 실패를 로컬 브랜치에서만 경고로 낮추는 규칙은 CLI 테스트로만 덮여 있고 `worktree-provider.test.mjs` 단위 테스트에는 없습니다.
