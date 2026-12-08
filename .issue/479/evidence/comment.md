## 작업 요약

- `issue-plan register`가 일반 이슈와 추적 이슈의 버전 라벨을 확인하고, 빠진 라벨을 다시 붙입니다.
- 라벨 확인이나 등록 기록 저장이 실패하면 해당 항목을 미완료로 표시합니다. 기존 이슈 번호는 재사용합니다.

## 변경 전후

- 변경 전: 라벨 생성이 거부된 뒤 `PLAN_COMPLETE=1`이 출력됐고, 권한을 복구해 재등록해도 일반 이슈와 추적 이슈의 라벨이 복구되지 않았습니다.
- 변경 후: 거부가 계속되면 `PLAN_COMPLETE=0`과 라벨 확인 대기 항목이 출력됩니다. 권한 복구 후 재등록하면 라벨이 모두 보강되고 `verify`가 통과합니다. 이슈 생성 횟수는 재실행 전후에 변하지 않았습니다.
- 재현은 실제 GitHub 이슈를 수정하지 않는 fake `gh` 환경에서 실행했습니다. 화면 변경이 아니므로 이미지와 바운딩 박스는 사용하지 않았습니다. 성능 변경이 아니므로 성능 수치는 측정하지 않았습니다.
- 원본 출력: `.issue/479/evidence/before/repro.txt`, `.issue/479/evidence/after/repro.txt`.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-register.mjs`
- `skills/issue-plan/scripts/issue-plan-register.test.mjs`

## 검증

- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs`: 41개 통과, 실패 없음.
- 버전 라벨 생성 거부, 일반·추적 이슈 복구, 저장 실패, 중복 생성 방지를 fake `gh`로 확인했습니다.
- 격리된 계획에서 실제 CLI `status`가 `VERSION_LABEL_PENDING`과 `PLAN_COMPLETE=0`을 출력했습니다.
- 독립 코드 리뷰: critical 0, high 0, medium 0, low 0.

## 남은 이슈

없음.
