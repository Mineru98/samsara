## 작업 요약

agy에서 역할별 모델을 지정하고 충돌 해소 실행 계열을 codex, claude, agy 순서로 선택합니다. agy에는 검사 실행 권한을 주지 않고, 편집 뒤 호출자가 검사를 실행해 실패 근거를 보존합니다.

## 변경 전후

- 변경 전 `resolver ladder --runner agy`는 지원하지 않는 실행 계열이라고 응답했습니다. 변경 후 agy는 `gemini-4-neon-high` 단일 단계로 실행됩니다.
- 기존 실행 증거에서 agy 1.5.25에 네 역할별 모델 인자를 전달해 응답을 받았습니다. Shikamaru 역할 JSON 검증에 사용한 PR·CI·증거 자료는 합성 자료입니다.
- 공통 조상은 stdin으로 전달합니다. 실제 agy에 140,498바이트 합성 프롬프트를 전달하고 전체 입력과 세 표식 응답을 확인했습니다. 실제 agy가 대용량 Git 충돌을 해소하는 종단 간 실행은 확인하지 않았으며, 2 MiB 조상 전달은 테스트 대역으로 검증했습니다. 조상 데이터 합계는 16 MiB로 제한하고 초과 시 중단합니다.
- 검사 실패 출력과 분류를 보존합니다. 파일별 영향 범위를 입증할 계약이 없어 검사에 실패하면 해소 파일을 범위 불명 사유와 함께 모두 보류합니다.
- 권한 시험에서 `git status`는 허용되고 `git commit`, `git push`, `git merge`는 거부됐습니다. 없는 모델은 종료 코드 1로 실패했습니다. 과거 검사 권한 실험 로그와 최종 호출자 검사 로그는 각각 구분해 남겼습니다.
- 화면과 성능을 변경하지 않아 스크린샷과 성능 측정은 생략했습니다. 실행 로그와 검증 명령은 `.issue/425/evidence/after/`에 있습니다. 대화 식별자와 로컬 홈 경로는 공개 증거에서 가렸습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs` 및 테스트: agy 실행, 대용량 조상 전달, 검사 결과와 실패 판정.
- `tools/shared/issue-settings.mjs` 및 배포 사본: 하네스 판별과 agy 선택.
- issue 스킬 지침, `skills/issue-merge/references/merge-plan.md`, 생성 계약 및 CLI 테스트.

## 검증

- 관련 Node 테스트 367건 통과, 실패 0건. 명령과 원본 출력은 `after/final-verification-commands.txt`와 `after/unscoped-failure-regression.txt`에 있습니다.
- 단계 계약 폐쇄 127/127 및 세 사본 일치, 공용 모듈 사본 검사 통과.
- 최종 코드 커밋 `25ba21e3`의 배포본 검사: pass 12, fail 0, not-run 2. 실제 marketplace 설치와 다른 운영체제는 실행하지 않았습니다.
- 최종 커밋 독립 리뷰: OCR 대상 16개 전부 검토, critical/high/medium/low 각 0건. 앞선 리뷰와 수정 기록도 증거에 남겼습니다.
- `platform-table --check`는 이슈 브랜치에서 코드 트리 불일치로 실패했습니다. 같은 시점의 main 체크아웃에서는 통과했습니다. 플랫폼 표를 새로 측정하거나 main을 이 브랜치에 병합하지 않았습니다.

## 남은 이슈

- 16 MiB를 넘는 공통 조상은 안전하게 중단하며, 실제 agy의 대용량 Git 충돌 해소 종단 간 실행은 미검증입니다.
