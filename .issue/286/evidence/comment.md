## 작업 요약

`issue-start.mjs worktree` 의 기존 결함 세 가지를 고쳤고, 오케스트레이터 지시로 #294 의 두 항목도 이 이슈에서 함께 고쳤습니다.

1. 자동 오케스트레이션이 늘 쓰는 `--path` 에서도, 실제로 쓰일 워크트리가 저장소 안이면 children 안전장치가 걸립니다.
2. 기존 워크트리를 재사용할 때도 `.issue/<번호>/` 를 복사합니다. 하위 폴더까지 파일 단위로 빠진 것만 채우고, 기존 파일은 덮어쓰지 않습니다.
3. 로컬 브랜치를 재사용할 때는 원격에 닿지 않아도 경고만 내고 진행합니다.
4. (#294) 재사용 상황에서 `--dry-run` 이 실제 실행과 같은 `WORKTREE_PATH` 를 냅니다.

PR 본문에는 `Closes #294` 를 넣습니다(issue-end 인계 사항).

## 변경 전후

| 동작 | 전 | 후 |
| --- | --- | --- |
| `--path <repo>/inside` (무시되지 않는 저장소 안 경로) | 안전장치 없이 생성, exit 0 | `inside/ 가 무시되지 않습니다` 로 거부, exit 1 |
| 심볼릭 링크를 거쳐 저장소 안을 가리키는 `--path` | 저장소 밖으로 판정 | 실제 경로로 풀어 저장소 안으로 판정 |
| `--path <repo>/.issue/8`, `.issue/7/evidence/wt`, `.issue/worktrees/evidence` | 생성되어 부모 저장소가 `?? .issue/8/` 로 추적 | children 자리(`.issue/worktrees/<이름>`)가 아니라서 거부 |
| `.issue` 블록이 없을 때 저장소 안 `.issue` 밖 경로 | 생성 | dry-run·실제 실행 모두 거부, `.gitignore` 불변 |
| `--path <repo>/.issue/worktrees/…` 인데 `.gitignore` 에 블록 없음 | 블록을 넣지 않음 | `ensureIgnoreBlock` 후 `check-ignore` 통과 |
| 저장소 밖 기존 워크트리 재사용 + `--path` 가 저장소 안 | 요청 경로로 판정해 거부 | 재사용할 실제 경로로 판정해 재사용 |
| 저장소 안 기존 워크트리 재사용 + `--path` 가 저장소 밖 | 안전장치 건너뜀 | 재사용할 실제 경로로 판정해 `.issue` 블록 복구 |
| 기존 워크트리 재사용 | `.issue/<n>/` 복사 안 함 | 하위 파일 단위로 빠진 것만 복사, 기존 파일 유지 |
| 재사용 복사 중 심볼릭 링크 | (복사 없음) | 원본 링크는 링크 그대로 옮기고, 워크트리 쪽 링크·파일은 따라가거나 덮어쓰지 않음 |
| 재사용 `--dry-run` 의 `WORKTREE_PATH` | 요청 경로 | 실제 실행과 같은 기존 경로 |
| 오프라인 + 로컬 브랜치 있음 | `git fetch … 실패` 로 exit 1 | 같은 메시지를 경고로 내고 체크아웃, exit 0 |
| 오프라인 + 신규·원격 브랜치 | exit 1 (FETCH_FAILED) | exit 1 (FETCH_FAILED) 그대로 |

새 동작 테스트는 각각 고치기 직전 코드에서 실패했습니다. 실패 출력은 `before/repro-*.txt` 에 있고, 수정 후 통과한 출력은 `after/worktree-tests.txt` 에 있습니다. provider 단위 테스트는 이미 고친 동작을 덮는 테스트라 직전 코드에서도 통과합니다. 증거 원본은 `.issue/286/evidence/` 에 있습니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs` (원본)와 빌드 사본 `skills/issue-start/scripts/worktree-provider.mjs`. `create()` 가 fetch 실패 뒤 생성 모드를 다시 판정하고, `local-branch` 일 때만 `warnings` 로 낮춥니다.
- `skills/issue-start/scripts/issue-start.mjs`. 안전장치는 `planCreate` 결과로 재사용할 기존 경로가 있으면 그 경로, 없으면 요청 경로를 실제 경로로 풀어 판정합니다. `.issue/` 안은 children 자리만 허용하고, `.issue/` 밖은 블록을 쓰기 전에 이미 무시되고 있어야 합니다. 재사용 분기도 `carryIssueDir` 를 거치고, provider 경고는 실패 처리보다 먼저 출력합니다. dry-run 은 재사용 경로를 출력합니다.
- `skills/issue-start/scripts/issue-start-worktree.test.mjs`. #286·#294 재현·회귀 테스트 13건을 추가했습니다.
- `skills/issue-start/scripts/worktree-provider.test.mjs`. 오프라인에서 로컬 브랜치는 경고와 함께 성공하고 원격 전용 브랜치는 `FETCH_FAILED` 인지 확인하는 단위 테스트를 추가했습니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`. `build-phase-capability-bundle.mjs` 로 해시만 재생성했습니다.

## 검증

- `node --test skills/issue-start/scripts/issue-start-worktree.test.mjs skills/issue-start/scripts/worktree-provider.test.mjs` 35/35 통과. #199 의 기존 케이스는 그대로 통과합니다. T12 는 복사 개수를 파일 단위로 세면서 출력 문구만 `개 항목` 에서 `개 파일` 로 바꿨습니다.
- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 321/321 통과(`after/full-tests.txt`).
- `node scripts/build-shared-modules.mjs --check`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 정책(경로와 저장소 안 판정, 복사)은 스킬 쪽 `planWorktree()`·`cmdWorktree()` 에, git 실행과 fetch 실패 처리는 `NativeGitProvider` 에 남아 경계를 유지합니다.
- 코드 리뷰는 별도 서브에이전트로 11회 진행했습니다. 회차마다 나온 medium·low 지적과 재사용 복사의 회귀를 고쳤고, 최종 회차는 지적 0건입니다(`evidence/review.json`).

## 남은 이슈

모두 low 이고 완료 기준 밖입니다.

- 아직 없는 경로가 `/wt/` 같은 폴더 전용 패턴으로만 무시되면, `check-ignore` 가 그 경로를 파일로 보기 때문에 보수적으로 거부합니다. dry-run 과 실제 실행의 결과는 같습니다.
- `--dry-run` 은 provider 의 `PATH_EXISTS` 를 미리 알지 못합니다(변경 전과 같음).
- 원본에 `evidence/` 만 있으면 워크트리에 빈 `.issue/<n>/` 가 생길 수 있습니다.
