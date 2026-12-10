## 작업 요약

`issue-review record`가 입력 순서상 처음 실패한 리뷰 지적의 번호, 위치, 사유를 알려 줍니다. 이제 파일이나 줄 번호를 고쳐야 하는 경우와 Git 조회를 다시 시도해야 하는 경우를 구분할 수 있습니다.

## 변경 전후

| 입력 | 변경 전 (`8c239d91`) | 변경 후 (`4ebe39ef`) |
| --- | --- | --- |
| `VERSION` 1행 | `true` | `ok: true` |
| 없는 파일 | `false` | `missing_file` |
| `VERSION`의 마지막 줄을 넘는 2행 | `false` | `line_out_of_range` |
| 존재하지 않는 커밋 조회 | `false` | `git_lookup_failed` |

같은 경로의 3행을 지적했을 때, 대상 커밋에서 파일이 1행에서 3행으로 늘면 유효합니다. 반대로 3행에서 1행으로 줄면 기준 커밋에 3행이 남아 있어도 거부합니다. 대상 커밋에서 파일이 삭제된 경우에는 기존처럼 기준 커밋의 줄을 확인합니다.

## 변경 파일

- `tools/shared/review-runner.mjs`와 `issue-review`·`pr-review`의 `review-runner.mjs` 복사본에서 위치 검증 실패 사유를 구분합니다.
- `skills/issue-review/scripts/issue-review.mjs`가 첫 실패를 표시합니다. 같은 폴더의 `review-runner.test.mjs`가 대상 커밋 우선 규칙, 오류 구분, 보고 순서를 검증합니다.
- `issue-start`, `issue-end`, `issue-merge`의 계약 파일에 갱신된 모듈 해시를 반영했습니다.

## 검증

- 변경 전에는 회귀 테스트 4건이 모두 실패했습니다. 구현 후 리뷰 관련 두 테스트 파일에서 60건이 통과했고, 구현 커밋 `4ebe39ef`에서 다시 실행해도 60건 통과, 실패·건너뜀 0건이었습니다.
- 최종 테스트는 Git 조회 실패와 시간 초과(`git_timeout`)를 파일 부재와 구분했습니다. 심볼릭 링크, 바이너리, 1 MiB 초과 파일, UTF-8이 아닌 파일의 사유도 각각 확인했습니다. 기존 형식의 `review.json`을 읽는 테스트도 통과했습니다.
- 최종 독립 리뷰는 변경 파일 8개를 모두 검토했고 지적은 0건입니다. `issue-review check`에서 리뷰 대상과 `HEAD`가 일치했습니다. 공유 모듈·계약 복사본 검사와 `git diff --check`도 통과했습니다.

증거는 `.issue/537/evidence/`에 있습니다. `before/locations.txt`와 `after/locations.txt`는 네 입력의 실제 반환값을 비교합니다. `before/regression-red.txt`와 `after/regression-green.txt`는 회귀 테스트 결과를, `review.json`은 최종 독립 리뷰 결과를 담고 있습니다.

## PR #551 보정 검증

`before/record-contract.txt`와 `after/record-contract.txt`는 실제 CLI에서 같은 세 입력을 실행한 결과입니다. 수정 전에는 모두 exit 2였고 stdout이 비었습니다. 수정 후에는 없는 파일은 exit 2, Git 장애는 exit 3이며 stdout의 `REVIEW_RECORD_ERROR`로 조회 실패와 시간 초과를 구분합니다. 같은 token으로 재시도해 성공했습니다. 통합 커밋 `f0d11473`의 독립 검토에서는 MAJOR와 과거 LOW가 모두 해소됐습니다.

`dc966895`에서 `sh scripts/release-check.sh`가 통과했습니다. 전체 2,586건 중 2,584건 통과, 실패 0건이며 `pwsh`가 없어 2건을 건너뛰었습니다. 공유 모듈·계약 사본·플랫폼 표·배포 검사도 모두 통과했습니다.

## 이전 검증 기록

남은 리뷰 지적은 없습니다. `85f029ee`에서 `sh scripts/release-check.sh`가 통과했습니다. 전체 2,551건 중 2,549건 통과, 실패 0건이며 `pwsh`가 없어 2건을 건너뛰었습니다. 공유 모듈, capability bundle, 플랫폼 표 및 배포 검사도 통과했습니다.
