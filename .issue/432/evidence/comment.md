## 작업 요약

GitHub 등록 대상과 본문 검사 대상을 일치시켰습니다. 여러 원격 저장소에서 GitHub CLI의 기본 선택을 따르고 origin 주소를 정규화합니다. 대상 저장소를 확정할 수 없으면 명시적 검사 생략 사유를 요구합니다. Jira 인증은 로컬 본문 검사 뒤와 원격 의존 조회 앞에서 수행합니다. 직접 등록을 안내하던 두 문서는 스크립트 설치 복구 절차로 바꿨습니다.

## 변경 전후

- 변경 전: 설정이나 `GH_REPO`로 지정한 다른 저장소를 로컬 템플릿으로 검사할 수 있었습니다. Jira 실제 실행에서는 본문 오류보다 인증 오류가 먼저 나왔습니다.
- 변경 후: 등록에 사용할 호스트와 저장소가 origin과 일치하는지 확인합니다. Jira 본문 오류는 실제 실행과 dry-run에서 같은 메시지와 종료 코드를 냅니다.
- 화면 변경이 없는 CLI와 문서 작업이어서 스크린샷을 생략했습니다. 변경 전 테스트와 재현 결과, 변경 후 테스트 및 릴리스 검사 원본을 `.issue/432/evidence/`에 보존했습니다.

## 변경 파일

- `skills/issue-create/scripts/issue-create.mjs`, `issue-create.test.mjs`: 대상 확인, 인증 순서, 회귀 테스트.
- `skills/issue-create/references/create-and-handoff.md`, `skills/issue-start/references/intake.md`: 등록 복구 절차.
- `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json`: 변경된 문서에 맞춰 실행 계약 재생성.

## 검증

- `node --test skills/issue-create/scripts/issue-create.test.mjs`: 50개 통과.
- `sh scripts/release-check.sh`: 1,296개 중 1,294개 통과, 2개는 PowerShell 부재로 생략. `platform-table`은 기존 플랫폼 표의 코드 트리와 달라 재측정 전 예외로 실패했습니다. 나머지 검사는 통과했습니다.
- 최종 구현 커밋으로 `node scripts/verify-distribution.mjs` 실행: 12개 통과, 2개는 실제 마켓플레이스 설치와 타 플랫폼 검사여서 미실행.
- 최종 수정분의 독립 리뷰는 critical·high 0건, medium 2건입니다. 결과는 `review.json`에 기록했습니다.

## 남은 이슈

- `--repo www.github.com/OWNER/REPO`가 같은 origin과 일치하지 않는 것으로 판정될 수 있습니다.
- `git+ssh://` 형식의 origin이 본문 검사에서 차단될 수 있습니다.
- 플랫폼 표는 별도 환경 재측정이 필요합니다. Windows와 macOS에서는 실행하지 못했습니다.
