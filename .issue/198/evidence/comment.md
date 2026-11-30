## 작업 요약

`issue-start worktree --dry-run` 이 계획을 출력하기 전에 파일을 쓰던 문제를 고쳤습니다. dry-run 여부를 `persist` 플래그 하나로 `detectBase`·`readIssueSettings`·`getWorktreeLayout` 에 넘겨, 기본 브랜치 기록·legacy 설정 이관·`.gitignore` 블록 추가는 실제 실행에서만 일어납니다. 기본값이 `persist: true` 라 issue-end·issue-merge 등 다른 호출부의 동작은 그대로입니다.

UI 가 없는 CLI 변경이라 화면 캡처 대신 재현 출력과 테스트 출력을 증거로 남깁니다.

## 변경 전후

[07 Gap B](https://github.com/Mineru98/samsara/blob/main/docs/architecture/0.4.0/07-gap-analysis.md) 의 다섯 시나리오를 격리 저장소와 임시 HOME 에서 같은 스크립트로 돌렸습니다. 값은 dry-run 전후로 바뀐 스냅샷 항목 수입니다(작업 트리 파일·내용, `git status --porcelain --ignored`, `git for-each-ref`, HOME 파일·내용, 상위 디렉터리 목록).

| 시나리오 | exit (전 → 후) | 전 | 후 |
| --- | ---: | ---: | ---: |
| ① sibling, 무시 블록 커밋됨, baseBranch 미기록 | 0 → 0 | 2 (`.issue/settings.json` 생성) | **0** |
| ② children, `.gitignore` 블록 없음 | 0 → 0 | 2 (`.gitignore` 생성) | **0** |
| ③ ② 를 한 번 더 dry-run | 0 → 0 | 2 (`.gitignore` + `.issue/settings.json`) | **0** |
| ④ legacy `~/.issue-plugin/settings.json` 만 있는 HOME | 0 → 0 | 3 (`~/.issue/settings.json` 이관 포함) | **0** |
| ⑤ layout 미결정 | 2 → 2 | 2 (`.issue/settings.json` 생성) | **0** |
| 합계 | | 11 | **0** |

stdout 키(`WORKTREE_PATH`, `WORKTREE_DISPLAY`, `BRANCH`, ⑤ 는 `WORKTREE_LAYOUT_UNSET`)와 exit code 는 전후 같습니다. 결정적 출력이라 1회 실행입니다. 원본: [before/dry-run-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/198/evidence/before/dry-run-repro.txt), [after/dry-run-repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/198/evidence/after/dry-run-repro.txt), 재현 스크립트 [dry-run-repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/198/evidence/dry-run-repro.mjs) (`node dry-run-repro.mjs <issue-start.mjs 경로>`).

## 변경 파일

- `skills/{issue-create,issue-end,issue-merge,issue-start}/scripts/issue-common.mjs` (네 사본 동일). `readIssueSettings({ persist })` 는 `persist: false` 면 legacy 를 옮기지 않고 그 자리에서 읽습니다. `detectBase(..., { persist })` 는 `persist: false` 면 `recordBaseBranch` 를 건너뜁니다. `getWorktreeLayout`·`getDefaultBaseBranch` 는 옵션을 그대로 넘깁니다.
- `skills/issue-start/scripts/issue-start.mjs`. `cmdWorktree` 가 `persist = !opts.dryRun` 을 한 번 정해 넘깁니다. children 배치의 dry-run 은 `.gitignore` 를 쓰지 않고, 블록이 없으면 실제 실행이 추가할 것이라고 stderr 로 알립니다. 블록이 있는데도 무시되지 않으면 실제 실행과 같이 실패합니다.
- `skills/issue-start/scripts/issue-start-dryrun.test.mjs` (신규, T41).
- `skills/{issue-end,issue-merge,issue-start}/contracts/issue-phase-capability-bundle-v1.json`. closure 해시만 재생성했습니다.

## 검증

완료 기준별로 확인했습니다.

- [x] 세 상태(기본 브랜치 미기록 / children + `.gitignore` 블록 없음 / legacy 설정만 있는 HOME) 각각에서 dry-run 을 두 번 돌린 전후의 파일 목록·내용, `git for-each-ref`, `git worktree list`, 홈 디렉터리가 같음을 테스트로 검증합니다(T41). 이 3건은 수정 전 코드에서 실패하고 수정 후 통과하는 것을 확인했습니다.
- [x] dry-run 이 아닌 실행은 `.issue/settings.json` 에 `baseBranch` 기록, `.gitignore` 블록 추가, `~/.issue/settings.json` 이관이 일어남을 같은 세 상태에서 테스트로 확인합니다. dry-run 이 알려 준 `WORKTREE_PATH`·`WORKTREE_DISPLAY`·`BRANCH` 가 실제 실행 출력과 같은지도 확인합니다.
- [x] 기존 `issue-start` 테스트 통과. `node --test skills/issue-start/scripts/*.test.mjs` 23/23 ([출력](https://github.com/Mineru98/samsara/blob/main/.issue/198/evidence/after/issue-start-tests.txt)).

추가 회귀 확인입니다.

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 257/257 통과.
- `node scripts/build-phase-capability-bundle.mjs --check` closure 43/43, 사본 3개 일치. `sh scripts/check-shared.sh` 공유 블록 4개 일치.
- 코드 리뷰(issue-review, 분리된 서브에이전트) 9개 파일 검토, critical 0 / high 0 / medium 0 / low 6.

이슈 코멘트는 0건이어서 반영할 기준선 갱신·Risk 매핑 코멘트는 없었습니다. 근거는 docs/architecture/0.4.0 의 07 B, 09 R-09, 13 Phase 1A 첫 행입니다.

## 남은 이슈

리뷰 low 6건입니다. 완료 기준과 직접 관련이 없어 이번 변경에서는 고치지 않았습니다.

- children 배치에서 `.gitignore` 블록이 없으면 dry-run 은 워크트리 경로 무시 검사를 건너뜁니다. 하위 `.gitignore` 의 negation 규칙처럼 드문 경우 dry-run 은 성공하고 실제 실행은 실패할 수 있습니다. #199 의 `planWorktree()` 순수 함수 분리에서 블록을 더한 상태를 계산해 판정하면 풀립니다.
- 블록 존재 판정이 `ensureIgnoreBlock` 안의 판정과 중복됩니다(`hasIgnoreBlock` 같은 공유 함수 후보).
- `readIssueSettings` 의 `persist: false` 분기가 이관 분기와 조건·JSON 파싱을 중복합니다.
- `detectBase` 주석에 `persist` 설명이 없고, 4번 항목이 옛 `~/.issue-plugin` 경로를 가리킵니다(경로 문제는 변경 전부터 있던 것).
- 테스트가 `origin/HEAD` 를 항상 설정해 홈 기본값 폴백(`getDefaultBaseBranch({ persist })`)을 실행하지 않습니다. 재현 스크립트도 같은 조건입니다.
- 테스트 fixture 의 `git init` 두 번은 종료 코드를 확인하지 않습니다.
