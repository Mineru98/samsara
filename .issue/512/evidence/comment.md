## 작업 요약

- 실행별 리뷰 결과의 finding 경로와 줄 범위를 리뷰 대상 커밋의 실제 파일과 대조합니다.
- 대상 커밋에서 삭제된 파일을 지적하면 merge-base 의 파일과 줄로 검증합니다. 같은 경로가 디렉터리로 바뀐 경우(파일→디렉터리 분리)도 삭제로 봅니다.
- 검증에 실패한 결과는 `finish-fallback` 에서 `failed` 가 되고, `record` 는 exit 2 로 끝나 기존 `review.json` 을 덮어쓰지 않습니다.

## 변경 전후

- 변경 전에는 issue 대상 결과의 시작 줄·끝 줄·category 형식만 검사했습니다. 없는 파일이나 파일 끝을 넘는 줄도 기록됐습니다. 파일 위치 대조는 PR 대상에만 있었습니다.
- 변경 후에는 PR 대상의 `side` 규칙을 그대로 두고, issue 대상도 같은 함수로 대조합니다. 대상 커밋에 경로가 있으면 그 파일을, 없으면 merge-base 의 파일을 봅니다. 결과 스키마는 바뀌지 않습니다.
- 화면이나 성능 변경이 아니어서 스크린샷과 성능 수치 대신 전후 테스트 원본을 증거로 남겼습니다(`.issue/512/evidence/before/`, `.issue/512/evidence/after/`).

## 변경 파일

- `tools/shared/review-runner.mjs`: `validPrFindingLocations` 를 `validFindingLocations` 로 일반화하고 issue 대상 `finish-fallback` 에도 적용
- `skills/issue-review/scripts/review-runner.mjs`, `skills/pr-review/scripts/review-runner.mjs`: 위 공유 모듈의 생성 사본(`scripts/build-shared-modules.mjs`)
- `skills/issue-review/scripts/issue-review.mjs`: 실행별 `record` 가 기록 전에 위치를 대조
- `skills/issue-review/scripts/issue-review.test.mjs`, `skills/issue-review/scripts/review-runner.test.mjs`: 없는 파일·범위 밖 줄·삭제 파일 테스트 추가, 1줄 파일에 2번째 줄을 쓰던 기존 픽스처 수정
- `skills/issue-review/SKILL.md`: finding 위치 규칙 한 문단
- `skills/issue-*/contracts/issue-phase-capability-bundle-v1.json`, `docs/platforms.md`: 생성기로 재생성

## 검증

- RED: 새 테스트 3건이 구현 전에 실패(`before/red-tests.txt`, 55건 중 52 통과·3 실패)
- GREEN: 같은 명령 55건 모두 통과(`after/tests.txt`). 변경 전 기준선은 52건 모두 통과(`before/tests.txt`)
- `node --test skills/issue-review/scripts/*.test.mjs skills/pr-review/scripts/*.test.mjs`: 242건 모두 통과
- 리뷰 보정(파일→디렉터리 전환): 회귀 테스트가 수정 전 `fallback_result_invalid` 로 실패하고, 수정 후 issue-review 테스트 56건 모두 통과
- `sh scripts/release-check.sh` @ `01ea4a5`(origin/main `10e55c0` merge 후): `RELEASE_CHECK=pass`. 전체 `*.test.mjs` 2,547건 중 2,545건 통과, 실패 0건, `pwsh` 미설치로 2건 건너뜀. verify-distribution pass 12, fail 0, not-run 2(T40)(`after/release-check.txt`)
- 독립 코드 리뷰: critical 0건, high 0건, medium 0건, low 2건. 대상 9개 파일 중 `.mjs` 6개를 검토하고 생성 bundle JSON 3개는 생성기 `--check` 통과로 갈음
- 이 리뷰 결과도 새 위치 검증을 통과해 기록됐습니다.
- Linux에서 실행했으며 macOS·Windows는 검증하지 않음

## 남은 이슈

- low 지적 2건은 [#537](https://github.com/Mineru98/samsara/issues/537) 로 넘겼습니다. 위치 검증이 실패 사유(없는 파일·범위 밖 줄과 git 조회 실패)를 구분하지 않는 점, 대상 커밋과 merge-base 의 줄 수가 다를 때 대상 커밋 우선을 직접 확인하는 테스트가 없는 점입니다.
