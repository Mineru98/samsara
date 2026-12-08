## 작업 요약

- `issue-plan register`가 기존 이슈 본문을 자동으로 덮어쓰지 않도록 변경했습니다.
- 관계 링크를 수동 정리한 뒤 재실행하면 원격 본문의 관계와 링크를 확인하고 등록을 완료합니다.
- GitHub [조건부 요청 지침](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate)은 별도 예외가 명시되지 않은 PATCH 조건부 요청을 지원하지 않는다고 설명합니다. [이슈 갱신 API](https://docs.github.com/en/rest/issues/issues#update-an-issue)에는 예외가 명시되어 있지 않습니다.

## 변경 전후

- 변경 전 합성 테스트에서 본문 조회 직후 끼어든 편집이 사라졌지만 CLI는 `PLAN_COMPLETE=1`을 반환했습니다. 테스트는 실패했습니다.
- 변경 후 같은 합성 테스트에서 원격 편집 보존을 확인했고 테스트가 통과했습니다. fake GitHub 환경의 검증이며 실제 GitHub 동시 편집 실험은 아닙니다.
- 화면이나 성능 변경이 아니므로 이미지와 성능 수치는 없습니다. 원본은 `.issue/478/evidence/before/`와 `.issue/478/evidence/after/`에 있습니다.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-register.mjs`
- `skills/issue-plan/scripts/issue-plan-register.test.mjs`
- `skills/issue-plan/SKILL.md`, `skills/issue-plan/references/plan-format.md`, `docs/operations.md`

## 검증

- 최종 코드에서 동시 편집 재현 테스트와 등록·수동 재개 선택 테스트가 통과했습니다.
- 최종 코드에서 관계 제목 회귀 테스트 및 의존성 파서·계획 문법 테스트가 통과했습니다.
- 직전 구현에서 issue-plan 전체 테스트가 통과했습니다. 그 뒤 관계 제목 판정과 해당 테스트를 수정했으므로 전체 테스트 결과를 최종 코드의 결과로 주장하지 않습니다.
- 독립 코드 리뷰는 critical 0, high 0, medium 1, low 0입니다.

## 남은 이슈

- 정상 관계 섹션 뒤 별도 섹션에 들여쓴 중복 관계 제목과 계획 밖 관계를 추가하면 `register`와 `verify`가 이를 놓칠 수 있습니다. 최종 리뷰에서 재현된 중간 심각도 지적입니다.
- 본문 어디에든 `{{`가 있는 일반 템플릿 예시는 관계 토큰이 아니어도 수동 재개를 보류합니다. 수동 저장 중 다른 사용자의 편집 보호도 GitHub 웹의 동작에 달려 있습니다.
