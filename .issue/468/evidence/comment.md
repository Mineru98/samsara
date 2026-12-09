## 작업 요약

- PR 리뷰 결과로 관리 라벨의 미리보기를 만들고, 사용자가 승인한 경우에만 개별 라벨을 적용하는 경로를 추가했습니다.
- PR의 base 브랜치·SHA, head SHA, 본문과 연결 이슈 등의 변경을 확인합니다. 관리 대상 외 라벨은 변경하지 않습니다.
- 현재 저장소에는 관리 대상 `risk:*`, `review:*` 라벨이 없습니다. 실제 GitHub 라벨 쓰기는 실행하지 않았습니다.

## 변경 전후

- 변경 전 기준 `13f5e52`: PR 리뷰 테스트 127건 통과. 라벨 적용 경로는 없었습니다.
- 변경 후 기준 `6d5e154`: PR 리뷰 테스트 165건 통과. 테스트는 모의 GitHub 응답과 쓰기를 사용합니다.
- 화면이나 성능 변경이 아니므로 스크린샷과 성능 측정은 해당하지 않습니다.

## 변경 파일

- `skills/pr-review/scripts/pr-labels.mjs` 및 테스트: 미리보기, 승인 후 적용, 충돌과 실패 처리.
- `skills/pr-review/scripts/pr-snapshot.mjs` 및 테스트: base 브랜치 이름과 조회 호스트 확인.
- `skills/pr-review/SKILL.md`: 승인과 재시도 경계, 알려진 제한.
- `docs/platforms.md`: 현 코드 트리의 검사 결과.

## 검증

- `sh scripts/release-check.sh`: 통과. 전체 2,439건 중 2,437건 통과, 실패 0건, `pwsh` 부재로 2건 건너뜀.
- 배포 검사 12개 통과, 실패 0개. 실제 마켓플레이스 설치와 macOS·Windows 실행은 미실행.
- `node scripts/platform-table.mjs --check`, 공유 모듈 검사, capability bundle 검사 통과.
- 테스트 원본은 `before/pr-review-tests.txt`, `after/pr-review-tests.txt` 및 `after/release-check.txt`에 보관했습니다. 릴리즈 로그의 로컬 사용자 경로 두 곳은 가렸습니다.
- 공식 코드 리뷰: critical 0, high 1, medium 1, low 0. 높은 심각도 지적은 아래와 같이 남긴 채 진행하기로 선택했습니다.

## 남은 이슈

- 서로 다른 머신이나 사용자 계정은 로컬 잠금을 공유하지 않습니다. 동시에 적용하면 충돌을 감지해도 같은 축에 관리 라벨이 둘 남을 수 있습니다. 사용자 승인에 따라 이 한계를 남긴 채 진행합니다.
- 프로세스가 강제 종료되면 잠금이 남아 수동 정리가 필요할 수 있습니다.
- GitHub 조회와 쓰기는 원자적이지 않습니다. 쓰기 사이의 PR 또는 외부 라벨 변경은 완전히 차단할 수 없고 부분 적용이 남을 수 있습니다. 혼합 상태의 재시도는 새 미리보기와 새 승인이 필요합니다.
