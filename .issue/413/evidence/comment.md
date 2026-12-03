## 작업 요약

Python CLI에서 숫자 목록 원소를 JavaScript 숫자 문자열 형식으로 출력하도록 수정했습니다.

## 변경 전후

`{"schemaVersion":1,"downloaders":[1.0]}`의 `plan --os macos` 출력에서 변경 전 Node는 `다운로더 1`, Python은 `다운로더 1.0`을 표시했습니다. 변경 후 회귀 검사에서 두 출력이 `다운로더 1`로 일치했습니다. 화면 변경이 아니므로 이미지 캡처는 생략했습니다.

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py`: 숫자 문자열 변환을 조정했습니다.
- `skills/gh-setup/scripts/gh-env.test.mjs`: 세 CLI 명령의 숫자 경계값 출력을 비교합니다.

## 검증

- 변경 전 회귀 검사는 `1.0` 출력 차이로 실패했고 변경 후 통과했습니다.
- `node --test skills/gh-setup/scripts/gh-env.test.mjs`: 45개 통과, 2개 건너뜀. PowerShell이 기본 경로에 없어 관련 테스트를 건너뛰었습니다.
- 별도 코드 리뷰: critical, high, medium, low 지적 모두 0건입니다.

## 남은 이슈

- 실제 macOS와 Windows에서의 릴리스 검사는 [#417](https://github.com/Mineru98/samsara/issues/417)에서 진행합니다.
