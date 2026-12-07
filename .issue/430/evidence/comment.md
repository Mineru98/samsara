## 작업 요약

주석과 인용 heredoc 뒤의 직접 이슈 등록을 감지하고 실패하거나 실행되지 않은 `cd`를 경로에 반영하지 않도록 수정했습니다. 입력과 설정 오류는 명령을 허용하면서 민감한 값을 제외한 진단을 남깁니다.

## 변경 전후

같은 입력에 대해 Bash 실행 결과와 hook 판정을 비교했습니다. 변경 전에는 주석, heredoc과 세 가지 `cd` 사례에서 판정이 잘못됐고 JSON 오류의 진단이 없었습니다. 변경 후에는 해당 사례가 기대대로 판정되고 JSON 오류에 진단이 출력됩니다. 화면 변경이 없어 이미지 캡처는 생략했습니다.

- [변경 전 결과](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/430/evidence/before.txt)
- [변경 후 결과](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/430/evidence/after.txt)

## 변경 파일

- `hooks/issue-create.mjs`, `hooks/hooks.json`: 명령 검사와 오류 처리.
- `skills/issue-create/scripts/issue-create.test.mjs`: 회귀 테스트.
- `docs/security.md`: 검사 범위와 한계.

## 검증

- `node --test skills/issue-create/scripts/issue-create.test.mjs`: 72개 통과.
- `sh scripts/release-check.sh`: 테스트 1,316개 통과, 2개 건너뜀. 플랫폼 표의 코드 트리 불일치로 종료 코드 1이며, 이슈에서 허용한 재측정 전 예외입니다. 나머지 배포 검사는 통과했습니다.
- 독립 코드 리뷰: critical 0건, high 0건, medium 0건, low 1건.

## 남은 이슈

- 코드 리뷰에서 중첩 삼항 연산의 가독성에 대한 low 1건을 기록했습니다.
- hook은 전체 셸을 해석하는 보안 경계가 아닙니다.
