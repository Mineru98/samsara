## 작업 요약

독립 작업이 6건 이상일 때 설치된 `issue-plan`으로 원본 요청을 넘기는 선택지를 추가했습니다. 스킬이 없으면 기존 세 선택지만 유지합니다. `issue-create`의 스크립트와 5건 상한은 바꾸지 않았습니다.

## 변경 전후

- 변경 전: 범위를 조정하거나 5건만 선택하거나 등록을 취소할 수 있었습니다.
- 변경 후: `issue-plan`이 설치된 경우 마일스톤과 선후 관계를 먼저 계획할 수 있습니다. 이 경로에서 `issue-create`는 이슈 등록과 코드 변경을 하지 않습니다.
- 지침 문서 변경이므로 화면 캡처와 성능 측정은 생략했습니다.

## 변경 파일

- `skills/issue-create/references/split-requests.md`

## 검증

- 변경 전 문서 계약 검사 실패 및 변경 후 통과를 확인했습니다.
- 5개 상한 구간 밖의 문구가 바뀌지 않았음을 비교했습니다.
- 전체 테스트: 1,518개 통과, 실패 0개, 2개 건너뜀. 건너뛴 항목은 PowerShell 미설치 때문입니다.
- `scripts/skill-size.test.mjs`와 `scripts/build-shared-modules.mjs --check` 통과.
- `scripts/verify-distribution.mjs` 통과. 실제 마켓플레이스 설치와 다른 운영체제 검사는 실행하지 않았습니다.
- 독립 문서 리뷰에서 critical, high, medium, low 지적 모두 0건. OCR은 Markdown을 지원하지 않아 공식 OCR 리뷰는 건너뛰었습니다.
- 실제 대화형 스킬 전환은 실행하지 않았습니다.

## 남은 이슈

없음.
