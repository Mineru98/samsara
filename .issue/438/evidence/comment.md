## 작업 요약

`git.provider` 를 적지 않은 상태에서 `wt` 실행 파일은 있는데 `--version` 이 실패하면(0 이 아닌 exit, 시간 초과), 이제 사유 한 줄을 남기고 native 로 대체합니다. 지금까지는 이 경우를 "wt 없음" 과 똑같이 보고 아무 출력 없이 넘어갔습니다.

Worktrunk 감지 결과에 `installed` 를 더했습니다. 실행 파일이 없거나 Worktrunk 가 아닌 출력으로 성공하면 false, `--version` 이 실패하면 true 입니다. 미설정일 때 조용히 넘어가는 조건을 `!available` 에서 `!installed` 로 바꿨습니다. `issue-merge` cleanup 은 실행 전에 native 로 대체했으면 그 사유를 결과의 `providerFallback` 에 남깁니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![Provider 선택 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/438/evidence/before/provider-selection.webp) | ![Provider 선택 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/438/evidence/after/provider-selection.webp) |

빨간 박스가 바뀐 행입니다. "미설정 + 깨진 wt" 가 전에는 출력이 없었고, 이제 사유 한 줄과 `PROVIDER=native` 를 내며 exit 0 입니다. 나머지 7행(wt 없음, Worktrunk 아닌 wt, 버전 미달, 정상 wt, 명시 auto·worktrunk·native)은 전후가 같습니다.

- 원본: [before/provider-selection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/before/provider-selection.txt) · [after/provider-selection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/after/provider-selection.txt)
- 세션 점검 hook: 깨진 `wt` 는 전후 모두 `unknown` 으로 기록만 되고 안내가 없습니다 — [before](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/before/check-cli-hook.txt) · [after](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/after/check-cli-hook.txt)
- cleanup 대체 사유: [cleanup-fallback.txt](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/after/cleanup-fallback.txt)

## 완료 기준 대조

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| 미설정 + `--version` 이 실패하는 `wt` 에서 `worktree --dry-run` 이 사유 한 줄과 `PROVIDER=native`, exit 0 | 충족 | after 표 2행 |
| 미설정 + `wt` 없음, 미설정 + Worktrunk 아닌 `wt` 는 출력 없이 native | 충족 | after 표 1·3행, 전후 같음 |
| cleanup 은 대체 사유를 결과에 남기고, hook 은 깨진 `wt` 를 `unknown` 으로 기록만 하고 안내하지 않는다 | 충족 | cleanup 은 dry-run 과 실행 결과의 `providerFallback.errorCode = PROVIDER_UNAVAILABLE`. hook 은 기존 로직이 이미 맞아 코드는 바꾸지 않고 테스트만 추가 |
| 세 경우를 테스트로 추가하고 wt 있는/없는 장비 양쪽에서 통과 | 충족 | `#438` 테스트 4개 추가. 회귀는 wt 있음 912/912, wt 없음 902 통과·10 건너뜀, 나머지 16개 379 통과·2 건너뜀 — [regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/after/regression.txt) |

## 변경 파일

- `tools/shared/worktree-provider.mjs` — `detectWorktrunk` 의 `installed`, `selectProvider` 의 미설정 조용한 분기 (사본 2개는 `build-shared-modules.mjs` 로 재생성)
- `skills/issue-merge/scripts/issue-merge.mjs` — cleanup dry-run·실행 결과에 `providerFallback` (대체가 없으면 키를 넣지 않음)
- 테스트: `worktree-provider.test.mjs`, `issue-start-worktree.test.mjs`, `issue-merge-cleanup.test.mjs`, `check-cli.test.mjs`
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` — 바뀐 파일의 바이트 지문 재생성

## 검증

- 위 회귀, `build-shared-modules.mjs --check`, `build-phase-capability-bundle.mjs --check` 통과
- 코드 리뷰(issue-review, 분리된 서브에이전트): critical 0 / high 0 / medium 0 / low 4 — [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/438/evidence/review.json)

## 남은 이슈

리뷰가 남긴 low 지적 4건입니다. 이번에는 고치지 않았습니다.

- `providerFallback` 은 명시한 `git.provider: auto` 가 대체될 때도 cleanup 결과에 붙습니다. 키가 하나 늘어날 뿐이고 기존 값과 테스트는 그대로입니다.
- cleanup 이 승인 대기 등으로 멈추는(held) 출력에는 대체 사유가 실리지 않습니다. dry-run 과 최종 결과에만 있습니다.
- 실행 권한이 없는 `wt` 파일(EACCES)이나, `--version` 을 거부하고 0 이 아닌 값으로 끝나는 다른 `wt` 도구도 "깨진 Worktrunk" 로 보고 사유를 냅니다. 이슈의 정의(0 이 아닌 exit 는 깨진 wt)와는 맞습니다.
- 사유 문구가 exit 1 이든 시간 초과든 모두 "wt 를 실행하지 못했다" 입니다. 이슈가 명시 모드의 출력을 바꾸지 말라고 정해 두어서 문구는 그대로 두었습니다. 원인(exit code, 시간 초과, stderr 첫 줄)을 넣으려면 명시 모드 출력도 함께 바뀌므로 따로 정해야 합니다.
