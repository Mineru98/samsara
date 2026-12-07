## 작업 요약

중첩 체크박스와 인용 코드 펜스를 기존 Markdown 컨테이너 판정으로 처리했습니다. Setext 제목과 이스케이프 백틱의 인라인 코드 경계도 수정했습니다. 목록 기호 뒤 탭의 너비를 반영해 중첩 체크박스도 인식합니다.

## 변경 전후

수정 전에는 중첩 체크박스와 인용 펜스를 잘못 거부하고 Setext 제목 및 이스케이프 백틱 사이의 자리표시자를 놓쳤습니다. 수정 후에는 네 입력과 목록 기호 뒤 탭을 사용하는 추가 입력을 기대대로 판정합니다. 화면 변경은 없어 이미지 대신 `before.txt`와 `after.txt`에 입력별 반환 결과를 기록했습니다.

## 변경 파일

- `skills/issue-create/scripts/issue-body.mjs`와 `skills/issue-create/scripts/issue-create.test.mjs`
- `tools/shared/issue-media.mjs`, 스킬별 사본 및 생성된 capability bundle

## 검증

- `node --test skills/issue-create/scripts/issue-create.test.mjs` 통과.
- `sh scripts/release-check.sh`: 회귀 테스트 1,294개 중 실패 0개, PowerShell 미설치로 2개 건너뜀. 배포 구성 검사는 통과했으나 플랫폼 표의 코드 트리 기록 불일치로 전체 종료 코드 1. 이슈에서 허용한 재측정 전 예외에 해당.
- 독립 리뷰: critical 0, high 0, medium 1, low 0.

## 남은 이슈

- 한 줄에 중첩된 목록 `-\t- [ ] nested`는 여전히 완료 기준 누락으로 판정됩니다. 독립 리뷰에서 확인한 중간 심각도 지적입니다.
