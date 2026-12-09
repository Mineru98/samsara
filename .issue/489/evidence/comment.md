## 작업 요약

- `issue-plan resolve`로 생성 결과가 불확실한 항목을 확인된 이슈 번호로 채택하거나 로컬 기록에서 폐기할 수 있습니다.
- 채택 시 저장소, 제목, 번호 중복을 검증하고 잘못된 후보는 ledger를 변경하지 않습니다.
- 기존 본문의 attribution 정리 전후가 정확히 일치하는 경우 복구하며, 그 밖의 원격 본문 편집은 보호합니다.

## 변경 전후

- 전: 불확실한 생성 결과를 명령으로 해소할 수 없어 `register`가 중단되었습니다.
- 후: 확인된 이슈 채택 후 중복 생성 없이 재개하거나, 실제 미생성을 확인한 뒤 폐기해 다시 생성할 수 있습니다.
- 변경 전후 같은 `resolve` 명령을 실행했습니다. 변경 전에는 알 수 없는 명령으로 종료했고, 변경 후에는 명령을 인식한 뒤 존재하지 않는 계획 파일을 거부했습니다. 절대경로는 `[WORKTREE]`로 가렸습니다.
- 화면이나 성능 변경이 아닌 CLI 정합성 작업이므로 이미지와 성능 측정은 생략했습니다. 테스트 원본은 증거 디렉터리의 `before/register.txt`와 `after/register.txt`에 있습니다.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan.mjs` 및 `issue-plan-register.mjs` — 명령과 안전한 ledger 전이
- `skills/issue-plan/scripts/issue-plan-register.test.mjs`, `scripts/cli-usage.test.mjs` — fake `gh` 복구 및 인자 검증
- `docs/operations.md`, `skills/issue-plan/references/plan-format.md` — 복구 절차와 기존 본문 정리 규칙 설명

## 검증

- 변경 전 등록 테스트 36개 통과.
- 변경 후 등록·계획·문법·프로젝트·CLI 사용법·attribution 테스트 223개 통과, 실패와 건너뜀 없음.
- 독립 코드 리뷰: critical 0, high 0, medium 1, low 0.
- 실제 GitHub 이슈 생성은 테스트하지 않았고 fake `gh`로 검증했습니다.

## 남은 이슈

- 생성 응답이 유실된 뒤 채택한 열린 작업 이슈에 `status:open`이 없으면 프로젝트 설정 또는 동기화가 중단될 수 있습니다. 상태 라벨을 확인하고 누락됐다면 보정해야 합니다. 별도 후속 작업 대상입니다.
