# 전체 회귀 및 릴리스 검사

Linux 기준 커밋 `9632991309846f76399aead49ef74af575b35827`에서 `sh scripts/release-check.sh`를 실행했다. 종료 코드는 0이고 최종 판정은 `RELEASE_CHECK=pass`였다.

전체 2,586개 중 2,584개 통과, 실패 0개, 건너뜀 2개다. 두 항목은 `pwsh`가 없어 실행하지 못한 PowerShell 검사다. `check-shared`, `capability-bundle`, `platform-table`, `verify-distribution`은 모두 종료 코드 0이었다.
