## 변경 전후

같은 이슈의 열린 PR이나 다른 원격 작업 브랜치가 있으면 새 작업을 만들지 않고 보류합니다. 기존 워크트리는 재사용합니다. 증거 미러는 기존 증거의 소유 브랜치가 다르거나 불명일 때 `EVIDENCE_OWNER_CONFLICT`로 중단하고 원격 SHA를 유지합니다.

## 검증

- Git과 CLI 동작을 검증한 변경으로 화면 캡처는 없습니다. 수정 전 실패는 `before/red.tap`, 미러 보호 결과는 `after/guards.txt`에 남겼습니다.
- `a8067760`에서 `sh scripts/release-check.sh`를 실행했습니다. 전체 2,600건 중 2,598건 통과, 실패 0건, `pwsh` 부재로 2건을 건너뛰었습니다. 결과는 `RELEASE_CHECK=pass`입니다.
- PR #554 보정의 RED와 GREEN, 실제 훅 응답, 조회 실패 재현 방법은 [중복 착수 보류 후 훅 판정](after/duplicate-gate.md)에 기록했습니다. `review.json`은 보정 전 리뷰 기록이며 새 HEAD의 승인이 아닙니다.
