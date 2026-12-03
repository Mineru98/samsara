## 작업 요약

Linux aarch64에서 PowerShell 7.7.0을 사용해 경로 테스트를 실행하고 README 플랫폼 표에 결과를 기록했습니다.

## 검증

- Ubuntu 24.04.5, Node.js v24.22.1, Git 2.43.0, 기준 커밋 `1c7d00f`.
- `SAMSARA_TEST_PWSH`로 PowerShell을 지정해 `node --test --test-reporter=tap skills/gh-setup/scripts/gh-env.test.mjs`를 실행했습니다. 테스트 결과는 46건 통과, 실패 0, skip 0입니다.
- PowerShell 폴백 테스트 3건을 이름으로 선택해 별도로 실행했습니다. 3건 통과, 실패 0, skip 0입니다. 이 중 두 건은 실제 PowerShell 프로세스를 실행합니다.
- 전체 테스트 1,224건 중 1,214건 통과, 실패 0, skip 10입니다. skip 10건은 Worktrunk 미설치 때문입니다. 배포 검사는 pass 11, fail 0, not-run 2이며 미실행 항목은 macOS와 Windows T40입니다. `node scripts/platform-table.mjs --check`가 통과했습니다.
- 코드 리뷰 도구는 문서만 변경되어 리뷰할 코드 파일이 없어 건너뛰었습니다.
- 실행 결과를 기록하는 작업이라 화면 캡처는 생략했습니다.

## 남은 이슈

- macOS 및 Windows 실기기가 없어 해당 운영체제에서 릴리즈 검사를 실행하지 못했습니다. 후속 작업은 #417입니다.
