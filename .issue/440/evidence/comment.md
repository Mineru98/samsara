## 작업 요약

- 등록 전 계획의 JSON과 본문을 닫힌 문법으로 검사하고, JSON 선행·본문 선행·본문 후행 관계를 대조합니다.
- 순환과 마일스톤 역전을 진단하고, 확정된 그래프에서만 재배정안을 제안하며 유효한 계획에서만 1 기반 Wave를 출력합니다. 등록과 자동 수정은 수행하지 않습니다.

## 변경 전후

| 구분 | 결과 |
| --- | --- |
| 변경 전 | 기준 `0d1f492`에는 `issue-plan` CLI가 없었습니다. |
| 변경 후 | `issue-plan.mjs lint`가 정규 계획을 검사하고 유효하지 않은 계획을 exit 2로 거부합니다. JSON 및 본문 관계의 불일치도 오류로 보고합니다. |

화면 변경이 아닌 CLI 검사이므로 스크린샷과 바운딩 박스는 해당하지 않습니다. 변경 전후 원본은 `.issue/440/evidence/before/`, `.issue/440/evidence/after/`에 있습니다.

## 변경 파일

- `skills/issue-plan/` — 계획 작성 절차, 형식 문서, lint CLI와 회귀 테스트
- `scripts/build-shared-modules.mjs`, `scripts/cli-usage.test.mjs` 및 공유 모듈 검사 — 스킬 배포와 CLI 확인
- `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json` — 공유 파일 목록 변경을 반영한 생성물

## 검증

- 계획 검사기·CLI·스킬 크기·공유 모듈 관련 테스트 167개 통과, 실패 0개.
- 공유 사본 82개, closure 133개, capability bundle 3개 일치.
- 최종 코드 커밋 `a05540d64bd95f3c234dafcf9a8feabacd2c86a6`의 배포 검사: pass 12, fail 0, not-run 2. 보안 테스트 318개 통과.
- 실제 마켓플레이스 설치와 macOS·Windows 검사는 실행하지 않았습니다. Linux의 커밋된 HEAD archive로 검사했습니다.
- 독립 리뷰: critical 0, high 0, medium 0, low 1. 최종 재리뷰는 변경 코드·테스트 2개를 직접 검토하고 이전 리뷰와 동일한 파일 15개를 생략 사유와 함께 확인했습니다.

## 남은 이슈

- LOW: 제목이 목록·구분선으로 시작할 수 없다는 제한이 형식 문서의 제목 설명에 명시되지 않았습니다. CLI는 이를 거부합니다.
- 인라인 코드의 대괄호는 모두 거부합니다. `items[0]`도 예외가 아니며, 사용자가 현행 규칙 유지를 선택했습니다.
- 작업 브랜치는 최신 `main`을 반영하지 않았습니다. 생성물 충돌 해소는 issue-merge 단계에서 처리합니다.
