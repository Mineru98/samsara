## 작업 요약

- `issue-plan resolve`로 생성 결과가 불확실한 항목을 확인된 이슈 번호로 채택하거나 로컬 기록에서 폐기할 수 있습니다.
- 채택 시 저장소, 제목, 번호 중복을 검증하고 잘못된 후보는 ledger를 변경하지 않습니다.
- 원격 본문이 최초 본문 또는 attribution 정리 결과와 다르면 채택하지 않고 기록을 보존합니다.
- 열린 이슈의 상태 라벨이 없거나 중복·미지원이면 채택과 검증을 중단합니다. 원격 라벨은 자동으로 수정하지 않습니다.

## 변경 전후

- 전: 불확실한 생성 결과를 명령으로 해소할 수 없어 `register`가 중단되었습니다.
- 후: 확인된 이슈 채택 후 중복 생성 없이 재개하거나, 실제 미생성을 확인한 뒤 폐기해 다시 생성할 수 있습니다.
- 변경 전후 같은 `resolve` 명령을 실행했습니다. 변경 전에는 알 수 없는 명령으로 종료했고, 변경 후에는 명령을 인식한 뒤 존재하지 않는 계획 파일을 거부했습니다. 절대경로는 `[WORKTREE]`로 가렸습니다.
- 화면이나 성능 변경이 아닌 CLI 정합성 작업이므로 이미지와 성능 측정은 생략했습니다. 테스트 원본은 증거 디렉터리의 `before/register.txt`와 `after/register.txt`에 있습니다.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan.mjs` 및 `issue-plan-register.mjs` — 명령과 안전한 ledger 전이
- `skills/issue-plan/scripts/issue-plan-register.test.mjs`, `scripts/cli-usage.test.mjs` — fake `gh` 복구 및 인자 검증
- `docs/operations.md`, `skills/issue-plan/references/plan-format.md` — 복구 절차와 기존 본문 정리 규칙 설명
- `scripts/build-shared-modules.mjs`와 생성된 공통 모듈·계약 — 스킬 밖 import 제거

## 검증

- 변경 전 등록 테스트 36개 통과.
- 변경 후 등록·계획·문법·프로젝트·CLI 사용법·attribution 테스트 223개 통과, 실패와 건너뜀 없음.
- PR 리뷰 보정 재현 테스트는 수정 전 2건 실패, 수정 후 2건 통과했습니다. 본문 불일치 후 재시도와 상태 라벨 보정 후 채택·등록·검증·Projects 경로를 확인했습니다. 원문 발췌는 `resolve-regression.txt`에 있습니다.
- 최종 독립 코드 리뷰는 코드 커밋 `3dbcc0bc`를 대상으로 실행했으며 critical, high, medium, low 지적이 모두 없습니다. 생성 파일 네 개는 원본과의 일치 확인 후 개별 리뷰에서 제외했습니다.
- 최종 코드 커밋 `3dbcc0bc`에서 전체 회귀는 1,613건 중 1,611건 통과, 실패 0건, 건너뜀 2건이었습니다. 두 건 모두 PowerShell 미설치로 건너뛰었습니다.
- `sh scripts/release-check.sh`는 테스트와 공통 모듈·capability bundle·배포 검사를 실행했지만 `platform-table --check`가 기존 `docs/platforms.md`의 기준 코드 트리 불일치를 보고해 종료 코드 1이었습니다. 릴리스가 아닌 PR의 낡은 플랫폼 표는 `REVIEW.md`에서 INFO로 분류합니다. 상세 발췌는 `resolve-regression.txt`에 있습니다.
- `node scripts/verify-distribution.mjs`는 12개 검사 통과, 실패 0개였습니다. 실제 마켓플레이스 설치와 다른 OS 검사는 실행하지 않았습니다. 배포 검사에서 확인한 저장소 매니페스트 버전은 `0.4.5`이며 작업 대상 버전은 `0.4.6`입니다.
- 실제 GitHub 이슈 생성과 라벨 수정은 테스트하지 않았고 fake `gh`로 검증했습니다.

## 남은 이슈

- 열린 이슈의 상태 라벨이 누락되었으면 사용자가 원격 상태를 확인하고 적절한 라벨을 추가한 뒤 채택을 재시도해야 합니다.
