## 작업 요약

- `agent-launch`의 `--` 뒤에 있는 `--help`가 자식 명령에 전달되는지 검증합니다.
- `phase --request <경로> --help`가 요청을 처리하지 않고 사용법을 출력하는지 검증합니다.

## 변경 근거

기존 구현을 유지하고 `scripts/cli-usage.test.mjs`와 `skills/issue-start/scripts/issue-agent-launch.test.mjs`에 회귀 테스트를 추가했습니다. 화면이나 성능 변경이 없으므로 캡처와 성능 측정은 생략했습니다.

## 검증

- 변경 전 `node --test scripts/cli-usage.test.mjs`: 23개 통과.
- 변경 후 두 관련 테스트 파일: 30개 통과.
- `node --test`: 1,206개 통과, 실패 0개, 12개 건너뜀. Worktrunk가 없어 10개, PowerShell이 없어 2개를 실행하지 못했습니다.
- 별도 코드 리뷰: critical, high, medium, low 지적 모두 0개.

## 남은 이슈

없음.
