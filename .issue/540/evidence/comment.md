## 작업 요약

`pr-review`의 라우팅 보류 회귀를 호스트의 `claude`와 `bwrap` 설치 여부와 무관하게 검증한다. 실행 코드는 바꾸지 않았다.

## 변경 전후

- 변경 전에는 fallback 재확인을 제거해도 호스트 PATH가 비어 있으면 기존 테스트가 통과했다.
- 변경 후에는 임시 실행 파일로 fallback 선택 지점에 도달한 뒤 endpoint를 바꾼다. 보류 사유와 fallback 미호출을 확인한다.
- 새 테스트는 가짜 `claude`가 실행 가능하고 `bwrap`만 없는 상태에서 보류 사유, 승인·runner 미호출, 공유 예약 해제를 확인한다.

## 검증

- Git만 노출한 호스트 PATH에서 회귀 2개가 통과했다. 임시 사본에서 해당 조건을 각각 제거하자 두 테스트가 실패했다.
- ``env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE node --test skills/pr-review/scripts/herdr-review.test.mjs skills/pr-review/scripts/pr-review.test.mjs``. 107개 통과, 실패와 건너뜀 없음.
- 전체 `release-check`의 테스트 2,599개가 통과했다. 실패는 없었고 PowerShell이 없어 2개를 건너뛰었다. 공유 모듈, 계약 번들, 배포 검사는 통과했다. 플랫폼 표 검사만 코드 트리 기록 불일치로 실패했다.
- `node scripts/platform-table.mjs`로 `docs/platforms.md`의 저장소 검사 행을 재생성했다. 재측정의 테스트 2,599개가 통과했고 `node scripts/platform-table.mjs --check`로 새 기록을 확인했다.
- 독립 리뷰는 테스트 두 파일을 검토했다. 남은 지적은 없다.
- 화면을 바꾸지 않아 이미지 대신 `.issue/540/evidence/before/routing.txt`와 `.issue/540/evidence/after/routing.txt`에 전후 결과를 남겼다.

## 남은 이슈

없음. 기존 fixture는 실행 가능한 임시 경로가 필요하다. `noexec` 임시 경로에서는 테스트가 잘못 통과하는 대신 전제 검사에서 실패한다.
