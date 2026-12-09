## 작업 요약

- `issue-plan register --dry-run`은 버전 라벨 생성 여부와 일반·추적 이슈의 복구 대상을 읽기 전용으로 표시합니다.
- 등록 시 미리보기의 승인값을 요구하고, 승인한 라벨 계획이 바뀌면 원격 쓰기 전에 중단합니다. 실행 중 원격 쓰기 직전에도 상태를 재검사합니다.
- 생성된 이슈의 번호와 URL은 후속 조회 전에 기록해, 조회 실패 시 중복 생성 없이 재개하도록 합니다.
- 신규 이슈를 생성 직후 라벨 스냅샷에 추가합니다. 최종 라벨 확인 전에 완료 상태를 무효화해 저장하고, 확인 결과를 저장합니다.
- 승인 불일치나 라벨 조회 실패로 복구를 확인하지 못한 이슈는 미완료로 표시합니다.

## 변경 전후 재현

- 최초 미리보기 회귀는 수정 전 2건 실패하고 수정 후 8건이 통과했습니다. 출력은 `before/approval-preview-output.txt`, `after/approval-preview.txt`에 있습니다.
- 첫 이슈 생성 실패 후 재개와 승인 검사 후 라벨 삭제 사례는 수정 전 2건 실패하고 수정 후 2건 통과했습니다. 출력은 `before/review-regressions.txt`, `after/review-regressions.txt`에 있습니다.
- 첫 등록 미리보기 후 라벨 삭제와 재개 미리보기 후 복구 대상 변경은 수정 전 2건 실패하고 수정 후 관련 4건이 통과했습니다. 출력은 `before/snapshot-regressions.txt`, `after/snapshot-regressions.txt`에 있습니다.
- 승인 불일치 및 원격 조회 실패 후 완료 상태, 쓰기 직전 라벨 변경, 새 이슈의 라벨 변경 및 생성 직후 조회 실패는 각 `before/`와 `after/`의 대응 로그에 RED와 GREEN을 남겼습니다.
- 생성 직후 조회 실패와 최종 라벨 확인에 관한 새 회귀 5건은 수정 전 모두 실패했습니다. 수정 후 관련 회귀 8건은 모두 통과했습니다.
- 최종 라벨 확인 중 ledger 저장 실패와 강제 중단 회귀는 수정 전 2건 실패하고 수정 후 관련 테스트 8건이 통과했습니다. 무효화 저장 자체의 실패 한계도 별도 테스트로 확인했습니다.
- 테스트는 실제 GitHub를 수정하지 않는 fake `gh` 환경에서 실행했습니다. GitHub의 조회와 쓰기는 원자적이지 않습니다.

## 검증

- 통합 커밋 `cd8c76a8614d6ac2e1ad2bd37fa22af47e8c24c2`의 전체 테스트 `git ls-files -z '*.test.mjs' | xargs -0 node --test`: 1,652건 중 통과 1,650건, 실패 0건, 건너뜀 2건. 요약은 `after/full-tests-current.txt`에 있습니다. 이전 실패 결과는 `after/full-tests.txt`에 보존했습니다.
- 공통 모듈과 배포 번들 일치 검사: `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 코드 커밋 `d08b47036b56c02ea10cc965f7d5e9165adffc9d`의 전체 테스트는 1,655건 중 통과 1,653건, 실패 0건, 건너뜀 2건입니다. 요약은 `after/invalidation-full-tests.txt`에 있습니다.
- 이전 독립 코드 리뷰는 `cd8c76a8614d6ac2e1ad2bd37fa22af47e8c24c2`를 대상으로 했고 High 0건, Medium 1건이었습니다. 후속 코드 변경은 사용자 지시에 따라 추가 리뷰하지 않았습니다. 이전 결과는 `review.json`에 있습니다.

## 남은 이슈

- 코드 커밋 `d08b470` 당시에는 무효화 저장 자체가 실패하면 라벨이 없어도 `status`가 `PLAN_COMPLETE=1`을 출력하는 사례가 있었습니다. 후속 수정은 완료 ledger의 원격 라벨을 다시 확인합니다. 최신 main 통합 트리의 저장 실패·원격 조회 실패·일반 등록 회귀와 전체 테스트 결과는 `after/main-26c6-regressions.txt`에 기록했습니다.
