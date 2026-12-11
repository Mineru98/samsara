## 작업 요약

#531은 먼저 제출한 긴 슬래시 명령이 줄바꿈돼도 현재 입력창 전체를 확인해 Enter를 재전송합니다. 파일명 일부만 확인하면 다른 명령을 제출할 수 있으므로 전체 대조를 유지했습니다.

#533에서는 첫 Enter 뒤 대기가 실패한 다음 에이전트가 늦게 `working`이 되는 경우를 추가로 검증했습니다. 같은 명령이 접힌 채 보이더라도 Enter는 처음 한 번만 전송됩니다. 제품 코드는 바꾸지 않았습니다.

## 변경 전후

- 기준선에서 접힌 입력이 있고 에이전트가 대기 상태면 Enter를 한 번 더 보내며, 출력에만 명령이 남아 있거나 입력이 다르면 재전송하지 않습니다.
- 새 회귀는 접힌 입력이 있어도 뒤늦게 `working`이면 Enter 총 한 번이라는 조건을 확인합니다. 별도 소스 사본에서 이 상태 확인을 빼자 실제 전송 횟수 2, 기대 1로 테스트가 실패했습니다.
- [변경 전 테스트 결과](https://github.com/Mineru98/samsara/blob/main/.issue/533/evidence/before/start-tab.txt) · [변경 후 테스트 결과](https://github.com/Mineru98/samsara/blob/main/.issue/533/evidence/after/start-tab.txt) · [릴리즈 검사](https://github.com/Mineru98/samsara/blob/main/.issue/533/evidence/after/release-check.txt)

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.test.mjs`에 접힌 긴 명령의 늦은 착수 회귀를 추가했습니다.
- `docs/platforms.md`의 Linux 검사 행을 새 테스트 트리 기준으로 재생성했습니다.

## 검증

- `tab-launch.md`의 수동 확인, 중복 제출 금지, `working` 상태 예외를 확인했습니다. 붙여넣기 표지 인용, 쉼표가 붙은 이슈 번호, 만 8일 경계, 상위 링크 확인, 동시 정리, 비슬래시 입력은 #531의 회귀로 확인했습니다.
- 화면 캡처 대신 Herdr 대역을 거친 CLI 실행 결과와 전송 횟수를 증거로 남겼습니다. 실제 제품 CLI 인증은 사용하지 않았습니다.
- 독립 리뷰에서 차단 지적은 없었습니다.

- 집중 테스트 119건 → 120건. 추가한 테스트를 포함해 모두 통과했습니다.
- `release-check`에서 2,716건 중 2,714건이 통과했습니다. PowerShell이 없는 환경에서 2건을 건너뛰었고 실패는 없었습니다. 공통 파일, 단계 계약, 플랫폼 표, 배포 검사도 통과했습니다.

## 남은 이슈

- 새 테스트는 화면을 읽는 도중 `idle`에서 `working`으로 바뀌는 시점 차이와 stdout의 `working` 표기는 별도로 단언하지 않습니다. 종료 코드와 Enter 전송 횟수를 단언합니다.
