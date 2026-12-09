## 작업 요약

열린 PR을 고정된 base·head와 diff로 읽기 전용 검토하는 `pr-review` 스킬을 추가했습니다. 포크 코드를 실행하지 않고 판단 카드, 전체 지적, 누락과 라벨 후보를 로컬에 남깁니다. PR 댓글 게시, 라벨 변경, merge는 수행하지 않습니다.

## 변경 전후

- 변경 전: 공통 리뷰 실행기는 이슈 워크트리와 이슈 번호를 전제로 했습니다. 기존 리뷰 테스트 54개가 통과했습니다.
- 변경 후: 이슈 없는 PR과 포크 PR의 고정 스냅샷, base 규칙, 연결 이슈 기준, 파일별 coverage, base/head 지적 위치와 최신성을 처리합니다. 기존 리뷰 테스트 60개와 새 PR 리뷰 테스트 66개가 통과했습니다.
- 화면이나 성능 수치를 변경하는 작업이 아니어서 스크린샷과 성능 측정은 적용하지 않았습니다. 전후 테스트 원본은 이 이슈의 `evidence/before/` 및 `evidence/after/`에 저장했습니다.

## 변경 파일

- `skills/pr-review/` — PR 스냅샷, 읽기 전용 리뷰, 결과 및 테스트.
- `tools/shared/review-runner.mjs`, `skills/issue-review/scripts/review-runner.mjs` — 공통 실행기와 독립 설치 사본.
- `scripts/build-shared-modules.mjs`, `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json` — 공유 사본과 배포 계약.

## 검증

- 기존 리뷰 회귀: 변경 전 54개, 변경 후 60개 통과. 변경 후에는 PR 대상 검증 테스트가 추가됐습니다.
- PR 리뷰 테스트: 66개 통과, 실패와 건너뜀 0개.
- 독립 설치 배포 검사: 12개 통과, 실패 0개. 실제 마켓플레이스 설치와 macOS·Windows 검사는 실행하지 않았습니다.
- 독립 코드 리뷰: `bc5ab5ed2247bcbfbc3995504695fe25b7ce64fc`, 차단 지적 0개. OCR 대상 14개 중 생성된 계약 사본 3개는 배포 검사로 확인하고 리뷰에서 건너뛰었습니다. `skills/pr-review/SKILL.md`는 OCR이 지원하지 않는 확장자라 대상에서 제외됐습니다.
- 작업자는 합성 PR로 실제 무도구 Claude CLI 호출과 로컬 보고서 생성을 보고했으나, 실행 원본은 이 증거에 보존하지 못했습니다. 실제 사용자 PR을 외부 모델에 전송하는 종단 간 검증은 수행하지 않았습니다.
- 후속 보정 `e164a827`에서 승인한 CLI와 래퍼 경로를 worker 실행에 결합했습니다. 플랫폼 재측정은 2,401건 중 2,399건 통과, 실패 0건, pwsh 부재로 2건 skip입니다.
- `62d66d2b`에서 `SHELL=/bin/bash sh scripts/release-check.sh`가 통과했습니다. 전체 테스트 2,401건 중 2,399건 통과, 실패 0건, pwsh 부재로 2건 skip입니다. 공유 사본, capability bundle, 플랫폼 표와 배포 검사도 통과했습니다.
- 후속 정식 리뷰는 `62d66d2b` 기준 OCR 대상 16개를 검토했고 신규 지적 0건입니다. 이전 리뷰의 미수정 사항과 실행 경로의 한계는 [PR #523](https://github.com/Meru98/samsara/pull/523)에 기록합니다.

## 남은 이슈

- 바이너리·심볼릭 링크 등 내용을 검토할 수 없는 경로는 사유와 함께 건너뛰고 보고서를 불완전으로 표시합니다.
- 리뷰 실행은 신뢰된 호스트 CLI와 조직 관리 훅을 전제로 합니다. PID namespace는 프로세스 종료 확인에 쓰이며 전체 파일·네트워크 격리를 뜻하지 않습니다.
