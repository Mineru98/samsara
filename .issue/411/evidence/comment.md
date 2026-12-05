## 작업 요약

릴리즈 검사 프로세스에 SIGINT 또는 SIGTERM을 직접 보내면 실행 중인 테스트 프로세스 그룹을 종료하고 임시 TAP 디렉터리를 정리합니다. 지정한 TAP 디렉터리는 보존합니다.

## 변경 전후

수정 전 실제 신호를 보낸 두 테스트는 스크립트가 제때 종료되지 않아 실패했습니다. 수정 후 두 신호에서 종료 코드 130 또는 143, 테스트 프로세스 종료, 임시 디렉터리 삭제를 확인했습니다. SIGTERM을 무시하는 테스트 프로세스도 종료하도록 검증했습니다.

## 변경 파일

- `scripts/release-check.sh`: 신호를 받으면 실행 중인 테스트 감독 프로세스를 종료하고 기다립니다.
- `scripts/release-check-run-test.mjs`: 테스트를 별도 프로세스 그룹으로 실행하고 신호를 받으면 그룹을 종료합니다.
- `scripts/release-check.test.mjs`: 실제 직접 신호와 프로세스 정리를 검증합니다.

## 검증

- Linux aarch64에서 dash, Bash, BusyBox sh로 관련 테스트 각각 8개 통과.
- 독립 코드 리뷰: critical, high, medium, low 모두 0건.
- `sh scripts/release-check.sh`: 회귀 테스트 1,226개 중 실패 0개, 건너뜀 12개. 공유 모듈, capability bundle, 배포 검사는 통과했으나 플랫폼 표에 기록된 코드 트리 값이 현재 코드와 달라 플랫폼 표 검사는 실패했습니다. 전체 종료 코드는 1입니다.

## 남은 이슈

- 실제 macOS·Windows, PowerShell, Worktrunk 환경 검증은 #418에 기록했습니다.

증거는 `main` 의 [`.issue/411/evidence/`](https://github.com/Mineru98/samsara/tree/main/.issue/411/evidence) 에 있습니다. 화면 변경이 없어 이미지 캡처는 생략했습니다.
