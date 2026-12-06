## 작업 요약

`git.provider` 를 어느 설정 파일에도 적지 않으면 이제 `auto` 로 동작합니다. `wt` 를 쓸 수 있으면 Worktrunk 를 쓰고, `wt` 가 아예 없으면 지금처럼 아무 출력 없이 `git worktree` 를 씁니다. `wt` 는 있는데 쓸 수 없으면(버전 미달 등) 실행 전에 native 로 대체하고 사유를 한 줄 남깁니다. `native` 를 명시하면 `wt` 를 찾지 않고, 명시한 `auto`·`worktrunk` 는 동작이 같습니다.

`issue-start` 의 워크트리 생성, `issue-merge` 의 cleanup, 세션 시작 점검 hook 이 같은 기준을 씁니다. `resolveSetting` 의 `source === 'default'` 를 `selectProvider({ implicit })` 로 넘깁니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![Provider 선택 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/435/evidence/before/provider-selection.webp) | ![Provider 선택 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/435/evidence/after/provider-selection.webp) |
| ![세션 점검 hook - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/435/evidence/before/check-cli-hook.webp) | ![세션 점검 hook - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/435/evidence/after/check-cli-hook.webp) |

빨간 박스가 바뀐 조건입니다. 나머지 행은 전후가 같습니다.

- 첫 표는 격리 저장소에서 `issue-start.mjs worktree 7 --dry-run` 을 조건별로 돌린 결과입니다. 미설정 + wt 0.83.0 은 출력 없음(native)에서 `PROVIDER=worktrunk` 로 바뀌었습니다. 미설정 + 버전 미달 wt 는 한 줄 사유와 `PROVIDER=native` 를 내고 exit 0 입니다.
- 둘째 표는 세션 시작 점검 hook 결과입니다. 미설정 + wt 없음은 전후 모두 안내가 없습니다. 미설정 + 설치된 wt 가 0.81.0 미만이면 업데이트를 안내합니다.
- 원본: [before/provider-selection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/before/provider-selection.txt) · [after/provider-selection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/provider-selection.txt) · [before/check-cli-hook.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/before/check-cli-hook.txt) · [after/check-cli-hook.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/check-cli-hook.txt)
- before 는 변경 전 커밋 `a700820d`(메인 체크아웃 = 작업 브랜치의 분기점)에서 같은 스크립트로 측정했습니다.

## 완료 기준 대조

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| 미설정 + wt 0.81~0.83 이면 `PROVIDER=worktrunk` 로 wt 가 만들고 경로는 `worktree.layout` 을 따른다 | 충족 | 실제 wt 0.83.0 으로 생성: `PROVIDER=worktrunk`, sibling 경로 `<tmp>/repo-issue-7`, `wt list` 에 등록 — [create-real-wt.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/create-real-wt.txt) |
| 미설정 + wt 없음은 출력·경고 없이 native | 충족 | 첫 표 2행 |
| 미설정 + 쓸 수 없는 wt 는 사유 한 줄 뒤 native, exit 8 아님 | 충족 | 첫 표 3행. 테스트 `#435 git.provider 미설정이면 쓸 수 있는 wt 를 고르고…` |
| `native` 명시는 wt 가 있어도 native, `worktrunk` 명시는 못 쓰면 exit 8 | 충족 | 첫 표 4·6행 |
| `issue-merge` cleanup 이 같은 기준을 쓰고 native 로 만든 기존 워크트리를 정리한다 | 충족 | 실제 wt 로 `git worktree add` 로 만든 워크트리를 미설정 상태에서 `wt remove` 로 지움 — [cleanup-real-wt.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/cleanup-real-wt.txt) |
| `CLEANUP_FORCE_UNSUPPORTED` 안내가 새 기본에서도 맞고 `native` 로 되돌리는 법이 남는다 | 충족 | 안내 문구에 "git.provider 를 native 로 적고", "git.provider 가 없으면 Worktrunk 가 설치된 장비에서는 Worktrunk 가 지운다" 를 넣었고 `verify-and-close.md` 표도 고침 |
| check-cli 가 wt 없는 장비에서 매 세션 안내하지 않는다 | 충족 | 아래 `안내 조건` |
| 관련 테스트가 wt 있는/없는 장비 양쪽에서 통과, 기본 native 전제 테스트 격리 | 충족 | wt 있음 908/908 통과, wt 없음 898 통과·10 건너뜀(실제 wt 가 필요한 `[real]` 테스트), 나머지 16개 파일 379 통과·2 건너뜀 — [tests-with-wt.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/tests-with-wt.txt) · [tests-no-wt.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/tests-no-wt.txt) · [tests-rest.txt](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/after/tests-rest.txt) |
| README·`docs/operations.md`·`docs/migration-0.4.0.md` 갱신 | 충족 | 아래 변경 파일 |

### check-cli 안내 조건

- `git.provider` 를 `worktrunk`·`auto` 로 **적었으면** 지금처럼 wt 가 없거나 낮을 때 안내합니다.
- **적지 않았으면** wt 가 없을 때는 안내하지 않고 기록만 합니다. 설치된 wt 가 0.81.0 미만일 때만 업데이트를 안내합니다. 이때 `issue-start` 는 native 로 대체하면서 사유를 내므로 사용자가 이유를 알 수 있어야 합니다.
- `native` 면 안내하지 않습니다. 설정 파일을 읽지 못하거나 허용되지 않는 값이면 미설정으로 봅니다.

## 변경 파일

- `tools/shared/issue-settings.mjs` — `git.provider` fallback `native` → `auto` (사본 6개는 `build-shared-modules.mjs` 로 재생성)
- `tools/shared/worktree-provider.mjs` — `selectProvider({ implicit })`: 미설정이고 wt 가 없으면 조용한 native 선택 (사본 2개 재생성)
- `skills/issue-start/scripts/issue-start.mjs` — `chooseProvider` 가 `source === 'default'` 를 넘기고, 미설정 대체 경고를 `git.provider 미설정(기본 auto)` 로 표시
- `skills/issue-merge/scripts/issue-merge-guard.mjs` — cleanup 도 같은 `implicit` 전달, `CLEANUP_FORCE_UNSUPPORTED` 안내 보강
- `hooks/check-cli.mjs` — wt 안내 조건(위)
- 테스트: `issue-start-worktree`·`issue-observe`·`issue-start-base`·`issue-start-recovery`·`issue-merge-cleanup`·`check-cli`·`issue-settings` — native 전제 테스트를 장비 wt 와 격리하고 미설정 케이스 추가
- 문서: `README.md`, `docs/operations.md`, `docs/migration-0.4.0.md`, `skills/issue-start/references/worktree.md`, `skills/issue-merge/references/verify-and-close.md`
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` — 바뀐 파일의 바이트 지문 재생성(`build-phase-capability-bundle.mjs`)

## 검증

- 위 테스트 결과(wt 있음·없음 두 조건), `build-shared-modules.mjs --check`, `build-phase-capability-bundle.mjs --check` 통과
- 코드 리뷰(issue-review, 분리된 서브에이전트): critical 0 / high 0 / medium 1 / low 5 — [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/435/evidence/review.json)

## 남은 이슈

리뷰가 남긴 medium·low 지적입니다. 이번 커밋에서는 고치지 않았습니다.

- (medium) `issue-start-worktree.test.mjs` 의 `PATH_WITHOUT_WT` 는 wt 가 든 PATH 폴더를 통째로 뺍니다. wt 가 `/usr/bin`·`/opt/homebrew/bin` 처럼 git·gh 와 같은 폴더에 있으면 git 도 빠져 테스트가 깨질 수 있습니다.
- (low) 미설정의 조용한 native 는 `!found.available` 기준이라, wt 가 있지만 `--version` 이 실패하거나 형식이 다른 경우도 사유 없이 native 로 갑니다.
- (low) Journal 의 `providerSelection` 에 `implicit` 이 남지 않아 미설정과 명시 `auto` 를 나중에 구분할 수 없습니다.
- (low) cleanup 이 native 로 대체할 때(`fellBack`) 사유를 출력하지 않습니다. 기존 `auto` 와 같은 동작인데, 이제 미설정 사용자도 해당됩니다.
- (low) cleanup 의 "미설정 + wt 아예 없음" 테스트가 없습니다.
- (low) `check-cli.mjs` 의 설정 읽기 실패 문구가 "auto 로 보고" 라고 쓰지만 실제로는 미설정으로 취급합니다(설치 안내 없음).
- 이슈 본문의 "기본 auto 대신 설치 시 안내만 하는 쪽" 은 요구사항이 기본 auto 를 정해 두어 그대로 따랐습니다. `docs/architecture/0.4.0/11-adr.md` 의 당시 결정 기록(native 기본)은 이력이라 고치지 않았습니다.
