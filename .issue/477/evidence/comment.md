## 작업 요약

Node 기본 테스트 탐색에 걸리던 릴리즈 실행 도우미의 이름을 `release-check-runner.mjs`로 바꿨습니다. 릴리즈 검사와 테스트 fixture의 호출 경로도 함께 바꿨습니다. 도우미의 실행 및 신호 처리 코드는 변경하지 않았습니다.

## 변경 전후

- 변경 전 `node --test scripts/release-check-run-test.mjs`는 `Could not find 'undefined'`를 출력하고 종료 코드 1로 실패했습니다.
- 변경 후 인자 없는 `node --test`는 종료 코드 0으로 끝났습니다. 테스트 1,595건 중 1,593건이 통과하고 2건이 건너뛰어졌습니다.
- 화면 변경이 아니므로 스크린샷 대신 명령 출력 발췌를 `evidence/before/repro.txt`와 `evidence/after/repro.txt`에 남겼습니다.

## 변경 파일

- `scripts/release-check-run-test.mjs` → `scripts/release-check-runner.mjs`
- `scripts/release-check.sh`
- `scripts/release-check.test.mjs`

## 검증

- `node --test scripts/release-check.test.mjs`: 10건 통과. SIGINT와 SIGTERM 검증 포함.
- `node --test`: 종료 코드 0, 실패 0, 건너뜀 2.
- `sh scripts/release-check.sh`: `RELEASE_CHECK=pass`, 종료 코드 0. 추적된 `*.test.mjs` 71개 파일 모두 종료 코드 0을 확인했습니다.
- 배포 구성 검사: 12건 통과, 실패 0건, 미실행 2건. 실제 마켓플레이스 설치와 macOS·Windows 실행은 수행하지 않았습니다. PowerShell이 없어 관련 테스트 2건은 건너뛰었습니다.
- 독립 코드 리뷰: 대상 3개 파일, 지적 없음.

## 남은 이슈

없음.
