## 작업 요약

children 배치에서 `.gitignore` 에 `.issue` 블록이 아직 없을 때 `issue-start worktree --dry-run` 이 워크트리 경로 무시 검사를 건너뛰던 문제를 고쳤습니다. 이제 dry-run 도 "블록을 더한 뒤의 상태" 로 판정하므로, 하위 `.gitignore` 의 negation 규칙이 있으면 실제 실행처럼 실패합니다. dry-run 은 여전히 저장소·HOME 에 아무것도 쓰지 않습니다.

판정은 새 함수 `isIgnoredWithBlock(root, relPath)` 가 합니다. 블록이 있으면 지금 저장소에서 `git check-ignore` 를 그대로 돌립니다. 블록이 없으면 `os.tmpdir()` 의 임시 작업 트리에 "루트 `.gitignore` + 블록" 과 경로상의 하위 `.gitignore` 를 두고, 실제 git 디렉터리로 `check-ignore` 를 돌린 뒤 임시 폴더를 지웁니다. gitignore 우선순위(하위 negation, `info/exclude`, 전역 exclude)는 git 이 직접 판정합니다. `cmdWorktree` 는 dry-run 과 실제 실행 모두 이 함수 하나로 검사합니다.

UI 가 없는 CLI 변경이라 화면 캡처 대신 재현 출력과 테스트 출력을 증거로 남깁니다.

## 변경 전후

조건은 children 배치, 루트 `.gitignore` 에 블록 없음, `.issue/worktrees/.gitignore` = `!*` 입니다. 격리 저장소와 임시 HOME 에서 같은 스크립트를 돌렸습니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| dry-run exit | 0 | **1** |
| 실제 실행 exit | 1 | 1 |
| 판정 일치 | false | **true** |
| dry-run 전후 파일·ref·홈 설정 동일 | true | true |

결정적 출력이라 1회 실행입니다. 원본: [before/negation-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/before/negation-repro.txt), [after/negation-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/negation-repro.txt), 재현 스크립트 [negation-repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/negation-repro.mjs) (`node negation-repro.mjs <issue-start.mjs 경로>`).

## 변경 파일

- `tools/shared/issue-common.mjs` (원본)와 `skills/{issue-create,issue-end,issue-merge,issue-start}/scripts/issue-common.mjs` (빌드 사본). `isIgnoredWithBlock`, `hasIgnoreBlock` 추가. 심볼릭 링크인 `.gitignore` 는 git 처럼 읽지 않고, 경로 중간 디렉터리가 링크면 지금 저장소에 그대로 묻습니다. `detectBase` 와 프로젝트 설정 주석의 `~/.issue-plugin/settings.json` 을 실제 경로 `~/.issue/settings.json` 으로 고쳤습니다(legacy 경로를 설명하는 주석은 그대로).
- `skills/issue-start/scripts/issue-start.mjs`. children 분기의 `blockPending` 건너뛰기를 없애고 `isIgnoredWithBlock` 으로 검사합니다.
- `skills/issue-start/scripts/issue-start-dryrun.test.mjs`. negation, 루트 `.gitignore` 심볼릭 링크, `.issue` 심볼릭 링크 세 테스트를 추가했습니다.
- `skills/{issue-end,issue-merge,issue-start}/contracts/issue-phase-capability-bundle-v1.json`. closure 해시만 재생성했습니다.

## 검증

완료 기준별로 확인했습니다.

- [x] 블록 없는 children 배치 + 하위 `.gitignore` negation 저장소에서 dry-run 이 실제 실행과 같은 결과(실패)를 내는 테스트가 있습니다. 수정 전 코드에서 실패, 수정 후 통과를 확인했습니다.
- [x] 같은 테스트에서 dry-run 전후 파일 목록·내용, `git for-each-ref`, `git worktree list`, 홈 디렉터리가 같습니다(T41). 임시 판정 폴더는 `os.tmpdir()` 에 만들고 지웁니다. 테스트 뒤 `issue-ignore-*` 잔여 0개입니다.
- [x] 주석이 존재하는 경로(`~/.issue/settings.json`, 코드의 `SETTINGS_PATH`)만 가리킵니다.
- [x] 기존 테스트 350/350 통과, `sh scripts/check-shared.sh` 10개 원본·33개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` closure 56/56·사본 3개 일치 ([checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/checks.txt), [dry-run 테스트 출력](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/after/issue-start-dryrun-tests.txt)).

코드 리뷰(issue-review, 분리된 서브에이전트)는 세 차례 했습니다. 1차 medium 1·low 3, 2차 medium 1·low 1 을 고쳤습니다. 루트 `.gitignore` 가 심볼릭 링크면 dry-run 이 링크 대상 파일을 고치던 문제와, 경로 중간 링크에서 판정이 갈리던 문제입니다. 최종 3차는 critical 0 / high 0 / medium 0 / low 2 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/273/evidence/review.json)).

이슈 코멘트는 0건이었습니다. 근거는 docs/architecture/0.4.0 의 07 B, 09 R-09, 13 Phase 1A, 설계 10.9 Dry-run 계약입니다.

## 남은 이슈

최종 리뷰 low 2건과 리뷰가 확인한 기존 차이 1건입니다. 완료 기준과 직접 관련이 없어 이번 변경에서는 고치지 않았습니다.

- 경로상의 하위 `.gitignore` 가 파일이 아니라 디렉터리면 dry-run 이 EISDIR 로 끝나고, 실제 실행은 git 이 건너뛰어 성공합니다. 일반 파일만 옮기면 풀립니다.
- 루트 `.gitignore` 심볼릭 링크 테스트는 두 종료 코드가 같은지만 봅니다. 실제 실행이 실패하는지도 단언하면 둘이 함께 잘못 성공하는 회귀를 잡습니다.
- 워크트리 경로가 이미 있으면 dry-run 은 성공하고 실제 실행은 "경로가 이미 존재한다" 로 실패합니다. 무시 검사와 무관하게 변경 전부터 있던 차이입니다.
