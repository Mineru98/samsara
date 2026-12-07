## 작업 요약

주석과 인용 heredoc 뒤의 직접 이슈 등록을 감지하고 실패하거나 실행되지 않은 `cd`를 경로에 반영하지 않도록 수정했습니다. 잘못된 입력과 설정은 명령을 허용하면서 민감한 값을 제외한 진단을 남깁니다.

## 변경 전후

Bash 실행 결과와 hook 판정을 같은 입력으로 비교했습니다. 변경 전에는 heredoc과 세 가지 `cd` 사례에서 판정이 잘못됐고 JSON 오류의 진단이 없었습니다. 변경 후에는 해당 사례가 기대대로 판정되고 JSON 오류에 진단이 출력됐습니다. 화면 변경이 없어 이미지 캡처는 생략했습니다.

## 변경 파일

- `hooks/issue-create.mjs`, `hooks/hooks.json`: 명령 검사와 오류 처리.
- `skills/issue-create/scripts/issue-create.test.mjs`: 회귀 테스트.
- `docs/security.md`: 검사 범위와 한계.

## 검증

- `node --test skills/issue-create/scripts/issue-create.test.mjs`: 56개 통과.
- `sh scripts/release-check.sh`: 실행 중입니다.
- 독립 리뷰는 사용자가 하위 세션을 금지하여 건너뛰었습니다.

## 남은 이슈

- hook은 전체 셸을 해석하는 보안 경계가 아닙니다.
