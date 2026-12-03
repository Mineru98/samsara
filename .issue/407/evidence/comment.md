## 작업 요약

- TAP 출력의 상대 경로를 실행 위치 기준으로 처리하고, Git 저장소 밖 실행과 미추적 테스트 파일을 오류로 처리했습니다.
- 임시 TAP 폴더를 신호 종료 시 정리하고 TODO 건수를 집계했습니다.
- Linux aarch64 실측 결과로 README 플랫폼 표를 갱신했습니다.

## 검증

- `node --test scripts/release-check.test.mjs`: 4건 통과. 변경 전에는 상대 경로와 미추적 테스트 검증이 실패했습니다.
- `sh scripts/release-check.sh`: 전체 1,220건 중 통과 1,208건, 실패 0건, skip 12건. 공통 모듈 검사, capability bundle, 배포 검사는 통과했습니다. 당시 플랫폼 표 지문이 갱신 전이어서 전체 종료 코드는 1이었습니다.
- `node scripts/platform-table.mjs`: 별도 실측으로 전체 테스트와 배포 검사 통과 후 README를 갱신했습니다. `node scripts/platform-table.mjs --check`도 통과했습니다.
- 변경 전 전체 검사도 실행 중 작업 커밋이 생겨 플랫폼 표 지문 검사가 실패했습니다. 변경 전 테스트는 1,216건 중 실패 0건, skip 12건이었습니다.
- 테스트 원본은 이 브랜치의 `.issue/407/evidence/before/`와 `after/`에 있습니다. 화면 변경이 없어 이미지 캡처는 생략했습니다.

## 남은 이슈

- macOS, Windows 및 PowerShell 실환경 검증: #410 (`version:0.4.3`).
- 스크립트 PID에만 신호를 보낼 때 자식 종료까지 정리가 지연되는 문제: #411 (`version:0.4.3`). 터미널에서 프로세스 그룹에 보내는 Ctrl+C는 테스트했습니다.
