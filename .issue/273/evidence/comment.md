## 작업 요약

`issue-start worktree --dry-run` 이 실제 실행과 다른 성공·실패 판정을 내던 경우들을 고쳤습니다. #273 의 하위 `.gitignore` negation 에 더해, 오케스트레이터 지시로 [#295](https://github.com/Mineru98/samsara/issues/295) 의 세 항목도 이 브랜치에서 함께 해결했습니다. PR 본문에는 `Closes #295` 를 넣습니다. dry-run 은 여전히 저장소·ref·HOME 에 아무것도 쓰지 않습니다.

무시 판정은 새 함수 `isIgnoredWithBlock(root, relPath)` 가 합니다. 블록이 있으면 지금 저장소에서 `git check-ignore` 를 돌립니다. 블록이 없으면 `os.tmpdir()` 의 임시 작업 트리에 "루트 `.gitignore` + 블록" 과 경로상의 하위 `.gitignore` 를 두고 실제 git 디렉터리로 `check-ignore` 를 돌린 뒤 지웁니다. git 이 읽지 않는 `.gitignore`(심볼릭 링크·디렉터리)는 옮기지 않습니다. 경로 중간 디렉터리가 링크면 지금 저장소에 그대로 묻습니다. 경로 충돌은 계획 함수 `planCreate` 가 `pathExists` 로 내고, dry-run 이 실제 실행과 같은 PATH_EXISTS 메시지로 멈춥니다. 실행 직전 재검사는 `create` 에 그대로 있습니다.

UI 가 없는 CLI 변경이라 화면 캡처 대신 재현 출력과 테스트 출력을 증거로 남깁니다.

## 변경 전후

격리 저장소와 임시 HOME 에서 같은 재현 스크립트를 변경 전 코드(#273 은 main, #295 는 직전 커밋 d38cf77)와 최종 코드로 돌렸습니다. 결정적 출력이라 1회 실행입니다.

| 경우 | 전 dry-run / 실제 | 후 dry-run / 실제 | 판정 일치 |
| --- | ---: | ---: | ---: |
| #273 children, 블록 없음, `.issue/worktrees/.gitignore` = `!*` | 0 / 1 | **1 / 1** | false → **true** |
| #295 A. children, 블록 없음, 하위 `.gitignore` 가 디렉터리 | 1 (EISDIR) / 0 | **0 / 0** | false → **true** |
| #295 B. 워크트리 경로가 이미 있음 | 0 / 1 | **1 / 1** (PATH_EXISTS) | false → **true** |
| #295 C. 워크트리 경로에 깨진 심볼릭 링크 | 0 / 1 (`git worktree add` 실패) | **1 / 1** (PATH_EXISTS) | false → **true** |

모든 경우 dry-run 전후 파일·ref·홈 설정이 같았습니다. 원본: [before/negation-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/before/negation-repro.txt), [after/negation-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/negation-repro.txt), [before/dryrun-parity-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/before/dryrun-parity-repro.txt), [after/dryrun-parity-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/dryrun-parity-repro.txt). 재현 스크립트: [negation-repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/negation-repro.mjs), [dryrun-parity-repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/dryrun-parity-repro.mjs) (`node <스크립트> <issue-start.mjs 경로>`).

## 변경 파일

- `tools/shared/issue-common.mjs` (원본)와 `skills/{issue-create,issue-end,issue-merge,issue-start}/scripts/issue-common.mjs` (빌드 사본). `isIgnoredWithBlock`, `hasIgnoreBlock` 을 추가했습니다. `detectBase` 와 프로젝트 설정 주석의 `~/.issue-plugin/settings.json` 을 실제 경로 `~/.issue/settings.json` 으로 고쳤습니다(legacy 경로를 설명하는 주석은 그대로).
- `tools/shared/worktree-provider.mjs` (원본)와 `skills/issue-start/scripts/worktree-provider.mjs` (사본). `planCreate` 가 `pathExists` 를 냅니다. `pathExists` 와 `create` 의 PATH_EXISTS 는 깨진 링크까지 보는 `occupied()`(lstat)로 판정합니다.
- `skills/issue-start/scripts/issue-start.mjs`. children 분기의 `blockPending` 건너뛰기를 없애고 `isIgnoredWithBlock` 으로 검사합니다. dry-run 도 `plan.pathExists` 면 실제 실행과 같은 메시지로 끝납니다.
- `skills/issue-start/scripts/issue-start-dryrun.test.mjs`, `worktree-provider.test.mjs`. negation, 루트 `.gitignore` 링크, `.issue` 링크, 디렉터리 `.gitignore`, 경로에 디렉터리/깨진 링크 테스트와 `pathExists` 단언을 추가했습니다.
- `skills/{issue-end,issue-merge,issue-start}/contracts/issue-phase-capability-bundle-v1.json`. closure 해시만 재생성했습니다.

## 검증

#273 완료 기준입니다.

- [x] 블록 없는 children 배치 + 하위 `.gitignore` negation 저장소에서 dry-run 이 실제 실행과 같은 결과(실패)를 내는 테스트가 있습니다. 변경 전 코드에서 실패, 변경 후 통과를 확인했습니다.
- [x] 같은 테스트에서 dry-run 전후 파일 목록·내용, `git for-each-ref`, `git worktree list`, 홈 디렉터리가 같습니다(T41). 임시 판정 폴더는 `os.tmpdir()` 에 만들고 지웁니다. 테스트 뒤 `issue-ignore-*` 잔여는 0개입니다.
- [x] 주석이 존재하는 경로(`~/.issue/settings.json`, 코드의 `SETTINGS_PATH`)만 가리킵니다.
- [x] 기존 테스트 353/353 통과. `sh scripts/check-shared.sh` 원본 10개·사본 33개 일치. `node scripts/build-phase-capability-bundle.mjs --check` closure 56/56·사본 3개 일치 ([checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/checks.txt), [dry-run·provider 테스트 출력](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/issue-start-dryrun-tests.txt)).

#295 완료 기준입니다.

- [x] 하위 `.gitignore` 가 디렉터리인 저장소에서 dry-run 과 실제 실행이 모두 성공하는 테스트가 있습니다. 변경 전 코드에서는 실패합니다.
- [x] 루트 `.gitignore` 심볼릭 링크 테스트가 실제 실행 실패(`real.code !== 0`)를 단언합니다.
- [x] 워크트리 경로에 디렉터리 또는 깨진 심볼릭 링크가 있으면 dry-run 도 PATH_EXISTS 로 실패하는 테스트가 있습니다. 두 실행 모두 "경로가 이미 존재한다" 를 단언하고, 변경 전 코드에서는 실패합니다.
- [x] 추가한 모든 테스트에서 dry-run 전후 스냅샷이 같습니다(T41).
- [x] 위 세 검사 통과(#273 과 같은 실행).

코드 리뷰(issue-review, 분리된 서브에이전트)는 다섯 차례 했습니다. 단계마다 나온 medium 2건과 판정 불일치 low 를 고쳤습니다. medium 2건은 루트 `.gitignore` 링크에서 dry-run 이 링크 대상을 고치던 문제와 경로 중간 링크 문제입니다. 최종 리뷰는 13개 파일에서 지적 0건입니다(critical 0 / high 0 / medium 0 / low 0, [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/review.json)).

근거 문서는 docs/architecture/0.4.0 의 07 B, 09 R-09, 13 Phase 1A, 설계 10.9 Dry-run 계약입니다. #295 의 오케스트레이터 코멘트대로 이 브랜치에서 함께 처리했습니다.

## 남은 이슈

- dry-run 은 원격을 받아오지 않으므로 `checkBasePaths`(영향 경로가 기준 브랜치에 없으면 exit 5)를 판정하지 않습니다. 설계 10.9 의 "Git Fetch 금지" 와 "Dry-run 결과는 실행 가능성을 보장하지 않는다" 에 따른 변경 전부터의 동작이고, 이번 완료 기준 밖이라 그대로 둡니다.
